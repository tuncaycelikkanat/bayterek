//! What the file browser can change: new folders, moves, the trash and undo.
//!
//! Nothing is ever deleted or replaced. Every step is recorded before it
//! happens, and an entry moves only if it is still the one that was shown.

use std::ffi::{OsStr, OsString};
use std::os::fd::OwnedFd;
use std::path::Path;

use bayterek_core::Identity;
use rustix::fs::{Dir, Mode};
use rustix::io::Errno;

use crate::changes::{Change, ChangeKind, Changes};
use crate::directory::{identify, identify_entry, open_below};
use crate::failure::Failure;
use crate::journal::ActionState;
use crate::place::{Place, Rules, check_name};
use crate::store::{Record, Store, move_checked};

/// An entry as the user saw it. `folder` has the names that lead to it from the
/// home directory.
#[derive(Debug, Clone, Copy)]
pub struct Seen<'a> {
    pub folder: &'a [OsString],
    pub name: &'a OsStr,
    pub identity: &'a Identity,
}

impl Store {
    /// All changes, oldest first.
    pub fn changes(&self) -> Result<Vec<Change>, Failure> {
        self.log().all()
    }

    /// Makes an empty folder. Returns the ID of the change.
    pub fn create_folder(&self, folder: &[OsString], name: &str) -> Result<i64, Failure> {
        let place = Place::new(folder, check_name(name)?)?;
        let path = place.path(&self.home_path);
        let change = self
            .log()
            .begin(&ChangeKind::Create, &path, 0, None, None)?;
        let result = self.create(&change, &place);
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
        let created = identify(&parent, &place.name)?;
        self.log().set_inode(change.id, created.inode)?;
        let _ = rustix::fs::fsync(&parent);
        Ok(())
    }

    /// Gives an entry another name in the same folder.
    pub fn rename(&self, seen: Seen<'_>, name: &str) -> Result<i64, Failure> {
        let to = Place::new(seen.folder, check_name(name)?)?;
        self.move_from(seen, to, || ())
    }

    /// Moves an entry into another folder of the same filesystem.
    pub fn move_into(&self, seen: Seen<'_>, folder: &[OsString]) -> Result<i64, Failure> {
        let to = Place::new(folder, seen.name)?;
        self.move_from(seen, to, || ())
    }

    /// `before_move` runs between the last check and the move, for tests.
    fn move_from(
        &self,
        seen: Seen<'_>,
        to: Place,
        before_move: impl FnOnce(),
    ) -> Result<i64, Failure> {
        let from = Place::new(seen.folder, seen.name)?;
        let kind = ChangeKind::Move(to.path(&self.home_path));
        let path = from.path(&self.home_path);
        let inode = seen.identity.inode;
        let change = self.log().begin(&kind, &path, inode, None, None)?;
        let result = self
            .open_same(&from, seen.identity)
            .and_then(|parent| self.relocate(&parent, &from, &to, inode, before_move));
        self.settle(&change, result)
    }

    /// Moves an entry to the trash.
    pub fn discard(&self, seen: Seen<'_>) -> Result<i64, Failure> {
        let from = Place::new(seen.folder, seen.name)?;
        let path = from.path(&self.home_path);
        let inode = seen.identity.inode;
        let change = self
            .log()
            .begin(&ChangeKind::Trash, &path, inode, None, None)?;
        let result = self
            .open_same(&from, seen.identity)
            .and_then(|parent| self.put_in_trash(&change, &parent, &from));
        self.settle(&change, result)
    }

    /// Takes back a change, as a new change. A new folder must still be empty
    /// and goes to the trash.
    pub fn undo(&self, id: i64) -> Result<i64, Failure> {
        let log = self.log();
        let done = log
            .get(id)?
            .filter(|change| change.state == ActionState::Done && change.undoes.is_none())
            .ok_or(Failure::NothingToRestore)?;
        if done.undone {
            return Err(Failure::AlreadyRestored);
        }
        let (home, inode) = (&self.home_path, done.inode);
        let begin = |kind, path: &Path, name| log.begin(&kind, path, inode, name, Some(id));
        let (change, result) = match &done.kind {
            ChangeKind::Create => {
                let change = begin(ChangeKind::Trash, &done.path, None)?;
                let result = Place::from_path(home, &done.path)
                    .map_err(Failure::from)
                    .and_then(|place| {
                        let parent = self.open_inode(&place, inode)?;
                        if !is_empty(&parent, &place.name)? {
                            return Err(Failure::NotEmpty);
                        }
                        self.put_in_trash(&change, &parent, &place)
                    });
                (change, result)
            }
            ChangeKind::Move(to) => {
                let change = begin(ChangeKind::Move(done.path.clone()), to, None)?;
                let result = Place::from_path(home, to)
                    .and_then(|from| Ok((from, Place::from_path(home, &done.path)?)))
                    .map_err(Failure::from)
                    .and_then(|(from, to)| {
                        let parent = self.open_inode(&from, inode)?;
                        self.relocate(&parent, &from, &to, inode, || ())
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

    /// Opens the folder of an entry that did not change since it was shown.
    fn open_same(&self, place: &Place, expected: &Identity) -> Result<OwnedFd, Failure> {
        let parent = open_below(&self.home, &place.folder, false).map_err(gone)?;
        match identify_entry(&parent, &place.name) {
            Ok(identity) if identity == *expected => Ok(parent),
            Ok(_) => Err(Failure::Changed),
            Err(error) => Err(gone(error)),
        }
    }

    /// Opens the folder of an entry that Bayterek moved. Its contents may be
    /// different by now.
    fn open_inode(&self, place: &Place, inode: u64) -> Result<OwnedFd, Failure> {
        let parent = open_below(&self.home, &place.folder, false).map_err(gone)?;
        match identify_entry(&parent, &place.name) {
            Ok(identity) if identity.inode == inode => Ok(parent),
            Ok(_) => Err(Failure::Changed),
            Err(error) => Err(gone(error)),
        }
    }

    fn relocate(
        &self,
        parent: &OwnedFd,
        from: &Place,
        to: &Place,
        inode: u64,
        before_move: impl FnOnce(),
    ) -> Result<(), Failure> {
        let rules = Rules::load(&self.home_path)?;
        rules.check_entry(from)?;
        rules.check_folder(&to.folder)?;
        // It must also be possible to move it away from there again.
        rules.check_entry(to)?;
        if from.contains(&to.folder) {
            return Err(Failure::IntoItself);
        }
        let target = open_below(&self.home, &to.folder, false).map_err(gone)?;
        before_move();
        move_checked(parent, &from.name, &target, &to.name, inode, identify_entry)
    }

    fn put_in_trash(&self, change: &Change, parent: &OwnedFd, from: &Place) -> Result<(), Failure> {
        Rules::load(&self.home_path)?.check_entry(from)?;
        let trash = self.open_trash(true)?;
        let device = |file: &OwnedFd| rustix::fs::fstat(file).map(|stat| stat.st_dev);
        if device(&trash.files)? != device(parent)? {
            return Err(Failure::OtherFilesystem);
        }
        let name = trash.reserve(&from.name, &record(change).text())?;
        let result = self.log().set_trash_name(change.id, &name).and_then(|()| {
            move_checked(
                parent,
                &from.name,
                &trash.files,
                &name,
                change.inode,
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
        let rules = Rules::load(&self.home_path)?;
        rules.check_folder(&to.folder)?;
        let name = trashed.trash_name.as_deref().ok_or(Failure::NotInTrash)?;
        let trash = self.open_trash(false)?;
        if !trash.holds(name, &record(trashed), identify_entry)? {
            return Err(Failure::NotInTrash);
        }
        let target = open_below(&self.home, &to.folder, false).map_err(gone)?;
        move_checked(
            &trash.files,
            name,
            &target,
            &to.name,
            trashed.inode,
            identify_entry,
        )?;
        // It is back. A stale record in the trash harms nothing.
        let _ = trash.release(name);
        Ok(())
    }

    fn settle(&self, change: &Change, result: Result<(), Failure>) -> Result<i64, Failure> {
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
        for change in log.pending()? {
            let result = match self.find_result(&change) {
                Some(true) => Ok(()),
                Some(false) => Err(Failure::Interrupted),
                None => Err(Failure::Unclear),
            };
            log.finish(change.id, result.as_ref().copied())?;
        }
        Ok(())
    }

    /// Whether the change happened, or `None` if nobody can tell.
    fn find_result(&self, change: &Change) -> Option<bool> {
        let is_at = |path: &Path| {
            change.inode != 0
                && Place::from_path(&self.home_path, path)
                    .is_ok_and(|place| self.open_inode(&place, change.inode).is_ok())
        };
        match &change.kind {
            ChangeKind::Create => is_at(&change.path).then_some(true),
            ChangeKind::Move(to) if is_at(to) => Some(true),
            ChangeKind::Restore if is_at(&change.path) => Some(true),
            ChangeKind::Restore => {
                let trashed = self.log().get(change.undoes?).ok()??;
                let name = trashed.trash_name.as_deref()?;
                let trash = self.open_trash(false).ok()?;
                let is_there = trash.holds(name, &record(&trashed), identify_entry);
                is_there.ok()?.then_some(false)
            }
            ChangeKind::Trash => {
                let Some(name) = change.trash_name.as_deref() else {
                    return is_at(&change.path).then_some(false);
                };
                let trash = self.open_trash(false).ok()?;
                if trash.holds(name, &record(change), identify_entry).ok()? {
                    return Some(true);
                }
                if !is_at(&change.path) {
                    return None;
                }
                trash.forget(name, &record(change));
                Some(false)
            }
            ChangeKind::Move(_) => is_at(&change.path).then_some(false),
        }
    }
}

fn record(change: &Change) -> Record<'_> {
    Record {
        path: &change.path,
        time: &change.time,
        inode: change.inode,
    }
}

/// An entry or a folder on the way to it is not what it was.
fn gone(error: Errno) -> Failure {
    match error {
        Errno::NOENT | Errno::NOTDIR | Errno::LOOP => Failure::Changed,
        error => error.into(),
    }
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
