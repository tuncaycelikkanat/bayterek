//! Random sequences of changes in a small home directory. After every step the
//! whole tree, the trash and the journal must be exactly as expected.
//!
//! `RANDOM_SEED` and `RANDOM_RUNS` repeat one run or try many more.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::path::{Path, PathBuf};

use bayterek_core::Identity;
use bayterek_safety::{ActionKind, ActionState, Change, ChangeKind, Failure, Seen, Store};
use rusqlite::Connection;
use rustix::fs::{CWD, FileType, Mode};

/// Few, because every change waits for the disk.
const RUNS: u64 = 5;
const STEPS: usize = 30;
const JOURNAL: &str = ".local/state/bayterek/journal.sqlite";
const TRASH: &str = ".local/share/Trash/files";
const INFO: &str = ".local/share/Trash/info";
/// These stay where they are, whatever happens.
const FIXED: [&str; 5] = [
    ".ssh",
    ".ssh/key",
    ".config",
    ".config/user-dirs.dirs",
    "Music",
];

/// What identifies an entry: inode, permissions, time and contents.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Node {
    inode: u64,
    mode: u32,
    /// Not for folders, because their entries come and go.
    time: Option<(i64, i64)>,
    contents: Vec<u8>,
}

/// Everything in the home directory and in the trash, by relative path.
type Tree = BTreeMap<PathBuf, Node>;

struct Random(u64);

impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut value = self.0;
        value = (value ^ (value >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((value ^ (value >> 31)) % limit as u64) as usize
    }

    fn pick<'a, T: ?Sized>(&mut self, from: &[&'a T]) -> &'a T {
        from[self.below(from.len())]
    }
}

struct World {
    home: PathBuf,
    random: Random,
    store: Option<Store>,
    /// Whether something else moved entries since the last change.
    is_meddled: bool,
    /// What happened so far, for the message of a failed test.
    log: Vec<String>,
}

impl Drop for World {
    fn drop(&mut self) {
        for (path, node) in tree(&self.home) {
            if node.mode & 0o170_000 == 0o040_000 {
                let _ =
                    fs::set_permissions(self.home.join(path), fs::Permissions::from_mode(0o700));
            }
        }
        let _ = fs::remove_dir_all(&self.home);
    }
}

fn tree(home: &Path) -> Tree {
    fn walk(folder: &Path, home: &Path, tree: &mut Tree) {
        for entry in fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            let metadata = path.symlink_metadata().unwrap();
            let relative = path.strip_prefix(home).unwrap().to_owned();
            if relative == Path::new(".local/state") || relative == Path::new(INFO) {
                continue;
            }
            let kind = metadata.file_type();
            let contents = if kind.is_symlink() {
                fs::read_link(&path).unwrap().into_os_string().into_vec()
            } else if kind.is_file() {
                fs::read(&path).unwrap()
            } else {
                Vec::new()
            };
            if kind.is_dir() {
                walk(&path, home, tree);
            }
            if TRASH != relative.to_str().unwrap_or("") && !Path::new(TRASH).starts_with(&relative)
            {
                let time = (!kind.is_dir()).then(|| (metadata.mtime(), metadata.mtime_nsec()));
                let (inode, mode) = (metadata.ino(), metadata.mode());
                tree.insert(
                    relative,
                    Node {
                        inode,
                        mode,
                        time,
                        contents,
                    },
                );
            }
        }
    }
    let mut result = Tree::new();
    walk(home, home, &mut result);
    result
}

/// The tree after `from` became `to`, with everything in it.
fn moved(tree: &Tree, from: &Path, to: &Path) -> Tree {
    assert!(
        tree.contains_key(from) && !tree.contains_key(to),
        "{from:?} to {to:?}"
    );
    let rename = |path: &PathBuf| match path.strip_prefix(from) {
        Ok(rest) if rest.as_os_str().is_empty() => to.to_owned(),
        Ok(rest) => to.join(rest),
        Err(_) => path.clone(),
    };
    tree.iter()
        .map(|(path, node)| (rename(path), node.clone()))
        .collect()
}

fn is_trashed(path: &Path) -> bool {
    path.starts_with(TRASH)
}

fn at_home(tree: &Tree) -> Tree {
    let nodes = tree.iter().filter(|(path, _)| !is_trashed(path));
    nodes
        .map(|(path, node)| (path.clone(), node.clone()))
        .collect()
}

/// The entries of the trash that `new` has and `old` does not have.
fn added_to_trash(old: &Tree, new: &Tree) -> Vec<PathBuf> {
    let is_top = |path: &&PathBuf| path.parent() == Some(Path::new(TRASH));
    let added = new
        .keys()
        .filter(is_top)
        .filter(|path| !old.contains_key(*path));
    added.cloned().collect()
}

fn identity(metadata: &fs::Metadata) -> Identity {
    Identity {
        device: metadata.dev(),
        inode: metadata.ino(),
        modified: (metadata.mtime(), metadata.mtime_nsec()),
    }
}

/// How the trash describes an entry.
fn record(path: &Path, time: &str) -> String {
    let path = path.as_os_str().as_bytes().iter().map(|&byte| match byte {
        b'/' | b'-' | b'_' | b'.' | b'~' => char::from(byte).to_string(),
        byte if byte.is_ascii_alphanumeric() => char::from(byte).to_string(),
        byte => format!("%{byte:02X}"),
    });
    let path = path.collect::<String>();
    format!("[Trash Info]\nPath={path}\nDeletionDate={time}\n")
}

fn names(path: &Path) -> Vec<OsString> {
    path.iter().map(OsStr::to_owned).collect()
}

impl World {
    fn new(seed: u64) -> Self {
        let home = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .canonicalize()
            .unwrap()
            .join(format!("random-{}-{seed}", std::process::id()));
        for folder in [
            "a/sub/deep",
            "b/empty",
            "Music",
            ".ssh",
            ".config",
            "locked",
        ] {
            fs::create_dir_all(home.join(folder)).unwrap();
        }
        for (path, text) in [
            ("note", "text"),
            ("a/note", "another"),
            ("a/sub/film (2).tar.gz", "film"),
            ("a/sub/deep/-rf", ""),
            ("b/ line\nbreak ", "odd"),
            ("b/Note", "case"),
            ("locked/in", "stays"),
            (".hidden", "hidden"),
            (".ssh/key", "key"),
            (".config/user-dirs.dirs", "XDG_MUSIC_DIR=\"$HOME/Music\"\n"),
        ] {
            fs::write(home.join(path), text).unwrap();
        }
        let long = [&[b'x'; 200][..], &[0xFF; 55]].concat();
        for name in [&b"bad\xFF\x80"[..], &long, "ş".repeat(127).as_bytes()] {
            fs::write(home.join("b").join(OsStr::from_bytes(name)), name).unwrap();
        }
        fs::hard_link(home.join("note"), home.join("b/twin")).unwrap();
        symlink("../a", home.join("b/link")).unwrap();
        symlink("nowhere", home.join("a/dead")).unwrap();
        rustix::fs::mknodat(CWD, home.join("a/sub/pipe"), FileType::Fifo, Mode::RWXU, 0).unwrap();
        let locked = fs::Permissions::from_mode(0o555);
        fs::set_permissions(home.join("locked"), locked).unwrap();
        let (random, log) = (Random(seed), Vec::new());
        Self {
            home,
            random,
            store: None,
            is_meddled: false,
            log,
        }
    }

    fn store(&mut self) -> &Store {
        let home = &self.home;
        self.store.get_or_insert_with(|| Store::open(home).unwrap())
    }

    fn changes(&mut self) -> Vec<Change> {
        self.store().changes().unwrap()
    }

    fn entry(&mut self, tree: &Tree) -> PathBuf {
        let paths: Vec<_> = tree.keys().filter(|path| !is_trashed(path)).collect();
        paths[self.random.below(paths.len())].clone()
    }

    /// Usually a folder, but also something that is none.
    fn folder(&mut self, tree: &Tree) -> PathBuf {
        if self.random.below(8) == 0 {
            return self.entry(tree);
        }
        let is_folder = |(path, node): &(&PathBuf, &Node)| {
            node.mode & 0o170_000 == 0o040_000 && !is_trashed(path)
        };
        let folders: Vec<_> = tree
            .iter()
            .filter(is_folder)
            .map(|(path, _)| path)
            .collect();
        let at = self.random.below(folders.len() + 1);
        folders
            .get(at)
            .map_or(PathBuf::new(), |path| path.to_path_buf())
    }

    fn name(&mut self) -> String {
        let long = "ü".repeat(127);
        let names = [
            "note",
            "Note",
            "NOTE",
            "a",
            "-rf",
            ".x",
            " ",
            "",
            "..",
            "a/b",
            "a\nb",
            "new",
            "n w",
            "film (2).tar.gz",
            "ğ",
            &long,
            ".ssh",
            ".config",
            "Music",
            "music",
            "locked",
        ];
        self.random.pick(&names).to_owned()
    }

    /// Runs one change and checks it.
    fn change(&mut self) {
        let before = tree(&self.home);
        self.is_meddled = false;
        let count = self.changes().len();
        let from = self.entry(&before);
        let metadata = fs::symlink_metadata(self.home.join(&from)).unwrap();
        let mut identity = identity(&metadata);
        // Sometimes the user saw another state of it.
        let is_stale = self.random.below(12) == 0;
        identity.modified.1 += i64::from(is_stale);
        let to = self.folder(&before);
        let name = self.name();
        let what = self.random.below(5);
        self.log.push(format!(
            "change {what}: {from:?} {to:?} {name:?} stale {is_stale}"
        ));
        let (folder, into) = (names(from.parent().unwrap()), names(&to));
        let seen = Seen {
            folder: &folder,
            name: from.file_name().unwrap(),
            identity: Some(&identity),
        };
        let mut left = self.random.below(12);
        let ending = self.random.below(4);
        let store = self.store();
        let result = match what {
            0 => store.create_folder(&into, &name),
            1 => store.rename(seen, &name),
            2 => store.move_into(seen, &into),
            3 => store.discard(seen),
            _ => {
                let mut progress = |_| {
                    left = left.saturating_sub(1);
                    match ending {
                        0 if left == 0 => false,
                        1 if left == 0 => resume_unwind(Box::new("killed")),
                        _ => true,
                    }
                };
                let copy = || {
                    store
                        .copy_into(seen, &into, &mut progress)
                        .map(|(id, _)| id)
                };
                catch_unwind(AssertUnwindSafe(copy)).unwrap_or_else(|_| {
                    // Like a new start after the program was killed.
                    self.store = None;
                    Err(Failure::Interrupted)
                })
            }
        };
        self.log.push(format!("  {result:?}"));
        let changes = self.changes();
        let after = tree(&self.home);
        let new = &changes[count..];
        assert!(
            !is_stale || what == 0 || result.is_err(),
            "it was another state"
        );
        match result {
            Err(failure) => {
                assert!(
                    matches!(new[0].state, ActionState::Failed(_)),
                    "{failure:?}"
                );
                self.check_failed(&before, &after, what == 4);
                let is_reached = before
                    .get(&to)
                    .is_none_or(|node| node.mode & 0o170_000 == 0o040_000);
                let may_change = is_stale || !is_reached || what == 4 && ending == 1;
                assert!(failure != Failure::Changed || may_change, "nothing changed");
            }
            Ok(id) => {
                assert_eq!(
                    (new.len(), new[0].id, &new[0].state),
                    (1, id, &ActionState::Done)
                );
                self.check_done(&before, &after, &new[0]);
                if self.random.below(3) == 0 {
                    let undone = self.store().undo(id);
                    self.log.push(format!("  taken back: {undone:?}"));
                    undone.unwrap();
                    assert_eq!(at_home(&tree(&self.home)), at_home(&before));
                }
            }
        }
    }

    /// Only an incomplete copy leaves something, and only in the trash.
    fn check_failed(&self, before: &Tree, after: &Tree, is_copy: bool) {
        let mut rest = after.clone();
        for part in added_to_trash(before, after) {
            let name = part.file_name().unwrap().as_bytes();
            assert!(is_copy && name.starts_with(b".bayterek-copy-"), "{part:?}");
            rest.retain(|path, _| !path.starts_with(&part));
        }
        assert_eq!(&rest, before);
    }

    fn check_done(&self, before: &Tree, after: &Tree, change: &Change) {
        let below = |path: &Path| path.strip_prefix(&self.home).unwrap().to_owned();
        let path = below(&change.path);
        match &change.kind {
            ChangeKind::Create => {
                let mut rest = after.clone();
                assert!(
                    rest.remove(&path)
                        .is_some_and(|node| node.mode & 0o170_000 == 0o040_000)
                );
                assert_eq!(&rest, before);
            }
            ChangeKind::Move(to) => assert_eq!(&moved(before, &path, &below(to)), after),
            ChangeKind::Copy(to) => {
                let to = below(to);
                let mut rest = after.clone();
                rest.retain(|path, _| !path.starts_with(&to));
                assert_eq!(&rest, before);
                let part = |tree: &Tree, top: &Path| -> Vec<_> {
                    let nodes = tree.iter().filter(|(path, _)| path.starts_with(top));
                    nodes
                        .map(|(path, node)| {
                            let is_link = node.mode & 0o170_000 == 0o120_000;
                            let time = node.time.filter(|_| !is_link);
                            let mode = node.mode | if node.time.is_none() { 0o700 } else { 0 };
                            (
                                path.strip_prefix(top).unwrap().to_owned(),
                                mode,
                                time,
                                node.contents.clone(),
                            )
                        })
                        .collect()
                };
                assert_eq!(part(before, &path), part(after, &to));
            }
            ChangeKind::Trash => {
                let added = added_to_trash(before, after);
                assert_eq!(added.len(), 1);
                assert_eq!(&moved(before, &path, &added[0]), after);
            }
            ChangeKind::Restore => {
                let left = added_to_trash(after, before);
                assert_eq!(left.len(), 1);
                assert_eq!(&moved(before, &left[0], &path), after);
            }
        }
    }

    /// Takes back any earlier change, also one that cannot be taken back.
    fn undo(&mut self) {
        let changes = self.changes();
        if changes.is_empty() {
            return;
        }
        let change = &changes[self.random.below(changes.len())];
        // The page does not offer this for an incomplete copy.
        if change.kind == ChangeKind::Trash
            && change.path.to_string_lossy().contains("/.bayterek-copy-")
        {
            return;
        }
        let before = tree(&self.home);
        self.is_meddled = self.is_meddled && !change.can_undo();
        let result = self.store().undo(change.id);
        self.log.push(format!("undo {}: {result:?}", change.id));
        let after = tree(&self.home);
        let now = self.changes();
        assert!(result.is_err() || change.can_undo());
        assert_eq!(now.len() - changes.len(), usize::from(change.can_undo()));
        if result.is_ok() {
            self.check_done(&before, &after, &now[changes.len()]);
            assert!(now.iter().any(|now| now.id == change.id && now.undone));
        } else {
            self.check_failed(&before, &after, false);
        }
    }

    /// The program was killed right before it could write the result.
    fn forget_result(&mut self) {
        let Some(last) = self.changes().pop() else {
            return;
        };
        self.store = None;
        let journal = Connection::open(self.home.join(JOURNAL)).unwrap();
        let sql = "UPDATE changes SET state = 'pending', code = '', detail = '' WHERE id = ?";
        journal.execute(sql, [last.id]).unwrap();
        drop(journal);
        self.log.push(format!("killed during {}", last.id));
        let before = tree(&self.home);
        let settled = self.changes().pop().unwrap();
        self.log.push(format!("  {:?}", settled.state));
        let is_done = |change: &Change| change.state == ActionState::Done;
        // What moved since then can hide what happened. An undo that failed
        // because the entry was already back counts as done.
        let may_differ = self.is_meddled || !is_done(&last) && last.undoes.is_some();
        assert!(is_done(&last) == is_done(&settled) || may_differ);
        assert_eq!(tree(&self.home), before);
    }

    /// The cleanup shares the trash with the file browser.
    fn clean(&mut self) {
        self.is_meddled = true;
        let path = Path::new(".config/zip");
        let before = tree(&self.home);
        let actions = bayterek_safety::history(&self.home).unwrap();
        let trashed = actions
            .iter()
            .rfind(|action| action.kind == ActionKind::Trash);
        let id = trashed.map_or(0, |action| action.id);
        let Ok(metadata) = fs::symlink_metadata(self.home.join(path)) else {
            let result = self.store().restore(id);
            self.log.push(format!("cleanup restores {id}: {result:?}"));
            let after = tree(&self.home);
            if result.is_ok() {
                let left = added_to_trash(&after, &before);
                assert_eq!(moved(&before, &left[0], path), after);
            } else {
                assert_eq!(after, before);
                fs::create_dir(self.home.join(path)).unwrap();
                fs::write(self.home.join(path).join("settings"), "zip").unwrap();
            }
            return;
        };
        let identity = identity(&metadata);
        let whole = self.home.join(path);
        let result = self.store().trash(&whole, &identity);
        self.log.push(format!("cleanup: {result:?}"));
        let after = tree(&self.home);
        if result.is_ok() {
            assert_eq!(
                moved(&before, path, &added_to_trash(&before, &after)[0]),
                after
            );
        } else {
            assert_eq!(after, before);
        }
    }

    /// Another program does something. Nothing here is checked.
    fn meddle(&mut self) {
        let now = tree(&self.home);
        let entry = self.entry(&now);
        if FIXED
            .iter()
            .any(|fixed| Path::new(fixed).starts_with(&entry))
            || entry.starts_with(".ssh")
        {
            return;
        }
        let folder = self.folder(&now);
        if folder.starts_with(".ssh") {
            return;
        }
        let (path, folder) = (self.home.join(&entry), self.home.join(folder));
        let is_file = now[&entry].mode & 0o170_000 == 0o100_000;
        let what = self.random.below(7);
        let name = self.random.pick(&["note", "a", "new", "Note", "n w"]);
        let trashed: Vec<_> = now
            .keys()
            .filter(|path| path.parent() == Some(Path::new(TRASH)))
            .collect();
        self.is_meddled = true;
        // Each of them may fail.
        let _ = match what {
            0 if is_file => fs::write(&path, format!("written {}", self.log.len())),
            1 if !entry.starts_with(".config") => {
                let target = folder.join(name);
                if target.symlink_metadata().is_err() {
                    fs::rename(&path, target)
                } else {
                    Ok(())
                }
            }
            2 if is_file => fs::remove_file(&path),
            3 => fs::create_dir(folder.join(name)),
            4 if is_file => fs::hard_link(&path, folder.join(name)),
            5 if is_file => fs::remove_file(&path).and_then(|()| fs::write(&path, "new file")),
            6 if !trashed.is_empty() => {
                // Another file manager takes something out of the trash.
                let trashed = trashed[self.random.below(trashed.len())];
                let target = folder.join(name);
                if target.symlink_metadata().is_err()
                    && fs::rename(self.home.join(trashed), target).is_ok()
                {
                    let mut info = trashed.file_name().unwrap().to_owned();
                    info.push(".trashinfo");
                    fs::remove_file(self.home.join(INFO).join(info))
                } else {
                    Ok(())
                }
            }
            _ => Ok(()),
        };
        self.log.push(format!(
            "other program {what}: {entry:?} {folder:?} {name:?}"
        ));
    }

    fn check(&mut self, fixed: &[Node]) {
        let tree = tree(&self.home);
        assert_eq!(
            FIXED.map(|path| tree[Path::new(path)].clone()).as_slice(),
            fixed
        );
        assert_eq!(
            tree.keys().filter(|path| path.starts_with(".ssh")).count(),
            2
        );
        for path in tree.keys().filter(|path| !is_trashed(path)) {
            let name = path.file_name().unwrap().as_bytes();
            assert!(!name.starts_with(b".bayterek-copy-"), "{path:?} is left");
        }
        // Everything in the trash has its record, and the journal knows it.
        let is_top = |path: &&PathBuf| path.parent() == Some(Path::new(TRASH));
        let trashed: BTreeSet<_> = tree
            .keys()
            .filter(is_top)
            .map(|path| path.file_name().unwrap().to_owned())
            .collect();
        let changes = self.changes();
        assert!(
            changes
                .iter()
                .all(|change| change.state != ActionState::Pending)
        );
        let actions = bayterek_safety::history(&self.home).unwrap();
        let known: BTreeSet<_> = changes
            .iter()
            .filter(|change| change.kind == ChangeKind::Trash && !change.undone)
            .filter(|change| change.state == ActionState::Done)
            .map(|change| record(&change.path, &change.time))
            .chain(
                actions
                    .iter()
                    .map(|action| record(&action.path, &action.time)),
            )
            .collect();
        let mut records = BTreeSet::new();
        for entry in fs::read_dir(self.home.join(INFO)).into_iter().flatten() {
            let path = entry.unwrap().path();
            let text = fs::read_to_string(&path).unwrap();
            assert!(known.contains(&text), "{path:?}: {text}");
            records.insert(path.file_stem().unwrap().to_owned());
        }
        assert_eq!(records, trashed);
    }

    fn run(&mut self) {
        let start = tree(&self.home);
        let fixed = FIXED.map(|path| start[Path::new(path)].clone());
        for _ in 0..STEPS {
            match self.random.below(10) {
                0..5 => self.change(),
                5..7 => self.undo(),
                7 => self.meddle(),
                8 => self.forget_result(),
                _ => self.clean(),
            }
            self.check(&fixed);
        }
    }
}

#[test]
fn random_changes_lose_nothing() {
    let number = |name| {
        std::env::var(name)
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
    };
    let first = number("RANDOM_SEED").unwrap_or(1);
    let mut failed = 0;
    for seed in first..first + number("RANDOM_RUNS").unwrap_or(RUNS) {
        let mut world = World::new(seed);
        if catch_unwind(AssertUnwindSafe(|| world.run())).is_err() {
            eprintln!(
                "RANDOM_SEED={seed} RANDOM_RUNS=1\n{}\n",
                world.log.join("\n")
            );
            failed += 1;
        }
    }
    assert_eq!(failed, 0);
}
