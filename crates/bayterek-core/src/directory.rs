//! Lists directories without following symbolic links.

use std::ffi::OsStr;
use std::fs::{self, DirEntry};
use std::io::ErrorKind;
use std::path::Path;

use crate::model::ScanError;

/// Lists the directory that `components` lead to, sorted by name. Fails if any
/// component is a symbolic link. A missing directory has no entries.
pub(crate) fn entries(
    home: &Path,
    components: &[impl AsRef<OsStr>],
) -> Result<Vec<DirEntry>, ScanError> {
    let mut path = home.to_owned();
    for component in components {
        path.push(component.as_ref());
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => return Err(ScanError::NotADirectory(path)),
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(ScanError::Io(path, error)),
        }
    }
    let mut entries = fs::read_dir(&path)
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(|error| ScanError::Io(path, error))?;
    entries.sort_by_key(DirEntry::file_name);
    Ok(entries)
}
