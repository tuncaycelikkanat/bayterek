//! Runs the commands with a fake home directory and fake package managers.

use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, SystemTime};

const FAKE_PATH: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/bin:/usr/bin:/bin"
);

struct Home(PathBuf);

/// Writes a file that is older than the removals in the log.
fn write_old(path: &Path) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let time = SystemTime::UNIX_EPOCH + Duration::from_secs(1_500_000_000);
    fs::File::create(path).unwrap().set_modified(time).unwrap();
}

impl Home {
    fn new(test: &str) -> Self {
        let path = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("cli-{test}-{}", std::process::id()));
        fs::create_dir_all(path.join("system/repo")).unwrap();
        fs::write(path.join("pacman-list"), "pacman\n").unwrap();
        fs::write(path.join("pacman.log"), "").unwrap();
        Self(path)
    }

    /// Writes a log in which pacman removed these packages just now. Folders
    /// that are made later are no leftovers.
    fn removed(&self, packages: &[&str]) {
        let date = Command::new("date").args(["-u", "+%FT%T%z"]).output();
        let date = String::from_utf8(date.unwrap().stdout).unwrap();
        let log: String = packages
            .iter()
            .map(|name| format!("[{}] [ALPM] removed {name} (1-1)\n", date.trim()))
            .collect();
        fs::write(self.0.join("pacman.log"), log).unwrap();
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
        self.command(env!("CARGO_BIN_EXE_bayterek"), path)
            .arg("scan")
            .output()
            .unwrap()
    }

    fn command(&self, program: &str, path: &str) -> Command {
        let mut command = Command::new(program);
        command
            .env("HOME", &self.0)
            .env("PATH", path)
            .env_remove("XDG_DATA_HOME")
            .env_remove("FLATPAK_USER_DIR");
        command
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command(env!("CARGO_BIN_EXE_bayterek"), FAKE_PATH)
            .args(args)
            .stdin(Stdio::null())
            .output()
            .unwrap()
    }

    /// Runs `bayterek trash` in a pseudo terminal and types `answer`.
    fn trash(&self, path: &Path, answer: &str) -> Output {
        self.trash_after(path, answer, || ())
    }

    /// Calls `before_answer` while the question is open.
    fn trash_after(&self, path: &Path, answer: &str, before_answer: impl FnOnce()) -> Output {
        let mut child = self
            .command("script", FAKE_PATH)
            .args(["--quiet", "--return", "--command"])
            .arg(format!(
                "'{}' trash '{}'",
                env!("CARGO_BIN_EXE_bayterek"),
                path.display()
            ))
            .arg("/dev/null")
            .env("SHELL", "/bin/sh")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        // Read up to the question, or to the end if there is none.
        let mut stdout = child.stdout.take().unwrap();
        let mut text = Vec::new();
        let mut byte = [0];
        while !text.ends_with(b"to the trash: ") && stdout.read(&mut byte).unwrap() == 1 {
            text.push(byte[0]);
        }
        before_answer();
        // Without a question the command may have ended already.
        let _ = writeln!(stdin, "{answer}");
        stdout.read_to_end(&mut text).unwrap();
        let mut output = child.wait_with_output().unwrap();
        drop(stdin);
        output.stdout = text;
        output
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
        assert!(error.contains("Flatpak scan is incomplete"), "{error}");
        assert!(error.contains("pacman scan is incomplete"), "{error}");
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

#[test]
fn lists_pacman_leftovers() {
    let home = Home::new("pacman");
    home.installed("");
    fs::write(home.0.join("pacman-provided"), "replaced").unwrap();
    fs::write(home.0.join("pacman-replaced"), "renamed<=2-1  other").unwrap();
    for name in [
        "renamed",
        "other",
        "gone-app",
        "Gone-App",
        "replaced",
        "used",
        "unrelated",
    ] {
        write_old(&home.0.join(".config").join(name).join("settings"));
    }
    home.removed(&[
        "gone-app",
        "replaced",
        "renamed",
        "replaced-git",
        "other-bin",
    ]);
    let old = "[2001-01-01T00:00:00+0000] [ALPM] removed used (1-1)\n";
    let log = home.0.join("pacman.log");
    fs::write(&log, fs::read_to_string(&log).unwrap() + old).unwrap();

    let output = home.scan(FAKE_PATH);
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(output.status.success(), "{text}");
    let (listed, skipped) = text.split_once("Not listed as leftovers:").unwrap();
    assert!(listed.contains(".config/gone-app\n"), "{text}");
    assert!(listed.contains("Confidence: high"), "{text}");
    assert!(listed.contains(".config/Gone-App\n"), "{text}");
    assert!(listed.contains("Confidence: guess"), "{text}");
    assert!(
        skipped
            .contains("replacement is installed (3):\n    .config/other\n    .config/renamed\n    .config/replaced"),
        "{text}"
    );
    assert!(
        skipped.contains("Changed or made after the package was removed (1):\n    .config/used"),
        "{text}"
    );
    assert!(!text.contains("unrelated"), "{text}");
}

#[test]
fn works_without_flatpak() {
    let home = Home::new("no-flatpak");
    fs::create_dir_all(home.0.join(".config/gone-app")).unwrap();
    fs::create_dir_all(home.0.join(".config/moved-app")).unwrap();
    home.removed(&["gone-app", "moved-app"]);
    // An AppImage in a translated download directory.
    let line = "XDG_DOWNLOAD_DIR=\"$HOME/İndirilenler\"\n";
    fs::write(home.0.join(".config/user-dirs.dirs"), line).unwrap();
    fs::create_dir(home.0.join("İndirilenler")).unwrap();
    fs::write(home.0.join("İndirilenler/Moved-App-2.0.AppImage"), "").unwrap();
    // The same fake commands, but no flatpak. The system may have a real one.
    let bin = home.0.join("only-pacman");
    fs::create_dir(&bin).unwrap();
    for name in ["pacman", "pacman-conf"] {
        let source = FAKE_PATH.split(':').next().unwrap();
        symlink(Path::new(source).join(name), bin.join(name)).unwrap();
    }
    symlink("/bin/cat", bin.join("cat")).unwrap();
    // The desktop creates this without Flatpak.
    fs::create_dir_all(home.0.join(".local/share/flatpak/db")).unwrap();

    let output = home.scan(bin.to_str().unwrap());
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{output:?}");
    let (listed, skipped) = text.split_once("Not listed as leftovers:").unwrap();
    assert!(listed.contains(".config/gone-app\n"), "{text}");
    assert!(!listed.contains("moved-app"), "{text}");
    assert!(
        skipped.contains("outside pacman (1):\n    .config/moved-app"),
        "{text}"
    );

    // With Flatpak data, something is missing from the result.
    home.launch("org.example.Gone");
    let output = home.scan(bin.to_str().unwrap());
    assert_eq!(output.status.code(), Some(1));
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(error.contains("Flatpak scan is incomplete"), "{error}");
}

#[test]
fn pacman_problem_keeps_flatpak_results() {
    let home = Home::new("one-source");
    home.launch("org.example.Gone");
    home.installed("");
    fs::remove_file(home.0.join("pacman.log")).unwrap();

    let output = home.scan(FAKE_PATH);
    assert_eq!(output.status.code(), Some(1));
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains("org.example.Gone"), "{text}");
    assert!(!text.contains("pacman leftovers"), "{text}");
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(error.contains("pacman scan is incomplete"), "{error}");
    assert!(!error.contains("Flatpak scan is incomplete"), "{error}");
}

fn text(output: &Output) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
}

#[test]
fn trash_needs_the_exact_answer_and_can_be_undone() {
    let home = Home::new("trash");
    home.launch("org.example.Gone");
    home.installed("");
    let path = home.0.join(".var/app/org.example.Gone");
    fs::write(path.join("data/save"), "x").unwrap();

    for answer in ["", "y", "no", "YES"] {
        let output = home.trash(&path, answer);
        assert!(text(&output).contains("Nothing was moved."), "{output:?}");
        assert!(path.join("data/save").exists());
    }
    assert!(text(&home.run(&["history"])).contains("Nothing was moved yet."));

    let output = home.trash(&path, "yes");
    assert!(output.status.success(), "{output:?}");
    assert!(text(&output).contains("may contain saves"), "{output:?}");
    assert!(text(&output).contains("bayterek restore 1"), "{output:?}");
    assert!(!path.exists());

    let output = home.run(&["restore", "1"]);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(fs::read(path.join("data/save")).unwrap(), b"x");
    let history = text(&home.run(&["history"]));
    assert!(history.contains("done, restored later"), "{history}");
    assert!(history.contains("restore 1"), "{history}");

    for id in ["1", "2", "9", "x", "-1"] {
        assert_eq!(home.run(&["restore", id]).status.code(), Some(1), "{id}");
    }
}

#[test]
fn trash_moves_only_listed_leftovers() {
    let home = Home::new("trash-listed");
    home.launch("org.example.Kept");
    home.installed("org.example.Kept\n");
    let documents = home.0.join("Documents");
    fs::create_dir(&documents).unwrap();
    let protected = home.0.join(".local/share/kwalletd");
    fs::create_dir_all(protected.join("login")).unwrap();
    home.removed(&["kwalletd"]);

    for (path, message) in [
        (home.0.join(".var/app/org.example.Kept"), "does not list"),
        (documents, "does not list"),
        (home.0.clone(), "does not list"),
        (home.0.join("missing"), "does not list"),
        (protected, "is protected"),
    ] {
        let output = home.trash(&path, "yes");
        assert_eq!(output.status.code(), Some(1), "{output:?}");
        assert!(text(&output).contains(message), "{output:?}");
    }
    assert!(home.0.join(".local/share/kwalletd/login").exists());
    assert!(!home.0.join(".local/share/Trash").exists());
}

#[test]
fn trash_refuses_to_run_without_a_terminal() {
    let home = Home::new("trash-pipe");
    home.launch("org.example.Gone");
    home.installed("");
    let path = home.0.join(".var/app/org.example.Gone");
    let output = home.run(&["trash", path.to_str().unwrap()]);
    assert_eq!(output.status.code(), Some(1));
    assert!(text(&output).contains("needs a terminal"), "{output:?}");
    assert!(path.exists());
}

#[test]
fn change_during_the_question_is_refused_and_recorded() {
    let home = Home::new("trash-changed");
    home.installed("");
    // A change deep inside, and an app that was installed again.
    for (id, change) in [("org.example.Used", "data/new"), ("org.example.Back", "")] {
        home.launch(id);
        let path = home.0.join(".var/app").join(id);
        let output = home.trash_after(&path, "yes", || {
            if change.is_empty() {
                home.installed(&format!("{id}\n"));
            } else {
                fs::write(path.join(change), "x").unwrap();
            }
        });
        assert_eq!(output.status.code(), Some(1), "{output:?}");
        assert!(
            text(&output).contains("changed since it was checked"),
            "{output:?}"
        );
        assert!(path.join("data").exists());
        let history = text(&home.run(&["history"]));
        assert!(
            history.contains(&format!("{id}\n    failed: something changed")),
            "{history}"
        );
    }
}
