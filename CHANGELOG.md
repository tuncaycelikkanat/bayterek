# Changelog

## Unreleased

- Adds a file browser for the home directory. A folder is a drop of water with its contents
  around it, next to a list and the properties.
- Opens files with their usual program, and shows pictures inside the drops. Programs and
  scripts are not started.
- Makes folders, and renames, moves, copies and trashes files, also several at once. Every
  action is in the history and can be taken back, as long as nobody changed the files since.
  Nothing is replaced or deleted for good.
- Drags entries onto folders, places and the path to move them, or to copy them with Ctrl.
  Collects chosen entries in a new folder.
- Shows a picture large with Space, and adds up a folder on request.
- Links the cleanup to the browser: "Look inside" for a folder, and where a folder in the
  browser came from.
- Opens the window maximised on small screens.
- Has a new look: a side bar with the views and places, one tool bar, a list with columns
  to sort by, and colorful drops. The cleanup and the history have the same shape.
- Has four more themes, each with its own water and its own places for the drops: Orbit,
  Liquid chrome, Plasma and Inside the drop.
- Draws the graph of the cleanup with drops, too.
- The history can be read while something is being moved, and one unfinished action that
  cannot be settled does not stop the others.
- Suggests fewer wrong leftovers: finds AppImages whose name starts with the vendor and in
  more folders, notices a replacement of a `-bin` or `-git` package, and leaves out folders
  that many programs share and removals with a date in the future. Also leaves out folders
  with something made after the removal, folders that a command or a menu shortcut leads
  into, and packages with a menu shortcut, a related package or a command of another name.
- Scans pacman folders also when the desktop made a Flatpak folder but Flatpak is missing.

## 0.1.0 (2026-12-31)

The first version.

- Finds leftovers of removed pacman packages and Flatpak apps in the home directory, with
  the reason and the confidence.
- Moves a leftover to the trash after a confirmation, restores it and keeps a history.
- Shows which program each application folder may belong to.
- Has a command line and a desktop interface with a 3D graph, search, a light and a dark
  theme, in English and Turkish.
- Comes with a package for Arch Linux.
