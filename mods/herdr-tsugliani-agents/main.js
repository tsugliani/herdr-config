// Agents in grouped or priority views; parents take their most urgent sub-agent's place.
// herdr-tsugliani-agents changes: the title on its own line (see row), and agents idle
// for INACTIVE_MS (not pinned, not focused, no busy sub-agent) leave Idle (or their
// space) for an Inactive section at the bottom, faded and folded until opened. Any new
// activity brings them back. The rail shows active agents only. How long an agent has
// been idle comes from the core (status_ms, from `terminal.list` every CORE_MS), so every
// device agrees even if it slept through a change; this device's own record only fills in
// when the core doesn't answer. (terminals() carries a status_ms too, but it isn't kept
// up to date.)

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { Restarter, RESTART_TICK_MS } from "./restart.js";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, checking, layoutOptions, setBadge, notify, terminalRows } from "herdr";
import { exec, nativeWindows } from "./platform.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  // Settings › Look › Sidebar button set to Hide: the sidebar goes away (cmd-b or the
  // tab bar's sidebar button bring it back) instead of folding to the rail.
  if (!narrow() && layoutOptions().sidebar_button === "hide") { setShared("sidebar.width", width); run("layout.hide", { id: "sidebar" }); return; }
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const INACTIVE_MS = 2 * 3600000;
const CORE_MS = 30000;

// Each terminal's last status change on its core (ms), by address, in one `hc connect`.
// On Windows without WSL a local `hc connect` doesn't reach the other machines' cores, so
// each machine an agent is on gets its own `hc connect` run there; its bare addresses
// ("t3") are qualified as agents() names them ("zboxdev/t3").
const CONNECT = 'H=$(command -v hc || echo "$HOME/.local/bin/hc"); printf "%s" "$1" | "$H" connect';
async function listOn(on) {
  const req = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "terminal.list", params: {} }) + "\n";
  const r = await exec("sh", ["-c", CONNECT, "sh", req], on ? { on, timeout: 15000 } : { timeout: 15000 });
  for (const line of String(r.stdout ?? "").split("\n")) {
    let reply = null;
    try { reply = JSON.parse(line); } catch { continue; }
    if (reply?.id !== 1 || !Array.isArray(reply.result?.terminals)) continue;
    return Object.fromEntries(reply.result.terminals.filter((t) => t.address && Number.isFinite(t.status_ms))
      .map((t) => [on && !t.address.includes("/") ? `${on}/${t.address}` : t.address, t.status_ms]));
  }
  return null;
}
async function coreSince() {
  if (checking()) return null; // herdr-app check: no hc connect
  if (!nativeWindows()) return listOn(null);
  const ms = new Set(agents().map((a) => a.address.indexOf("/") > 0 ? a.address.slice(0, a.address.indexOf("/")) : ""));
  const got = await Promise.all([...ms].map((m) => listOn(m || null).catch(() => null)));
  return got.some(Boolean) ? Object.assign({}, ...got.filter(Boolean)) : null;
}
const INACTIVE_FADE = 0.5;
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
// A kept sub-agent (one with a pane) is in agents() too: it keeps its own status, done included.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu || props()?.agentMenu) return;
    this.folded = new Set();
    // An agent's helpers (sub-agents): address -> folded, as last chosen here; others
    // follow Settings › Look › Helpers (the layout's helpers option).
    this.kids = new Map();
    // Inactive starts folded; opening it is remembered.
    if (localStorage.getItem("inactive.open") !== "1") this.folded.add("inactive");
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.looked = JSON.parse(localStorage.getItem("looked") ?? "{}"); } catch { this.looked = {}; }
    if (!this.looked || typeof this.looked !== "object" || Array.isArray(this.looked)) this.looked = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    this.core = {};
    cx.timer.every(30000, (cx) => cx.notify());
    // The Dock badge: agents waiting on you (blocked, or done and not looked at yet).
    // Its own cheap timer, so it keeps counting while the sidebar is hidden and
    // while Herdr is in the background, which is when the badge matters.
    if (!checking()) { this.badgeTick(); cx.timer.every(2000, () => this.badgeTick()); }
    // Idle Claude Code sessions restart onto an installed update and resume (restart.js).
    // Not on Windows without WSL: it reads and stops processes with ps, pgrep and kill.
    if (!checking()) {
      this.restarter = new Restarter({ exec, cursor: (cx, address) => this.cursorAt(cx, address) });
      if (!nativeWindows()) cx.timer.every(RESTART_TICK_MS, (cx) => this.restarter.tick(cx, agents(), terminals(), window()?.active !== false).catch((e) => console.log(`restart: ${e}`)));
    }
    // Waits while the window is hidden (minimized, covered, another Space); render catches up.
    cx.timer.every(CORE_MS, (cx) => { if (window()?.visible === false) this.missed = true; else this.readCore(cx); });
    this.readCore(cx);
  }

  // Where the cursor is in a terminal: { col, line } (the text of its row), or null.
  // Read from its view by selecting at the cursor, then cleared. terminals() only shows
  // the selection on a later call, hence the pause. A selection the person made is left
  // alone (null), and so is a terminal without a view.
  async cursorAt(cx, address) {
    const t = terminals().find((x) => x.address === address);
    if (!t || t.selection) return null;
    run("terminal.select", { terminal: address, at: "cursor" });
    await cx.sleep(300);
    const sel = terminals().find((x) => x.address === address)?.selection ?? null;
    run("terminal.clear_selection", { terminal: address });
    if (!sel) return null;
    const row = terminalRows(address, sel.end.row, 1)?.rows?.[0];
    return row ? { col: sel.end.col, line: row.cells.map((c) => c.text || " ").join("") } : null;
  }

  badgeTick() {
    const waiting = agents().filter((a) => a.status === "blocked" || a.status === "done").length;
    const text = waiting ? String(waiting) : null;
    if (text === this.badge) return;
    this.badge = text;
    setBadge(text);
  }

  readCore(cx) {
    if (this.readingCore) return;
    this.readingCore = true;
    cx.spawn(async (cx) => {
      try { const got = await coreSince(); if (got) { this.core = got; cx.notify(); } }
      catch {} finally { this.readingCore = false; }
    });
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  // Looking at an agent restarts its idle clock, so it leaves Inactive for INACTIVE_MS.
  since(a) {
    const at = this.core[a.address] ?? this.changed[a.address]?.at ?? 0;
    return a.status === "idle" || a.status === "done" ? Math.max(at, this.looked[a.address] ?? 0) : at;
  }

  kidsFolded(address) {
    return this.kids.get(address) ?? layoutOptions().helpers === "folded";
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  // Right-click on an agent: its address (`t7`, or `machine/t7` on another machine)
  // is what `hc read`/`hc send` take. A Claude Code session also has a name other
  // sessions message it by (SendMessage), kept in ~/.claude/sessions/<pid>.json.
  async openAgentMenu(a, tab) {
    const where = [a.space_name, tab].filter(Boolean).join(" / ");
    const session = await this.claudeName(a.address).catch(() => null);
    openOverlay({ mod: "herdr-tsugliani-agents", kind: "popup", width: 250, height: session ? 140 : 108,
      props: { agentMenu: { address: a.address, program: a.program?.name ?? "", where, session } } });
  }

  async claudeName(address) {
    const g = await this.restarter.get(address);
    const pid = g?.foreground?.pid;
    if (!pid || !/(^|[\\/])claude(\.exe)?$/i.test(g.foreground.argv?.[0] ?? "")) return null;
    const slash = address.indexOf("/");
    const on = slash > 0 ? address.slice(0, slash) : null;
    const r = await exec("sh", ["-c", 'cat "$HOME/.claude/sessions/$1.json"', "sh", String(pid)], { on, timeout: 3000 });
    const name = JSON.parse(r?.stdout ?? "")?.name;
    return typeof name === "string" && name ? name : null;
  }

  agentMenu(t, m) {
    const copy = (cx, text, what) => {
      try { cx.write_to_clipboard(text); notify({ title: `Copied ${what}`, body: text }); }
      catch (e) { notify({ title: "Couldn't copy", body: String(e?.message ?? e), level: "error" }); }
      finally { closeOverlay(props().overlay); }
    };
    const who = [m.program, m.where].filter(Boolean).join(", ");
    const note = m.session
      ? `Work with the Claude Code session ${m.session}${m.where ? ` (${m.where})` : ""}. ` +
        `Message it with SendMessage({to: "${m.session}", message: "..."}).`
      : `Work with agent ${m.address}${who ? ` (${who})` : ""} in Herdr. ` +
        `Read its screen with \`hc read ${m.address} --lines 200\`; ` +
        `message it with \`hc send ${m.address} "<text>"\` (add --wait to wait for its turn to end).`;
    const item = (id, iconName, text, act) => h_flex()
      .id(id).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground)
      .cursor_pointer().hover((el) => el.bg(t.hover)).on_click(act)
      .child(svg(`mods/workspace-chrome/${iconName}.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().child(text));
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).truncate().child(m.session ? `${m.session} · ${m.address}` : `Agent ${m.address}`))
      .when(Boolean(m.session), (el) => el.child(item("am-name", "terminal", `Copy session name (${m.session})`, (_e, cx) => copy(cx, m.session, "session name"))))
      .child(item("am-id", "files", `Copy agent ID (${m.address})`, (_e, cx) => copy(cx, m.address, "agent ID")))
      .child(item("am-note", "file-text", "Copy hand-off note", (_e, cx) => copy(cx, note, "hand-off note")));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(cx) {
    if (this.missed && window()?.visible !== false) { this.missed = false; this.readCore(cx); }
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    if (props()?.agentMenu) return this.agentMenu(t, props().agentMenu);
    const collapsed = narrow();
    const sort = sortOf();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    for (const a of list) if (a.focused) this.looked[a.address] = now;
    // Older than INACTIVE_MS it no longer changes anything.
    for (const [k, at] of Object.entries(this.looked)) if (now - at > INACTIVE_MS) delete this.looked[k];
    localStorage.setItem("looked", JSON.stringify(this.looked));
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(all, a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
    const kidRank = (k) => { const s = kidStatus(k, this.listed); return RANK[s === "done" ? "idle" : s] ?? 0; };
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => kidRank(s.t)))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    // Idle a long while (its sub-agents too), and not the one you're on: inactive.
    const isInactive = (a) => !a.pinned && !a.focused && (rankOf(a) || RANK.idle) === RANK.idle && now - this.since(a) > INACTIVE_MS;
    const inactive = list.filter(isInactive);
    const rest = list.filter((a) => !a.pinned && !isInactive(a));
    list = [...pinned, ...rest, ...inactive];
    setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.tree(all, a.address);
      const r = row(a, i, subs);
      if (this.kidsFolded(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.kidsFolded(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.kids.set(a.address, open);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
        .on_mouse_down("right", () => this.openAgentMenu(a, label(a)))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      // Both a space name and a title to show: the title goes on a second line instead
      // of being squeezed beside the name and cut short.
      const twoLines = full && Boolean(more);
      const line = h_flex()
        .gap(9)
        .items_center()
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.kids.set(a.address, !this.kidsFolded(a.address));
            cx.notify();
          })).child(pic)))
        .child(h_flex().flex_1().min_w(0)
          .child(div().min_w(0).when(!twoLines, el => el.max_w(200)).truncate().text_color(idle ? t.muted : t.foreground).child(name)))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(this.hovered === a.address, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, byPriority && !isPinned));
      return v_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(twoLines ? 44 : 30)
        .flex_none()
        .rounded(8)
        .justify_center()
        .gap(1)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .on_mouse_down("right", () => this.openAgentMenu(a, label(a)))
        .child(line)
        // The title runs the row's full width under the name, indented past the icon.
        .when(twoLines, el => el.child(div().pl(pic ? 25 : 0).min_w(0).truncate().text_size(11.5).text_color(t.dim).child(more)));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }
    if (inactive.length) groups.push({ id: "inactive", label: "Inactive", status: null, members: inactive, faded: true });

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          if (g.id === "inactive") localStorage.setItem("inactive.open", open ? "0" : "1");
          cx.notify();
        })
        .when(Boolean(g.faded), (el) => el.tooltip(`Idle for ${INACTIVE_MS / 3600000}h or more. Any activity brings an agent back.`))
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open || g.faded, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.filter((a) => !isInactive(a)).flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids).map((el) => (g.faded ? el.opacity(INACTIVE_FADE) : el)))]);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "herdr-tsugliani-agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
