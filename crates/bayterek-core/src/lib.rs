//! Leftover detection rules and shared data types for Bayterek.
//!
//! This crate only reads. It returns data, not user-facing text.

mod browse;
mod contents;
mod directory;
mod files;
mod flatpak;
mod known;
mod model;
mod pacman;
mod programs;

pub use browse::{
    Entry, EntryKind, MAX_COUNT, ReadError, Size, folder_time, list_folder, measure, names_below,
    read_mount_points, read_start,
};
pub use files::{KnownFiles, PackageFile};
pub use flatpak::scan_flatpak;
pub use model::{
    Confidence, Contents, Evidence, FileEvidence, Folder, Identity, KnownWriter, Leftover, Origin,
    ScanError, ScanResult, SkipReason, Skipped, Usage,
};
pub use pacman::{PackageState, scan_pacman, variants};
pub use programs::Programs;
