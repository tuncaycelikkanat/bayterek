//! Finds programs that were installed without pacman.

use std::collections::{BTreeSet, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use crate::model::ScanError;
use crate::pacman::base_name;

/// Searched in addition to `PATH`, which can differ between sessions.
const HOME_COMMAND_DIRS: [&str; 3] = [".local/bin", ".cargo/bin", "bin"];
/// People keep AppImages here, but also files that are not programs.
const HOME_DOWNLOAD_DIRS: [&str; 3] = ["Applications", "AppImages", "Downloads"];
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
            programs
                .add_directory(&directory, true)
                .map_err(|error| ScanError::Io(directory, error))?;
        }
        for directory in HOME_DOWNLOAD_DIRS.map(|name| home.join(name)) {
            programs
                .add_directory(&directory, false)
                .map_err(|error| ScanError::Io(directory, error))?;
        }
        Ok(programs)
    }

    fn add_directory(&mut self, directory: &Path, commands: bool) -> io::Result<()> {
        // If even this fails, no program in the directory can be run.
        match fs::metadata(directory) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => return Ok(()),
            Err(error)
                if matches!(
                    error.kind(),
                    ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::PermissionDenied
                ) =>
            {
                return Ok(());
            }
            Err(error) => return Err(error),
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
        self.possible.contains(base) || self.has_command(base)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_programs_app_images_and_flatpaks() {
        let flatpaks = BTreeSet::from(["com.spotify.Client".to_owned()]);
        let mut programs =
            Programs::find(Path::new("/nonexistent"), OsStr::new(""), &flatpaks).unwrap();
        programs.add_file("meson", true);
        programs.add_file("notes", false);
        programs.add_file("OpenCode-1.2-x86_64.AppImage", false);

        for name in ["meson", "opencode", "spotify", "notes"] {
            assert!(programs.contains(name), "{name}");
        }
        // A file in Downloads or a part of an app ID is not a known command.
        for (name, known) in [
            ("meson", true),
            ("opencode", true),
            ("notes", false),
            ("spotify", false),
        ] {
            assert_eq!(programs.has_command(name), known, "{name}");
        }
        for name in ["mes", "open", "zip"] {
            assert!(!programs.contains(name), "{name}");
        }
    }
}
