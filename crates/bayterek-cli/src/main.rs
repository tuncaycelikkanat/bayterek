//! The `bayterek` command.

mod privilege;

use std::process::ExitCode;

const USAGE: &str = "Usage: bayterek --version";
const EXIT_USAGE: u8 = 2;

fn main() -> ExitCode {
    if let Err(error) = privilege::refuse_root() {
        eprintln!("bayterek: {error}");
        return ExitCode::FAILURE;
    }

    let args: Vec<_> = std::env::args_os().skip(1).collect();
    match args.as_slice() {
        [flag] if flag == "--version" => {
            println!("bayterek {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!("{USAGE}");
            ExitCode::from(EXIT_USAGE)
        }
    }
}
