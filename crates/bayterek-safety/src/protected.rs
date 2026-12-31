//! Decides which paths may be moved at all, whatever the scan says.

use std::ffi::{OsStr, OsString};
use std::path::{Component, Path};

/// Only directories directly inside these may be moved. The second list holds
/// names that are never moved, because they are shared by many programs, hold
/// secrets, or belong to Bayterek itself. They are compared without case.
pub(crate) const ROOTS: [(&[&str], &[&str]); 5] = [
    (&[".var", "app"], &[]),
    (&[".cache"], &["bayterek"]),
    (
        &[".config"],
        &[
            "autostart",
            "bayterek",
            "dconf",
            "environment.d",
            "gnupg",
            "systemd",
        ],
    ),
    (
        &[".local", "share"],
        &[
            "applications",
            "bayterek",
            "containers",
            "dbus-1",
            "desktop-directories",
            "flatpak",
            "fonts",
            "gnupg",
            "icons",
            "keyrings",
            "kwalletd",
            "mime",
            "password-store",
            "systemd",
            "themes",
            "trash",
        ],
    ),
    (&[".local", "state"], &["bayterek"]),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathError {
    /// Not directly inside one of the allowed directories.
    NotAllowed,
    Protected,
}

/// A path that may be moved, relative to the home directory.
#[derive(Debug, PartialEq, Eq)]
pub struct Target {
    pub(crate) parent: &'static [&'static str],
    pub(crate) name: OsString,
}

/// Looks only at the text of the path. Symbolic links are refused later, when
/// the directories are opened.
pub fn check_path(home: &Path, path: &Path) -> Result<Target, PathError> {
    let relative = path.strip_prefix(home).map_err(|_| PathError::NotAllowed)?;
    let components = relative
        .components()
        .map(|component| match component {
            Component::Normal(name) => Ok(name),
            _ => Err(PathError::NotAllowed),
        })
        .collect::<Result<Vec<&OsStr>, _>>()?;
    let (name, parent) = components.split_last().ok_or(PathError::NotAllowed)?;
    let (root, protected) = ROOTS
        .iter()
        .find(|(root, _)| root.iter().eq(parent.iter()))
        .ok_or(PathError::NotAllowed)?;

    let lowercase = name.to_string_lossy().to_lowercase();
    if protected.contains(&lowercase.as_str()) {
        return Err(PathError::Protected);
    }
    Ok(Target {
        parent: root,
        name: (*name).to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(path: &str) -> Result<Target, PathError> {
        check_path(Path::new("/home/user"), Path::new(path))
    }

    #[test]
    fn allows_only_direct_children_of_the_roots() {
        for path in [
            ".var/app/org.example.App",
            ".cache/zip",
            ".config/zip",
            ".local/share/zip",
            ".local/state/zip/",
        ] {
            assert!(check(&format!("/home/user/{path}")).is_ok(), "{path}");
        }
    }

    #[test]
    fn refuses_everything_else() {
        for path in [
            "/",
            "/home",
            "/home/user",
            "/home/user/",
            "/home/user/.config",
            "/home/user/.local",
            "/home/user/.local/share",
            "/home/user/.local/zip",
            "/home/user/.var/app",
            "/home/user/.config/zip/sub",
            "/home/user/.config/..",
            "/home/user/.config/../Documents",
            "/home/user/.config/zip/../../Documents",
            "/home/user/Documents",
            "/home/user/.ssh",
            "/home/user2/.config/zip",
            "/etc/zip",
            ".config/zip",
            "",
        ] {
            assert_eq!(check(path), Err(PathError::NotAllowed), "{path}");
        }
    }

    #[test]
    fn refuses_protected_names_in_any_case() {
        for path in [
            ".local/share/Trash",
            ".local/share/flatpak",
            ".local/share/Keyrings",
            ".local/state/bayterek",
            ".config/systemd/",
        ] {
            assert_eq!(
                check(&format!("/home/user/{path}")),
                Err(PathError::Protected),
                "{path}"
            );
        }
    }

    #[test]
    fn protected_names_are_lowercase() {
        for (_, names) in ROOTS {
            assert!(names.iter().all(|name| *name == name.to_lowercase()));
        }
    }
}
