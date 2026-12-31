//! Runs the pacman rules on temporary directories.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsStr;
use std::fs::{self, File};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use bayterek_core::{
    Evidence, PackageState, Programs, ScanError, ScanResult, SkipReason, scan_pacman,
};

/// A fake home directory that is removed when dropped.
struct Home(PathBuf);

fn at(seconds: u64) -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(seconds)
}

const REMOVED: u64 = 1_000_000;

impl Home {
    fn new(test: &str) -> Self {
        let path = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("pacman-{test}-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    /// Writes a file that was last changed when the package was removed.
    fn write(&self, file: &str) -> PathBuf {
        let path = self.0.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "x").unwrap();
        set_time(&path, REMOVED);
        path
    }

    fn state(&self, removed: &[&str]) -> PackageState {
        PackageState {
            installed: BTreeSet::from(["pacman".to_owned()]),
            removed_at: removed
                .iter()
                .map(|name| ((*name).to_owned(), at(REMOVED)))
                .collect::<BTreeMap<_, _>>(),
            provided: BTreeSet::new(),
            programs: Programs::default(),
        }
    }

    fn scan(&self, state: &PackageState) -> ScanResult {
        let (result, errors) = scan_pacman(&self.0, state);
        assert!(errors.is_empty(), "{errors:?}");
        result
    }

    fn skip_reason(&self, state: &PackageState) -> SkipReason {
        let result = self.scan(state);
        assert!(result.leftovers.is_empty(), "{result:?}");
        assert_eq!(result.skipped.len(), 1, "{result:?}");
        result.skipped[0].reason
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn set_time(path: &Path, seconds: u64) {
    File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(at(seconds))
        .unwrap();
}

#[test]
fn same_name_in_every_root_is_a_leftover() {
    let home = Home::new("same");
    for root in [".cache", ".config", ".local/share", ".local/state"] {
        home.write(&format!("{root}/zip/sub/file"));
    }
    let result = home.scan(&home.state(&["zip"]));
    assert_eq!(result.leftovers.len(), 4);
    assert!(result.skipped.is_empty());
    for leftover in &result.leftovers {
        assert_eq!(
            leftover.evidence,
            Evidence::PacmanRemovedSameName {
                package: "zip".to_owned()
            }
        );
    }
    assert_eq!(result.leftovers[0].contents.cache.files, 1);
    assert_eq!(result.leftovers[1].contents.config.files, 1);
    assert_eq!(result.leftovers[2].contents.user_data.files, 1);
    assert_eq!(result.leftovers[3].contents.user_data.files, 1);
}

#[test]
fn case_and_suffix_differences_are_a_guess() {
    let home = Home::new("similar");
    home.write(".config/OpenCode/a");
    let result = home.scan(&home.state(&["opencode-desktop-bin"]));
    assert_eq!(
        result.leftovers[0].evidence,
        Evidence::PacmanRemovedSimilarName {
            package: "opencode-desktop-bin".to_owned()
        }
    );
}

#[test]
fn unrelated_entries_are_ignored() {
    let home = Home::new("unrelated");
    home.write(".config/zipper/a");
    home.write(".config/my-zip/a");
    home.write(".config/zip");
    home.write("outside/a");
    fs::create_dir_all(home.0.join(".cache")).unwrap();
    symlink(home.0.join("outside"), home.0.join(".cache/zip")).unwrap();
    assert_eq!(home.scan(&home.state(&["zip"])), ScanResult::default());
}

#[test]
fn installed_variant_or_replacement_blocks() {
    let home = Home::new("variant");
    home.write(".config/zip/a");

    let mut state = home.state(&["zip"]);
    state.installed.insert("zip-git".to_owned());
    assert_eq!(home.skip_reason(&state), SkipReason::VariantInstalled);

    let mut state = home.state(&["zip"]);
    state.provided.insert("zip".to_owned());
    assert_eq!(home.skip_reason(&state), SkipReason::VariantInstalled);
}

#[test]
fn program_outside_pacman_blocks() {
    let home = Home::new("program");
    home.write(".config/zip/a");
    let mut state = home.state(&["zip"]);

    let app_image = home.write("Applications/Zip-3.AppImage");
    state.programs = Programs::find(&home.0, OsStr::new(""), &BTreeSet::new()).unwrap();
    assert_eq!(home.skip_reason(&state), SkipReason::ProgramExists);

    fs::remove_file(app_image).unwrap();
    home.write("tools/zip");
    state.programs = Programs::find(&home.0, OsStr::new(""), &BTreeSet::new()).unwrap();
    assert_eq!(home.scan(&state).leftovers.len(), 1);
    state.programs =
        Programs::find(&home.0, home.0.join("tools").as_os_str(), &BTreeSet::new()).unwrap();
    assert_eq!(home.skip_reason(&state), SkipReason::ProgramExists);
}

#[test]
fn newer_file_blocks() {
    let home = Home::new("newer");
    home.write(".config/zip/old");
    let state = home.state(&["zip"]);
    assert_eq!(home.scan(&state).leftovers.len(), 1);

    set_time(&home.write(".config/zip/deep/new"), REMOVED + 1);
    assert_eq!(home.skip_reason(&state), SkipReason::ModifiedAfterRemoval);
}

#[test]
fn partly_unreadable_directory_blocks() {
    let home = Home::new("unreadable");
    home.write(".config/zip/a");
    let locked = home.0.join(".config/zip/locked");
    fs::create_dir(&locked).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let reason = home.skip_reason(&home.state(&["zip"]));
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(reason, SkipReason::Unreadable);
}

#[test]
fn symlinked_root_does_not_stop_the_others() {
    let home = Home::new("root-link");
    home.write("dotfiles/zip/a");
    home.write(".cache/zip/a");
    symlink(home.0.join("dotfiles"), home.0.join(".config")).unwrap();
    let (result, errors) = scan_pacman(&home.0, &home.state(&["zip"]));
    assert_eq!(result.leftovers.len(), 1);
    assert!(matches!(&errors[..], [ScanError::NotADirectory(path)] if path.ends_with(".config")));
}

#[test]
fn unlistable_program_directory_is_an_error() {
    let home = Home::new("program-dir");
    home.write(".local/bin/zip");
    let directory = home.0.join(".local/bin");
    // Programs can still be run by name without the read permission.
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o111)).unwrap();
    let programs = Programs::find(&home.0, OsStr::new(""), &BTreeSet::new());
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(matches!(programs, Err(ScanError::Io(path, _)) if path == directory));
}
