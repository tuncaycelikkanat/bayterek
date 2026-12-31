//! The commands that move files. Nothing is moved without a typed answer.

use std::ffi::OsStr;
use std::io::{self, BufRead, IsTerminal, Write};
use std::path::{Path, PathBuf};

use bayterek_app::App;

use crate::report;

const ANSWER: &str = "yes";

pub fn trash(path: &Path) -> Result<String, String> {
    if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return Err("'trash' asks for confirmation, so it needs a terminal".to_owned());
    }
    let describe = |error| report::app_error(&error);
    let app = App::from_env().map_err(describe)?;
    let leftover = app.prepare(&resolve(path)?).map_err(describe)?;
    if !confirm(&report::trash_summary(&leftover))? {
        return Ok("Nothing was moved.\n".to_owned());
    }
    app.trash(&leftover).map(report::trashed).map_err(describe)
}

pub fn history() -> Result<String, String> {
    App::from_env()
        .and_then(|app| app.history())
        .map(|actions| report::history(&actions))
        .map_err(|error| report::app_error(&error))
}

pub fn restore(id: &OsStr) -> Result<String, String> {
    let id = id
        .to_str()
        .and_then(|id| id.parse().ok())
        .ok_or("'restore' needs a number from 'bayterek history'")?;
    App::from_env()
        .and_then(|app| app.restore(id))
        .map(|path| report::restored(&path))
        .map_err(|error| report::app_error(&error))
}

/// Resolves the parent only, because the last part must not be a link.
fn resolve(path: &Path) -> Result<PathBuf, String> {
    let error = "the path does not lead to a directory entry";
    let name = path.file_name().ok_or(error)?;
    let parent = std::path::absolute(path)
        .ok()
        .and_then(|path| path.parent()?.canonicalize().ok())
        .ok_or(error)?;
    Ok(parent.join(name))
}

fn confirm(summary: &str) -> Result<bool, String> {
    let error = |error| format!("could not ask for confirmation: {error}");
    let mut stderr = io::stderr().lock();
    write!(
        stderr,
        "{summary}\nType '{ANSWER}' to move it to the trash: "
    )
    .and_then(|()| stderr.flush())
    .map_err(error)?;
    let mut answer = String::new();
    io::stdin().lock().read_line(&mut answer).map_err(error)?;
    Ok(answer.trim() == ANSWER)
}
