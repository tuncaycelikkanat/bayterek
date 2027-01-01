//! Combines package sources with the leftover rules.

use std::collections::BTreeSet;
use std::path::Path;

use bayterek_core::{
    KnownFiles, PackageFile, PackageState, Programs, ScanError, ScanResult, scan_flatpak,
    scan_pacman, variants,
};
use bayterek_providers::{Flatpak, PackageProvider, Pacman, ProviderError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Flatpak,
    Pacman,
}

/// Why a source or a directory has no results.
#[derive(Debug)]
pub enum Problem {
    Provider(ProviderError),
    Scan(ScanError),
    /// Without the Flatpak list, apps that are still installed cannot be
    /// ruled out.
    FlatpakNeeded,
}

pub struct Scan {
    /// Results of the sources that could be read.
    pub results: Vec<(Source, ScanResult)>,
    pub problems: Vec<(Source, Problem)>,
}

pub(crate) fn run(home: &Path) -> Scan {
    // Without a reliable list of installed packages a source has no results.
    let flatpak_apps = Flatpak.installed();
    let pacman = pacman(home, &flatpak_apps);
    let flatpak = flatpak(home, flatpak_apps).map(|result| (result, Vec::new()));

    let mut scan = Scan {
        results: Vec::new(),
        problems: Vec::new(),
    };
    for (source, outcome) in [(Source::Flatpak, flatpak), (Source::Pacman, pacman)] {
        match outcome {
            Ok((result, errors)) => {
                scan.results.push((source, result));
                scan.problems.extend(
                    errors
                        .into_iter()
                        .map(|error| (source, Problem::Scan(error))),
                );
            }
            Err(problem) => scan.problems.push((source, problem)),
        }
    }
    scan
}

fn flatpak(
    home: &Path,
    apps: Result<BTreeSet<String>, ProviderError>,
) -> Result<ScanResult, Problem> {
    let (installed, missing) = match apps {
        Ok(installed) => (installed, None),
        Err(error @ ProviderError::CommandNotFound { .. }) => (BTreeSet::new(), Some(error)),
        Err(error) => return Err(Problem::Provider(error)),
    };
    let result = scan_flatpak(home, &installed).map_err(Problem::Scan)?;
    match missing {
        // Without Flatpak nothing can be said about its directories. If there
        // are none, nothing is missing from the result either.
        Some(error) if !result.folders.is_empty() => Err(Problem::Provider(error)),
        _ => Ok(result),
    }
}

fn pacman(
    home: &Path,
    flatpak_apps: &Result<BTreeSet<String>, ProviderError>,
) -> Result<(ScanResult, Vec<ScanError>), Problem> {
    let installed = Pacman.installed().map_err(Problem::Provider)?;
    let none = BTreeSet::new();
    let flatpak_apps = match flatpak_apps {
        Ok(apps) => apps,
        // Flatpak is not on this system, so it has no apps either.
        Err(ProviderError::CommandNotFound { .. }) if !installed.contains("flatpak") => &none,
        Err(_) => return Err(Problem::FlatpakNeeded),
    };
    let removed_at = Pacman.removed(&installed).map_err(Problem::Provider)?;
    let names = removed_at.keys().flat_map(|name| variants(name)).collect();
    let provided = Pacman
        .provided(&names, installed.len())
        .map_err(Problem::Provider)?;
    let files = Pacman
        .owned(&KnownFiles::DIRECTORIES)
        .map_err(Problem::Provider)?
        .into_iter()
        .map(|file| PackageFile {
            package: file.package,
            path: file.path,
            directory: file.directory,
        })
        .collect();
    let path = std::env::var_os("PATH").unwrap_or_default();
    let state = PackageState {
        programs: Programs::find(home, &path, flatpak_apps).map_err(Problem::Scan)?,
        installed,
        removed_at,
        provided,
        files: KnownFiles::find(home, files),
        // Only a hint, so the scan is complete without it.
        available: Pacman.available().unwrap_or_default(),
    };
    Ok(scan_pacman(home, &state))
}
