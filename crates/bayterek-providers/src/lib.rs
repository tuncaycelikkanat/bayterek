//! Installed package sources for Bayterek.

mod command;
mod flatpak;
mod pacman;

use std::collections::BTreeSet;
use std::path::PathBuf;

pub use flatpak::Flatpak;
pub use pacman::{OwnedPath, Pacman, RemovedPackages};

/// A source that knows which packages are installed right now.
pub trait PackageProvider {
    /// Returns the IDs of every installed package.
    ///
    /// An error means the state is unknown. Callers must not treat it as
    /// "nothing is installed".
    fn installed(&self) -> Result<BTreeSet<String>, ProviderError>;
}

#[derive(Debug, PartialEq, Eq)]
pub enum ProviderError {
    /// The command does not exist.
    CommandNotFound { command: String },
    /// The command could not run, failed, or reported a problem.
    CommandFailed { command: String, detail: String },
    /// The command succeeded but printed something we do not understand.
    UnexpectedOutput { command: String, line: String },
    /// A file that the package manager writes could not be read.
    FileUnreadable { path: PathBuf, detail: String },
}
