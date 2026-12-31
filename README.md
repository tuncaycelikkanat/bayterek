# Bayterek

Bayterek (also spelled Baiterek) is a trustworthy leftover file cleaner for Linux.
It aims to answer one question, with evidence: *where did this file come from, and can I delete it?*

> **Status:** early development. `bayterek scan` lists leftovers of removed Flatpak apps
> and pacman packages.
> `bayterek trash` moves one of them to the trash after you confirm, and
> `bayterek restore` moves it back.
> The desktop interface can do the same.
> It can also search all application folders and show which program each may belong to.

## Desktop interface

It needs WebKitGTK 4.1 and npm. From the project directory:

```sh
(cd crates/bayterek-ui/frontend && npm ci --ignore-scripts && npm run build)
cargo run -p bayterek-ui
```

## Scope

The first version will cover the home directory on systems using pacman and Flatpak.
It will never delete anything automatically: you choose what goes to the trash.

## Contributing

Bug reports and ideas are welcome. Code contributions are not accepted yet;
a contributor license agreement (CLA) will be prepared first.

## License

Copyright (C) 2026 Tuncay Çelikkanat

Bayterek is free software, licensed under the GNU General Public License,
version 3 or (at your option) any later version. See [LICENSE](LICENSE).
SPDX identifier: `GPL-3.0-or-later`.
