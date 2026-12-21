import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, VirtualListScrollHandle, TextareaState, Textarea } from "gpui-base";
import { spaces, panes, focused, props, theme, settings, nextCommand, shared, setShared, run, agents, openOverlay, closeOverlay, notify, appHome, writeTextFile, readTextFile } from "herdr";
import { exec, shPath, nativeWindows, isWindows, POWERSHELL, psQuote } from "./platform.js";
import { MAX_ROWS, parse, pairRows, TABS, CLOSE_AFTER_MS, idleVerdict, registered } from "./diff.js";

// A diff as a tab: `git diff <base>...HEAD` by default, inline or side by side.
// props: { folder?, on?, base?, compare? ("HEAD"), withWork?, commit?, working?, file?, preview? }
// Without a folder it uses the space's first terminal; without a base, main/master.
// file: only that file. preview: a token; the tab then shows what the Changes panel
// last put in shared("herdr-tsugliani-diff.preview") with that token.
// token (or preview): the tab's key in shared(TABS). A tab the Changes panel opened on this
// device closes itself after CLOSE_AFTER_MS unseen (props.closeAfter: other ms, 0 never);
// see diff.js.

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const DIFF = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
// What a repo with no commits yet is compared against.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// One height for every row: the list then needs no per-row sizes.
const ROW_H = 22;
const MOD = "herdr-tsugliani-diff";
// hc without the HC_* variables of the terminal Herdr was started from.
const HC = 'for v in $(env | sed -n "s/^\\(HC_[A-Za-z0-9_]*\\)=.*/\\1/p"); do unset "$v"; done; H=$(command -v hc || echo "$HOME/.local/bin/hc"); exec "$H" "$@"';
// hc send <terminal> <text of a file>: the message is read from the file, not passed on a command line.
// hc holds a send while a person's draft sits in that prompt (draft_wait, 60 s by default).
const SEND = 'f="$2"; m=$(cat "$f"); rm -f "$f"; set -- "$1" "$m"; ' + HC.replace('exec "$H" "$@"', 'exec "$H" send "$@"');
async function hcSend(to, text) {
  const file = `${appHome()}/data/${MOD}/send-${tmpId()}.txt`;
  await dataDir();
  await writeTextFile(file, text, null);
  return exec("sh", ["-c", SEND, "sh", to, shPath(file)], { timeout: 120000 });
}
// This mod's folder under data/ (Herdr makes it too; mkdir through sh, as Windows has no mkdir.exe).
const dataDir = () => exec("sh", ["-c", 'mkdir -p "$1"', "sh", shPath(`${appHome()}/data/${MOD}`)]);
const removeFile = (file) => exec("sh", ["-c", 'rm -f "$1"', "sh", shPath(file)]);
const tmpId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
// Through files: a whole diff is too big for a command line, and writeTextFile takes at most
// 1 MiB, so a long text goes in pieces (250,000 characters are under 1 MiB in UTF-8).
async function copyText(text) {
  const id = tmpId(), files = [];
  await dataDir();
  for (let at = 0, n = 0; at < text.length || n === 0; at += 250000, n++) {
    const file = `${appHome()}/data/${MOD}/clip-${id}-${String(n).padStart(4, "0")}.txt`;
    await writeTextFile(file, text.slice(at, at + 250000), null);
    files.push(file);
  }
  if (isWindows()) {
    // appHome() stays a Windows path in WSL too, so PowerShell reads the pieces as they are.
    const list = files.map(psQuote).join(", ");
    const script = `$ErrorActionPreference = 'Stop'; $f = @(${list}); try { Set-Clipboard -Value ((@($f | ForEach-Object { [IO.File]::ReadAllText($_, [Text.Encoding]::UTF8) })) -join '') } finally { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }`;
    const r = await exec(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", script]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Set-Clipboard failed");
    return;
  }
  const r = await exec("sh", ["-c", 'cat "$@" | pbcopy; s=$?; rm -f "$@"; exit $s', "sh", ...files]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "pbcopy failed");
}
// A whole diff longer than this is described, not pasted: hc send types it into the agent's prompt.
// Natively on Windows, hc.exe gets it on a command line, which holds at most 32,767 characters.
const SEND_MAX = 40000, SEND_MAX_WINDOWS = 24000;
const sendMax = () => (nativeWindows() ? SEND_MAX_WINDOWS : SEND_MAX);
// Agents idle this long are Inactive, as in the agents list.
const INACTIVE_MS = 2 * 3600000;
const quote = (a) => /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`;

// Selected diff rows as a fenced snippet, with where they are.
function snippet(rows, where) {
  const lines = [], news = [], olds = [];
  for (const r of rows) {
    if (r.kind === "@") { lines.push(r.text); continue; }
    if (r.kind === "pair") {
      if (r.left && r.left === r.right) { lines.push(` ${r.left.text}`); news.push(r.right.b); olds.push(r.left.a); continue; }
      if (r.left) { lines.push(`-${r.left.text}`); olds.push(r.left.a); }
      if (r.right) { lines.push(`+${r.right.text}`); news.push(r.right.b); }
      continue;
    }
    if (r.kind === "+" || r.kind === "-" || r.kind === " ") {
      lines.push(`${r.kind}${r.text}`);
      if (r.b !== undefined) news.push(r.b);
      if (r.a !== undefined) olds.push(r.a);
    }
  }
  const nums = news.length ? news : olds, lo = Math.min(...nums), hi = Math.max(...nums);
  const range = !nums.length ? "" : lo === hi ? `line ${lo}` : `lines ${lo}–${hi}`;
  const label = `${rows[0].file.path}${range ? `, ${range}` : ""}${news.length ? "" : " (old side)"}`;
  return { label, lines, text: `${label} (${where}):\n\`\`\`diff\n${lines.join("\n")}\n\`\`\`` };
}

function spaceFolder() {
  const space = spaces().find((s) => s.active), tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  const pane = panes().find((p) => tabs.has(p.tab) && p.terminal && p.cwd);
  return { cwd: pane?.cwd ?? focused()?.cwd ?? space?.folder, on: space?.machine ?? null };
}

export default class GitDiff extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.ask) return this.initAsk(p.ask, cx);
    this.p = p; this.files = []; this.all = []; this.rows = []; this.pairs = []; this.folded = new Set(); this.gen = 0;
    this.withWork = Boolean(p.withWork);
    this.handle = cx.focus_handle(); this.scroll = VirtualListScrollHandle.new();
    // ⌘C copies the selected lines: bound in this view's key context, ahead of the app's own ⌘C.
    cx.bind_keys([{ keystroke: "cmd-c", action: "herdr_diff_copy", context: "HerdrDiff" }]);
    this.load(cx);
    cx.timer.every(10000, (cx) => this.poll(cx));
    this.lastSeen = Date.now();
    cx.timer.every(15000, () => this.closeIfIdle());
    // A preview tab follows the Changes panel's picks. Checked here, not in render(): loading
    // notifies, and render() may not ask for a re-render.
    if (p.preview) cx.timer.every(150, (cx) => this.followPreview(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.handle.focus();
        cx.notify();
      }
    });
  }

  // Closes this tab once it has gone unseen long enough, only on the device that opened it.
  closeIfIdle() {
    const token = this.p.token ?? this.p.preview, after = this.p.closeAfter ?? CLOSE_AFTER_MS;
    const tabs = shared(TABS) ?? {}, tab = token ? tabs[token] : null;
    if (!tab || !(after > 0)) return;
    const now = Date.now(), all = spaces();
    const verdict = idleVerdict(all, tab, this.lastSeen, now, after);
    if (verdict === "seen") this.lastSeen = now;
    if (verdict === "gone" || verdict === "close") {
      const { [token]: _mine, ...rest } = tabs;
      setShared(TABS, registered(rest, all));
    }
    if (verdict === "close") run("tab.close", { id: tab });
  }

  git(args) { return exec("git", [...READ, ...args], { cwd: this.root, on: this.on }); }

  // What is compared, as a git command without output options.
  async range() {
    const p = this.p;
    if (p.commit) return ["show", "--format=", "-m", "--first-parent", p.commit];
    if (p.working) return ["diff", this.head()];
    if (this.withWork && this.compare === "HEAD") {
      const mb = await this.git(["merge-base", this.base, "HEAD"]);
      if (mb.code !== 0) throw new Error(`${this.base} and HEAD share no history`);
      return ["diff", mb.stdout.trim()];
    }
    return ["diff", `${this.base}...${this.compare}`];
  }

  async defaultBase() {
    const remote = await this.git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    const named = remote.code === 0 ? remote.stdout.trim() : null;
    for (const ref of [named?.replace(/^origin\//, ""), named, "main", "master", "origin/main", "origin/master", "trunk", "develop"].filter(Boolean)) {
      if ((await this.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0) return ref;
    }
    return null;
  }

  // What changes when the diff would: the refs, and the working tree when it's included.
  head() { return this.hasHead ? "HEAD" : EMPTY_TREE; }

  async signature() {
    const refs = this.p.commit ? [] : [this.base ?? "HEAD", this.compare ?? "HEAD"];
    const parts = [refs.length ? (await this.git(["rev-parse", ...refs])).stdout : ""];
    if (this.p.working || (this.withWork && this.compare === "HEAD")) parts.push((await this.git(["diff", this.head(), "--numstat"])).stdout);
    if (this.p.working) {
      // Untracked files: their names and checksums, in one command (numstat doesn't see them).
      const sum = `git ${READ.join(" ")} ls-files --others --exclude-standard -z -- "$@" | xargs -0 cksum`;
      parts.push((await exec("sh", ["-c", sum, "sh", ...(this.p.file ? [this.p.file] : [])], { cwd: this.root, on: this.on })).stdout);
    }
    return parts.join("|");
  }

  poll(cx) {
    if (this.loading || !this.root) return;
    cx.spawn(async (cx) => {
      const sig = await this.signature().catch(() => null);
      if (sig !== null && sig !== this.sig) this.load(cx);
    });
  }

  // force: what to show changed; any load still running is dropped.
  load(cx, force) {
    if (this.loading && !force) return;
    const gen = ++this.gen, live = () => this.gen === gen;
    this.loading = true; this.error = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (!this.root) {
          const where = this.p.folder ? { cwd: this.p.folder, on: this.p.on ?? null } : spaceFolder();
          if (!where.cwd) throw new Error("No folder for this diff");
          const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: where.cwd, on: where.on });
          if (top.code !== 0) throw new Error(`Not a git repository: ${where.cwd}`);
          this.root = top.stdout.trim(); this.on = where.on;
          setShared("herdr-tsugliani-diff.last", { root: this.root, on: this.on });
          this.hasHead = (await this.git(["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
          const branch = await this.git(["branch", "--show-current"]);
          this.branch = branch.stdout.trim() || "HEAD";
          this.compare = this.p.compare ?? "HEAD";
          if (!this.p.commit && !this.p.working) {
            this.base = this.p.base ?? await this.defaultBase();
            if (!this.base) throw new Error("No main or master branch to compare with");
          }
        }
        if (this.base) {
          const counts = await this.git(["rev-list", "--left-right", "--count", `${this.base}...${this.compare}`]);
          [this.behind, this.ahead] = counts.stdout.trim().split(/\s+/).map(Number);
        }
        if (this.p.commit && !this.subject) this.subject = (await this.git(["log", "-1", "--format=%h %s", this.p.commit])).stdout.trim();
        this.sig = await this.signature();
        const only = this.p.file ? ["--", this.p.file] : [];
        const range = await this.range();
        const r = await this.git([...range, ...DIFF, ...only]);
        this.cmd = ["git", "-C", this.root, ...range, ...only].map(quote).join(" ");
        if (r.code !== 0) throw new Error(r.stderr.trim());
        let text = r.stdout;
        // Uncommitted: new files git doesn't track yet, as added.
        if (this.p.working) {
          const fresh = await this.git(["ls-files", "--others", "--exclude-standard", "-z", ...only]);
          const paths = fresh.stdout.split("\0").filter(Boolean).slice(0, 200);
          if (paths.length) {
            // One command for all of them: on a remote machine each command is a round trip.
            // git diff --no-index exits 1 when the files differ, which they always do here.
            const loop = `for f; do git ${[...READ, "diff", "--no-index", ...DIFF].join(" ")} -- /dev/null "$f"; done`;
            const d = await exec("sh", ["-c", loop, "sh", ...paths], { cwd: this.root, on: this.on });
            text += (text && !text.endsWith("\n") ? "\n" : "") + d.stdout;
          }
        }
        if (!live()) return;
        this.raw = text;
        const { files, rows, cut } = parse(text);
        this.files = files; this.all = rows; this.cut = cut;
        const paths = new Set(files.map((f) => f.path));
        for (const path of this.folded) if (!paths.has(path)) this.folded.delete(path);
        this.layoutRows();
      } catch (e) { if (live()) this.error = String(e.message ?? e).trim(); }
      finally { if (live()) this.loading = false; cx.notify(); }
    });
  }

  // Folded files keep their header row only. Both views are kept, for the toggle.
  layoutRows() {
    this.sel = null;
    this.rows = this.all.filter((row) => row.kind === "file" || !this.folded.has(row.file.path));
    this.rows.forEach((row, i) => { if (row.kind === "file") row.file.at = i; });
    this.pairs = pairRows(this.rows);
    this.pairs.forEach((row, i) => { if (row.kind === "file") row.file.atPair = i; });
  }

  split() { return shared("herdr-tsugliani-diff.split") === true; }
  shown() { return this.split() ? this.pairs : this.rows; }
  at(file) { return this.split() ? file.atPair : file.at; }

  fold(file, cx) {
    if (this.folded.has(file.path)) this.folded.delete(file.path); else this.folded.add(file.path);
    this.layoutRows(); this.scroll.scroll_to_item(this.at(file), "top"); cx.notify();
  }

  jump(file, cx) {
    this.current = file.path;
    if (this.folded.delete(file.path)) this.layoutRows();
    this.scroll.scroll_to_item(this.at(file), "top"); cx.notify();
  }

  step(delta, cx) {
    if (!this.files.length) return;
    const i = this.files.findIndex((f) => f.path === this.current);
    this.jump(this.files[Math.max(0, Math.min(this.files.length - 1, (i < 0 ? -1 : i) + delta))], cx);
  }

  // ── selection, like text: drag over the code selects characters, double-click a word,
  // triple-click a line; the gutter (line numbers) selects whole lines. ──
  // sel: { mode: "char" | "line", side: null | "left" | "right", a: {i, col}, b: {i, col} }.

  // The code's left edge in a row, in the list's own units.
  codeLeft(row, side, width) {
    if (side === "right") return (width - 1) / 2 + 1 + 60;
    if (side === "left") return 60;
    return row?.kind === "@" ? 92 : 100;
  }

  // Where a pointer is: the row, the side (split view), and the character boundary under it.
  hit(e, side) {
    const z = Number(settings().zoom) || 1, rows = this.shown();
    const x = e.local_position.x / z, y = e.local_position.y / z;
    const width = (e.bounds?.width ?? this.bodyWidth ?? 0) / z;
    const i = Math.max(0, Math.min(rows.length - 1, Math.floor((this.scroll.offset().y + y) / ROW_H)));
    const row = rows[i];
    if (side === undefined) side = row?.kind === "pair" ? (x < (width - 1) / 2 ? "left" : "right") : null;
    const left = this.codeLeft(row, side, width), cw = this.charWidth || 7.2;
    return { i, side, gutter: x < left, col: Math.max(0, Math.round((x - left) / cw)), at: Math.max(0, Math.floor((x - left) / cw)), scrollbar: x > width - 12 };
  }

  // A row's code on one side: what selection is measured against.
  codeOf(row, side) {
    if (!row) return null;
    if (row.kind === "pair") return (side === "left" ? row.left : row.right)?.text ?? null;
    if (row.kind === "+" || row.kind === "-" || row.kind === " " || row.kind === "@") return row.text;
    return null;
  }

  selectable(row) { return row && row.kind !== "file" && row.kind !== "meta"; }

  pressAt(e, cx) {
    if (!e.local_position) return;
    const h = this.hit(e), rows = this.shown(), row = rows[h.i];
    if (h.scrollbar || !this.selectable(row)) return;
    const s = this.sel;
    if (e.modifiers?.shift && s && rows[s.a.i]?.file === row.file) {
      s.b = { i: h.i, col: s.mode === "char" ? (h.side === s.side || !s.side ? h.col : 0) : 0 };
    } else if (h.gutter || e.click_count >= 3) {
      // Pressing the lone selected line's number again clears it.
      if (h.gutter && s?.mode === "line" && s.a.i === h.i && s.b.i === h.i) { this.sel = null; cx.notify(); return; }
      this.sel = { mode: "line", side: null, a: { i: h.i, col: 0 }, b: { i: h.i, col: 0 } };
    } else if (e.click_count === 2) {
      const code = this.codeOf(row, h.side) ?? "";
      let lo = Math.min(h.at, Math.max(0, code.length - 1)), hi = lo + 1;
      if (/[\w$]/.test(code[lo] ?? "")) {
        while (lo > 0 && /[\w$]/.test(code[lo - 1])) lo--;
        while (hi < code.length && /[\w$]/.test(code[hi])) hi++;
      }
      this.sel = { mode: "char", side: h.side, a: { i: h.i, col: lo }, b: { i: h.i, col: hi } };
      this.dragging = false; cx.notify(); return;
    } else {
      this.sel = { mode: "char", side: h.side, a: { i: h.i, col: h.col }, b: { i: h.i, col: h.col } };
    }
    this.dragging = true;
    cx.notify();
  }

  dragTo(e, cx) {
    if (!this.dragging || !this.sel || !e.local_position) return;
    if (e.pressed_button !== "left") return this.release(cx);
    const s = this.sel, h = this.hit(e, s.mode === "char" ? s.side : undefined), rows = this.shown(), file = rows[s.a.i]?.file;
    let i = h.i;
    // Stays within the file it started in.
    while (i !== s.a.i && (rows[i]?.file !== file || !this.selectable(rows[i]))) i += i > s.a.i ? -1 : 1;
    const col = i !== h.i ? (i > s.a.i ? Infinity : 0) : h.gutter ? 0 : h.col;
    if (i !== s.b.i || col !== s.b.col) { s.b = { i, col }; cx.notify(); }
  }

  // A click that selected nothing (no drag) clears, as in text.
  release(cx) {
    if (!this.dragging) return;
    this.dragging = false;
    const s = this.sel;
    if (s?.mode === "char" && s.a.i === s.b.i && s.a.col === s.b.col) { this.sel = null; cx.notify(); }
  }

  // The selection in order: p before q.
  ends() {
    const { a, b } = this.sel;
    return a.i < b.i || (a.i === b.i && a.col <= b.col) ? [a, b] : [b, a];
  }

  // The highlighted characters of row i, or null.
  rangeAt(i) {
    const s = this.sel;
    if (s?.mode !== "char") return null;
    const [p, q] = this.ends();
    if (i < p.i || i > q.i) return null;
    return { side: s.side, start: i === p.i ? p.col : 0, end: i === q.i ? q.col : Infinity };
  }

  selected() {
    if (!this.sel) return null;
    const [p, q] = this.ends(), all = this.shown();
    const rows = all.slice(p.i, q.i + 1).filter((r) => this.selectable(r));
    if (!rows.length) return null;
    const where = `${this.what()}, in ${this.root}`, sn = snippet(rows, where);
    if (this.sel.mode === "line") return { lo: p.i, hi: q.i, line: true, ...sn };
    const parts = [];
    for (let i = p.i; i <= q.i; i++) {
      const code = this.codeOf(all[i], this.sel.side);
      if (code == null) continue;
      parts.push(code.slice(i === p.i ? p.col : 0, i === q.i ? q.col : undefined));
    }
    const plain = parts.join("\n");
    if (!plain) return null;
    const short = plain.length > 48 ? `${plain.slice(0, 47).replace(/\n/g, " ⏎ ")}…` : plain.replace(/\n/g, " ⏎ ");
    return { lo: p.i, hi: q.i, line: false, plain, label: `${sn.label}: “${short}”`, lines: plain.split("\n"),
      text: `${sn.text}\n\nSelected text:\n\`\`\`\n${plain}\n\`\`\`` };
  }

  // Nothing selected: the whole diff of this tab. Its header says what it is and how to get it.
  wholeDiff() {
    if (this.loading || this.error || !this.raw || !this.files.length) return null;
    const add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const LIST_MAX = 60;
    const list = this.files.slice(0, LIST_MAX).map((f) => `  ${f.status} ${f.path} (+${f.add} −${f.del})`).join("\n") +
      (this.files.length > LIST_MAX ? `\n  … and ${this.files.length - LIST_MAX} more files` : "");
    const head = `The diff of ${this.what()} in ${this.root}${this.on ? ` on ${this.on}` : ""}: ${this.files.length} files, +${add} −${del}.\n` +
      `Command: ${this.cmd}${this.p.working ? " (new untracked files are not in its output)" : ""}\nFiles:\n${list}`;
    const raw = this.raw.replace(/\s+$/, ""), fits = raw.length <= sendMax();
    const text = fits ? `${head}\n\n\`\`\`diff\n${raw}\n\`\`\``
      : `${head}\n\nThe diff is ${raw.split("\n").length.toLocaleString()} lines, too long to paste here: run the command above to read it.`;
    // Too long to paste: the preview shows the message the agent gets instead.
    return { whole: true, plain: raw, text, lines: (fits ? raw : text).split("\n"),
      label: `Whole diff: ${this.what()} · ${this.files.length} files${fits ? "" : " · too long to paste: the agent gets the command and file list"}` };
  }

  // Characters: just them, as text. Lines: the fenced diff snippet. Nothing: the whole diff.
  copySelection() {
    if (this.loading || this.error) { notify({ title: "Nothing to copy", body: this.loading ? "Still loading." : this.error }); return; }
    const s = this.selected() ?? this.wholeDiff();
    if (!s) { notify({ title: "Nothing to copy", body: "No differences." }); return; }
    copyText(s.plain ?? s.text).then(() => notify({ title: "Copied", body: s.label }))
      .catch((e) => notify({ title: "Couldn't copy", body: String(e?.message ?? e), level: "error" }));
  }

  // The space this diff tab is in: its agents are offered first.
  space() {
    const tab = this.p.token || this.p.preview ? (shared(TABS) ?? {})[this.p.token ?? this.p.preview] : null;
    const id = tab ?? panes().find((x) => x.focused && x.mod === MOD)?.tab;
    return (id ? spaces().find((sp) => sp.tabs.some((x) => x.id === id)) : null)?.id ?? spaces().find((sp) => sp.active)?.id ?? null;
  }

  askAgent() {
    this.openAsk().catch((e) => notify({ title: "Couldn't open Ask", body: String(e?.message ?? e), level: "error" }));
  }

  async openAsk() {
    if (this.loading || this.error) { notify({ title: "Nothing to send", body: this.loading ? "Still loading." : this.error }); return; }
    const s = this.selected() ?? this.wholeDiff();
    if (!s) { notify({ title: "Nothing to send", body: "No differences." }); return; }
    if (!agents().length) { notify({ title: "No agent to ask", body: "Start an agent in a terminal first.", level: "error" }); return; }
    // The payload goes through a file the dialog reads and removes: a whole diff in the
    // overlay's props jams the dialog.
    const file = `${appHome()}/data/${MOD}/ask-${tmpId()}.json`;
    await dataDir();
    await writeTextFile(file, JSON.stringify({ label: s.label, text: s.text, preview: s.lines.slice(0, 60), whole: Boolean(s.whole), space: this.space() }), null);
    // No height: the dialog is as tall as what it shows, and grows when "All agents" opens.
    openOverlay({ mod: MOD, kind: "dialog", width: 660, props: { ask: file } });
  }

  // ── the Ask dialog (this mod, opened as an overlay) ──
  // Agents: those in the diff's space by default; "All agents" lists every one by activity.
  initAsk(file, cx) {
    this.dialog = true; this.ask = null;
    this.note = TextareaState.new({ placeholder: "Your question, or what to fix or review…", rows: 5 });
    cx.spawn(async (cx) => {
      const text = await readTextFile(file).catch(() => null);
      removeFile(file).catch(() => {});
      this.ask = JSON.parse(text ?? "null");
      if (!this.ask) { notify({ title: "Couldn't open Ask", body: "The selection was lost; try again.", level: "error" }); closeOverlay(props().overlay); return; }
      const here = this.agentList().filter((g) => g.here);
      // No agent in this space: the full list, and nothing picked for you.
      this.showAll = here.length === 0;
      this.to = here[0]?.address ?? null;
      cx.notify();
    });
    this.note.on("submit", () => this.sendAsk());
    this.handle = cx.focus_handle();
    this.note.focus();
    cx.timer.after(400, () => this.note.focus());
    cx.timer.every(2000, (cx) => cx.notify());
  }

  // 0 active (working, blocked, done), 1 idle, 2 inactive (idle over INACTIVE_MS).
  agentList() {
    const now = Date.now();
    const group = (a) => a.status !== "idle" ? 0 : a.since && now - a.since > INACTIVE_MS ? 2 : 1;
    return agents().map((a) => ({ address: a.address, name: a.program?.name ?? a.app ?? "agent", status: a.status, since: a.since ?? 0,
      where: [a.space_name, a.tab_name].filter(Boolean).join(" / "), here: a.space === this.ask.space, group: group(a) }))
      .sort((x, y) => x.group - y.group || y.since - x.since);
  }

  // Sent before the dialog closes: closing cancels its unfinished tasks. A failed send keeps it open.
  sendAsk(cx) {
    const note = this.note.value().trim();
    if (this.sending || !this.to) return;
    this.sending = true; this.failed = null;
    const overlay = props().overlay, to = this.to;
    const text = `${this.ask.text}\n\n${note || (this.ask.whole ? "Please review this diff." : "What do you think of this?")}`;
    hcSend(to, text)
      .then((r) => {
        if (r?.code === 0) { notify({ title: `Sent to ${to}`, body: this.ask.label }); closeOverlay(overlay); return; }
        this.failed = (r?.stderr || r?.stdout || "").trim() || `hc send exited ${r?.code}`;
      })
      .catch((e) => { this.failed = String(e?.message ?? e); })
      .finally(() => { this.sending = false; cx?.notify(); });
  }

  renderAsk(t) {
    const close = () => closeOverlay(props().overlay);
    if (!this.ask) return v_flex().id("diff-ask").w_full().h(120).bg(t.popover).track_focus(this.handle);
    const mono = settings().font_family ?? "JetBrains Mono";
    const all = this.agentList(), here = all.filter((g) => g.here), shown = this.showAll ? all : here;
    const button = (id, text, primary, action, disabled) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
      .when(Boolean(disabled), (e) => e.opacity(0.45)).when(!disabled, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(action))
      .child(text);
    const agentRow = (g) => h_flex().id(`to-${g.address}`).h(28).flex_none().px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .when(g.address === this.to, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.to = g.address; cx.notify(); })
      .when(g.group === 2, (e) => e.opacity(0.6))
      .child(div().w(10).flex_none().text_color(t.accent).child(g.address === this.to ? "●" : ""))
      .child(div().w(96).flex_none().font_family(mono).text_size(12).child(g.address))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(`${g.name} · ${g.where}`))
      .child(div().flex_none().text_size(11).text_color(g.status === "blocked" ? t.blocked : t.dim).child(g.status ?? ""));
    const heading = (text) => div().flex_none().pt(6).pb(2).px(8).text_size(10.5).font_semibold().text_color(t.dim).child(text);
    const rows = [];
    if (this.showAll) {
      ["Active", "Idle", "Inactive"].forEach((name, gi) => {
        const members = shown.filter((g) => g.group === gi);
        if (members.length) rows.push(heading(`${name} · ${members.length}`), ...members.map(agentRow));
      });
    } else rows.push(...shown.map(agentRow));
    const toggle = div().id("ask-all").flex_none().px(8).py(2).rounded(6).text_size(11.5).cursor_pointer()
      .text_color(t.accent).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.showAll = !this.showAll; cx.notify(); })
      .child(this.showAll ? (here.length ? "Only this space" : "") : `All agents (${all.length})…`);
    return v_flex().id("diff-ask").track_focus(this.handle).w_full().bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if (e.keystroke === "cmd-enter") this.sendAsk(cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().h(44).flex_none().px(18).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().text_size(15).font_semibold().child(this.ask.whole ? "Ask an agent about this diff" : "Ask an agent about this code")))
      .child(v_flex().flex_none().px(18).py(14).gap(6)
        .child(div().flex_none().text_size(11.5).text_color(t.dim).truncate().child(this.ask.label))
        .child(v_flex().id("ask-code").flex_none().max_h(110).overflow_y_scroll().p(8).rounded(8).bg(t.background).border_1().border_color(t.border)
          .font_family(mono).text_size(11.5)
          .children(this.ask.preview.map((l) => div().flex_none().whitespace_nowrap().truncate()
            .text_color(l[0] === "+" ? t.ansi2 : l[0] === "-" ? t.ansi1 : l.startsWith("@@") ? t.dim : t.foreground).child(l || " "))))
        .child(h_flex().flex_none().pt(8).items_center()
          .child(div().flex_1().text_size(11.5).text_color(t.dim).child(this.showAll ? "Send to · every agent, by activity" : "Send to · agents in this space"))
          .when(this.showAll ? here.length > 0 : true, (e) => e.child(toggle)))
        .child(v_flex().id("ask-agents").flex_none().max_h(300).overflow_y_scroll().gap(1)
          .children(rows)
          .when(!rows.length, (e) => e.child(div().px(8).py(6).text_size(12).text_color(t.dim).child(this.showAll ? "No agents running." : "No agent in this space: see All agents."))))
        .child(div().flex_none().pt(8).text_size(11.5).text_color(t.dim).child("Comment"))
        .child(div().flex_none().p(8).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).child(Textarea.new(this.note))))
      .child(h_flex().h(52).flex_none().px(18).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(this.failed ? t.ansi1 : t.dim)
          .child(this.failed ? `Not sent: ${this.failed}` : this.to ? "⌘↵ send · Esc cancel" : "Pick an agent · Esc cancel"))
        .child(button("ask-cancel", "Cancel", false, close))
        .child(button("ask-send", this.sending ? "Sending…" : "Send", true, (_e, cx) => this.sendAsk(cx), !this.to || this.sending)));
  }

  title() {
    if (this.p.file) return this.p.file;
    return this.what();
  }

  // What is compared, in words.
  what() {
    if (this.p.commit) return this.subject || this.p.commit.slice(0, 7);
    if (this.p.working) return `${this.branch ?? ""} · uncommitted`;
    return `${this.compare === "HEAD" ? this.branch ?? "HEAD" : this.compare} vs ${this.base ?? "…"}`;
  }

  // Code with the selected characters highlighted (range: {start, end}).
  code(text, range, t) {
    if (!range || !(range.end > range.start)) return div().flex_1().min_w(0).truncate().child(text);
    const a = Math.min(range.start, text.length), b = Math.min(range.end, text.length);
    // Selected through the end of the line: a space stands for its line break.
    const picked = text.slice(a, b) + (range.end === Infinity ? " " : "");
    return h_flex().flex_1().min_w(0).overflow_hidden()
      .when(a > 0, (e) => e.child(div().flex_none().whitespace_nowrap().child(text.slice(0, a))))
      .when(picked.length > 0, (e) => e.child(div().flex_none().whitespace_nowrap().rounded(2).bg(t.accent + "70").child(picked)))
      .child(div().flex_1().min_w(0).truncate().child(text.slice(b)));
  }

  row(row, t, range) {
    if (row.kind === "file") {
      const f = row.file, folded = this.folded.has(f.path);
      // No handlers in here: the list's on_item_click folds the file.
      return h_flex().w_full().h(ROW_H).flex_none().px(12).gap(8).items_center().bg(t.raised).border_t(1).border_color(t.border)
        .cursor_pointer().font_family(settings().ui_font_family ?? "Geist").text_size(12)
        .child(div().w(12).text_color(t.dim).child(folded ? "▸" : "▾"))
        .child(div().w(12).text_color(this.color(f, t)).child(f.status))
        .child(div().font_semibold().min_w(0).truncate().child(f.path))
        .child(div().text_color(t.ansi2).child(`+${f.add}`)).child(div().text_color(t.ansi1).child(`−${f.del}`));
    }
    if (row.kind === "@") return h_flex().w_full().h(ROW_H).flex_none().pl(92).items_center().text_color(t.dim).bg(t.surface).child(this.code(row.text, range, t));
    if (row.kind === "pair") return h_flex().w_full().h(ROW_H).flex_none()
      .child(this.side(row.left, "-", t, range?.side === "left" ? range : null)).child(div().w(1).h_full().flex_none().bg(t.border))
      .child(this.side(row.right, "+", t, range?.side === "right" ? range : null));
    if (row.kind === "meta") return div().w_full().h(ROW_H).flex_none().pl(92).flex().items_center().text_color(t.dim).child(row.text);
    return h_flex().w_full().h(ROW_H).flex_none().items_center()
      .when(row.kind === "+", (e) => e.bg(t.ansi2 + "1c")).when(row.kind === "-", (e) => e.bg(t.ansi1 + "1c"))
      .child(div().w(40).flex_none().text_right().text_color(t.dim).child(row.a === undefined ? "" : String(row.a)))
      .child(div().w(40).flex_none().text_right().text_color(t.dim).child(row.b === undefined ? "" : String(row.b)))
      .child(div().w(12).ml(8).flex_none().text_color(row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : t.dim).child(row.kind === " " ? "" : row.kind))
      .child(this.code(row.text, range, t));
  }

  // A selected row: tinted, with a bar on its left edge.
  mark(el, i, sel, t) {
    if (!sel?.line || i < sel.lo || i > sel.hi) return el;
    return div().w_full().h(ROW_H).flex_none().relative().bg(t.accent + "30").child(el)
      .child(div().absolute().left(0).top(0).bottom(0).w(3).bg(t.accent));
  }

  side(row, sign, t, range) {
    const changed = row && row.kind !== " ";
    const tint = sign === "-" ? t.ansi1 : t.ansi2;
    return h_flex().flex_1().min_w(0).h_full().items_center()
      .when(!row, (e) => e.bg(t.surface)).when(Boolean(changed), (e) => e.bg(tint + "1c"))
      .child(div().w(40).flex_none().text_right().text_color(t.dim).child(row ? String(sign === "-" ? row.a : row.b) : ""))
      .child(div().w(12).ml(8).flex_none().text_color(tint).child(changed ? sign : ""))
      .child(row ? this.code(row.text, range, t) : div().flex_1());
  }

  color(f, t) { return f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : t.blocked; }

  button(id, label, on, t, click) {
    return div().id(id).h(26).px(10).flex().flex_none().items_center().rounded(6).text_size(12).cursor_pointer()
      .border_1().border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => click(cx)).child(label);
  }

  // A preview tab shows the file the Changes panel picked last.
  followPreview(cx) {
    if (!this.p.preview) return;
    const msg = shared("herdr-tsugliani-diff.preview");
    if (!msg || msg.token !== this.p.preview || msg.n === this.seen) return;
    this.seen = msg.n;
    const { n: _n, token: _token, ...next } = msg;
    this.p = { ...next, preview: this.p.preview };
    this.root = null; this.base = null; this.subject = null; this.ahead = null; this.withWork = Boolean(next.withWork); this.folded.clear();
    this.load(cx, true);
  }

  render(cx) {
    if (this.dialog) return this.renderAsk(theme());
    const t = theme(), add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const stats = this.p.file ? this.what()
      : [this.ahead != null && !this.p.commit && !this.p.working ? `${this.ahead} commits ahead, ${this.behind} behind` : null, `${this.files.length} files`].filter(Boolean).join(" · ");
    const rows = this.shown();
    const canWork = !this.p.commit && !this.p.working && this.compare === "HEAD";
    const sel = this.selected();
    return v_flex().id("herdr-tsugliani-diff").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13).track_focus(this.handle)
      .key_context("HerdrDiff")
      .on_action("herdr_diff_copy", () => this.copySelection())
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => {
        // c and a alone, not ⌘A, ctrl-A and the like.
        const m = e.modifiers ?? {}, bare = !m.platform && !m.control && !m.alt;
        if (sel && e.key === "escape") { this.sel = null; cx.notify(); }
        else if (bare && e.key === "c") this.copySelection();
        else if (bare && e.key === "a") this.askAgent();
        else if (e.key === "n" || e.key === "j") this.step(1, cx);
        else if (e.key === "p" || e.key === "k") this.step(-1, cx);
        else if (e.key === "r") this.load(cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().h(44).flex_none().px(14).gap(10).items_center().border_b(1).border_color(t.border).bg(t.chrome)
        .child(div().font_semibold().min_w(0).truncate().child(this.title()))
        .child(div().text_size(12).text_color(t.dim).flex_none().child(stats))
        .child(div().text_size(12).text_color(t.ansi2).flex_none().child(`+${add}`)).child(div().text_size(12).text_color(t.ansi1).flex_none().child(`−${del}`))
        .child(div().flex_1())
        .child(this.button("copy", sel ? "Copy selection" : "Copy diff", false, t, () => this.copySelection()))
        .child(this.button("ask", sel ? "Ask about selection…" : "Ask about diff…", true, t, () => this.askAgent()))
        .when(canWork, (e) => e.child(this.button("with-work", "Include uncommitted", this.withWork, t, (cx) => { this.withWork = !this.withWork; this.load(cx); })))
        .child((this.button("split", this.split() ? "View: Side by side" : "View: Inline", false, t, (cx) => { this.sel = null; setShared("herdr-tsugliani-diff.split", !this.split()); cx.notify(); })))
        .when(!this.p.file, (e) => e.child(this.button("fold-all", this.folded.size ? "Expand all" : "Collapse all", false, t, (cx) => {
          if (this.folded.size) this.folded.clear(); else this.files.forEach((f) => this.folded.add(f.path));
          this.layoutRows(); cx.notify();
        })))
        .child(this.button("reload", this.loading ? "Loading…" : "Refresh", false, t, (cx) => this.load(cx))))
      .when(Boolean(this.error), (e) => e.child(div().p(16).text_color(t.ansi1).child(this.error)))
      .when(!this.error, (e) => e.child(h_flex().flex_1().min_h(0)
        .child(div().id("diff-body").flex_1().min_w(0).h_full().relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(12)
          // Press and drag to select lines: the row under the pointer comes from the list's scroll offset.
          .on_mouse_down("left", (e, cx) => this.pressAt(e, cx))
          .on_window_mouse_move((e, cx) => this.dragTo(e, cx))
          .on_window_mouse_up("left", (_e, cx) => this.release(cx))
          .on_size_change((size) => { this.bodyWidth = size.width; })
          // One character's width, measured: the code font is monospaced.
          .child(div().absolute().top(0).left(0).opacity(0).whitespace_nowrap()
            .on_size_change((size) => { this.charWidth = size.width / (Number(settings().zoom) || 1) / 50; })
            .child("0".repeat(50)))
          .child(v_virtual_list("diff-rows", rows.length, ROW_H, (i) => String(i),
            (range) => rows.slice(range.start, range.end).map((row, k) => this.mark(this.row(row, t, this.rangeAt(range.start + k)), range.start + k, sel, t)))
            .on_item_click((key, cx) => { const row = this.shown()[Number(key)]; if (row?.kind === "file") this.fold(row.file, cx); })
            .track_scroll(this.scroll).size_full())
          .child(Scrollbar.vertical("diff-rows").viewport_from_layout().absolute().inset_0())
          .when(!rows.length, (x) => x.child(div().absolute().top(12).left(16).text_color(t.dim).child(this.loading ? "Loading…" : "No differences")))
          .when(Boolean(sel), (x) => x.child(h_flex().id("sel-bar").absolute().bottom(10).left(16).right(16).h(38).px(12).gap(8).items_center()
            // Its presses aren't the list's: they'd select the row under the bar.
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .rounded(9).bg(t.popover).border_1().border_color(t.border).font_family(settings().ui_font_family ?? "Geist").text_size(12)
            .child(div().flex_1().min_w(0).truncate().child(sel?.label ?? ""))
            .child(div().flex_none().text_size(11).text_color(t.dim).child("line numbers select lines · ⌘C copy · a ask · Esc clear (then Copy and Ask take the whole diff)"))
            .child(this.button("sel-copy", "Copy", false, t, () => this.copySelection()))
            .child(this.button("sel-ask", "Ask agent…", true, t, () => this.askAgent()))))
          .when(this.cut, (x) => x.child(div().absolute().bottom(8).right(16).px(8).py(4).rounded(6).bg(t.raised).text_size(11).text_color(t.dim).child(`Showing the first ${MAX_ROWS.toLocaleString()} lines`))))));
  }
}
