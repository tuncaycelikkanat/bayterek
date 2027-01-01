//! Runs the pacman rules on temporary directories.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsStr;
use std::fs::{self, File};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use bayterek_core::{
    Evidence, FileEvidence, KnownFiles, Origin, PackageFile, PackageState, Programs, ScanError,
    ScanResult, SkipReason, scan_pacman,
};

/// A fake home directory that is removed when dropped.
struct Home(PathBuf);

fn at(seconds: u64) -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(seconds)
}

/// In the future, because the tests cannot choose when a file is made.
const REMOVED: u64 = 4_000_000_000;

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
            files: KnownFiles::default(),
            available: BTreeSet::new(),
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
    let result = home.scan(&home.state(&["zip"]));
    assert!(result.leftovers.is_empty(), "{result:?}");
    assert!(result.skipped.is_empty(), "{result:?}");
    for folder in result.folders {
        assert_eq!(folder.origin, Origin::Unknown);
    }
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
fn related_package_blocks() {
    let home = Home::new("related");
    home.write(".config/Spotify/a");
    let mut state = home.state(&["spotify"]);
    for other in ["spotifyd", "my-spotify-launcher", "libspotify"] {
        state.installed.insert(other.to_owned());
    }
    assert_eq!(home.scan(&state).leftovers.len(), 1);
    state.installed.insert("spotify-launcher".to_owned());
    assert_eq!(home.skip_reason(&state), SkipReason::RelatedInstalled);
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
fn command_with_another_name_blocks() {
    let home = Home::new("command");
    home.write(".config/helix/a");
    let mut state = home.state(&["helix"]);
    let find = || Programs::find(&home.0, OsStr::new(""), &BTreeSet::new()).unwrap();
    state.programs = find();
    assert_eq!(home.scan(&state).leftovers.len(), 1);
    home.write(".cargo/bin/hx");
    state.programs = find();
    assert_eq!(home.skip_reason(&state), SkipReason::ProgramExists);
}

#[test]
fn a_menu_shortcut_of_the_user_blocks() {
    let home = Home::new("shortcut");
    home.write(".config/zip/a");
    let mut state = home.state(&["zip"]);
    for (file, text, blocks) in [
        ("zip.desktop", "", true),
        ("org.example.Zip.desktop", "", true),
        (
            "wine/Programs/a.desktop",
            "[Desktop Entry]\nName=Zip\n",
            true,
        ),
        ("b.desktop", "[Desktop Entry]\nStartupWMClass=zip\n", true),
        ("c.desktop", "[Desktop Entry]\nName=Zip Viewer\n", false),
        ("zip.txt", "", false),
    ] {
        let path = home.0.join(".local/share/applications").join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        state.programs = Programs::find(&home.0, OsStr::new(""), &BTreeSet::new()).unwrap();
        if blocks {
            assert_eq!(
                home.skip_reason(&state),
                SkipReason::ProgramExists,
                "{file}"
            );
        } else {
            assert_eq!(home.scan(&state).leftovers.len(), 1, "{file}");
        }
        fs::remove_file(path).unwrap();
    }
}

#[test]
fn a_directory_with_a_program_in_use_blocks() {
    let home = Home::new("in-use");
    let tool = home.write(".local/share/zip/tools/other/run");
    let mut state = home.state(&["zip"]);
    let find = |path: &Path| Programs::find(&home.0, path.as_os_str(), &BTreeSet::new()).unwrap();
    let none = Path::new("");
    let bin = home.0.join(".local/bin");
    fs::create_dir_all(&bin).unwrap();

    // A broken link runs nothing, and neither does one to another place.
    symlink(home.0.join(".local/share/zip/missing"), bin.join("gone")).unwrap();
    symlink(home.write(".local/share/zipper/run"), bin.join("zipper")).unwrap();
    state.programs = find(none);
    assert_eq!(home.scan(&state).leftovers.len(), 1);

    symlink("../share/zip/tools/other/run", bin.join("other")).unwrap();
    state.programs = find(none);
    assert_eq!(home.skip_reason(&state), SkipReason::InUse);
    fs::remove_file(bin.join("other")).unwrap();

    state.programs = find(tool.parent().unwrap());
    assert_eq!(home.skip_reason(&state), SkipReason::InUse);

    let menu = home.0.join(".local/share/applications");
    fs::create_dir_all(&menu).unwrap();
    let entry = format!("[Desktop Entry]\nExec=env A=1 \"{}\" %U\n", tool.display());
    fs::write(menu.join("a.desktop"), entry).unwrap();
    state.programs = find(none);
    assert_eq!(home.skip_reason(&state), SkipReason::InUse);
}

#[test]
fn directories_with_many_users_are_no_leftovers() {
    let home = Home::new("shared");
    for directory in [
        ".config/Electron",
        ".local/share/icons",
        ".local/share/bayterek",
    ] {
        home.write(&format!("{directory}/a"));
    }
    let result = home.scan(&home.state(&["electron", "icons", "bayterek"]));
    assert!(result.leftovers.is_empty(), "{result:?}");
    assert_eq!(result.skipped.len(), 3);
    for skipped in &result.skipped {
        assert_eq!(skipped.reason, SkipReason::NoEvidence);
    }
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
fn old_file_that_was_made_later_blocks() {
    let home = Home::new("made-later");
    // The modification time is old, as in files from an archive.
    set_time(&home.write(".config/zip/old"), 1_000_000);
    let mut state = home.state(&["zip"]);
    assert_eq!(home.scan(&state).leftovers.len(), 1);

    state.removed_at.insert("zip".to_owned(), at(2_000_000));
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

#[test]
fn every_directory_has_an_origin_but_only_leftovers_are_listed() {
    let home = Home::new("origins");
    for file in [
        ".cache/pacman/x",
        ".config/Pacman-git/x",
        ".config/Zip/x",
        ".config/mystery/x",
        ".config/tool/x",
        ".config/file",
        ".local/share/Anki2/x",
        ".local/share/icons/x",
        ".local/state/bayterek/x",
        "commands/tool",
    ] {
        home.write(file);
    }
    symlink(home.0.join(".config/zip"), home.0.join(".config/link")).unwrap();
    let mut state = home.state(&["zip"]);
    let path = home.0.join("commands");
    state.programs = Programs::find(&home.0, path.as_os_str(), &BTreeSet::new()).unwrap();

    let result = home.scan(&state);
    let folders: Vec<_> = result
        .folders
        .iter()
        .map(|folder| {
            let name = folder.path.file_name().unwrap().to_str().unwrap();
            (name, folder.group.as_str(), folder.origin.clone())
        })
        .collect();
    let installed = |same_name| Origin::Installed {
        package: "pacman".to_owned(),
        same_name,
    };
    let removed = Origin::Removed {
        package: "zip".to_owned(),
        same_name: false,
        time: at(REMOVED),
    };
    assert_eq!(
        folders,
        [
            ("pacman", "pacman", installed(true)),
            ("Pacman-git", "pacman", installed(false)),
            ("Zip", "zip", removed),
            ("mystery", "mystery", Origin::Unknown),
            ("tool", "tool", Origin::Program),
            ("Anki2", "anki2", Origin::KnownProgram { program: "Anki" }),
            ("icons", "icons", Origin::Shared),
            ("bayterek", "bayterek", Origin::Bayterek),
        ]
    );
    assert_eq!(result.leftovers.len(), 1);
    assert!(result.skipped.is_empty());
}

#[test]
fn package_files_and_shortcuts_explain_folders_but_change_no_leftover() {
    let home = Home::new("files");
    for file in [
        ".config/Zip/x",
        ".config/vlc/x",
        ".config/My Tool/x",
        ".config/other/x",
    ] {
        home.write(file);
    }
    let menu = home.0.join(".local/share/applications");
    fs::create_dir_all(&menu).unwrap();
    fs::write(menu.join("a.desktop"), "[Desktop Entry]\nName=My Tool\n").unwrap();
    fs::write(home.0.join("entry"), "[Desktop Entry]\nName=other\n").unwrap();
    symlink(home.0.join("entry"), menu.join("b.desktop")).unwrap();

    let mut state = home.state(&["zip"]);
    let before = home.scan(&state);
    let data = |package: &str, name: &str| PackageFile {
        package: package.to_owned(),
        path: Path::new("/usr/share").join(name),
        directory: true,
    };
    // The second one must not hide the removed package.
    let files = vec![data("libvlc", "vlc"), data("libzip", "zip")];
    state.files = KnownFiles::find(&home.0, files);
    let after = home.scan(&state);

    assert_eq!(after.leftovers.len(), 1);
    assert_eq!(after.leftovers, before.leftovers);
    assert_eq!(after.skipped, before.skipped);
    let origin = |name: &str| {
        let path = home.0.join(".config").join(name);
        let folder = after.folders.iter().find(|folder| folder.path == path);
        folder.unwrap().origin.clone()
    };
    assert!(matches!(origin("Zip"), Origin::Removed { .. }));
    assert_eq!(
        origin("vlc"),
        Origin::InstalledFile {
            package: "libvlc".to_owned(),
            evidence: FileEvidence::Data,
        }
    );
    assert_eq!(origin("My Tool"), Origin::Shortcut);
    assert_eq!(origin("other"), Origin::Unknown);
}

#[test]
fn a_package_in_the_repositories_is_only_a_hint() {
    let home = Home::new("available");
    for file in [".config/Foo/x", ".config/foo-extra/x", ".config/zip/x"] {
        home.write(file);
    }
    let mut state = home.state(&["zip"]);
    state.available = BTreeSet::from(["foo".to_owned(), "zip".to_owned()]);
    let result = home.scan(&state);
    assert_eq!(result.leftovers.len(), 1);
    assert!(result.leftovers[0].path.ends_with("zip"));
    let origins: Vec<_> = result.folders.iter().map(|folder| &folder.origin).collect();
    let available = Origin::Available {
        package: "foo".to_owned(),
    };
    assert_eq!(origins[..2], [&available, &Origin::Unknown]);
    assert!(matches!(origins[2], Origin::Removed { .. }));
}
