//! Moves temporary directories to a temporary trash.

use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use bayterek_core::Identity;
use bayterek_safety::{Action, ActionKind, ActionState, Failure, PathError, Store, history};
use rusqlite::Connection;

/// A fake home directory that is removed when dropped.
struct Home(PathBuf);

impl Home {
    fn new(test: &str) -> Self {
        let path = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .canonicalize()
            .unwrap()
            .join(format!("store-{test}-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn at(&self, path: &str) -> PathBuf {
        self.0.join(path)
    }

    fn app(&self, path: &str) -> PathBuf {
        let path = self.at(path);
        fs::create_dir_all(path.join("sub")).unwrap();
        fs::write(path.join("sub/file"), "content").unwrap();
        path
    }

    fn store(&self) -> Store {
        Store::open(&self.0).unwrap()
    }

    fn sql(&self, sql: &str) {
        Connection::open(self.at(".local/state/bayterek/journal.sqlite"))
            .unwrap()
            .execute_batch(sql)
            .unwrap();
    }

    fn last(&self) -> Action {
        history(&self.0).unwrap().pop().unwrap()
    }

    fn trashed(&self) -> [Vec<String>; 2] {
        ["files", "info"].map(|name| {
            let Ok(entries) = fs::read_dir(self.at(".local/share/Trash").join(name)) else {
                return Vec::new();
            };
            let mut names: Vec<_> = entries
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        })
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn identity(path: &Path) -> Identity {
    let metadata = fs::symlink_metadata(path).unwrap();
    Identity {
        device: metadata.dev(),
        inode: metadata.ino(),
        modified: (metadata.mtime(), metadata.mtime_nsec()),
    }
}

fn assert_intact(path: &Path) {
    assert_eq!(fs::read(path.join("sub/file")).unwrap(), b"content");
}

#[test]
fn trash_and_restore() {
    let home = Home::new("round-trip");
    let path = home.app(".config/çöp app");
    let before = identity(&path);
    let id = home.store().trash(&path, &before).unwrap();

    assert!(!path.exists());
    assert_intact(&home.at(".local/share/Trash/files/çöp app"));
    let info = fs::read_to_string(home.at(".local/share/Trash/info/çöp app.trashinfo")).unwrap();
    assert!(info.starts_with("[Trash Info]\nPath=/"), "{info}");
    assert!(info.contains("/.config/%C3%A7%C3%B6p%20app\n"), "{info}");
    let action = home.last();
    assert_eq!((action.id, action.state), (id, ActionState::Done));
    let mode = fs::metadata(home.at(".local/share/Trash")).unwrap().mode();
    assert_eq!(mode & 0o777, 0o700);

    assert_eq!(home.store().restore(id), Ok(path.clone()));
    assert_intact(&path);
    assert_eq!(identity(&path), before);
    assert_eq!(home.trashed(), [vec![], Vec::<String>::new()]);
    assert_eq!(home.last().kind, ActionKind::Restore(id));
    assert!(history(&home.0).unwrap()[0].restored);
    assert_eq!(home.store().restore(id), Err(Failure::AlreadyRestored));
}

#[test]
fn same_names_do_not_collide() {
    let home = Home::new("names");
    let paths = [".cache/zip", ".config/zip", ".local/state/zip"].map(|path| home.app(path));
    let store = home.store();
    let ids = paths
        .each_ref()
        .map(|path| store.trash(path, &identity(path)).unwrap());
    assert_eq!(home.trashed()[0], ["zip", "zip.2", "zip.3"]);
    for (id, path) in ids.into_iter().zip(&paths).rev() {
        assert_eq!(store.restore(id).as_ref(), Ok(path));
        assert_intact(path);
    }
}

#[test]
fn changed_directory_is_not_moved() {
    let home = Home::new("changed");
    let path = home.app(".config/zip");
    let expected = identity(&path);
    fs::write(path.join("new"), "x").unwrap();
    assert_eq!(home.store().trash(&path, &expected), Err(Failure::Changed));
    assert_intact(&path);
    assert_eq!(home.last().state, ActionState::Failed(Failure::Changed));

    fs::rename(&path, home.at(".config/other")).unwrap();
    assert_eq!(home.store().trash(&path, &expected), Err(Failure::Changed));
    symlink("other", &path).unwrap();
    assert_eq!(home.store().trash(&path, &expected), Err(Failure::Changed));
    assert_intact(&home.at(".config/other"));
    assert_eq!(home.trashed(), [vec![], Vec::<String>::new()]);
}

#[test]
fn forbidden_paths_are_not_moved() {
    let home = Home::new("forbidden");
    for (path, error) in [
        ("Documents/zip", PathError::NotAllowed),
        (".config/zip/sub", PathError::NotAllowed),
        (".local/share/keyrings", PathError::Protected),
    ] {
        let path = home.app(path);
        assert_eq!(
            home.store().trash(&path, &identity(&path)),
            Err(Failure::Path(error))
        );
        assert_intact(&path);
    }
}

#[test]
fn symlinked_parent_is_refused() {
    let home = Home::new("parent-link");
    let real = home.app("dotfiles/zip");
    symlink("dotfiles", home.at(".config")).unwrap();
    let result = home
        .store()
        .trash(&home.at(".config/zip"), &identity(&real));
    assert!(matches!(result, Err(Failure::Io(_))), "{result:?}");
    assert_intact(&real);
}

#[test]
fn symlinked_trash_is_refused() {
    let home = Home::new("trash-link");
    let path = home.app(".config/zip");
    fs::create_dir_all(home.at("elsewhere")).unwrap();
    fs::create_dir_all(home.at(".local/share")).unwrap();
    symlink(home.at("elsewhere"), home.at(".local/share/Trash")).unwrap();
    let result = home.store().trash(&path, &identity(&path));
    assert!(
        matches!(result, Err(Failure::TrashUnusable(_))),
        "{result:?}"
    );
    assert_intact(&path);
    assert_eq!(fs::read_dir(home.at("elsewhere")).unwrap().count(), 0);
}

#[test]
fn trash_on_another_device_is_refused() {
    let home = Home::new("device");
    let path = home.app(".config/zip");
    let mut expected = identity(&path);
    expected.device += 1;
    assert_eq!(
        home.store().trash(&path, &expected),
        Err(Failure::OtherFilesystem)
    );
    assert_intact(&path);
}

#[test]
fn failed_move_leaves_nothing_behind() {
    let home = Home::new("failed-move");
    let path = home.app(".config/zip");
    let expected = identity(&path);
    let store = home.store();
    fs::set_permissions(home.at(".config"), fs::Permissions::from_mode(0o500)).unwrap();
    let result = store.trash(&path, &expected);
    fs::set_permissions(home.at(".config"), fs::Permissions::from_mode(0o700)).unwrap();
    assert!(matches!(result, Err(Failure::Io(_))), "{result:?}");
    assert_intact(&path);
    assert_eq!(home.trashed(), [vec![], Vec::<String>::new()]);
}

#[test]
fn restore_never_overwrites() {
    let home = Home::new("taken");
    let path = home.app(".config/zip");
    let id = home.store().trash(&path, &identity(&path)).unwrap();
    // Even an empty directory must stay.
    fs::create_dir(&path).unwrap();
    assert_eq!(home.store().restore(id), Err(Failure::PathTaken));
    assert_eq!(fs::read_dir(&path).unwrap().count(), 0);
    assert_intact(&home.at(".local/share/Trash/files/zip"));

    fs::remove_dir(&path).unwrap();
    assert_eq!(home.store().restore(id), Ok(path));
}

#[test]
fn restore_needs_the_same_trashed_directory() {
    let home = Home::new("emptied");
    let path = home.app(".config/zip");
    let id = home.store().trash(&path, &identity(&path)).unwrap();
    let trashed = home.at(".local/share/Trash/files/zip");
    let kept = home.at("kept");
    fs::rename(&trashed, &kept).unwrap();
    assert_eq!(home.store().restore(id), Err(Failure::NotInTrash));
    fs::create_dir(&trashed).unwrap();
    assert_eq!(home.store().restore(id), Err(Failure::NotInTrash));
    assert!(!path.exists());

    for id in [id + 1, 99] {
        assert_eq!(home.store().restore(id), Err(Failure::NothingToRestore));
    }
}

#[test]
fn unusable_journal_stops_everything() {
    let home = Home::new("journal");
    let path = home.app(".config/zip");
    let state = home.at(".local/state/bayterek");
    drop(home.store());

    let journal = state.join("journal.sqlite");
    fs::set_permissions(&journal, fs::Permissions::from_mode(0o400)).unwrap();
    let result = Store::open(&home.0).and_then(|store| store.trash(&path, &identity(&path)));
    assert!(matches!(result, Err(Failure::Journal(_))), "{result:?}");
    fs::set_permissions(&journal, fs::Permissions::from_mode(0o600)).unwrap();

    home.sql("PRAGMA user_version = 99");
    assert!(matches!(Store::open(&home.0), Err(Failure::Journal(_))));
    fs::write(&journal, "not a database, but long enough to look like one").unwrap();
    assert!(matches!(Store::open(&home.0), Err(Failure::Journal(_))));
    assert_intact(&path);
    assert_eq!(home.trashed(), [vec![], Vec::<String>::new()]);
}

#[test]
fn only_one_process_can_work() {
    let home = Home::new("lock");
    let _store = home.store();
    assert!(matches!(Store::open(&home.0), Err(Failure::Busy)));
}

#[test]
fn history_creates_nothing() {
    let home = Home::new("history");
    assert_eq!(history(&home.0), Ok(Vec::new()));
    assert_eq!(fs::read_dir(&home.0).unwrap().count(), 0);
}

#[test]
fn stopped_after_the_move_is_settled_as_done() {
    let home = Home::new("after-move");
    let path = home.app(".config/zip");
    let id = home.store().trash(&path, &identity(&path)).unwrap();
    home.sql("UPDATE actions SET state = 'pending'");
    assert_eq!(home.last().state, ActionState::Done);

    assert_eq!(home.store().restore(id), Ok(path));
    home.sql("UPDATE actions SET state = 'pending' WHERE kind = 'restore'");
    assert_eq!(home.last().state, ActionState::Done);
    assert_eq!(home.store().restore(id), Err(Failure::AlreadyRestored));
}

#[test]
fn only_a_finished_restore_counts() {
    let home = Home::new("restored");
    let path = home.app(".config/zip");
    let other = home.app(".cache/zip");
    let store = home.store();
    let id = store.trash(&path, &identity(&path)).unwrap();
    store.trash(&other, &identity(&other)).unwrap();
    home.app(".config/zip");
    assert_eq!(store.restore(id), Err(Failure::PathTaken));
    drop(store);
    let restored = || -> Vec<bool> {
        let actions = history(&home.0).unwrap();
        actions.iter().map(|action| action.restored).collect()
    };
    assert_eq!(restored(), [false; 3]);

    fs::remove_dir_all(&path).unwrap();
    assert_eq!(home.store().restore(id), Ok(path));
    assert_eq!(restored(), [true, false, false, false]);

    // While another process works, nothing is settled.
    let store = home.store();
    home.sql("UPDATE actions SET state = 'pending' WHERE id = 4");
    assert_eq!(restored(), [false; 4]);
    assert_eq!(home.last().state, ActionState::Pending);
    drop(store);
    assert_eq!(restored(), [true, false, false, false]);
}

#[test]
fn stopped_before_the_move_is_settled_as_failed() {
    let home = Home::new("before-move");
    let path = home.app(".config/zip");
    let store = home.store();
    let id = store.trash(&path, &identity(&path)).unwrap();
    // The state between writing the trash record and moving the directory.
    fs::rename(home.at(".local/share/Trash/files/zip"), &path).unwrap();
    drop(store);
    home.sql("UPDATE actions SET state = 'pending'");

    let action = home.last();
    assert_eq!(action.id, id);
    assert_eq!(action.state, ActionState::Failed(Failure::Interrupted));
    assert_intact(&path);
    assert_eq!(home.trashed(), [vec![], Vec::<String>::new()]);
}

#[test]
fn an_action_that_cannot_be_settled_does_not_stop_the_others() {
    let home = Home::new("unsettled");
    let path = home.app(".config/zip");
    let id = home.store().trash(&path, &identity(&path)).unwrap();
    home.sql("UPDATE actions SET state = 'pending'");
    let trash = home.at(".local/share/Trash");
    fs::rename(&trash, home.at("elsewhere")).unwrap();
    symlink(home.at("elsewhere"), &trash).unwrap();
    assert_eq!(home.last().state, ActionState::Pending);
    assert_eq!(home.store().restore(id), Err(Failure::NothingToRestore));

    fs::remove_file(&trash).unwrap();
    fs::rename(home.at("elsewhere"), &trash).unwrap();
    assert_eq!(home.store().restore(id), Ok(path));
}

/// The record of the trash lies beside what it should name, so only the name
/// itself can be refused.
#[test]
fn a_damaged_journal_does_not_lead_out_of_the_trash() {
    let home = Home::new("outside");
    let path = home.app(".config/zip");
    let keys = home.app(".ssh");
    let id = home.store().trash(&path, &identity(&path)).unwrap();
    let record = home.at(".ssh.trashinfo");
    fs::copy(home.at(".local/share/Trash/info/zip.trashinfo"), &record).unwrap();
    for name in ["../../../../.ssh", keys.to_str().unwrap()] {
        home.sql(&format!(
            "UPDATE actions SET state = 'done', inode = {}, trash_name = CAST('{name}' AS BLOB) \
             WHERE id = {id}",
            identity(&keys).inode
        ));
        assert_eq!(home.store().restore(id), Err(Failure::NotInTrash));
        assert_intact(&keys);

        // The next start looks for what the record names, too.
        home.sql(&format!(
            "UPDATE actions SET state = 'pending', inode = 1 WHERE id = {id}"
        ));
        fs::rename(&keys, home.at("elsewhere")).unwrap();
        drop(home.store());
        assert!(record.exists());
        fs::rename(home.at("elsewhere"), &keys).unwrap();
    }
}
