//! Measures a directory tree without following symbolic links.

use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::fs::{self, Metadata};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use crate::model::{Contents, Usage};

const BLOCK_SIZE: u64 = 512;

pub(crate) struct Tree {
    pub contents: Contents,
    /// Names of the real directories directly inside the root.
    pub top_dirs: HashSet<OsString>,
    /// Names of all entries other than directories.
    pub file_names: HashSet<OsString>,
}

/// Fails only if the root itself cannot be read. Problems deeper in the tree
/// are recorded in [`Contents::incomplete`].
pub(crate) fn read_tree(root: &Path) -> io::Result<Tree> {
    let root_metadata = fs::symlink_metadata(root)?;
    let mut walk = Walk {
        device: root_metadata.dev(),
        hard_links: HashSet::new(),
        incomplete: false,
        file_names: HashSet::new(),
    };
    let mut contents = Contents::default();
    let mut top_dirs = HashSet::new();
    // The root directory's own blocks belong to no kind in particular.
    contents.user_data.bytes = root_metadata.blocks() * BLOCK_SIZE;

    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let metadata = entry.metadata()?;
        let name = entry.file_name();
        let usage = usage_for(&mut contents, &name);
        walk.measure(entry.path(), &metadata, usage);
        if metadata.is_dir() {
            top_dirs.insert(name);
        }
    }

    contents.incomplete = walk.incomplete;
    Ok(Tree {
        contents,
        top_dirs,
        file_names: walk.file_names,
    })
}

fn usage_for<'a>(contents: &'a mut Contents, name: &OsStr) -> &'a mut Usage {
    match name.to_str() {
        // `.ld.so` is the dynamic linker cache that Flatpak generates.
        Some("cache" | ".ld.so") => &mut contents.cache,
        Some("config") => &mut contents.config,
        _ => &mut contents.user_data,
    }
}

struct Walk {
    device: u64,
    hard_links: HashSet<u64>,
    incomplete: bool,
    file_names: HashSet<OsString>,
}

impl Walk {
    fn measure(&mut self, path: PathBuf, metadata: &Metadata, usage: &mut Usage) {
        let mut pending = Vec::new();
        self.visit(path, metadata, usage, &mut pending);

        while let Some(directory) = pending.pop() {
            let Ok(entries) = fs::read_dir(&directory) else {
                self.incomplete = true;
                continue;
            };
            for entry in entries {
                // `DirEntry::metadata` does not follow symbolic links.
                match entry.and_then(|entry| Ok((entry.path(), entry.metadata()?))) {
                    Ok((path, metadata)) => self.visit(path, &metadata, usage, &mut pending),
                    Err(_) => self.incomplete = true,
                }
            }
        }
    }

    fn visit(
        &mut self,
        path: PathBuf,
        metadata: &Metadata,
        usage: &mut Usage,
        pending: &mut Vec<PathBuf>,
    ) {
        if metadata.dev() != self.device {
            self.incomplete = true;
            return;
        }
        if metadata.is_dir() {
            usage.bytes += metadata.blocks() * BLOCK_SIZE;
            pending.push(path);
            return;
        }
        if let Some(name) = path.file_name() {
            self.file_names.insert(name.to_owned());
        }
        if !metadata.is_symlink() {
            usage.files += 1;
        }
        // Count the space of a hard-linked file once.
        if metadata.nlink() == 1 || self.hard_links.insert(metadata.ino()) {
            usage.bytes += metadata.blocks() * BLOCK_SIZE;
        }
    }
}
