//! Data for the page. It has codes instead of text, the page translates them.

use bayterek_app::{App, AppError, Problem, Scan, Source};
use bayterek_core::{Confidence, Evidence, KnownWriter, Leftover, ScanError, SkipReason, Usage};
use bayterek_providers::ProviderError;
use bayterek_safety::{Action, ActionKind, ActionState, Failure};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanView {
    pub scan: u32,
    /// The position is the number that `trash` expects.
    pub leftovers: Vec<LeftoverView>,
    pub skipped: Vec<SkippedView>,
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
pub struct SkippedView {
    source: &'static str,
    name: String,
    reason: &'static str,
}

#[derive(Debug, Serialize)]
pub struct ProblemView {
    source: &'static str,
    code: &'static str,
    /// The command or path that has the problem.
    subject: String,
    detail: String,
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

impl ScanView {
    pub fn new(number: u32, app: &App, scan: &Scan) -> Self {
        let mut leftovers = Vec::new();
        let mut skipped = Vec::new();
        for (source, result) in &scan.results {
            let source = source_code(*source);
            leftovers.extend(
                result
                    .leftovers
                    .iter()
                    .map(|leftover| LeftoverView::new(source, app, leftover)),
            );
            skipped.extend(result.skipped.iter().map(|item| SkippedView {
                source,
                name: item.name.to_string_lossy().into_owned(),
                reason: skip_code(item.reason),
            }));
        }
        Self {
            scan: number,
            leftovers,
            skipped,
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

impl ActionView {
    pub fn new(action: &Action) -> Self {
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
            path: action.path.to_string_lossy().into_owned(),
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
        SkipReason::ProgramExists => "program-exists",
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
            SkipReason::ProgramExists,
            SkipReason::ModifiedAfterRemoval,
            SkipReason::Unreadable,
        ]
        .map(|reason| format!("skip.{}", skip_code(reason)));
        let others = [
            "error.stale-scan",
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
