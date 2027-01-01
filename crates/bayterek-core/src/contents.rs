//! Measures a directory tree without following symbolic links.

use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::fs::{self, Metadata};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::model::{Contents, Identity, Usage};

const BLOCK_SIZE: u64 = 512;

pub(crate) struct Tree {
    pub identity: Identity,
    pub contents: Contents,
    /// Names of the real directories directly inside the root.
    pub top_dirs: HashSet<OsString>,
    /// Names of all entries other than directories.
    pub file_names: HashSet<OsString>,
    /// Latest modification time of all entries other than directories.
    pub newest_file: Option<SystemTime>,
    /// When the latest entry was made on this disk. Files from an archive keep
    /// their old modification time. Missing if the filesystem does not tell.
    pub newest_birth: Option<SystemTime>,
}

#[derive(Clone, Copy)]
pub(crate) enum ContentKind {
    Cache,
    Config,
    UserData,
}

/// Fails only if the root itself cannot be read. Problems deeper in the tree
/// are recorded in [`Contents::incomplete`].
///
/// `kind_of` maps the name of each entry directly inside the root to its kind.
pub(crate) fn read_tree(
    root: &Path,
    root_kind: ContentKind,
    kind_of: impl Fn(&OsStr) -> ContentKind,
) -> io::Result<Tree> {
    let root_metadata = fs::symlink_metadata(root)?;
    let mut walk = Walk {
        device: root_metadata.dev(),
        hard_links: HashSet::new(),
        incomplete: false,
        file_names: HashSet::new(),
        newest_file: None,
        newest_birth: root_metadata.created().ok(),
    };
    let mut contents = Contents::default();
    let mut top_dirs = HashSet::new();
    usage_for(&mut contents, root_kind).bytes = root_metadata.blocks() * BLOCK_SIZE;

    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let metadata = entry.metadata()?;
        let name = entry.file_name();
        let usage = usage_for(&mut contents, kind_of(&name));
        walk.measure(entry.path(), &metadata, usage);
        if metadata.is_dir() {
            top_dirs.insert(name);
        }
    }

    contents.incomplete = walk.incomplete;
    Ok(Tree {
        identity: Identity::new(&root_metadata),
        contents,
        top_dirs,
        file_names: walk.file_names,
        newest_file: walk.newest_file,
        newest_birth: walk.newest_birth,
    })
}

fn usage_for(contents: &mut Contents, kind: ContentKind) -> &mut Usage {
    match kind {
        ContentKind::Cache => &mut contents.cache,
        ContentKind::Config => &mut contents.config,
        ContentKind::UserData => &mut contents.user_data,
    }
}

struct Walk {
    device: u64,
    hard_links: HashSet<u64>,
    incomplete: bool,
    file_names: HashSet<OsString>,
    newest_file: Option<SystemTime>,
    newest_birth: Option<SystemTime>,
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
        self.newest_birth = self.newest_birth.max(metadata.created().ok());
        if metadata.is_dir() {
            usage.bytes += metadata.blocks() * BLOCK_SIZE;
            pending.push(path);
            return;
        }
        if let Some(name) = path.file_name() {
            self.file_names.insert(name.to_owned());
        }
        match metadata.modified() {
            Ok(time) => self.newest_file = self.newest_file.max(Some(time)),
            Err(_) => self.incomplete = true,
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
