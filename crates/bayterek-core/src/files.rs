//! Finds installed programs that use another name than their package.
//!
//! A shared name alone is weak: a package may ship files for another program,
//! such as shell completions or icons. So each rule here needs a second hint,
//! and a name that several packages use tells nothing.

use std::collections::{BTreeSet, HashMap};
use std::ffi::OsStr;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use crate::directory;
use crate::model::{FileEvidence, Origin};

const MENU: &str = "/usr/share/applications";
/// Desktops keep programs here that are not meant to be typed as a command.
const PROGRAMS: &str = "/usr/lib";
const DATA: [&str; 4] = ["/etc/xdg", "/opt", "/usr/lib", "/usr/share"];
pub(crate) const USER_MENU: [&str; 3] = [".local", "share", "applications"];

/// Something that an installed package owns.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackageFile {
    pub package: String,
    pub path: PathBuf,
    pub directory: bool,
}

/// Names that installed packages and the menu entries of the user tell about.
#[derive(Debug, Default)]
pub struct KnownFiles {
    menu: HashMap<String, BTreeSet<String>>,
    programs: HashMap<String, Vec<PackageFile>>,
    data: HashMap<String, BTreeSet<String>>,
    shortcuts: BTreeSet<String>,
}

impl KnownFiles {
    /// The directories whose direct contents are useful for [`Self::find`].
    pub const DIRECTORIES: [&str; 5] = [MENU, DATA[0], DATA[1], DATA[2], DATA[3]];

    /// Entries that cannot be read are no evidence, so they are left out.
    pub fn find(home: &Path, files: Vec<PackageFile>) -> Self {
        let mut known = Self::default();
        for file in files {
            let (Some(parent), Some(name)) = (file.path.parent(), file.path.file_name()) else {
                continue;
            };
            let name = key(&name.to_string_lossy());
            if file.directory {
                if DATA.iter().any(|data| parent == Path::new(data)) {
                    known.data.entry(name).or_default().insert(file.package);
                }
            } else if parent == Path::new(MENU) {
                for name in menu_names(&file.path) {
                    let packages = known.menu.entry(name).or_default();
                    packages.insert(file.package.clone());
                }
            } else if parent == Path::new(PROGRAMS) {
                known.programs.entry(name).or_default().push(file);
            }
        }
        for entry in directory::entries(home, &USER_MENU).unwrap_or_default() {
            if entry.file_type().is_ok_and(|kind| kind.is_file()) {
                known.shortcuts.extend(shortcut_names(&entry.path()));
            }
        }
        known
    }

    pub(crate) fn origin(&self, name: &str) -> Option<Origin> {
        let name = key(name);
        let installed = |package: &str, evidence| Origin::InstalledFile {
            package: package.to_owned(),
            evidence,
        };
        if let Some(package) = self.menu.get(&name).and_then(only) {
            return Some(installed(package, FileEvidence::Menu));
        }
        if let Some([program]) = self.programs.get(&name).map(Vec::as_slice)
            && is_executable(&program.path)
        {
            return Some(installed(&program.package, FileEvidence::Program));
        }
        // Many packages put files into the directory of another program, so the
        // name of the package has to match too.
        let family = self.data.get(&name).and_then(|packages| {
            packages
                .iter()
                .filter(|package| is_family(package, &name))
                .min_by_key(|package| package.len())
        });
        if let Some(package) = family {
            return Some(installed(package, FileEvidence::Data));
        }
        self.shortcuts.contains(&name).then_some(Origin::Shortcut)
    }
}

/// Makes names comparable: `Antigravity IDE` is `antigravity-ide` in the menu.
pub(crate) fn key(name: &str) -> String {
    name.trim().to_lowercase().replace(' ', "-")
}

fn only(packages: &BTreeSet<String>) -> Option<&String> {
    packages.first().filter(|_| packages.len() == 1)
}

fn is_executable(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
}

/// Whether the package is a part of the program: `libvlc` and `vlc-plugin-ogg`
/// belong to `vlc`.
fn is_family(package: &str, name: &str) -> bool {
    let package = package.to_lowercase();
    [Some(package.as_str()), package.strip_prefix("lib")]
        .into_iter()
        .flatten()
        .filter_map(|package| package.strip_prefix(name))
        .any(|rest| rest.is_empty() || rest.starts_with('-'))
}

/// The displayed name is not used, because names like "Files" are too general.
fn menu_names(path: &Path) -> BTreeSet<String> {
    let Some(id) = entry_id(path) else {
        return BTreeSet::new();
    };
    let mut names = BTreeSet::from([key(id)]);
    // org.kde.klipper is klipper. Longer names are not IDs of a program.
    if let [_, _, name] = id.split('.').collect::<Vec<_>>()[..] {
        names.insert(key(name));
    }
    names.extend(entry_value(path, "StartupWMClass"));
    names
}

/// Every name that a menu entry may have in common with the directory of its
/// program. Enough to block a leftover, but not to say where one came from.
pub(crate) fn possible_names(path: &Path) -> BTreeSet<String> {
    let Some(id) = entry_id(path) else {
        return BTreeSet::new();
    };
    let mut names = shortcut_names(path);
    names.extend(entry_value(path, "StartupWMClass"));
    names.extend(id.split('.').map(key));
    names
}

/// The absolute paths in the command of a menu entry.
pub(crate) fn command_paths(path: &Path) -> Vec<PathBuf> {
    let text = fs::read(path).unwrap_or_default();
    let command = parse_raw(&String::from_utf8_lossy(&text), "Exec").unwrap_or_default();
    command
        .split(['"', '\'', ' ', '='])
        .filter(|word| word.starts_with('/'))
        .map(PathBuf::from)
        .collect()
}

/// The user knows these entries, so the displayed name is useful here.
fn shortcut_names(path: &Path) -> BTreeSet<String> {
    let Some(id) = entry_id(path) else {
        return BTreeSet::new();
    };
    let mut names = BTreeSet::from([key(id)]);
    names.extend(entry_value(path, "Name"));
    names
}

fn entry_id(path: &Path) -> Option<&str> {
    if path.extension() != Some(OsStr::new("desktop")) {
        return None;
    }
    path.file_stem()?.to_str()
}

fn entry_value(path: &Path, field: &str) -> Option<String> {
    let text = fs::read(path).ok()?;
    parse_entry(&String::from_utf8_lossy(&text), field)
}

fn parse_entry(text: &str, field: &str) -> Option<String> {
    parse_raw(text, field)
        .map(|value| key(&value))
        .filter(|value| !value.is_empty())
}

/// Reads a field of the main group. Other groups describe menu actions.
fn parse_raw(text: &str, field: &str) -> Option<String> {
    text.lines()
        .skip_while(|line| line.trim_end() != "[Desktop Entry]")
        .skip(1)
        .take_while(|line| !line.starts_with('['))
        .filter_map(|line| line.split_once('='))
        .find(|(name, _)| name.trim_end() == field)
        .map(|(_, value)| value.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn known(files: &[(&str, &str, bool)]) -> KnownFiles {
        let files = files.iter().map(|&(package, path, directory)| PackageFile {
            package: package.to_owned(),
            path: path.into(),
            directory,
        });
        KnownFiles::find(Path::new("/nonexistent"), files.collect())
    }

    fn found(known: &KnownFiles, name: &str) -> Option<(String, FileEvidence)> {
        match known.origin(name)? {
            Origin::InstalledFile { package, evidence } => Some((package, evidence)),
            origin => panic!("{origin:?}"),
        }
    }

    #[test]
    fn menu_entries_name_their_program() {
        let known = known(&[
            (
                "editor-ide",
                "/usr/share/applications/some-ide.desktop",
                false,
            ),
            (
                "workspace",
                "/usr/share/applications/org.kde.clip.desktop",
                false,
            ),
            // Both were wrong matches on a real system.
            (
                "portal-kde",
                "/usr/share/applications/org.freedesktop.impl.portal.desktop.kde.desktop",
                false,
            ),
            (
                "xfce4-settings",
                "/usr/share/xfce4/helpers/kitty.desktop",
                false,
            ),
            ("one", "/usr/share/applications/twice.desktop", false),
            ("two", "/usr/share/applications/org.x.twice.desktop", false),
        ]);
        let menu = |package: &str| Some((package.to_owned(), FileEvidence::Menu));
        assert_eq!(found(&known, "Some IDE"), menu("editor-ide"));
        assert_eq!(found(&known, "clip"), menu("workspace"));
        for name in ["KDE", "kitty", "twice", "org"] {
            assert_eq!(found(&known, name), None, "{name}");
        }
    }

    /// All names without a result were wrong matches on a real system.
    #[test]
    fn data_directories_need_a_package_with_that_name() {
        let known = known(&[
            ("libvlc", "/usr/share/vlc", true),
            ("vlc-plugin-ogg", "/usr/lib/vlc", true),
            ("libqalculate", "/usr/share/qalculate", true),
            ("thunar", "/etc/xdg/xfce4", true),
            ("xfce4-panel", "/etc/xdg/xfce4", true),
            ("elementary-icon-theme", "/usr/share/gimp", true),
            ("plasma-browser-integration", "/etc/opt/google-chrome", true),
            ("curl", "/usr/share/fish", true),
            ("protobuf", "/usr/include/google", true),
            ("fishing", "/usr/share/fish", true),
        ]);
        let data = |package: &str| Some((package.to_owned(), FileEvidence::Data));
        assert_eq!(found(&known, "vlc"), data("libvlc"));
        assert_eq!(found(&known, "qalculate"), data("libqalculate"));
        assert_eq!(found(&known, "xfce4"), data("xfce4-panel"));
        for name in ["GIMP", "google-chrome", "fish", "Google"] {
            assert_eq!(found(&known, name), None, "{name}");
        }
    }

    #[test]
    fn programs_have_to_be_direct_and_executable() {
        let known = known(&[
            ("chat", "/usr/lib/chat/resources/codex", false),
            ("gone", "/usr/lib/bayterek-test-missing", false),
        ]);
        for name in ["codex", "bayterek-test-missing"] {
            assert_eq!(found(&known, name), None, "{name}");
        }
        let test = std::env::current_exe().unwrap();
        assert!(is_executable(&test));
        assert!(!is_executable(test.parent().unwrap()));
    }

    #[test]
    fn reads_only_the_main_group() {
        let text = "\
# comment
[Desktop Entry]
Name[tr]=Tarayıcı
Name=My Browser
[Desktop Action new]
Name=New Window
StartupWMClass=other
";
        assert_eq!(parse_entry(text, "Name").as_deref(), Some("my-browser"));
        assert_eq!(parse_entry(text, "StartupWMClass"), None);
    }
}
