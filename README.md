# herdr-tsugliani-git

My [Herdr](https://herdr.dev) setup: Herdr's main layout, with a Changes panel
that also compares branches and browses history, and a full-tab diff viewer.

![herdr-tsugliani-git](preview.png)

## What's in it

One layout, ten mods, a theme and a keymap. The layout places the mods; each mod
is one piece of the window and works on its own.

### Layout: `herdr-tsugliani-git`

`layouts/herdr-tsugliani-git.json`, Herdr's main layout rearranged around git
and agents:

```
┌──────────────┬────────────────────────────────────────────────────────┐
│ brand        │ tabs                                                   │
├──────────────┼─────────────────────────────────────────┬──────────────┤
│ spaces       │                                         │  Files /     │
│              │  terminal panes                         │  Changes     │
├──────────────┤                                         │  panel       │
│ agents       │                                         │  (hidden     │
├──────────────┤                                         │  until you   │
│ tiger·octopus│                                         │  open it)    │
├──────────────┼─────────────────────────────────────────┴──────────────┤
│ footer       │ session bar                                            │
└──────────────┴────────────────────────────────────────────────────────┘
```

- **Sidebar** (268 px): the logo row, then the spaces and agents lists sharing
  the height, the two pixel-art creatures, and the Settings footer.
- **Work area**: Herdr 0.1.19's "sheet" look. The window, sidebar, tab bar and
  session bar share one colour (`chrome`), with no lines between them. Under
  the tabs, one rounded sheet holds the terminal panes (1 px apart) and the
  right panel. The active tab has the sheet's colour and curves into it, or
  takes the program's colour in a full-screen app. Pane headers (Herdr's
  `sheet-pane`) show the program, the folder and the branch. Panes you're not
  in fade slightly (`veil`).
- **Right panel** (368 px, hidden until you open it, inside the sheet): the Files panel
  or the Changes panel below. The **Files** and **Changes** buttons in the tab
  bar switch between them. **Toggle right panel** in the command palette shows or hides it.
- **Settings › Look** lists the layout's options, the same four as Herdr's own
  layout: *Pane gaps* (cards with a gap between panes, instead of 1 px lines),
  *Sidebar button* (fold to the rail, or hide; `cmd-b` or the tab bar's
  sidebar button brings it back), *Space marks* (a colour dot or the space's
  letter) and *Helpers* (whether an agent's sub-agents start folded).
- **Session bar** (28 px): along the bottom of the work area, in place of
  Herdr's status bar.

### Mods

#### `herdr-tsugliani-changes`: Changes panel

The right panel's git view, with three tabs:

- *Uncommitted*: what Herdr's own Changes panel shows, with the commit box.
- *Branch*: your branch against a base, like `git diff main...HEAD`. Pick
  either side from your local and remote branches, and optionally include
  uncommitted work.
- *History*: the last 300 commits; open one to see its files and diffs.

The mouse's back button closes an open branch menu, goes from an open commit
back to the list, or else back to the tab you were on before.

Files show as a folder tree or a flat list. The panel shows no diffs itself:
clicking a file shows its diff in a preview tab, reused for the next click.
**Open in tab ↗** opens the whole diff, every file, in a tab. Both kinds of tab
close themselves once left unseen for 2 minutes (see below).

#### `herdr-tsugliani-files`: Files panel

A clone of Herdr's Files panel. Files and folders get colour icons by type
(Material Icon Theme, MIT, as in cybertron288's file-icons), and a click opens
the file in a tab in the middle, not in the narrow panel: syntax highlighting,
line numbers, your terminal font, a Reload button. Images show as images: SVG
(with an Image / Source switch), PNG, JPEG, GIF, WebP and BMP, on a remote
machine too (rasters up to 600 kB there). `image()` only reads from Herdr's own
folder, so each is copied into `data/herdr-tsugliani-files/images/` first (the
last 30 kept).

Right-click a file for **Open in $EDITOR** (a terminal tab in the tree's
folder, so the tree stays where it is, running `$VISUAL` or `$EDITOR` from your login shell on that machine,
else vim, nvim or vi), **Open in tab** and **Copy path**. An editor tab closes
when the editor quits, and, like the diff tabs, after 2 minutes unseen: for vim
and nvim, by pressing `Esc gQ q Enter` as you would. With unsaved changes they
refuse (E37), so the panel takes them back to Normal mode with `visual` and the
tab stays; other editors are never sent keys. File rows are a little
tighter than folder rows. Double-click a folder to make it the top of the
tree; the ↰ button in the header goes up one folder. Once the tree isn't on the
terminal's folder, a second button brings it back. The
header shows where the tree is (`~/git/herdr-config`, or the last two folders
when deeper; hover for the full path). Like the Changes panel's
diffs, it is one preview tab per space, reused for the next click, and it
closes itself after 2 minutes unseen. While it has the focus, the tree stays on
the folder it was showing. From a shell:
`herdr-app do tab.new '{"mod":"herdr-tsugliani-files","props":{"view":"x","root":"/path/to/repo","path":"README.md"}}'`.

#### `herdr-tsugliani-diff`: diff tabs

The tab the Changes panel opens a diff in. Not in the layout: it opens as a
tab. Inline by default, or side by side (**View** button, remembered for every
tab). Click a file header to fold it; `n`/`p` (or `j`/`k`) go to the next or
previous file, `r` refreshes. Diff tabs reload when the branches or your
uncommitted work change, and uncommitted diffs include new, untracked files.
See [Install](#install) to open one from a shell.

**Select with the mouse, copy, ask an agent.** It works like text: drag over the
code to select characters (across lines too, within one file), double-click a
word, triple-click a line, Shift-click to extend, click elsewhere or `Esc` to
clear. Press on the line numbers instead to select whole lines. In the side by
side view a selection stays on the side it started on. Characters are placed by
measuring the code font, so lines with tab characters can be off by a few
columns.

**Copy** and **Ask about…** sit in the header (also `⌘C`/`c` and `a`). With a
selection they take it; with none, the whole diff of the tab. Copy gives the
selected characters as plain text, whole lines as a fenced `diff` block headed
by the file and line numbers, or the raw diff. **Ask** opens a dialog with a
preview, the agents to send to and a comment box; **Send** (`⌘↵`) types it all
into that agent's terminal with `hc send`, so it answers in its own session (on
another machine too). For a whole diff the message says what is compared, the
git command that shows it and the file list, and includes the diff itself up to
40,000 characters; past that the agent is told to run the command. The dialog
lists the agents in the diff tab's space; **All agents…** lists every one,
grouped Active (working, blocked, done), Idle and Inactive (idle over two
hours, as in the agents list), most recent first. With no agent in the space it
opens on the full list with none picked. A failed send keeps the dialog and your
comment, and says why.

**Auto-close.** A diff tab the Changes panel opened closes itself after 2
minutes unseen: while you're on another tab or another space. One you're
reading never closes, and coming back to it starts the 2 minutes over. Only the
device that opened it closes it (a tab in a remote machine's space is on every
device connected to it, and one that isn't showing it shouldn't close it under
you), and a space's last tab is left open, as closing it would close the
space. The time is `CLOSE_AFTER_MS` in `mods/herdr-tsugliani-diff/diff.js`.

#### `herdr-tsugliani-spaces`: spaces with folders

A clone of Herdr's spaces list that adds **folders** inside each machine's
section. The folder button in a machine's header (or in the Spaces header when
there's only this computer) makes one and asks for its name. Click a folder to
fold it; right-click it to rename or delete it (its spaces just come back out).
Drag a space onto a folder, or onto a space inside one, to put it in; drag it
onto a loose space, or onto "Out of folder" while dragging, to take it out.

Each machine keeps its folders next to its spaces, in a small document on its
own Herdr core. Every device connected to a machine with this repo installed
shows the same folders, and a change on one shows on the others within
seconds. Herdr without this repo shows the same spaces as a plain list. Folded
or open is per screen.

#### `herdr-tsugliani-agents`: agents list

A clone of Herdr's agents list. An agent's title goes on a second line under
its space name, the full width of the row, instead of being squeezed beside the
name and cut short. Agents idle for two hours (not pinned, not the one you're
on) move to an **Inactive** section at the bottom, faded and folded until you
open it; any activity brings them back.

Right-click an agent for its menu. On a Claude Code session, **Copy session
name** (`zpodweb-43`) gives the name other Claude sessions message it by, with
`SendMessage({to: "zpodweb-43", …})`; the mod reads it from Claude Code's
`~/.claude/sessions/<pid>.json`, on the agent's own machine. **Copy agent ID**
gives its Herdr address (`t7`, or `zboxdev/t1` on another machine), what
`hc read` and `hc send` take. **Copy hand-off note** is a sentence to paste into
another session telling it to work with that agent: through SendMessage for a
Claude session, through `hc` otherwise.

It also puts a **badge on the Dock icon**: how many agents are waiting on you
(blocked, or done and not looked at yet). The count is updated every 2 s,
including while the sidebar is hidden or Herdr is in the background.

**Claude Code sessions restart onto an installed update by themselves.** When a
session's footer says *✔ Update installed*, the mod quits it with `/exit` and
starts it again in the same terminal with the same command line plus
`--resume <session id>`, so the conversation carries on in the new version. It
works on other machines too (zboxdev). Claude Code's own `/restart` isn't used:
it refuses while Remote Control is connected. Once a minute, at most one
session, and only one that:

- has been idle (or done, and you've looked at it) for 3 minutes, and isn't the
  pane you're on while Herdr is the app in front;
- has nothing in its prompt but a greyed-out suggested prompt. `/exit` would lose
  a draft; a suggestion is told apart by the cursor, which sits before it (after
  typed text). That needs the terminal's view: one Herdr hasn't shown since it
  started still waits;
- has no sub-agents running, and no background shell started in the last hour.
  Shells older than that count as stuck and are killed, with what runs under
  them, just before `/exit`;
- was started with flags the mod knows. A prompt given on the command line would
  be sent again, so such a session is left alone.

A session with Remote Control connected comes back with `--remote-control`, on
the same link; one without it doesn't get it. If `/exit` asks about an unsent
feedback draft, Esc discards it. A session that doesn't quit within 45 s, or
doesn't start again, is left alone for a day. The session id and Remote Control
come from Claude Code's `~/.claude/sessions/<pid>.json`. The code is
`mods/herdr-tsugliani-agents/restart.js`.

#### `herdr-tsugliani-tabs`: tab bar

A clone of Herdr's tab bar that shows when a shell tab is running a command: a
spinner in the accent color takes the icon's place, and a tab Herdr numbered
shows the command beside its number (`⟳ 2 · build.sh`) until it ends. A tab you
named keeps its name; hovering the spinner names the command. The command is
the title your shell gave it, else its command line. Agents keep Herdr's own
working spinner. Editors, pagers, monitors and `ssh` don't count, since you sit
in those for hours.

#### `herdr-tsugliani-session-bar`: session bar

The bottom bar, from
[cybertron288/herdr-mods](https://github.com/cybertron288/herdr-mods/tree/main/session-bar)
(MIT).

**Left:** the focused pane's folder, branch, commits to push and pull, changed,
staged and conflicted files, and stashes. The changed chip opens the Changes
panel. It works on remote machines too: git runs where the space is.

**Right:** Claude Code's usage, drawn after
[nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits)
(MIT).

- The account's 5-hour and weekly limits, whatever pane is focused. Each is a
  bar with a tick for the time already passed (bar past the tick: you're using
  it up too fast): green under 70%, amber from 70%, red from 90%, with the time
  to reset from amber on.
- While the focused pane runs Claude Code, also its model, effort and context
  meter (amber from 80%, red from 95%).
- After the model, its writing speed (`63 tok/s`), estimated per reply. Claude
  Code reports no speed, so it is the reply's output tokens over the time spent
  waiting for it, first token and thinking included. Replies under 100 tokens
  (mostly tool calls) are left out.

Rest the pointer on them for the full card, which adds the session's average
speed; a reading older than 15 minutes is dimmed. The card also has a
sparkline of the total tok/s across every working agent over the last 30
minutes, one bar per 30 seconds. It shows the peak and the average; hover a bar
for its value. The history survives a mod reload, and there are gaps where Herdr
wasn't running. **Reset tok/s history** in the command palette clears it.

No plugin: Claude Code's own status line feeds it. `./herdr.sh install` points
`statusLine` in `~/.claude/settings.json` at the mod's `claude-statusline.sh`
(needs `jq`), which writes the numbers to `~/.local/state/herdr-session-bar/`.
It does the same on each connected machine that has Claude Code (the script
goes to `~/.local/share/herdr-tsugliani-session-bar/` there), and for a pane on
one of them the bar reads that machine's numbers every few seconds; the limits
are the freshest any machine reported. Numbers appear after each session's next
reply (Claude Code reads the setting on the fly). `./herdr.sh uninstall` puts
the previous `statusLine` back everywhere.

#### `herdr-tsugliani-brand`: logo row

The sidebar's top row: the Herdr logo, search, and the sidebar toggle. It
leaves room for the macOS window buttons at any zoom; Herdr's own puts the logo
under them below zoom 1.

#### `herdr-tsugliani-footer`: sidebar footer

The sidebar's bottom row, on one line: Settings, and Add machine as a `+` at
its right end. The `+` opens `herdr-tsugliani-machine-add`.

#### `herdr-tsugliani-machine-add`: add a machine as any user

A clone of Herdr's Add machine dialog that adds a **Connect as** field next to
the ssh config hosts. Leave it empty to log in as the `User` from
`~/.ssh/config`, or type a user to add `user@host` instead. That way you can add
the same host once for each user. If a machine with the host's name already
exists, the new one is called `<host>-<user>`. You can also type `user@host` in
the field at the bottom. The command palette has it too: **Add a machine…**.

#### `herdr-tsugliani-links`: localhost links from remote machines

A link handler with no view. Cmd-click a `localhost`, `127.0.0.1`, `0.0.0.0`
or `[::1]` link printed in a remote machine's terminal (a dev server on
zboxdev, say), and it opens on this Mac through an SSH tunnel to that machine,
instead of this Mac's own localhost, where nothing is listening. The local port
is the remote one if it's free (ports under 1024 use 8000 + port), otherwise the
next free one. A toast says which port when a tunnel opens. Tunnels are plain
`ssh -f -N -L` processes, so they stay up and get reused on the next click.
**Close port tunnels** in the command palette ends them all. Links in local
terminals open as usual. The layout's `link_handlers` turns the handler on.

#### `herdr-tsugliani-tiger` and `herdr-tsugliani-octopus`: pixel-art creatures

A small row above Settings with two creatures side by side: a tiger that
breathes, swishes its tail and blinks, and a purple octopus that bobs, ripples
its tentacles, blinks and lets bubbles rise. No image and no timer: each pixel
is a block glyph of JetBrains Mono, one text layer per color, stepped natively
by Herdr's frame clock, so they stay crisp at any zoom and shrink with the
sidebar.

### Theme: `herdr-tsugliani-theme`

**Catppuccin Mocha** (`themes/herdr-tsugliani-theme.json`): the official
palette for terminals, and Herdr's panel colors mapped onto it (mantle bars,
crust canvas, mauve accent). The layout doesn't set it; `./herdr.sh install`
switches to it, and Settings > Look picks another.

### Keys: `keys.json`

The whole keymap in one file, to read and change: Herdr's default keys, plus
`alt-shift-\` (split right), `alt--` (split down), `cmd-alt-1`…`9` (jump to the
n-th agent, in the agents list's order) and `ctrl-cmd-arrows` (resize the
focused pane by moving its nearest border 40 px; next to `cmd-alt-arrows`, which
moves focus, and `cmd-alt-shift-arrows`, which swaps panes). `global` keys work
everywhere; `terminal` keys only while a terminal has focus. Each maps a key
to a Herdr command (`herdr-app commands` lists them), or `send:<text>` to type
into the terminal.

`./herdr.sh install` replaces Herdr's own `keys.json` with it, so a key removed
here is removed there too. Like the mods and layouts, it stops if Herdr's file
differs (a key changed in Herdr's settings): `./herdr.sh pull` brings that
change here first, or `--force` replaces it (with a backup). The first install
keeps Herdr's file as `~/.config/herdr-app/backups/keys.prev.json`, and
`./herdr.sh uninstall` puts it back.

## Install

Needs Herdr running at least once (it creates `~/.config/herdr-app`).

```sh
git clone <this repo> && cd herdr-config
./herdr.sh install        # macOS, Linux: copies layouts/, themes/, mods/ and keys.json into Herdr, and switches to herdr-tsugliani-git and Catppuccin Mocha
```

```powershell
.\herdr.ps1 install      # Windows: the same, from PowerShell (see On Windows below)
```

Both take the same commands: `install [--force]`, `pull`, `status`, `uninstall`.

`ctrl-shift-l` (`cmd-shift-l` on macOS) cycles back to your previous layout.
`./herdr.sh uninstall` removes everything this repo installed and restores
Herdr's previous keys. Merging the keys needs `jq`.

Installing never overwrites a different file of the same name: it stops and
lists them. `./herdr.sh install --force` replaces them and keeps a copy in
`~/.config/herdr-app/backups/<time>/`.

### On Windows

Needs:

| What | Why | Install |
|------|-----|---------|
| [Git for Windows](https://gitforwindows.org) | `git` for the git mods, `sh` for the mods' scripts and `bash` for the statusLine script | `winget install Git.Git` (or `scoop install git`) |
| `jq` | the statusLine script (the session bar's Claude usage) | `winget install jqlang.jq` (or `scoop install jq`) |

Install from PowerShell with `.\herdr.ps1 install`. It does what `herdr.sh` does on
macOS, in PowerShell, so the installer itself needs neither bash nor jq. When Git or jq
is missing, it offers to install it with winget. Don't run `.\herdr.sh` from
PowerShell: Windows opens a `.sh` in the app it's associated with (an editor)
instead of running it. If Windows refuses to run scripts, use
`powershell -ExecutionPolicy Bypass -File .\herdr.ps1 install`.

Claude Code's statusLine runs the session bar's script through Git's `bash.exe`
by its full path (a Scoop Git through its `current` link). The default home is
`~/.config/herdr-app` (`C:\Users\<you>\.config\herdr-app`); if Herdr keeps it
elsewhere, set `HERDR_APP_HOME`. If `herdr-app` isn't on PATH, the install can't
switch layout and theme: pick `herdr-tsugliani-git` and `herdr-tsugliani-theme`
in Settings › Look.

The mods' local scripts are sh. On native Windows (WSL off in Settings ›
Machines), they run with Git's `sh.exe`. The mods find it next to `git` on PATH,
or in `C:\Program Files\Git`, so Git's `usr\bin` doesn't need to be on PATH.
With WSL on, they run in the distro. Copying uses Herdr's clipboard, or
PowerShell's `Set-Clipboard` for a whole diff. Image sizes come from .NET
instead of `sips`.

Not on Windows:

- Restarting idle Claude Code sessions onto an update (Agents). It reads and
  stops processes with `ps`, `pgrep` and `kill`. It stays on under WSL, where
  those exist.
- The SSH tunnels for remote `localhost` links (Remote links). Links open as
  usual, and *Close port tunnels* says there are none.
- Natively, Ask sends a whole diff only up to 24,000 characters, not 40,000:
  that's the limit of a Windows command line. Past it, the agent gets the
  command and the file list, as it does over 40,000 elsewhere.
- WebP images show at a default size: .NET can't read them.

Under WSL (untested), the session bar shows Claude usage only if Herdr's
`home()` there is the distro's home, where the statusLine script writes.

Open a diff tab from a shell:

```sh
herdr-app do tab.new '{"mod":"herdr-tsugliani-diff","name":"diff main","props":{"folder":"/path/to/repo","base":"main"}}'
```

Props: `folder`, `on` (a machine from `hc machine ls`), `base`, `compare`
(default `HEAD`), `withWork`, `commit`, `working`, `file` (only that file),
`closeAfter` (auto-close after that many ms unseen, `0` never). Without
`folder` it uses the space's first terminal; without `base`, `main` or
`master`. A tab opened from a shell doesn't auto-close: only tabs the Changes
panel opened on this device are registered for it.

## Changing it

Herdr hot-reloads files in `~/.config/herdr-app`, not in this repo (it
doesn't reload a symlinked mod folder), so:

- edit the installed copy (or ask an agent to: Herdr's `AGENTS.md` points it
  there), then `./herdr.sh pull` to bring the change here and commit it, or
- edit here, then `./herdr.sh install --force`.

The same goes for keys: change one in Herdr's `keys.json` and
`./herdr.sh pull` copies the whole keymap back here, or edit `keys.json` here
and `./herdr.sh install --force`.

`./herdr.sh status` shows what differs between this repo and Herdr.
`node --test` tests the diff parser (`mods/herdr-tsugliani-diff/diff.js`), the
tiger's and octopus's frames (`sprite.js` in their mods), the tab bar's running
check (`mods/herdr-tsugliani-tabs/running.js`), the spaces folders
(`mods/herdr-tsugliani-spaces/folders.js`), the session bar's
status line script and usage helpers (`mods/herdr-tsugliani-session-bar/`) and
the agents list's Claude Code restart checks
(`mods/herdr-tsugliani-agents/restart.js`).

## Sharing on herdr.dev

The repo is laid out as a Herdr layout (`layouts/`, `themes/`, `mods/`,
`RECIPE.md`, `preview.png`). The preview is the layout in use, with the
Catppuccin Mocha theme. Push it to a public GitHub repo and add the topic
`herdr-layout`; it shows up at herdr.dev/layouts within the hour.

## Credits

Built on other people's work:

- **[Herdr](https://herdr.dev)**: the layout starts from Herdr's `main` layout
  (0.1.13), with the 0.1.19 sheet look and Settings › Look options brought over
  from its later `main`, and its `sheet-pane` header mod used as shipped.
  `herdr-tsugliani-changes`, `-spaces`, `-agents` and `-tabs` are clones of
  Herdr's shipped `changes`, `spaces`, `agents` and `tabs` mods (0.1.13, with
  the fixes of 0.1.20 merged in), `herdr-tsugliani-files` of `files` (0.1.20),
  and `herdr-tsugliani-machine-add` of `machine-add`. `herdr-tsugliani-brand`
  and `-footer` are split from its `workspace-chrome` mod (0.1.13). The tab
  bar's curved tab feet (`foot-left.svg`, `foot-right.svg`) come from Herdr's
  `sheet-tabs` mod. Each mod's `mod.json` records what it was cloned from.
- **[Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme)**
  (MIT, © Material Extensions): the file and folder icons of the Files panel
  and its file tabs.
- **[cybertron288/herdr-mods](https://github.com/cybertron288/herdr-mods/tree/main/file-icons)**
  `file-icons` (MIT): how the Files panel picks an icon for a path, and the
  icon table it reads.
- **[Srv-02/herdr-filerpro](https://github.com/Srv-02/herdr-filerpro)** (Filer
  Pro, MIT, © Michael Mayer): the Files panel's icon lookup and table are taken
  from its copy of file-icons; its image preview gave the idea for SVGs and
  images in the file tab; and it brought the Lucide glyphs below.
- **[Lucide](https://github.com/lucide-icons/lucide)** (ISC; glyphs from
  [Feather](https://github.com/feathericons/feather), MIT): the Files panel's
  reload, up and back buttons.

  `mods/herdr-tsugliani-files/THIRD_PARTY_NOTICES.md` has the full licence texts
  for these four.
- **[cybertron288/herdr-mods](https://github.com/cybertron288/herdr-mods/tree/main/session-bar)**:
  `herdr-tsugliani-session-bar` is its `session-bar` mod (at `34e7c33`, MIT,
  its `LICENSE` kept in the mod folder), renamed and extended with the Claude
  Code usage. `RECIPE.md` lists what changed from upstream.
- **[nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits)**
  (MIT): the session bar's usage meters and their card follow its design.
- **[Catppuccin](https://github.com/catppuccin/catppuccin)** (MIT): the theme
  is its Mocha palette.
- **[JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)** (OFL 1.1),
  bundled with Herdr: the tiger and octopus are drawn with its block glyphs.
