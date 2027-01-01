//! Desktop interface for Bayterek.
//!
//! The page cannot name a path. It can only choose with numbers: an item of the
//! last scan or of the shown folder, a place, a folder above, or an earlier
//! change. The only text it sends is one new name.

mod browser;
mod session;
mod view;

use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::ipc::Response;
use tauri::{Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use bayterek_app::App;
use browser::{Browser, Purpose, Step, Target};
use session::Session;
use view::{
    ActionView, ChangeView, ChangedView, ChangesView, ErrorView, FailedView, ListingView, ScanView,
    SizeView,
};

const WIDTH: f64 = 1280.0;
const HEIGHT: f64 = 800.0;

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

/// Works on a thread of its own, because a disk may answer late.
async fn browse<T: Send + 'static>(
    browser: &Arc<Browser>,
    work: impl FnOnce(&Browser) -> Result<T, ErrorView> + Send + 'static,
) -> Result<T, ErrorView> {
    let browser = Arc::clone(browser);
    tauri::async_runtime::spawn_blocking(move || work(&browser))
        .await
        .unwrap_or_else(|_| Err(ErrorView::new("stopped")))
}

#[tauri::command]
async fn open_folder(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    item: usize,
) -> Result<ListingView, ErrorView> {
    browse(&browser, move |browser| {
        browser.go(Step::Into { listing, item })
    })
    .await
}

#[tauri::command]
async fn places(browser: State<'_, Arc<Browser>>) -> Result<Vec<Vec<String>>, ErrorView> {
    browse(&browser, |browser| browser.places()).await
}

#[tauri::command]
async fn open_place(
    browser: State<'_, Arc<Browser>>,
    place: usize,
) -> Result<ListingView, ErrorView> {
    browse(&browser, move |browser| browser.open_place(place)).await
}

#[tauri::command]
async fn open_parent(
    browser: State<'_, Arc<Browser>>,
    depth: usize,
) -> Result<ListingView, ErrorView> {
    browse(&browser, move |browser| browser.go(Step::Up { depth })).await
}

#[tauri::command]
async fn go_back(browser: State<'_, Arc<Browser>>) -> Result<ListingView, ErrorView> {
    browse(&browser, |browser| browser.go(Step::Back)).await
}

#[tauri::command]
async fn go_forward(browser: State<'_, Arc<Browser>>) -> Result<ListingView, ErrorView> {
    browse(&browser, |browser| browser.go(Step::Forward)).await
}

#[tauri::command]
async fn refresh(browser: State<'_, Arc<Browser>>) -> Result<ListingView, ErrorView> {
    browse(&browser, |browser| browser.go(Step::Refresh)).await
}

#[tauri::command]
async fn open_file(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    item: usize,
) -> Result<(), ErrorView> {
    browse(&browser, move |browser| browser.open_file(listing, item)).await
}

#[tauri::command]
async fn show_outside(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    item: Option<usize>,
) -> Result<(), ErrorView> {
    browse(&browser, move |browser| browser.show_outside(listing, item)).await
}

#[tauri::command]
async fn path_of(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    item: Option<usize>,
) -> Result<String, ErrorView> {
    browse(&browser, move |browser| browser.path(listing, item)).await
}

#[tauri::command]
async fn picture(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    item: usize,
) -> Result<Response, ErrorView> {
    let bytes = browse(&browser, move |browser| browser.picture(listing, item)).await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
async fn create_folder(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    name: String,
) -> Result<ChangedView, ErrorView> {
    browse(&browser, move |browser| {
        browser.create_folder(listing, &name)
    })
    .await
}

#[tauri::command]
async fn rename(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    item: usize,
    name: String,
) -> Result<ChangedView, ErrorView> {
    browse(&browser, move |browser| {
        browser.rename(listing, item, &name)
    })
    .await
}

#[tauri::command]
async fn take(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    items: Vec<usize>,
    copy: bool,
) -> Result<(), ErrorView> {
    browse(&browser, move |browser| {
        browser.take(listing, &items, purpose(copy))
    })
    .await
}

fn purpose(copy: bool) -> Purpose {
    if copy { Purpose::Copy } else { Purpose::Move }
}

#[tauri::command]
fn copied(browser: State<'_, Arc<Browser>>) -> u64 {
    browser.copied()
}

#[tauri::command]
fn stop_copy(browser: State<'_, Arc<Browser>>) {
    browser.stop_copy();
}

#[tauri::command]
async fn paste(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    into: Option<usize>,
) -> Result<ChangesView, ErrorView> {
    browse(&browser, move |browser| browser.paste(listing, into)).await
}

#[tauri::command]
async fn put_into(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    items: Vec<usize>,
    into: Target,
    copy: bool,
) -> Result<ChangesView, ErrorView> {
    browse(&browser, move |browser| {
        browser.put_into(listing, &items, into, purpose(copy))
    })
    .await
}

#[tauri::command]
async fn gather(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    items: Vec<usize>,
    name: String,
) -> Result<ChangesView, ErrorView> {
    browse(&browser, move |browser| {
        browser.gather(listing, &items, &name)
    })
    .await
}

#[tauri::command]
async fn measure(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    item: Option<usize>,
) -> Result<SizeView, ErrorView> {
    browse(&browser, move |browser| browser.measure(listing, item)).await
}

#[tauri::command]
fn stop_measuring(browser: State<'_, Arc<Browser>>) {
    browser.stop_measuring();
}

#[tauri::command]
async fn is_outdated(browser: State<'_, Arc<Browser>>, listing: u32) -> Result<bool, ErrorView> {
    browse(&browser, move |browser| browser.is_outdated(listing)).await
}

#[tauri::command]
async fn discard(
    browser: State<'_, Arc<Browser>>,
    listing: u32,
    items: Vec<usize>,
) -> Result<ChangesView, ErrorView> {
    browse(&browser, move |browser| browser.discard(listing, &items)).await
}

/// Takes back changes in this order.
#[tauri::command(async)]
fn undo(ids: Vec<i64>) -> Result<ChangesView, ErrorView> {
    let app = App::from_env()?;
    let known = app.changes()?;
    let mut changes = ChangesView::default();
    for (position, id) in ids.into_iter().enumerate() {
        match app.undo(id) {
            Ok(change) => changes.done.push(ChangedView::of(app.home(), &change)),
            Err(error) => {
                let change = known.iter().find(|change| change.id == id);
                let name = change.map(|change| ChangedView::of(app.home(), change).name);
                let name = name.unwrap_or_default();
                changes.failed.push(FailedView::new(position, name, error));
            }
        }
    }
    Ok(changes)
}

#[tauri::command(async)]
fn changes() -> Result<Vec<ChangeView>, ErrorView> {
    let app = App::from_env()?;
    let changes = app.changes()?;
    let view = |change| ChangeView::new(app.home(), change);
    Ok(changes.iter().map(view).collect())
}

/// Opens a folder of the last scan in the file browser.
#[tauri::command]
async fn open_scanned(
    session: State<'_, Session>,
    browser: State<'_, Arc<Browser>>,
    scan: u32,
    folder: usize,
) -> Result<ListingView, ErrorView> {
    let path = session.folder(scan, folder)?;
    browse(&browser, move |browser| browser.open_path(&path)).await
}

fn main() -> ExitCode {
    // Before anything else, so that no window or web engine runs as root.
    if let Err(error) = bayterek_app::refuse_root() {
        eprintln!("bayterek-ui: {error}");
        return ExitCode::FAILURE;
    }

    let result = tauri::Builder::default()
        .manage(Session::default())
        .manage(Arc::new(Browser::default()))
        .invoke_handler(tauri::generate_handler![
            scan,
            trash,
            history,
            restore,
            open_folder,
            open_parent,
            places,
            open_place,
            go_back,
            go_forward,
            refresh,
            open_scanned,
            open_file,
            show_outside,
            path_of,
            picture,
            create_folder,
            rename,
            take,
            copied,
            stop_copy,
            paste,
            put_into,
            gather,
            is_outdated,
            measure,
            stop_measuring,
            discard,
            undo,
            changes
        ])
        .setup(|app| {
            // On a small screen, a part of the window would be out of reach.
            // Wayland does not tell which screen is the main one.
            let is_small = app.available_monitors()?.iter().any(|monitor| {
                let size = monitor.size().to_logical::<f64>(monitor.scale_factor());
                size.width < WIDTH || size.height < HEIGHT + 60.0
            });
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Bayterek")
                .inner_size(WIDTH, HEIGHT)
                .maximized(is_small)
                .min_inner_size(640.0, 420.0)
                // The page never leaves the files inside the program.
                .on_navigation(|url| url.scheme() == "tauri")
                .build()?;
            // Settles what a crash left behind, like a part of a copy.
            tauri::async_runtime::spawn_blocking(|| {
                let _ = App::from_env().map(|app| app.changes());
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            let browser = Arc::clone(&window.state::<Arc<Browser>>());
            if let WindowEvent::CloseRequested { api, .. } = event
                && browser.is_copying()
            {
                // The part goes to the trash first. Then nothing is left behind.
                api.prevent_close();
                let window = window.clone();
                let _ = window.hide();
                std::thread::spawn(move || {
                    // A slow disk may need longer. Then the next start does it.
                    let end = Instant::now() + Duration::from_secs(60);
                    while browser.is_copying() && Instant::now() < end {
                        browser.stop_copy();
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    let _ = window.destroy();
                });
            }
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
