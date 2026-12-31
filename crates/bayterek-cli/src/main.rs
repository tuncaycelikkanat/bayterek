//! The `bayterek` command.

mod privilege;
mod report;
mod scan;

use std::io::{self, ErrorKind, Write};
use std::process::ExitCode;

const USAGE: &str = "\
Usage: bayterek scan       List leftovers of removed programs (read-only)
       bayterek --version  Print the version";
const EXIT_USAGE: u8 = 2;

fn main() -> ExitCode {
    if let Err(error) = privilege::refuse_root() {
        eprintln!("bayterek: {error}");
        return ExitCode::FAILURE;
    }

    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let result = match args.as_slice() {
        [flag] if flag == "--version" => Ok(format!("bayterek {}\n", env!("CARGO_PKG_VERSION"))),
        [command] if command == "scan" => return scan(),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(EXIT_USAGE);
        }
    };

    match result.and_then(|text| print(&text)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("bayterek: {message}");
            ExitCode::FAILURE
        }
    }
}

/// Prints what is known even if a part of the scan failed.
fn scan() -> ExitCode {
    let (text, mut problems) = match scan::run() {
        Ok(scan) => (scan.text, scan.problems),
        Err(message) => (String::new(), vec![message]),
    };
    problems.extend(print(&text).err());
    for problem in &problems {
        eprintln!("bayterek: {problem}");
    }
    if problems.is_empty() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

fn print(text: &str) -> Result<(), String> {
    let mut stdout = io::stdout().lock();
    match stdout
        .write_all(text.as_bytes())
        .and_then(|()| stdout.flush())
    {
        // The reader closed the pipe, for example `bayterek scan | head`.
        Err(error) if error.kind() == ErrorKind::BrokenPipe => Ok(()),
        result => result.map_err(|error| format!("could not write output: {error}")),
    }
}
