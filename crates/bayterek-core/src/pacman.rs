//! Finds directories of packages that pacman removed.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs::DirEntry;
use std::path::Path;
use std::time::SystemTime;

use crate::contents::{ContentKind, read_tree};
use crate::directory;
use crate::model::{Evidence, Leftover, ScanError, ScanResult, SkipReason, Skipped};
use crate::programs::Programs;

const ROOTS: [(&[&str], ContentKind); 4] = [
    (&[".cache"], ContentKind::Cache),
    (&[".config"], ContentKind::Config),
    (&[".local", "share"], ContentKind::UserData),
    (&[".local", "state"], ContentKind::UserData),
];

/// Packages of the same program can differ in these suffixes.
const VARIANT_SUFFIXES: [&str; 3] = ["-bin", "-git", "-desktop"];

/// What is known about packages. All of it must come from sources that could
/// be read completely.
pub struct PackageState {
    pub installed: BTreeSet<String>,
    /// Removed packages that are not installed now, with their removal time.
    pub removed_at: BTreeMap<String, SystemTime>,
    /// Removed packages that another installed package provides.
    pub provided: BTreeSet<String>,
    pub programs: Programs,
}

/// Scans the application directories under `home`. Only directories whose name
/// matches a removed package appear in the result. A directory that cannot be
/// scanned does not stop the others, its error is returned beside the result.
pub fn scan_pacman(home: &Path, state: &PackageState) -> (ScanResult, Vec<ScanError>) {
    let rules = Rules::new(state);
    let mut result = ScanResult::default();
    let mut errors = Vec::new();
    for (components, kind) in ROOTS {
        let entries = match directory::entries(home, components) {
            Ok(entries) => entries,
            Err(error) => {
                errors.push(error);
                continue;
            }
        };
        for entry in entries {
            match rules.inspect(&entry, kind) {
                Some(Ok(leftover)) => result.leftovers.push(leftover),
                Some(Err(reason)) => {
                    let path = components.iter().collect::<std::path::PathBuf>();
                    result.skipped.push(Skipped {
                        name: path.join(entry.file_name()).into_os_string(),
                        reason,
                    });
                }
                None => {}
            }
        }
    }
    (result, errors)
}

/// The name without letter case and variant suffixes.
pub(crate) fn base_name(name: &str) -> String {
    let lowercase = name.to_lowercase();
    let mut base = lowercase.as_str();
    while let Some(shorter) = VARIANT_SUFFIXES
        .iter()
        .find_map(|suffix| base.strip_suffix(suffix))
        .filter(|shorter| !shorter.is_empty())
    {
        base = shorter;
    }
    base.to_owned()
}

struct Rules<'a> {
    state: &'a PackageState,
    /// Removed packages by base name.
    removed: BTreeMap<String, Vec<(&'a str, SystemTime)>>,
    /// Base names of packages that are installed or replaced.
    present: HashSet<String>,
}

impl<'a> Rules<'a> {
    fn new(state: &'a PackageState) -> Self {
        let mut removed: BTreeMap<String, Vec<_>> = BTreeMap::new();
        for (name, time) in &state.removed_at {
            removed
                .entry(base_name(name))
                .or_default()
                .push((name.as_str(), *time));
        }
        let present = state
            .installed
            .iter()
            .chain(&state.provided)
            .map(|name| base_name(name))
            .collect();
        Self {
            state,
            removed,
            present,
        }
    }

    /// Returns `None` if the entry has nothing to do with a removed package.
    fn inspect(&self, entry: &DirEntry, kind: ContentKind) -> Option<Result<Leftover, SkipReason>> {
        let name = entry.file_name();
        let name = name.to_str()?;
        let base = base_name(name);
        let packages = self.removed.get(&base)?;
        // Symbolic links are not directories here.
        match entry.file_type() {
            Ok(file_type) if file_type.is_dir() => {}
            Ok(_) => return None,
            Err(_) => return Some(Err(SkipReason::Unreadable)),
        }
        Some(self.check(&entry.path(), name, &base, packages, kind))
    }

    fn check(
        &self,
        path: &Path,
        name: &str,
        base: &str,
        packages: &[(&str, SystemTime)],
        kind: ContentKind,
    ) -> Result<Leftover, SkipReason> {
        if self.present.contains(base) {
            return Err(SkipReason::VariantInstalled);
        }
        if self.state.programs.contains(base) {
            return Err(SkipReason::ProgramExists);
        }

        let same_name = packages.iter().find(|(package, _)| *package == name);
        // Without an exact match, the variant that was removed last is the
        // most likely owner.
        let &(package, removed_at) = same_name
            .or_else(|| packages.iter().max_by_key(|(_, time)| *time))
            .ok_or(SkipReason::NoEvidence)?;

        let tree = read_tree(path, kind, |_| kind).map_err(|_| SkipReason::Unreadable)?;
        if tree.newest_file.is_some_and(|time| time > removed_at) {
            return Err(SkipReason::ModifiedAfterRemoval);
        }
        // An unread part may contain newer files.
        if tree.contents.incomplete {
            return Err(SkipReason::Unreadable);
        }

        let package = package.to_owned();
        Ok(Leftover {
            path: path.to_owned(),
            evidence: if same_name.is_some() {
                Evidence::PacmanRemovedSameName { package }
            } else {
                Evidence::PacmanRemovedSimilarName { package }
            },
            contents: tree.contents,
            identity: tree.identity,
            newest_file: tree.newest_file,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_name_ignores_case_and_variants() {
        for (name, base) in [
            ("OpenCode", "opencode"),
            ("opencode-desktop-bin", "opencode"),
            ("foo-git", "foo"),
            ("foo-binary", "foo-binary"),
            ("-bin", "-bin"),
        ] {
            assert_eq!(base_name(name), base);
        }
    }
}
