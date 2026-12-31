//! Types that describe scan results.

use std::ffi::OsString;
use std::io;
use std::path::PathBuf;

/// How sure we are that an item belongs to a removed program. It says nothing
/// about whether the item is worthless.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Confidence {
    High,
    Guess,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Evidence {
    /// The app was launched in the past and is in no Flatpak installation.
    FlatpakLaunchedButNotInstalled,
}

impl Evidence {
    pub fn confidence(self) -> Confidence {
        match self {
            Self::FlatpakLaunchedButNotInstalled => Confidence::High,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Usage {
    /// Space allocated on disk.
    pub bytes: u64,
    /// Number of entries other than directories and symbolic links.
    pub files: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Contents {
    pub cache: Usage,
    pub config: Usage,
    /// Everything that is not known to be cache or settings.
    pub user_data: Usage,
    /// True if some entries could not be read or are on another filesystem,
    /// so the numbers are too low.
    pub incomplete: bool,
}

impl Contents {
    pub fn total_bytes(&self) -> u64 {
        self.cache.bytes + self.config.bytes + self.user_data.bytes
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Leftover {
    pub path: PathBuf,
    pub evidence: Evidence,
    pub contents: Contents,
}

/// A program known to create data directories for apps it does not own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum KnownWriter {
    PlasmaBrowserIntegration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum SkipReason {
    Installed,
    CreatedBy(KnownWriter),
    /// Nothing shows that the item belongs to a removed program.
    NoEvidence,
    Unreadable,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Skipped {
    pub name: OsString,
    pub reason: SkipReason,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ScanResult {
    pub leftovers: Vec<Leftover>,
    pub skipped: Vec<Skipped>,
}

#[derive(Debug)]
pub enum ScanError {
    /// The scan root is a symbolic link or not a directory.
    NotADirectory(PathBuf),
    Io(PathBuf, io::Error),
}
