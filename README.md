# herdr-tsugliani-git

My [Herdr](https://herdr.dev) setup for macOS, Linux and Windows: Herdr's main
layout rebuilt around git and agents.

![herdr-tsugliani-git](preview.png)

## Quick start

Start Herdr once first (it creates `~/.config/herdr-app`).

**macOS / Linux**

```sh
brew install jq                      # macOS; on Linux use your package manager
git clone https://github.com/tsugliani/herdr-config.git && cd herdr-config
./herdr.sh install
```

**Windows** (PowerShell)

```powershell
winget install Git.Git              # or let the installer offer them
winget install jqlang.jq
git clone https://github.com/tsugliani/herdr-config.git; cd herdr-config
.\herdr.ps1 install
```

That's it: Herdr switches to the `herdr-tsugliani-git` layout and the Catppuccin
Mocha theme. `ctrl-shift-l` (`cmd-shift-l` on macOS) cycles back to your
previous layout.

**Update, or make sure you have exactly this config**, any time:

```sh
git pull && ./herdr.sh install --force          # macOS / Linux
```

```powershell
git pull; .\herdr.ps1 install --force           # Windows
```

`--force` overwrites whatever differs in Herdr (these mods, layout, theme and
`keys.json`) with this repo's version, including changes you made there. The
replaced files are backed up to `~/.config/herdr-app/backups/<time>/` first.
Without `--force`, `install` stops and lists what differs instead.

## Commands

Both scripts take the same commands: `./herdr.sh <command>` on macOS and Linux,
`.\herdr.ps1 <command>` on Windows.

| Command | What it does |
|---------|--------------|
| `install` | Copies `layouts/`, `themes/`, `mods/` and `keys.json` into Herdr, checks the mods, switches layout and theme, and points Claude Code's `statusLine` at the session bar's script (here and on each connected machine with Claude Code). Stops if a file of the same name already differs. |
| `install --force` | The same, replacing what differs. A copy goes to `~/.config/herdr-app/backups/<time>/` first. |
| `pull` | Copies edits made in Herdr (the installed mods, layouts, keys) back into this repo. |
| `status` | What differs between this repo and Herdr. |
| `uninstall` | Removes everything installed, and puts back the main layout, your previous keys and `statusLine`. |

Set `HERDR_APP_HOME` if Herdr keeps its home somewhere other than
`~/.config/herdr-app`.

## What's in it

One layout, thirteen mods, a theme (Catppuccin Mocha) and a keymap.
**[MODS.md](MODS.md)** describes each piece in detail.

| Mod | What it adds |
|-----|--------------|
| [`changes`](MODS.md#changes-panel) | Right panel: uncommitted work, branch vs. base, and history |
| [`files`](MODS.md#files-panel) | Right panel: file tree with icons; files and images open in a tab |
| [`diff`](MODS.md#diff-tabs) | Full-tab diffs, inline or side by side; copy or ask an agent about a selection |
| [`spaces`](MODS.md#spaces) | Spaces list with folders, shared by every device |
| [`agents`](MODS.md#agents) | Agents list with titles on their own line, an Inactive section, a Dock badge, auto-restart of Claude Code onto updates |
| [`tabs`](MODS.md#tab-bar) | Tab bar that shows the command a shell tab is running |
| [`session-bar`](MODS.md#session-bar) | Bottom bar: git status and Claude Code usage, speed and limits |
| [`links`](MODS.md#remote-localhost-links) | Opens a remote machine's `localhost` links through an SSH tunnel |
| [`machine-add`](MODS.md#add-a-machine-as-any-user) | Add machine dialog with a *Connect as* user |
| [`brand`](MODS.md#sidebar-logo-row-and-footer), [`footer`](MODS.md#sidebar-logo-row-and-footer) | Sidebar's logo row and Settings row |
| [`tiger`, `octopus`](MODS.md#pixel-art-creatures) | Two animated pixel-art creatures above Settings |

## On Windows

Needs:

| What | Why | Install |
|------|-----|---------|
| [Git for Windows](https://gitforwindows.org) | `git` for the git mods, `sh` for the mods' scripts, `bash` for the statusLine script | `winget install Git.Git` (or `scoop install git`) |
| `jq` | the statusLine script (Claude usage in the session bar) | `winget install jqlang.jq` (or `scoop install jq`) |

- Use `.\herdr.ps1`, not `.\herdr.sh`: PowerShell opens a `.sh` in an editor
  instead of running it. If a missing tool is detected, the installer offers to
  install it with winget.
- If Windows refuses to run scripts:
  `powershell -ExecutionPolicy Bypass -File .\herdr.ps1 install`.
- If `herdr-app` isn't on PATH, the installer can't switch layout and theme:
  pick `herdr-tsugliani-git` and `herdr-tsugliani-theme` in Settings › Look.

The same mods run on every platform and pick their path from what Herdr reports
(`mods/*/platform.js`). On native Windows, their scripts run with Git's
`sh.exe` (found next to `git`, or in `C:\Program Files\Git`); with WSL on
(Settings › Machines), they run in the distro. Not available on Windows:

- Auto-restart of Claude Code onto updates (needs `ps`, `pgrep`, `kill`; it
  works under WSL).
- SSH tunnels for remote `localhost` links: links open as usual.
- Natively, *Ask* includes a whole diff up to 24,000 characters instead of
  40,000 (Windows' command-line limit).
- WebP images show at a default size.

Under WSL (untested), Claude usage shows only if Herdr's `home()` is the
distro's home, where the statusLine script writes.

## Changing it

Herdr hot-reloads files in `~/.config/herdr-app`, not in this repo, so either:

- edit the installed copy (or ask an agent to), then `pull` and commit, or
- edit here, then `install --force`.

The same goes for keys. `status` shows what differs.

**Tests:** `node --test test/*.mjs` covers the diff parser, the creatures'
frames, the tab bar's running check, the spaces folders, the session bar's
status line script and usage helpers, the agents' restart checks and the
Windows platform helpers.

## Sharing on herdr.dev

The repo is laid out as a Herdr layout (`layouts/`, `themes/`, `mods/`,
`RECIPE.md`, `preview.png`). Push it to a public GitHub repo with the topic
`herdr-layout` and it shows up at herdr.dev/layouts within the hour.

## Credits

- **[Herdr](https://herdr.dev)**: the layout starts from Herdr's `main` layout
  (0.1.13), with the 0.1.19 sheet look and Settings › Look options, and its
  `sheet-pane` header mod as shipped. `changes`, `spaces`, `agents`, `tabs`,
  `files` and `machine-add` are clones of Herdr's shipped mods of those names
  (0.1.13–0.1.20); `brand` and `footer` are split from its `workspace-chrome`;
  the tab feet come from `sheet-tabs`. Each mod's `mod.json` records its
  origin.
- **[cybertron288/herdr-mods](https://github.com/cybertron288/herdr-mods)**
  (MIT): the session bar is its `session-bar` (at `34e7c33`, `LICENSE` kept in
  the mod folder; `RECIPE.md` lists the changes), and the Files panel's icon
  lookup follows its `file-icons`.
- **[nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits)**
  (MIT): the design of the usage meters and their card.
- **[Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme)**
  (MIT, © Material Extensions): the Files panel's icons.
- **[Srv-02/herdr-filerpro](https://github.com/Srv-02/herdr-filerpro)** (MIT, ©
  Michael Mayer): the icon table, the idea for image previews, and the Lucide
  glyphs.
- **[Lucide](https://github.com/lucide-icons/lucide)** (ISC; glyphs from
  [Feather](https://github.com/feathericons/feather), MIT): the Files panel's
  reload, up and back buttons.
  `mods/herdr-tsugliani-files/THIRD_PARTY_NOTICES.md` has the full licence
  texts for these four.
- **[Catppuccin](https://github.com/catppuccin/catppuccin)** (MIT): the theme's
  Mocha palette.
- **[JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)** (OFL 1.1),
  bundled with Herdr: the creatures' block glyphs.
