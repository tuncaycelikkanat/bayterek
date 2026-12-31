//! Finds data directories of removed Flatpak apps.

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use crate::contents::{Tree, read_tree};
use crate::model::{Evidence, KnownWriter, Leftover, ScanError, ScanResult, SkipReason, Skipped};

/// Flatpak creates all of these when an app is launched.
const LAUNCH_DIRS: [&str; 3] = ["cache", "config", "data"];

/// Files that plasma-browser-integration writes for browsers, installed or not.
const PLASMA_FILES: [&str; 2] = [
    "plasma-browser-integration-host",
    "org.kde.plasma.browser_integration.json",
];

/// Scans `~/.var/app` under `home`. `installed` must be the complete list of
/// installed Flatpak apps and runtimes.
pub fn scan_flatpak(home: &Path, installed: &BTreeSet<String>) -> Result<ScanResult, ScanError> {
    let mut result = ScanResult::default();
    let var = home.join(".var");
    let root = var.join("app");
    for path in [&var, &root] {
        match fs::symlink_metadata(path) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => return Err(ScanError::NotADirectory(path.clone())),
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(result),
            Err(error) => return Err(ScanError::Io(path.clone(), error)),
        }
    }

    let io_error = |error| ScanError::Io(root.clone(), error);
    let mut entries = fs::read_dir(&root)
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(io_error)?;
    entries.sort_by_key(fs::DirEntry::file_name);

    for entry in entries {
        let name = entry.file_name();
        let path = entry.path();
        match inspect(&path, &name, installed) {
            Ok(leftover) => result.leftovers.push(leftover),
            Err(reason) => result.skipped.push(Skipped { name, reason }),
        }
    }
    Ok(result)
}

fn inspect(
    path: &Path,
    name: &OsStr,
    installed: &BTreeSet<String>,
) -> Result<Leftover, SkipReason> {
    if name.to_str().is_some_and(|id| installed.contains(id)) {
        return Err(SkipReason::Installed);
    }
    let metadata = fs::symlink_metadata(path).map_err(|_| SkipReason::Unreadable)?;
    if !metadata.is_dir() {
        return Err(SkipReason::NoEvidence);
    }
    let tree = read_tree(path).map_err(|_| SkipReason::Unreadable)?;
    if was_launched(&tree) {
        return Ok(Leftover {
            path: path.to_owned(),
            evidence: Evidence::FlatpakLaunchedButNotInstalled,
            contents: tree.contents,
        });
    }
    if written_by_plasma(&tree) {
        return Err(SkipReason::CreatedBy(KnownWriter::PlasmaBrowserIntegration));
    }
    Err(SkipReason::NoEvidence)
}

fn was_launched(tree: &Tree) -> bool {
    LAUNCH_DIRS
        .iter()
        .all(|name| tree.top_dirs.contains(OsStr::new(name)))
}

/// True if every file in the tree is one of the Plasma files.
fn written_by_plasma(tree: &Tree) -> bool {
    !tree.contents.incomplete
        && !tree.file_names.is_empty()
        && tree
            .file_names
            .iter()
            .all(|name| PLASMA_FILES.iter().any(|known| name == known))
}
