//! Runs package manager commands and refuses doubtful output.

use std::io::ErrorKind;
use std::process::{Command, Output, Stdio};

use crate::ProviderError;

pub(crate) fn run(command: &str, args: &[&str]) -> Result<Output, ProviderError> {
    Command::new(command)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .output()
        .map_err(|error| match error.kind() {
            ErrorKind::NotFound => ProviderError::CommandNotFound {
                command: command.to_owned(),
            },
            _ => failed(command, error.to_string()),
        })
}

pub(crate) fn output_text(command: &str, output: &Output) -> Result<String, ProviderError> {
    output_text_with_codes(command, output, &[0])
}

/// Like [`output_text`], for commands where other exit codes also mean success.
pub(crate) fn output_text_with_codes(
    command: &str,
    output: &Output,
    codes: &[i32],
) -> Result<String, ProviderError> {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stderr = stderr.trim();
    let success = output
        .status
        .code()
        .is_some_and(|code| codes.contains(&code));
    // A warning may mean that the list is incomplete, so it is an error too.
    if !success || !stderr.is_empty() {
        return Err(failed(
            command,
            if stderr.is_empty() {
                output.status.to_string()
            } else {
                stderr.to_owned()
            },
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub(crate) fn failed(command: &str, detail: String) -> ProviderError {
    ProviderError::CommandFailed {
        command: command.to_owned(),
        detail,
    }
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
    fn failure_is_not_an_empty_list() {
        for bad in [
            output(1, "", ""),
            output(1, "org.a.B\n", "error: x"),
            output(0, "org.a.B\n", "warning: x"),
        ] {
            assert!(
                matches!(
                    output_text("x", &bad),
                    Err(ProviderError::CommandFailed { .. })
                ),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn accepts_only_the_given_exit_codes() {
        let output = output(127, "a\n", "");
        assert!(output_text("x", &output).is_err());
        assert_eq!(
            output_text_with_codes("x", &output, &[0, 127]).unwrap(),
            "a\n"
        );
    }
}
