//! Remembers the folder that the file browser shows, so that the page can refer
//! to its entries by number.

use std::ffi::OsString;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use bayterek_app::App;
use bayterek_core::{Entry, EntryKind, names_below};

use crate::view::{ErrorView, ListingView};

const MAX_VISITS: usize = 200;
const MAX_PICTURE: u64 = 24 * 1024 * 1024;

/// It has its own lock, so that browsing does not wait for a scan. Nothing
/// holds the lock while it reads a folder, because that may take long.
#[derive(Default)]
pub struct Browser(Mutex<State>);

#[derive(Default)]
struct State {
    /// Grows with every request. The page uses it to name a listing.
    number: u32,
    shown: Shown,
    /// Visited folders, and the position of the one that is shown.
    visits: Vec<Folder>,
    position: usize,
}

/// The names that lead from the home directory to a folder.
type Folder = Vec<OsString>;

#[derive(Default)]
struct Shown {
    number: u32,
    entries: Vec<Entry>,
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
                    let position = if step == Step::Back {
                        state.position.checked_sub(1)
                    } else {
                        Some(next)
                    };
                    let visit = position.and_then(|at| Some((state.visits.get(at)?, at)));
                    let (folder, at) = visit.ok_or_else(|| ErrorView::new("no-visit"))?;
                    (folder.clone(), at, true)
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
        path.into_os_string()
            .into_string()
            .map_err(|_| ErrorView::new("not-text"))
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
        let result = App::from_env()?.list_folder(&folder);
        let mut state = self.lock();
        if state.number != request {
            // The user went somewhere else in the meantime.
            return Err(ErrorView::new("superseded"));
        }
        let entries = match result {
            Ok(entries) => entries,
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
            entries,
        };
        let mut view = ListingView::new(request, &folder, &state.shown.entries);
        view.can_back = state.position > 0;
        view.can_forward = state.position + 1 < state.visits.len();
        Ok(view)
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl State {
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
        let home = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target")
            .canonicalize()
            .unwrap()
            .join(format!("ui-browser-{}", process::id()));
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
        assert_eq!(code(browser.go(Step::Back)), "folder");
        // Only the visit that failed is gone.
        assert_eq!(browser.go(Step::Back).unwrap().folder, ["a"]);
        browser.go(Step::Forward).unwrap();
        let again = browser.go(Step::Refresh).unwrap();
        assert!(again.folder.is_empty() && again.can_back);
        assert_eq!(again.entries.len(), 2);

        let opened = browser.open_path(&home.join("a")).unwrap();
        assert_eq!(opened.folder, ["a"]);
        assert_eq!(code(browser.open_path(Path::new("/etc"))), "not-a-folder");
        // An older listing cannot be used after a newer one.
        assert_eq!(code(into(again.listing, 0)), "stale-listing");
    }

    #[test]
    fn opens_only_harmless_files() {
        let home = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target")
            .canonicalize()
            .unwrap()
            .join(format!("ui-open-{}", process::id()));
        fs::create_dir_all(home.join("folder")).unwrap();
        for (name, text) in [
            ("a file.txt", "text"),
            ("b.sh", "echo"),
            ("c", "#!/bin/sh"),
            ("d.txt", "marked as a program"),
            ("gio-type", "text/plain"),
        ] {
            fs::write(home.join(name), text).unwrap();
        }
        fs::set_permissions(home.join("d.txt"), fs::Permissions::from_mode(0o755)).unwrap();
        symlink("a file.txt", home.join("e.txt")).unwrap();
        let output = Command::new(env::current_exe().unwrap())
            .args(["--exact", "--ignored", "--nocapture"])
            .arg("browser::tests::opens_only_harmless_files_inner")
            .env("HOME", &home)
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
        let bytes = browser.picture(view.listing, item("a file.txt").unwrap());
        assert_eq!(bytes.unwrap(), b"text");

        fs::remove_file(home.join("a file.txt")).unwrap();
        fs::write(home.join("a file.txt"), "another").unwrap();
        assert_eq!(open("a file.txt"), Err("file-changed"));
        fs::remove_file(home.join("a file.txt")).unwrap();
        symlink("gio-type", home.join("a file.txt")).unwrap();
        assert_eq!(open("a file.txt"), Err("file-changed"));
        assert_eq!(opened(), format!("{path}\n"));
    }
}
