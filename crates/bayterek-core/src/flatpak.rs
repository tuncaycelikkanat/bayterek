//! Finds data directories of removed Flatpak apps.

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fs;
use std::path::Path;

use crate::contents::{ContentKind, Tree, read_tree};
use crate::directory;
use crate::model::{
    Evidence, Folder, KnownWriter, Leftover, Origin, ScanError, ScanResult, SkipReason, Skipped,
};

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
    for entry in directory::entries(home, &[".var", "app"])? {
        let name = entry.file_name();
        let path = entry.path();
        let inspected = inspect(&path, &name, installed);
        let id = name.to_string_lossy().into_owned();
        let skipped = inspected.as_ref().err().copied();
        result.folders.push(Folder {
            path,
            // The prefix keeps the group apart from package names.
            group: format!("flatpak:{id}"),
            origin: match skipped {
                None => Origin::NotInstalled { app: id },
                Some(SkipReason::Installed) => Origin::Installed {
                    package: id,
                    same_name: true,
                },
                Some(SkipReason::CreatedBy(writer)) => Origin::CreatedBy(writer),
                Some(_) => Origin::Unknown,
            },
            skipped,
        });
        match inspected {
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
    let tree =
        read_tree(path, ContentKind::UserData, content_kind).map_err(|_| SkipReason::Unreadable)?;
    if was_launched(&tree) {
        return Ok(Leftover {
            path: path.to_owned(),
            evidence: Evidence::FlatpakLaunchedButNotInstalled,
            contents: tree.contents,
            identity: tree.identity,
            newest_file: tree.newest_file,
        });
    }
    if written_by_plasma(&tree) {
        return Err(SkipReason::CreatedBy(KnownWriter::PlasmaBrowserIntegration));
    }
    Err(SkipReason::NoEvidence)
}

fn content_kind(name: &OsStr) -> ContentKind {
    match name.to_str() {
        // `.ld.so` is the dynamic linker cache that Flatpak generates.
        Some("cache" | ".ld.so") => ContentKind::Cache,
        Some("config") => ContentKind::Config,
        _ => ContentKind::UserData,
    }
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
