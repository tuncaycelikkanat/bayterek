//! Combines package sources with the leftover rules.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use bayterek_core::{PackageState, Programs, ScanError, ScanResult, scan_flatpak, scan_pacman};
use bayterek_providers::{Flatpak, PackageProvider, Pacman, ProviderError};

use crate::report::{self, Source};

pub struct Scan {
    /// Results of the sources that could be read.
    pub results: Vec<(Source, ScanResult)>,
    /// Why some sources or directories have no results.
    pub problems: Vec<String>,
}

/// The home directory without symbolic links.
pub fn home() -> Result<PathBuf, String> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or("HOME is not set to an absolute path")?
        .canonicalize()
        .map_err(|error| format!("could not open the home directory: {error}"))
}

pub fn run(home: &Path) -> Scan {
    // Without a reliable list of installed packages a source has no results.
    let flatpak_apps = Flatpak.installed();
    let flatpak = match &flatpak_apps {
        Ok(installed) => scan_flatpak(home, installed)
            .map(|result| (result, Vec::new()))
            .map_err(|error| report::scan_error(&error)),
        Err(error) => Err(report::provider_error(error)),
    };
    let pacman = pacman(home, flatpak_apps);

    let mut results = Vec::new();
    let mut problems = Vec::new();
    for (source, outcome) in [(Source::Flatpak, flatpak), (Source::Pacman, pacman)] {
        match outcome {
            Ok((result, errors)) => {
                results.push((source, result));
                problems.extend(
                    errors
                        .iter()
                        .map(|error| report::problem(source, &report::scan_error(error))),
                );
            }
            Err(message) => problems.push(report::problem(source, &message)),
        }
    }
    Scan { results, problems }
}

fn pacman(
    home: &Path,
    flatpak_apps: Result<BTreeSet<String>, ProviderError>,
) -> Result<(ScanResult, Vec<ScanError>), String> {
    let describe = |error| report::provider_error(&error);
    let installed = Pacman.installed().map_err(describe)?;
    let flatpak_apps = match flatpak_apps {
        Ok(apps) => apps,
        // Flatpak is not on this system, so it has no apps either.
        Err(ProviderError::CommandNotFound { .. }) if !installed.contains("flatpak") => {
            BTreeSet::new()
        }
        Err(_) => return Err(report::FLATPAK_NEEDED.to_owned()),
    };
    let removed = Pacman.removed(&installed).map_err(describe)?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    let state = PackageState {
        programs: Programs::find(home, &path, &flatpak_apps)
            .map_err(|error| report::scan_error(&error))?,
        installed,
        removed_at: removed.removed_at,
        provided: removed.provided,
    };
    Ok(scan_pacman(home, &state))
}
