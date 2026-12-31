//! Runs `bayterek scan` with a fake home directory and a fake `flatpak`.

use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

const FAKE_PATH: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/bin:/usr/bin:/bin"
);

struct Home(PathBuf);

impl Home {
    fn new(test: &str) -> Self {
        let path = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("cli-{test}-{}", std::process::id()));
        fs::create_dir_all(path.join("system/repo")).unwrap();
        Self(path)
    }

    fn launch(&self, id: &str) {
        for name in ["cache", "config", "data"] {
            fs::create_dir_all(self.0.join(".var/app").join(id).join(name)).unwrap();
        }
    }

    fn installed(&self, list: &str) {
        fs::write(self.0.join("flatpak-list"), list).unwrap();
    }

    fn scan(&self, path: &str) -> Output {
        Command::new(env!("CARGO_BIN_EXE_bayterek"))
            .arg("scan")
            .env("HOME", &self.0)
            .env("PATH", path)
            .env_remove("XDG_DATA_HOME")
            .env_remove("FLATPAK_USER_DIR")
            .output()
            .unwrap()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn lists_leftovers_and_explains_the_rest() {
    let home = Home::new("list");
    home.launch("org.example.Gone");
    home.launch("org.example.Kept");
    home.installed("org.example.Kept\n");
    let save = home.0.join(".var/app/org.example.Gone/data/save");
    fs::write(&save, "x").unwrap();

    let output = home.scan(FAKE_PATH);
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(output.status.success());
    let (listed, skipped) = text.split_once("Not listed as leftovers:").unwrap();
    assert!(listed.contains(".var/app/org.example.Gone\n"), "{text}");
    assert!(listed.contains("Confidence: high"), "{text}");
    assert!(listed.contains("Warning:    may contain saves"), "{text}");
    assert!(!listed.contains("org.example.Kept"), "{text}");
    assert!(
        skipped.contains("Installed (1):\n    org.example.Kept"),
        "{text}"
    );
    assert!(save.exists());
}

#[test]
fn lists_nothing_when_installed_apps_are_unknown() {
    let home = Home::new("unknown");
    home.launch("org.example.Gone");

    // The first run has a failing flatpak, the second has none.
    for path in [FAKE_PATH, "/nonexistent"] {
        let output = home.scan(path);
        assert_eq!(output.status.code(), Some(1), "{path}");
        assert!(output.stdout.is_empty(), "{path}");
        let error = String::from_utf8_lossy(&output.stderr);
        assert!(error.contains("nothing was scanned"), "{error}");
    }
}

fn assert_nothing_scanned(home: &Home, case: &str) {
    let output = home.scan(FAKE_PATH);
    assert_eq!(output.status.code(), Some(1), "{case}");
    assert!(output.stdout.is_empty(), "{case}");
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(error.contains("could not read"), "{case}: {error}");
}

#[test]
fn lists_nothing_when_an_installation_cannot_be_read() {
    let home = Home::new("installations");
    home.launch("org.example.Hidden");
    home.installed("");
    let user = home.0.join(".local/share/flatpak");
    fs::create_dir_all(user.join("repo")).unwrap();
    assert!(home.scan(FAKE_PATH).status.success());

    fs::set_permissions(&user, fs::Permissions::from_mode(0o000)).unwrap();
    let output = home.scan(FAKE_PATH);
    fs::set_permissions(&user, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());

    fs::remove_dir(user.join("repo")).unwrap();
    assert_nothing_scanned(&home, "user installation without repo");

    fs::remove_dir(&user).unwrap();
    symlink(home.0.join("not-mounted"), &user).unwrap();
    assert_nothing_scanned(&home, "broken link to user installation");

    fs::remove_file(&user).unwrap();
    assert!(home.scan(FAKE_PATH).status.success());
    fs::remove_dir_all(home.0.join("system")).unwrap();
    assert_nothing_scanned(&home, "missing system installation");
}
