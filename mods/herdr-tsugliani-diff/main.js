import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, VirtualListScrollHandle, TextareaState, Textarea, EditorState, Editor } from "gpui-base";
import { spaces, panes, focused, props, exec, theme, settings, nextCommand, shared, setShared, run, agents, openOverlay, closeOverlay, notify } from "herdr";
import { MAX_ROWS, parse, pairRows, TABS, CLOSE_AFTER_MS, idleVerdict, registered } from "./diff.js";

// A diff as a tab: `git diff <base>...HEAD` by default, inline or side by side.
// props: { folder?, on?, base?, compare? ("HEAD"), withWork?, commit?, working?, file?, preview?, text? }
// text: start in the Text view (selectable); otherwise the last choice, kept for every tab.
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
const hc = (args) => exec("sh", ["-c", HC, "sh", ...args], { timeout: 15000 });
const copyText = (text) => exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text]);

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
  return { label, text: `${label} (${where}):\n\`\`\`diff\n${lines.join("\n")}\n\`\`\`` };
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
    // The Text view: the raw diff in a read-only editor, for real mouse selection and ⌘C.
    this.textState = EditorState.new({ language: "diff", readonly: true, line_numbers: false, folding: false, soft_wrap: false,
      font_family: settings().font_family ?? "JetBrains Mono", font_size: 12 });
    this.textState.set_value("");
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
        const r = await this.git([...await this.range(), ...DIFF, ...only]);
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
        this.textState.set_value(text);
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
  textMode() { return this.p.text ?? shared("herdr-tsugliani-diff.text") === true; }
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

  // ── line selection: click a line, Shift-click another of the same file ──
  pick(i, cx) {
    const row = this.shown()[i];
    if (!row || row.kind === "file" || row.kind === "meta") return;
    const s = this.sel;
    if (this.shift && s && this.shown()[s.from]?.file === row.file) s.to = i;
    else if (s && s.from === i && s.to === i) this.sel = null;
    else this.sel = { from: i, to: i };
    cx.notify();
  }

  selected() {
    if (!this.sel) return null;
    const lo = Math.min(this.sel.from, this.sel.to), hi = Math.max(this.sel.from, this.sel.to);
    const rows = this.shown().slice(lo, hi + 1).filter((r) => r.kind !== "file" && r.kind !== "meta");
    return rows.length ? { lo, hi, ...snippet(rows, `${this.what()}, in ${this.root}`) } : null;
  }

  copySelection() {
    const s = this.selected();
    if (!s) return;
    copyText(s.text).then(() => notify({ title: "Copied", body: s.label }))
      .catch((e) => notify({ title: "Couldn't copy", body: String(e?.message ?? e), level: "error" }));
  }

  // Agents to ask, the likeliest first: in this repo and this space, then this repo, then this space.
  candidates() {
    const cwd = new Map(panes().map((p) => [p.pane, p.cwd]));
    const tab = this.p.token || this.p.preview ? (shared(TABS) ?? {})[this.p.token ?? this.p.preview] : null;
    const space = tab ? spaces().find((sp) => sp.tabs.some((x) => x.id === tab))?.id : spaces().find((sp) => sp.active)?.id;
    const machine = this.on ?? null;
    const rank = (a) => {
      const there = (a.address.includes("/") ? a.address.split("/")[0] : null) === machine;
      const dir = cwd.get(a.pane) ?? "";
      const inRepo = there && this.root && (dir === this.root || dir.startsWith(this.root + "/"));
      return (inRepo ? 0 : 2) + (a.space === space ? 0 : 1);
    };
    return agents().map((a) => ({ a, r: rank(a) })).sort((x, y) => x.r - y.r || y.a.seq - x.a.seq)
      .map(({ a }) => ({ address: a.address, name: a.program?.name ?? a.app ?? "agent", where: [a.space_name, a.tab_name].filter(Boolean).join(" / "), status: a.status }));
  }

  // In the Text view: what was copied last (select, ⌘C), as the snippet.
  async askCopied() {
    const r = await exec("pbpaste", []).catch(() => null);
    const clip = (r?.stdout ?? "").replace(/\s+$/, "");
    if (!clip) { notify({ title: "Nothing copied", body: "Select lines with the mouse and press ⌘C first.", level: "error" }); return; }
    const label = this.p.file ?? this.what();
    this.askAgent({ label, text: `${label} (${this.what()}, in ${this.root}):\n\`\`\`diff\n${clip}\n\`\`\`` });
  }

  askAgent(given) {
    const s = given ?? this.selected();
    if (!s) return;
    const list = this.candidates();
    if (!list.length) { notify({ title: "No agent to ask", body: "Start an agent in a terminal first.", level: "error" }); return; }
    openOverlay({ mod: MOD, kind: "dialog", width: 600, height: 500, props: { ask: { label: s.label, text: s.text, agents: list.slice(0, 6) } } });
  }

  // ── the Ask dialog (this mod, opened as an overlay) ──
  initAsk(ask, cx) {
    this.ask = ask;
    this.to = ask.agents[0]?.address;
    this.note = TextareaState.new({ placeholder: "Your question or what to fix…", rows: 5 });
    this.note.on("submit", () => this.sendAsk());
    this.handle = cx.focus_handle();
    this.note.focus();
    cx.timer.after(400, () => this.note.focus());
  }

  // Sent before the dialog closes: closing cancels its unfinished tasks.
  sendAsk() {
    const note = this.note.value().trim();
    if (this.sending || !this.to) return;
    this.sending = true;
    const overlay = props().overlay, to = this.to;
    const text = `${this.ask.text}\n\n${note || "What do you think of this?"}`;
    hc(["send", to, text])
      .then((r) => r?.code === 0 ? notify({ title: `Sent to ${to}`, body: this.ask.label })
        : notify({ title: `Couldn't send to ${to}`, body: (r?.stderr || r?.stdout || "").trim(), level: "error" }))
      .catch((e) => notify({ title: `Couldn't send to ${to}`, body: String(e?.message ?? e), level: "error" }))
      .finally(() => closeOverlay(overlay));
  }

  renderAsk(t) {
    const close = () => closeOverlay(props().overlay);
    const mono = settings().font_family ?? "JetBrains Mono";
    const body = this.ask.text.split("\n").slice(2, -1);
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    const agentRow = (g) => h_flex().id(`to-${g.address}`).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .when(g.address === this.to, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.to = g.address; cx.notify(); })
      .child(div().w(10).flex_none().text_color(t.accent).child(g.address === this.to ? "●" : ""))
      .child(div().w(90).flex_none().font_family(mono).text_size(12).child(g.address))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(`${g.name} · ${g.where}`))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(g.status ?? ""));
    return v_flex().id("diff-ask").track_focus(this.handle).size_full().min_h(0).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if (e.keystroke === "cmd-enter") this.sendAsk();
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().h(44).flex_none().px(18).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().text_size(15).font_semibold().child("Ask an agent about this code")))
      .child(v_flex().flex_1().min_h(0).px(18).py(14).gap(6)
        .child(div().text_size(11.5).text_color(t.dim).truncate().child(this.ask.label))
        .child(v_flex().id("ask-code").max_h(110).overflow_y_scroll().p(8).rounded(8).bg(t.background).border_1().border_color(t.border)
          .font_family(mono).text_size(11.5)
          .children(body.slice(0, 40).map((l) => div().whitespace_nowrap().truncate()
            .text_color(l[0] === "+" ? t.ansi2 : l[0] === "-" ? t.ansi1 : l.startsWith("@@") ? t.dim : t.foreground).child(l || " "))))
        .child(div().pt(8).text_size(11.5).text_color(t.dim).child("Send to"))
        .child(v_flex().gap(1).children(this.ask.agents.map(agentRow)))
        .child(div().pt(8).text_size(11.5).text_color(t.dim).child("Comment"))
        .child(div().p(8).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).child(Textarea.new(this.note))))
      .child(h_flex().h(52).flex_none().px(18).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().text_size(11).text_color(t.dim).child("⌘↵ send · Esc cancel"))
        .child(button("ask-cancel", "Cancel", false, close))
        .child(button("ask-send", this.sending ? "Sending…" : "Send", true, () => this.sendAsk())));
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

  row(row, t) {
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
    if (row.kind === "@") return div().w_full().h(ROW_H).flex_none().pl(92).flex().items_center().truncate().text_color(t.dim).bg(t.surface).child(row.text);
    if (row.kind === "pair") return h_flex().w_full().h(ROW_H).flex_none()
      .child(this.side(row.left, "-", t)).child(div().w(1).h_full().flex_none().bg(t.border)).child(this.side(row.right, "+", t));
    if (row.kind === "meta") return div().w_full().h(ROW_H).flex_none().pl(92).flex().items_center().text_color(t.dim).child(row.text);
    return h_flex().w_full().h(ROW_H).flex_none().items_center()
      .when(row.kind === "+", (e) => e.bg(t.ansi2 + "1c")).when(row.kind === "-", (e) => e.bg(t.ansi1 + "1c"))
      .child(div().w(40).flex_none().text_right().text_color(t.dim).child(row.a === undefined ? "" : String(row.a)))
      .child(div().w(40).flex_none().text_right().text_color(t.dim).child(row.b === undefined ? "" : String(row.b)))
      .child(div().w(12).ml(8).flex_none().text_color(row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : t.dim).child(row.kind === " " ? "" : row.kind))
      .child(div().flex_1().min_w(0).truncate().child(row.text));
  }

  // A selected row: tinted, with a bar on its left edge.
  mark(el, i, sel, t) {
    if (!sel || i < sel.lo || i > sel.hi) return el;
    return div().w_full().h(ROW_H).flex_none().relative().bg(t.accent + "30").child(el)
      .child(div().absolute().left(0).top(0).bottom(0).w(3).bg(t.accent));
  }

  side(row, sign, t) {
    const changed = row && row.kind !== " ";
    const tint = sign === "-" ? t.ansi1 : t.ansi2;
    return h_flex().flex_1().min_w(0).h_full().items_center()
      .when(!row, (e) => e.bg(t.surface)).when(Boolean(changed), (e) => e.bg(tint + "1c"))
      .child(div().w(40).flex_none().text_right().text_color(t.dim).child(row ? String(sign === "-" ? row.a : row.b) : ""))
      .child(div().w(12).ml(8).flex_none().text_color(tint).child(changed ? sign : ""))
      .child(div().flex_1().min_w(0).truncate().child(row ? row.text : ""));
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
    if (this.ask) return this.renderAsk(theme());
    const t = theme(), add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const stats = this.p.file ? this.what()
      : [this.ahead != null && !this.p.commit && !this.p.working ? `${this.ahead} commits ahead, ${this.behind} behind` : null, `${this.files.length} files`].filter(Boolean).join(" · ");
    const rows = this.shown();
    const canWork = !this.p.commit && !this.p.working && this.compare === "HEAD";
    const text = this.textMode();
    const sel = text ? null : this.selected();
    return v_flex().id("herdr-tsugliani-diff").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13).track_focus(this.handle)
      // Not in the Text view: the editor keeps the keyboard there, for ⌘C.
      .on_mouse_down("left", () => { if (!this.textMode()) this.handle.focus(); })
      .on_modifiers_changed((e) => { this.shift = e.modifiers.shift; })
      .on_key_down((e, cx) => {
        this.shift = e.modifiers.shift;
        if (sel && e.key === "escape") { this.sel = null; cx.notify(); }
        else if (sel && e.key === "c") this.copySelection();
        else if (sel && e.key === "a") this.askAgent();
        else if (this.textMode()) return;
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
        .when(canWork, (e) => e.child(this.button("with-work", "Include uncommitted", this.withWork, t, (cx) => { this.withWork = !this.withWork; this.load(cx); })))
        .when(!text, (e) => e.child(this.button("split", this.split() ? "View: Side by side" : "View: Inline", false, t, (cx) => { this.sel = null; setShared("herdr-tsugliani-diff.split", !this.split()); cx.notify(); })))
        .child(this.button("text", "Text", text, t, (cx) => { this.sel = null; delete this.p.text; setShared("herdr-tsugliani-diff.text", !text); cx.notify(); }))
        .when(!this.p.file && !text, (e) => e.child(this.button("fold-all", this.folded.size ? "Expand all" : "Collapse all", false, t, (cx) => {
          if (this.folded.size) this.folded.clear(); else this.files.forEach((f) => this.folded.add(f.path));
          this.layoutRows(); cx.notify();
        })))
        .child(this.button("reload", this.loading ? "Loading…" : "Refresh", false, t, (cx) => this.load(cx))))
      .when(Boolean(this.error), (e) => e.child(div().p(16).text_color(t.ansi1).child(this.error)))
      .when(!this.error && text, (e) => e.child(v_flex().flex_1().min_h(0).relative()
        .child(div().flex_1().min_h(0).child(Editor.new(this.textState).size_full()))
        .child(h_flex().h(38).flex_none().px(12).gap(8).items_center().border_t(1).border_color(t.border).bg(t.chrome).text_size(12)
          .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child("Select with the mouse · ⌘C copies · Ask agent… sends what you copied"))
          .child(this.button("text-ask", "Ask agent…", true, t, () => this.askCopied())))))
      .when(!this.error && !text, (e) => e.child(h_flex().flex_1().min_h(0)
        .child(div().flex_1().min_w(0).h_full().relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(12)
          .child(v_virtual_list("diff-rows", rows.length, ROW_H, (i) => String(i),
            (range) => rows.slice(range.start, range.end).map((row, k) => this.mark(this.row(row, t), range.start + k, sel, t)))
            .on_item_click((key, cx) => { const row = this.shown()[Number(key)]; if (row?.kind === "file") this.fold(row.file, cx); else this.pick(Number(key), cx); })
            .track_scroll(this.scroll).size_full())
          .child(Scrollbar.vertical("diff-rows").viewport_from_layout().absolute().inset_0())
          .when(!rows.length, (x) => x.child(div().absolute().top(12).left(16).text_color(t.dim).child(this.loading ? "Loading…" : "No differences")))
          .when(Boolean(sel), (x) => x.child(h_flex().absolute().bottom(10).left(16).right(16).h(38).px(12).gap(8).items_center()
            .rounded(9).bg(t.popover).border_1().border_color(t.border).font_family(settings().ui_font_family ?? "Geist").text_size(12)
            .child(div().flex_1().min_w(0).truncate().child(sel?.label ?? ""))
            .child(div().flex_none().text_size(11).text_color(t.dim).child("⇧-click extends · c copy · a ask · Esc clear"))
            .child(this.button("sel-copy", "Copy", false, t, () => this.copySelection()))
            .child(this.button("sel-ask", "Ask agent…", true, t, () => this.askAgent()))))
          .when(this.cut, (x) => x.child(div().absolute().bottom(8).right(16).px(8).py(4).rounded(6).bg(t.raised).text_size(11).text_color(t.dim).child(`Showing the first ${MAX_ROWS.toLocaleString()} lines`))))));
  }
}
