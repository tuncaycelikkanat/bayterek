//! Directories whose origin does not depend on the installed packages.

use crate::model::Origin;

const OWN: [&str; 2] = ["bayterek", "io.github.tuncaycelikkanat.bayterek"];

/// Directories that belong to the desktop and not to one program, by place.
/// Most names come from FreeDesktop specifications.
const SHARED: [(&str, &[&str]); 3] = [
    (".cache", &["thumbnails"]),
    (
        ".config",
        &["autostart", "gtk-2.0", "gtk-3.0", "gtk-4.0", "menus"],
    ),
    (
        ".local/share",
        &[
            "applications",
            "backgrounds",
            "color-schemes",
            "desktop-directories",
            "fonts",
            "gstreamer-1.0",
            "gvfs-metadata",
            "icc",
            "icons",
            "keyrings",
            "man",
            "mime",
            "sounds",
            "themes",
            "Trash",
            "vulkan",
            "wallpapers",
        ],
    ),
];

/// `place` is relative to the home directory. Programs use these exact names,
/// so letter case matters.
pub(crate) fn origin(place: &str, name: &str) -> Option<Origin> {
    if OWN.contains(&name) {
        return Some(Origin::Bayterek);
    }
    SHARED
        .iter()
        .any(|(shared, names)| *shared == place && names.contains(&name))
        .then_some(Origin::Shared)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn place_and_case_matter() {
        for (place, name, origin) in [
            (".local/share", "icons", Some(Origin::Shared)),
            (".local/share", "Trash", Some(Origin::Shared)),
            (".local/share", "trash", None),
            (".config", "icons", None),
            (".local/state", "bayterek", Some(Origin::Bayterek)),
        ] {
            assert_eq!(super::origin(place, name), origin, "{place}/{name}");
        }
    }
}
