//! Desktop interface for Bayterek.
//!
//! The page cannot name a path. It can only choose an item of the last scan or
//! of the folder that the file browser shows.

mod browser;
mod session;
mod view;

use std::process::ExitCode;

use tauri::{Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};

use browser::Browser;
use session::Session;
use view::{ActionView, ErrorView, ListingView, ScanView};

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

#[tauri::command(async)]
fn open_folder(
    browser: State<'_, Browser>,
    listing: u32,
    item: usize,
) -> Result<ListingView, ErrorView> {
    browser.open(listing, item)
}

#[tauri::command(async)]
fn open_parent(browser: State<'_, Browser>, depth: usize) -> Result<ListingView, ErrorView> {
    browser.open_parent(depth)
}

fn main() -> ExitCode {
    // Before anything else, so that no window or web engine runs as root.
    if let Err(error) = bayterek_app::refuse_root() {
        eprintln!("bayterek-ui: {error}");
        return ExitCode::FAILURE;
    }

    let result = tauri::Builder::default()
        .manage(Session::default())
        .manage(Browser::default())
        .invoke_handler(tauri::generate_handler![
            scan,
            trash,
            history,
            restore,
            open_folder,
            open_parent
        ])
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
        .build(tauri::generate_context!());
    let app = match result {
        Ok(app) => app,
        Err(error) => {
            eprintln!("bayterek-ui: {error}");
            return ExitCode::FAILURE;
        }
    };
    let code = app.run_return(|app, event| {
        // GTK runs one instance. When the user starts Bayterek again, the
        // running one is ready once more, so its window comes to the front.
        if let (RunEvent::Ready, Some(window)) = (event, app.get_webview_window("main")) {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    });
    u8::try_from(code).map_or(ExitCode::FAILURE, ExitCode::from)
}
