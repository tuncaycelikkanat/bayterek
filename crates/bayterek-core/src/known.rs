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

/// Directories of programs that use another name than their package, or that are
/// not installed as a package. Add a name only if the source or the documentation
/// of the program shows it, and note where.
#[rustfmt::skip]
const PROGRAMS: [(&str, &str, &str); 66] = [
    // java-native-access/jna: Native.java
    (".cache", "JNA", "Java Native Access"),
    // ChromeDevTools/chrome-devtools-mcp: docs/configuration.md
    (".cache", "chrome-devtools-mcp", "Chrome DevTools MCP"),
    // romkatv/gitstatus: install
    (".cache", "gitstatus", "gitstatus (Powerlevel10k)"),
    // chromium: docs/user_data_dir.md
    (".cache", "google-chrome", "Google Chrome"),
    // gtk: gdk/gdkvulkancontext.c
    (".cache", "gtk-4.0", "GTK 4"),
    // kcrash: kcrash.cpp
    (".cache", "kcrash-metadata", "KDE"),
    // plasma-workspace: ksplashqml/main.cpp
    (".cache", "ksplash", "KDE Plasma"),
    // matplotlib: __init__.py
    (".cache", "matplotlib", "Matplotlib"),
    // mesa: docs/envvars.rst
    (".cache", "mesa_shader_cache", "Mesa"),
    // intel/compute-runtime: COMPILER_CACHE.md
    (".cache", "neo_compiler_cache", "Intel Compute Runtime"),
    // string in plasma_potd_flickrprovider.so
    (".cache", "plasma_engine_potd", "KDE Plasma"),
    // umu-protonfixes: config.py
    (".cache", "protonfixes", "umu-protonfixes"),
    // ranaroussi/yfinance: cache.py
    (".cache", "py-yfinance", "yfinance"),
    // xfce4-session: session-editor.c
    (".cache", "sessions", "Xfce"),
    // umu-launcher: umu_consts.py
    (".cache", "umu", "umu-launcher"),
    // electron: application_info_linux.cc, for apps without a name
    (".config", "Electron", "Electron"),
    // gimp: meson.build
    (".config", "GIMP", "GIMP"),
    // CMake: CMakeSetup.cxx
    (".config", "Kitware", "CMake"),
    // OpenRGB: ResourceManager.cpp
    (".config", "OpenRGB", "OpenRGB"),
    // string in libQt6Core.so
    (".config", "QtProject", "Qt"),
    // ultralytics: utils/__init__.py
    (".config", "Ultralytics", "Ultralytics"),
    // yeoman/configstore: index.js
    (".config", "configstore", "configstore (Node.js)"),
    // next.js: create-next-app/index.ts, env-paths: index.js
    (".config", "create-next-app-nodejs", "Next.js"),
    // fish-shell: language.rst
    (".config", "fish", "fish"),
    // copilot.lua: auth/init.lua, CopilotChat.nvim: providers.lua
    (".config", "github-copilot", "GitHub Copilot"),
    // gnome-session: gsm-util.c
    (".config", "gnome-session", "GNOME"),
    // chromium: docs/user_data_dir.md
    (".config", "google-chrome", "Google Chrome"),
    // chromium: docs/user_data_dir.md
    (".config", "google-chrome-for-testing", "Chrome for Testing"),
    // guvcview: guvcview.c
    (".config", "guvcview2", "guvcview"),
    // htop: Settings.c
    (".config", "htop", "htop"),
    // hyprutils: Path.cpp
    (".config", "hypr", "Hyprland"),
    // ibus: ibusshare.c
    (".config", "ibus", "IBus"),
    // kuserfeedback: provider.cpp
    (".config", "kde.org", "KDE"),
    // plasma-workspace: startplasma.cpp
    (".config", "kdedefaults", "KDE Plasma"),
    // kitty: docs/conf.rst
    (".config", "kitty", "kitty"),
    // matplotlib: __init__.py
    (".config", "matplotlib", "Matplotlib"),
    // nautilus: nautilus-file-utilities.c
    (".config", "nautilus", "GNOME Files (Nautilus)"),
    // neofetch: neofetch
    (".config", "neofetch", "neofetch"),
    // next.js: telemetry/storage.ts, env-paths: index.js
    (".config", "nextjs-nodejs", "Next.js"),
    // procps: top.c
    (".config", "procps", "top (procps-ng)"),
    // pulseaudio: core-util.c
    (".config", "pulse", "PulseAudio"),
    // string in libQt6VirtualKeyboard.so
    (".config", "qtvirtualkeyboard", "Qt"),
    // kconfig: kconfiggui.cpp
    (".config", "session", "KDE"),
    // SwayNotificationCenter: README.md
    (".config", "swaync", "SwayNotificationCenter"),
    // TLPUI: settingshelper.py
    (".config", "tlpui", "TLPUI"),
    // torbrowser-launcher: common.py
    (".config", "torbrowser", "Tor Browser Launcher"),
    // Unity docs: Application.persistentDataPath
    (".config", "unity3d", "Unity"),
    // Waybar: config.cpp
    (".config", "waybar", "Waybar"),
    // anki: aqt/profiles.py
    (".local/share", "Anki2", "Anki"),
    // vscode-cmake-tools: paths.ts
    (".local/share", "CMakeTools", "CMake Tools (VS Code)"),
    // dbeaver wiki: Workspace-Location.md
    (".local/share", "DBeaverData", "DBeaver"),
    // NuGet docs: managing the global packages folder
    (".local/share", "NuGet", "NuGet (.NET)"),
    // gnome-shell: shell-global.c
    (".local/share", "gnome-shell", "GNOME"),
    // iwd: client/display.c
    (".local/share", "iwctl", "iwd"),
    // string in libKF6NewStuffCore.so
    (".local/share", "knewstuff3", "KDE"),
    // kotlin: DaemonParams.kt, FileSystemUtils.kt
    (".local/share", "kotlin", "Kotlin"),
    // kpeoplevcard: kpeoplevcard.cpp
    (".local/share", "kpeoplevcard", "KDE"),
    // string in libKF6KIOWidgets.so
    (".local/share", "kservices5", "KDE"),
    // kunitconversion: currency.cpp
    (".local/share", "libkunitconversion", "KDE"),
    // nautilus: nautilus-file-utilities.c
    (".local/share", "nautilus", "GNOME Files (Nautilus)"),
    // opentui: data-paths.ts
    (".local/share", "opentui", "OpenTUI"),
    // pnpm: config/src/dirs.ts
    (".local/share", "pnpm", "pnpm"),
    // string in kio_remote.so
    (".local/share", "remoteview", "KDE"),
    // supertux: main.cpp
    (".local/share", "supertux2", "SuperTux"),
    // umu-launcher: umu_consts.py
    (".local/share", "umu", "umu-launcher"),
    // pnpm: config/src/dirs.ts
    (".local/state", "pnpm", "pnpm"),
];

/// Programs whose command has another name than their package and directory.
/// Each command was seen in the source or the documentation of the program.
const COMMANDS: [(&str, &str); 8] = [
    // bottom: Cargo.toml
    ("bottom", "btm"),
    // helix: helix-term/Cargo.toml
    ("helix", "hx"),
    // ImageMagick: utilities/Makefile.am
    ("imagemagick", "magick"),
    // nushell: Cargo.toml
    ("nushell", "nu"),
    // obs-studio: frontend/CMakeLists.txt
    ("obs-studio", "obs"),
    // sublimemerge.com: docs/command_line
    ("sublime-merge", "smerge"),
    // sublimetext.com: docs/command_line.html
    ("sublime-text", "subl"),
    // tealdeer: Cargo.toml
    ("tealdeer", "tldr"),
];

/// The command of a package, if it is known to have another name.
pub(crate) fn command(package: &str) -> Option<&'static str> {
    COMMANDS
        .iter()
        .find(|(known, _)| *known == package)
        .map(|(_, command)| *command)
}

/// `place` is relative to the home directory. Programs use these exact names,
/// so letter case matters.
pub(crate) fn shared(place: &str, name: &str) -> Option<Origin> {
    if OWN.contains(&name) {
        return Some(Origin::Bayterek);
    }
    SHARED
        .iter()
        .any(|(shared, names)| *shared == place && names.contains(&name))
        .then_some(Origin::Shared)
}

/// Whether other programs use the directory too, so that the removal of one
/// package says nothing about it.
pub(crate) fn has_many_users(place: &str, name: &str) -> bool {
    // Electron apps that set no name of their own share this directory.
    shared(place, name).is_some() || (place, name) == (".config", "Electron")
}

/// A program that uses such a directory. It may not be installed.
pub(crate) fn program(place: &str, name: &str) -> Option<Origin> {
    PROGRAMS
        .iter()
        .find(|(known, directory, _)| *known == place && *directory == name)
        .map(|(_, _, program)| Origin::KnownProgram { program })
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
            assert_eq!(shared(place, name), origin, "{place}/{name}");
        }
    }

    #[test]
    fn commands_are_sorted_and_differ() {
        assert!(COMMANDS.is_sorted_by(|a, b| a.0 < b.0));
        assert!(COMMANDS.iter().all(|(package, command)| package != command));
        assert_eq!(command("helix"), Some("hx"));
        assert_eq!(command("hx"), None);
    }

    #[test]
    fn programs_are_sorted_and_listed_once() {
        let keys = PROGRAMS.map(|(place, name, _)| (place, name));
        assert!(keys.is_sorted_by(|a, b| a < b), "{keys:?}");
        for (place, name) in keys {
            assert_eq!(shared(place, name), None, "{place}/{name}");
            assert!([".cache", ".config", ".local/share", ".local/state"].contains(&place));
        }
        let anki = Some(Origin::KnownProgram { program: "Anki" });
        assert_eq!(program(".local/share", "Anki2"), anki);
        assert_eq!(program(".config", "Anki2"), None);
    }
}
