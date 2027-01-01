//! Types that describe scan results.

use std::ffi::OsString;
use std::fs::Metadata;
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::PathBuf;
use std::time::SystemTime;

/// How sure we are that an item belongs to a removed program. It says nothing
/// about whether the item is worthless.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Confidence {
    High,
    Guess,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Evidence {
    /// The app was launched in the past and is in no Flatpak installation.
    FlatpakLaunchedButNotInstalled,
    /// The directory has the name of a package that pacman removed.
    PacmanRemovedSameName { package: String },
    /// The names differ only in letter case or in a suffix such as `-bin`.
    PacmanRemovedSimilarName { package: String },
}

impl Evidence {
    pub fn confidence(&self) -> Confidence {
        match self {
            Self::FlatpakLaunchedButNotInstalled | Self::PacmanRemovedSameName { .. } => {
                Confidence::High
            }
            Self::PacmanRemovedSimilarName { .. } => Confidence::Guess,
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

/// Tells whether a path still leads to the same, unchanged directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Identity {
    pub device: u64,
    pub inode: u64,
    /// Seconds and nanoseconds since the epoch.
    pub modified: (i64, i64),
}

impl Identity {
    pub(crate) fn new(metadata: &Metadata) -> Self {
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Leftover {
    pub path: PathBuf,
    pub evidence: Evidence,
    pub contents: Contents,
    pub identity: Identity,
    /// Latest modification time of the files inside.
    pub newest_file: Option<SystemTime>,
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
    /// Another variant of the removed package, or a replacement, is installed.
    VariantInstalled,
    /// An installed package has the name with an addition, such as
    /// `spotify-launcher` for `spotify`.
    RelatedInstalled,
    /// A program outside of pacman may use the directory.
    ProgramExists,
    /// A command or a menu entry leads into the directory.
    InUse,
    /// Something in the directory was changed or made after the package was
    /// removed.
    ModifiedAfterRemoval,
    Unreadable,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Skipped {
    /// Path relative to the scanned directory.
    pub name: OsString,
    pub reason: SkipReason,
}

/// Which file of an installed package has the name of the directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileEvidence {
    /// An entry in the application menu.
    Menu,
    /// A program that the desktop or another program starts.
    Program,
    /// The data directory of a package with a similar name.
    Data,
}

/// What the name of a directory tells about where it came from. A matching name
/// is a hint, it does not prove that the program owns the directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Origin {
    /// An installed package or Flatpak app.
    Installed {
        package: String,
        same_name: bool,
    },
    /// An installed package has another name, but owns a file with this name.
    InstalledFile {
        package: String,
        evidence: FileEvidence,
    },
    /// The user has a menu entry with this name. The program may be gone.
    Shortcut,
    /// A command or AppImage that does not have the name of a package.
    Program,
    /// A package that pacman removed.
    Removed {
        package: String,
        same_name: bool,
        time: SystemTime,
    },
    /// A Flatpak app that is not installed now.
    NotInstalled {
        app: String,
    },
    /// Another program creates such directories.
    CreatedBy(KnownWriter),
    /// This program is known to use such a directory. Nothing shows whether it
    /// is or was installed.
    KnownProgram {
        program: &'static str,
    },
    /// The repositories have a package with this name that is not installed.
    /// Nothing shows that it ever was.
    Available {
        package: String,
    },
    /// Many programs use the directory together.
    Shared,
    /// The data of Bayterek itself.
    Bayterek,
    Unknown,
}

/// A directory that was looked at. This is information only, just the items in
/// [`ScanResult::leftovers`] may be offered for the trash.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folder {
    pub path: PathBuf,
    /// Directories of the same program have the same group.
    pub group: String,
    pub origin: Origin,
    /// Why it is not a leftover, if that was checked.
    pub skipped: Option<SkipReason>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ScanResult {
    pub leftovers: Vec<Leftover>,
    pub skipped: Vec<Skipped>,
    /// Every directory in the scanned places, leftovers included.
    pub folders: Vec<Folder>,
}

#[derive(Debug)]
pub enum ScanError {
    /// The scan root is a symbolic link or not a directory.
    NotADirectory(PathBuf),
    Io(PathBuf, io::Error),
}
