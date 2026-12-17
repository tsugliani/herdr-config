// herdr-tsugliani-files: Herdr's Files panel (0.1.20), with these changes:
// - A click opens the file in a tab in the middle, not in the 368 px panel: the space's
//   preview tab, reused for the next click (like the Changes panel's diffs). It closes
//   itself after CLOSE_AFTER_MS unseen, on the device that opened it. While it has the
//   focus, the tree stays on the folder it showed (a mod pane has no folder of its own).
// - File and folder icons from Material Icon Theme (MIT), looked up as in file-icons by
//   cybertron288 (MIT), by way of Filer Pro (MIT). See THIRD_PARTY_NOTICES.md.
// - SVGs and images drawn in the file tab; a right-click menu (Open in $EDITOR, Open in
//   tab, Copy path); an up-a-folder button; editor tabs closed when idle (see below).
// props: { bare? } the panel; { view: token } a file tab, showing what the panel last put in
// shared(PREVIEW)[token]; { view, root, path, on? } a file tab opened on that file.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { spaces, panes, focused, readTextFile, watchFolder, theme, settings, window, props, run, shared, setShared, appHome, writeTextFile, openOverlay, closeOverlay, hc, terminals, notify } from "herdr";
import { exec, shPath, localSh, isWindows, POWERSHELL, psQuote } from "./platform.js";
import { icon } from "./icons.js";

const MOD = "herdr-tsugliani-files";
// The right-click menu's "Open in tab", for the panel (only it keeps the preview tab).
const ACTION = "herdr-tsugliani-files.action";

// "Open in $EDITOR": the user's editor in a tab, through their login shell so $VISUAL /
// $EDITOR from their shell config count, on whichever machine the space is on; with
// neither set: vim, nvim, then vi. herdr-core runs it (hc run) and Herdr gives that
// terminal a tab (terminal.keep): tab.new would wrap it in a shell that stays after the
// editor quits. It starts in the tree's own folder (root), not the file's: the tree follows
// the focused terminal's folder, so it stays where it is.
const PICK_EDITOR = 'e="${VISUAL:-${EDITOR:-}}"; if [ -z "$e" ]; then for c in vim nvim vi; do command -v "$c" >/dev/null 2>&1 && { e=$c; break; }; done; fi';
const viaShell = (script) => `exec "\${SHELL:-/bin/sh}" -ilc '${script}' sh "$1"`;
async function openInEditor({ root, on, path }) {
  const file = on ? under(root, path) : shPath(under(root, path));
  // Which editor, for the auto-close below (the last line: a login shell may print first).
  const which = await exec("sh", ["-c", viaShell(`${PICK_EDITOR}; printf "\\n%s\\n" "$e"`), "sh", file], { on, timeout: 15000 }).catch(() => null);
  const editor = (which?.stdout.trim().split("\n").pop() ?? "").split(/\s+/)[0].split(/[\\/]/).pop().replace(/\.exe$/i, "");
  const r = await hc(["run", "--bg", "--json", "--no-parent", "--cwd", root, ...(on ? ["--on", on] : []), "--",
    on ? "sh" : await localSh(), "-c", viaShell(`${PICK_EDITOR}; exec $e "$1"`), "sh", file]);
  const term = JSON.parse(r.stdout || "{}").address;
  if (!term) throw new Error(r.stderr || r.stdout || "hc run failed");
  return { term, editor };
}

// Editor tabs close like the file tab, after CLOSE_AFTER_MS unseen, but only by asking the
// editor to quit as a person would: Esc, gQ (Ex mode, letters only: hc keys has no ":"),
// q, Enter. vim and nvim refuse with unsaved changes (E37); then "visual" takes them back
// to Normal mode and the tab stays, to be asked again after the next unseen stretch.
// Other editors aren't sent keys (they'd type them): their tabs stay open until they quit.
const VIMS = new Set(["vim", "nvim", "vi"]);
const QUIT_KEYS = ["esc", "g", "shift+q", "q", "enter"], BACK_KEYS = ["v", "i", "s", "u", "a", "l", "enter"];
const PREVIEW = "herdr-tsugliani-files.preview", TABS = "herdr-tsugliani-files.tabs";
const CLOSE_AFTER_MS = 2 * 60000, NEW_TAB_MS = 10000, NEW_TAB_STEP = 200;

// tab.new answers nothing, and the tab shows up in spaces() a moment later: watch the
// space for a tab that wasn't there, then hand its id to `done`.
function whenNewTab(cx, spaceId, before, done, left = NEW_TAB_MS / NEW_TAB_STEP) {
  const fresh = spaces().find((s) => s.id === spaceId)?.tabs.find((t) => !before.has(t.id));
  if (fresh) return done(fresh.id);
  if (left > 0) cx.timer.after(NEW_TAB_STEP, (c) => whenNewTab(c ?? cx, spaceId, before, done, left - 1));
}

// "gone": the tab no longer exists; "seen": shown now; "close": unseen for `after` ms; else
// "wait". A space's last tab waits for good: closing it would close the space.
function idleVerdict(all, tabId, lastSeen, now, after = CLOSE_AFTER_MS) {
  const space = all.find((s) => (s.tabs ?? []).some((t) => t.id === tabId));
  if (!space) return "gone";
  if (space.active && space.tabs.find((t) => t.id === tabId).active) return "seen";
  if (space.tabs.length === 1) return "wait";
  return now - lastSeen >= after ? "close" : "wait";
}

// The registry (token -> tab id, this device's tabs) without tabs that no longer exist.
function registered(tabs, all, token, tabId) {
  const live = new Set(all.flatMap((s) => (s.tabs ?? []).map((t) => t.id)));
  const out = Object.fromEntries(Object.entries(tabs ?? {}).filter(([, id]) => live.has(id)));
  if (token && tabId) out[token] = tabId;
  return out;
}

// What each file tab shows, by token; the last 20 kept.
function publish(token, target) {
  const all = { ...(shared(PREVIEW) ?? {}), [token]: { ...target, n: Date.now() } };
  setShared(PREVIEW, Object.fromEntries(Object.entries(all).sort((a, b) => b[1].n - a[1].n).slice(0, 20)));
}

// Images: drawn with image(), which only reads from Herdr's own folder, so the file is
// copied into CACHE first (a fresh name each time: the image loader caches by path).
// Remote rasters come over as base64 in exec's output, so they're capped at RASTER_MAX.
const CACHE = "data/herdr-tsugliani-files/images", RASTER_MAX = 600 * 1024, KEEP = 30;
const RASTER = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);
const extOf = (path) => { const n = path.split("/").pop().toLowerCase(); return n.includes(".") ? n.split(".").pop() : ""; };

// An SVG's own size: width/height, else its viewBox.
function svgSize(text) {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0] ?? "";
  const num = (name) => { const m = new RegExp(`\\b${name}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`, "i").exec(tag); return m ? Number(m[1]) : null; };
  let w = num("width"), h = num("height");
  const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
  if ((!w || !h) && vb) { w = Number(vb[1]); h = Number(vb[2]); }
  return w && h ? { w, h } : { w: 256, h: 256 };
}

// Dark or light, from the theme's background, for the icons' light variants.
function isDark(t) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(t.background ?? "");
  return !m || (0.299 * parseInt(m[1], 16) + 0.587 * parseInt(m[2], 16) + 0.114 * parseInt(m[3], 16)) < 140;
}

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

// Where the tree last looked in each space: kept while one of our file tabs has the focus.
const lastAt = new Map();
function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  if (pane && !pane.terminal && pane.mod === MOD && lastAt.has(space?.id)) return lastAt.get(space?.id);
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const at = { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
  lastAt.set(space?.id, at);
  return at;
}
// The tree's top folder when it isn't the focused terminal's own: per place (its
// location's JSON -> path), set by the up button and by double-clicking a folder.
const roots = new Map();
// The header's folder: ~ for home, and only its last two folders when deeper.
function shortPath(path) {
  if (!path) return "";
  const p = path.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~"), parts = p.split("/").filter(Boolean);
  return parts.length <= 3 ? (p.startsWith("/") ? "/" : "") + parts.join("/") || "/" : `…/${parts.slice(-2).join("/")}`;
}
const parentOf = (path) => path.replace(/\/[^/]*\/?$/, "") || "/";
// The folder the tree shows: the focused terminal's, or the one chosen there.
function place() {
  const at = location(), raw = JSON.stringify(at), chosen = roots.get(raw) ?? null;
  return { ...at, cwd: chosen ?? at.cwd, raw, chosen };
}
const key = () => { const p = place(); return JSON.stringify([p.raw, p.chosen]); };
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

// "pixelWidth: n" / "pixelHeight: n" lines, or null: sips on macOS, .NET's System.Drawing on
// Windows (no WebP there: it shows at the default size). The file is under appHome(), a
// Windows path even in WSL, so PowerShell reads it as it is.
function imageSize(file) {
  if (!isWindows()) return exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file]).catch(() => null);
  const script = `Add-Type -AssemblyName System.Drawing; $i = [System.Drawing.Image]::FromFile(${psQuote(file)}); "pixelWidth: $($i.Width)"; "pixelHeight: $($i.Height)"; $i.Dispose()`;
  return exec(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", script]).catch(() => null);
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    if (props()?.menu) return;
    const view = props()?.view;
    if (view) {
      // A file tab: follows the panel's picks, closes itself once left unseen.
      this.view = view; this.gen = 0; this.lastSeen = Date.now();
      this.follow(cx);
      cx.timer.every(150, cx => this.follow(cx));
      cx.timer.every(15000, () => this.closeIfIdle());
      return;
    }
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
    // Editor tabs this panel opened: tab id -> { term, seen } (kept across reloads).
    try { this.editors = JSON.parse(localStorage.getItem("editors") ?? "{}") ?? {}; } catch { this.editors = {}; }
    cx.timer.every(15000, cx => this.closeIdleEditors(cx));
  }

  refreshIfDue(cx) {
    const act = shared(ACTION);
    if (act && act.n !== this.acted && act.space === spaces().find(s => s.active)?.id && act.root === this.root) {
      this.acted = act.n;
      if (act.kind === "editor") this.edit(act, cx); else this.pick(act.path, cx);
    }
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = place(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, open: this.open });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.open = saved?.open ?? null; this.error = null; this.limited = false;
      this.loading = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // The panel: a click shows the file in the space's file tab: opened the first time,
  // reused after (remembered per space, across restarts). Until the new tab shows up, it is
  // remembered without its id ("at": when asked for), so clicks meanwhile go to it too.
  pick(path, cx) {
    const space = spaces().find(s => s.active);
    if (!space || !this.root) return;
    this.open = path;
    const name = path.split("/").pop(), key = `preview:${space.id}`, now = Date.now();
    const target = { root: this.root, on: this.on ?? null, path };
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key)); } catch {}
    const live = Boolean(saved?.tab) && space.tabs.some(t => t.id === saved.tab);
    const coming = Boolean(saved?.token) && !saved.tab && now - (saved.at ?? 0) < NEW_TAB_MS;
    this.tabName = name;
    if (live || coming) {
      publish(saved.token, target);
      if (live) {
        setShared(TABS, registered(shared(TABS), spaces(), saved.token, saved.tab));
        run("tab.rename", { id: saved.tab, name });
        run("tab.select", { id: saved.tab });
      }
    } else {
      const token = Math.random().toString(36).slice(2), before = new Set(space.tabs.map(t => t.id));
      localStorage.setItem(key, JSON.stringify({ token, tab: null, at: now }));
      publish(token, target);
      run("tab.new", { name, mod: MOD, props: { view: token } });
      whenNewTab(cx, space.id, before, tab => {
        localStorage.setItem(key, JSON.stringify({ token, tab }));
        setShared(TABS, registered(shared(TABS), spaces(), token, tab));
        // Named after the last file clicked while it was on its way.
        if (this.tabName !== name) run("tab.rename", { id: tab, name: this.tabName });
      });
    }
    cx.notify();
  }

  edit(m, cx) {
    const space = spaces().find(s => s.active);
    if (!space) return;
    const before = new Set(space.tabs.map(t => t.id)), name = m.path.split("/").pop();
    cx.spawn(async cx => {
      try {
        const { term, editor } = await openInEditor(m);
        // The app learns of a new core terminal a moment later: ask until its tab is there.
        for (let i = 0; i < 20; i++) {
          if (spaces().find(s => s.id === space.id)?.tabs.some(t => !before.has(t.id))) break;
          try { run("terminal.keep", { terminal: term, place: "tab" }); } catch {}
          await cx.sleep(300);
        }
        whenNewTab(cx, space.id, before, tab => {
          run("tab.rename", { id: tab, name });
          this.editors[tab] = { term, editor, seen: Date.now() };
          this.saveEditors();
        });
      } catch (e) { notify({ title: "Couldn't open the editor", body: String(e?.message ?? e), level: "error" }); }
    });
  }

  saveEditors() { localStorage.setItem("editors", JSON.stringify(this.editors)); }

  closeIdleEditors(cx) {
    const all = spaces(), now = Date.now();
    const live = (term) => { const t = terminals().find(t => t.address === term || term.endsWith(`/${t.address}`)); return Boolean(t) && (!t.state || t.state === "live"); };
    for (const [tab, e] of Object.entries(this.editors)) {
      const verdict = idleVerdict(all, tab, e.seen, now);
      if (verdict === "gone") { delete this.editors[tab]; continue; }
      // The editor quit (Herdr removes its tab then; this covers the rest).
      if (!live(e.term)) { run("tab.close", { id: tab }); delete this.editors[tab]; continue; }
      if (verdict === "seen") e.seen = now;
      if (verdict !== "close" || !VIMS.has(e.editor)) continue;
      e.seen = now; // asked once per unseen stretch
      cx.spawn(async cx => {
        await hc(["keys", e.term, ...QUIT_KEYS]).catch(() => null);
        await cx.sleep(1500);
        if (!live(e.term)) { run("tab.close", { id: tab }); delete this.editors[tab]; this.saveEditors(); return; }
        await hc(["keys", e.term, ...BACK_KEYS]).catch(() => null); // refused: unsaved changes
      });
    }
    this.saveEditors();
  }

  // A file tab: shows the file the panel picked last for it.
  follow(cx) {
    // Opened with a file in its props (from a shell: tab.new with props {view, root, path, on?}).
    const own = props();
    if (this.seen === undefined && own?.path && own?.root && !(shared(PREVIEW) ?? {})[this.view]) {
      this.seen = 0; this.target = { root: own.root, on: own.on ?? null, path: own.path };
      return this.load(cx);
    }
    const msg = (shared(PREVIEW) ?? {})[this.view];
    if (!msg || msg.n === this.seen) return;
    this.seen = msg.n; this.lastSeen = Date.now();
    this.target = { root: msg.root, on: msg.on ?? null, path: msg.path };
    this.load(cx);
  }

  // Copies the file into CACHE and returns its app-relative path. Old copies are pruned.
  async cacheImage(text, gen) {
    const { root, on, path } = this.target, src = under(root, path), ext = extOf(path);
    const dir = `${appHome()}/${CACHE}`, name = `${Date.now().toString(36)}-${gen}.${ext}`, dst = `${dir}/${name}`;
    await exec("sh", ["-c", 'mkdir -p "$1" && cd "$1" && ls -t | tail -n +$2 | while read -r f; do rm -f -- "$f"; done', "sh", shPath(dir), String(KEEP)]);
    if (text != null) { await writeTextFile(dst, text, null); return `${CACHE}/${name}`; }
    if (!on) {
      const r = await exec("sh", ["-c", 'cp -- "$1" "$2"', "sh", shPath(src), shPath(dst)]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot copy the image");
    } else {
      const size = await exec("wc", ["-c", src], { on });
      const bytes = Number(size.stdout.trim().split(/\s+/)[0]);
      if (!(bytes <= RASTER_MAX)) throw new Error(`Images over ${RASTER_MAX / 1024} kB on another machine aren't shown`);
      const b64 = await exec("base64", [src], { on });
      if (b64.code !== 0) throw new Error(b64.stderr.trim() || "Cannot read the image");
      // Through a file, not a command line: Windows caps one at 32,767 characters.
      const tmp = `${dst}.b64`;
      await writeTextFile(tmp, b64.stdout.replace(/\s+/g, ""), null);
      const w = await exec("sh", ["-c", 'base64 -d < "$1" > "$2"; s=$?; rm -f "$1"; exit $s', "sh", shPath(tmp), shPath(dst)]);
      if (w.code !== 0) throw new Error(w.stderr.trim() || "Cannot copy the image");
    }
    return `${CACHE}/${name}`;
  }

  load(cx) {
    const { root, on, path } = this.target, gen = ++this.gen, ext = extOf(path);
    this.code?.release(); this.code = null; this.fileError = null; this.size = null; this.picture = null;
    cx.notify();
    if (RASTER.has(ext)) {
      cx.spawn(async cx => {
        try {
          const file = await this.cacheImage(null, gen);
          if (gen !== this.gen) return;
          const dims = await imageSize(`${appHome()}/${file}`);
          const w = Number(/pixelWidth:\s*(\d+)/.exec(dims?.stdout ?? "")?.[1]) || 512, h = Number(/pixelHeight:\s*(\d+)/.exec(dims?.stdout ?? "")?.[1]) || 512;
          if (gen === this.gen) this.picture = { file, w, h, raster: true };
        } catch (e) { if (gen === this.gen) this.fileError = String(e?.message ?? e); }
        finally { cx.notify(); }
      });
      return;
    }
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (gen !== this.gen) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), font = settings(), name = path.split("/").pop().toLowerCase();
        const ext = name.includes(".") ? name.split(".").pop() : name === "dockerfile" || name === "makefile" ? name : "txt";
        this.size = text.length; this.lines = text.split("\n").length;
        if (ext === "svg") {
          try { this.picture = { file: await this.cacheImage(text, gen), ...svgSize(text) }; } catch {}
          if (gen !== this.gen) return;
        }
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, font_family: font.font_family, font_size: font.font_size,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6,
            heading: t.ansi4, link: t.ansi6, code: t.ansi2, quote: t.dim, list: t.ansi5 } });
      } catch { if (gen === this.gen) this.fileError = "Cannot preview this file (binary, over 1 MB, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // Closes this tab once it has gone unseen long enough, only on the device that opened it.
  closeIfIdle() {
    const tabs = shared(TABS) ?? {}, tab = tabs[this.view];
    if (!tab) return;
    const now = Date.now(), all = spaces(), verdict = idleVerdict(all, tab, this.lastSeen, now);
    if (verdict === "seen") this.lastSeen = now;
    if (verdict === "gone" || verdict === "close") {
      const { [this.view]: _mine, ...rest } = tabs;
      setShared(TABS, registered(rest, all));
    }
    if (verdict === "close") run("tab.close", { id: tab });
  }

  renderView(t) {
    const target = this.target, name = target?.path.split("/").pop() ?? "File";
    const folder = target ? under(target.root, target.path).split("/").slice(0, -1).join("/").replace(/^\/(Users|home)\/[^/]+/, "~") : "";
    const pic = this.picture, showPic = Boolean(pic) && (pic.raster || this.svgMode !== "source");
    const info = showPic ? `${Math.round(pic.w)} × ${Math.round(pic.h)}` + (this.size ? ` · ${this.size >= 1024 ? `${(this.size / 1024).toFixed(1)} kB` : `${this.size} B`}` : "")
      : this.code ? `${this.lines} lines · ${this.size >= 1024 ? `${(this.size / 1024).toFixed(1)} kB` : `${this.size} B`}` : "";
    // SVGs are drawn up to 1024 px (vectors stay sharp); rasters at their own size. Both shrink to fit.
    const scale = pic && !pic.raster && Math.max(pic.w, pic.h) < 1024 ? 1024 / Math.max(pic.w, pic.h) : 1;
    return v_flex().id("file-view").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(34).flex_none().px(14).gap(8).items_center().text_size(12.5).border_b(1).border_color(t.border)
        .when(Boolean(target), el => el.child(image(icon(target.path, false, false, isDark(t))).w(16).h(16).flex_none()))
        .child(div().flex_none().font_medium().child(name))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(folder + (target?.on ? ` · ${target.on}` : "")))
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(info))
        .when(Boolean(pic) && !pic?.raster, el => el.child(h_flex().flex_none().h(24).p(2).gap(2).rounded(6).bg(t.chrome)
          .children([["image", "Image"], ["source", "Source"]].map(([id, label]) => {
            const on = (this.svgMode ?? "image") === id;
            return div().id(`svg-${id}`).h(20).px(8).flex().items_center().rounded(4).text_size(11.5).cursor_pointer()
              .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { this.svgMode = id; cx.notify(); }).child(label);
          }))))
        .child(h_flex().id("file-reload").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.muted).hover(s => s.bg(t.hover)).tooltip("Reload")
          .on_click((_e, cx) => { if (this.target) this.load(cx); }).child(svg("mods/herdr-tsugliani-files/refresh.svg").size(13))))
      .child(showPic
        ? v_flex().id("file-image").flex_1().min_h(0).p(24).items_center().justify_center().overflow_hidden()
          .child(image(pic.file).w(pic.w * scale).h(pic.h * scale).max_w_full().max_h_full().flex_shrink_1())
        : this.code
        ? Editor.new(this.code).flex_1().min_h(0)
        : div().p(14).text_color(t.dim).child(this.fileError || (target ? "Loading file…" : "No file")));
  }

  rows(prefix, depth, out, t, dark = isDark(t)) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      const picked = !entry.dir && this.open === path;
      out.push(h_flex().id(`file-${path}`).h(entry.dir ? 28 : 22).flex_none().pl(8 + depth * 16).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
        .when(picked, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        // A folder: open or close it; double-click: make it the top of the tree.
        .on_click((e, cx) => entry.dir ? (e.click_count === 2 ? this.goTo(under(this.root, path), cx) : this.toggle(path, cx)) : this.pick(path, cx))
        .when(!entry.dir, el => el.on_mouse_down("right", () => openOverlay({ mod: MOD, kind: "popup", width: 210, height: 3 * 30 + 14,
          props: { menu: { root: this.root, on: this.on ?? null, path, space: spaces().find(s => s.active)?.id ?? null } } })))
        .child(entry.dir ? svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(image(icon(path, entry.dir, open, dark)).w(16).h(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, dark);
    }
    return out;
  }

  // The same look as the spaces list's folder menu (Herdr's own menus).
  renderMenu(t, m) {
    const close = () => closeOverlay(props().overlay);
    const item = (id, label, act) => h_flex().id(id).h(30).px(10).items_center().rounded(6).text_size(12.5)
      .text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { Promise.resolve(act(cx)).finally(close); }).child(label);
    return v_flex().id("file-menu").size_full().p(5).gap(2).bg(t.popover)
      .child(item("fm-editor", "Open in $EDITOR", () => setShared(ACTION, { ...m, kind: "editor", n: Date.now() })))
      .child(item("fm-tab", "Open in tab", () => setShared(ACTION, { ...m, n: Date.now() })))
      .child(item("fm-copy", "Copy path", (cx) => cx.write_to_clipboard(under(m.root, m.path))));
  }

  headerButton(t, id, iconName, tip, act) {
    return h_flex().id(id).size(22).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.muted).hover(s => s.bg(t.hover)).tooltip(tip)
      .on_click((_e, cx) => act(cx)).child(svg(`mods/herdr-tsugliani-files/${iconName}.svg`).size(13));
  }

  // Shows `folder` at the top of the tree (null: the terminal's own).
  goTo(folder, cx) {
    const p = place();
    // The terminal's own folder needs no entry.
    if (!folder || folder === JSON.parse(p.raw).cwd) roots.delete(p.raw); else roots.set(p.raw, folder);
    this.refresh(cx); cx.notify();
  }

  render(cx) {
    const t = theme();
    if (props()?.menu) return this.renderMenu(t, props().menu);
    if (this.view) return this.renderView(t);
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const bare = props()?.bare === true;
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().id("files-root").flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim)
          .when(Boolean(this.root), el => el.tooltip(this.root)).child(shortPath(this.root)))
        .when(Boolean(this.root) && this.root !== "/", el => el.child(this.headerButton(t, "files-up", "up", "Up one folder", (cx) => this.goTo(parentOf(this.root), cx))))
        .when(Boolean(place().chosen), el => el.child(this.headerButton(t, "files-back", "back", "Back to the terminal's folder", (cx) => this.goTo(null, cx)))))
      .child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))));
  }
}
