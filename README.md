# Bayterek

Bayterek (also spelled Baiterek) is a trustworthy leftover file cleaner for Linux.
It answers one question, with evidence: *where did this folder come from, and can I delete it?*

![The cleanup: a side bar and the list of folders on the left, a 3D graph of them in the middle, details on the right](docs/screenshot.png)

- **Finds leftovers** of removed pacman packages and Flatpak apps in your home directory.
  Each one comes with the reason, the size, the kind of content and how sure Bayterek is.
- **Explains the other folders.** For information only, it shows which program each
  application folder may belong to.
- **Browses your files.** The *Files* view shows any folder of your home directory as drops of
  water, and works like a file manager.
- **Moves to the trash, never deletes.** Nothing is selected for you, and you can restore
  what you moved until you empty the trash.
- **Stays on your computer.** It sends no data anywhere and refuses to run as root.

A wrong suggestion is worse than a missed leftover. If Bayterek cannot read the list of
installed programs, it says so and lists nothing from that source.

## Install

Bayterek runs on Arch Linux and distributions based on it. To build and install the package:

```sh
git clone https://github.com/tuncaycelikkanat/bayterek.git
cd bayterek/packaging/arch
makepkg -si
```

This installs the `bayterek` command and the desktop interface, which is in your
application menu. Flatpak is optional.

## Use

| Command | What it does |
| --- | --- |
| `bayterek scan` | Lists leftovers. Changes nothing. |
| `bayterek trash <path>` | Moves one listed leftover to the trash, after you type `yes`. |
| `bayterek history` | Lists what was moved and restored, also in the file browser. |
| `bayterek restore <id>` | Moves a trashed leftover back. |
| `bayterek-ui` | Opens the desktop interface, in English or Turkish. |

In the desktop interface, `Ctrl+F` goes to the search and the arrow keys move through the
list. In the graph, the arrow keys turn it, `+` and `-` zoom, and `Esc` shows all folders.

### The file browser

![The file browser: a side bar with places and a list on the left, a folder as drops of water in the middle, details on the right](docs/files.png)

The *Files* view shows a folder as a drop of water, with its contents as smaller drops around
it. The same entries are in a list on the left; click a column to sort by it. It works like
other file managers:

| Keys and mouse | What they do |
| --- | --- |
| Double click, `Enter` | Opens a folder, or a file with its usual program |
| `Ctrl` or `Shift` and a click, `Ctrl+A` | Selects several entries |
| Drag a drop or a row onto a folder | Moves it there, or copies it with `Ctrl`. Places and the path at the top work, too |
| `Space` | Shows a picture large |
| `Ctrl+C`, `Ctrl+X`, `Ctrl+V` | Copies or moves |
| `F2`, `Ctrl+Shift+N`, `Delete` | Renames, makes a folder, moves to the trash |
| `Ctrl+Z` | Takes the last action back |
| `Alt+Left`, `Alt+Right`, `Alt+Up` | Back, forward, one folder up |
| `Ctrl+H` | Shows hidden files |

It never replaces or deletes a file. Keys, password stores, the trash and shared folders
such as `~/.config` are protected. Programs and scripts are not started from here.

## What counts as a leftover

| Evidence | Confidence |
| --- | --- |
| A Flatpak app was launched before, but is not installed now | High |
| A folder has the same name as a package that pacman removed | High |
| Its name differs only in letter case or in `-bin`, `-git` or `-desktop` | Guess |

A folder is **not** listed if

- a variant, a replacement or a related package is installed,
- a program with that name exists elsewhere, or you have a menu shortcut with that name,
- a command or a menu shortcut leads into the folder,
- many programs share the folder,
- something in it was changed or made after the removal. So after you copy your home
  directory to a new disk, folders of packages removed before that are not listed.

High confidence means that the folder belonged to a removed program. It does not mean that
you no longer need what is inside: settings, saves and keys can be in there.

## Limits

- Only `~/.cache`, `~/.config`, `~/.local/share`, `~/.local/state` and `~/.var/app` are scanned,
  and only the folders directly inside them.
- Renamed Flatpak apps, programs that only your shell knows (such as those of nvm) and
  programs inside containers are not noticed. Look at a folder before you trash it.
- pacman's log is the only record of removed packages. What is not in it is not found.
- Folders on another filesystem than your home directory cannot be moved to the trash.
- The file browser shows only your home directory, and does not enter links or other disks.
- The `bayterek` command speaks English only.

## Develop

You need Rust 1.97 or newer, Node.js with npm, and WebKitGTK 4.1 with its development files.

```sh
(cd crates/bayterek-ui/frontend && npm ci --ignore-scripts && npm run build)
cargo run -p bayterek-ui
cargo test --workspace
(cd crates/bayterek-ui/frontend && npm test)
```

## Contributing

Bug reports and ideas are welcome. Code contributions are not accepted yet;
a contributor license agreement (CLA) will be prepared first.

## License

Copyright (C) 2026 Tuncay Çelikkanat

Bayterek is free software, licensed under the GNU General Public License,
version 3 or (at your option) any later version. See [LICENSE](LICENSE).
SPDX identifier: `GPL-3.0-or-later`.
