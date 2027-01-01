//! Finds directories of packages that pacman removed.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::DirEntry;
use std::path::Path;
use std::time::{Duration, SystemTime};

use crate::contents::{ContentKind, read_tree};
use crate::directory;
use crate::files::KnownFiles;
use crate::known;
use crate::model::{
    Evidence, Folder, Leftover, Origin, ScanError, ScanResult, SkipReason, Skipped,
};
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
    /// Names that installed packages provide or replace, at least those in
    /// [`variants`] of the removed packages.
    pub provided: BTreeSet<String>,
    pub programs: Programs,
    /// Used only for [`Folder::origin`], never for leftovers.
    pub files: KnownFiles,
    /// Packages in the repositories. Used like `files`, and may be empty.
    pub available: BTreeSet<String>,
}

/// Scans the application directories under `home`. Only directories whose name
/// matches a removed package can be leftovers, the others appear just in
/// [`ScanResult::folders`]. A directory that cannot be scanned does not stop
/// the others, its error is returned beside the result.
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
        let place = components.join("/");
        for entry in entries {
            let inspected = rules.inspect(&entry, &place, kind);
            // Symbolic links are not directories here.
            if inspected.is_some() || entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                let skipped = inspected.as_ref().and_then(|result| result.as_ref().err());
                result
                    .folders
                    .push(rules.folder(&entry, &place, skipped.copied()));
            }
            match inspected {
                Some(Ok(leftover)) => result.leftovers.push(leftover),
                Some(Err(reason)) => {
                    result.skipped.push(Skipped {
                        name: Path::new(&place).join(entry.file_name()).into_os_string(),
                        reason,
                    });
                }
                None => {}
            }
        }
    }
    (result, errors)
}

/// The names that a replacement of `package` can provide instead of it.
pub fn variants(package: &str) -> Vec<String> {
    let base = base_name(package);
    let mut names = vec![package.to_owned()];
    names.extend(VARIANT_SUFFIXES.map(|suffix| format!("{base}{suffix}")));
    names.push(base);
    names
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

/// The removed package that most likely owns the directory `name`. Without an
/// exact match, this is the variant that was removed last.
fn owner<'a>(packages: &[(&'a str, SystemTime)], name: &str) -> Option<(&'a str, SystemTime)> {
    packages
        .iter()
        .find(|(package, _)| *package == name)
        .or_else(|| packages.iter().max_by_key(|(_, time)| *time))
        .copied()
}

struct Rules<'a> {
    state: &'a PackageState,
    /// Removed packages by base name.
    removed: BTreeMap<String, Vec<(&'a str, SystemTime)>>,
    /// Base names of packages that are installed or replaced.
    present: HashSet<String>,
    /// Installed packages by base name.
    installed: HashMap<String, Vec<&'a str>>,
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
        let mut installed: HashMap<String, Vec<_>> = HashMap::new();
        for name in &state.installed {
            installed
                .entry(base_name(name))
                .or_default()
                .push(name.as_str());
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
            installed,
        }
    }

    fn folder(&self, entry: &DirEntry, place: &str, skipped: Option<SkipReason>) -> Folder {
        let name = entry.file_name().to_string_lossy().into_owned();
        let group = base_name(&name);
        Folder {
            path: entry.path(),
            origin: self.origin(place, &name, &group),
            group,
            skipped,
        }
    }

    fn origin(&self, place: &str, name: &str, base: &str) -> Origin {
        if let Some(packages) = self.installed.get(base) {
            let same_name = packages.contains(&name);
            return Origin::Installed {
                package: if same_name { name } else { packages[0] }.to_owned(),
                same_name,
            };
        }
        if self.state.programs.has_command(base) {
            return Origin::Program;
        }
        match self
            .removed
            .get(base)
            .and_then(|packages| owner(packages, name))
        {
            Some((package, time)) => Origin::Removed {
                package: package.to_owned(),
                same_name: package == name,
                time,
            },
            None => known::shared(place, name)
                .or_else(|| self.state.files.origin(name))
                .or_else(|| known::program(place, name))
                .or_else(|| self.available(name))
                .unwrap_or(Origin::Unknown),
        }
    }

    fn available(&self, name: &str) -> Option<Origin> {
        let package = self.state.available.get(&name.to_lowercase())?;
        Some(Origin::Available {
            package: package.clone(),
        })
    }

    /// Returns `None` if the entry has nothing to do with a removed package.
    fn inspect(
        &self,
        entry: &DirEntry,
        place: &str,
        kind: ContentKind,
    ) -> Option<Result<Leftover, SkipReason>> {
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
        if known::has_many_users(place, name) {
            return Some(Err(SkipReason::NoEvidence));
        }
        Some(self.check(&entry.path(), name, &base, packages, kind))
    }

    /// Whether a package like `zip-tools` is installed for `zip`. It may use
    /// the same directory.
    fn has_related(&self, base: &str) -> bool {
        self.state.installed.iter().any(|package| {
            let package = package.to_lowercase();
            package
                .strip_prefix(base)
                .is_some_and(|rest| rest.starts_with('-'))
        })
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
        if self.has_related(base) {
            return Err(SkipReason::RelatedInstalled);
        }
        let programs = &self.state.programs;
        if programs.contains(base)
            || known::command(base).is_some_and(|command| programs.has_command(command))
        {
            return Err(SkipReason::ProgramExists);
        }
        if self.state.programs.uses(path) {
            return Err(SkipReason::InUse);
        }

        let (package, removed_at) = owner(packages, name).ok_or(SkipReason::NoEvidence)?;

        let tree = read_tree(path, kind, |_| kind).map_err(|_| SkipReason::Unreadable)?;
        // The log has whole seconds, so the same second proves nothing.
        let later = removed_at + Duration::from_secs(1);
        if tree.newest_file.is_some_and(|time| time > removed_at)
            || tree.newest_birth.is_some_and(|time| time >= later)
        {
            return Err(SkipReason::ModifiedAfterRemoval);
        }
        // An unread part may contain newer files.
        if tree.contents.incomplete {
            return Err(SkipReason::Unreadable);
        }

        Ok(Leftover {
            path: path.to_owned(),
            evidence: if package == name {
                Evidence::PacmanRemovedSameName {
                    package: package.to_owned(),
                }
            } else {
                Evidence::PacmanRemovedSimilarName {
                    package: package.to_owned(),
                }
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
