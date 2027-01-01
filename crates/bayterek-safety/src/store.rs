//! Moves directories to the trash and back.
//!
//! The trash follows the FreeDesktop Trash specification, so file managers can
//! show and restore the same items.

use std::ffi::{OsStr, OsString};
use std::fmt::Write as _;
use std::fs::{File, TryLockError};
use std::io::{ErrorKind, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use bayterek_core::Identity;
use std::thread;
use std::time::{Duration, Instant};

use rustix::fs::{AtFlags, Mode, OFlags};
use rustix::io::Errno;

use crate::changes::{Change, Changes};
use crate::directory::{identify, open_below, open_home, rename};
use crate::failure::Failure;
use crate::journal::{Action, ActionKind, ActionState, Journal};
use crate::place::is_plain;
use crate::protected::{Target, check_path};

const STATE: [&str; 3] = [".local", "state", "bayterek"];
const JOURNAL_FILE: &str = "journal.sqlite";
/// How long to wait for another process before giving up.
const PATIENCE: Duration = Duration::from_secs(2);
const LOCK_FILE: &str = "lock";
const TRASH: [&str; 3] = [".local", "share", "Trash"];
/// A name with `.10000.trashinfo` must fit into 255 bytes.
const MAX_TRASH_NAME: usize = 238;
const MAX_NAME_ATTEMPTS: u32 = 10_000;
/// Far more than an entry with the longest possible path needs.
const MAX_INFO_SIZE: u64 = 64 * 1024;

/// Access to the journal and the trash. Only one process can hold it.
pub struct Store {
    pub(crate) home_path: PathBuf,
    pub(crate) home: OwnedFd,
    pub(crate) journal: Journal,
    _lock: File,
}

pub(crate) struct Trash {
    pub(crate) files: OwnedFd,
    info: OwnedFd,
}

/// What the trash knows about an entry.
pub(crate) struct Record<'a> {
    pub(crate) path: &'a Path,
    pub(crate) time: &'a str,
    pub(crate) inode: u64,
}

impl Record<'_> {
    pub(crate) fn text(&self) -> String {
        info_text(self.path, self.time)
    }
}

/// Reads what an entry is, or fails if it is not of the right type.
type Identify = fn(&OwnedFd, &OsStr) -> Result<Identity, Errno>;

/// Lists all actions, oldest first. Creates nothing if there is no journal.
pub fn history(home: &Path) -> Result<Vec<Action>, Failure> {
    read(home, Journal::all)
}

/// Lists what the file browser changed, oldest first. Creates nothing if there
/// is no journal.
pub fn changes(home: &Path) -> Result<Vec<Change>, Failure> {
    read(home, |journal| Changes(journal.connection()).all())
}

fn read<T: Default>(
    home: &Path,
    read: impl FnOnce(&Journal) -> Result<T, Failure>,
) -> Result<T, Failure> {
    let mut journal = home.to_owned();
    journal.extend(STATE);
    journal.push(JOURNAL_FILE);
    match journal.symlink_metadata() {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(T::default()),
        _ => {}
    }
    match Store::open_within(home, Duration::ZERO) {
        Ok(store) => read(&store.journal),
        // A copy can take long. What it did so far can be shown already. The
        // same goes for a full disk, where nothing can be written.
        Err(Failure::Busy | Failure::Journal(_)) => read(&Journal::open_to_read(&journal)?),
        Err(error) => Err(error),
    }
}

impl Store {
    /// `home` must be a canonical path. Also settles actions that an earlier
    /// process could not finish.
    pub fn open(home: &Path) -> Result<Self, Failure> {
        // Another process may only want to read the history.
        Self::open_within(home, PATIENCE)
    }

    fn open_within(home: &Path, patience: Duration) -> Result<Self, Failure> {
        let journal_error = |error: &dyn std::fmt::Display| Failure::Journal(error.to_string());
        let home_fd = open_home(home).map_err(|error| journal_error(&error))?;
        let state = open_below(&home_fd, &STATE, true).map_err(|error| journal_error(&error))?;
        let lock = rustix::fs::openat(
            &state,
            LOCK_FILE,
            OFlags::RDWR | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::RUSR | Mode::WUSR,
        )
        .map_err(|error| journal_error(&error))?;
        let lock = File::from(lock);
        let start = Instant::now();
        while let Err(error) = lock.try_lock() {
            match error {
                TryLockError::WouldBlock if start.elapsed() < patience => {
                    thread::sleep(Duration::from_millis(20));
                }
                TryLockError::WouldBlock => return Err(Failure::Busy),
                TryLockError::Error(error) => return Err(journal_error(&error)),
            }
        }

        let mut path = home.to_owned();
        path.extend(STATE);
        path.push(JOURNAL_FILE);
        let store = Self {
            home_path: home.to_owned(),
            home: home_fd,
            journal: Journal::open(&path)?,
            _lock: lock,
        };
        store.recover()?;
        store.recover_changes()?;
        Ok(store)
    }

    /// Moves a directory to the trash if it is still the `expected` one.
    /// Returns the ID of the action.
    pub fn trash(&self, path: &Path, expected: &Identity) -> Result<i64, Failure> {
        self.trash_with(path, expected, || ())
    }

    /// Records that an action the user asked for was refused before it reached
    /// [`Self::trash`]. Returns the reason, or why it could not be recorded.
    pub fn refuse(&self, path: &Path, expected: &Identity, reason: Failure) -> Failure {
        self.journal
            .begin(ActionKind::Trash, path, expected.inode)
            .and_then(|action| self.finish(&action, Err(reason)))
            .err()
            .unwrap_or(Failure::Changed)
    }

    /// `before_move` runs between the last check and the move, for tests.
    fn trash_with(
        &self,
        path: &Path,
        expected: &Identity,
        before_move: impl FnOnce(),
    ) -> Result<i64, Failure> {
        let action = self
            .journal
            .begin(ActionKind::Trash, path, expected.inode)?;
        let result = self.move_to_trash(&action, path, expected, before_move);
        self.finish(&action, result)
    }

    fn move_to_trash(
        &self,
        action: &Action,
        path: &Path,
        expected: &Identity,
        before_move: impl FnOnce(),
    ) -> Result<(), Failure> {
        let target = check_path(&self.home_path, path)?;
        let parent = open_below(&self.home, target.parent, false)?;
        let trash = self.open_trash(true)?;
        if rustix::fs::fstat(&trash.files)?.st_dev as u64 != expected.device {
            return Err(Failure::OtherFilesystem);
        }

        let name = trash.reserve(&target.name, &record(action).text())?;
        let result = self
            .journal
            .set_trash_name(action.id, &name)
            .and_then(|()| match identify(&parent, &target.name) {
                Ok(identity) if identity == *expected => Ok(()),
                Ok(_) | Err(Errno::NOENT | Errno::NOTDIR) => Err(Failure::Changed),
                Err(error) => Err(error.into()),
            })
            .and_then(|()| {
                before_move();
                move_checked(
                    &parent,
                    &target.name,
                    &trash.files,
                    &name,
                    expected.inode,
                    identify,
                )
            });
        // The wrong directory is still in the trash, so its record must stay.
        if result.is_err() && result != Err(Failure::MovedWrongDirectory) {
            // A stale record harms nothing, the first failure matters more.
            let _ = trash.release(&name);
        }
        result
    }

    /// Moves a trashed directory back. Returns its path.
    pub fn restore(&self, id: i64) -> Result<PathBuf, Failure> {
        let trashed = self
            .journal
            .get(id)?
            .filter(|action| action.kind == ActionKind::Trash && action.state == ActionState::Done)
            .ok_or(Failure::NothingToRestore)?;
        if trashed.restored {
            return Err(Failure::AlreadyRestored);
        }
        let action = self
            .journal
            .begin(ActionKind::Restore(id), &trashed.path, trashed.inode)?;
        let result = self.move_back(&trashed);
        self.finish(&action, result)?;
        Ok(trashed.path)
    }

    fn move_back(&self, trashed: &Action) -> Result<(), Failure> {
        let target = check_path(&self.home_path, &trashed.path)?;
        let name = trashed.trash_name.as_deref().ok_or(Failure::NotInTrash)?;
        let trash = self.open_trash(false)?;
        if !trash.holds(name, &record(trashed), identify)? {
            return Err(Failure::NotInTrash);
        }
        let parent = open_below(&self.home, target.parent, false)?;
        move_checked(
            &trash.files,
            name,
            &parent,
            &target.name,
            trashed.inode,
            identify,
        )?;
        // The directory is back. A stale record in the trash harms nothing.
        let _ = trash.release(name);
        Ok(())
    }

    fn finish(&self, action: &Action, result: Result<(), Failure>) -> Result<i64, Failure> {
        let recorded = self.journal.finish(action.id, result.as_ref().copied());
        match (result, recorded) {
            (Ok(()), Err(error)) => Err(Failure::NotRecorded(error.detail().to_owned())),
            (Ok(()), Ok(())) => Ok(action.id),
            (Err(failure), _) => Err(failure),
        }
    }

    /// Finds out what happened to actions that have no result.
    fn recover(&self) -> Result<(), Failure> {
        for action in self.journal.all()? {
            if action.state != ActionState::Pending {
                continue;
            }
            let is_done = match action.kind {
                ActionKind::Trash => self.recover_trash(&action),
                ActionKind::Restore(_) => self.is_at_path(&action),
            };
            let result = match is_done {
                Ok(true) => Ok(()),
                Ok(false) => Err(&Failure::Interrupted),
                // Something cannot be read now, so ask again next time. The
                // other actions do not depend on it.
                Err(_) => continue,
            };
            self.journal.finish(action.id, result)?;
        }
        Ok(())
    }

    /// Returns whether the directory reached the trash.
    fn recover_trash(&self, action: &Action) -> Result<bool, Failure> {
        let Some(name) = action.trash_name.as_deref() else {
            return Ok(false);
        };
        let trash = match self.open_trash(false) {
            Ok(trash) => trash,
            Err(Failure::NotInTrash) => return Ok(false),
            Err(error) => return Err(error),
        };
        if trash.holds(name, &record(action), identify)? {
            return Ok(true);
        }
        // Remove our record only if it describes this action and no files.
        if trash.describes(name, &record(action))?
            && identify(&trash.files, name) == Err(Errno::NOENT)
        {
            trash.release(name)?;
        }
        Ok(false)
    }

    fn is_at_path(&self, action: &Action) -> Result<bool, Failure> {
        let target: Target = check_path(&self.home_path, &action.path)?;
        let identity = open_below(&self.home, target.parent, false)
            .and_then(|parent| identify(&parent, &target.name));
        match identity {
            Ok(identity) => Ok(identity.inode == action.inode),
            Err(Errno::NOENT | Errno::NOTDIR | Errno::LOOP) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    pub(crate) fn open_trash(&self, create: bool) -> Result<Trash, Failure> {
        let unusable = |error: Errno| match error {
            Errno::NOENT => Failure::NotInTrash,
            error => Failure::TrashUnusable(error.to_string()),
        };
        let owner = rustix::fs::fstat(&self.home)?.st_uid;
        let trash = open_below(&self.home, &TRASH, create).map_err(unusable)?;
        let files = open_below(&trash, &["files"], create).map_err(unusable)?;
        let info = open_below(&trash, &["info"], create).map_err(unusable)?;
        for directory in [&trash, &files, &info] {
            if rustix::fs::fstat(directory)?.st_uid != owner {
                return Err(Failure::TrashUnusable("it has another owner".to_owned()));
            }
        }
        Ok(Trash { files, info })
    }
}

impl Trash {
    /// Finds a free name and writes its record, as the specification requires
    /// before the files are moved.
    pub(crate) fn reserve(&self, name: &OsStr, info: &str) -> Result<OsString, Failure> {
        let name = shorten(name);
        for attempt in 1..=MAX_NAME_ATTEMPTS {
            let mut candidate = name.clone();
            if attempt > 1 {
                candidate.push(format!(".{attempt}"));
            }
            match rustix::fs::statat(&self.files, &candidate, AtFlags::SYMLINK_NOFOLLOW) {
                Err(Errno::NOENT) => {}
                Ok(_) => continue,
                Err(error) => return Err(error.into()),
            }
            let file = match rustix::fs::openat(
                &self.info,
                info_name(&candidate),
                OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC,
                Mode::RUSR | Mode::WUSR,
            ) {
                Ok(file) => file,
                Err(Errno::EXIST) => continue,
                Err(error) => return Err(error.into()),
            };
            let mut file = File::from(file);
            let written = file
                .write_all(info.as_bytes())
                .and_then(|()| file.sync_all());
            if let Err(error) = written {
                let _ = self.release(&candidate);
                return Err(error.into());
            }
            return Ok(candidate);
        }
        Err(Failure::TrashUnusable("no free name".to_owned()))
    }

    /// Removes the record of `name`, never its files.
    pub(crate) fn release(&self, name: &OsStr) -> Result<(), Failure> {
        rustix::fs::unlinkat(&self.info, info_name(name), AtFlags::empty())?;
        Ok(())
    }

    /// Removes the record of an entry that did not reach the trash.
    pub(crate) fn forget(&self, name: &OsStr, record: &Record<'_>) {
        let is_free = rustix::fs::statat(&self.files, name, AtFlags::SYMLINK_NOFOLLOW)
            .is_err_and(|error| error == Errno::NOENT);
        if is_free && self.describes(name, record) == Ok(true) {
            let _ = self.release(name);
        }
    }

    /// Whether the trash has the entry that `record` is about. The
    /// device number can change after a restart, so it is not compared.
    pub(crate) fn holds(
        &self,
        name: &OsStr,
        record: &Record<'_>,
        identify: Identify,
    ) -> Result<bool, Failure> {
        // The name comes from the journal, which can be damaged.
        if !is_plain(name) {
            return Ok(false);
        }
        match identify(&self.files, name) {
            Ok(identity) => Ok(identity.inode == record.inode && self.describes(name, record)?),
            Err(Errno::NOENT | Errno::NOTDIR) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    /// Whether the trash has exactly this record for `name`.
    fn describes(&self, name: &OsStr, record: &Record<'_>) -> Result<bool, Failure> {
        if !is_plain(name) {
            return Ok(false);
        }
        let file = match rustix::fs::openat(
            &self.info,
            info_name(name),
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        ) {
            Ok(file) => File::from(file),
            Err(Errno::NOENT | Errno::LOOP) => return Ok(false),
            Err(error) => return Err(error.into()),
        };
        let mut text = Vec::new();
        file.take(MAX_INFO_SIZE).read_to_end(&mut text)?;
        Ok(text == record.text().as_bytes())
    }
}

/// Moves an entry and checks that it was the right one. Otherwise moves it
/// back, because something replaced it just before the move.
pub(crate) fn move_checked(
    from: &OwnedFd,
    name: &OsStr,
    to: &OwnedFd,
    new_name: &OsStr,
    inode: u64,
    identify: Identify,
) -> Result<(), Failure> {
    rename(from, name, to, new_name).map_err(|error| match error {
        Errno::EXIST | Errno::NOTEMPTY => Failure::PathTaken,
        Errno::NOENT => Failure::Changed,
        Errno::XDEV => Failure::OtherFilesystem,
        error => error.into(),
    })?;
    if identify(to, new_name).is_ok_and(|identity| identity.inode == inode) {
        // Best effort: write the move to disk before the journal says "done".
        let _ = rustix::fs::fsync(to);
        let _ = rustix::fs::fsync(from);
        return Ok(());
    }
    match rename(to, new_name, from, name) {
        Ok(()) => Err(Failure::Changed),
        Err(_) => Err(Failure::MovedWrongDirectory),
    }
}

fn record(action: &Action) -> Record<'_> {
    Record {
        path: &action.path,
        time: &action.time,
        inode: action.inode,
    }
}

/// Leaves room for a number and for the ending of the record.
fn shorten(name: &OsStr) -> OsString {
    let bytes = name.as_bytes();
    let mut end = bytes.len().min(MAX_TRASH_NAME);
    // Do not cut a UTF-8 letter in two. It has at most four bytes, but a name
    // that is no text can have any number of such bytes.
    if end < bytes.len() {
        let is_start = |&at: &usize| bytes[at] & 0xC0 != 0x80;
        end = (end - 3..=end).rev().find(is_start).unwrap_or(end);
    }
    OsStr::from_bytes(&bytes[..end]).to_owned()
}

fn info_name(name: &OsStr) -> OsString {
    let mut info = name.to_owned();
    info.push(".trashinfo");
    info
}

fn info_text(path: &Path, time: &str) -> String {
    let mut text = "[Trash Info]\nPath=".to_owned();
    for &byte in path.as_os_str().as_bytes() {
        if byte.is_ascii_alphanumeric() || b"/-_.~".contains(&byte) {
            text.push(char::from(byte));
        } else {
            let _ = write!(text, "%{byte:02X}");
        }
    }
    let _ = writeln!(text, "\nDeletionDate={time}");
    text
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn info_escapes_the_path() {
        assert_eq!(
            info_text(Path::new("/home/a b/ç%\n"), "2026-12-31T10:00:00"),
            "[Trash Info]\nPath=/home/a%20b/%C3%A7%25%0A\nDeletionDate=2026-12-31T10:00:00\n"
        );
    }

    #[test]
    fn a_directory_swapped_before_the_move_is_put_back() {
        let home = std::env::current_exe()
            .unwrap()
            .with_extension(format!("safety-swap-{}", std::process::id()));
        let path = home.join(".config/zip");
        fs::create_dir_all(&path).unwrap();
        let store = Store::open(&home).unwrap();
        let parent = open_below(&store.home, &[".config"], false).unwrap();
        let expected = identify(&parent, OsStr::new("zip")).unwrap();

        let result = store.trash_with(&path, &expected, || {
            fs::rename(&path, home.join(".config/moved")).unwrap();
            fs::create_dir(&path).unwrap();
            fs::write(path.join("new"), "x").unwrap();
        });
        let kept = path.join("new").exists() && home.join(".config/moved").exists();
        let trash = home.join(".local/share/Trash");
        let left_in_trash =
            ["files", "info"].map(|name| fs::read_dir(trash.join(name)).unwrap().count());
        fs::remove_dir_all(&home).unwrap();

        assert_eq!(result, Err(Failure::Changed));
        assert!(kept);
        assert_eq!(left_in_trash, [0, 0]);
    }
}
