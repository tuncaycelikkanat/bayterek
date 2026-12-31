//! Desktop interface for Bayterek.
//!
//! The page cannot name a path. It can only choose an item of the last scan.

mod session;
mod view;

use std::process::ExitCode;

use tauri::{State, WebviewUrl, WebviewWindowBuilder};

use session::Session;
use view::{ActionView, ErrorView, ScanView};

// `async` runs the commands outside the main thread, so the window stays
// responsive.

#[tauri::command(async)]
fn scan(session: State<'_, Session>) -> Result<ScanView, ErrorView> {
    session.scan()
}

#[tauri::command(async)]
fn trash(session: State<'_, Session>, scan: u32, item: usize) -> Result<i64, ErrorView> {
    session.trash(scan, item)
}

#[tauri::command(async)]
fn history(session: State<'_, Session>) -> Result<Vec<ActionView>, ErrorView> {
    session.history()
}

#[tauri::command(async)]
fn restore(session: State<'_, Session>, id: i64) -> Result<(), ErrorView> {
    session.restore(id)
}

fn main() -> ExitCode {
    // Before anything else, so that no window or web engine runs as root.
    if let Err(error) = bayterek_app::refuse_root() {
        eprintln!("bayterek-ui: {error}");
        return ExitCode::FAILURE;
    }

    let result = tauri::Builder::default()
        .manage(Session::default())
        .invoke_handler(tauri::generate_handler![scan, trash, history, restore])
        .setup(|app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Bayterek")
                .inner_size(1280.0, 800.0)
                .min_inner_size(640.0, 420.0)
                // The page never leaves the files inside the program.
                .on_navigation(|url| url.scheme() == "tauri")
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!());
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("bayterek-ui: {error}");
            ExitCode::FAILURE
        }
    }
}
