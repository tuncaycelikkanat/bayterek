//! Records what the file browser did, in a table of its own.
//!
//! The table for leftovers stays as it is, so older versions can still read it.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::types::Type;
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::directory::Mark;
use crate::failure::Failure;
use crate::journal::ActionState;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now', 'localtime')),
    kind TEXT NOT NULL CHECK (kind IN ('create', 'move', 'copy', 'trash', 'restore')),
    path BLOB NOT NULL,
    destination BLOB,
    inode INTEGER NOT NULL,
    type INTEGER NOT NULL,
    born INTEGER NOT NULL,
    finished INTEGER NOT NULL DEFAULT 0,
    trash_name BLOB,
    source INTEGER REFERENCES changes (id),
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done', 'failed')),
    code TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    CHECK ((kind IN ('move', 'copy')) = (destination IS NOT NULL))
) STRICT;
";
/// Every listed change looks for the one that took it back.
const INDEX: &str =
    "CREATE INDEX IF NOT EXISTS changes_source ON changes (source) WHERE source IS NOT NULL";
const COLUMNS: &str = "id, time, kind, path, destination, inode, trash_name, source, state, code, \
    detail, EXISTS (SELECT 1 FROM changes u WHERE u.source = c.id AND u.state = 'done'), \
    type, born, finished";

/// Makes the table if it is missing. Development versions had tables that do not
/// know copies, what identifies an entry, or when a copy was complete. Those get
/// a new one.
pub(crate) fn prepare(connection: &Connection) -> Result<(), Failure> {
    let find = "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'changes'";
    let old: Option<String> = connection
        .query_row(find, [], |row| row.get(0))
        .optional()?;
    let Some(old) = old.filter(|sql| !sql.contains("finished")) else {
        connection.execute_batch(SCHEMA)?;
        connection.execute_batch(INDEX)?;
        return Ok(());
    };
    connection.execute_batch("ALTER TABLE changes RENAME TO old_changes")?;
    connection.execute_batch(SCHEMA)?;
    // Without these, an entry never looks like the right one, so undo refuses.
    let marks = if old.contains("born") {
        "type, born"
    } else {
        "0, 0"
    };
    connection.execute_batch(&format!(
        "INSERT INTO changes (id, time, kind, path, destination, inode, type, born, \
         trash_name, source, state, code, detail) \
         SELECT id, time, kind, path, destination, inode, {marks}, \
         trash_name, source, state, code, detail FROM old_changes ORDER BY id; \
         DROP TABLE old_changes;"
    ))?;
    connection.execute_batch(INDEX)?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChangeKind {
    /// Made a new folder.
    Create,
    /// Moved or renamed an entry to this path.
    Move(PathBuf),
    /// Copied an entry to this path.
    Copy(PathBuf),
    /// Moved an entry to the trash.
    Trash,
    /// Moved an entry back from the trash.
    Restore,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub id: i64,
    /// Local time in ISO 8601 format.
    pub time: String,
    pub kind: ChangeKind,
    /// Where the entry was, or is again after [`ChangeKind::Restore`]. For a
    /// copy, where the original is.
    pub path: PathBuf,
    /// The change that this one took back.
    pub undoes: Option<i64>,
    /// True if a later change took this one back.
    pub undone: bool,
    pub state: ActionState,
    /// Of the entry that moved, or of the new one. Its inode is 0 if it is not
    /// known yet.
    pub(crate) mark: Mark,
    /// When a copy was complete, in nanoseconds since 1970. 0 for all others.
    pub(crate) finished: i64,
    pub(crate) trash_name: Option<OsString>,
}

impl Change {
    pub fn can_undo(&self) -> bool {
        self.state == ActionState::Done && !self.undone && self.undoes.is_none()
    }
}

pub(crate) struct Changes<'a>(pub(crate) &'a Connection);

impl Changes<'_> {
    pub(crate) fn begin(
        &self,
        kind: &ChangeKind,
        path: &Path,
        mark: Mark,
        trash_name: Option<&OsStr>,
        undoes: Option<i64>,
    ) -> Result<Change, Failure> {
        let (kind, destination) = match kind {
            ChangeKind::Create => ("create", None),
            ChangeKind::Move(destination) => ("move", Some(destination)),
            ChangeKind::Copy(destination) => ("copy", Some(destination)),
            ChangeKind::Trash => ("trash", None),
            ChangeKind::Restore => ("restore", None),
        };
        self.0.execute(
            "INSERT INTO changes (kind, path, destination, inode, type, born, trash_name, source) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                kind,
                path.as_os_str().as_bytes(),
                destination.map(|path| path.as_os_str().as_bytes()),
                mark.inode.cast_signed(),
                mark.kind,
                mark.born,
                trash_name.map(OsStr::as_bytes),
                undoes
            ],
        )?;
        self.get(self.0.last_insert_rowid())?
            .ok_or_else(|| Failure::Journal("the new record is missing".to_owned()))
    }

    pub(crate) fn set_mark(&self, id: i64, mark: Mark) -> Result<(), Failure> {
        let sql = "UPDATE changes SET inode = ?, type = ?, born = ? WHERE id = ?";
        let inode = mark.inode.cast_signed();
        self.0
            .execute(sql, params![inode, mark.kind, mark.born, id])?;
        Ok(())
    }

    pub(crate) fn set_finished(&self, id: i64) -> Result<(), Failure> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH);
        let now = now.map_or(0, |time| i64::try_from(time.as_nanos()).unwrap_or(0));
        let sql = "UPDATE changes SET finished = ? WHERE id = ?";
        self.0.execute(sql, params![now, id])?;
        Ok(())
    }

    pub(crate) fn set_destination(&self, id: i64, path: &Path) -> Result<(), Failure> {
        let sql = "UPDATE changes SET destination = ? WHERE id = ?";
        let path = path.as_os_str().as_bytes();
        self.0.execute(sql, params![path, id])?;
        Ok(())
    }

    pub(crate) fn set_trash_name(&self, id: i64, name: &OsStr) -> Result<(), Failure> {
        let sql = "UPDATE changes SET trash_name = ? WHERE id = ?";
        self.0.execute(sql, params![name.as_bytes(), id])?;
        Ok(())
    }

    pub(crate) fn finish(&self, id: i64, result: Result<(), &Failure>) -> Result<(), Failure> {
        let (state, code, detail) = match result {
            Ok(()) => ("done", "", ""),
            Err(failure) => ("failed", failure.code(), failure.detail()),
        };
        self.0.execute(
            "UPDATE changes SET state = ?, code = ?, detail = ? WHERE id = ?",
            params![state, code, detail, id],
        )?;
        Ok(())
    }

    pub(crate) fn get(&self, id: i64) -> Result<Option<Change>, Failure> {
        let sql = format!("SELECT {COLUMNS} FROM changes c WHERE id = ?");
        Ok(self.0.query_row(&sql, [id], read_change).optional()?)
    }

    /// All changes, oldest first.
    pub(crate) fn all(&self) -> Result<Vec<Change>, Failure> {
        // A journal of 0.1.0 that cannot be written now has no such table.
        if !self.0.table_exists(None, "changes")? {
            return Ok(Vec::new());
        }
        self.list("")
    }

    pub(crate) fn pending(&self) -> Result<Vec<Change>, Failure> {
        self.list("WHERE state = 'pending'")
    }

    fn list(&self, filter: &str) -> Result<Vec<Change>, Failure> {
        let sql = format!("SELECT {COLUMNS} FROM changes c {filter} ORDER BY id");
        let mut statement = self.0.prepare(&sql)?;
        let changes = statement.query_map([], read_change)?;
        Ok(changes.collect::<Result<_, _>>()?)
    }
}

fn read_change(row: &Row<'_>) -> rusqlite::Result<Change> {
    let path = |bytes| PathBuf::from(OsString::from_vec(bytes));
    let invalid = |column, text: &str| {
        rusqlite::Error::InvalidColumnType(column, text.to_owned(), Type::Text)
    };
    let kind: String = row.get(2)?;
    let state: String = row.get(8)?;
    let code: String = row.get(9)?;
    Ok(Change {
        id: row.get(0)?,
        time: row.get(1)?,
        kind: match kind.as_str() {
            "create" => ChangeKind::Create,
            "move" => ChangeKind::Move(path(row.get(4)?)),
            "copy" => ChangeKind::Copy(path(row.get(4)?)),
            "trash" => ChangeKind::Trash,
            "restore" => ChangeKind::Restore,
            kind => return Err(invalid(2, kind)),
        },
        path: path(row.get(3)?),
        mark: Mark {
            inode: row.get::<_, i64>(5)?.cast_unsigned(),
            kind: row.get(12)?,
            born: row.get(13)?,
        },
        finished: row.get(14)?,
        trash_name: row.get::<_, Option<Vec<u8>>>(6)?.map(OsString::from_vec),
        undoes: row.get(7)?,
        state: match state.as_str() {
            "pending" => ActionState::Pending,
            "done" => ActionState::Done,
            "failed" => ActionState::Failed(Failure::from_code(&code, row.get(10)?)),
            state => return Err(invalid(8, state)),
        },
        undone: row.get(11)?,
    })
}
