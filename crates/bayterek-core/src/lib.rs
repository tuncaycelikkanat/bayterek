//! Leftover detection rules and shared data types for Bayterek.
//!
//! This crate only reads. It returns data, not user-facing text.

mod contents;
mod directory;
mod flatpak;
mod known;
mod model;
mod pacman;
mod programs;

pub use flatpak::scan_flatpak;
pub use model::{
    Confidence, Contents, Evidence, Folder, Identity, KnownWriter, Leftover, Origin, ScanError,
    ScanResult, SkipReason, Skipped, Usage,
};
pub use pacman::{PackageState, scan_pacman};
pub use programs::Programs;
