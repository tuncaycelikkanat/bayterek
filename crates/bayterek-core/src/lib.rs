//! Leftover detection rules and shared data types for Bayterek.
//!
//! This crate only reads. It returns data, not user-facing text.

mod contents;
mod flatpak;
mod model;

pub use flatpak::scan_flatpak;
pub use model::{
    Confidence, Contents, Evidence, KnownWriter, Leftover, ScanError, ScanResult, SkipReason,
    Skipped, Usage,
};
