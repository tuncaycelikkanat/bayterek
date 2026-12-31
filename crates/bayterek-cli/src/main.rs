//! The `bayterek` command.

mod report;
mod trash;

use std::io::{self, ErrorKind, Write};
use std::path::Path;
use std::process::ExitCode;

use bayterek_app::{App, refuse_root};

const USAGE: &str = "\
Usage: bayterek scan           List leftovers of removed programs (read-only)
       bayterek trash <path>   Move one listed leftover to the trash
       bayterek history        List what was moved and restored
       bayterek restore <id>   Move a trashed leftover back
       bayterek --help         Print this help
       bayterek --version      Print the version";
const EXIT_USAGE: u8 = 2;

fn main() -> ExitCode {
    if let Err(error) = refuse_root() {
        eprintln!("bayterek: {error}");
        return ExitCode::FAILURE;
    }

    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let result = match args.as_slice() {
        [flag] if flag == "--version" => Ok(format!("bayterek {}\n", env!("CARGO_PKG_VERSION"))),
        [flag] if flag == "--help" || flag == "-h" => Ok(format!("{USAGE}\n")),
        [command] if command == "scan" => return scan(),
        [command, path] if command == "trash" => trash::trash(Path::new(path)),
        [command] if command == "history" => trash::history(),
        [command, id] if command == "restore" => trash::restore(id),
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
    let (text, mut problems) = match App::from_env() {
        Ok(app) => {
            let scan = app.scan();
            let problems = scan.problems.iter();
            (
                report::scan_results(&scan.results),
                problems.map(report::problem).collect(),
            )
        }
        Err(error) => (String::new(), vec![report::app_error(&error)]),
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
