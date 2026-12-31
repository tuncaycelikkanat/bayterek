//! Finds programs that were installed without pacman.

use std::collections::{BTreeSet, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use crate::model::ScanError;
use crate::pacman::base_name;

/// Searched in addition to `PATH`, which can differ between sessions.
const HOME_PROGRAM_DIRS: [&str; 6] = [
    ".local/bin",
    ".cargo/bin",
    "bin",
    "Applications",
    "AppImages",
    "Downloads",
];
const APPIMAGE_SUFFIX: &str = ".appimage";

/// Names of programs that exist outside of pacman.
#[derive(Debug, Default)]
pub struct Programs {
    base_names: HashSet<String>,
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
            programs.base_names.extend(app.split('.').map(base_name));
        }

        let directories = std::env::split_paths(path)
            .chain(HOME_PROGRAM_DIRS.iter().map(|name| home.join(name)))
            .collect::<BTreeSet<PathBuf>>();
        for directory in directories {
            programs
                .add_directory(&directory)
                .map_err(|error| ScanError::Io(directory, error))?;
        }
        Ok(programs)
    }

    fn add_directory(&mut self, directory: &Path) -> io::Result<()> {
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
            self.add_file(&entry?.file_name().to_string_lossy());
        }
        Ok(())
    }

    fn add_file(&mut self, name: &str) {
        let lowercase = name.to_lowercase();
        if lowercase.ends_with(APPIMAGE_SUFFIX) {
            self.app_images.push(lowercase);
        } else {
            self.base_names.insert(base_name(name));
        }
    }

    pub(crate) fn contains(&self, base: &str) -> bool {
        self.base_names.contains(base)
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
        programs.add_file("meson");
        programs.add_file("OpenCode-1.2-x86_64.AppImage");

        for name in ["meson", "opencode", "spotify"] {
            assert!(programs.contains(name), "{name}");
        }
        for name in ["mes", "open", "zip"] {
            assert!(!programs.contains(name), "{name}");
        }
    }
}
