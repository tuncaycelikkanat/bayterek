//! Opens files with the default program of the desktop.
//!
//! `gio` belongs to GLib, which the desktop needs anyway. It starts the program
//! itself, no shell is involved. Another process could still replace the file
//! after the last check, but only one that may already write to that folder.

use std::ffi::{OsStr, OsString};
use std::io::ErrorKind;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};

use bayterek_core::{Entry, ReadError, read_start};

const GIO: &str = "gio";
/// Enough for the first bytes that tell the type of a program.
const START: usize = 4096;
const EXECUTE_BITS: u32 = 0o111;

/// Names of files that run something or install something. Names are compared
/// without case.
const REFUSED_ENDINGS: [&str; 48] = [
    "apk",
    "appx",
    "appimage",
    "bash",
    "bat",
    "bin",
    "class",
    "cmd",
    "com",
    "command",
    "cpl",
    "crx",
    "csh",
    "deb",
    "desktop",
    "exe",
    "fish",
    "flatpak",
    "flatpakref",
    "flatpakrepo",
    "hta",
    "jar",
    "jnlp",
    "jse",
    "ksh",
    "lnk",
    "msi",
    "msix",
    "msp",
    "oxt",
    "pif",
    "ps1",
    "reg",
    "rpm",
    "run",
    "scr",
    "service",
    "sh",
    "snap",
    "so",
    "vbe",
    "vbox-extpack",
    "vbs",
    "vsix",
    "wsf",
    "wsh",
    "xpi",
    "zsh",
];

const REFUSED_TYPES: [&str; 29] = [
    "application/java-archive",
    "application/vnd.android.package-archive",
    "application/vnd.appimage",
    "application/vnd.debian.binary-package",
    "application/vnd.flatpak",
    "application/vnd.flatpak.ref",
    "application/vnd.flatpak.repo",
    "application/vnd.microsoft.portable-executable",
    "application/vnd.openofficeorg.extension",
    "application/x-desktop",
    "application/x-executable",
    "application/x-iso9660-appimage",
    "application/x-java-archive",
    "application/x-java-jnlp-file",
    "application/x-ms-dos-executable",
    "application/x-ms-shortcut",
    "application/x-msdos-program",
    "application/x-msdownload",
    "application/x-msi",
    "application/x-pie-executable",
    "application/x-python-bytecode",
    "application/x-rpm",
    "application/x-sharedlib",
    "application/x-shellscript",
    "application/x-source-rpm",
    "application/x-virtualbox-vbox-extpack",
    "inode/symlink",
    "application/x-alpm-package",
    "text/x-shellscript",
];

#[derive(Debug, PartialEq, Eq)]
pub enum OpenError {
    /// Not a normal file.
    NotAFile,
    /// It is not the file that was listed.
    Changed,
    /// It would run or install something.
    Program,
    /// The desktop has no program for this type.
    NoHandler(String),
    /// `gio` is missing or reported a problem.
    Launcher(String),
    Io(String),
}

impl From<ReadError> for OpenError {
    fn from(error: ReadError) -> Self {
        match error {
            ReadError::NotAFile => Self::NotAFile,
            ReadError::Changed => Self::Changed,
            ReadError::Io(error) => Self::Io(error.to_string()),
        }
    }
}

pub(crate) fn open(home: &Path, folder: &[OsString], entry: &Entry) -> Result<(), OpenError> {
    let (path, start) = read_start(home, folder, entry, START)?;
    if entry.mode.is_none_or(|mode| mode & EXECUTE_BITS != 0)
        || has_refused_ending(&entry.name)
        || starts_like_a_program(&start)
    {
        return Err(OpenError::Program);
    }
    let kind = content_type(&path)?;
    if REFUSED_TYPES.contains(&kind.as_str()) {
        return Err(OpenError::Program);
    }
    // It prints the same line for every type without a program, and succeeds.
    if !text(gio().args(["mime", &kind]))?.starts_with("Default application") {
        return Err(OpenError::NoHandler(kind));
    }
    read_start(home, folder, entry, 0)?;
    // It can have become a program since it was listed.
    if is_executable(&path)? {
        return Err(OpenError::Program);
    }
    run(gio().arg("open").arg(&path))
}

/// Shows the entry in the file manager of the desktop, or only its folder if
/// that file manager cannot select one.
pub(crate) fn show_in_file_manager(folder: &Path, name: Option<&OsStr>) -> Result<(), OpenError> {
    if let Some(name) = name {
        let mut call = Command::new("gdbus");
        call.args([
            "call",
            "--session",
            "--timeout=10",
            "--dest=org.freedesktop.FileManager1",
            "--object-path=/org/freedesktop/FileManager1",
            "--method=org.freedesktop.FileManager1.ShowItems",
        ])
        .arg(format!("['{}']", file_uri(&folder.join(name))))
        .arg("''");
        if run(&mut call).is_ok() {
            return Ok(());
        }
    }
    run(gio().arg("open").arg(folder))
}

fn is_executable(path: &Path) -> Result<bool, OpenError> {
    match path.symlink_metadata() {
        Ok(found) => Ok(found.permissions().mode() & EXECUTE_BITS != 0),
        Err(_) => Err(OpenError::Changed),
    }
}

/// Has only letters, digits and `%/-_.~`, so it needs no quoting anywhere.
fn file_uri(path: &Path) -> String {
    let mut uri = "file://".to_owned();
    for &byte in path.as_os_str().as_bytes() {
        if byte.is_ascii_alphanumeric() || b"/-_.~".contains(&byte) {
            uri.push(char::from(byte));
        } else {
            uri.push_str(&format!("%{byte:02X}"));
        }
    }
    uri
}

fn has_refused_ending(name: &OsStr) -> bool {
    let name = name.to_string_lossy().trim_end().to_lowercase();
    name.rsplit_once('.')
        .is_some_and(|(_, ending)| REFUSED_ENDINGS.contains(&ending))
        // Packages of pacman.
        || name.contains(".pkg.tar")
}

fn starts_like_a_program(start: &[u8]) -> bool {
    [&b"\x7fELF"[..], b"#!", b"MZ"]
        .iter()
        .any(|magic| start.starts_with(magic))
        || start
            .split(|&byte| byte == b'\n')
            .any(|line| line.trim_ascii() == b"[Desktop Entry]")
}

fn content_type(path: &Path) -> Result<String, OpenError> {
    let mut command = gio();
    command
        .args([
            "info",
            "--nofollow-symlinks",
            "--attributes=standard::content-type",
        ])
        .arg(path);
    type_in(&text(&mut command)?)
        .map(str::to_owned)
        .ok_or_else(|| OpenError::Launcher("gio did not tell the type of the file".to_owned()))
}

/// The path is printed first, and a name in it can look like the line with the
/// type. So only the last one counts.
fn type_in(output: &str) -> Option<&str> {
    output
        .lines()
        .rev()
        .find_map(|line| line.trim().strip_prefix("standard::content-type: "))
}

fn gio() -> Command {
    let mut command = Command::new(GIO);
    // The program that starts must not think that it is Bayterek.
    for name in [
        "GIO_LAUNCHED_DESKTOP_FILE",
        "GIO_LAUNCHED_DESKTOP_FILE_PID",
        "DESKTOP_STARTUP_ID",
        "XDG_ACTIVATION_TOKEN",
    ] {
        command.env_remove(name);
    }
    command.stdin(Stdio::null());
    command
}

/// What a command of `gio` prints, in English.
fn text(command: &mut Command) -> Result<String, OpenError> {
    let output = command
        .env("LC_ALL", "C.UTF-8")
        .output()
        .map_err(launcher)?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        return Err(OpenError::Launcher(error.trim().to_owned()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The program that starts may keep the output open for hours, so nothing waits
/// for it.
fn run(command: &mut Command) -> Result<(), OpenError> {
    let status = command
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(launcher)?;
    if status.success() {
        Ok(())
    } else {
        Err(OpenError::Launcher(status.to_string()))
    }
}

fn launcher(error: std::io::Error) -> OpenError {
    match error.kind() {
        ErrorKind::NotFound => OpenError::Launcher("the command was not found".to_owned()),
        _ => OpenError::Launcher(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_programs_by_name() {
        for name in [
            "a.sh",
            "A.Desktop",
            "x.AppImage",
            "photo.jpg.exe",
            "a.sh ",
            "x.tar.run",
            "zed-1-1-x86_64.pkg.tar.zst",
            "a.oxt",
            "b.vbox-extpack",
        ] {
            assert!(has_refused_ending(OsStr::new(name)), "{name}");
        }
        for name in ["a.pdf", "sh", "notes.sh.txt", "photo.jpg", ".bashrc"] {
            assert!(!has_refused_ending(OsStr::new(name)), "{name}");
        }
    }

    #[test]
    fn recognizes_programs_by_content() {
        for start in [
            &b"\x7fELF\x02"[..],
            b"#!/bin/sh\n",
            b"MZ\x90",
            b"# comment\n[Desktop Entry]\r\nExec=x",
        ] {
            assert!(starts_like_a_program(start));
        }
        assert!(!starts_like_a_program(b""));
        assert!(!starts_like_a_program(b"%PDF-1.7 #!"));
    }

    #[test]
    fn a_name_cannot_tell_the_type() {
        let output = "local path: /home/a/x\nstandard::content-type: text/plain\n\
            attributes:\n  standard::content-type: application/x-rpm\n";
        assert_eq!(type_in(output), Some("application/x-rpm"));
        assert_eq!(type_in("attributes:\n"), None);
    }

    #[test]
    fn a_uri_needs_no_quoting() {
        assert_eq!(
            file_uri(Path::new("/home/a/it's ç', '%")),
            "file:///home/a/it%27s%20%C3%A7%27%2C%20%27%25"
        );
    }
}
