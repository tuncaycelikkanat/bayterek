//! Reads installed applications and runtimes from the `flatpak` command.

use std::collections::BTreeSet;
use std::io::ErrorKind;
use std::process::{Command, Output, Stdio};

use crate::{PackageProvider, ProviderError};

const COMMAND: &str = "flatpak";
/// Covers system and user installations. `--all` includes runtimes and
/// extensions, because running a runtime also creates a data directory.
const ARGS: [&str; 3] = ["list", "--all", "--columns=application"];

pub struct Flatpak;

impl PackageProvider for Flatpak {
    fn installed(&self) -> Result<BTreeSet<String>, ProviderError> {
        let output = Command::new(COMMAND)
            .args(ARGS)
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .output()
            .map_err(|error| match error.kind() {
                ErrorKind::NotFound => ProviderError::CommandNotFound {
                    command: COMMAND.to_owned(),
                },
                _ => failed(error.to_string()),
            })?;
        parse(&output)
    }
}

fn failed(detail: String) -> ProviderError {
    ProviderError::CommandFailed {
        command: COMMAND.to_owned(),
        detail,
    }
}

fn parse(output: &Output) -> Result<BTreeSet<String>, ProviderError> {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stderr = stderr.trim();
    // A warning may mean that the list is incomplete, so it is an error too.
    if !output.status.success() || !stderr.is_empty() {
        return Err(failed(if stderr.is_empty() {
            output.status.to_string()
        } else {
            stderr.to_owned()
        }));
    }

    String::from_utf8_lossy(&output.stdout)
        .lines()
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
    use std::os::unix::process::ExitStatusExt;
    use std::process::ExitStatus;

    use super::*;

    fn output(exit_code: i32, stdout: &str, stderr: &str) -> Output {
        Output {
            status: ExitStatus::from_raw(exit_code << 8),
            stdout: stdout.into(),
            stderr: stderr.into(),
        }
    }

    #[test]
    fn reads_ids_and_merges_duplicates() {
        let ids = parse(&output(0, "org.gimp.GIMP\na.b_c.D-e\norg.gimp.GIMP\n", "")).unwrap();
        assert_eq!(
            ids.into_iter().collect::<Vec<_>>(),
            ["a.b_c.D-e", "org.gimp.GIMP"]
        );
    }

    #[test]
    fn empty_list_is_valid() {
        assert!(parse(&output(0, "", "")).unwrap().is_empty());
    }

    #[test]
    fn failure_is_not_an_empty_list() {
        for bad in [
            output(1, "", ""),
            output(1, "org.a.B\n", "error: x"),
            output(0, "org.a.B\n", "warning: x"),
        ] {
            assert!(
                matches!(parse(&bad), Err(ProviderError::CommandFailed { .. })),
                "{bad:?}"
            );
        }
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
                    parse(&output(0, text, "")),
                    Err(ProviderError::UnexpectedOutput { .. })
                ),
                "{text:?}"
            );
        }
    }
}
