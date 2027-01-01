//! Records every action before and after it happens.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, params};

use crate::changes;
use crate::failure::Failure;

const VERSION: i64 = 1;
const SCHEMA: &str = "
CREATE TABLE actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now', 'localtime')),
    kind TEXT NOT NULL CHECK (kind IN ('trash', 'restore')),
    path BLOB NOT NULL,
    inode INTEGER NOT NULL,
    trash_name BLOB,
    source INTEGER REFERENCES actions (id),
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done', 'failed')),
    code TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT ''
) STRICT;
PRAGMA user_version = 1;
";
/// The list of restored actions is made once for all rows, so it needs no index.
const COLUMNS: &str = "id, time, kind, path, inode, trash_name, source, state, code, detail, \
    id IN (SELECT source FROM actions WHERE state = 'done' AND source IS NOT NULL)";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionKind {
    Trash,
    /// Restores the trash action with this ID.
    Restore(i64),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActionState {
    /// Written before the move. It stays only if the process was stopped.
    Pending,
    Done,
    Failed(Failure),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Action {
    pub id: i64,
    /// Local time in ISO 8601 format.
    pub time: String,
    pub kind: ActionKind,
    pub path: PathBuf,
    pub state: ActionState,
    /// True if a later action restored this one.
    pub restored: bool,
    pub(crate) inode: u64,
    pub(crate) trash_name: Option<OsString>,
}

pub(crate) struct Journal(Connection);

impl From<rusqlite::Error> for Failure {
    fn from(error: rusqlite::Error) -> Self {
        Self::Journal(error.to_string())
    }
}

impl Journal {
    /// `path` must not contain symbolic links.
    pub(crate) fn open(path: &Path) -> Result<Self, Failure> {
        let mut connection = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NOFOLLOW
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        // Records must survive a power loss.
        connection.pragma_update(None, "synchronous", "EXTRA")?;
        let transaction = connection.transaction()?;
        match transaction.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))? {
            0 => transaction.execute_batch(SCHEMA)?,
            VERSION => {}
            version => return Err(Failure::Journal(format!("unknown version {version}"))),
        }
        changes::prepare(&transaction)?;
        transaction.commit()?;
        Ok(Self(connection))
    }

    /// Changes nothing, so it also works while another process has the lock.
    pub(crate) fn open_to_read(path: &Path) -> Result<Self, Failure> {
        let connection = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY
                | OpenFlags::SQLITE_OPEN_NOFOLLOW
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        match connection.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))? {
            VERSION => Ok(Self(connection)),
            version => Err(Failure::Journal(format!("unknown version {version}"))),
        }
    }

    pub(crate) fn connection(&self) -> &Connection {
        &self.0
    }

    pub(crate) fn begin(
        &self,
        kind: ActionKind,
        path: &Path,
        inode: u64,
    ) -> Result<Action, Failure> {
        let (kind, source) = match kind {
            ActionKind::Trash => ("trash", None),
            ActionKind::Restore(source) => ("restore", Some(source)),
        };
        self.0.execute(
            "INSERT INTO actions (kind, path, inode, source) VALUES (?, ?, ?, ?)",
            params![
                kind,
                path.as_os_str().as_bytes(),
                inode.cast_signed(),
                source
            ],
        )?;
        self.get(self.0.last_insert_rowid())?
            .ok_or_else(|| Failure::Journal("the new record is missing".to_owned()))
    }

    pub(crate) fn set_trash_name(&self, id: i64, name: &OsStr) -> Result<(), Failure> {
        self.0.execute(
            "UPDATE actions SET trash_name = ? WHERE id = ?",
            params![name.as_bytes(), id],
        )?;
        Ok(())
    }

    pub(crate) fn finish(&self, id: i64, result: Result<(), &Failure>) -> Result<(), Failure> {
        let (state, code, detail) = match result {
            Ok(()) => ("done", "", ""),
            Err(failure) => ("failed", failure.code(), failure.detail()),
        };
        self.0.execute(
            "UPDATE actions SET state = ?, code = ?, detail = ? WHERE id = ?",
            params![state, code, detail, id],
        )?;
        Ok(())
    }

    pub(crate) fn get(&self, id: i64) -> Result<Option<Action>, Failure> {
        Ok(self
            .0
            .query_row(
                &format!("SELECT {COLUMNS} FROM actions WHERE id = ?"),
                [id],
                read_action,
            )
            .optional()?)
    }

    /// All actions, oldest first.
    pub(crate) fn all(&self) -> Result<Vec<Action>, Failure> {
        self.list("")
    }

    pub(crate) fn pending(&self) -> Result<Vec<Action>, Failure> {
        self.list("WHERE state = 'pending'")
    }

    fn list(&self, filter: &str) -> Result<Vec<Action>, Failure> {
        let sql = format!("SELECT {COLUMNS} FROM actions {filter} ORDER BY id");
        let mut statement = self.0.prepare(&sql)?;
        let actions = statement
            .query_map([], read_action)?
            .collect::<Result<_, _>>()?;
        Ok(actions)
    }
}

fn read_action(row: &Row<'_>) -> rusqlite::Result<Action> {
    let path = |bytes| PathBuf::from(OsString::from_vec(bytes));
    let state: String = row.get(7)?;
    let code: String = row.get(8)?;
    Ok(Action {
        id: row.get(0)?,
        time: row.get(1)?,
        kind: match row.get(6)? {
            Some(source) => ActionKind::Restore(source),
            None => ActionKind::Trash,
        },
        path: path(row.get(3)?),
        inode: row.get::<_, i64>(4)?.cast_unsigned(),
        trash_name: row.get::<_, Option<Vec<u8>>>(5)?.map(OsString::from_vec),
        state: match state.as_str() {
            "done" => ActionState::Done,
            "failed" => ActionState::Failed(Failure::from_code(&code, row.get(9)?)),
            _ => ActionState::Pending,
        },
        restored: row.get(10)?,
    })
}
