//! Data for the page. It has codes instead of text, the page translates them.

use std::ffi::{OsStr, OsString};
use std::fmt::Write as _;
use std::io::ErrorKind;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use bayterek_app::{App, AppError, OpenError, Problem, Scan, Source};
use bayterek_core::{
    Confidence, Entry, EntryKind, Evidence, FileEvidence, Folder, KnownWriter, Leftover, Origin,
    ScanError, Size, SkipReason, Usage, names_below,
};
use bayterek_providers::ProviderError;
use bayterek_safety::{Action, ActionKind, ActionState, Change, ChangeKind, Failure};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanView {
    pub scan: u32,
    /// The position is the number that `trash` expects.
    pub leftovers: Vec<LeftoverView>,
    /// Every directory in the scanned places, for information only.
    pub folders: Vec<FolderView>,
    pub problems: Vec<ProblemView>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeftoverView {
    source: &'static str,
    path: String,
    name: String,
    bytes: u64,
    cache: UsageView,
    config: UsageView,
    user_data: UsageView,
    incomplete: bool,
    confidence: &'static str,
    evidence: &'static str,
    package: Option<String>,
    /// Why this item cannot be moved, if that is already known.
    pub blocked: Option<ErrorView>,
}

#[derive(Debug, Serialize)]
pub struct UsageView {
    bytes: u64,
    files: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderView {
    path: String,
    name: String,
    /// The directory that holds it, with `~` for the home directory.
    place: String,
    /// Directories of the same program have the same group.
    group: String,
    pub origin: &'static str,
    /// The package or app that the origin names.
    package: Option<String>,
    /// False if the names are only similar.
    same_name: bool,
    /// Seconds since the epoch.
    removed_at: Option<u64>,
    /// Why it is not a leftover, if that was checked.
    skipped: Option<&'static str>,
    /// Position in `leftovers`, if it is one.
    pub leftover: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct ProblemView {
    source: &'static str,
    code: &'static str,
    /// The command or path that has the problem.
    subject: String,
    detail: String,
}

/// A shortcut of the file browser.
#[derive(Debug, Serialize)]
pub struct PlaceView {
    /// What it is for, like `DOWNLOAD`.
    pub kind: String,
    /// The names that lead to it from the home directory.
    pub folder: Vec<String>,
}

/// One folder of the file browser.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListingView {
    pub listing: u32,
    /// The names that lead to it from the home directory.
    pub folder: Vec<String>,
    /// The position is the number that the commands expect.
    pub entries: Vec<EntryView>,
    pub can_back: bool,
    pub can_forward: bool,
}

#[derive(Debug, Serialize)]
pub struct EntryView {
    pub name: String,
    kind: &'static str,
    /// Bytes of a file or entries of a folder, if they are known.
    size: Option<u64>,
    /// Seconds since the epoch.
    modified: Option<i64>,
    /// The permission bits.
    mode: Option<u32>,
    /// Where a symbolic link leads to.
    target: Option<String>,
    /// It must stay where it is.
    locked: bool,
}

#[derive(Debug, Serialize)]
pub struct ErrorView {
    pub code: &'static str,
    detail: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionView {
    id: i64,
    time: String,
    /// The trash action that this one restored.
    restores: Option<i64>,
    path: String,
    state: &'static str,
    pub code: &'static str,
    detail: String,
    restored: bool,
    pub can_restore: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SizeView {
    bytes: u64,
    files: u64,
    folders: u64,
    /// The real numbers are higher.
    is_incomplete: bool,
}

impl From<Size> for SizeView {
    fn from(size: Size) -> Self {
        Self {
            bytes: size.bytes,
            files: size.files,
            folders: size.folders,
            is_incomplete: size.is_incomplete,
        }
    }
}

/// The result of a change in the file browser.
#[derive(Debug, Serialize)]
pub struct ChangedView {
    pub id: i64,
    /// The name of the entry after the change.
    pub name: String,
    /// The names that lead to its folder, if the page cannot know them.
    folder: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeView {
    id: i64,
    time: String,
    kind: &'static str,
    path: String,
    /// Where a moved entry went.
    destination: Option<String>,
    /// The change that this one took back.
    undoes: Option<i64>,
    state: &'static str,
    pub code: &'static str,
    detail: String,
    undone: bool,
    pub can_undo: bool,
}

impl ScanView {
    pub fn new(number: u32, app: &App, scan: &Scan) -> Self {
        let mut leftovers = Vec::new();
        let mut folders = Vec::new();
        for (source, result) in &scan.results {
            let source = source_code(*source);
            let first = leftovers.len();
            folders.extend(result.folders.iter().map(|folder| {
                let position = result.leftovers.iter().position(|l| l.path == folder.path);
                FolderView::new(
                    source,
                    app.home(),
                    folder,
                    position.map(|index| first + index),
                )
            }));
            leftovers.extend(
                result
                    .leftovers
                    .iter()
                    .map(|leftover| LeftoverView::new(source, app, leftover)),
            );
        }
        Self {
            scan: number,
            leftovers,
            folders,
            problems: scan.problems.iter().map(ProblemView::new).collect(),
        }
    }
}

impl LeftoverView {
    fn new(source: &'static str, app: &App, leftover: &Leftover) -> Self {
        let contents = &leftover.contents;
        let (evidence, package) = match &leftover.evidence {
            Evidence::FlatpakLaunchedButNotInstalled => ("flatpak-launched", None),
            Evidence::PacmanRemovedSameName { package } => ("pacman-same-name", Some(package)),
            Evidence::PacmanRemovedSimilarName { package } => {
                ("pacman-similar-name", Some(package))
            }
        };
        let name = leftover.path.file_name().unwrap_or_default();
        Self {
            source,
            path: leftover.path.to_string_lossy().into_owned(),
            name: name.to_string_lossy().into_owned(),
            bytes: contents.total_bytes(),
            cache: contents.cache.into(),
            config: contents.config.into(),
            user_data: contents.user_data.into(),
            incomplete: contents.incomplete,
            confidence: match leftover.evidence.confidence() {
                Confidence::High => "high",
                Confidence::Guess => "guess",
            },
            evidence,
            package: package.cloned(),
            blocked: app.check(leftover).err().map(ErrorView::from),
        }
    }
}

impl FolderView {
    fn new(source: &'static str, home: &Path, folder: &Folder, leftover: Option<usize>) -> Self {
        let known;
        let (origin, package, same_name, removed_at) = match &folder.origin {
            Origin::Installed { package, same_name } => {
                let code = if source == "flatpak" {
                    "app"
                } else {
                    "installed"
                };
                (code, Some(package), *same_name, None)
            }
            Origin::InstalledFile { package, evidence } => {
                let code = match evidence {
                    FileEvidence::Menu => "installed-menu",
                    FileEvidence::Program => "installed-program",
                    FileEvidence::Data => "installed-data",
                };
                (code, Some(package), false, None)
            }
            Origin::Shortcut => ("shortcut", None, false, None),
            Origin::Program => ("program", None, false, None),
            Origin::Removed {
                package,
                same_name,
                time,
            } => ("removed", Some(package), *same_name, seconds(*time)),
            Origin::NotInstalled { app } => ("not-installed", Some(app), true, None),
            Origin::CreatedBy(KnownWriter::PlasmaBrowserIntegration) => {
                ("plasma", None, false, None)
            }
            Origin::KnownProgram { program } => {
                known = (*program).to_owned();
                ("known", Some(&known), false, None)
            }
            Origin::Available { package } => ("available", Some(package), false, None),
            Origin::Shared => ("shared", None, true, None),
            Origin::Bayterek => ("bayterek", None, true, None),
            Origin::Unknown => ("unknown", None, false, None),
        };
        let parent = folder.path.parent().unwrap_or(&folder.path);
        Self {
            path: short_path(home, &folder.path),
            name: folder
                .path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            place: match parent.strip_prefix(home) {
                Ok(place) => format!("~/{}", place.display()),
                Err(_) => parent.display().to_string(),
            },
            group: folder.group.clone(),
            origin,
            package: package.cloned(),
            same_name,
            removed_at,
            skipped: folder.skipped.map(skip_code),
            leftover,
        }
    }
}

fn seconds(time: SystemTime) -> Option<u64> {
    Some(time.duration_since(UNIX_EPOCH).ok()?.as_secs())
}

impl From<Usage> for UsageView {
    fn from(usage: Usage) -> Self {
        Self {
            bytes: usage.bytes,
            files: usage.files,
        }
    }
}

impl ProblemView {
    fn new((source, problem): &(Source, Problem)) -> Self {
        let (code, subject, detail) = match problem {
            Problem::Provider(error) => match error {
                ProviderError::CommandNotFound { command } => {
                    ("command-not-found", command.clone(), String::new())
                }
                ProviderError::CommandFailed { command, detail } => {
                    ("command-failed", command.clone(), detail.clone())
                }
                ProviderError::UnexpectedOutput { command, line } => {
                    ("unexpected-output", command.clone(), line.clone())
                }
                ProviderError::FileUnreadable { path, detail } => (
                    "unreadable",
                    path.to_string_lossy().into_owned(),
                    detail.clone(),
                ),
            },
            Problem::Scan(ScanError::NotADirectory(path)) => (
                "not-a-directory",
                path.to_string_lossy().into_owned(),
                String::new(),
            ),
            Problem::Scan(ScanError::Io(path, error)) => (
                "unreadable",
                path.to_string_lossy().into_owned(),
                error.to_string(),
            ),
            Problem::FlatpakNeeded => ("flatpak-needed", String::new(), String::new()),
        };
        Self {
            source: source_code(*source),
            code,
            subject,
            detail,
        }
    }
}

impl ErrorView {
    pub fn new(code: &'static str) -> Self {
        Self {
            code,
            detail: String::new(),
        }
    }
}

impl From<OpenError> for ErrorView {
    fn from(error: OpenError) -> Self {
        let (code, detail) = match error {
            OpenError::NotAFile => ("not-a-file", String::new()),
            OpenError::Changed => ("file-changed", String::new()),
            OpenError::Program => ("program", String::new()),
            OpenError::NoHandler(kind) => ("no-handler", kind),
            OpenError::Launcher(detail) => ("launcher", detail),
            OpenError::Io(detail) => ("not-readable", detail),
        };
        Self { code, detail }
    }
}

/// For a folder of the file browser.
impl From<ScanError> for ErrorView {
    fn from(error: ScanError) -> Self {
        match error {
            ScanError::NotADirectory(_) => Self::new("not-a-folder"),
            ScanError::Io(_, error) if error.kind() == ErrorKind::NotFound => {
                Self::new("folder-gone")
            }
            ScanError::Io(_, error) => Self {
                code: "folder",
                detail: error.to_string(),
            },
        }
    }
}

impl From<AppError> for ErrorView {
    fn from(error: AppError) -> Self {
        match error {
            AppError::Home(detail) => Self {
                code: "home",
                detail,
            },
            AppError::TrashLocation => Self::new("trash-location"),
            AppError::NotListed(_) => Self::new("not-listed"),
            AppError::Incomplete => Self::new("incomplete"),
            AppError::Failure(failure) => Self {
                code: failure.code(),
                detail: failure.detail().to_owned(),
            },
        }
    }
}

/// The path with `~` for the home directory.
fn short_path(home: &Path, path: &Path) -> String {
    match path.strip_prefix(home) {
        Ok(relative) => format!("~/{}", text(relative.as_os_str())),
        Err(_) => text(path.as_os_str()),
    }
}

/// Shows bytes that are not text as `\xFF`, so that two names never look the
/// same because of them.
pub fn text(name: &OsStr) -> String {
    let mut text = String::new();
    for chunk in name.as_bytes().utf8_chunks() {
        text.push_str(chunk.valid());
        for byte in chunk.invalid() {
            let _ = write!(text, "\\x{byte:02X}");
        }
    }
    text
}

impl ListingView {
    pub fn new(listing: u32, folder: &[OsString], entries: &[Entry], locked: &[bool]) -> Self {
        Self {
            listing,
            folder: folder.iter().map(|name| text(name)).collect(),
            entries: entries
                .iter()
                .zip(locked)
                .map(|(entry, &locked)| EntryView::new(entry, locked))
                .collect(),
            can_back: false,
            can_forward: false,
        }
    }
}

impl EntryView {
    fn new(entry: &Entry, locked: bool) -> Self {
        let mut target = None;
        let (kind, size) = match &entry.kind {
            EntryKind::Folder(count) => ("folder", *count),
            EntryKind::File(bytes) => ("file", Some(*bytes)),
            EntryKind::Link(path) => {
                target = Some(text(path));
                ("link", None)
            }
            EntryKind::Mount => ("mount", None),
            EntryKind::Other => ("other", None),
        };
        Self {
            name: text(&entry.name),
            kind,
            size,
            modified: entry.identity.map(|identity| identity.modified.0),
            mode: entry.mode,
            target,
            locked,
        }
    }
}

/// What a change of several entries did.
#[derive(Debug, Default, Serialize)]
pub struct ChangesView {
    pub done: Vec<ChangedView>,
    pub failed: Vec<FailedView>,
}

#[derive(Debug, Serialize)]
pub struct FailedView {
    /// Which of the entries it was.
    pub position: usize,
    pub name: String,
    pub error: ErrorView,
}

impl FailedView {
    pub fn new(position: usize, name: impl AsRef<OsStr>, error: impl Into<ErrorView>) -> Self {
        Self {
            position,
            name: text(name.as_ref()),
            error: error.into(),
        }
    }
}

impl ChangedView {
    pub fn new(id: i64, name: impl AsRef<OsStr>) -> Self {
        Self {
            id,
            name: text(name.as_ref()),
            folder: None,
        }
    }

    pub fn of(home: &Path, change: &Change) -> Self {
        let path = match &change.kind {
            ChangeKind::Move(destination) | ChangeKind::Copy(destination) => destination,
            _ => &change.path,
        };
        // What is in the trash is in no folder that the page could show.
        let is_here = change.kind != ChangeKind::Trash;
        let folder = path.parent().filter(|_| is_here);
        let folder = folder.and_then(|folder| names_below(home, folder));
        Self {
            folder: folder.map(|names| names.iter().map(|name| text(name)).collect()),
            ..Self::new(change.id, path.file_name().unwrap_or_default())
        }
    }
}

impl ChangeView {
    pub fn new(home: &Path, change: &Change) -> Self {
        let (state, code, detail) = state_text(&change.state);
        let (kind, destination) = match &change.kind {
            ChangeKind::Create => ("create", None),
            ChangeKind::Move(to) if to.parent() == change.path.parent() => ("rename", Some(to)),
            ChangeKind::Move(to) => ("move", Some(to)),
            ChangeKind::Copy(to) => ("copy", Some(to)),
            ChangeKind::Trash => ("discard", None),
            ChangeKind::Restore => ("bring-back", None),
        };
        Self {
            id: change.id,
            time: change.time.clone(),
            kind,
            path: short_path(home, &change.path),
            destination: destination.map(|to| short_path(home, to)),
            undoes: change.undoes,
            state,
            code,
            detail,
            undone: change.undone,
            can_undo: change.can_undo(),
        }
    }
}

fn state_text(state: &ActionState) -> (&'static str, &'static str, String) {
    match state {
        ActionState::Pending => ("pending", "", String::new()),
        ActionState::Done => ("done", "", String::new()),
        ActionState::Failed(failure) => ("failed", failure.code(), failure.detail().to_owned()),
    }
}

impl ActionView {
    pub fn new(home: &Path, action: &Action) -> Self {
        let failure: Option<&Failure> = match &action.state {
            ActionState::Failed(failure) => Some(failure),
            _ => None,
        };
        let done = action.state == ActionState::Done;
        Self {
            id: action.id,
            time: action.time.clone(),
            restores: match action.kind {
                ActionKind::Trash => None,
                ActionKind::Restore(id) => Some(id),
            },
            path: short_path(home, &action.path),
            state: match action.state {
                ActionState::Pending => "pending",
                ActionState::Done => "done",
                ActionState::Failed(_) => "failed",
            },
            code: failure.map_or("", Failure::code),
            detail: failure.map_or("", Failure::detail).to_owned(),
            restored: action.restored,
            can_restore: done && !action.restored && action.kind == ActionKind::Trash,
        }
    }
}

fn source_code(source: Source) -> &'static str {
    match source {
        Source::Flatpak => "flatpak",
        Source::Pacman => "pacman",
    }
}

fn skip_code(reason: SkipReason) -> &'static str {
    match reason {
        SkipReason::Installed => "installed",
        SkipReason::CreatedBy(KnownWriter::PlasmaBrowserIntegration) => "created-by-plasma",
        SkipReason::NoEvidence => "no-evidence",
        SkipReason::VariantInstalled => "variant-installed",
        SkipReason::RelatedInstalled => "related-installed",
        SkipReason::ProgramExists => "program-exists",
        SkipReason::InUse => "in-use",
        SkipReason::ModifiedAfterRemoval => "modified-after-removal",
        SkipReason::Unreadable => "unreadable",
    }
}

#[cfg(test)]
mod tests {
    use bayterek_safety::PathError;

    use super::*;

    /// The page shows unknown codes as they are, so every code needs a text.
    /// TypeScript checks that both languages have the same keys.
    #[test]
    fn every_code_has_a_text() {
        let texts = include_str!("../frontend/src/i18n.ts");
        let text = String::new;
        let failures = [
            Failure::Path(PathError::NotAllowed),
            Failure::Path(PathError::Protected),
            Failure::Busy,
            Failure::Journal(text()),
            Failure::NotRecorded(text()),
            Failure::TrashUnusable(text()),
            Failure::OtherFilesystem,
            Failure::Changed,
            Failure::MovedWrongDirectory,
            Failure::NothingToRestore,
            Failure::AlreadyRestored,
            Failure::NotInTrash,
            Failure::PathTaken,
            Failure::Interrupted,
            Failure::Unclear,
            Failure::BadName,
            Failure::IntoItself,
            Failure::NotEmpty,
            Failure::Mounted,
            Failure::NoSpace,
            Failure::Cancelled,
            Failure::SpecialFile,
            Failure::TooDeep,
            Failure::Io(text()),
        ]
        .map(AppError::Failure);
        let errors = failures
            .into_iter()
            .chain([
                AppError::Home(text()),
                AppError::TrashLocation,
                AppError::NotListed(Vec::new()),
                AppError::Incomplete,
            ])
            .map(|error| format!("error.{}", ErrorView::from(error).code));
        let skipped = [
            SkipReason::Installed,
            SkipReason::CreatedBy(KnownWriter::PlasmaBrowserIntegration),
            SkipReason::NoEvidence,
            SkipReason::VariantInstalled,
            SkipReason::RelatedInstalled,
            SkipReason::ProgramExists,
            SkipReason::InUse,
            SkipReason::ModifiedAfterRemoval,
            SkipReason::Unreadable,
        ]
        .map(|reason| format!("skip.{}", skip_code(reason)));
        let others = [
            "error.stale-scan",
            "error.stale-listing",
            "error.not-a-folder",
            "error.folder",
            "error.folder-gone",
            "error.mount",
            "error.no-visit",
            "error.superseded",
            "error.stopped",
            "error.not-a-file",
            "error.file-changed",
            "error.not-readable",
            "error.program",
            "error.no-handler",
            "error.launcher",
            "error.not-text",
            "error.no-picture",
            "error.nothing-cut",
            "history.create",
            "history.rename",
            "history.move",
            "history.copy",
            "history.discard",
            "history.bring-back",
            "origin.app",
            "origin.installed",
            "origin.installed.similar",
            "origin.installed-menu",
            "origin.installed-program",
            "origin.installed-data",
            "origin.shortcut",
            "origin.removed.similar",
            "origin.program",
            "origin.removed",
            "origin.not-installed",
            "origin.plasma",
            "origin.known",
            "origin.available",
            "origin.shared",
            "origin.bayterek",
            "origin.unknown",
            "evidence.flatpak-launched",
            "evidence.pacman-same-name",
            "evidence.pacman-similar-name",
            "problem.command-not-found",
            "problem.command-failed",
            "problem.unexpected-output",
            "problem.unreadable",
            "problem.not-a-directory",
            "problem.flatpak-needed",
        ]
        .map(str::to_owned);
        for key in errors.chain(skipped).chain(others) {
            assert_eq!(texts.matches(&format!("\"{key}\":")).count(), 2, "{key}");
        }
    }
}
