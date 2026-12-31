//! The `bayterek` command.

mod privilege;
mod report;

use std::io::{self, ErrorKind, Write};
use std::path::PathBuf;
use std::process::ExitCode;

use bayterek_core::scan_flatpak;
use bayterek_providers::{Flatpak, PackageProvider};

const USAGE: &str = "\
Usage: bayterek scan       List leftovers of removed Flatpak apps (read-only)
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
        [command] if command == "scan" => scan(),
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

fn scan() -> Result<String, String> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or("HOME is not set to an absolute path")?;
    // Without a reliable list of installed apps there are no results at all.
    let installed = Flatpak
        .installed()
        .map_err(|error| report::provider_error(&error))?;
    let result = scan_flatpak(&home, &installed).map_err(|error| report::scan_error(&error))?;
    Ok(report::scan_result(&result))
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
