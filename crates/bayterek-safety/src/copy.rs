//! Copies an entry with everything in it, step by step and without following
//! symbolic links. It only creates, and never replaces anything.

use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{ErrorKind, Read, Seek, Write};
use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};

use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, Stat, Timespec, Timestamps};
use rustix::io::Errno;

use crate::directory::open_below;
use crate::failure::Failure;

const CHUNK: usize = 1024 * 1024;
/// The smallest hole in a file.
const BLOCK: usize = 4096;
/// How many bytes to write before the free space is checked again.
const CHECK_AFTER: u64 = 32 * 1024 * 1024;
/// Every level needs some open files, and a process cannot have many.
const MAX_DEPTH: usize = 200;
/// A full disk makes other programs fail, so some space stays free.
const RESERVE: u64 = 64 * 1024 * 1024;
const ACCESS_LIST: &str = "system.posix_acl_access";
const MAX_NAME: usize = 255;
const MAX_ENDING: usize = 10;

/// Hears how many bytes came since the last call. False stops the copy.
pub type Progress<'a> = &'a mut dyn FnMut(u64) -> bool;

pub(crate) struct Copier<'a> {
    pub(crate) progress: Progress<'a>,
    /// Runs once, right after the first new entry exists.
    pub(crate) created: Option<Box<dyn FnOnce() -> Result<(), Failure> + 'a>>,
    /// Whether everything fits on the disk, if that is known.
    pub(crate) fits: bool,
    /// Whether files shared their data, which takes no space.
    pub(crate) shares: bool,
    /// Bytes since the last look at the free space.
    pub(crate) unchecked: u64,
}

impl Copier<'_> {
    pub(crate) fn copy(
        &mut self,
        from: &OwnedFd,
        name: &OsStr,
        to: &OwnedFd,
        new_name: &OsStr,
    ) -> Result<(), Failure> {
        let source = Source {
            from,
            name,
            device: rustix::fs::fstat(from)?.st_dev,
        };
        self.copy_entry(from, name, to, new_name, &source, 0)
    }

    fn copy_entry(
        &mut self,
        from: &OwnedFd,
        name: &OsStr,
        to: &OwnedFd,
        new_name: &OsStr,
        whole: &Source<'_>,
        depth: usize,
    ) -> Result<(), Failure> {
        if depth > MAX_DEPTH {
            return Err(Failure::TooDeep);
        }
        self.report(0)?;
        let stat = rustix::fs::statat(from, name, AtFlags::SYMLINK_NOFOLLOW).map_err(changed)?;
        if stat.st_dev != whole.device {
            return Err(Failure::Mounted);
        }
        match FileType::from_raw_mode(stat.st_mode) {
            FileType::RegularFile => self.copy_file(from, name, to, new_name, &stat, whole),
            FileType::Directory => {
                let source = open_below(from, &[name], false).map_err(changed)?;
                check_same(&source, &stat)?;
                rustix::fs::mkdirat(to, new_name, Mode::RWXU).map_err(taken)?;
                self.is_created()?;
                let target = open_below(to, &[new_name], false)?;
                for entry in Dir::read_from(&source)? {
                    let entry = entry?;
                    let name = OsStr::from_bytes(entry.file_name().to_bytes());
                    if name != "." && name != ".." {
                        self.copy_entry(&source, name, &target, name, whole, depth + 1)?;
                    }
                }
                // Something that moved between its folders could be missing.
                check_same(&source, &stat)?;
                finish(&source, &target, &stat)
            }
            FileType::Symlink => {
                let path = rustix::fs::readlinkat(from, name, Vec::new()).map_err(changed)?;
                rustix::fs::symlinkat(path, to, new_name).map_err(taken)?;
                self.is_created()
            }
            _ => Err(Failure::SpecialFile),
        }
    }

    fn copy_file(
        &mut self,
        from: &OwnedFd,
        name: &OsStr,
        to: &OwnedFd,
        new_name: &OsStr,
        stat: &Stat,
        whole: &Source<'_>,
    ) -> Result<(), Failure> {
        // Without NONBLOCK, a pipe that just took the name would wait forever.
        let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
        let source = rustix::fs::openat(from, name, flags, Mode::empty()).map_err(changed)?;
        check_same(&source, stat)?;
        let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC;
        let private = Mode::RUSR | Mode::WUSR;
        let target = rustix::fs::openat(to, new_name, flags, private).map_err(taken)?;
        self.is_created()?;

        let size = u64::try_from(stat.st_size).unwrap_or(0);
        // Some filesystems can share the data of both files, which takes no space.
        if rustix::fs::ioctl_ficlone(&target, &source).is_ok() {
            self.shares = true;
            self.report(size)?;
            check_same(&source, stat)?;
            return finish(&source, &target, stat);
        }
        if !self.fits {
            // A copy that cannot end would only fill the disk.
            let needed = if self.shares {
                // Most of the others will take no space, either.
                needed(stat)
            } else {
                self.fits = true;
                whole.needed_space()?
            };
            check_space(&target, needed)?;
        }
        let (mut source, mut target) = (File::from(source), File::from(target));
        let mut buffer = vec![0; usize::try_from(size + 1).unwrap_or(CHUNK).min(CHUNK)];
        let mut length = 0;
        loop {
            let count = match source.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => count,
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) => return Err(error.into()),
            };
            let chunk = &buffer[..count];
            length += count as u64;
            // Somebody still writes to it, and maybe faster than we read.
            if length > size {
                return Err(Failure::Changed);
            }
            self.unchecked += count as u64;
            if self.unchecked > CHECK_AFTER {
                self.unchecked = 0;
                check_space(&target, 0)?;
            }
            write_with_holes(&mut target, chunk).map_err(|error| {
                let is_full = matches!(
                    error.kind(),
                    ErrorKind::StorageFull | ErrorKind::QuotaExceeded
                );
                if is_full {
                    Failure::NoSpace
                } else {
                    error.into()
                }
            })?;
            self.report(count as u64)?;
        }
        // A hole at the end is not part of the file yet.
        target.set_len(length)?;
        // A file that changed in the meantime would be a mix of old and new.
        let source = source.into();
        check_same(&source, stat)?;
        finish(&source, &target.into(), stat)
    }

    fn report(&mut self, bytes: u64) -> Result<(), Failure> {
        if (self.progress)(bytes) {
            Ok(())
        } else {
            Err(Failure::Cancelled)
        }
    }

    fn is_created(&mut self) -> Result<(), Failure> {
        self.created.take().map_or(Ok(()), |created| created())
    }
}

/// What the user wants to copy.
struct Source<'a> {
    from: &'a OwnedFd,
    name: &'a OsStr,
    device: u64,
}

impl Source<'_> {
    /// An estimate of the bytes that the copy needs on the disk.
    fn needed_space(&self) -> Result<u64, Failure> {
        fn sum(from: &OwnedFd, name: &OsStr, device: u64, depth: usize) -> Result<u64, Failure> {
            if depth > MAX_DEPTH {
                return Err(Failure::TooDeep);
            }
            let flags = AtFlags::SYMLINK_NOFOLLOW;
            let stat = rustix::fs::statat(from, name, flags).map_err(changed)?;
            // The copy refuses other disks, so do not look into them.
            if stat.st_dev != device {
                return Err(Failure::Mounted);
            }
            let mut bytes = needed(&stat);
            if FileType::from_raw_mode(stat.st_mode) == FileType::Directory {
                let folder = open_below(from, &[name], false).map_err(changed)?;
                for entry in Dir::read_from(&folder)? {
                    let entry = entry?;
                    let name = OsStr::from_bytes(entry.file_name().to_bytes());
                    if name != "." && name != ".." {
                        bytes = bytes.saturating_add(sum(&folder, name, device, depth + 1)?);
                    }
                }
            }
            Ok(bytes)
        }
        sum(self.from, self.name, self.device, 0)
    }
}

fn needed(stat: &Stat) -> u64 {
    let size = u64::try_from(stat.st_size).unwrap_or(0);
    // Files like disk images can have large holes that take no space.
    let blocks = u64::try_from(stat.st_blocks).unwrap_or(0);
    size.next_multiple_of(BLOCK as u64)
        .min(blocks.saturating_mul(512))
}

fn check_space(target: impl AsFd, needed: u64) -> Result<(), Failure> {
    let space = rustix::fs::fstatvfs(target)?;
    if space.f_bavail.saturating_mul(space.f_frsize) < needed.saturating_add(RESERVE) {
        return Err(Failure::NoSpace);
    }
    Ok(())
}

/// Leaves out blocks of zeros, so that holes stay holes.
fn write_with_holes(target: &mut File, mut bytes: &[u8]) -> std::io::Result<()> {
    let is_hole = |block: &[u8]| block.len() == BLOCK && block.iter().all(|&byte| byte == 0);
    while !bytes.is_empty() {
        let holes = bytes.chunks(BLOCK).take_while(|block| is_hole(block));
        let (hole, rest) = bytes.split_at(holes.count() * BLOCK);
        if !hole.is_empty() {
            target.seek_relative(hole.len() as i64)?;
        }
        let data = rest.chunks(BLOCK).take_while(|block| !is_hole(block));
        let (data, rest) = rest.split_at(data.map(<[u8]>::len).sum());
        target.write_all(data)?;
        bytes = rest;
    }
    Ok(())
}

/// Whether an open file or folder is the one that was looked at, unchanged.
fn check_same(file: &OwnedFd, seen: &Stat) -> Result<(), Failure> {
    let stat = rustix::fs::fstat(file)?;
    let what = |stat: &Stat| {
        let time = (stat.st_mtime, stat.st_mtime_nsec);
        (stat.st_dev, stat.st_ino, stat.st_mode, stat.st_size, time)
    };
    if what(&stat) == what(seen) {
        Ok(())
    } else {
        Err(Failure::Changed)
    }
}

/// The copy gets the permissions and the time. The user can always change a new
/// folder, or it could not move to the trash.
fn finish(source: &OwnedFd, target: &OwnedFd, stat: &Stat) -> Result<(), Failure> {
    let time = Timespec {
        tv_sec: stat.st_mtime as _,
        tv_nsec: stat.st_mtime_nsec as _,
    };
    let times = Timestamps {
        last_access: time,
        last_modification: time,
    };
    rustix::fs::futimens(target, &times)?;
    let mut mode = stat.st_mode & 0o777;
    if FileType::from_raw_mode(stat.st_mode) == FileType::Directory {
        mode |= 0o700;
    }
    // Then the group bits mean something else, and the copy has another group
    // or no list. It must not become readable for more people.
    let has_list = |file: &OwnedFd| {
        let result = rustix::fs::fgetxattr(file, ACCESS_LIST, &mut [0; 1]);
        !matches!(result, Err(Errno::NODATA | Errno::NOTSUP))
    };
    // The new folder can give its own list to everything in it.
    if has_list(source) || has_list(target) || rustix::fs::fstat(target)?.st_gid != stat.st_gid {
        mode &= 0o700;
    }
    rustix::fs::fchmod(target, Mode::from_raw_mode(mode))?;
    Ok(())
}

fn changed(error: Errno) -> Failure {
    match error {
        Errno::NOENT | Errno::NOTDIR | Errno::LOOP => Failure::Changed,
        error => error.into(),
    }
}

fn taken(error: Errno) -> Failure {
    match error {
        Errno::EXIST => Failure::PathTaken,
        Errno::NOSPC | Errno::DQUOT => Failure::NoSpace,
        error => error.into(),
    }
}

/// Finds a name that is free in this folder, like `film (2).mkv`.
pub(crate) fn free_name(
    folder: &OwnedFd,
    name: &OsStr,
    is_folder: bool,
) -> Result<OsString, Failure> {
    let numbers = std::iter::once(None).chain((2..10_000).map(Some));
    for number in numbers {
        let candidate = match number {
            None => name.to_owned(),
            Some(number) => numbered(name, is_folder, number),
        };
        match rustix::fs::statat(folder, &candidate, AtFlags::SYMLINK_NOFOLLOW) {
            Err(Errno::NOENT) => return Ok(candidate),
            Ok(_) => {}
            Err(error) => return Err(error.into()),
        }
    }
    Err(Failure::PathTaken)
}

fn numbered(name: &OsStr, is_folder: bool, number: u32) -> OsString {
    let bytes = name.as_bytes();
    let dot = |bytes: &[u8]| {
        let dot = bytes.iter().rposition(|&byte| byte == b'.')?;
        (dot > 0 && bytes.len() - dot <= MAX_ENDING).then_some(dot)
    };
    let end = if is_folder { None } else { dot(bytes) };
    let mut end = end.unwrap_or(bytes.len());
    // Endings like .tar.gz belong together.
    if bytes[..end].ends_with(b".tar") && end > 4 {
        end -= 4;
    }
    let (mut stem, ending) = bytes.split_at(end);
    // "film (2)" becomes "film (3)", and not "film (2) (2)".
    if let Some(rest) = stem.strip_suffix(b")") {
        let digits = rest.iter().rev().take_while(|byte| byte.is_ascii_digit());
        let digits = digits.count();
        if let Some(rest) = rest[..rest.len() - digits].strip_suffix(b" (")
            && digits > 0
            && !rest.is_empty()
        {
            stem = rest;
        }
    }
    let number = format!(" ({number})");
    let mut length = stem.len().min(MAX_NAME - number.len() - ending.len());
    // Do not cut a UTF-8 letter in two.
    while length > 0 && length < stem.len() && stem[length] & 0xC0 == 0x80 {
        length -= 1;
    }
    OsString::from_vec([&stem[..length], number.as_bytes(), ending].concat())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_keep_the_ending() {
        let long = format!("{}.txt", "ş".repeat(125));
        for (name, is_folder, expected) in [
            ("film.mkv", false, "film (2).mkv"),
            ("film (7).mkv", false, "film (2).mkv"),
            ("(7).mkv", false, "(7) (2).mkv"),
            ("a.tar.gz", false, "a (2).tar.gz"),
            (".tar.gz", false, ".tar (2).gz"),
            (".bashrc", false, ".bashrc (2)"),
            ("v1.2 of something", false, "v1.2 of something (2)"),
            ("my.folder", true, "my.folder (2)"),
            (&long, false, &format!("{} (2).txt", "ş".repeat(123))),
        ] {
            let name = numbered(OsStr::new(name), is_folder, 2);
            assert_eq!(name, expected);
            assert!(name.len() <= MAX_NAME);
        }
    }
}
