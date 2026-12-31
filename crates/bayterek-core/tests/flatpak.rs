//! Runs the Flatpak rules on temporary directories.

use std::collections::BTreeSet;
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use bayterek_core::{Confidence, KnownWriter, ScanError, ScanResult, SkipReason, scan_flatpak};

/// A fake home directory that is removed when dropped.
struct Home(PathBuf);

impl Home {
    fn new(test: &str) -> Self {
        let path = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("core-{test}-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn app(&self, id: &str) -> PathBuf {
        self.0.join(".var/app").join(id)
    }

    fn write(&self, id: &str, file: &str, size: usize) {
        let path = self.app(id).join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, vec![b'x'; size]).unwrap();
    }

    fn launch(&self, id: &str) {
        for name in ["cache", "config", "data"] {
            fs::create_dir_all(self.app(id).join(name)).unwrap();
        }
    }

    fn scan(&self, installed: &[&str]) -> ScanResult {
        let installed: BTreeSet<_> = installed.iter().map(|id| (*id).to_owned()).collect();
        scan_flatpak(&self.0, &installed).unwrap()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn only_skip_reason(result: &ScanResult) -> SkipReason {
    assert!(result.leftovers.is_empty(), "{result:?}");
    assert_eq!(result.skipped.len(), 1, "{result:?}");
    result.skipped[0].reason
}

#[test]
fn missing_directory_gives_no_results() {
    assert_eq!(Home::new("missing").scan(&[]), ScanResult::default());
}

#[test]
fn launched_and_removed_app_is_a_leftover() {
    let home = Home::new("removed");
    home.launch("org.example.Gone");
    home.write("org.example.Gone", "cache/a", 10_000);
    home.write("org.example.Gone", ".ld.so/active", 1);
    home.write("org.example.Gone", "config/b", 1);
    home.write("org.example.Gone", "data/save", 1);
    home.write("org.example.Gone", ".hidden", 1);

    let result = home.scan(&["org.example.Other"]);
    assert_eq!(result.leftovers.len(), 1);
    let leftover = &result.leftovers[0];
    assert_eq!(leftover.path, home.app("org.example.Gone"));
    assert_eq!(leftover.evidence.confidence(), Confidence::High);
    assert_eq!(leftover.contents.cache.files, 2);
    assert_eq!(leftover.contents.config.files, 1);
    assert_eq!(leftover.contents.user_data.files, 2);
    assert!(!leftover.contents.incomplete);
}

#[test]
fn installed_app_is_skipped() {
    let home = Home::new("installed");
    home.launch("org.example.App");
    assert_eq!(
        only_skip_reason(&home.scan(&["org.example.App"])),
        SkipReason::Installed
    );
}

#[test]
fn plasma_browser_files_are_not_a_leftover() {
    let home = Home::new("plasma");
    let id = "com.google.Chrome";
    home.write(id, "plasma-browser-integration-host", 1);
    home.write(
        id,
        "config/google-chrome/NativeMessagingHosts/org.kde.plasma.browser_integration.json",
        1,
    );
    assert_eq!(
        only_skip_reason(&home.scan(&[])),
        SkipReason::CreatedBy(KnownWriter::PlasmaBrowserIntegration)
    );

    // One unknown file is enough to stop blaming Plasma.
    home.write(id, "config/other", 1);
    assert_eq!(only_skip_reason(&home.scan(&[])), SkipReason::NoEvidence);
}

#[test]
fn removed_browser_with_plasma_files_is_a_leftover() {
    let home = Home::new("browser");
    home.launch("org.mozilla.firefox");
    home.write("org.mozilla.firefox", "plasma-browser-integration-host", 1);
    assert_eq!(home.scan(&[]).leftovers.len(), 1);
}

#[test]
fn partial_or_empty_directories_are_not_evidence() {
    let home = Home::new("partial");
    fs::create_dir_all(home.app("org.example.Empty")).unwrap();
    home.write("org.example.Partial", "config/a", 1);
    home.write("org.example.Partial", "data/a", 1);
    fs::write(home.app("stray-file"), "x").unwrap();

    let result = home.scan(&[]);
    assert!(result.leftovers.is_empty());
    assert_eq!(result.skipped.len(), 3);
    assert!(
        result
            .skipped
            .iter()
            .all(|s| s.reason == SkipReason::NoEvidence)
    );
}

#[test]
fn symbolic_links_are_not_followed() {
    let home = Home::new("links");
    let outside = home.0.join("outside");
    for name in ["cache", "config", "data"] {
        fs::create_dir_all(outside.join(name)).unwrap();
    }
    fs::write(outside.join("data/big"), vec![b'x'; 1_000_000]).unwrap();

    home.launch("org.example.Gone");
    symlink(&outside, home.app("org.example.Gone").join("data/link")).unwrap();
    symlink(&outside, home.app("org.example.Link")).unwrap();
    fs::create_dir_all(home.app("org.example.Fake")).unwrap();
    for name in ["cache", "config", "data"] {
        symlink(outside.join(name), home.app("org.example.Fake").join(name)).unwrap();
    }

    let result = home.scan(&[]);
    assert_eq!(result.leftovers.len(), 1, "{result:?}");
    let contents = &result.leftovers[0].contents;
    assert!(contents.total_bytes() < 1_000_000);
    assert_eq!(contents.user_data.files, 0);
}

#[test]
fn symlinked_root_is_refused() {
    let home = Home::new("root-link");
    fs::create_dir_all(home.0.join("elsewhere/app")).unwrap();
    symlink(home.0.join("elsewhere"), home.0.join(".var")).unwrap();
    assert!(matches!(
        scan_flatpak(&home.0, &BTreeSet::new()),
        Err(ScanError::NotADirectory(_))
    ));
}

#[test]
fn hard_links_are_counted_once() {
    let home = Home::new("hard-links");
    home.launch("org.example.Gone");
    home.write("org.example.Gone", "data/a", 1_000_000);
    let data = home.app("org.example.Gone").join("data");
    fs::hard_link(data.join("a"), data.join("b")).unwrap();

    let result = home.scan(&[]);
    let user_data = result.leftovers[0].contents.user_data;
    assert_eq!(user_data.files, 2);
    assert!(
        (1_000_000..2_000_000).contains(&user_data.bytes),
        "{user_data:?}"
    );
}

#[test]
fn unreadable_directories_are_reported() {
    let home = Home::new("unreadable");
    home.launch("org.example.Gone");
    let locked = [
        home.app("org.example.Gone").join("data"),
        home.app("org.example.Locked"),
    ];
    fs::create_dir_all(&locked[1]).unwrap();
    for path in &locked {
        fs::set_permissions(path, fs::Permissions::from_mode(0o000)).unwrap();
    }
    let result = home.scan(&[]);
    for path in &locked {
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    assert!(result.leftovers[0].contents.incomplete);
    assert_eq!(result.skipped[0].reason, SkipReason::Unreadable);
}
