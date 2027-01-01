//! Reads installed applications and runtimes from the `flatpak` command.

use std::collections::BTreeSet;
use std::env;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Output;

use crate::{PackageProvider, ProviderError, command};

const COMMAND: &str = "flatpak";
/// Covers system and user installations. `--all` includes runtimes and
/// extensions, because running a runtime also creates a data directory.
const LIST_ARGS: [&str; 3] = ["list", "--all", "--columns=application"];
/// Prints the path of every system installation.
const INSTALLATIONS_ARGS: [&str; 1] = ["--installations"];

pub struct Flatpak;

impl PackageProvider for Flatpak {
    fn installed(&self) -> Result<BTreeSet<String>, ProviderError> {
        // `flatpak list` silently leaves out installations that it cannot open.
        // Check them first, so that their apps are not mistaken for removed ones.
        // A missing command must be noticed before that: the desktop can create
        // the directory of the user installation without Flatpak.
        let system = output_text(&run(&INSTALLATIONS_ARGS)?)?;
        let user = user_installation()
            .ok_or_else(|| failed("the user installation path is unknown".to_owned()))?;
        check_user_installation(&user)?;
        if system.is_empty() {
            return Err(failed("no system installation was found".to_owned()));
        }
        for path in system.lines() {
            check_installation(Path::new(path))?;
        }

        parse_list(&output_text(&run(&LIST_ARGS)?)?)
    }
}

/// Follows the same environment variables as Flatpak.
fn user_installation() -> Option<PathBuf> {
    let absolute = |name| {
        env::var_os(name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    absolute("FLATPAK_USER_DIR").or_else(|| {
        absolute("XDG_DATA_HOME")
            .or_else(|| absolute("HOME").map(|home| home.join(".local/share")))
            .map(|data| data.join("flatpak"))
    })
}

/// Unlike system installations, a user installation may not exist at all.
/// A broken symbolic link does exist, so it is an error.
fn check_user_installation(path: &Path) -> Result<(), ProviderError> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        _ => check_installation(path),
    }
}

/// Every initialized installation has a `repo` directory. If it is missing,
/// the disk that holds the installation may not be mounted.
fn check_installation(path: &Path) -> Result<(), ProviderError> {
    let repo = path.join("repo");
    fs::read_dir(&repo)
        .map(drop)
        .map_err(|error| failed(format!("could not read {}: {error}", repo.display())))
}

fn run(args: &[&str]) -> Result<Output, ProviderError> {
    command::run(COMMAND, args)
}

fn output_text(output: &Output) -> Result<String, ProviderError> {
    command::output_text(COMMAND, output)
}

fn failed(detail: String) -> ProviderError {
    command::failed(COMMAND, detail)
}

fn parse_list(text: &str) -> Result<BTreeSet<String>, ProviderError> {
    text.lines()
        .map(|line| {
            if is_app_id(line) {
                Ok(line.to_owned())
            } else {
                Err(ProviderError::UnexpectedOutput {
                    command: COMMAND.to_owned(),
                    line: line.to_owned(),
                })
            }
        })
        .collect()
}

fn is_app_id(text: &str) -> bool {
    text.contains('.')
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_ids_and_merges_duplicates() {
        let ids = parse_list("org.gimp.GIMP\na.b_c.D-e\norg.gimp.GIMP\n").unwrap();
        assert_eq!(
            ids.into_iter().collect::<Vec<_>>(),
            ["a.b_c.D-e", "org.gimp.GIMP"]
        );
    }

    #[test]
    fn empty_list_is_valid() {
        assert!(parse_list("").unwrap().is_empty());
    }

    #[test]
    fn unknown_output_is_an_error() {
        for text in [
            "Application ID\norg.a.B\n",
            "org.a.B\tsystem\n",
            "org.a.B\n\n",
            "org.a…\n",
        ] {
            assert!(
                matches!(
                    parse_list(text),
                    Err(ProviderError::UnexpectedOutput { .. })
                ),
                "{text:?}"
            );
        }
    }
}
