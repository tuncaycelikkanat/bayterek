//! Lists any folder of the home directory for the file browser.
//!
//! Every folder on the way is opened below the one before it, so a symbolic
//! link that appears in between is not followed either.

use std::collections::{BTreeSet, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Component, Path, PathBuf};

use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, Stat};
use rustix::io::Errno;

use crate::model::{Identity, ScanError};

/// More entries are not counted. A page can show this number as "1000+".
pub const MAX_COUNT: u64 = 1000;
/// Counting stops after so many entries of all folders together.
const MAX_COUNTED: u64 = 200_000;
/// Every level needs an open folder, and a process cannot have many.
const MAX_DEPTH: usize = 200;
const MOUNT_TABLE: &str = "/proc/self/mountinfo";
const FOLDER: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EntryKind {
    /// With the number of its entries, at most [`MAX_COUNT`], if it is known.
    Folder(Option<u64>),
    /// With its size in bytes.
    File(u64),
    /// A symbolic link with its target. It is never followed.
    Link(OsString),
    /// Another filesystem starts here. It may be a network that does not
    /// answer, so nothing asks it for anything.
    Mount,
    /// A socket, a pipe or a device, or something that cannot be examined.
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub name: OsString,
    pub kind: EntryKind,
    /// Missing if the entry was not examined.
    pub identity: Option<Identity>,
    /// The permission bits.
    pub mode: Option<u32>,
}

/// Lists the folder that `components` lead to, sorted by name. Fails if one of
/// them is a symbolic link, a mount point or not the plain name of a folder.
pub fn list_folder(home: &Path, components: &[OsString]) -> Result<Vec<Entry>, ScanError> {
    let mounts = read_mount_points().map_err(|error| ScanError::Io(MOUNT_TABLE.into(), error))?;
    list_with_mounts(home, components, &mounts)
}

/// How much space a folder takes on the disk, with everything in it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Size {
    pub bytes: u64,
    /// Everything but folders.
    pub files: u64,
    pub folders: u64,
    /// Something could not be read, or is on another filesystem.
    pub is_incomplete: bool,
}

/// Follows no links and looks at no other filesystem. Stops with the size so
/// far as soon as `keep_going` returns false.
pub fn measure(
    home: &Path,
    components: &[OsString],
    keep_going: &dyn Fn() -> bool,
) -> Result<Size, ScanError> {
    let mounts = read_mount_points().map_err(|error| ScanError::Io(MOUNT_TABLE.into(), error))?;
    let (path, folder) = open_folder(home, components, &mounts)?;
    let stat =
        rustix::fs::fstat(&folder).map_err(|error| ScanError::Io(path.clone(), error.into()))?;
    let mut size = Size {
        bytes: space(&stat),
        ..Size::default()
    };
    let mut meter = Meter {
        mounts: &mounts,
        device: stat.st_dev,
        links: HashSet::new(),
        keep_going,
    };
    meter.add(&folder, &path, &mut size, 0);
    Ok(size)
}

struct Meter<'a> {
    mounts: &'a BTreeSet<PathBuf>,
    device: u64,
    /// Files with several names, to count their space only once.
    links: HashSet<u64>,
    keep_going: &'a dyn Fn() -> bool,
}

impl Meter<'_> {
    fn add(&mut self, folder: &OwnedFd, path: &Path, size: &mut Size, depth: usize) {
        let Ok(names) = names(folder) else {
            size.is_incomplete = true;
            return;
        };
        for name in names {
            if !(self.keep_going)() {
                size.is_incomplete = true;
                return;
            }
            let Ok(name) = name else {
                size.is_incomplete = true;
                return;
            };
            let path = path.join(&name);
            let stat = if self.mounts.contains(&path) {
                None
            } else {
                rustix::fs::statat(folder, &name, AtFlags::SYMLINK_NOFOLLOW).ok()
            };
            let Some(stat) = stat.filter(|stat| stat.st_dev == self.device) else {
                size.is_incomplete = true;
                continue;
            };
            let is_folder = FileType::from_raw_mode(stat.st_mode) == FileType::Directory;
            if is_folder || stat.st_nlink == 1 || self.links.insert(stat.st_ino) {
                size.bytes += space(&stat);
            }
            if !is_folder {
                size.files += 1;
                continue;
            }
            size.folders += 1;
            match rustix::fs::openat(folder, &name, FOLDER, Mode::empty()) {
                Ok(inner) if depth < MAX_DEPTH => self.add(&inner, &path, size, depth + 1),
                _ => size.is_incomplete = true,
            }
        }
    }
}

fn space(stat: &Stat) -> u64 {
    u64::try_from(stat.st_blocks).unwrap_or(0) * 512
}

/// When the contents of a folder changed last, in seconds and nanoseconds. This
/// is much cheaper than reading it again.
pub fn folder_time(home: &Path, components: &[OsString]) -> Result<(i64, i64), ScanError> {
    let mounts = read_mount_points().map_err(|error| ScanError::Io(MOUNT_TABLE.into(), error))?;
    let (path, folder) = open_folder(home, components, &mounts)?;
    let stat = rustix::fs::fstat(&folder).map_err(|error| ScanError::Io(path, error.into()))?;
    Ok((stat.st_mtime as i64, stat.st_mtime_nsec as i64))
}

fn list_with_mounts(
    home: &Path,
    components: &[OsString],
    mounts: &BTreeSet<PathBuf>,
) -> Result<Vec<Entry>, ScanError> {
    let (path, folder) = open_folder(home, components, mounts)?;
    let failed = |error: Errno| ScanError::Io(path.clone(), error.into());
    let mut names = names(&folder)
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(failed)?;
    names.sort_unstable();
    let mut budget = MAX_COUNTED;
    Ok(names
        .into_iter()
        .map(|name| {
            if mounts.contains(&path.join(&name)) {
                return Entry {
                    name,
                    kind: EntryKind::Mount,
                    identity: None,
                    mode: None,
                };
            }
            examine(&folder, name, &mut budget)
        })
        .collect())
}

fn open_folder(
    home: &Path,
    components: &[OsString],
    mounts: &BTreeSet<PathBuf>,
) -> Result<(PathBuf, OwnedFd), ScanError> {
    let mut path = home.to_owned();
    let mut folder = rustix::fs::open(home, FOLDER, Mode::empty())
        .map_err(|error| ScanError::Io(path.clone(), error.into()))?;
    for name in components {
        path.push(name);
        if !is_plain(name) || mounts.contains(&path) {
            return Err(ScanError::NotADirectory(path));
        }
        folder =
            rustix::fs::openat(&folder, name, FOLDER, Mode::empty()).map_err(
                |error| match error {
                    Errno::LOOP | Errno::NOTDIR => ScanError::NotADirectory(path.clone()),
                    error => ScanError::Io(path.clone(), error.into()),
                },
            )?;
    }
    Ok((path, folder))
}

/// Whether this is one name and not a path that leads somewhere else.
fn is_plain(name: &OsStr) -> bool {
    let mut parts = Path::new(name).components();
    matches!((parts.next(), parts.next()), (Some(Component::Normal(part)), None) if part == name)
}

fn names(folder: impl AsFd) -> Result<impl Iterator<Item = Result<OsString, Errno>>, Errno> {
    Ok(Dir::read_from(folder)?.filter_map(|entry| match entry {
        Ok(entry) => match entry.file_name().to_bytes() {
            b"." | b".." => None,
            name => Some(Ok(OsString::from_vec(name.to_owned()))),
        },
        Err(error) => Some(Err(error)),
    }))
}

fn examine(folder: &OwnedFd, name: OsString, budget: &mut u64) -> Entry {
    let Ok(stat) = rustix::fs::statat(folder, &name, AtFlags::SYMLINK_NOFOLLOW) else {
        return Entry {
            name,
            kind: EntryKind::Other,
            identity: None,
            mode: None,
        };
    };
    let kind = match FileType::from_raw_mode(stat.st_mode) {
        FileType::Directory => EntryKind::Folder(count(folder, &name, budget)),
        FileType::RegularFile => EntryKind::File(stat.st_size as _),
        FileType::Symlink => rustix::fs::readlinkat(folder, &name, Vec::new())
            .map_or(EntryKind::Other, |target| {
                EntryKind::Link(OsString::from_vec(target.into_bytes()))
            }),
        _ => EntryKind::Other,
    };
    Entry {
        name,
        kind,
        identity: Some(identity(&stat)),
        mode: Some(stat.st_mode & 0o7777),
    }
}

fn identity(stat: &Stat) -> Identity {
    Identity {
        device: stat.st_dev as _,
        inode: stat.st_ino as _,
        modified: (stat.st_mtime as _, stat.st_mtime_nsec as _),
    }
}

fn count(parent: &OwnedFd, name: &OsStr, budget: &mut u64) -> Option<u64> {
    if *budget == 0 {
        return None;
    }
    let folder = rustix::fs::openat(parent, name, FOLDER, Mode::empty()).ok()?;
    let mut count = 0;
    for entry in names(&folder).ok()? {
        entry.ok()?;
        count += 1;
        *budget = budget.saturating_sub(1);
        if count == MAX_COUNT || *budget == 0 {
            break;
        }
    }
    Some(count)
}

#[derive(Debug)]
pub enum ReadError {
    NotAFile,
    /// It is not the file that was listed.
    Changed,
    Io(io::Error),
}

impl From<Errno> for ReadError {
    fn from(error: Errno) -> Self {
        match error {
            Errno::NOENT | Errno::LOOP | Errno::NOTDIR => Self::Changed,
            error => Self::Io(error.into()),
        }
    }
}

/// Reads up to `limit` bytes of a listed file, if it is still the same one.
/// Also returns its path. Never follows a symbolic link.
pub fn read_start(
    home: &Path,
    components: &[OsString],
    entry: &Entry,
    limit: usize,
) -> Result<(PathBuf, Vec<u8>), ReadError> {
    if !matches!(entry.kind, EntryKind::File(_)) {
        return Err(ReadError::NotAFile);
    }
    let mounts = read_mount_points().map_err(ReadError::Io)?;
    let (path, folder) = open_folder(home, components, &mounts).map_err(|error| match error {
        ScanError::NotADirectory(_) => ReadError::Changed,
        ScanError::Io(_, error) => ReadError::Io(error),
    })?;
    // Opening a pipe or a device can have effects, so look at it first.
    let is_same = |stat: &Stat| {
        FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile
            && Some(identity(stat)) == entry.identity
    };
    if !is_same(&rustix::fs::statat(
        &folder,
        &entry.name,
        AtFlags::SYMLINK_NOFOLLOW,
    )?) {
        return Err(ReadError::Changed);
    }
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let file = rustix::fs::openat(&folder, &entry.name, flags, Mode::empty())?;
    if !is_same(&rustix::fs::fstat(&file)?) {
        return Err(ReadError::Changed);
    }
    let mut bytes = Vec::new();
    File::from(file)
        .take(limit as u64)
        .read_to_end(&mut bytes)
        .map_err(ReadError::Io)?;
    Ok((path.join(&entry.name), bytes))
}

/// The paths where another filesystem starts.
pub fn read_mount_points() -> io::Result<BTreeSet<PathBuf>> {
    fs::read(MOUNT_TABLE).map(|text| mount_points(&text))
}

/// Reads the fifth field of each line of `/proc/self/mountinfo`.
fn mount_points(text: &[u8]) -> BTreeSet<PathBuf> {
    text.split(|&byte| byte == b'\n')
        .filter_map(|line| line.split(|&byte| byte == b' ').nth(4))
        .map(|field| PathBuf::from(OsString::from_vec(unescape(field))))
        .collect()
}

/// The kernel writes a space, a tab, a line break and a backslash as `\040`
/// and so on.
fn unescape(field: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(field.len());
    let mut rest = field;
    while let Some((&byte, after)) = rest.split_first() {
        let code = after.first_chunk::<3>().filter(|digits| {
            byte == b'\\' && digits.iter().all(|digit| (b'0'..=b'7').contains(digit))
        });
        if let Some(digits) = code {
            let value = digits
                .iter()
                .fold(0, |value, digit| value * 8 + u32::from(digit - b'0'));
            bytes.push(value as u8);
            rest = &after[3..];
        } else {
            bytes.push(byte);
            rest = after;
        }
    }
    bytes
}

/// The names that lead from the home directory to `path`.
pub fn names_below(home: &Path, path: &Path) -> Option<Vec<OsString>> {
    let below = path.strip_prefix(home).ok()?;
    let names: Vec<_> = below.iter().map(OsStr::to_owned).collect();
    names
        .iter()
        .all(|name| is_plain(name) && !name.as_bytes().is_empty())
        .then_some(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_mount_points() {
        let text = b"36 35 98:0 / /home/a rw - ext4 /dev/a rw\n\
            37 36 0:50 / /home/a/my\\040disk\\134x rw shared:1 - fuse.sshfs host: rw\n";
        let expected = ["/home/a", "/home/a/my disk\\x"].map(PathBuf::from);
        assert_eq!(mount_points(text), BTreeSet::from(expected));
        assert!(mount_points(b"").is_empty());
    }

    #[test]
    fn does_not_touch_mount_points() {
        let home = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target")
            .canonicalize()
            .unwrap()
            .join(format!("core-mounts-{}", std::process::id()));
        fs::create_dir_all(home.join("disk/inner")).unwrap();
        let mounts = BTreeSet::from([home.clone(), home.join("disk")]);

        let entries = list_with_mounts(&home, &[], &mounts);
        let inside = ["disk", "disk/inner"].map(|path| {
            let names = names_below(&home, &home.join(path)).unwrap();
            list_with_mounts(&home, &names, &mounts)
        });
        fs::remove_dir_all(&home).unwrap();

        let entries = entries.unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].kind, EntryKind::Mount);
        assert_eq!(entries[0].identity, None);
        for result in inside {
            assert!(
                matches!(result, Err(ScanError::NotADirectory(_))),
                "{result:?}"
            );
        }
    }

    #[test]
    fn measures_without_following_links() {
        let home = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target")
            .canonicalize()
            .unwrap()
            .join(format!("core-measure-{}", std::process::id()));
        fs::create_dir_all(home.join("a/b")).unwrap();
        fs::create_dir_all(home.join("other")).unwrap();
        fs::write(home.join("other/large"), vec![1; 1 << 20]).unwrap();
        fs::write(home.join("a/b/file"), vec![1; 100 << 10]).unwrap();
        fs::hard_link(home.join("a/b/file"), home.join("a/again")).unwrap();
        std::os::unix::fs::symlink("../other", home.join("a/link")).unwrap();
        let folder = ["a".into()];

        let size = measure(&home, &folder, &|| true);
        let stopped = measure(&home, &folder, &|| false);
        let through_link = measure(&home, &["a".into(), "link".into()], &|| true);
        fs::remove_dir_all(&home).unwrap();

        let size = size.unwrap();
        assert_eq!((size.files, size.folders), (3, 1));
        assert!((100 << 10..200 << 10).contains(&size.bytes), "{size:?}");
        assert!(!size.is_incomplete);
        assert!(stopped.unwrap().is_incomplete);
        assert!(through_link.is_err());
    }

    #[test]
    fn names_stay_below_home() {
        let below = |path| names_below(Path::new("/home/a"), Path::new(path));
        assert_eq!(below("/home/a"), Some(Vec::new()));
        assert_eq!(below("/home/a/b/c"), Some(vec!["b".into(), "c".into()]));
        assert_eq!(below("/home/a/../b"), None);
        assert_eq!(below("/home/ab"), None);
    }
}
