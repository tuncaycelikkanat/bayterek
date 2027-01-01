//! Finds programs that were installed without pacman.

use std::collections::{BTreeSet, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, ErrorKind};
use std::os::unix::ffi::OsStringExt;
use std::path::{Path, PathBuf};

use crate::files::{USER_MENU, command_paths, possible_names};
use crate::model::ScanError;
use crate::pacman::base_name;

/// Searched in addition to `PATH`, which can differ between sessions.
const HOME_COMMAND_DIRS: [&str; 3] = [".local/bin", ".cargo/bin", "bin"];
/// People keep AppImages here, but also files that are not programs.
const HOME_DOWNLOAD_DIRS: [&str; 7] = [
    "Applications",
    "AppImages",
    "Apps",
    "Desktop",
    "Downloads",
    "opt",
    ".local/share/AppImages",
];
/// Desktops can use other names for two of them, for example translated ones.
const USER_DIRS: &str = ".config/user-dirs.dirs";
const USER_DIR_KEYS: [&str; 2] = ["XDG_DESKTOP_DIR", "XDG_DOWNLOAD_DIR"];
const APPIMAGE_SUFFIX: &str = ".appimage";

/// Names of programs that exist outside of pacman.
#[derive(Debug, Default)]
pub struct Programs {
    /// Names in the directories that hold commands.
    commands: HashSet<String>,
    /// Names that may be a program. Enough to block a leftover, but not to say
    /// that such a program exists.
    possible: HashSet<String>,
    /// Lowercase file names. They usually include a version.
    app_images: Vec<String>,
    /// Files and directories below the home directory that commands and menu
    /// entries lead to. They are in use, whatever their names are.
    used: Vec<PathBuf>,
}

impl Programs {
    /// `path` has the format of the `PATH` variable. Fails if a directory may
    /// hold programs that we cannot see.
    pub fn find(
        home: &Path,
        path: &OsStr,
        flatpak_apps: &BTreeSet<String>,
    ) -> Result<Self, ScanError> {
        let mut programs = Self::default();
        for app in flatpak_apps {
            // Any part can be the program: org.gimp.GIMP, com.spotify.Client.
            programs.possible.extend(app.split('.').map(base_name));
        }

        let directories = std::env::split_paths(path)
            .chain(HOME_COMMAND_DIRS.iter().map(|name| home.join(name)))
            .collect::<BTreeSet<PathBuf>>();
        for directory in directories {
            programs.add_used(home, &directory);
            programs
                .add_links(home, &directory)
                .map_err(|error| ScanError::Io(directory.clone(), error))?;
            programs
                .add_directory(&directory, true)
                .map_err(|error| ScanError::Io(directory, error))?;
        }
        let user_dirs = home.join(USER_DIRS);
        let translated = match fs::read(&user_dirs) {
            Ok(text) => parse_user_dirs(home, &text),
            Err(error) if error.kind() == ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(ScanError::Io(user_dirs, error)),
        };
        let downloads = HOME_DOWNLOAD_DIRS
            .iter()
            .map(|name| home.join(name))
            .chain(translated)
            .collect::<BTreeSet<_>>();
        for directory in downloads {
            programs
                .add_directory(&directory, false)
                .map_err(|error| ScanError::Io(directory, error))?;
        }
        let menu = home.join(USER_MENU.iter().collect::<PathBuf>());
        programs
            .add_shortcuts(home, &menu)
            .map_err(|error| ScanError::Io(menu, error))?;
        Ok(programs)
    }

    /// Someone who installs a program by hand often gives it a menu entry.
    fn add_shortcuts(&mut self, home: &Path, menu: &Path) -> io::Result<()> {
        if !is_usable(menu)? {
            return Ok(());
        }
        let mut pending = vec![menu.to_owned()];
        while let Some(directory) = pending.pop() {
            for entry in fs::read_dir(directory)? {
                let entry = entry?;
                let path = entry.path();
                if entry.file_type()?.is_dir() {
                    pending.push(path);
                } else if fs::metadata(&path).is_ok_and(|metadata| metadata.is_file()) {
                    let names = possible_names(&path);
                    self.possible
                        .extend(names.iter().map(|name| base_name(name)));
                    for used in command_paths(&path) {
                        self.add_used(home, &used);
                    }
                }
            }
        }
        Ok(())
    }

    /// Tools like uv keep programs in their own directory and link to them.
    fn add_links(&mut self, home: &Path, directory: &Path) -> io::Result<()> {
        if !is_usable(directory)? {
            return Ok(());
        }
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            if entry.file_type()?.is_symlink() {
                self.add_used(home, &entry.path());
                if let Ok(target) = fs::read_link(entry.path()) {
                    self.add_used(home, &directory.join(target));
                }
            }
        }
        Ok(())
    }

    /// Remembers `path` and where it leads to, if it exists.
    fn add_used(&mut self, home: &Path, path: &Path) {
        let Ok(target) = fs::canonicalize(path) else {
            return;
        };
        let real_home = fs::canonicalize(home).unwrap_or_else(|_| home.to_owned());
        for path in [path.to_owned(), target] {
            if path.starts_with(home) || path.starts_with(&real_home) {
                self.used.push(path);
            }
        }
    }

    /// Whether a command or a menu entry leads into the directory.
    pub(crate) fn uses(&self, directory: &Path) -> bool {
        let real = fs::canonicalize(directory);
        self.used.iter().any(|used| {
            used.starts_with(directory) || real.as_ref().is_ok_and(|real| used.starts_with(real))
        })
    }

    fn add_directory(&mut self, directory: &Path, commands: bool) -> io::Result<()> {
        if !is_usable(directory)? {
            return Ok(());
        }
        for entry in fs::read_dir(directory)? {
            self.add_file(&entry?.file_name().to_string_lossy(), commands);
        }
        Ok(())
    }

    fn add_file(&mut self, name: &str, command: bool) {
        let lowercase = name.to_lowercase();
        if lowercase.ends_with(APPIMAGE_SUFFIX) {
            self.app_images.push(lowercase);
        } else if command {
            self.commands.insert(base_name(name));
        } else {
            self.possible.insert(base_name(name));
        }
    }

    /// Whether a program with this name may exist.
    pub(crate) fn contains(&self, base: &str) -> bool {
        self.possible.contains(base)
            || self.has_command(base)
            // The vendor can come first: UltiMaker-Cura-5.4.0.AppImage
            || self.app_images.iter().any(|name| has_word(name, base))
    }

    /// Whether there is a command or an AppImage with this name.
    pub(crate) fn has_command(&self, base: &str) -> bool {
        self.commands.contains(base)
            || self.app_images.iter().any(|name| {
                name.strip_prefix(base)
                    .is_some_and(|rest| !rest.starts_with(char::is_alphanumeric))
            })
    }
}

/// Whether there is such a directory. If even this cannot be seen, no program
/// in the directory can be run.
fn is_usable(directory: &Path) -> io::Result<bool> {
    match fs::metadata(directory) {
        Ok(metadata) => Ok(metadata.is_dir()),
        Err(error)
            if matches!(
                error.kind(),
                ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::PermissionDenied
            ) =>
        {
            Ok(false)
        }
        Err(error) => Err(error),
    }
}

/// Whether `text` has `word` with no letter or digit directly beside it.
fn has_word(text: &str, word: &str) -> bool {
    text.match_indices(word).any(|(start, _)| {
        !text[..start].ends_with(char::is_alphanumeric)
            && !text[start + word.len()..].starts_with(char::is_alphanumeric)
    })
}

/// Reads lines like `XDG_DOWNLOAD_DIR="$HOME/Downloads"`. The format allows
/// only paths that are absolute or start with `$HOME/`.
fn parse_user_dirs(home: &Path, text: &[u8]) -> Vec<PathBuf> {
    text.split(|&byte| byte == b'\n')
        .filter_map(|line| {
            let line = line.trim_ascii();
            let separator = line.iter().position(|&byte| byte == b'=')?;
            let (key, value) = (&line[..separator], &line[separator + 1..]);
            if !USER_DIR_KEYS.iter().any(|known| known.as_bytes() == key) {
                return None;
            }
            let value = value.strip_prefix(b"\"")?.strip_suffix(b"\"")?;
            match value.strip_prefix(b"$HOME/") {
                Some(rest) => Some(home.join(unescape(rest))),
                None => value.starts_with(b"/").then(|| unescape(value)),
            }
        })
        .collect()
}

/// A backslash keeps the next character as it is.
fn unescape(text: &[u8]) -> PathBuf {
    let mut bytes = Vec::new();
    let mut rest = text.iter();
    while let Some(&byte) = rest.next() {
        let byte = match byte {
            b'\\' => rest.next().copied().unwrap_or(byte),
            _ => byte,
        };
        bytes.push(byte);
    }
    OsString::from_vec(bytes).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_translated_directories() {
        let text = "\
# comment
XDG_DOWNLOAD_DIR=\"$HOME/İndirilenler\"
  XDG_DESKTOP_DIR=\"/data/a\\\"b\"
XDG_MUSIC_DIR=\"$HOME/Müzik\"
XDG_DESKTOP_DIR=\"relative\"
XDG_DESKTOP_DIR=
";
        assert_eq!(
            parse_user_dirs(Path::new("/home/a"), text.as_bytes()),
            [
                PathBuf::from("/home/a/İndirilenler"),
                PathBuf::from("/data/a\"b")
            ]
        );
    }

    #[test]
    fn matches_programs_app_images_and_flatpaks() {
        let flatpaks = BTreeSet::from(["com.spotify.Client".to_owned()]);
        let mut programs =
            Programs::find(Path::new("/nonexistent"), OsStr::new(""), &flatpaks).unwrap();
        programs.add_file("meson", true);
        programs.add_file("notes", false);
        programs.add_file("OpenCode-1.2-x86_64.AppImage", false);

        programs.add_file("UltiMaker-Cura-5.4.0-linux-X64.AppImage", false);

        for name in ["meson", "opencode", "spotify", "notes", "cura"] {
            assert!(programs.contains(name), "{name}");
        }
        // A file in Downloads or a part of an app ID is not a known command.
        for (name, known) in [
            ("meson", true),
            ("opencode", true),
            ("notes", false),
            ("cura", false),
            ("spotify", false),
        ] {
            assert_eq!(programs.has_command(name), known, "{name}");
        }
        for name in ["mes", "open", "zip", "cur", "maker"] {
            assert!(!programs.contains(name), "{name}");
        }
    }
}
