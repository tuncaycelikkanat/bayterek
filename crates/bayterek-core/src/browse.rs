//! Lists any folder of the home directory for the file browser.

use std::ffi::OsString;
use std::fs::{self, DirEntry};
use std::path::{Component, Path};

use crate::directory;
use crate::model::ScanError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    /// With the number of its entries, if it can be read.
    Folder(Option<u64>),
    /// With its size in bytes.
    File(u64),
    /// A symbolic link. It is never followed.
    Link,
    /// A socket, a pipe or a device, or something that cannot be examined.
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub name: OsString,
    pub kind: EntryKind,
}

/// Lists the folder that `components` lead to, sorted by name. Fails if one of
/// them is a symbolic link or not the plain name of a folder.
pub fn list_folder(home: &Path, components: &[OsString]) -> Result<Vec<Entry>, ScanError> {
    let mut path = home.to_owned();
    for name in components {
        path.push(name);
        let mut parts = Path::new(name).components();
        let plain = matches!(
            (parts.next(), parts.next()),
            (Some(Component::Normal(part)), None) if part == name
        );
        if !plain {
            return Err(ScanError::NotADirectory(path));
        }
    }
    // Unlike the scanned places, a folder that is gone is an error here.
    fs::symlink_metadata(&path).map_err(|error| ScanError::Io(path, error))?;
    let entries = directory::entries(home, components)?;
    Ok(entries.iter().map(entry).collect())
}

fn entry(entry: &DirEntry) -> Entry {
    // This does not follow symbolic links.
    let kind = match entry.metadata() {
        Ok(metadata) if metadata.is_dir() => {
            let count = fs::read_dir(entry.path()).map(|entries| entries.count() as u64);
            EntryKind::Folder(count.ok())
        }
        Ok(metadata) if metadata.is_file() => EntryKind::File(metadata.len()),
        Ok(metadata) if metadata.is_symlink() => EntryKind::Link,
        _ => EntryKind::Other,
    };
    Entry {
        name: entry.file_name(),
        kind,
    }
}
