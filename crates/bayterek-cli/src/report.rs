//! User-facing text for scan results. Keep all of it here for translation.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fmt::Write;
use std::path::Path;

use bayterek_app::{AppError, Problem, Source};
use bayterek_core::{
    Confidence, Contents, Evidence, KnownWriter, Leftover, ScanError, ScanResult, SkipReason,
};
use bayterek_providers::ProviderError;
use bayterek_safety::{Action, ActionKind, ActionState, Change, ChangeKind, Failure, PathError};

fn source_name(source: Source) -> &'static str {
    match source {
        Source::Flatpak => "Flatpak",
        Source::Pacman => "pacman",
    }
}

pub fn problem((source, problem): &(Source, Problem)) -> String {
    let reason = match problem {
        Problem::Provider(error) => provider_error(error),
        Problem::Scan(error) => scan_error(error),
        Problem::FlatpakNeeded => {
            "the Flatpak list is needed to rule out apps that are still installed".to_owned()
        }
    };
    format!("{} scan is incomplete: {reason}", source_name(*source))
}

pub fn app_error(error: &AppError) -> String {
    match error {
        AppError::Home(detail) => format!("could not open the home directory: {}", escape(detail)),
        AppError::TrashLocation => "a trash outside ~/.local/share is not supported".to_owned(),
        AppError::NotListed(problems) => {
            let mut text = "'bayterek scan' does not list this path as a leftover".to_owned();
            for item in problems {
                text.push('\n');
                text.push_str(&problem(item));
            }
            text
        }
        AppError::Incomplete => {
            "some of its contents could not be checked, so it was not moved".to_owned()
        }
        AppError::Failure(reason) => failure(reason),
    }
}

pub fn scan_results(results: &[(Source, ScanResult)]) -> String {
    let mut sections: Vec<_> = results
        .iter()
        .map(|(source, result)| section(*source, result))
        .collect();
    if results
        .iter()
        .any(|(_, result)| !result.leftovers.is_empty())
    {
        sections
            .push("Nothing was changed. A leftover can still contain files you want.\n".to_owned());
    }
    sections.join("\n")
}

fn section(source: Source, result: &ScanResult) -> String {
    let mut text = String::new();
    let source = source_name(source);
    if result.leftovers.is_empty() {
        let _ = writeln!(text, "No {source} leftovers found.");
    } else {
        let _ = writeln!(text, "{source} leftovers:");
        for leftover in &result.leftovers {
            push_leftover(&mut text, leftover);
        }
    }

    let mut skipped: BTreeMap<SkipReason, Vec<String>> = BTreeMap::new();
    for item in &result.skipped {
        skipped
            .entry(item.reason)
            .or_default()
            .push(printable(&item.name));
    }
    if !skipped.is_empty() {
        text.push_str("\nNot listed as leftovers:\n");
    }
    for (reason, names) in skipped {
        let _ = writeln!(text, "  {} ({}):", skip_reason(reason), names.len());
        for name in names {
            let _ = writeln!(text, "    {name}");
        }
    }
    text
}

fn push_leftover(text: &mut String, leftover: &Leftover) {
    let contents = &leftover.contents;
    let at_least = if contents.incomplete { "at least " } else { "" };
    let _ = writeln!(text, "\n  {}", printable(leftover.path.as_os_str()));
    let _ = writeln!(
        text,
        "    Size:       {at_least}{}",
        size(contents.total_bytes())
    );
    let _ = writeln!(text, "    Contents:   {}", content_kinds(contents));
    let _ = writeln!(
        text,
        "    Confidence: {}",
        match leftover.evidence.confidence() {
            Confidence::High => "high",
            Confidence::Guess => "guess",
        }
    );
    let _ = writeln!(
        text,
        "    Reason:     {}",
        match &leftover.evidence {
            Evidence::FlatpakLaunchedButNotInstalled =>
                "the app was launched before, but is not installed now".to_owned(),
            Evidence::PacmanRemovedSameName { package } =>
                format!("pacman removed the package '{package}', which has the same name"),
            Evidence::PacmanRemovedSimilarName { package } =>
                format!("pacman removed the package '{package}', which has a similar name"),
        }
    );
    if contents.user_data.files > 0 {
        text.push_str("    Warning:    may contain saves, profiles or keys\n");
    }
    if contents.incomplete {
        text.push_str("    Warning:    some of the contents could not be read\n");
    }
}

fn content_kinds(contents: &Contents) -> String {
    let kinds: Vec<_> = [
        ("cache", contents.cache),
        ("settings (may include profiles)", contents.config),
        ("user data", contents.user_data),
    ]
    .into_iter()
    .filter(|(_, usage)| usage.files > 0)
    .map(|(name, usage)| format!("{name} {}", size(usage.bytes)))
    .collect();
    if kinds.is_empty() {
        "no files".to_owned()
    } else {
        kinds.join(", ")
    }
}

fn skip_reason(reason: SkipReason) -> &'static str {
    match reason {
        SkipReason::Installed => "Installed",
        SkipReason::CreatedBy(KnownWriter::PlasmaBrowserIntegration) => {
            "Created by KDE's plasma-browser-integration, not by the app"
        }
        SkipReason::NoEvidence => "Unclear, no evidence of a removed app",
        SkipReason::VariantInstalled => "Another variant or a replacement is installed",
        SkipReason::RelatedInstalled => "A related package is installed",
        SkipReason::ProgramExists => "May belong to a program outside pacman",
        SkipReason::InUse => "A command or a menu entry uses something in it",
        SkipReason::ModifiedAfterRemoval => "Changed or made after the package was removed",
        SkipReason::Unreadable => "Could not be read",
    }
}

fn provider_error(error: &ProviderError) -> String {
    let reason = match error {
        ProviderError::CommandNotFound { command } => format!("'{command}' was not found"),
        ProviderError::CommandFailed { command, detail } => {
            format!("'{command}' reported a problem: {}", escape(detail))
        }
        ProviderError::UnexpectedOutput { command, line } => {
            format!("'{command}' printed an unexpected line: '{}'", escape(line))
        }
        ProviderError::FileUnreadable { path, detail } => {
            format!("could not read {}: {detail}", printable(path.as_os_str()))
        }
    };
    format!("cannot tell which programs are installed or removed: {reason}")
}

fn scan_error(error: &ScanError) -> String {
    match error {
        ScanError::NotADirectory(path) => format!(
            "{} is not a real directory; symbolic links are not followed",
            printable(path.as_os_str())
        ),
        ScanError::Io(path, error) => {
            format!("could not read {}: {error}", printable(path.as_os_str()))
        }
    }
}

pub fn trash_summary(leftover: &Leftover) -> String {
    let mut text = "This will be moved to the trash:\n".to_owned();
    push_leftover(&mut text, leftover);
    text.push_str("\nIt can be moved back until the trash is emptied.\n");
    text
}

pub fn trashed(id: i64) -> String {
    format!("Moved to the trash. To undo: bayterek restore {id}\n")
}

pub fn restored(path: &Path) -> String {
    format!("Restored {}\n", printable(path.as_os_str()))
}

pub fn history(actions: &[Action], changes: &[Change]) -> String {
    if actions.is_empty() && changes.is_empty() {
        return "Nothing was moved yet.\n".to_owned();
    }
    let mut text = String::new();
    for action in actions {
        let kind = match action.kind {
            ActionKind::Trash => "trash".to_owned(),
            ActionKind::Restore(source) => format!("restore {source}"),
        };
        let state = state(&action.state, action.restored, "restored");
        let _ = writeln!(
            text,
            "{}  {}  {kind}  {}\n    {state}",
            action.id,
            escape(&action.time),
            printable(action.path.as_os_str())
        );
    }
    if !changes.is_empty() {
        if !actions.is_empty() {
            text.push('\n');
        }
        text.push_str("Changes in the file browser. Only the desktop interface can undo them:\n");
    }
    for change in changes {
        let kind = match &change.kind {
            ChangeKind::Create => "new folder",
            ChangeKind::Move(_) => "move",
            ChangeKind::Copy(_) => "copy",
            ChangeKind::Trash => "trash",
            ChangeKind::Restore => "restore",
        };
        let undo = if change.undoes.is_some() {
            "undo: "
        } else {
            ""
        };
        let to = match &change.kind {
            ChangeKind::Move(to) | ChangeKind::Copy(to) => {
                format!(" -> {}", printable(to.as_os_str()))
            }
            _ => String::new(),
        };
        let _ = writeln!(
            text,
            "{}  {undo}{kind}  {}{to}\n    {}",
            escape(&change.time),
            printable(change.path.as_os_str()),
            state(&change.state, change.undone, "undone")
        );
    }
    text
}

/// `word` says how a later action took it back.
fn state(state: &ActionState, undone: bool, word: &str) -> String {
    match state {
        ActionState::Pending => "not finished".to_owned(),
        ActionState::Done if undone => format!("done, {word} later"),
        ActionState::Done => "done".to_owned(),
        ActionState::Failed(reason) => format!("failed: {}", failure(reason)),
    }
}

fn failure(failure: &Failure) -> String {
    let text = match failure {
        Failure::Path(PathError::NotAllowed) => "this location is never moved",
        Failure::Path(PathError::Protected) => "this place is protected",
        Failure::Busy => "another bayterek process is working",
        Failure::Unclear => "it was interrupted, and it is not clear whether it happened",
        Failure::BadName => "this name cannot be used",
        Failure::IntoItself => "a folder cannot move into itself",
        Failure::NotEmpty => "the folder is not empty any more",
        Failure::Mounted => "another disk or a network folder is there",
        Failure::NoSpace => "there is not enough space on the disk",
        Failure::Cancelled => "it was stopped",
        Failure::TooDeep => "the folders are nested too deeply",
        Failure::SpecialFile => "sockets, pipes and devices cannot be copied",
        Failure::Journal(_) => "the history cannot be used, so nothing was changed",
        Failure::NotRecorded(_) => {
            "it was done, but the result could not be recorded; \
             see 'bayterek history'"
        }
        Failure::TrashUnusable(_) => "the trash cannot be used",
        Failure::OtherFilesystem => "the target is on another filesystem",
        Failure::Changed => "something changed since it was checked",
        Failure::MovedWrongDirectory => {
            "it was replaced during the move, so the replacement was moved; \
             look in the trash or in the target folder"
        }
        Failure::NothingToRestore => "no trashed leftover has this number",
        Failure::AlreadyRestored => "it was already restored",
        Failure::NotInTrash => "it is no longer in the trash",
        Failure::PathTaken => "something with this name is already there; nothing was overwritten",
        Failure::Interrupted => "it was interrupted and did not happen",
        Failure::Io(_) => "it could not be done",
    };
    match failure.detail() {
        "" => text.to_owned(),
        detail => format!("{text}: {}", escape(detail)),
    }
}

fn printable(name: &OsStr) -> String {
    escape(&name.to_string_lossy())
}

/// Escapes control characters and invisible ones that change the direction or
/// the look of text, so that a file name cannot mislead.
fn escape(text: &str) -> String {
    text.chars().fold(String::new(), |mut escaped, c| {
        if c.is_control() || is_invisible(c) {
            escaped.extend(c.escape_default());
        } else {
            escaped.push(c);
        }
        escaped
    })
}

fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{ad}'
            | '\u{34f}'
            | '\u{61c}'
            | '\u{115f}'..='\u{1160}'
            | '\u{180b}'..='\u{180f}'
            | '\u{200b}'..='\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}'
            | '\u{2800}'
            | '\u{3164}'
            | '\u{feff}'
            | '\u{ffa0}'
            | '\u{fff0}'..='\u{fffb}'
            | '\u{e0000}'..='\u{e0fff}'
    )
}

fn size(bytes: u64) -> String {
    const UNITS: [&str; 4] = ["KiB", "MiB", "GiB", "TiB"];
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let mut value = bytes as f64 / 1024.0;
    let mut unit = 0;
    // 1023.95 would be rounded to "1024.0".
    while value >= 1023.95 && unit + 1 < UNITS.len() {
        value /= 1024.0;
        unit += 1;
    }
    format!("{value:.1} {}", UNITS[unit])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_sizes() {
        for (bytes, expected) in [
            (0, "0 B"),
            (1023, "1023 B"),
            (1024, "1.0 KiB"),
            (1024 * 1024 - 1, "1.0 MiB"),
            (1536 * 1024 * 1024, "1.5 GiB"),
        ] {
            assert_eq!(size(bytes), expected);
        }
    }

    #[test]
    fn escapes_only_misleading_characters() {
        assert_eq!(escape("çöp\u{1b}[2J\n"), "çöp\\u{1b}[2J\\n");
        assert_eq!(escape("a\u{202e}b 日本 é"), "a\\u{202e}b 日本 é");
        assert_eq!(escape("a\u{3164}\u{e0061}"), "a\\u{3164}\\u{e0061}");
    }
}
