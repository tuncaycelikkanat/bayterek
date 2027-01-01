//! Reasons why an action was refused or failed.

use rustix::io::Errno;

use crate::protected::PathError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    Path(PathError),
    /// Another Bayterek process is working.
    Busy,
    /// The journal cannot be used, so nothing was moved.
    Journal(String),
    /// The files were moved, but the journal could not record the result.
    NotRecorded(String),
    /// The trash is not a normal directory of this user.
    TrashUnusable(String),
    /// The trash is on another filesystem.
    OtherFilesystem,
    /// The directory is not the one that was checked before.
    Changed,
    /// Another directory was moved and could not be put back.
    MovedWrongDirectory,
    /// There is no such action, or it did not move anything to the trash.
    NothingToRestore,
    AlreadyRestored,
    /// The directory is no longer in the trash.
    NotInTrash,
    /// Something exists at the original path.
    PathTaken,
    /// The process stopped before the move.
    Interrupted,
    /// The process stopped, and nothing shows whether the change happened.
    Unclear,
    /// The new name is empty, too long or not a plain name.
    BadName,
    /// A folder cannot move into itself.
    IntoItself,
    /// The new folder has contents by now.
    NotEmpty,
    /// Another filesystem is there or below it.
    Mounted,
    /// A copy does not fit on the disk.
    NoSpace,
    /// The user stopped it.
    Cancelled,
    /// Sockets, pipes and devices cannot be copied.
    SpecialFile,
    /// Folders are nested deeper than a copy can follow.
    TooDeep,
    Io(String),
}

impl Failure {
    /// A stable name for the journal.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Path(PathError::NotAllowed) => "not-allowed",
            Self::Path(PathError::Protected) => "protected",
            Self::Busy => "busy",
            Self::Journal(_) => "journal",
            Self::NotRecorded(_) => "not-recorded",
            Self::TrashUnusable(_) => "trash-unusable",
            Self::OtherFilesystem => "other-filesystem",
            Self::Changed => "changed",
            Self::MovedWrongDirectory => "moved-wrong-directory",
            Self::NothingToRestore => "nothing-to-restore",
            Self::AlreadyRestored => "already-restored",
            Self::NotInTrash => "not-in-trash",
            Self::PathTaken => "path-taken",
            Self::Interrupted => "interrupted",
            Self::Unclear => "unclear",
            Self::BadName => "bad-name",
            Self::IntoItself => "into-itself",
            Self::NotEmpty => "not-empty",
            Self::Mounted => "mounted",
            Self::NoSpace => "no-space",
            Self::Cancelled => "cancelled",
            Self::SpecialFile => "special-file",
            Self::TooDeep => "too-deep",
            Self::Io(_) => "io",
        }
    }

    pub fn detail(&self) -> &str {
        match self {
            Self::Journal(detail)
            | Self::NotRecorded(detail)
            | Self::TrashUnusable(detail)
            | Self::Io(detail) => detail,
            _ => "",
        }
    }

    /// The reverse of [`Self::code`] and [`Self::detail`].
    pub(crate) fn from_code(code: &str, detail: String) -> Self {
        match code {
            "not-allowed" => Self::Path(PathError::NotAllowed),
            "protected" => Self::Path(PathError::Protected),
            "busy" => Self::Busy,
            "journal" => Self::Journal(detail),
            "not-recorded" => Self::NotRecorded(detail),
            "trash-unusable" => Self::TrashUnusable(detail),
            "other-filesystem" => Self::OtherFilesystem,
            "changed" => Self::Changed,
            "moved-wrong-directory" => Self::MovedWrongDirectory,
            "nothing-to-restore" => Self::NothingToRestore,
            "already-restored" => Self::AlreadyRestored,
            "not-in-trash" => Self::NotInTrash,
            "path-taken" => Self::PathTaken,
            "interrupted" => Self::Interrupted,
            "unclear" => Self::Unclear,
            "bad-name" => Self::BadName,
            "into-itself" => Self::IntoItself,
            "not-empty" => Self::NotEmpty,
            "mounted" => Self::Mounted,
            "no-space" => Self::NoSpace,
            "cancelled" => Self::Cancelled,
            "special-file" => Self::SpecialFile,
            "too-deep" => Self::TooDeep,
            _ => Self::Io(detail),
        }
    }
}

impl From<PathError> for Failure {
    fn from(error: PathError) -> Self {
        Self::Path(error)
    }
}

impl From<Errno> for Failure {
    fn from(error: Errno) -> Self {
        Self::Io(error.to_string())
    }
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error.to_string())
    }
}

/// An entry or a folder on the way to it is not what it was.
pub(crate) fn gone(error: Errno) -> Failure {
    match error {
        Errno::NOENT | Errno::NOTDIR | Errno::LOOP => Failure::Changed,
        error => error.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_journal_keeps_every_reason() {
        // The compiler checks that `code` names all, but not that `from_code` does.
        let source = include_str!("failure.rs");
        let codes = source
            .lines()
            .filter_map(|line| line.trim().strip_prefix("Self::")?.split_once(" => \""))
            .filter_map(|(_, code)| code.strip_suffix("\","));
        let mut count = 0;
        for code in codes {
            let failure = Failure::from_code(code, "detail".to_owned());
            assert_eq!(failure.code(), code);
            count += 1;
        }
        assert!(count > 20);
    }
}
