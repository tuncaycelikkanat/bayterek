//! Remembers the last scan, so that the page can refer to its items by number.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

use bayterek_app::App;
use bayterek_core::Leftover;

use crate::view::{ActionView, ErrorView, ScanView};

/// Commands run one at a time.
#[derive(Default)]
pub struct Session(Mutex<LastScan>);

#[derive(Default)]
struct LastScan {
    number: u32,
    leftovers: Vec<Leftover>,
    folders: Vec<PathBuf>,
}

impl Session {
    pub fn scan(&self) -> Result<ScanView, ErrorView> {
        let mut last = self.lock();
        // Items of the older scan are invalid even if this one fails.
        last.number = last.number.wrapping_add(1);
        last.leftovers.clear();
        last.folders.clear();

        let app = App::from_env()?;
        let scan = app.scan();
        let view = ScanView::new(last.number, &app, &scan);
        // The same order as in the view.
        last.folders = scan
            .results
            .iter()
            .flat_map(|(_, result)| &result.folders)
            .map(|folder| folder.path.clone())
            .collect();
        last.leftovers = scan
            .results
            .into_iter()
            .flat_map(|(_, result)| result.leftovers)
            .collect();
        Ok(view)
    }

    /// The path of a folder of the scan with this number.
    pub fn folder(&self, scan: u32, item: usize) -> Result<PathBuf, ErrorView> {
        let last = self.lock();
        (scan == last.number)
            .then(|| last.folders.get(item).cloned())
            .flatten()
            .ok_or_else(|| ErrorView::new("stale-scan"))
    }

    /// Moves a confirmed item of the scan with this number to the trash.
    pub fn trash(&self, scan: u32, item: usize) -> Result<i64, ErrorView> {
        let last = self.lock();
        let leftover = (scan == last.number)
            .then(|| last.leftovers.get(item))
            .flatten()
            .ok_or_else(|| ErrorView::new("stale-scan"))?;
        Ok(App::from_env()?.trash(leftover)?)
    }

    pub fn history(&self) -> Result<Vec<ActionView>, ErrorView> {
        let _last = self.lock();
        let app = App::from_env()?;
        let actions = app.history()?;
        let view = |action| ActionView::new(app.home(), action);
        Ok(actions.iter().map(view).collect())
    }

    pub fn restore(&self, id: i64) -> Result<(), ErrorView> {
        let _last = self.lock();
        App::from_env()?.restore(id)?;
        Ok(())
    }

    fn lock(&self) -> MutexGuard<'_, LastScan> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;
    use std::process::Command;

    use super::*;

    const FAKE_PATH: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../bayterek-cli/tests/fixtures/bin:/usr/bin:/bin"
    );

    /// The commands read `HOME` and `PATH`, so this runs an ignored test in a
    /// new process with a fake home directory.
    fn run_in_fake_home(test: &str) {
        let home = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target")
            .canonicalize()
            .unwrap()
            .join(format!("ui-{test}-{}", std::process::id()));
        for directory in ["cache", "config", "data"] {
            fs::create_dir_all(home.join(".var/app/org.example.Gone").join(directory)).unwrap();
        }
        fs::create_dir_all(home.join("system/repo")).unwrap();
        fs::write(home.join("flatpak-list"), "").unwrap();
        fs::write(home.join("pacman-list"), "pacman\n").unwrap();
        fs::write(home.join("pacman.log"), "").unwrap();

        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "--ignored", "--nocapture"])
            .arg(format!("session::tests::{test}"))
            .env("HOME", &home)
            .env("PATH", FAKE_PATH)
            .env_remove("XDG_DATA_HOME")
            .env_remove("FLATPAK_USER_DIR")
            .output()
            .unwrap();
        fs::remove_dir_all(&home).unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{output:?}");
        assert!(stdout.contains("1 passed"), "{stdout}");
    }

    fn app_directory() -> PathBuf {
        let home = PathBuf::from(std::env::var_os("HOME").unwrap());
        assert!(home.join("flatpak-list").exists(), "not a fake home");
        home.join(".var/app/org.example.Gone")
    }

    #[test]
    fn round_trip() {
        run_in_fake_home("round_trip_inner");
    }

    #[test]
    #[ignore = "needs a fake home, see run_in_fake_home"]
    fn round_trip_inner() {
        let path = app_directory();
        let session = Session::default();
        let scan = session.scan().unwrap();
        assert_eq!(scan.leftovers.len(), 1);
        assert_eq!(scan.folders.len(), 1);
        assert_eq!(scan.folders[0].leftover, Some(0));
        assert_eq!(session.folder(scan.scan, 0).unwrap(), path);
        assert_eq!(session.folder(scan.scan, 1).unwrap_err().code, "stale-scan");
        assert_eq!(scan.folders[0].origin, "not-installed");
        assert!(scan.leftovers[0].blocked.is_none());
        assert!(session.history().unwrap().is_empty());

        let id = session.trash(scan.scan, 0).unwrap();
        assert!(!path.exists());
        assert!(session.history().unwrap()[0].can_restore);

        session.restore(id).unwrap();
        assert!(path.join("data").exists());
        let history = session.history().unwrap();
        assert!(!history[0].can_restore);
        assert!(!history[1].can_restore);
        assert_eq!(session.restore(id).unwrap_err().code, "already-restored");
    }

    #[test]
    fn only_items_of_the_last_scan() {
        run_in_fake_home("only_items_of_the_last_scan_inner");
    }

    #[test]
    #[ignore = "needs a fake home, see run_in_fake_home"]
    fn only_items_of_the_last_scan_inner() {
        let path = app_directory();
        let session = Session::default();
        let code = |result: Result<i64, ErrorView>| result.unwrap_err().code;
        assert_eq!(code(session.trash(0, 0)), "stale-scan");

        let first = session.scan().unwrap().scan;
        assert_eq!(code(session.trash(first, 1)), "stale-scan");
        let second = session.scan().unwrap().scan;
        assert_eq!(code(session.trash(first, 0)), "stale-scan");

        fs::write(path.join("data/new"), "x").unwrap();
        assert_eq!(code(session.trash(second, 0)), "changed");
        assert!(path.join("data/new").exists());
        assert_eq!(session.history().unwrap()[0].code, "changed");
    }
}
