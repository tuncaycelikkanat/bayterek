//! Decides which entries the file browser may change.
//!
//! These rules are for things the user picks by hand. They do not replace the
//! narrower rules for leftovers in [`crate::protected`].

use std::collections::BTreeSet;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, ErrorKind, Read};
use std::os::unix::ffi::OsStringExt;
use std::path::{Component, Path, PathBuf};

use rustix::fs::{Mode, OFlags};
use rustix::io::Errno;

use crate::failure::Failure;
use crate::protected::PathError;

/// Nothing in these changes: they hold keys, the trash, installed apps or
/// Bayterek's own files. Compared without case.
const CLOSED: [&str; 19] = [
    ".cache/bayterek",
    ".config/bayterek",
    ".config/dconf",
    ".config/gnupg",
    ".gnupg",
    ".local/share/bayterek",
    ".local/share/containers",
    ".local/share/docker",
    ".local/share/flatpak",
    ".local/share/gnupg",
    ".local/share/io.github.tuncaycelikkanat.bayterek",
    ".local/share/keyrings",
    ".local/share/kwalletd",
    ".local/share/password-store",
    ".local/share/trash",
    ".local/state/bayterek",
    ".password-store",
    ".pki",
    ".ssh",
];

/// Many programs expect these at their place. Their contents may change.
const FIXED: [&str; 23] = [
    ".aws",
    ".cache",
    ".config/autostart",
    ".config/environment.d",
    ".config/plasma-workspace",
    ".config/systemd",
    ".config/user-dirs.dirs",
    ".fonts",
    ".icons",
    ".kube",
    ".local/bin",
    ".local/share/applications",
    ".local/share/dbus-1",
    ".local/share/desktop-directories",
    ".local/share/fonts",
    ".local/share/icons",
    ".local/share/mime",
    ".local/share/systemd",
    ".local/share/themes",
    ".mozilla",
    ".themes",
    ".thunderbird",
    ".var/app",
];

/// Programs keep keys and passwords in these, among other things.
const SECRETS: [&str; 4] = [".aws", ".kube", ".mozilla", ".thunderbird"];

const USER_DIRS: [&str; 2] = [".config", "user-dirs.dirs"];
const MAX_NAME: usize = 255;
const MAX_LINKS: u32 = 40;

/// An entry below the home directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Place {
    pub(crate) folder: Vec<OsString>,
    pub(crate) name: OsString,
}

impl Place {
    pub(crate) fn new(folder: &[OsString], name: &OsStr) -> Result<Self, PathError> {
        if !is_plain(name) || !folder.iter().all(|name| is_plain(name)) {
            return Err(PathError::NotAllowed);
        }
        Ok(Self {
            folder: folder.to_vec(),
            name: name.to_owned(),
        })
    }

    /// Reads a path that the journal holds.
    pub(crate) fn from_path(home: &Path, path: &Path) -> Result<Self, PathError> {
        let relative = path.strip_prefix(home).map_err(|_| PathError::NotAllowed)?;
        let names: Vec<_> = relative.iter().map(OsStr::to_owned).collect();
        let (name, folder) = names.split_last().ok_or(PathError::NotAllowed)?;
        Self::new(folder, name)
    }

    fn relative(&self) -> PathBuf {
        let mut path: PathBuf = self.folder.iter().collect();
        path.push(&self.name);
        path
    }

    pub(crate) fn path(&self, home: &Path) -> PathBuf {
        home.join(self.relative())
    }

    pub(crate) fn contains(&self, folder: &[OsString]) -> bool {
        folder.len() > self.folder.len()
            && folder.starts_with(&self.folder)
            && folder[self.folder.len()] == self.name
    }
}

/// Whether this is one name and not a path that leads somewhere else.
pub(crate) fn is_plain(name: &OsStr) -> bool {
    let mut components = Path::new(name).components();
    // Also refuses names like "a/" and "a/.".
    matches!(components.next(), Some(Component::Normal(only)) if only == name)
        && components.next().is_none()
}

/// Checks a name that the user typed.
pub(crate) fn check_name(name: &str) -> Result<&OsStr, Failure> {
    let is_bad = name.is_empty()
        || name == "."
        || name == ".."
        || name.len() > MAX_NAME
        || name.trim().is_empty()
        || name.contains(|letter: char| letter == '/' || letter.is_control());
    if is_bad {
        Err(Failure::BadName)
    } else {
        Ok(OsStr::new(name))
    }
}

/// What must stay in this home directory right now.
pub(crate) struct Rules {
    /// Paths below the home directory, in lower case.
    fixed: Vec<PathBuf>,
    closed: Vec<PathBuf>,
    /// Relative to the home directory.
    mounts: Vec<PathBuf>,
}

impl Rules {
    pub(crate) fn load(home: &Path) -> Result<Self, Failure> {
        let mounts = bayterek_core::read_mount_points()?;
        let user_dirs: Vec<_> = user_folders(home)?
            .into_iter()
            .map(|folder| folder.path)
            .collect();
        let mut rules = Self::new(home, &mounts, &user_dirs);
        // Any of them can be a link, for example into a folder for dotfiles.
        let real = |path: &PathBuf| {
            let real = follow_links(home, path, &mounts).ok()?;
            let real = real.strip_prefix(home).ok()?;
            (!real.as_os_str().is_empty()).then(|| lowercase(real))
        };
        let fixed: Vec<_> = FIXED.iter().map(PathBuf::from).chain(user_dirs).collect();
        rules.fixed.extend(fixed.iter().filter_map(real));
        let closed: Vec<_> = rules.closed.iter().filter_map(real).collect();
        rules.closed.extend(closed);
        Ok(rules)
    }

    fn new(home: &Path, mounts: &BTreeSet<PathBuf>, user_dirs: &[PathBuf]) -> Self {
        Self {
            fixed: FIXED
                .iter()
                .map(PathBuf::from)
                .chain(user_dirs.iter().map(|path| lowercase(path)))
                .collect(),
            closed: CLOSED.iter().map(PathBuf::from).collect(),
            mounts: mounts
                .iter()
                .filter_map(|mount| mount.strip_prefix(home).ok())
                .filter(|mount| !mount.as_os_str().is_empty())
                .map(Path::to_owned)
                .collect(),
        }
    }

    /// Whether entries may come into this folder or leave it.
    pub(crate) fn check_folder(&self, folder: &[OsString]) -> Result<(), Failure> {
        self.check_inside(&folder.iter().collect::<PathBuf>())
    }

    /// Tells for each entry of a folder whether it must stay.
    pub(crate) fn locked<'a>(
        &self,
        folder: &[OsString],
        names: impl Iterator<Item = &'a OsStr>,
    ) -> Vec<bool> {
        let is_closed = self.check_folder(folder).is_err();
        let folder: PathBuf = folder.iter().collect();
        let below = |path: &Path, folder: &Path| {
            let rest = path.strip_prefix(folder).ok()?;
            rest.iter().next().map(OsStr::to_owned)
        };
        let small = lowercase(&folder);
        let fixed = self.fixed.iter().chain(&self.closed);
        let fixed: BTreeSet<_> = fixed.filter_map(|path| below(path, &small)).collect();
        let mounts = self.mounts.iter();
        let mounts: BTreeSet<_> = mounts.filter_map(|path| below(path, &folder)).collect();
        names
            .map(|name| {
                is_closed
                    || mounts.contains(name)
                    || fixed.contains(lowercase(Path::new(name)).as_os_str())
            })
            .collect()
    }

    /// Whether an empty folder may be made here.
    pub(crate) fn check_new(&self, place: &Place) -> Result<(), Failure> {
        self.check_inside(&place.relative())
    }

    /// Whether another filesystem is on the way to this folder. Looking at it
    /// could wait forever.
    pub(crate) fn is_mounted(&self, folder: &[OsString]) -> bool {
        let folder: PathBuf = folder.iter().collect();
        self.mounts.iter().any(|mount| folder.starts_with(mount))
    }

    /// Whether this entry may be copied, with everything in it. Copies of keys
    /// would lie around where nobody protects them.
    pub(crate) fn check_original(&self, place: &Place) -> Result<(), Failure> {
        let path = place.relative();
        self.check_inside(&path)?;
        if self.mounts.iter().any(|mount| mount.starts_with(&path)) {
            return Err(Failure::Mounted);
        }
        let path = lowercase(&path);
        let is_secret =
            |secret: &&str| Path::new(secret).starts_with(&path) || path.starts_with(secret);
        if self.closed.iter().any(|closed| closed.starts_with(&path))
            || SECRETS.iter().any(is_secret)
        {
            return Err(PathError::Protected.into());
        }
        Ok(())
    }

    /// Whether this entry may leave its place, with everything in it.
    pub(crate) fn check_entry(&self, place: &Place) -> Result<(), Failure> {
        let path = place.relative();
        self.check_inside(&path)?;
        if self.mounts.iter().any(|mount| mount.starts_with(&path)) {
            return Err(Failure::Mounted);
        }
        let path = lowercase(&path);
        let must_stay = |other: &PathBuf| other.starts_with(&path);
        if self.fixed.iter().any(must_stay) || self.closed.iter().any(must_stay) {
            return Err(PathError::Protected.into());
        }
        Ok(())
    }

    fn check_inside(&self, path: &Path) -> Result<(), Failure> {
        if self.mounts.iter().any(|mount| path.starts_with(mount)) {
            return Err(Failure::Mounted);
        }
        let path = lowercase(path);
        if self.closed.iter().any(|closed| path.starts_with(closed)) {
            return Err(PathError::Protected.into());
        }
        Ok(())
    }
}

/// Finds the real place of a path below the home directory. Never looks at
/// another disk or a network folder, because that could wait forever.
fn follow_links(home: &Path, path: &Path, mounts: &BTreeSet<PathBuf>) -> io::Result<PathBuf> {
    let split = |path: &Path| -> Vec<OsString> {
        let names = path.components().rev();
        names.map(|name| name.as_os_str().to_owned()).collect()
    };
    let mut current = home.to_owned();
    let mut rest = split(path);
    let mut links = 0;
    while let Some(name) = rest.pop() {
        match name.as_encoded_bytes() {
            b"/" => current = PathBuf::from("/"),
            b"." => {}
            b".." => {
                current.pop();
            }
            _ => {
                current.push(&name);
                // The home directory can be on a disk of its own.
                if mounts.contains(&current) && !home.starts_with(&current) {
                    return Err(ErrorKind::CrossesDevices.into());
                }
                match fs::read_link(&current) {
                    Ok(target) => {
                        links += 1;
                        if links > MAX_LINKS {
                            return Err(Errno::LOOP.into());
                        }
                        current.pop();
                        rest.extend(split(&target));
                    }
                    // It is not a link.
                    Err(error) if error.kind() == ErrorKind::InvalidInput => {}
                    Err(error) => return Err(error),
                }
            }
        }
    }
    Ok(current)
}

/// A folder that `user-dirs.dirs` names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserFolder {
    /// What it is for, like `DOWNLOAD` of `XDG_DOWNLOAD_DIR`.
    pub kind: String,
    /// Relative to the home directory.
    pub path: PathBuf,
}

/// The folders of the user, like the one for downloads. They are in the order
/// of `user-dirs.dirs`, and may not exist.
pub fn user_folders(home: &Path) -> io::Result<Vec<UserFolder>> {
    let mounts = bayterek_core::read_mount_points()?;
    let file: PathBuf = USER_DIRS.iter().collect();
    let path = match follow_links(home, &file, &mounts) {
        Ok(path) => path,
        // A link that leads nowhere is no list either.
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    // A pipe with this name would wait forever.
    let flags = OFlags::RDONLY | OFlags::NONBLOCK | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut file = match rustix::fs::open(path, flags, Mode::empty()) {
        Ok(file) => fs::File::from(file),
        Err(Errno::NOENT) => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    if !file.metadata()?.is_file() {
        return Err(ErrorKind::InvalidInput.into());
    }
    let mut text = Vec::new();
    file.read_to_end(&mut text)?;
    // The home directory can have another name there, for example a link to it.
    let real = |path: &Path| follow_links(home, path, &mounts).ok();
    Ok(user_dirs(home, &text, real))
}

/// Folders can ignore the case of names.
fn lowercase(path: &Path) -> PathBuf {
    path.to_string_lossy().to_lowercase().into()
}

/// Reads lines like `XDG_MUSIC_DIR="$HOME/Music"`, or with the full path. The home directory itself
/// means that there is no such folder.
fn user_dirs(home: &Path, text: &[u8], real: impl Fn(&Path) -> Option<PathBuf>) -> Vec<UserFolder> {
    text.split(|&byte| byte == b'\n')
        .filter_map(|line| {
            let line = line.trim_ascii();
            let (name, value) = line.split_at(line.iter().position(|&byte| byte == b'=')?);
            let kind = name.strip_prefix(b"XDG_")?;
            let kind = kind.strip_suffix(b"_DIR").unwrap_or(kind);
            let value = value.strip_prefix(b"=\"")?.strip_suffix(b"\"")?;
            let mut path = Vec::new();
            let mut bytes = value.iter();
            while let Some(&byte) = bytes.next() {
                path.push(if byte == b'\\' { *bytes.next()? } else { byte });
            }
            let path = PathBuf::from(OsString::from_vec(path));
            let below = |path: &Path| {
                let below = path
                    .strip_prefix("$HOME")
                    .or_else(|_| path.strip_prefix(home));
                Some(below.ok()?.components().collect::<PathBuf>())
            };
            let path = below(&path).or_else(|| {
                // The folder itself may be missing or a link.
                let folder = path.parent().filter(|_| path.is_absolute())?;
                below(&real(folder)?.join(path.file_name()?))
            })?;
            let kind = String::from_utf8_lossy(kind).into_owned();
            Some(UserFolder { kind, path })
        })
        .filter(|folder| !folder.path.as_os_str().is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protected::ROOTS;

    const HOME: &str = "/home/user";

    fn rules() -> Rules {
        let mounts = [
            "/",
            "/home",
            "/home/user",
            "/home/user/Disks/usb",
            "/home/user2/x",
        ];
        let dirs = user_dirs(
            Path::new(HOME),
            b"# comment\nXDG_MUSIC_DIR=\"$HOME/M\xc3\xbczik\"\nXDG_DESKTOP_DIR=\"$HOME/\"\n\
              XDG_PICTURES_DIR=\"$HOME/Media/a \\\"b\\\"\"\nXDG_X_DIR=\"/data\"\n\
              XDG_Y_DIR=\"/home/user/Docs/\"\nXDG_Z_DIR=\"/link/Work\"\nbroken",
            |path| {
                Some(
                    path.strip_prefix("/link")
                        .map_or(path.into(), |rest| Path::new(HOME).join(rest)),
                )
            },
        );
        let kinds: Vec<_> = dirs.iter().map(|folder| folder.kind.as_str()).collect();
        assert_eq!(kinds, ["MUSIC", "PICTURES", "Y", "Z"]);
        let dirs: Vec<_> = dirs.into_iter().map(|folder| folder.path).collect();
        assert_eq!(
            dirs,
            ["Müzik", "Media/a \"b\"", "Docs", "Work"].map(PathBuf::from)
        );
        Rules::new(Path::new(HOME), &mounts.map(PathBuf::from).into(), &dirs)
    }

    fn entry(path: &str) -> Result<(), Failure> {
        rules().check_entry(&Place::from_path(
            Path::new(HOME),
            &Path::new(HOME).join(path),
        )?)
    }

    fn folder(path: &str) -> Result<(), Failure> {
        let names: Vec<_> = Path::new(path).iter().map(OsStr::to_owned).collect();
        rules().check_folder(&names)
    }

    #[test]
    fn user_files_may_move() {
        for path in [
            "Documents",
            "Documents/a/b",
            "Müzik/song.flac",
            "Media/other",
            ".bashrc",
            ".config/zip",
            ".config/autostart/a.desktop",
            ".var/app/org.example.App",
            ".sshx",
            "Disks/other",
            "notes.ssh",
        ] {
            assert_eq!(entry(path), Ok(()), "{path}");
        }
    }

    #[test]
    fn some_entries_must_stay() {
        let protected = Err(Failure::Path(PathError::Protected));
        for path in [
            ".ssh",
            ".ssh/id_ed25519",
            ".SSH/config",
            ".gnupg/private-keys-v1.d/x",
            ".config",
            ".config/Autostart",
            ".config/dconf/user",
            ".local",
            ".local/share",
            ".local/share/keyrings",
            ".local/share/keyrings/login.keyring",
            ".local/share/Trash",
            ".local/share/Trash/files/zip",
            ".local/state",
            ".local/state/bayterek/journal.sqlite",
            ".var",
            ".var/app",
            ".cache",
            "Müzik",
            "Docs",
            ".config/user-dirs.dirs",
            ".local/share/dbus-1",
            "müzik",
            "Media",
            "Media/a \"b\"",
        ] {
            assert_eq!(entry(path), protected, "{path}");
        }
        for path in ["Disks", "Disks/usb", "Disks/usb/a/b"] {
            assert_eq!(entry(path), Err(Failure::Mounted), "{path}");
        }
        for path in ["", "../user2/x", "Documents/../.ssh"] {
            let result = entry(path);
            assert_eq!(result, Err(Failure::Path(PathError::NotAllowed)), "{path}");
        }
    }

    #[test]
    fn links_are_followed_but_not_to_other_disks() {
        let home = std::env::current_exe()
            .unwrap()
            .with_extension(format!("safety-links-{}", std::process::id()));
        fs::create_dir_all(home.join("a/b")).unwrap();
        for (target, link) in [
            ("a/b".into(), "relative"),
            (home.join("a"), "absolute"),
            ("../absolute/./b".into(), "a/chain"),
            ("loop".into(), "loop"),
            ("disk/x".into(), "far"),
            ("nowhere".into(), "broken"),
        ] {
            std::os::unix::fs::symlink::<PathBuf, _>(target, home.join(link)).unwrap();
        }
        let mounts = [PathBuf::from("/"), home.clone(), home.join("disk")].into();
        let follow = |path: &str| follow_links(&home, Path::new(path), &mounts).ok();
        let found = ["a/b", "relative", "absolute/b", "a/chain"].map(follow);
        let none = ["loop", "far", "broken", "disk", "missing"].map(follow);
        fs::remove_dir_all(&home).unwrap();
        assert!(
            found
                .iter()
                .all(|path| path.as_deref() == Some(&*home.join("a/b")))
        );
        assert!(none.iter().all(Option::is_none), "{none:?}");
    }

    #[test]
    fn tells_which_entries_must_stay() {
        for folder in ["", ".config", ".local/share", ".ssh", "Media", "Disks", "a"] {
            let folder: Vec<_> = Path::new(folder).iter().map(OsStr::to_owned).collect();
            let names = [
                "a",
                "a \"b\"",
                ".SSH",
                ".config",
                "Müzik",
                "Disks",
                "usb",
                "keyrings",
                "dconf",
                "Autostart",
                "x.txt",
            ]
            .map(OsStr::new);
            let expected: Vec<_> = names
                .iter()
                .map(|name| {
                    rules()
                        .check_entry(&Place::new(&folder, name).unwrap())
                        .is_err()
                })
                .collect();
            assert_eq!(
                rules().locked(&folder, names.into_iter()),
                expected,
                "{folder:?}"
            );
        }
    }

    #[test]
    fn some_folders_receive_nothing() {
        for path in [
            "",
            ".config",
            "Müzik",
            ".local/share",
            "Disks",
            ".var/app/x",
        ] {
            assert_eq!(folder(path), Ok(()), "{path}");
        }
        for path in [
            ".ssh",
            ".ssh/a",
            ".Local/Share/trash/files",
            ".config/bayterek",
        ] {
            let protected = Err(Failure::Path(PathError::Protected));
            assert_eq!(folder(path), protected, "{path}");
        }
        assert_eq!(folder("Disks/usb"), Err(Failure::Mounted));
    }

    #[test]
    fn typed_names_are_one_plain_name() {
        for name in ["a", ".hidden", "ç ğ", "a.b", "...", "-rf", &"a".repeat(255)] {
            assert_eq!(check_name(name), Ok(OsStr::new(name)));
        }
        for name in [
            "",
            " ",
            ".",
            "..",
            "a/b",
            "/",
            "a\n",
            "a\0b",
            &"a".repeat(256),
        ] {
            assert_eq!(check_name(name), Err(Failure::BadName), "{name:?}");
        }
    }

    #[test]
    fn an_entry_contains_the_folders_below_it() {
        let names =
            |path: &str| -> Vec<OsString> { Path::new(path).iter().map(Into::into).collect() };
        let place = Place::new(&names("a"), OsStr::new("b")).unwrap();
        assert!(place.contains(&names("a/b")));
        assert!(place.contains(&names("a/b/c")));
        assert!(!place.contains(&names("a")));
        assert!(!place.contains(&names("a/bc")));
        for name in ["a/", "a/b", "..", ".", ""] {
            assert!(Place::new(&[], OsStr::new(name)).is_err(), "{name}");
        }
    }

    #[test]
    fn protects_everything_that_the_cleanup_protects() {
        for (root, names) in ROOTS {
            for name in names {
                let path = root.iter().chain([name]).collect::<PathBuf>();
                assert!(entry(path.to_str().unwrap()).is_err(), "{path:?}");
            }
        }
    }

    #[test]
    fn protected_names_are_lowercase() {
        for path in CLOSED.iter().chain(&FIXED) {
            assert_eq!(*path, path.to_lowercase());
        }
    }
}
