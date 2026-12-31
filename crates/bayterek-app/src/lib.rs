//! Scan and trash workflow shared by the Bayterek interfaces.
//!
//! Returns data and typed errors. Each interface has its own text.

mod open;
mod privilege;
mod scan;

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use bayterek_core::{Entry, Leftover, ReadError, ScanError, Size, names_below, read_mount_points};
use bayterek_safety::{Action, Change, ChangeKind, Progress, Seen, Store, check_path};

pub use bayterek_safety::Failure;
pub use open::OpenError;
pub use privilege::{PrivilegeError, refuse_root};
pub use scan::{Problem, Scan, Source};

#[derive(Debug)]
pub enum AppError {
    /// The home directory is not known or cannot be opened.
    Home(String),
    /// File managers would look for the trash in another place.
    TrashLocation,
    /// The scan does not list the path. The problems may explain why.
    NotListed(Vec<(Source, Problem)>),
    /// A part of the contents could not be checked.
    Incomplete,
    Failure(Failure),
}

impl From<Failure> for AppError {
    fn from(failure: Failure) -> Self {
        Self::Failure(failure)
    }
}

pub struct App {
    /// Canonical path.
    home: PathBuf,
}

impl App {
    pub fn from_env() -> Result<Self, AppError> {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or_else(|| AppError::Home("HOME is not an absolute path".to_owned()))?
            .canonicalize()
            .map_err(|error| AppError::Home(error.to_string()))?;
        Ok(Self { home })
    }

    pub fn home(&self) -> &Path {
        &self.home
    }

    pub fn scan(&self) -> Scan {
        scan::run(&self.home)
    }

    /// Lists a folder for the file browser. `folder` has the names that lead to
    /// it from the home directory.
    pub fn list_folder(&self, folder: &[OsString]) -> Result<Vec<Entry>, ScanError> {
        bayterek_core::list_folder(&self.home, folder)
    }

    /// How much space a folder takes. `keep_going` can stop it early.
    pub fn measure(
        &self,
        folder: &[OsString],
        keep_going: &dyn Fn() -> bool,
    ) -> Result<Size, ScanError> {
        bayterek_core::measure(&self.home, folder, keep_going)
    }

    /// Differs from an earlier time if something came or went in the folder.
    pub fn folder_time(&self, folder: &[OsString]) -> Result<(i64, i64), ScanError> {
        bayterek_core::folder_time(&self.home, folder)
    }

    /// The folders of the user that exist, like the one for downloads. Links
    /// are left out, because they cannot be opened.
    pub fn places(&self) -> Vec<Vec<OsString>> {
        // A disk that does not answer must not stop the browser.
        let Ok(mounts) = read_mount_points() else {
            return Vec::new();
        };
        let mut places = Vec::new();
        for path in bayterek_safety::user_folders(&self.home).unwrap_or_default() {
            let path = self.home.join(path);
            let is_away =
                |mount: &PathBuf| path.starts_with(mount) && !self.home.starts_with(mount);
            if mounts.iter().any(is_away) {
                continue;
            }
            let metadata = path.symlink_metadata();
            let place = names_below(&self.home, &path);
            if let Some(place) = place
                && metadata.is_ok_and(|metadata| metadata.is_dir())
                && !places.contains(&place)
            {
                places.push(place);
            }
        }
        places
    }

    /// Tells for each listed entry whether it must stay where it is.
    pub fn locked(&self, folder: &[OsString], entries: &[Entry]) -> Vec<bool> {
        let names = entries.iter().map(|entry| entry.name.as_os_str());
        // If the rules cannot be read, every change fails anyway.
        bayterek_safety::locked(&self.home, folder, names)
            .unwrap_or_else(|_| vec![true; entries.len()])
    }

    /// Opens a listed file with the default program. Refuses programs.
    pub fn open_file(&self, folder: &[OsString], entry: &Entry) -> Result<(), OpenError> {
        open::open(&self.home, folder, entry)
    }

    /// Shows a listed entry, or the folder itself, in the usual file manager.
    pub fn show_in_file_manager(
        &self,
        folder: &[OsString],
        entry: Option<&Entry>,
    ) -> Result<(), OpenError> {
        let path = self.path_of(folder);
        open::show_in_file_manager(&path, entry.map(|entry| entry.name.as_os_str()))
    }

    /// Reads a listed file that has at most `limit` bytes.
    pub fn read_file(
        &self,
        folder: &[OsString],
        entry: &Entry,
        limit: usize,
    ) -> Result<Vec<u8>, ReadError> {
        let (_, bytes) = bayterek_core::read_start(&self.home, folder, entry, limit)?;
        Ok(bytes)
    }

    pub fn path_of(&self, folder: &[OsString]) -> PathBuf {
        let mut path = self.home.clone();
        path.extend(folder);
        path
    }

    /// Makes an empty folder. Like all changes, it returns its ID.
    pub fn create_folder(&self, folder: &[OsString], name: &str) -> Result<i64, AppError> {
        Ok(Store::open(&self.home)?.create_folder(folder, name)?)
    }

    pub fn rename(&self, folder: &[OsString], entry: &Entry, name: &str) -> Result<i64, AppError> {
        Ok(Store::open(&self.home)?.rename(seen(folder, entry), name)?)
    }

    /// Moves a listed entry into another folder.
    pub fn move_entry(
        &self,
        folder: &[OsString],
        entry: &Entry,
        to: &[OsString],
    ) -> Result<i64, AppError> {
        Ok(Store::open(&self.home)?.move_into(seen(folder, entry), to)?)
    }

    /// Copies a listed entry into a folder. Also returns the name of the copy.
    pub fn copy_entry(
        &self,
        folder: &[OsString],
        entry: &Entry,
        to: &[OsString],
        progress: Progress<'_>,
    ) -> Result<(i64, OsString), AppError> {
        check_trash_location(&self.home)?;
        Ok(Store::open(&self.home)?.copy_into(seen(folder, entry), to, progress)?)
    }

    /// Moves a listed entry to the trash.
    pub fn discard(&self, folder: &[OsString], entry: &Entry) -> Result<i64, AppError> {
        check_trash_location(&self.home)?;
        Ok(Store::open(&self.home)?.discard(seen(folder, entry))?)
    }

    /// Takes back a change of the file browser.
    pub fn undo(&self, id: i64) -> Result<Change, AppError> {
        let store = Store::open(&self.home)?;
        let needs_trash =
            |change: &Change| change.id == id && !matches!(change.kind, ChangeKind::Move(_));
        if store.changes()?.iter().any(needs_trash) {
            check_trash_location(&self.home)?;
        }
        let undo = store.undo(id)?;
        let change = store
            .changes()?
            .into_iter()
            .find(|change| change.id == undo);
        Ok(change.ok_or(Failure::NothingToRestore)?)
    }

    /// What the file browser changed, oldest first.
    pub fn changes(&self) -> Result<Vec<Change>, AppError> {
        Ok(bayterek_safety::changes(&self.home)?)
    }

    /// Finds the leftover at `path` and checks that it may be moved. Interfaces
    /// show the result to the user before they call [`Self::trash`].
    pub fn prepare(&self, path: &Path) -> Result<Leftover, AppError> {
        let leftover = self.find(path)?;
        self.check(&leftover)?;
        Ok(leftover)
    }

    /// Checks everything that is known before the user is asked.
    pub fn check(&self, leftover: &Leftover) -> Result<(), AppError> {
        check_trash_location(&self.home)?;
        check_path(&self.home, &leftover.path).map_err(Failure::from)?;
        if leftover.contents.incomplete {
            return Err(AppError::Incomplete);
        }
        Ok(())
    }

    /// Moves a leftover that the user confirmed. Scans again first, because it
    /// must still be exactly what the user saw. Returns the ID of the action.
    pub fn trash(&self, confirmed: &Leftover) -> Result<i64, AppError> {
        self.check(confirmed)?;
        // From here on every result is recorded.
        let store = Store::open(&self.home)?;
        let path = &confirmed.path;
        if !self.find(path).is_ok_and(|current| current == *confirmed) {
            return Err(store
                .refuse(path, &confirmed.identity, Failure::Changed)
                .into());
        }
        Ok(store.trash(path, &confirmed.identity)?)
    }

    /// Moves a trashed directory back. Returns its path.
    pub fn restore(&self, id: i64) -> Result<PathBuf, AppError> {
        check_trash_location(&self.home)?;
        Ok(Store::open(&self.home)?.restore(id)?)
    }

    /// All actions, oldest first.
    pub fn history(&self) -> Result<Vec<Action>, AppError> {
        Ok(bayterek_safety::history(&self.home)?)
    }

    fn find(&self, path: &Path) -> Result<Leftover, AppError> {
        let scan = self.scan();
        scan.results
            .into_iter()
            .flat_map(|(_, result)| result.leftovers)
            .find(|leftover| leftover.path == path)
            .ok_or(AppError::NotListed(scan.problems))
    }
}

fn seen<'a>(folder: &'a [OsString], entry: &'a Entry) -> Seen<'a> {
    Seen {
        folder,
        name: &entry.name,
        identity: entry.identity.as_ref(),
    }
}

/// File managers look for the trash in `XDG_DATA_HOME`. We support only the
/// default, so that a trashed directory is always visible to them.
fn check_trash_location(home: &Path) -> Result<(), AppError> {
    let default = home.join(".local/share");
    match std::env::var_os("XDG_DATA_HOME").map(PathBuf::from) {
        Some(path) if path.is_absolute() && path != default => {
            match (path.canonicalize(), default.canonicalize()) {
                (Ok(path), Ok(default)) if path == default => Ok(()),
                _ => Err(AppError::TrashLocation),
            }
        }
        _ => Ok(()),
    }
}
