//! Remembers the folder that the file browser shows, so that the page can refer
//! to its entries by number.

use std::ffi::OsString;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::Relaxed};
use std::sync::{Mutex, MutexGuard, PoisonError};

use bayterek_app::{App, AppError, Failure};
use bayterek_core::{Entry, EntryKind, names_below};

use serde::Deserialize;

use crate::view::{
    ChangedView, ChangesView, ErrorView, FailedView, ListingView, PlaceView, SizeView, text,
};

const MAX_VISITS: usize = 200;
const MAX_PICTURE: u64 = 24 * 1024 * 1024;

/// It has its own lock, so that browsing does not wait for a scan. Nothing
/// holds the lock while it reads a folder, because that may take long.
#[derive(Default)]
pub struct Browser {
    state: Mutex<State>,
    copy: Copying,
    /// The number of the last [`Browser::measure`]. Older ones stop.
    measuring: AtomicU32,
}

/// What the page can ask or stop while a copy runs.
#[derive(Default)]
struct Copying {
    is_running: AtomicBool,
    bytes: AtomicU64,
    stop: AtomicBool,
}

struct Running<'a>(&'a AtomicBool);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.store(false, Relaxed);
    }
}

#[derive(Default)]
struct State {
    /// Grows with every request. The page uses it to name a listing.
    number: u32,
    shown: Shown,
    /// What [`Browser::places`] returned.
    places: Vec<Folder>,
    /// Visited folders, and the position of the one that is shown.
    visits: Vec<Folder>,
    position: usize,
    taken: Taken,
}

/// Entries that should move or be copied, with their folder.
#[derive(Clone, Default)]
struct Taken {
    /// Grows with every [`Browser::take`].
    number: u32,
    purpose: Purpose,
    entries: Vec<(Folder, Entry)>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Purpose {
    #[default]
    Move,
    Copy,
}

/// The names that lead from the home directory to a folder.
type Folder = Vec<OsString>;

#[derive(Default)]
struct Shown {
    number: u32,
    /// When the folder changed last before it was read.
    time: Option<(i64, i64)>,
    entries: Vec<Entry>,
}

/// Where dragged entries go. The page knows only numbers.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    /// A folder of the same listing.
    Item(usize),
    /// A position in [`Browser::places`].
    Place(usize),
    /// A folder on the way to the current one. 0 is the home directory.
    Depth(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// The folder with this position in the listing with this number.
    Into {
        listing: u32,
        item: usize,
    },
    /// A folder on the way to the current one. 0 is the home directory.
    Up {
        depth: usize,
    },
    Back,
    Forward,
    /// The same folder again.
    Refresh,
}

impl Browser {
    pub fn go(&self, step: Step) -> Result<ListingView, ErrorView> {
        let (folder, position, keep) = {
            let state = self.lock();
            let current = state.visits.get(state.position).cloned();
            let next = state.position + 1;
            match step {
                Step::Into { listing, item } => {
                    let mut folder = current.ok_or_else(|| ErrorView::new("stale-listing"))?;
                    folder.push(state.folder_at(listing, item)?);
                    (folder, next, false)
                }
                Step::Up { depth } => match current {
                    Some(mut folder) if depth < folder.len() => {
                        folder.truncate(depth);
                        (folder, next, false)
                    }
                    Some(folder) => (folder, state.position, true),
                    None => (Vec::new(), 0, false),
                },
                Step::Back | Step::Forward => {
                    let at = if step == Step::Back {
                        state.earlier()
                    } else {
                        state.later()
                    };
                    let at = at.ok_or_else(|| ErrorView::new("no-visit"))?;
                    (state.visits[at].clone(), at, true)
                }
                Step::Refresh => (current.unwrap_or_default(), state.position, true),
            }
        };
        self.show(folder, position, keep)
    }

    /// Opens a folder by its path. It comes from the last scan, never from the
    /// page.
    pub fn open_path(&self, path: &Path) -> Result<ListingView, ErrorView> {
        let app = App::from_env()?;
        let folder = names_below(app.home(), path).ok_or_else(|| ErrorView::new("not-a-folder"))?;
        self.visit(folder)
    }

    /// The folders for downloads, pictures and so on, as names below the home
    /// directory.
    pub fn places(&self) -> Result<Vec<PlaceView>, ErrorView> {
        let places = App::from_env()?.places();
        let views = places
            .iter()
            .map(|place| PlaceView {
                kind: place.kind.clone(),
                folder: place.folder.iter().map(|name| text(name)).collect(),
            })
            .collect();
        self.lock().places = places.into_iter().map(|place| place.folder).collect();
        Ok(views)
    }

    /// Opens the folder with this position in [`Self::places`].
    pub fn open_place(&self, place: usize) -> Result<ListingView, ErrorView> {
        let folder = self.lock().places.get(place).cloned();
        self.visit(folder.ok_or_else(|| ErrorView::new("not-a-folder"))?)
    }

    fn visit(&self, folder: Folder) -> Result<ListingView, ErrorView> {
        let state = self.lock();
        let position = if state.visits.is_empty() {
            0
        } else {
            state.position + 1
        };
        drop(state);
        self.show(folder, position, false)
    }

    /// Opens a file of the listing with this number.
    pub fn open_file(&self, listing: u32, item: usize) -> Result<(), ErrorView> {
        let (folder, entry) = self.entry(listing, item)?;
        Ok(App::from_env()?.open_file(&folder, &entry)?)
    }

    /// Shows an entry, or the whole folder, in the usual file manager.
    pub fn show_outside(&self, listing: u32, item: Option<usize>) -> Result<(), ErrorView> {
        let (folder, entry) = self.optional_entry(listing, item)?;
        Ok(App::from_env()?.show_in_file_manager(&folder, entry.as_ref())?)
    }

    /// The full path of an entry or of the folder, for the clipboard.
    pub fn path(&self, listing: u32, item: Option<usize>) -> Result<String, ErrorView> {
        let (mut folder, entry) = self.optional_entry(listing, item)?;
        folder.extend(entry.map(|entry| entry.name));
        let path = App::from_env()?.path_of(&folder);
        // A terminal would run what comes before a line break.
        path.into_os_string()
            .into_string()
            .ok()
            .filter(|path| !path.contains(char::is_control))
            .ok_or_else(|| ErrorView::new("not-text"))
    }

    /// The bytes of a picture that is small enough to show.
    pub fn picture(&self, listing: u32, item: usize) -> Result<Vec<u8>, ErrorView> {
        let (folder, entry) = self.entry(listing, item)?;
        match entry.kind {
            EntryKind::File(bytes) if bytes <= MAX_PICTURE => {}
            _ => return Err(ErrorView::new("no-picture")),
        }
        App::from_env()?
            .read_file(&folder, &entry, MAX_PICTURE as usize)
            .map_err(|_| ErrorView::new("no-picture"))
    }

    pub fn create_folder(&self, listing: u32, name: &str) -> Result<ChangedView, ErrorView> {
        let folder = self.folder(listing)?;
        let id = App::from_env()?.create_folder(&folder, name)?;
        Ok(ChangedView::new(id, name))
    }

    pub fn rename(&self, listing: u32, item: usize, name: &str) -> Result<ChangedView, ErrorView> {
        let (folder, entry) = self.entry(listing, item)?;
        let id = App::from_env()?.rename(&folder, &entry, name)?;
        Ok(ChangedView::new(id, name))
    }

    /// Remembers entries for [`Self::paste`]. Nothing moves yet.
    pub fn take(&self, listing: u32, items: &[usize], purpose: Purpose) -> Result<(), ErrorView> {
        let entries = self.entries(listing, items)?;
        let mut state = self.lock();
        let number = state.taken.number.wrapping_add(1);
        state.taken = Taken {
            number,
            purpose,
            entries,
        };
        Ok(())
    }

    /// Copies or moves the entries of the last [`Self::take`] into the shown
    /// folder, or into one of its folders. What could not move can be tried
    /// again.
    pub fn paste(&self, listing: u32, into: Option<usize>) -> Result<ChangesView, ErrorView> {
        let mut to = self.folder(listing)?;
        if let Some(into) = into {
            to.push(self.lock().folder_at(listing, into)?);
        }
        let taken = self.lock().taken.clone();
        if taken.entries.is_empty() {
            return Err(ErrorView::new("nothing-cut"));
        }
        let app = App::from_env()?;
        if taken.purpose == Purpose::Copy {
            return Ok(self.copy_all(&app, &taken.entries, &to));
        }
        let changes = move_all(&app, &taken.entries, &to);
        let mut state = self.lock();
        // Somebody can have taken other entries in the meantime.
        if state.taken.number == taken.number {
            let failed = changes.failed.iter();
            let left = failed.filter_map(|failed| taken.entries.get(failed.position).cloned());
            state.taken.entries = left.collect();
        }
        Ok(changes)
    }

    fn copy_all(&self, app: &App, entries: &[(Folder, Entry)], to: &[OsString]) -> ChangesView {
        let Copying {
            is_running,
            bytes,
            stop,
        } = &self.copy;
        bytes.store(0, Relaxed);
        stop.store(false, Relaxed);
        is_running.store(true, Relaxed);
        // Also after a panic, or the window could never close.
        let _running = Running(is_running);
        change_all(entries, |(folder, entry)| {
            if stop.load(Relaxed) {
                return Err(Failure::Cancelled.into());
            }
            let (id, name) = app.copy_entry(folder, entry, to, &mut |more| {
                bytes.fetch_add(more, Relaxed);
                !stop.load(Relaxed)
            })?;
            Ok(ChangedView::new(id, name))
        })
    }

    pub fn is_copying(&self) -> bool {
        self.copy.is_running.load(Relaxed)
    }

    /// How many bytes the running copy has.
    pub fn copied(&self) -> u64 {
        self.copy.bytes.load(Relaxed)
    }

    pub fn stop_copy(&self) {
        self.copy.stop.store(true, Relaxed);
    }

    /// Moves or copies entries into another folder.
    pub fn put_into(
        &self,
        listing: u32,
        items: &[usize],
        into: Target,
        purpose: Purpose,
    ) -> Result<ChangesView, ErrorView> {
        let entries = self.entries(listing, items)?;
        let mut to = self.folder(listing)?;
        let stale = || ErrorView::new("stale-listing");
        match into {
            Target::Item(item) => to.push(self.lock().folder_at(listing, item)?),
            Target::Place(place) => {
                to = self.lock().places.get(place).cloned().ok_or_else(stale)?;
            }
            Target::Depth(depth) if depth < to.len() => to.truncate(depth),
            Target::Depth(_) => return Err(stale()),
        }
        let app = App::from_env()?;
        Ok(match purpose {
            Purpose::Move => move_all(&app, &entries, &to),
            Purpose::Copy => self.copy_all(&app, &entries, &to),
        })
    }

    /// Makes a folder and moves entries into it. The first change is the folder.
    pub fn gather(
        &self,
        listing: u32,
        items: &[usize],
        name: &str,
    ) -> Result<ChangesView, ErrorView> {
        let entries = self.entries(listing, items)?;
        let mut to = self.folder(listing)?;
        let app = App::from_env()?;
        let folder = ChangedView::new(app.create_folder(&to, name)?, name);
        to.push(name.into());
        let mut changes = move_all(&app, &entries, &to);
        changes.done.insert(0, folder);
        Ok(changes)
    }

    /// How much space a folder of the listing takes, or the shown folder.
    pub fn measure(&self, listing: u32, item: Option<usize>) -> Result<SizeView, ErrorView> {
        let mut folder = self.folder(listing)?;
        if let Some(item) = item {
            folder.push(self.lock().folder_at(listing, item)?);
        }
        let number = self.measuring.fetch_add(1, Relaxed).wrapping_add(1);
        let is_newest = || self.measuring.load(Relaxed) == number;
        let size = App::from_env()?.measure(&folder, &is_newest)?;
        if is_newest() {
            Ok(size.into())
        } else {
            Err(ErrorView::new("superseded"))
        }
    }

    pub fn stop_measuring(&self) {
        self.measuring.fetch_add(1, Relaxed);
    }

    /// Whether something came or went in the shown folder since it was read.
    pub fn is_outdated(&self, listing: u32) -> Result<bool, ErrorView> {
        let folder = self.folder(listing)?;
        let time = self.lock().shown.time;
        Ok(App::from_env()?.folder_time(&folder).ok() != time)
    }

    /// Moves entries to the trash.
    pub fn discard(&self, listing: u32, items: &[usize]) -> Result<ChangesView, ErrorView> {
        let entries = self.entries(listing, items)?;
        let app = App::from_env()?;
        Ok(change_all(&entries, |(folder, entry)| {
            let id = app.discard(folder, entry)?;
            Ok(ChangedView::new(id, &entry.name))
        }))
    }

    /// All entries that a change is about. Nobody may look them up again during
    /// the change, because the page can show another folder by then.
    fn entries(&self, listing: u32, items: &[usize]) -> Result<Vec<(Folder, Entry)>, ErrorView> {
        items
            .iter()
            .map(|&item| self.entry(listing, item))
            .collect()
    }

    fn folder(&self, listing: u32) -> Result<Vec<OsString>, ErrorView> {
        Ok(self.optional_entry(listing, None)?.0)
    }

    fn optional_entry(
        &self,
        listing: u32,
        item: Option<usize>,
    ) -> Result<(Folder, Option<Entry>), ErrorView> {
        let state = self.lock();
        if listing != state.shown.number || state.visits.is_empty() {
            return Err(ErrorView::new("stale-listing"));
        }
        let entry = match item {
            Some(item) => Some(
                state
                    .shown
                    .entries
                    .get(item)
                    .cloned()
                    .ok_or_else(|| ErrorView::new("stale-listing"))?,
            ),
            None => None,
        };
        Ok((state.visits[state.position].clone(), entry))
    }

    fn entry(&self, listing: u32, item: usize) -> Result<(Folder, Entry), ErrorView> {
        let (folder, entry) = self.optional_entry(listing, Some(item))?;
        entry
            .map(|entry| (folder, entry))
            .ok_or_else(|| ErrorView::new("stale-listing"))
    }

    /// Unless `keep` is set, the folder replaces all visits from `position` on.
    /// After an error, the old listing stays valid.
    fn show(&self, folder: Folder, position: usize, keep: bool) -> Result<ListingView, ErrorView> {
        let request = {
            let mut state = self.lock();
            state.number = state.number.wrapping_add(1);
            state.number
        };
        let app = App::from_env()?;
        // Before reading, or a change in between would stay unnoticed.
        let time = app.folder_time(&folder).ok();
        let result = app.list_folder(&folder).map(|entries| {
            let locked = app.locked(&folder, &entries);
            (entries, locked)
        });
        let mut state = self.lock();
        if state.number != request {
            // The user went somewhere else in the meantime.
            return Err(ErrorView::new("superseded"));
        }
        if keep && !state.visits.is_empty() && state.visits.get(position) != Some(&folder) {
            // The user went somewhere else before this request got its number,
            // so its position belongs to another folder now.
            return Err(ErrorView::new("superseded"));
        }
        let (entries, locked) = match result {
            Ok(result) => result,
            Err(error) => {
                // Going back must not fail at the same folder again and again.
                if keep && position != state.position && position < state.visits.len() {
                    state.visits.remove(position);
                    if position < state.position {
                        state.position -= 1;
                    }
                }
                return Err(error.into());
            }
        };
        if !keep {
            state.visits.truncate(position);
            state.visits.push(folder.clone());
            if state.visits.len() > MAX_VISITS {
                state.visits.remove(0);
            }
        } else if state.visits.is_empty() {
            state.visits.push(folder.clone());
        }
        state.position = position.min(state.visits.len() - 1);
        state.shown = Shown {
            number: request,
            time,
            entries,
        };
        let mut view = ListingView::new(request, &folder, &state.shown.entries, &locked);
        view.can_back = state.earlier().is_some();
        view.can_forward = state.later().is_some();
        Ok(view)
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn move_all(app: &App, entries: &[(Vec<OsString>, Entry)], to: &[OsString]) -> ChangesView {
    change_all(entries, |(folder, entry)| {
        let id = app.move_entry(folder, entry, to)?;
        Ok(ChangedView::new(id, &entry.name))
    })
}

/// Changes entries one after the other. One that fails does not stop the
/// others, but nothing starts after somebody stopped a copy.
fn change_all(
    entries: &[(Folder, Entry)],
    change: impl Fn(&(Folder, Entry)) -> Result<ChangedView, AppError>,
) -> ChangesView {
    let mut changes = ChangesView::default();
    for (position, entry) in entries.iter().enumerate() {
        match change(entry) {
            Ok(changed) => changes.done.push(changed),
            Err(error) => {
                let is_stopped = matches!(error, AppError::Failure(Failure::Cancelled));
                changes
                    .failed
                    .push(FailedView::new(position, &entry.1.name, error));
                if is_stopped {
                    break;
                }
            }
        }
    }
    changes
}

/// Takes back changes in this order.
pub fn undo(ids: Vec<i64>) -> Result<ChangesView, ErrorView> {
    let app = App::from_env()?;
    let known = app.changes()?;
    let mut changes = ChangesView::default();
    for (position, id) in ids.into_iter().enumerate() {
        match app.undo(id) {
            Ok(change) => changes.done.push(ChangedView::of(app.home(), &change)),
            Err(error) => {
                let change = known.iter().find(|change| change.id == id);
                let name = change.map(|change| ChangedView::of(app.home(), change).name);
                let name = name.unwrap_or_default();
                changes.failed.push(FailedView::new(position, name, error));
            }
        }
    }
    Ok(changes)
}

impl State {
    /// The last visit of another folder. When a folder between two visits of
    /// the same one is gone, going to the same one would seem to do nothing.
    fn earlier(&self) -> Option<usize> {
        let current = self.visits.get(self.position)?;
        (0..self.position)
            .rev()
            .find(|&at| self.visits[at] != *current)
    }

    /// The next visit of another folder.
    fn later(&self) -> Option<usize> {
        let current = self.visits.get(self.position)?;
        (self.position + 1..self.visits.len()).find(|&at| self.visits[at] != *current)
    }

    fn folder_at(&self, listing: u32, item: usize) -> Result<OsString, ErrorView> {
        let entry = self
            .shown
            .entries
            .get(item)
            .filter(|_| listing == self.shown.number)
            .ok_or_else(|| ErrorView::new("stale-listing"))?;
        match entry.kind {
            EntryKind::Folder(_) => Ok(entry.name.clone()),
            EntryKind::Mount => Err(ErrorView::new("mount")),
            _ => Err(ErrorView::new("not-a-folder")),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::{env, fs, process};

    use super::*;

    /// The browser reads `HOME`, so this runs the ignored test in a new process.
    #[test]
    fn walks_by_number() {
        let home = std::env::current_exe()
            .unwrap()
            .with_extension(format!("ui-browser-{}", process::id()));
        fs::create_dir_all(home.join("a/b")).unwrap();
        fs::write(home.join("file"), "").unwrap();
        let output = Command::new(env::current_exe().unwrap())
            .args(["--exact", "--ignored", "--nocapture"])
            .arg("browser::tests::walks_by_number_inner")
            .env("HOME", &home)
            .output()
            .unwrap();
        fs::remove_dir_all(&home).unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{output:?}");
        assert!(stdout.contains("1 passed"), "{stdout}");
    }

    #[test]
    #[ignore = "needs a fake home, see walks_by_number"]
    fn walks_by_number_inner() {
        let home = PathBuf::from(env::var_os("HOME").unwrap());
        assert!(home.join("file").exists(), "not a fake home");
        let browser = Browser::default();
        let into = |listing, item| browser.go(Step::Into { listing, item });
        let code = |result: Result<ListingView, ErrorView>| result.unwrap_err().code;
        assert_eq!(code(into(0, 0)), "stale-listing");
        assert_eq!(code(browser.go(Step::Back)), "no-visit");

        let first = browser.go(Step::Up { depth: 0 }).unwrap();
        assert_eq!(first.entries[0].name, "a");
        assert!(!first.can_back && !first.can_forward);
        assert_eq!(code(into(first.listing, 1)), "not-a-folder");
        assert_eq!(code(into(first.listing, 2)), "stale-listing");

        let second = into(first.listing, 0).unwrap();
        assert_eq!(second.entries[0].name, "b");
        assert!(second.can_back && !second.can_forward);
        assert_eq!(code(into(first.listing, 0)), "stale-listing");

        let third = into(second.listing, 0).unwrap();
        assert_eq!(third.folder, ["a", "b"]);
        assert_eq!(browser.go(Step::Back).unwrap().folder, ["a"]);
        let home_again = browser.go(Step::Back).unwrap();
        assert!(!home_again.can_back && home_again.can_forward);
        assert_eq!(browser.go(Step::Forward).unwrap().folder, ["a"]);
        assert_eq!(browser.go(Step::Forward).unwrap().folder, ["a", "b"]);

        // A new way forgets the folders after it.
        let up = browser.go(Step::Up { depth: 0 }).unwrap();
        assert!(up.folder.is_empty() && up.can_back && !up.can_forward);

        fs::remove_dir(home.join("a/b")).unwrap();
        assert_eq!(code(browser.go(Step::Back)), "folder-gone");
        // Only the visit that failed is gone.
        assert_eq!(browser.go(Step::Back).unwrap().folder, ["a"]);
        browser.go(Step::Forward).unwrap();
        let again = browser.go(Step::Refresh).unwrap();
        assert!(again.folder.is_empty() && again.can_back);
        assert_eq!(again.entries.len(), 2);

        let opened = browser.open_path(&home.join("a")).unwrap();
        assert_eq!(opened.folder, ["a"]);
        // The same folder twice is one step back.
        browser.open_path(&home.join("a")).unwrap();
        assert!(browser.go(Step::Back).unwrap().folder.is_empty());
        assert_eq!(browser.go(Step::Forward).unwrap().folder, ["a"]);
        assert_eq!(code(browser.open_path(Path::new("/etc"))), "not-a-folder");
        // The position of a late request can belong to another folder now.
        let late = browser.show(vec!["b".into()], 0, true);
        assert_eq!(code(late), "superseded");
        let opened = browser.go(Step::Refresh).unwrap();
        assert_eq!(opened.folder, ["a"]);
        // An older listing cannot be used after a newer one.
        assert_eq!(code(into(again.listing, 0)), "stale-listing");
    }

    /// Runs an ignored test in a new process, because the commands read `HOME`.
    fn run_in_fake_home(test: &str, prepare: impl FnOnce(&Path)) {
        let home = std::env::current_exe()
            .unwrap()
            .with_extension(format!("ui-{test}-{}", process::id()));
        fs::create_dir_all(home.join("folder")).unwrap();
        fs::write(home.join("gio-type"), "text/plain").unwrap();
        prepare(&home);
        let output = Command::new(env::current_exe().unwrap())
            .args(["--exact", "--ignored", "--nocapture"])
            .arg(format!("browser::tests::{test}"))
            .env("HOME", &home)
            .env_remove("XDG_DATA_HOME")
            .env(
                "PATH",
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../bayterek-cli/tests/fixtures/bin:/usr/bin:/bin"
                ),
            )
            .output()
            .unwrap();
        fs::remove_dir_all(&home).unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{output:?}");
        assert!(stdout.contains("1 passed"), "{stdout}");
    }

    #[test]
    fn opens_only_harmless_files() {
        run_in_fake_home("opens_only_harmless_files_inner", |home| {
            for (name, text) in [
                ("a file.txt", "text"),
                ("b.sh", "echo"),
                ("c", "#!/bin/sh"),
                ("d.txt", "marked as a program"),
            ] {
                fs::write(home.join(name), text).unwrap();
            }
            let executable = fs::Permissions::from_mode(0o755);
            fs::set_permissions(home.join("d.txt"), executable).unwrap();
            symlink("a file.txt", home.join("e.txt")).unwrap();
            fs::write(home.join("f\nrm x\n"), "text").unwrap();
        });
    }

    #[test]
    fn changes_files() {
        run_in_fake_home("changes_files_inner", |home| {
            fs::write(home.join("note"), "text").unwrap();
            fs::create_dir(home.join(".ssh")).unwrap();
        });
    }

    #[test]
    #[ignore = "needs a fake home, see changes_files"]
    fn changes_files_inner() {
        let home = PathBuf::from(env::var_os("HOME").unwrap());
        assert!(home.join("gio-type").exists(), "not a fake home");
        let browser = Browser::default();
        // Every change needs the newest listing.
        let look = |name: &str| {
            let view = browser.go(Step::Refresh).unwrap();
            let item = view.entries.iter().position(|entry| entry.name == name);
            (view.listing, item.unwrap_or(usize::MAX))
        };
        // The error of the whole change, or else the one of its first entry.
        let code = |result: Result<ChangesView, ErrorView>| match result {
            Ok(changes) => changes.failed.first().map(|failed| failed.error.code),
            Err(error) => Some(error.code),
        };
        let undo = |id| assert_eq!(code(super::undo(vec![id])), None);

        // The journal makes a new folder, so the numbers change once.
        drop(App::from_env().unwrap().create_folder(&[], "folder"));
        let (listing, note) = look("note");
        let folder = look("folder").1;
        assert_eq!(
            code(browser.discard(listing, &[note])),
            Some("stale-listing")
        );
        let (listing, _) = look("note");
        assert_eq!(code(browser.paste(listing, None)), Some("nothing-cut"));
        assert_eq!(
            code(browser.put_into(listing, &[note], Target::Item(note), Purpose::Move)),
            Some("not-a-folder")
        );
        assert_eq!(
            code(browser.put_into(listing, &[folder], Target::Item(folder), Purpose::Move)),
            Some("into-itself")
        );
        assert_eq!(
            code(browser.discard(listing, &[look(".ssh").1])),
            Some("stale-listing")
        );
        let (listing, keys) = look(".ssh");
        assert_eq!(code(browser.discard(listing, &[keys])), Some("protected"));
        let renamed = browser.rename(listing, note, "a/b");
        assert_eq!(renamed.unwrap_err().code, "bad-name");

        let moved = browser
            .put_into(listing, &[note], Target::Item(folder), Purpose::Move)
            .unwrap();
        assert_eq!(fs::read(home.join("folder/note")).unwrap(), b"text");
        // The old listing still names an entry that is gone.
        assert_eq!(code(browser.discard(listing, &[note])), Some("changed"));
        undo(moved.done[0].id);

        let (listing, note) = look("note");
        assert!(!browser.is_outdated(listing).unwrap());
        let gathered = browser.gather(listing, &[note], "group").unwrap();
        assert_eq!(fs::read(home.join("group/note")).unwrap(), b"text");
        assert!(browser.is_outdated(listing).unwrap());
        let mut ids: Vec<_> = gathered.done.iter().rev().map(|change| change.id).collect();
        // One that fails does not stop the others.
        ids.insert(1, 0);
        let undone = super::undo(ids).unwrap();
        assert_eq!(undone.done.len(), 2);
        assert_eq!(undone.failed[0].position, 1);
        assert!(!home.join("group").exists());

        let (listing, _) = look("note");
        let to_top =
            |listing, item| browser.put_into(listing, &[item], Target::Depth(0), Purpose::Move);
        assert_eq!(code(to_top(listing, note)), Some("stale-listing"));
        let group = browser.go(Step::Into {
            listing,
            item: look("folder").1,
        });
        assert!(group.is_err(), "the listing is newer now");

        let (listing, note) = look("note");
        let renamed = browser.rename(listing, note, "yazı").unwrap();
        undo(renamed.id);
        let (listing, note) = look("note");
        browser.take(listing, &[note], Purpose::Move).unwrap();
        browser.create_folder(listing, "new").unwrap();
        let (listing, new) = look("new");
        let inside = browser.go(Step::Into { listing, item: new }).unwrap();
        browser.paste(inside.listing, None).unwrap();
        assert_eq!(fs::read(home.join("new/note")).unwrap(), b"text");
        assert_eq!(
            code(browser.paste(inside.listing, None)),
            Some("nothing-cut")
        );

        browser.go(Step::Up { depth: 0 }).unwrap();
        let (listing, new) = look("new");
        let trashed = browser.discard(listing, &[new]).unwrap();
        assert!(!home.join("new").exists());
        undo(trashed.done[0].id);
        assert!(home.join("new/note").exists());

        // One of them fails, and only that one can be tried again.
        let (listing, new) = look("new");
        let (folder, kind) = (look("folder").1, look("gio-type").1);
        assert_eq!(
            code(browser.discard(listing, &[kind])),
            Some("stale-listing")
        );
        let (listing, _) = look("new");
        browser
            .take(listing, &[folder, kind], Purpose::Move)
            .unwrap();
        let inside = browser
            .go(Step::Into { listing, item: new })
            .unwrap()
            .listing;
        fs::create_dir(home.join("new/folder")).unwrap();
        let changes = browser.paste(inside, None).unwrap();
        assert_eq!(changes.done.len(), 1);
        assert_eq!(changes.failed[0].name, "folder");
        fs::remove_dir(home.join("new/folder")).unwrap();
        assert_eq!(browser.paste(inside, None).unwrap().done[0].name, "folder");
        assert_eq!(code(browser.paste(inside, None)), Some("nothing-cut"));
    }

    #[test]
    #[ignore = "needs a fake home, see opens_only_harmless_files"]
    fn opens_only_harmless_files_inner() {
        let home = PathBuf::from(env::var_os("HOME").unwrap());
        assert!(home.join("gio-type").exists(), "not a fake home");
        let browser = Browser::default();
        let view = browser.go(Step::Refresh).unwrap();
        let item = |name: &str| view.entries.iter().position(|entry| entry.name == name);
        let open = |name| {
            browser
                .open_file(view.listing, item(name).unwrap())
                .map_err(|error| error.code)
        };
        let opened = || fs::read_to_string(home.join("gio-opened")).unwrap_or_default();

        for (name, code) in [
            ("b.sh", "program"),
            ("c", "program"),
            ("d.txt", "program"),
            ("e.txt", "not-a-file"),
            ("folder", "not-a-file"),
        ] {
            assert_eq!(open(name), Err(code), "{name}");
        }
        for (kind, code) in [
            ("application/x-desktop", "program"),
            ("application/x-nothing", "no-handler"),
        ] {
            fs::write(home.join("gio-type"), kind).unwrap();
            assert_eq!(open("a file.txt"), Err(code), "{kind}");
        }
        assert_eq!(opened(), "");

        fs::write(home.join("gio-type"), "text/plain").unwrap();
        assert_eq!(open("a file.txt"), Ok(()));
        let path = format!("{}/a file.txt", home.display());
        assert_eq!(opened(), format!("{path}\n"));
        assert_eq!(
            browser.path(view.listing, item("a file.txt")).unwrap(),
            path
        );
        let odd = browser.path(view.listing, item("f\nrm x\n"));
        assert_eq!(odd.unwrap_err().code, "not-text");
        let bytes = browser.picture(view.listing, item("a file.txt").unwrap());
        assert_eq!(bytes.unwrap(), b"text");

        // Only the permissions change, so it is still the listed file.
        let set_mode = |mode| {
            let mode = fs::Permissions::from_mode(mode);
            fs::set_permissions(home.join("a file.txt"), mode).unwrap();
        };
        set_mode(0o755);
        assert_eq!(open("a file.txt"), Err("program"));
        set_mode(0o644);

        fs::remove_file(home.join("a file.txt")).unwrap();
        fs::write(home.join("a file.txt"), "another").unwrap();
        assert_eq!(open("a file.txt"), Err("file-changed"));
        fs::remove_file(home.join("a file.txt")).unwrap();
        symlink("gio-type", home.join("a file.txt")).unwrap();
        assert_eq!(open("a file.txt"), Err("file-changed"));
        assert_eq!(opened(), format!("{path}\n"));
    }
}
