//! What the file browser can change: new folders, moves, copies, the trash and undo.
//!
//! Nothing is ever deleted or replaced. Every step is recorded before it
//! happens, and an entry moves only if it is still the one that was shown.

use std::ffi::{OsStr, OsString};
use std::os::fd::OwnedFd;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use bayterek_core::Identity;
use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags};
use rustix::io::Errno;

use crate::changes::{Change, ChangeKind, Changes};
use crate::copy::{Copier, MAX_DEPTH, Progress, free_name};
use crate::directory::{Mark, identify_entry, mark, open_below};
use crate::failure::{Failure, gone};
use crate::journal::ActionState;
use crate::place::{Place, Rules, check_name};
use crate::store::{Record, Store, Trash, move_checked};

/// An entry as the user saw it. `folder` has the names that lead to it from the
/// home directory.
#[derive(Debug, Clone, Copy)]
pub struct Seen<'a> {
    pub folder: &'a [OsString],
    pub name: &'a OsStr,
    /// `None` if another filesystem starts there, so that nobody looked at it.
    pub identity: Option<&'a Identity>,
}

/// Tells for each entry of a folder whether [`Store`] would refuse to move it.
pub fn locked<'a>(
    home: &Path,
    folder: &[OsString],
    names: impl Iterator<Item = &'a OsStr>,
) -> Result<Vec<bool>, Failure> {
    Ok(Rules::load(home)?.locked(folder, names))
}

/// How to recognize an entry right before it moves.
#[derive(Clone, Copy)]
enum Expected<'a> {
    /// Nothing about it may have changed since the user saw it.
    Same(&'a Identity),
    /// It is the one that an earlier change moved. Its contents may differ.
    Marked(Mark),
}

impl Expected<'_> {
    fn check(&self, parent: &OwnedFd, name: &OsStr) -> Result<(), Failure> {
        let is_same = match self {
            Self::Same(identity) => identify_entry(parent, name).map(|found| found == **identity),
            Self::Marked(expected) => mark(parent, name).map(|found| found == *expected),
        };
        match is_same {
            Ok(true) => Ok(()),
            Ok(false) => Err(Failure::Changed),
            Err(error) => Err(gone(error)),
        }
    }
}

const UNKNOWN: Mark = Mark {
    inode: 0,
    kind: 0,
    born: 0,
};

/// The type of a folder in a [`Mark`].
const DIRECTORY: u32 = 0o040_000;
const LINK: u32 = 0o120_000;
const MAX_ATTEMPTS: u32 = 5;

/// What happened to a change that has no result.
enum Outcome {
    Done,
    NotDone,
    Unclear,
}

impl Store {
    /// All changes, oldest first.
    pub fn changes(&self) -> Result<Vec<Change>, Failure> {
        self.log().all()
    }

    pub fn change(&self, id: i64) -> Result<Option<Change>, Failure> {
        self.log().get(id)
    }

    /// Makes an empty folder. Returns the ID of the change.
    pub fn create_folder(&self, folder: &[OsString], name: &str) -> Result<i64, Failure> {
        let place = check_name(name).and_then(|name| Ok(Place::new(folder, name)?));
        // A bad name makes no path, so the record has the folder.
        let path = match &place {
            Ok(place) => place.path(&self.home_path),
            Err(_) => self.home_path.join(folder.iter().collect::<PathBuf>()),
        };
        let change = self
            .log()
            .begin(&ChangeKind::Create, &path, UNKNOWN, None, None)?;
        let result = place.and_then(|place| self.create(&change, &place));
        self.settle(&change, result)
    }

    fn create(&self, change: &Change, place: &Place) -> Result<(), Failure> {
        Rules::load(&self.home_path)?.check_new(place)?;
        let parent = open_below(&self.home, &place.folder, false).map_err(gone)?;
        rustix::fs::mkdirat(&parent, &place.name, Mode::from_raw_mode(0o777)).map_err(|error| {
            match error {
                Errno::EXIST => Failure::PathTaken,
                error => error.into(),
            }
        })?;
        // From here on the folder exists, whatever fails.
        mark(&parent, &place.name)
            .map_err(Failure::from)
            .and_then(|mark| self.log().set_mark(change.id, mark))
            .map_err(|error| Failure::NotRecorded(error.detail().to_owned()))?;
        let _ = rustix::fs::fsync(&parent);
        Ok(())
    }

    /// Gives an entry another name in the same folder.
    pub fn rename(&self, seen: Seen<'_>, name: &str) -> Result<i64, Failure> {
        let to = check_name(name).and_then(|name| Ok(Place::new(seen.folder, name)?));
        self.move_from(seen, to, || ())
    }

    /// Moves an entry into another folder of the same filesystem.
    pub fn move_into(&self, seen: Seen<'_>, folder: &[OsString]) -> Result<i64, Failure> {
        let to = Place::new(folder, seen.name).map_err(Failure::from);
        self.move_from(seen, to, || ())
    }

    /// `before_check` runs right before the last check, for tests.
    fn move_from(
        &self,
        seen: Seen<'_>,
        to: Result<Place, Failure>,
        before_check: impl FnOnce(),
    ) -> Result<i64, Failure> {
        let from = Place::new(seen.folder, seen.name)?;
        let path = from.path(&self.home_path);
        // With a bad name, it stays where it is.
        let destination = to.as_ref().unwrap_or(&from).path(&self.home_path);
        let (change, ready) = self.begin(ChangeKind::Move(destination), &path, &from, seen)?;
        let result = ready.and_then(|()| {
            let expected = Expected::Same(seen.identity.ok_or(Failure::Mounted)?);
            self.relocate(&from, &to?, change.mark.inode, expected, before_check)
        });
        self.settle(&change, result)
    }

    /// Moves an entry to the trash.
    pub fn discard(&self, seen: Seen<'_>) -> Result<i64, Failure> {
        self.discard_with(seen, || ())
    }

    /// `before_check` runs right before the last check, for tests.
    fn discard_with(&self, seen: Seen<'_>, before_check: impl FnOnce()) -> Result<i64, Failure> {
        let from = Place::new(seen.folder, seen.name)?;
        let path = from.path(&self.home_path);
        let (change, ready) = self.begin(ChangeKind::Trash, &path, &from, seen)?;
        let result = ready.and_then(|()| {
            let expected = Expected::Same(seen.identity.ok_or(Failure::Mounted)?);
            Rules::load(&self.home_path)?.check_entry(&from)?;
            let parent = open_below(&self.home, &from.folder, false).map_err(gone)?;
            self.put_in_trash(&change, &parent, &from.name, expected, before_check)
        });
        self.settle(&change, result)
    }

    /// Copies an entry into a folder of the same filesystem. If its name is
    /// taken, the copy gets a number. Returns the ID and the name of the copy.
    pub fn copy_into(
        &self,
        seen: Seen<'_>,
        folder: &[OsString],
        progress: Progress<'_>,
    ) -> Result<(i64, OsString), Failure> {
        let from = Place::new(seen.folder, seen.name)?;
        let mut to = Place::new(folder, seen.name)?;
        let look = || {
            let identity = seen.identity.ok_or(Failure::Mounted)?;
            let rules = Rules::load(&self.home_path)?;
            rules.check_original(&from)?;
            rules.check_folder(&to.folder)?;
            if from.contains(&to.folder) {
                return Err(Failure::IntoItself);
            }
            let parent = open_below(&self.home, &from.folder, false).map_err(gone)?;
            let target = open_below(&self.home, &to.folder, false).map_err(gone)?;
            // Without a trash there, a copy could neither be stopped nor undone.
            check_device(&self.open_trash(true)?, &target)?;
            Expected::Same(identity).check(&parent, &from.name)?;
            let is_folder = mark(&parent, &from.name)?.kind == DIRECTORY;
            let name = free_name(&target, &from.name, is_folder)?;
            Ok((parent, target, name, identity))
        };
        let looked = look();
        if let Ok((_, _, name, _)) = &looked {
            to.name.clone_from(name);
        }
        let kind = ChangeKind::Copy(to.path(&self.home_path));
        let path = from.path(&self.home_path);
        let change = self.log().begin(&kind, &path, UNKNOWN, None, None)?;
        let result = looked.and_then(|(parent, target, _, identity)| {
            // It must be possible to move the copy away again.
            Rules::load(&self.home_path)?.check_entry(&to)?;
            let expected = Expected::Same(identity);
            let source = (&parent, &*from.name);
            self.copy(&change, source, (&target, &mut to), expected, progress)
        });
        Ok((self.settle(&change, result)?, to.name))
    }

    /// The copy has a hidden name until it is complete.
    fn copy(
        &self,
        change: &Change,
        (parent, name): (&OwnedFd, &OsStr),
        (target, to): (&OwnedFd, &mut Place),
        expected: Expected<'_>,
        progress: Progress<'_>,
    ) -> Result<(), Failure> {
        let part = part_of(change.id, to);
        let mut made = None;
        let result = Copier {
            progress,
            created: Some(Box::new(|| {
                let mark = mark(target, &part.name)?;
                made = Some(mark);
                self.log().set_mark(change.id, mark)?;
                // Some filesystems cannot rename without replacing. Then the
                // copy could never get its name, so find out while it is empty.
                let probe = probe_of(&part).name;
                let move_part =
                    |from, to| move_checked(target, from, target, to, mark.inode, identify_entry);
                move_part(&part.name, &probe)?;
                move_part(&probe, &part.name)
            })),
            fits: false,
            shares: false,
            unchecked: 0,
        }
        .copy(parent, name, target, &part.name);
        let Some(mark) = made else {
            return result;
        };
        let result = result
            .and_then(|()| expected.check(parent, name))
            // The journal says "done" only about a copy that a power loss spares.
            .and_then(|()| write_to_disk(target, &part.name, mark))
            .and_then(|()| {
                // The folder itself can have moved during a long copy.
                let now = open_below(&self.home, &to.folder, false).map_err(gone)?;
                let what =
                    |file: &OwnedFd| rustix::fs::fstat(file).map(|stat| (stat.st_dev, stat.st_ino));
                if what(&now)? == what(target)? {
                    Ok(())
                } else {
                    Err(Failure::Changed)
                }
            })
            // Whatever changes in it from now on is work of the user.
            .and_then(|()| self.log().set_finished(change.id))
            .and_then(|()| self.give_name(change, target, &part.name, mark, to));
        if result.is_err() {
            // The first failure matters more. History shows this one, too.
            let _ = self.discard_part(target, &part, mark);
        }
        result
    }

    /// Gives a complete copy its name, or the next free one if somebody took it.
    fn give_name(
        &self,
        change: &Change,
        folder: &OwnedFd,
        part: &OsStr,
        mark: Mark,
        to: &mut Place,
    ) -> Result<(), Failure> {
        let inode = mark.inode;
        for _ in 0..MAX_ATTEMPTS {
            match move_checked(folder, part, folder, &to.name, inode, identify_entry) {
                Err(Failure::PathTaken) => {
                    to.name = free_name(folder, &to.name, mark.kind == DIRECTORY)?;
                    let path = to.path(&self.home_path);
                    self.log().set_destination(change.id, &path)?;
                }
                result => return result,
            }
        }
        Err(Failure::PathTaken)
    }

    /// An incomplete copy goes to the trash, because nothing is ever deleted.
    fn discard_part(&self, folder: &OwnedFd, part: &Place, mark: Mark) -> Result<i64, Failure> {
        let path = part.path(&self.home_path);
        let change = self
            .log()
            .begin(&ChangeKind::Trash, &path, mark, None, None)?;
        let result = self.put_in_trash(&change, folder, &part.name, Expected::Marked(mark), || ());
        self.settle(&change, result)
    }

    /// Records a change of an entry that the user saw. Also returns why it
    /// cannot start, because that must be recorded, too.
    fn begin(
        &self,
        kind: ChangeKind,
        path: &Path,
        from: &Place,
        seen: Seen<'_>,
    ) -> Result<(Change, Result<(), Failure>), Failure> {
        let look = || {
            let identity = seen.identity.ok_or(Failure::Mounted)?;
            if Rules::load(&self.home_path)?.is_mounted(&from.folder) {
                return Err(Failure::Mounted);
            }
            let parent = open_below(&self.home, &from.folder, false).map_err(gone)?;
            let mark = mark(&parent, &from.name).map_err(gone)?;
            // Checked after the mark, so the mark belongs to the entry they saw.
            Expected::Same(identity).check(&parent, &from.name)?;
            Ok(mark)
        };
        let seen = look();
        let mark = *seen.as_ref().unwrap_or(&UNKNOWN);
        let change = self.log().begin(&kind, path, mark, None, None)?;
        Ok((change, seen.map(|_| ())))
    }

    /// Takes back a change, as a new change. What it made goes to the trash. A
    /// new folder must still be empty, and nobody may have worked in a copy.
    pub fn undo(&self, id: i64) -> Result<i64, Failure> {
        let log = self.log();
        let done = log
            .get(id)?
            .filter(|change| change.state == ActionState::Done && change.undoes.is_none())
            .ok_or(Failure::NothingToRestore)?;
        if done.undone {
            return Err(Failure::AlreadyRestored);
        }
        let (home, expected) = (&self.home_path, Expected::Marked(done.mark));
        let begin = |kind, path: &Path, name| log.begin(&kind, path, done.mark, name, Some(id));
        let (change, result) = match &done.kind {
            ChangeKind::Create | ChangeKind::Copy(_) => {
                let (path, is_copy) = match &done.kind {
                    ChangeKind::Copy(path) => (path, true),
                    _ => (&done.path, false),
                };
                let change = begin(ChangeKind::Trash, path, None)?;
                let result = Place::from_path(home, path)
                    .map_err(Failure::from)
                    .and_then(|place| {
                        let rules = Rules::load(home)?;
                        if is_copy {
                            rules.check_entry(&place)?;
                        } else {
                            // Some folders must stay, but not an empty new one.
                            rules.check_new(&place)?;
                        }
                        let parent = open_below(&self.home, &place.folder, false).map_err(gone)?;
                        expected.check(&parent, &place.name)?;
                        if !is_copy && !is_empty(&parent, &place.name)? {
                            return Err(Failure::NotEmpty);
                        }
                        if is_copy && is_edited(&parent, &place.name, done.finished)? {
                            return Err(Failure::Changed);
                        }
                        self.put_in_trash(&change, &parent, &place.name, expected, || ())
                    });
                (change, result)
            }
            ChangeKind::Move(to) => {
                let change = begin(ChangeKind::Move(done.path.clone()), to, None)?;
                let result = Place::from_path(home, to)
                    .and_then(|from| Ok((from, Place::from_path(home, &done.path)?)))
                    .map_err(Failure::from)
                    .and_then(|(from, to)| {
                        self.relocate(&from, &to, done.mark.inode, expected, || ())
                    });
                (change, result)
            }
            ChangeKind::Trash => {
                let name = done.trash_name.as_deref();
                let change = begin(ChangeKind::Restore, &done.path, name)?;
                let result = self.out_of_trash(&done);
                (change, result)
            }
            ChangeKind::Restore => return Err(Failure::NothingToRestore),
        };
        self.settle(&change, result)
    }

    fn log(&self) -> Changes<'_> {
        Changes(self.journal.connection())
    }

    fn relocate(
        &self,
        from: &Place,
        to: &Place,
        inode: u64,
        expected: Expected<'_>,
        before_check: impl FnOnce(),
    ) -> Result<(), Failure> {
        let rules = Rules::load(&self.home_path)?;
        rules.check_entry(from)?;
        rules.check_folder(&to.folder)?;
        // It must also be possible to move it away from there again.
        rules.check_entry(to)?;
        if from.contains(&to.folder) {
            return Err(Failure::IntoItself);
        }
        let parent = open_below(&self.home, &from.folder, false).map_err(gone)?;
        let target = open_below(&self.home, &to.folder, false).map_err(gone)?;
        before_check();
        expected.check(&parent, &from.name)?;
        move_checked(
            &parent,
            &from.name,
            &target,
            &to.name,
            inode,
            identify_entry,
        )
    }

    /// The caller checks the rules.
    fn put_in_trash(
        &self,
        change: &Change,
        parent: &OwnedFd,
        from: &OsStr,
        expected: Expected<'_>,
        before_check: impl FnOnce(),
    ) -> Result<(), Failure> {
        let trash = self.open_trash(true)?;
        check_device(&trash, parent)?;
        let name = trash.reserve(from, &record(change).text())?;
        let result = self
            .log()
            .set_trash_name(change.id, &name)
            .and_then(|()| {
                before_check();
                // Writing the records took a while.
                expected.check(parent, from)
            })
            .and_then(|()| {
                move_checked(
                    parent,
                    from,
                    &trash.files,
                    &name,
                    change.mark.inode,
                    identify_entry,
                )
            });
        // The wrong entry is still in the trash, so its record must stay.
        if result.is_err() && result != Err(Failure::MovedWrongDirectory) {
            let _ = trash.release(&name);
        }
        result
    }

    fn out_of_trash(&self, trashed: &Change) -> Result<(), Failure> {
        let to = Place::from_path(&self.home_path, &trashed.path)?;
        Rules::load(&self.home_path)?.check_folder(&to.folder)?;
        let name = trashed.trash_name.as_deref().ok_or(Failure::NotInTrash)?;
        let trash = self.open_trash(false)?;
        let target = open_below(&self.home, &to.folder, false).map_err(gone)?;
        if !is_in_trash(&trash, name, trashed)? {
            return Err(Failure::NotInTrash);
        }
        move_checked(
            &trash.files,
            name,
            &target,
            &to.name,
            trashed.mark.inode,
            identify_entry,
        )?;
        // It is back. A stale record in the trash harms nothing.
        let _ = trash.release(name);
        Ok(())
    }

    fn settle(&self, change: &Change, result: Result<(), Failure>) -> Result<i64, Failure> {
        // It happened, but not all of it is written. The next start settles it.
        if let Err(failure @ Failure::NotRecorded(_)) = result {
            return Err(failure);
        }
        let recorded = self.log().finish(change.id, result.as_ref().copied());
        match (result, recorded) {
            (Ok(()), Err(error)) => Err(Failure::NotRecorded(error.detail().to_owned())),
            (Ok(()), Ok(())) => Ok(change.id),
            (Err(failure), _) => Err(failure),
        }
    }

    /// Finds out what happened to changes that have no result. Whatever is
    /// wrong with one of them, the others and the cleanup still work.
    pub(crate) fn recover_changes(&self) -> Result<(), Failure> {
        let log = self.log();
        let pending = log.pending()?;
        if pending.is_empty() {
            return Ok(());
        }
        let Ok(rules) = Rules::load(&self.home_path) else {
            return Ok(());
        };
        for change in pending {
            let result = match self.outcome(&rules, &change) {
                Ok(Outcome::Done) => Ok(()),
                Ok(Outcome::NotDone) => Err(Failure::Interrupted),
                Ok(Outcome::Unclear) => Err(Failure::Unclear),
                // Something cannot be read now, so ask again next time.
                Err(_) => continue,
            };
            // On a full disk it stays unsettled, but that must not stop everything.
            let _ = log.finish(change.id, result.as_ref().copied());
        }
        Ok(())
    }

    /// After a copy that did not end, moves its part to the trash.
    fn discard_left_part(&self, rules: &Rules, change: &Change, to: &Place) -> Result<(), Failure> {
        let mut part = part_of(change.id, to);
        if rules.is_mounted(&part.folder) {
            return Err(Failure::Mounted);
        }
        let Ok(folder) = open_below(&self.home, &part.folder, false) else {
            return Ok(());
        };
        if mark(&folder, &part.name).is_err() {
            part = probe_of(&part);
        }
        let Ok(found) = mark(&folder, &part.name) else {
            return Ok(());
        };
        // It can have stopped before it could record what it made. Then the
        // part is still empty.
        let is_new = change.mark.inode == 0
            && match found.kind {
                DIRECTORY => is_empty(&folder, &part.name)?,
                LINK => true,
                _ => {
                    identify_entry(&folder, &part.name).is_ok() && {
                        let flags = AtFlags::SYMLINK_NOFOLLOW;
                        rustix::fs::statat(&folder, &part.name, flags)?.st_size == 0
                    }
                }
            };
        if found == change.mark || is_new {
            // It may stay there. The original is not affected.
            let _ = self.discard_part(&folder, &part, found);
        }
        Ok(())
    }

    fn outcome(&self, rules: &Rules, change: &Change) -> Result<Outcome, Failure> {
        let is_at = |path: &Path| -> Result<bool, Failure> {
            let Ok(place) = Place::from_path(&self.home_path, path) else {
                return Ok(false);
            };
            if change.mark.inode == 0 {
                return Ok(false);
            }
            if rules.is_mounted(&place.folder) {
                return Err(Failure::Mounted);
            }
            let found = open_below(&self.home, &place.folder, false)
                .and_then(|parent| mark(&parent, &place.name));
            match found.map_err(gone) {
                Ok(found) => Ok(found == change.mark),
                Err(Failure::Changed) => Ok(false),
                Err(error) => Err(error),
            }
        };
        let trash = || match self.open_trash(false) {
            Ok(trash) => Ok(Some(trash)),
            Err(Failure::NotInTrash) => Ok(None),
            Err(error) => Err(error),
        };
        let is_at_start = is_at(&change.path)?;
        let or_unclear = |known, outcome| if known { outcome } else { Outcome::Unclear };
        Ok(match &change.kind {
            ChangeKind::Create => or_unclear(is_at_start, Outcome::Done),
            // A file can have two names, so the old one must be gone.
            ChangeKind::Move(to) if !is_at_start => or_unclear(is_at(to)?, Outcome::Done),
            ChangeKind::Move(_) => Outcome::NotDone,
            ChangeKind::Copy(to) => {
                if is_at(to)? {
                    return Ok(Outcome::Done);
                }
                if let Ok(to) = Place::from_path(&self.home_path, to) {
                    self.discard_left_part(rules, change, &to)?;
                }
                Outcome::NotDone
            }
            ChangeKind::Restore => {
                let trashed = match change.undoes {
                    Some(id) => self.log().get(id)?,
                    None => None,
                };
                if let (Some(trash), Some(trashed)) = (trash()?, &trashed)
                    && let Some(name) = trashed.trash_name.as_deref()
                {
                    // A file can have two names, so the trash comes first.
                    if is_in_trash(&trash, name, trashed)? {
                        return Ok(Outcome::NotDone);
                    }
                    if is_at_start {
                        trash.forget(name, &record(trashed));
                    }
                }
                or_unclear(is_at_start, Outcome::Done)
            }
            ChangeKind::Trash => {
                if let (Some(trash), Some(name)) = (trash()?, change.trash_name.as_deref()) {
                    if is_in_trash(&trash, name, change)? {
                        return Ok(Outcome::Done);
                    }
                    trash.forget(name, &record(change));
                }
                or_unclear(is_at_start, Outcome::NotDone)
            }
        })
    }
}

/// The hidden name of a copy that is not complete.
fn part_of(change: i64, to: &Place) -> Place {
    Place {
        folder: to.folder.clone(),
        name: format!(".bayterek-copy-{change}").into(),
    }
}

/// The other name that a copy has for a moment, to find out whether it can be renamed.
fn probe_of(part: &Place) -> Place {
    let mut probe = part.clone();
    probe.name.push(".test");
    probe
}

fn check_device(trash: &Trash, folder: &OwnedFd) -> Result<(), Failure> {
    let device = |file: &OwnedFd| rustix::fs::fstat(file).map(|stat| stat.st_dev);
    if device(&trash.files)? == device(folder)? {
        Ok(())
    } else {
        Err(Failure::OtherFilesystem)
    }
}

fn write_to_disk(folder: &OwnedFd, name: &OsStr, mark: Mark) -> Result<(), Failure> {
    match mark.kind {
        // One call for the whole disk is faster than one for each file.
        DIRECTORY => rustix::fs::syncfs(folder)?,
        LINK => {}
        _ => {
            let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
            let file = rustix::fs::openat(folder, name, flags, Mode::empty()).map_err(gone)?;
            rustix::fs::fsync(&file)?;
        }
    }
    Ok(())
}

/// Whether the trash still has exactly the entry of this change.
fn is_in_trash(trash: &Trash, name: &OsStr, change: &Change) -> Result<bool, Failure> {
    if !trash.holds(name, &record(change), identify_entry)? {
        return Ok(false);
    }
    Ok(mark(&trash.files, name)? == change.mark)
}

fn record(change: &Change) -> Record<'_> {
    Record {
        path: &change.path,
        time: &change.time,
        inode: change.mark.inode,
    }
}

/// Whether a file came or changed in a copy after it was complete.
fn is_edited(parent: &OwnedFd, name: &OsStr, finished: i64) -> Result<bool, Failure> {
    fn has_newer(folder: &OwnedFd, finished: i64, depth: usize) -> Result<bool, Failure> {
        if depth > MAX_DEPTH {
            return Err(Failure::TooDeep);
        }
        for entry in Dir::read_from(folder)? {
            let entry = entry?;
            let name = OsStr::from_bytes(entry.file_name().to_bytes());
            if name == "." || name == ".." {
                continue;
            }
            let stat = rustix::fs::statat(folder, name, AtFlags::SYMLINK_NOFOLLOW).map_err(gone)?;
            let is_newer = if FileType::from_raw_mode(stat.st_mode) == FileType::Directory {
                // Another disk is not a part of the copy.
                stat.st_dev != rustix::fs::fstat(folder)?.st_dev
                    || has_newer(
                        &open_below(folder, &[name], false).map_err(gone)?,
                        finished,
                        depth + 1,
                    )?
            } else {
                // This time also tells about a file that was moved here.
                nanoseconds(stat.st_ctime as i64, stat.st_ctime_nsec as i64) > finished
            };
            if is_newer {
                return Ok(true);
            }
        }
        Ok(false)
    }
    let stat = rustix::fs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW).map_err(gone)?;
    if FileType::from_raw_mode(stat.st_mode) == FileType::Directory {
        return has_newer(
            &open_below(parent, &[name], false).map_err(gone)?,
            finished,
            0,
        );
    }
    // The copy itself can have moved and come back, which changes the other time.
    Ok(nanoseconds(stat.st_mtime as i64, stat.st_mtime_nsec as i64) > finished)
}

fn nanoseconds(seconds: i64, rest: i64) -> i64 {
    seconds.saturating_mul(1_000_000_000).saturating_add(rest)
}

fn is_empty(parent: &OwnedFd, name: &OsStr) -> Result<bool, Failure> {
    let folder = open_below(parent, &[name], false).map_err(gone)?;
    for entry in Dir::read_from(&folder)? {
        if !matches!(entry?.file_name().to_bytes(), b"." | b"..") {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    /// A home directory with a file `note` and a directory `b`.
    fn in_home(test: &str, work: impl FnOnce(&Path, &Store, Seen<'_>)) {
        let home = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target")
            .canonicalize()
            .unwrap()
            .join(format!("safety-files-{test}-{}", std::process::id()));
        fs::create_dir_all(home.join("b")).unwrap();
        fs::write(home.join("note"), "text").unwrap();
        let store = Store::open(&home).unwrap();
        let identity = identify_entry(&store.home, OsStr::new("note")).unwrap();
        let seen = Seen {
            folder: &[],
            name: OsStr::new("note"),
            identity: Some(&identity),
        };
        work(&home, &store, seen);
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_change_right_before_the_move_is_noticed() {
        for change in [
            (|home| fs::write(home.join("note"), "longer text").unwrap()) as fn(&Path),
            |home| {
                fs::rename(home.join("note"), home.join("old")).unwrap();
                fs::write(home.join("note"), "new").unwrap();
            },
        ] {
            in_home("late", |home, store, seen| {
                let result = store.discard_with(seen, || change(home));
                assert_eq!(result, Err(Failure::Changed));
                assert!(home.join("note").exists());
                let info = fs::read_dir(home.join(".local/share/Trash/info")).unwrap();
                assert_eq!(info.count(), 0);
            });
            in_home("late-move", |home, store, seen| {
                let to = Place::new(&["b".into()], OsStr::new("note")).unwrap();
                let result = store.move_from(seen, Ok(to), || change(home));
                assert_eq!(result, Err(Failure::Changed));
                assert!(home.join("note").exists() && !home.join("b/note").exists());
            });
        }
    }

    #[test]
    fn a_target_that_appears_right_before_the_move_stays() {
        in_home("late-target", |home, store, seen| {
            let to = Place::new(&["b".into()], OsStr::new("note")).unwrap();
            let result = store.move_from(seen, Ok(to), || {
                fs::write(home.join("b/note"), "other").unwrap();
            });
            assert_eq!(result, Err(Failure::PathTaken));
            assert_eq!(fs::read(home.join("b/note")).unwrap(), b"other");
            assert_eq!(fs::read(home.join("note")).unwrap(), b"text");
        });
    }
}
