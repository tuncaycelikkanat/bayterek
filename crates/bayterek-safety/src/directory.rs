//! Opens directories step by step, without following symbolic links.

use std::ffi::OsStr;
use std::os::fd::{AsFd, OwnedFd};
use std::path::Path;

use bayterek_core::Identity;
use rustix::fs::{AtFlags, FileType, Mode, OFlags, RenameFlags, Stat};
use rustix::io::Errno;

const DIRECTORY: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::CLOEXEC);
const PRIVATE: Mode = Mode::RWXU;

/// `home` must be a canonical path.
pub(crate) fn open_home(home: &Path) -> Result<OwnedFd, Errno> {
    rustix::fs::open(home, DIRECTORY | OFlags::NOFOLLOW, Mode::empty())
}

/// With `create`, missing directories are created for this user only.
pub(crate) fn open_below(
    home: impl AsFd,
    components: &[impl AsRef<OsStr>],
    create: bool,
) -> Result<OwnedFd, Errno> {
    let mut current = rustix::io::dup(home)?;
    for component in components {
        let component = component.as_ref();
        let flags = DIRECTORY | OFlags::NOFOLLOW;
        current = match rustix::fs::openat(&current, component, flags, Mode::empty()) {
            Err(Errno::NOENT) if create => {
                rustix::fs::mkdirat(&current, component, PRIVATE)?;
                rustix::fs::openat(&current, component, flags, Mode::empty())?
            }
            result => result?,
        };
    }
    Ok(current)
}

/// Fails with `NOTDIR` if the entry is not a real directory.
pub(crate) fn identify(parent: &OwnedFd, name: &OsStr) -> Result<Identity, Errno> {
    let stat = rustix::fs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::Directory {
        return Err(Errno::NOTDIR);
    }
    Ok(identity(&stat))
}

/// The same for a directory, a file or a symbolic link itself. Fails with
/// `NOTSUP` for sockets, pipes and devices.
pub(crate) fn identify_entry(parent: &OwnedFd, name: &OsStr) -> Result<Identity, Errno> {
    let stat = rustix::fs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)?;
    match FileType::from_raw_mode(stat.st_mode) {
        FileType::Directory | FileType::RegularFile | FileType::Symlink => Ok(identity(&stat)),
        _ => Err(Errno::NOTSUP),
    }
}

fn identity(stat: &Stat) -> Identity {
    Identity {
        device: stat.st_dev as _,
        inode: stat.st_ino as _,
        modified: (stat.st_mtime as _, stat.st_mtime_nsec as _),
    }
}

/// Never replaces an existing entry.
pub(crate) fn rename(
    from: impl AsFd,
    name: &OsStr,
    to: impl AsFd,
    new_name: &OsStr,
) -> Result<(), Errno> {
    rustix::fs::renameat_with(from, name, to, new_name, RenameFlags::NOREPLACE)
}
