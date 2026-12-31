//! Copies an entry with everything in it, step by step and without following
//! symbolic links. It only creates, and never replaces anything.

use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{ErrorKind, Read, Seek, Write};
use std::os::fd::OwnedFd;
use std::os::unix::ffi::{OsStrExt, OsStringExt};

use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, Stat, Timespec, Timestamps};
use rustix::io::Errno;

use crate::directory::open_below;
use crate::failure::Failure;

const CHUNK: usize = 1024 * 1024;
/// A full disk makes other programs fail, so some space stays free.
const RESERVE: u64 = 64 * 1024 * 1024;
const MAX_NAME: usize = 255;
const MAX_ENDING: usize = 10;

/// Hears how many bytes came since the last call. False stops the copy.
pub type Progress<'a> = &'a mut dyn FnMut(u64) -> bool;

pub(crate) struct Copier<'a> {
    pub(crate) progress: Progress<'a>,
    /// Runs once, right after the first new entry exists.
    pub(crate) created: Option<Box<dyn FnOnce() -> Result<(), Failure> + 'a>>,
}

impl Copier<'_> {
    pub(crate) fn copy(
        &mut self,
        from: &OwnedFd,
        name: &OsStr,
        to: &OwnedFd,
        new_name: &OsStr,
    ) -> Result<(), Failure> {
        let device = rustix::fs::fstat(from)?.st_dev;
        self.copy_entry(from, name, to, new_name, device)
    }

    fn copy_entry(
        &mut self,
        from: &OwnedFd,
        name: &OsStr,
        to: &OwnedFd,
        new_name: &OsStr,
        device: u64,
    ) -> Result<(), Failure> {
        self.report(0)?;
        let stat = rustix::fs::statat(from, name, AtFlags::SYMLINK_NOFOLLOW).map_err(changed)?;
        if stat.st_dev != device {
            return Err(Failure::Mounted);
        }
        match FileType::from_raw_mode(stat.st_mode) {
            FileType::RegularFile => self.copy_file(from, name, to, new_name, &stat),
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
                        self.copy_entry(&source, name, &target, name, device)?;
                    }
                }
                finish(&target, &stat)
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
            self.report(size)?;
            check_same(&source, stat)?;
            return finish(&target, stat);
        }
        let space = rustix::fs::fstatvfs(&target)?;
        // Files like disk images can have large holes that take no space.
        let blocks = u64::try_from(stat.st_blocks).unwrap_or(0);
        let needed = size.min(blocks.saturating_mul(512));
        if space.f_bavail.saturating_mul(space.f_frsize) < needed.saturating_add(RESERVE) {
            return Err(Failure::NoSpace);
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
            if count == CHUNK && chunk.iter().all(|&byte| byte == 0) {
                // The copy gets a hole there, too.
                target.seek_relative(CHUNK as i64)?;
                self.report(count as u64)?;
                continue;
            }
            target.write_all(chunk).map_err(|error| {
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
        check_same(&source.into(), stat)?;
        finish(&target.into(), stat)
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

/// The copy gets the permissions and the time, but never another user's rights.
fn finish(target: &OwnedFd, stat: &Stat) -> Result<(), Failure> {
    let time = Timespec {
        tv_sec: stat.st_mtime as _,
        tv_nsec: stat.st_mtime_nsec as _,
    };
    let times = Timestamps {
        last_access: time,
        last_modification: time,
    };
    rustix::fs::futimens(target, &times)?;
    rustix::fs::fchmod(target, Mode::from_raw_mode(stat.st_mode & 0o777))?;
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
