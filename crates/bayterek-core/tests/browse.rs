//! Lists folders of a temporary home directory.

use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use bayterek_core::{EntryKind, MAX_COUNT, ScanError, list_folder};

/// A fake home directory that is removed when dropped.
struct Home(PathBuf);

impl Home {
    fn new(test: &str) -> Self {
        let path = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("browse-{test}-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn list(&self, components: &[&str]) -> Result<Vec<(String, EntryKind)>, ScanError> {
        let components: Vec<OsString> = components.iter().map(OsString::from).collect();
        let entries = list_folder(&self.0, &components)?;
        Ok(entries
            .into_iter()
            .map(|entry| (entry.name.into_string().unwrap(), entry.kind))
            .collect())
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn lists_every_kind_and_hidden_entries() {
    let home = Home::new("kinds");
    fs::create_dir_all(home.0.join("photos/2026")).unwrap();
    fs::write(home.0.join("photos/a.jpg"), "12345").unwrap();
    fs::write(home.0.join(".secret"), "").unwrap();
    symlink("photos", home.0.join("shortcut")).unwrap();

    let expected = [
        (".secret", EntryKind::File(0)),
        ("photos", EntryKind::Folder(Some(2))),
        ("shortcut", EntryKind::Link("photos".into())),
    ]
    .map(|(name, kind)| (name.to_owned(), kind));
    assert_eq!(home.list(&[]).unwrap(), expected);
    assert_eq!(
        home.list(&["photos"]).unwrap()[1],
        ("a.jpg".to_owned(), EntryKind::File(5))
    );
    assert!(home.list(&["photos", "2026"]).unwrap().is_empty());
}

#[test]
fn does_not_follow_links_or_leave_the_home_directory() {
    let home = Home::new("links");
    fs::create_dir_all(home.0.join("real/inner")).unwrap();
    symlink("real", home.0.join("link")).unwrap();
    fs::write(home.0.join("file"), "").unwrap();

    for components in [
        &["link"][..],
        &["link", "inner"],
        &["file"],
        &[".."],
        &["real", ".."],
        &["."],
        &["/"],
        &["real/inner"],
        &["real/"],
        &[""],
    ] {
        let result = home.list(components);
        assert!(
            matches!(result, Err(ScanError::NotADirectory(_))),
            "{components:?}: {result:?}"
        );
    }
}

#[test]
fn counts_only_up_to_the_limit() {
    let home = Home::new("count");
    fs::create_dir(home.0.join("many")).unwrap();
    for number in 0..MAX_COUNT + 5 {
        fs::write(home.0.join(format!("many/{number}")), "").unwrap();
    }
    assert_eq!(
        home.list(&[]).unwrap()[0].1,
        EntryKind::Folder(Some(MAX_COUNT))
    );
}

#[test]
fn an_unreadable_folder_is_listed_without_a_count() {
    let home = Home::new("unreadable");
    let secret = home.0.join("secret");
    fs::create_dir(&secret).unwrap();
    fs::set_permissions(&secret, fs::Permissions::from_mode(0o000)).unwrap();
    let listed = home.list(&[]).unwrap();
    let opened = home.list(&["secret"]);
    fs::set_permissions(&secret, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(listed[0].1, EntryKind::Folder(None));
    assert!(matches!(opened, Err(ScanError::Io(..))));
}

#[test]
fn a_missing_folder_is_an_error() {
    let home = Home::new("missing");
    assert!(matches!(home.list(&["gone"]), Err(ScanError::Io(..))));
}
