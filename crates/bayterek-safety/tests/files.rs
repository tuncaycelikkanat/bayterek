//! Changes files in temporary home directories, like the file browser does.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::Write;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use bayterek_core::Identity;
use bayterek_safety::{ActionState, Change, ChangeKind, Failure, PathError, Seen, Store};
use rusqlite::Connection;
use rustix::fs::{FileType, Mode};

/// `UnixListener` would refuse the long path of a deep build directory.
fn make_socket(path: &Path) {
    let (cwd, mode) = (rustix::fs::CWD, Mode::RWXU);
    rustix::fs::mknodat(cwd, path, FileType::Socket, mode, 0).unwrap();
}

struct Home(PathBuf);

impl Home {
    /// Its directories are `a/sub` and `b`, its files `a/sub/file` and `note`.
    fn new(test: &str) -> Self {
        let path = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .canonicalize()
            .unwrap()
            .join(format!("files-{test}-{}", std::process::id()));
        fs::create_dir_all(path.join("a/sub")).unwrap();
        fs::create_dir(path.join("b")).unwrap();
        fs::write(path.join("a/sub/file"), "content").unwrap();
        fs::write(path.join("note"), "text").unwrap();
        Self(path)
    }

    fn at(&self, path: &str) -> PathBuf {
        self.0.join(path)
    }

    fn store(&self) -> Store {
        Store::open(&self.0).unwrap()
    }

    fn identity(&self, path: &str) -> Identity {
        let metadata = fs::symlink_metadata(self.at(path)).unwrap();
        Identity {
            device: metadata.dev(),
            inode: metadata.ino(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
        }
    }

    fn sql(&self, sql: &str) {
        Connection::open(self.at(".local/state/bayterek/journal.sqlite"))
            .unwrap()
            .execute_batch(sql)
            .unwrap();
    }

    fn last(&self) -> Change {
        self.store().changes().unwrap().pop().unwrap()
    }

    fn rename(&self, path: &str, name: &str) -> Result<i64, Failure> {
        seen(path, &self.identity(path), |seen| {
            self.store().rename(seen, name)
        })
    }

    fn move_into(&self, path: &str, folder: &str) -> Result<i64, Failure> {
        let to = names(folder);
        seen(path, &self.identity(path), |seen| {
            self.store().move_into(seen, &to)
        })
    }

    fn discard(&self, path: &str) -> Result<i64, Failure> {
        seen(path, &self.identity(path), |seen| {
            self.store().discard(seen)
        })
    }

    fn copy(&self, path: &str, folder: &str) -> Result<(i64, OsString), Failure> {
        self.copy_with(path, folder, |_| true)
    }

    fn copy_with(
        &self,
        path: &str,
        folder: &str,
        mut progress: impl FnMut(u64) -> bool,
    ) -> Result<(i64, OsString), Failure> {
        let to = names(folder);
        seen(path, &self.identity(path), |seen| {
            self.store().copy_into(seen, &to, &mut progress)
        })
    }

    fn create(&self, folder: &str, name: &str) -> Result<i64, Failure> {
        self.store().create_folder(&names(folder), name)
    }

    /// Every entry below the home directory, without Bayterek's own files.
    fn tree(&self) -> Vec<String> {
        fn walk(folder: &Path, home: &Path, tree: &mut Vec<String>) {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                let name = path
                    .strip_prefix(home)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned();
                if name == ".local" {
                    continue;
                }
                tree.push(name);
                if path.symlink_metadata().unwrap().is_dir() {
                    walk(&path, home, tree);
                }
            }
        }
        let mut tree = Vec::new();
        walk(&self.0, &self.0, &mut tree);
        tree.sort();
        tree
    }

    fn trashed(&self) -> [usize; 2] {
        ["files", "info"].map(|name| {
            fs::read_dir(self.at(".local/share/Trash").join(name)).map_or(0, Iterator::count)
        })
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const TREE: [&str; 5] = ["a", "a/sub", "a/sub/file", "b", "note"];

fn names(path: &str) -> Vec<OsString> {
    Path::new(path).iter().map(OsStr::to_owned).collect()
}

fn seen<T>(path: &str, identity: &Identity, work: impl FnOnce(Seen<'_>) -> T) -> T {
    let names = names(path);
    let (name, folder) = names.split_last().unwrap();
    work(Seen {
        folder,
        name,
        identity: Some(identity),
    })
}

#[test]
fn a_new_folder_goes_away_again() {
    let home = Home::new("create");
    let id = home.create("a", "yeni klasör").unwrap();
    assert!(home.at("a/yeni klasör").is_dir());
    let change = home.last();
    assert!(change.can_undo());
    assert_eq!((change.id, change.kind), (id, ChangeKind::Create));
    assert_eq!(change.path, home.at("a/yeni klasör"));

    fs::write(home.at("a/yeni klasör/x"), "").unwrap();
    assert_eq!(home.store().undo(id), Err(Failure::NotEmpty));
    fs::remove_file(home.at("a/yeni klasör/x")).unwrap();
    let undo = home.store().undo(id).unwrap();
    assert_eq!(home.tree(), TREE);
    assert_eq!(home.trashed(), [1, 1]);
    assert_eq!(home.last().undoes, Some(id));
    assert!(!home.last().can_undo());
    assert_eq!(home.store().undo(id), Err(Failure::AlreadyRestored));
    assert_eq!(home.store().undo(undo), Err(Failure::NothingToRestore));
}

#[test]
fn a_new_folder_replaces_nothing() {
    let home = Home::new("create-taken");
    symlink("nowhere", home.at("link")).unwrap();
    for name in ["a", "note", "link"] {
        assert_eq!(home.create("", name), Err(Failure::PathTaken), "{name}");
    }
    assert_eq!(home.last().state, ActionState::Failed(Failure::PathTaken));
    assert_eq!(home.create("", "x/y"), Err(Failure::BadName));
    assert_eq!(home.last().state, ActionState::Failed(Failure::BadName));
    assert_eq!(home.rename("note", "x/y"), Err(Failure::BadName));
    assert_eq!(home.last().state, ActionState::Failed(Failure::BadName));
    assert_eq!(home.create("missing", "x"), Err(Failure::Changed));
    assert_eq!(home.create("note", "x"), Err(Failure::Changed));
    let protected = Err(Failure::Path(PathError::Protected));
    assert_eq!(home.create("", ".gnupg"), protected);
    assert_eq!(home.create(".local/share/Trash", "x"), protected);
    assert_eq!(
        home.tree(),
        ["a", "a/sub", "a/sub/file", "b", "link", "note"]
    );
}

#[test]
fn rename_and_undo() {
    let home = Home::new("rename");
    for (path, name, after) in [("a", "ç", "ç"), ("note", "note.txt", "note.txt")] {
        let before = home.identity(path);
        let id = home.rename(path, name).unwrap();
        assert_eq!(home.identity(after), before);
        assert!(!home.at(path).exists());
        assert_eq!(home.last().kind, ChangeKind::Move(home.at(after)));
        home.store().undo(id).unwrap();
        assert_eq!(home.identity(path), before);
        assert_eq!(home.tree(), TREE);
    }
}

#[test]
fn move_and_undo() {
    let home = Home::new("move");
    let id = home.move_into("a/sub", "b").unwrap();
    assert_eq!(fs::read(home.at("b/sub/file")).unwrap(), b"content");
    let second = home.move_into("b/sub/file", "").unwrap();
    assert_eq!(home.tree(), ["a", "b", "b/sub", "file", "note"]);
    // The contents of the folder changed since, but it is the same folder.
    home.store().undo(id).unwrap();
    assert_eq!(home.store().undo(second), Err(Failure::Changed));
    assert!(home.at("file").exists());
}

#[test]
fn a_move_replaces_nothing() {
    let home = Home::new("taken");
    fs::write(home.at("b/note"), "other").unwrap();
    fs::create_dir(home.at("b/a")).unwrap();
    assert_eq!(home.move_into("note", "b"), Err(Failure::PathTaken));
    // An empty directory must stay, too.
    assert_eq!(home.move_into("a", "b"), Err(Failure::PathTaken));
    assert_eq!(home.rename("note", "a"), Err(Failure::PathTaken));
    assert_eq!(home.rename("a", "a"), Err(Failure::PathTaken));
    assert_eq!(home.move_into("note", ""), Err(Failure::PathTaken));
    assert_eq!(fs::read(home.at("b/note")).unwrap(), b"other");
    assert_eq!(fs::read(home.at("note")).unwrap(), b"text");

    let id = home.rename("note", "other").unwrap();
    fs::write(home.at("note"), "new").unwrap();
    assert_eq!(home.store().undo(id), Err(Failure::PathTaken));
    assert_eq!(fs::read(home.at("note")).unwrap(), b"new");
    assert_eq!(fs::read(home.at("other")).unwrap(), b"text");
    // It works after the other file is gone.
    fs::remove_file(home.at("note")).unwrap();
    home.store().undo(id).unwrap();
    assert_eq!(fs::read(home.at("note")).unwrap(), b"text");
}

#[test]
fn a_folder_cannot_move_into_itself() {
    let home = Home::new("itself");
    assert_eq!(home.move_into("a", "a"), Err(Failure::IntoItself));
    assert_eq!(home.move_into("a", "a/sub"), Err(Failure::IntoItself));
    assert_eq!(home.tree(), TREE);
}

#[test]
fn trash_and_undo() {
    let home = Home::new("trash");
    symlink("note", home.at("link")).unwrap();
    for path in ["a", "note", "link"] {
        let before = home.identity(path);
        let id = home.discard(path).unwrap();
        assert!(home.at(path).symlink_metadata().is_err());
        assert_eq!(home.trashed(), [1, 1]);
        let info = home.at(&format!(".local/share/Trash/info/{path}.trashinfo"));
        assert!(
            fs::read_to_string(info)
                .unwrap()
                .contains(&format!("/{path}\nDeletionDate="))
        );
        home.store().undo(id).unwrap();
        assert_eq!(home.identity(path), before);
        assert_eq!(home.trashed(), [0, 0]);
    }
}

#[test]
fn undo_needs_the_trashed_entry_and_a_free_place() {
    let home = Home::new("trash-undo");
    let id = home.discard("note").unwrap();
    fs::write(home.at("note"), "new").unwrap();
    assert_eq!(home.store().undo(id), Err(Failure::PathTaken));
    fs::remove_file(home.at("note")).unwrap();
    let trashed = home.at(".local/share/Trash/files/note");
    fs::rename(&trashed, home.at("kept")).unwrap();
    fs::write(&trashed, "another").unwrap();
    assert_eq!(home.store().undo(id), Err(Failure::NotInTrash));
    assert!(!home.at("note").exists());
}

#[test]
fn long_and_odd_names_reach_the_trash() {
    let home = Home::new("names");
    let long = "ğ".repeat(127);
    for name in [
        OsStr::new(&long),
        OsStr::from_bytes(b"\xff\n%"),
        OsStr::from_bytes(&[0x80; 250]),
    ] {
        for _ in 0..2 {
            fs::write(home.0.join(name), "x").unwrap();
            let metadata = fs::symlink_metadata(home.0.join(name)).unwrap();
            let identity = Identity {
                device: metadata.dev(),
                inode: metadata.ino(),
                modified: (metadata.mtime(), metadata.mtime_nsec()),
            };
            let seen = Seen {
                folder: &[],
                name,
                identity: Some(&identity),
            };
            home.store().discard(seen).unwrap();
        }
        let id = home.last().id;
        home.store().undo(id).unwrap();
        assert_eq!(fs::read(home.0.join(name)).unwrap(), b"x");
    }
}

#[test]
fn a_changed_entry_stays() {
    let home = Home::new("changed");
    let folder = home.identity("a");
    let note = home.identity("note");
    fs::write(home.at("a/new"), "").unwrap();
    fs::rename(home.at("note"), home.at("old")).unwrap();
    symlink("old", home.at("note")).unwrap();
    let to = names("b");
    for (path, identity) in [("a", folder), ("note", note), ("missing", note)] {
        seen(path, &identity, |seen| {
            assert_eq!(home.store().rename(seen, "x"), Err(Failure::Changed));
            assert_eq!(home.store().move_into(seen, &to), Err(Failure::Changed));
            assert_eq!(home.store().discard(seen), Err(Failure::Changed));
        });
    }
    assert_eq!(home.last().state, ActionState::Failed(Failure::Changed));
    assert_eq!(home.trashed(), [0, 0]);
    assert!(home.at("a/new").exists() && home.at("old").exists());
}

#[test]
fn symbolic_links_are_not_followed() {
    let home = Home::new("links");
    symlink("a", home.at("link")).unwrap();
    let file = home.identity("a/sub/file");
    seen("link/sub/file", &file, |seen| {
        assert_eq!(home.store().discard(seen), Err(Failure::Changed));
        assert_eq!(home.store().rename(seen, "x"), Err(Failure::Changed));
    });
    assert_eq!(home.move_into("note", "link"), Err(Failure::Changed));
    assert_eq!(home.create("link", "x"), Err(Failure::Changed));
    // The link itself moves.
    home.move_into("link", "b").unwrap();
    assert_eq!(fs::read_link(home.at("b/link")).unwrap(), Path::new("a"));
    assert!(home.at("a/sub/file").exists());
}

#[test]
fn protected_entries_stay() {
    let home = Home::new("protected");
    for path in [
        ".ssh",
        ".config/systemd/user",
        ".local/share/keyrings",
        "Belgeler",
    ] {
        fs::create_dir_all(home.at(path)).unwrap();
        fs::write(home.at(path).join("x"), "").unwrap();
    }
    fs::write(
        home.at(".config/user-dirs.dirs"),
        "XDG_DOCUMENTS_DIR=\"$HOME/Belgeler\"\n",
    )
    .unwrap();
    let protected = Err(Failure::Path(PathError::Protected));
    for path in [
        ".ssh",
        ".ssh/x",
        ".config",
        ".config/systemd",
        ".local",
        ".local/share/keyrings/x",
        "Belgeler",
    ] {
        assert_eq!(home.discard(path), protected, "{path}");
        assert_eq!(home.rename(path, "new"), protected, "{path}");
        assert_eq!(home.move_into(path, "b"), protected, "{path}");
    }
    assert_eq!(home.move_into("note", ".ssh"), protected);
    assert_eq!(home.move_into("note", ".local/share/keyrings"), protected);
    assert_eq!(home.rename("note", ".ssh"), protected);
    assert_eq!(
        home.last().state,
        ActionState::Failed(PathError::Protected.into())
    );
    home.move_into("note", "Belgeler").unwrap();
    home.discard(".config/systemd/user/x").unwrap();
}

#[test]
fn sockets_and_read_only_folders_fail_cleanly() {
    let home = Home::new("cannot");
    make_socket(&home.at("s"));
    let result = home.discard("s");
    assert!(matches!(result, Err(Failure::Io(_))), "{result:?}");
    let identity = home.identity("a/sub");
    fs::set_permissions(home.at("a"), fs::Permissions::from_mode(0o500)).unwrap();
    let results = seen("a/sub", &identity, |seen| {
        let store = home.store();
        [store.discard(seen), store.rename(seen, "x")]
    });
    fs::set_permissions(home.at("a"), fs::Permissions::from_mode(0o700)).unwrap();
    for result in results {
        assert!(matches!(result, Err(Failure::Io(_))), "{result:?}");
    }
    assert_eq!(home.trashed(), [0, 0]);
    assert!(home.at("a/sub/file").exists());
}

#[test]
fn interrupted_changes_are_settled() {
    let home = Home::new("interrupted");
    let moved = home.rename("note", "x").unwrap();
    let created = home.create("", "new").unwrap();
    let trashed = home.discard("b").unwrap();
    home.sql("UPDATE changes SET state = 'pending'");
    let states = |home: &Home| -> Vec<ActionState> {
        let changes = home.store().changes().unwrap();
        changes.into_iter().map(|change| change.state).collect()
    };
    assert_eq!(
        states(&home),
        [ActionState::Done, ActionState::Done, ActionState::Done]
    );

    // The state before each step.
    let trash = home.at(".local/share/Trash/files/b");
    fs::rename(&trash, home.at("b")).unwrap();
    fs::rename(home.at("x"), home.at("note")).unwrap();
    fs::remove_dir(home.at("new")).unwrap();
    home.sql("UPDATE changes SET state = 'pending'");
    let failed = |failure| ActionState::Failed(failure);
    let expected = [Failure::Interrupted, Failure::Unclear, Failure::Interrupted];
    assert_eq!(states(&home), expected.map(failed));
    assert_eq!(home.trashed(), [0, 0]);
    for id in [moved, created, trashed] {
        assert_eq!(home.store().undo(id), Err(Failure::NothingToRestore));
    }

    // Nothing is left of them.
    fs::remove_file(home.at("note")).unwrap();
    fs::remove_dir(home.at("b")).unwrap();
    home.sql("UPDATE changes SET state = 'pending'");
    assert_eq!(states(&home), [(); 3].map(|()| failed(Failure::Unclear)));
}

#[test]
fn interrupted_undo_is_settled() {
    let home = Home::new("interrupted-undo");
    let id = home.discard("note").unwrap();
    home.store().undo(id).unwrap();
    home.sql("UPDATE changes SET state = 'pending' WHERE source IS NOT NULL");
    assert_eq!(home.last().state, ActionState::Done);

    let id = home.discard("note").unwrap();
    home.sql(&format!(
        "INSERT INTO changes (kind, path, inode, type, born, source) \
         SELECT 'restore', path, inode, type, born, id FROM changes WHERE id = {id}"
    ));
    assert_eq!(home.last().state, ActionState::Failed(Failure::Interrupted));
    home.store().undo(id).unwrap();
    assert_eq!(home.tree(), TREE);
}

#[test]
fn an_undo_that_was_stopped_leaves_no_record() {
    let home = Home::new("stopped-undo");
    let id = home.discard("note").unwrap();
    let info = home.at(".local/share/Trash/info/note.trashinfo");
    let record = fs::read(&info).unwrap();
    home.store().undo(id).unwrap();
    // The state between moving the entry back and removing its record.
    fs::write(&info, record).unwrap();
    home.sql("UPDATE changes SET state = 'pending' WHERE source IS NOT NULL");
    assert_eq!(home.last().state, ActionState::Done);
    assert_eq!(home.trashed(), [0, 0]);
}

#[test]
fn a_second_name_of_a_file_is_not_a_finished_undo() {
    let home = Home::new("second-name-undo");
    let id = home.discard("note").unwrap();
    fs::hard_link(home.at(".local/share/Trash/files/note"), home.at("note")).unwrap();
    assert_eq!(home.store().undo(id), Err(Failure::PathTaken));
    home.sql("UPDATE changes SET state = 'pending' WHERE source IS NOT NULL");
    assert_eq!(home.last().state, ActionState::Failed(Failure::Interrupted));
    fs::remove_file(home.at("note")).unwrap();
    home.store().undo(id).unwrap();
    assert_eq!(home.tree(), TREE);
}

#[test]
fn an_older_journal_that_cannot_be_written_has_no_changes() {
    let home = Home::new("older-read-only");
    let store = home.store();
    home.sql("DROP TABLE changes");
    // Another process holds the lock, so nobody can add the table now.
    assert_eq!(bayterek_safety::changes(&home.0), Ok(Vec::new()));
    drop(store);
}

#[test]
fn an_unusable_pending_change_does_not_stop_the_cleanup() {
    let home = Home::new("unusable");
    drop(home.store());
    home.sql(
        "INSERT INTO changes (kind, path, destination, inode, type, born) VALUES
            ('trash', X'2F657463', NULL, 1, 0, 0), ('move', X'2F', X'2F657463', 2, 0, 0),
            ('restore', X'', NULL, 3, 0, 0), ('create', X'2F2E2E', NULL, 0, 0, 0)",
    );
    let store = home.store();
    for change in store.changes().unwrap() {
        assert_eq!(change.state, ActionState::Failed(Failure::Unclear));
    }
}

#[test]
fn an_older_journal_gets_the_new_table() {
    let home = Home::new("older");
    drop(home.store());
    home.sql(
        "DROP TABLE changes; INSERT INTO actions (kind, path, inode) VALUES ('trash', X'2F61', 1)",
    );
    let id = home.rename("note", "x").unwrap();
    home.store().undo(id).unwrap();
    assert_eq!(bayterek_safety::history(&home.0).unwrap().len(), 1);
}

#[test]
fn undo_moves_only_the_entry_that_it_knows() {
    let home = Home::new("same-inode");
    let id = home.rename("note", "x").unwrap();
    let trashed = home.discard("a").unwrap();
    // As if the disk had given the inode number to a newer file.
    home.sql("UPDATE changes SET born = born - 1");
    assert_eq!(home.store().undo(id), Err(Failure::Changed));
    assert_eq!(home.store().undo(trashed), Err(Failure::NotInTrash));
    home.sql("UPDATE changes SET state = 'pending'");
    let changes = home.store().changes().unwrap();
    let unclear = |change: &Change| change.state == ActionState::Failed(Failure::Unclear);
    assert!(changes.iter().all(unclear), "{changes:?}");
    assert!(home.at("x").exists());
}

#[test]
fn an_unreadable_trash_does_not_settle_anything() {
    let home = Home::new("unreadable-trash");
    let id = home.discard("note").unwrap();
    home.sql("UPDATE changes SET state = 'pending'");
    let trash = home.at(".local/share/Trash/files");
    fs::set_permissions(&trash, fs::Permissions::from_mode(0o000)).unwrap();
    let state = home.last().state;
    fs::set_permissions(&trash, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(state, ActionState::Pending);
    home.store().undo(id).unwrap();
    assert_eq!(home.tree(), TREE);
}

#[test]
fn a_second_name_of_a_file_is_not_a_finished_move() {
    let home = Home::new("hard-link");
    home.rename("note", "x").unwrap();
    fs::hard_link(home.at("x"), home.at("note")).unwrap();
    home.sql("UPDATE changes SET state = 'pending'");
    assert_eq!(home.last().state, ActionState::Failed(Failure::Interrupted));
}

#[test]
fn protected_folders_can_be_links() {
    let home = Home::new("protected-link");
    fs::create_dir_all(home.at("dotfiles/ssh")).unwrap();
    fs::write(home.at("dotfiles/ssh/id"), "key").unwrap();
    fs::write(home.at("dotfiles/other"), "").unwrap();
    symlink("dotfiles/ssh", home.at(".ssh")).unwrap();
    let protected = Err(Failure::Path(PathError::Protected));
    for path in ["dotfiles", "dotfiles/ssh", "dotfiles/ssh/id", ".ssh"] {
        assert_eq!(home.discard(path), protected, "{path}");
    }
    assert_eq!(home.move_into("note", "dotfiles/ssh"), protected);
    home.discard("dotfiles/other").unwrap();
}

#[test]
fn a_missing_shared_folder_can_be_made_and_undone() {
    let home = Home::new("shared");
    let id = home.create("", ".cache").unwrap();
    home.store().undo(id).unwrap();
    assert_eq!(home.tree(), TREE);
}

#[test]
fn another_filesystem_is_refused_and_recorded() {
    let home = Home::new("mounted");
    let seen = Seen {
        folder: &[],
        name: OsStr::new("a"),
        identity: None,
    };
    assert_eq!(home.store().discard(seen), Err(Failure::Mounted));
    assert_eq!(home.last().state, ActionState::Failed(Failure::Mounted));
}

#[test]
fn a_copy_has_everything_and_can_be_undone() {
    let home = Home::new("copy");
    symlink("nowhere", home.at("a/link")).unwrap();
    fs::set_permissions(home.at("a/sub/file"), fs::Permissions::from_mode(0o4751)).unwrap();
    let time = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::new(1000, 5);
    fs::File::open(home.at("a/sub"))
        .unwrap()
        .set_modified(time)
        .unwrap();
    let before = home.tree();

    let mut bytes = 0;
    let (id, name) = home
        .copy_with("a", "b", |more| {
            bytes += more;
            true
        })
        .unwrap();
    assert_eq!((name.to_str(), bytes), (Some("a"), 7));
    assert_eq!(fs::read(home.at("b/a/sub/file")).unwrap(), b"content");
    assert_eq!(
        fs::read_link(home.at("b/a/link")).unwrap(),
        Path::new("nowhere")
    );
    let metadata = fs::metadata(home.at("b/a/sub/file")).unwrap();
    assert_eq!(metadata.mode() & 0o7777, 0o751);
    let metadata = fs::metadata(home.at("b/a/sub")).unwrap();
    assert_eq!(metadata.modified().unwrap(), time);
    assert_eq!(home.last().path, home.at("a"));

    // The copy does not share its contents with the original.
    fs::write(home.at("a/sub/file"), "other").unwrap();
    assert_eq!(fs::read(home.at("b/a/sub/file")).unwrap(), b"content");
    fs::write(home.at("a/sub/file"), "content").unwrap();
    home.store().undo(id).unwrap();
    assert_eq!(home.tree(), before);
    assert_eq!(home.trashed(), [1, 1]);
}

#[test]
fn a_copy_never_replaces_anything() {
    let home = Home::new("copy-names");
    for expected in ["note (2)", "note (3)"] {
        assert_eq!(home.copy("note", "").unwrap().1, expected);
    }
    assert_eq!(home.copy("a", "").unwrap().1, "a (2)");
    fs::write(home.at("b/note"), "other").unwrap();
    assert_eq!(home.copy("note", "b").unwrap().1, "note (2)");
    assert_eq!(fs::read(home.at("b/note")).unwrap(), b"other");
}

#[test]
fn a_stopped_copy_goes_to_the_trash() {
    let home = Home::new("copy-stop");
    let mut calls = 0;
    let result = home.copy_with("a", "b", |_| {
        calls += 1;
        calls < 3
    });
    assert_eq!(result, Err(Failure::Cancelled));
    assert_eq!(home.tree(), TREE);
    assert_eq!(home.trashed(), [1, 1]);
    let changes = home.store().changes().unwrap();
    let states: Vec<_> = changes.iter().map(|change| &change.state).collect();
    assert_eq!(
        states,
        [&ActionState::Failed(Failure::Cancelled), &ActionState::Done]
    );
}

#[test]
fn some_copies_are_refused() {
    let home = Home::new("copy-refused");
    let protected = Failure::Path(PathError::Protected);
    fs::create_dir_all(home.at(".ssh")).unwrap();
    fs::create_dir_all(home.at("a/b")).unwrap();
    fs::write(home.at(".ssh/id"), "key").unwrap();
    for (path, folder, failure) in [
        (".ssh", "b", &protected),
        (".ssh/id", "b", &protected),
        ("note", ".ssh", &protected),
        (".local", "b", &protected),
        ("a", "a", &Failure::IntoItself),
        ("a", "a/b", &Failure::IntoItself),
    ] {
        assert_eq!(home.copy(path, folder).as_ref(), Err(failure), "{path}");
        assert_eq!(home.last().state, ActionState::Failed(failure.clone()));
    }
    make_socket(&home.at("a/socket"));
    assert_eq!(home.copy("a", "b"), Err(Failure::SpecialFile));
    assert_eq!(fs::read_dir(home.at("b")).unwrap().count(), 0);
}

#[test]
fn a_file_that_changes_during_the_copy_is_refused() {
    let home = Home::new("copy-changed");
    let result = home.copy_with("note", "b", |bytes| {
        if bytes == 0 {
            fs::write(home.at("note"), "longer than before").unwrap();
        }
        true
    });
    assert_eq!(result, Err(Failure::Changed));
    assert_eq!(fs::read_dir(home.at("b")).unwrap().count(), 0);
}

#[test]
fn an_interrupted_copy_is_settled() {
    let home = Home::new("copy-interrupted");
    let (id, _) = home.copy("a", "b").unwrap();
    home.sql("UPDATE changes SET state = 'pending'");
    assert_eq!(home.last().state, ActionState::Done);

    let part = format!("b/.bayterek-copy-{id}");
    fs::rename(home.at("b/a"), home.at(&part)).unwrap();
    home.sql("UPDATE changes SET state = 'pending'");
    let changes = home.store().changes().unwrap();
    assert_eq!(changes[0].state, ActionState::Failed(Failure::Interrupted));
    assert_eq!(changes[1].path, home.at(&part));
    assert_eq!(home.tree(), TREE);
}

#[test]
fn holes_in_files_stay_holes() {
    let home = Home::new("copy-holes");
    let mib = 1024 * 1024;
    let mut content = vec![0; 5 * mib];
    content[3 * mib + 10] = 1;
    fs::write(home.at("a/image"), &content).unwrap();
    home.copy("a/image", "b").unwrap();
    assert!(fs::read(home.at("b/image")).unwrap() == content);
    // Filesystems without holes, or with shared data, are fine, too.
    let used = |path| fs::metadata(home.at(path)).unwrap().blocks();
    assert!(used("b/image") <= used("a/image"));
}

#[test]
fn undo_keeps_a_copy_that_somebody_worked_in() {
    let home = Home::new("copy-edited");
    let (file, _) = home.copy("note", "b").unwrap();
    let (folder, _) = home.copy("a", "b").unwrap();
    // Away and back again is no work.
    let moved = home.rename("b/note", "x").unwrap();
    home.store().undo(moved).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    fs::write(home.at("b/note"), "work").unwrap();
    fs::write(home.at("b/a/new"), "work").unwrap();
    assert_eq!(home.store().undo(file), Err(Failure::Changed));
    assert_eq!(home.store().undo(folder), Err(Failure::Changed));
    assert_eq!(fs::read(home.at("b/note")).unwrap(), b"work");
    fs::remove_file(home.at("b/a/new")).unwrap();
    home.store().undo(folder).unwrap();
    assert!(!home.at("b/a").exists());
}

#[test]
fn undo_keeps_what_was_moved_into_a_copy() {
    let home = Home::new("copy-moved-into");
    fs::create_dir(home.at("project")).unwrap();
    fs::write(home.at("project/work"), "work").unwrap();
    let (id, _) = home.copy("a", "b").unwrap();
    fs::rename(home.at("project"), home.at("b/a/project")).unwrap();
    assert_eq!(home.store().undo(id), Err(Failure::Changed));
    fs::rename(home.at("b/a/project"), home.at("project")).unwrap();

    // What was taken back is no work.
    let renamed = home.rename("b/a/sub", "other").unwrap();
    home.store().undo(renamed).unwrap();
    let renamed = home.rename("b/a/sub/file", "other").unwrap();
    home.store().undo(renamed).unwrap();
    home.store().undo(id).unwrap();
}

#[test]
fn a_copy_from_the_future_can_be_undone() {
    let home = Home::new("copy-future");
    let time = std::time::SystemTime::now() + std::time::Duration::from_secs(10_000);
    let file = fs::File::options()
        .write(true)
        .open(home.at("note"))
        .unwrap();
    file.set_modified(time).unwrap();
    let (id, _) = home.copy("note", "b").unwrap();
    home.store().undo(id).unwrap();
}

#[test]
fn undo_of_a_copy_never_takes_protected_things_along() {
    let home = Home::new("copy-undo-protected");
    fs::create_dir_all(home.at("b/.config")).unwrap();
    // It could not leave that place again.
    let refused = home.copy("b/.config", "").map(|(_, name)| name);
    assert_eq!(refused, Err(Failure::Path(PathError::Protected)));

    fs::create_dir_all(home.at("b/.gnome")).unwrap();
    let (id, _) = home.copy("b/.gnome", "").unwrap();
    fs::remove_dir(home.at(".gnome")).unwrap();
    fs::create_dir(home.at(".gnome")).unwrap();
    assert!(home.store().undo(id).is_err(), "another folder");
    assert!(home.at(".gnome").exists());
}

#[test]
fn a_file_that_grows_during_the_copy_ends_it() {
    let home = Home::new("copy-grows");
    fs::write(home.at("log"), vec![1; 1024 * 1024]).unwrap();
    let mut written = 0;
    let result = home.copy_with("log", "b", |more| {
        written += more;
        let mut log = fs::File::options()
            .append(true)
            .open(home.at("log"))
            .unwrap();
        log.write_all(&[1; 64 * 1024]).unwrap();
        written < 50 * 1024 * 1024
    });
    assert_eq!(result, Err(Failure::Changed));
    assert_eq!(fs::read_dir(home.at("b")).unwrap().count(), 0);
}

#[test]
fn a_copy_of_a_locked_folder_can_be_undone() {
    let home = Home::new("copy-read-only");
    fs::set_permissions(home.at("a"), fs::Permissions::from_mode(0o555)).unwrap();
    let copy = home.copy("a", "b");
    fs::set_permissions(home.at("a"), fs::Permissions::from_mode(0o755)).unwrap();
    home.store().undo(copy.unwrap().0).unwrap();
    assert_eq!(home.tree(), TREE);
}

#[test]
fn a_target_that_moves_during_the_copy_gets_nothing() {
    let home = Home::new("copy-target-moves");
    let mut is_first = true;
    let result = home.copy_with("note", "b", |_| {
        if std::mem::take(&mut is_first) {
            fs::rename(home.at("b"), home.at("c")).unwrap();
        }
        true
    });
    assert_eq!(result, Err(Failure::Changed));
    assert_eq!(fs::read_dir(home.at("c")).unwrap().count(), 0);
    assert_eq!(home.trashed(), [1, 1]);
}

#[test]
fn a_name_that_is_taken_during_the_copy_stays() {
    let home = Home::new("copy-name-taken");
    let (id, name) = home
        .copy_with("note", "b", |bytes| {
            if bytes > 0 {
                fs::write(home.at("b/note"), "other").unwrap();
            }
            true
        })
        .unwrap();
    assert_eq!(name, "note (2)");
    assert_eq!(fs::read(home.at("b/note")).unwrap(), b"other");
    assert_eq!(home.last().kind, ChangeKind::Copy(home.at("b/note (2)")));
    home.store().undo(id).unwrap();
    assert!(!home.at("b/note (2)").exists());
}

#[test]
fn a_copy_needs_a_trash() {
    let home = Home::new("copy-no-trash");
    fs::create_dir_all(home.at(".local/share")).unwrap();
    symlink("/nowhere", home.at(".local/share/Trash")).unwrap();
    let result = home.copy("note", "b");
    assert!(
        matches!(result, Err(Failure::TrashUnusable(_))),
        "{result:?}"
    );
    assert_eq!(home.tree(), TREE);
}

#[test]
fn a_very_deep_tree_is_refused() {
    let home = Home::new("copy-deep");
    let deep = "d/".repeat(230);
    fs::create_dir_all(home.at("a").join(&deep)).unwrap();
    assert_eq!(home.copy("a", "b"), Err(Failure::TooDeep));
    assert_eq!(fs::read_dir(home.at("b")).unwrap().count(), 0);
}

#[test]
fn a_part_without_a_record_is_found() {
    let home = Home::new("copy-no-mark");
    let (id, _) = home.copy("a", "b").unwrap();
    fs::remove_dir_all(home.at("b/a")).unwrap();
    let part = format!("b/.bayterek-copy-{id}");
    let reset = "UPDATE changes SET state = 'pending', inode = 0, type = 0, born = 0";

    // Bayterek had no time to put anything into it, so this is somebody else's.
    fs::create_dir_all(home.at(&part).join("full")).unwrap();
    home.sql(reset);
    assert_eq!(home.last().state, ActionState::Failed(Failure::Interrupted));
    assert!(home.at(&part).exists());

    fs::remove_dir(home.at(&part).join("full")).unwrap();
    home.sql(reset);
    drop(home.store());
    assert_eq!(home.tree(), TREE);
}

#[test]
fn history_can_be_read_during_a_change() {
    let home = Home::new("history-busy");
    home.rename("note", "x").unwrap();
    let store = home.store();
    assert_eq!(bayterek_safety::changes(&home.0).unwrap().len(), 1);
    assert_eq!(bayterek_safety::history(&home.0).unwrap(), []);
    drop(store);
}

#[test]
fn a_table_of_a_development_version_is_replaced() {
    let home = Home::new("old-table");
    home.rename("note", "x").unwrap();
    home.rename("x", "note").unwrap();
    // The first one had no marks, the second one no copies.
    for columns in [
        "",
        "type INTEGER NOT NULL DEFAULT 7, born INTEGER NOT NULL DEFAULT 7,",
    ] {
        home.sql(&format!(
            "DROP TABLE changes; CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, \
             time TEXT NOT NULL DEFAULT 'now', kind TEXT NOT NULL CHECK (kind IN ('create', \
             'move', 'trash', 'restore')), path BLOB NOT NULL, destination BLOB, \
             inode INTEGER NOT NULL, {columns} trash_name BLOB, \
             source INTEGER REFERENCES changes (id), state TEXT NOT NULL DEFAULT 'done', \
             code TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT ''); \
             INSERT INTO changes (id, kind, path, inode) VALUES (5, 'create', X'2F61', 3); \
             INSERT INTO changes (kind, path, inode, source) VALUES ('trash', X'2F61', 3, 5);"
        ));
        let changes = home.store().changes().unwrap();
        assert_eq!(changes.len(), 2);
        assert!(changes[0].undone && changes[1].undoes == Some(5));
        assert_eq!(home.copy("note", "b").unwrap().0, 7);
        fs::remove_file(home.at("b/note")).unwrap();
    }
}

#[test]
fn a_copy_misses_nothing_that_moves_inside() {
    let home = Home::new("copy-inner-move");
    for name in ["one", "two"] {
        fs::create_dir_all(home.at("a/x").join(name)).unwrap();
        fs::write(home.at("a/x").join(name).join("file"), "text").unwrap();
    }
    let mut files = 0;
    let result = home.copy_with("a", "b", |bytes| {
        files += u32::from(bytes > 0);
        // After the first file of `x`, the other one moves to the folder that is done.
        for (from, to) in [("one", "two"), ("two", "one")] {
            let done = fs::read_dir(home.at("b"))
                .unwrap()
                .flatten()
                .any(|part| part.path().join("x").join(to).join("file").exists());
            let other = home.at("a/x").join(from).join("file");
            if bytes > 0 && done && other.exists() && !home.at("a/moved").exists() {
                fs::rename(other, home.at("a/x").join(to).join("late")).unwrap();
                fs::write(home.at("a/moved"), "").unwrap();
                break;
            }
        }
        true
    });
    assert_eq!(result, Err(Failure::Changed));
}

#[test]
fn a_link_without_a_record_is_found() {
    let home = Home::new("copy-link-no-mark");
    let (id, _) = home.copy("note", "b").unwrap();
    fs::remove_file(home.at("b/note")).unwrap();
    symlink("x", home.at(&format!("b/.bayterek-copy-{id}"))).unwrap();
    home.sql("UPDATE changes SET state = 'pending', inode = 0, type = 0, born = 0");
    drop(home.store());
    assert_eq!(home.tree(), TREE);
}

#[test]
fn a_part_with_its_other_name_is_found() {
    let home = Home::new("copy-probe-left");
    let (id, _) = home.copy("note", "b").unwrap();
    let part = home.at(&format!("b/.bayterek-copy-{id}.test"));
    fs::rename(home.at("b/note"), part).unwrap();
    home.sql("UPDATE changes SET state = 'pending'");
    drop(home.store());
    assert_eq!(home.tree(), TREE);
}

#[test]
fn a_dead_link_instead_of_the_list_of_folders_is_no_list() {
    let home = Home::new("user-dirs-link");
    fs::create_dir_all(home.at(".config")).unwrap();
    symlink("nowhere/x", home.at(".config/user-dirs.dirs")).unwrap();
    assert_eq!(
        bayterek_safety::user_folders(&home.0).unwrap(),
        [""; 0].map(PathBuf::from)
    );
    home.rename("note", "x").unwrap();
}

#[test]
fn a_pipe_instead_of_the_list_of_folders_does_not_block() {
    let home = Home::new("user-dirs-pipe");
    fs::create_dir_all(home.at(".config")).unwrap();
    let path = home.at(".config/user-dirs.dirs");
    rustix::fs::mkfifoat(rustix::fs::CWD, path, 0o600.into()).unwrap();
    assert!(bayterek_safety::user_folders(&home.0).is_err());
    assert!(home.rename("note", "x").is_err());
    assert!(home.at("note").exists());
}

#[test]
fn folders_with_logins_are_not_copied() {
    let home = Home::new("copy-secrets");
    fs::create_dir_all(home.at(".mozilla/firefox/x")).unwrap();
    for path in [".mozilla", ".mozilla/firefox/x"] {
        let result = home.copy(path, "b");
        assert_eq!(result, Err(Failure::Path(PathError::Protected)), "{path}");
    }
}

#[test]
fn a_short_use_by_another_process_is_waited_for() {
    let home = Home::new("wait-for-lock");
    let store = home.store();
    std::thread::scope(|scope| {
        scope.spawn(|| home.rename("note", "x").unwrap());
        std::thread::sleep(std::time::Duration::from_millis(200));
        drop(store);
    });
    assert!(home.at("x").exists());
}
