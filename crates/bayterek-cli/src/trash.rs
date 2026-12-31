//! The commands that move files. Nothing is moved without a typed answer.

use std::ffi::OsStr;
use std::io::{self, BufRead, IsTerminal, Write};
use std::path::{Path, PathBuf};

use bayterek_core::Leftover;
use bayterek_safety::{Failure, Store, check_path};

use crate::{report, scan};

const ANSWER: &str = "yes";

pub fn trash(path: &Path) -> Result<String, String> {
    if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return Err("'trash' asks for confirmation, so it needs a terminal".to_owned());
    }
    let home = scan::home()?;
    check_trash_location(&home)?;
    let path = resolve(path)?;
    let leftover = find_leftover(&home, &path)?;
    check_path(&home, &path).map_err(|error| describe(&Failure::Path(error)))?;
    if leftover.contents.incomplete {
        return Err("some of its contents could not be checked, so it was not moved".to_owned());
    }

    if !confirm(&report::trash_summary(&leftover))? {
        return Ok("Nothing was moved.\n".to_owned());
    }

    // From here on every result is recorded.
    let store = Store::open(&home).map_err(|error| describe(&error))?;
    // Time has passed, so the scan must still say exactly the same.
    if find_leftover(&home, &path).as_ref() != Ok(&leftover) {
        let failure = store.refuse(&path, &leftover.identity, Failure::Changed);
        return Err(describe(&failure));
    }
    store
        .trash(&path, &leftover.identity)
        .map(report::trashed)
        .map_err(|error| describe(&error))
}

pub fn history() -> Result<String, String> {
    bayterek_safety::history(&scan::home()?)
        .map(|actions| report::history(&actions))
        .map_err(|error| describe(&error))
}

pub fn restore(id: &OsStr) -> Result<String, String> {
    let id = id
        .to_str()
        .and_then(|id| id.parse().ok())
        .ok_or("'restore' needs a number from 'bayterek history'")?;
    let home = scan::home()?;
    check_trash_location(&home)?;
    Store::open(&home)
        .and_then(|store| store.restore(id))
        .map(|path| report::restored(&path))
        .map_err(|error| describe(&error))
}

fn describe(failure: &Failure) -> String {
    report::failure(failure)
}

/// File managers look for the trash in `XDG_DATA_HOME`. We support only the
/// default, so that a trashed directory is always visible to them.
fn check_trash_location(home: &Path) -> Result<(), String> {
    let default = home.join(".local/share");
    match std::env::var_os("XDG_DATA_HOME").map(PathBuf::from) {
        Some(path)
            if path.is_absolute()
                && path != default
                && path.canonicalize().ok() != default.canonicalize().ok() =>
        {
            Err("a trash outside ~/.local/share is not supported".to_owned())
        }
        _ => Ok(()),
    }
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

fn find_leftover(home: &Path, path: &Path) -> Result<Leftover, String> {
    let scan = scan::run(home);
    let leftover = scan
        .results
        .into_iter()
        .flat_map(|(_, result)| result.leftovers)
        .find(|leftover| leftover.path == path);
    leftover.ok_or_else(|| {
        let mut message = "'bayterek scan' does not list this path as a leftover".to_owned();
        for problem in scan.problems {
            message.push('\n');
            message.push_str(&problem);
        }
        message
    })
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
