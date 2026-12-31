//! Remembers the folder that the file browser shows, so that the page can refer
//! to its entries by number. It only reads.

use std::ffi::OsString;
use std::sync::{Mutex, PoisonError};

use bayterek_app::App;
use bayterek_core::{Entry, EntryKind};

use crate::view::{ErrorView, ListingView};

/// It has its own lock, so that browsing does not wait for a scan.
#[derive(Default)]
pub struct Browser(Mutex<LastListing>);

#[derive(Default)]
struct LastListing {
    number: u32,
    /// The names that lead from the home directory to the folder.
    folder: Vec<OsString>,
    entries: Vec<Entry>,
}

impl Browser {
    /// Opens the folder with this position in the listing with this number.
    pub fn open(&self, listing: u32, item: usize) -> Result<ListingView, ErrorView> {
        self.show(|last| {
            let entry = last.entries.get(item).filter(|_| listing == last.number);
            let entry = entry.ok_or_else(|| ErrorView::new("stale-listing"))?;
            if !matches!(entry.kind, EntryKind::Folder(_)) {
                return Err(ErrorView::new("not-a-folder"));
            }
            let mut folder = last.folder.clone();
            folder.push(entry.name.clone());
            Ok(folder)
        })
    }

    /// Opens a folder on the way to the current one. 0 is the home directory.
    pub fn open_parent(&self, depth: usize) -> Result<ListingView, ErrorView> {
        self.show(|last| Ok(last.folder.iter().take(depth).cloned().collect()))
    }

    /// After an error, the old listing stays valid.
    fn show(
        &self,
        choose: impl FnOnce(&LastListing) -> Result<Vec<OsString>, ErrorView>,
    ) -> Result<ListingView, ErrorView> {
        let mut last = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let folder = choose(&last)?;
        let entries = App::from_env()?.list_folder(&folder)?;
        *last = LastListing {
            number: last.number.wrapping_add(1),
            folder,
            entries,
        };
        Ok(ListingView::new(last.number, &last.folder, &last.entries))
    }
}

#[cfg(test)]
mod tests {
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
        let code = |result: Result<ListingView, ErrorView>| result.unwrap_err().code;
        assert_eq!(code(browser.open(0, 0)), "stale-listing");

        let first = browser.open_parent(0).unwrap();
        assert_eq!(first.entries[0].name, "a");
        assert_eq!(code(browser.open(first.listing, 1)), "not-a-folder");
        assert_eq!(code(browser.open(first.listing, 2)), "stale-listing");

        let second = browser.open(first.listing, 0).unwrap();
        assert_eq!(second.entries[0].name, "b");
        assert_eq!(code(browser.open(first.listing, 0)), "stale-listing");

        fs::remove_dir(home.join("a/b")).unwrap();
        assert_eq!(code(browser.open(second.listing, 0)), "folder");
        // The failed attempt did not change the listing.
        assert_eq!(browser.open_parent(9).unwrap().entries.len(), 0);
        assert_eq!(browser.open_parent(0).unwrap().entries.len(), 2);
    }
}
