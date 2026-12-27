# Layout, mods, theme and keys

What [herdr-tsugliani-git](README.md) installs, piece by piece. Every mod is
`mods/herdr-tsugliani-<name>`; each is one piece of the window and works on its own.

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

| Mod | What it adds |
|-----|--------------|
| [`changes`](#changes-panel) | Right panel: uncommitted work, branch vs. base, and history |
| [`files`](#files-panel) | Right panel: file tree with icons; files and images open in a tab |
| [`diff`](#diff-tabs) | Full-tab diffs, inline or side by side; copy or ask an agent about a selection |
| [`spaces`](#spaces) | Spaces list with folders, shared by every device |
| [`agents`](#agents) | Agents list with titles on their own line, an Inactive section, a Dock badge, auto-restart of Claude Code onto updates |
| [`tabs`](#tab-bar) | Tab bar that shows the command a shell tab is running |
| [`session-bar`](#session-bar) | Bottom bar: git status and Claude Code usage, speed and limits |
| [`links`](#remote-localhost-links) | Opens a remote machine's `localhost` links through an SSH tunnel |
| [`machine-add`](#add-a-machine-as-any-user) | Add machine dialog with a *Connect as* user |
| [`brand`](#sidebar-logo-row-and-footer), [`footer`](#sidebar-logo-row-and-footer) | Sidebar's logo row and Settings row |
| [`tiger`, `octopus`](#pixel-art-creatures) | Two animated pixel-art creatures above Settings |

## The layout

`layouts/herdr-tsugliani-git.json`:

- **Sidebar** (268 px): the logo row, the spaces and agents lists sharing the
  height, the two creatures, and the Settings footer.
- **Work area**: Herdr 0.1.19's "sheet" look. The window, sidebar, tab bar and
  session bar share one colour (`chrome`) with no lines between them. Under the
  tabs, one rounded sheet holds the terminal panes (1 px apart) and the right
  panel. The active tab has the sheet's colour and curves into it. Pane headers
  (Herdr's `sheet-pane`) show the program, folder and branch; panes you're not
  in fade slightly.
- **Right panel** (368 px, hidden until opened): Files or Changes. The **Files**
  and **Changes** buttons in the tab bar switch between them; **Toggle right
  panel** in the command palette shows or hides it.
- **Session bar** (28 px): along the bottom, in place of Herdr's status bar.
- **Settings › Look** has the same four options as Herdr's own layout: *Pane
  gaps*, *Sidebar button* (fold to the rail, or hide; `cmd-b` brings it back),
  *Space marks* (colour dot or letter) and *Helpers* (sub-agents start folded).

## Mods

### Changes panel

`herdr-tsugliani-changes`, the right panel's git view, with three tabs:

- **Uncommitted**: what Herdr's own Changes panel shows, with the commit box.
- **Branch**: your branch against a base, like `git diff main...HEAD`. Pick
  either side from local and remote branches, optionally with uncommitted work.
- **History**: the last 300 commits; open one to see its files and diffs.

Files show as a folder tree or a flat list. Clicking a file shows its diff in a
preview tab (reused for the next click); **Open in tab ↗** opens every file's
diff in one tab. The mouse's back button closes an open branch menu, goes from
a commit back to the list, or back to the previous tab.

### Files panel

`herdr-tsugliani-files`, a clone of Herdr's Files panel:

- Colour icons by file type (Material Icon Theme).
- A click opens the file in a tab in the middle: syntax highlighting, line
  numbers, your terminal font, a Reload button.
- Images show as images: SVG (with an Image / Source switch), PNG, JPEG, GIF,
  WebP and BMP, on remote machines too (up to 600 kB there).
- Double-click a folder to make it the top of the tree; **↰** goes up one
  folder, and a second button brings the tree back to the terminal's folder.
- Right-click a file for **Open in $EDITOR** (a terminal tab running `$VISUAL`,
  `$EDITOR`, else vim/nvim/vi, on that machine), **Open in tab** and **Copy
  path**.

Like the diff tabs, a file tab is one preview tab per space, and it closes
itself after 2 minutes unseen. An editor tab closes when the editor quits; for
vim and nvim also after 2 minutes unseen, unless there are unsaved changes.

### Diff tabs

`herdr-tsugliani-diff`, the tab the Changes panel opens a diff in:

- Inline or side by side (**View**, remembered). Click a file header to fold it.
- Keys: `n`/`p` (or `j`/`k`) next/previous file, `r` refresh, `c` copy, `a` ask.
- Reloads when branches or uncommitted work change; uncommitted diffs include
  new untracked files.

**Select, copy, ask an agent.** Drag over code to select characters,
double-click a word, triple-click a line, Shift-click to extend; press on the
line numbers to select whole lines. **Copy** (`⌘C`/`c`) and **Ask about…**
(`a`) take the selection, or the whole diff without one. **Ask** opens a dialog
with a preview, a choice of agents and a comment box; **Send** (`⌘↵`) types it
into that agent's terminal with `hc send`, so it answers in its own session (on
another machine too). A whole diff is included up to 40,000 characters; past
that the agent gets the git command and the file list.

**Auto-close.** A diff tab the Changes panel opened closes after 2 minutes
unseen. One you're reading never closes, only the device that opened it closes
it, and a space's last tab stays. The time is `CLOSE_AFTER_MS` in
`mods/herdr-tsugliani-diff/diff.js`.

### Spaces

`herdr-tsugliani-spaces`, Herdr's spaces list with **folders** inside each
machine's section:

- The folder button in a machine's header (or the Spaces header) makes one.
- Click a folder to fold it; right-click to rename or delete it (its spaces
  just come back out).
- Drag a space onto a folder (or a space in it) to put it in; onto a loose
  space, or onto *Out of folder*, to take it out.

Folders are stored on each machine's own Herdr core, so every device connected
to it shows the same folders within seconds. Folding is per screen.

### Agents

`herdr-tsugliani-agents`, Herdr's agents list with:

- **Titles on their own line**, under the space name, instead of cut short
  beside it.
- **Inactive section**: agents idle for two hours (not pinned, not focused)
  move to the bottom, faded and folded; any activity brings them back. The idle
  time comes from each machine's core, so every device agrees.
- **Right-click menu**: *Copy session name* (what other Claude sessions message
  it by), *Copy agent ID* (its Herdr address, `t7` or `zboxdev/t1`, for `hc
  read` and `hc send`), *Copy hand-off note*.
- **Dock badge**: how many agents are waiting on you (blocked, or done and not
  looked at yet).
- **Auto-restart onto Claude Code updates** (macOS and Linux). When a session's
  footer says *✔ Update installed*, the mod sends `/exit` and starts it again
  with `--resume <session id>`, on remote machines too. Once a minute, at most
  one session, and only when it is safe:
  - idle (or done and seen) for 3 minutes, and not the pane you're on;
  - nothing in its prompt but a greyed-out suggestion;
  - no sub-agents running and no background shell started in the last hour
    (older ones count as stuck and are killed first);
  - started with flags the mod knows (a prompt on the command line would be
    sent again).

  Remote Control comes back if it was on. A session that doesn't quit within
  45 s, or doesn't come back, is left alone for a day. The code is
  `mods/herdr-tsugliani-agents/restart.js`.

### Tab bar

`herdr-tsugliani-tabs`, Herdr's tab bar showing when a shell tab runs a
command: a spinner replaces the icon, and a numbered tab shows the command
beside its number (`⟳ 2 · build.sh`) until it ends. Named tabs keep their name.
Editors, pagers, monitors and `ssh` don't count. It also holds the **Files** and
**Changes** buttons for the right panel.

### Session bar

`herdr-tsugliani-session-bar`, the bottom bar, from
[cybertron288/herdr-mods](https://github.com/cybertron288/herdr-mods/tree/main/session-bar).

**Left:** the focused pane's folder, branch, commits to push and pull, changed,
staged and conflicted files, and stashes. The changed chip opens the Changes
panel; ↑ ↓ open a push / pull menu. Works on remote machines too.

**Right:** Claude Code's usage:

- The account's **5-hour and weekly limits**, as bars with a tick for the time
  passed: green, amber from 70%, red from 90%.
- For a focused Claude Code pane: its **model, effort and context** meter.
- **tok/s**: while agents work, their writing speed added up (Σ for more than
  one). Hidden when nothing is working.

Rest the pointer on them for the card: every number and reset time, the
session's own speed, a 30-minute sparkline of the total tok/s, and **Working
now**, the list of working agents with their speeds. Click one to go to it.
**Reset tok/s history** in the command palette clears the sparkline.

**Usage by model, machine and project**, the card's last button, opens the Usage
tab: your 5-hour and weekly limits, then cost, replies, tokens and cache savings
over 7, 14 or 30 days, cost per day, the hours you use it, and a page per machine
and per model. It reads Claude Code's transcripts here and on connected machines
(needs `jq`) every 15 minutes while open.
Costs are estimates at Anthropic's API list prices, kept in `usage.js`.

No plugin: Claude Code's own `statusLine` feeds it. `install` points it at the
mod's `claude-statusline.sh` (needs `jq`), here and on connected machines with
Claude Code; numbers appear after each session's next reply. A machine with its own
install of this config is left alone: update it there. `uninstall` puts your previous
`statusLine` back.

### Remote localhost links

`herdr-tsugliani-links` (macOS and Linux). Cmd-click a `localhost`,
`127.0.0.1`, `0.0.0.0` or `[::1]` link in a remote machine's terminal (a dev
server on zboxdev, say) and it opens here through an SSH tunnel to that
machine. The local port is the remote one if free (under 1024: 8000 + port),
else the next free one. Tunnels are reused; **Close port tunnels** in the
command palette ends them all.

### Add a machine as any user

`herdr-tsugliani-machine-add`, Herdr's Add machine dialog with a **Connect
as** field: empty logs in as the `User` from `~/.ssh/config`, or type a user to
add `user@host`, so the same host can be added once per user (named
`<host>-<user>`). Also in the command palette: **Add a machine…**.

### Sidebar logo row and footer

`herdr-tsugliani-brand`: the logo, search and sidebar toggle, clear of the
macOS window buttons at any zoom. `herdr-tsugliani-footer`: Settings, with Add
machine as a `+` at its right end.

### Pixel-art creatures

`herdr-tsugliani-tiger` and `herdr-tsugliani-octopus`: a tiger that breathes,
swishes its tail and blinks, and a purple octopus that bobs and blows bubbles.
Each pixel is a JetBrains Mono block glyph, stepped by Herdr's frame clock, so
they stay crisp at any zoom.

## Theme and keys

**Theme** (`themes/herdr-tsugliani-theme.json`): Catppuccin Mocha, with Herdr's
panel colours mapped onto it (mantle bars, crust canvas, mauve accent).
`install` switches to it; Settings › Look picks another.

**Keys** (`keys.json`): Herdr's whole keymap in one file, plus:

| Key | Action |
|-----|--------|
| `alt-shift-\` | split right |
| `alt--` | split down |
| `cmd-alt-1`…`9` | jump to the n-th agent in the agents list |
| `ctrl-cmd-arrows` | resize the focused pane (40 px) |

`install` replaces Herdr's `keys.json` with it (the first install keeps yours as
`backups/keys.prev.json`, and `uninstall` puts it back). `herdr-app commands`
lists the commands a key can map to.

## Opening tabs from a shell

```sh
herdr-app do tab.new '{"mod":"herdr-tsugliani-diff","name":"diff main","props":{"folder":"/path/to/repo","base":"main"}}'
herdr-app do tab.new '{"mod":"herdr-tsugliani-files","props":{"view":"x","root":"/path/to/repo","path":"README.md"}}'
```

Diff props: `folder` (default: the space's first terminal), `on` (a machine
from `hc machine ls`), `base` (default `main` or `master`), `compare` (default
`HEAD`), `withWork`, `commit`, `working`, `file`, `closeAfter` (ms unseen
before auto-close, `0` never). Tabs opened from a shell don't auto-close.
