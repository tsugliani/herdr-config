// Restarts idle Claude Code sessions once an update is installed, resuming the same
// conversation. Claude Code's own /restart refuses in some states (Remote Control
// connected, for one), so this does it from outside: /exit, then the same command line
// again with --resume <session id>, in the same terminal. Works on other machines too.
// A session with Remote Control connected (bridgeSessionId in its session file) comes back
// with --remote-control, so the phone can find it again.
//
// A session is restarted only when all of these hold:
//   - its footer says "Update installed" (Claude Code downloaded a newer version)
//   - it is idle, or done and already looked at, for IDLE_MS, and it isn't the pane you're
//     looking at (focused while the Herdr window is the active one)
//   - its prompt is empty: no draft, which /exit would throw away. Claude Code's grey
//     suggested prompt reads like a draft in plain text; it is told apart by the cursor,
//     which sits before a suggestion and after typed text (api.cursor: main.js reads it
//     from the terminal's view). Without a view to ask, it counts as a draft.
//   - it runs no shell started in the last hour (a background command) and has no live
//     sub-agents. Shells older than OLD_SHELL_S count as stuck: they are killed, with what
//     runs under them, just before /exit.
//   - its command line has only flags it knows (relaunch below); a prompt given on the
//     command line would be sent again, so that is never restarted
//   - it hasn't been tried in the last RETRY_MS
// The session id comes from Claude Code's own ~/.claude/sessions/<pid>.json.
//
// Leaving: /exit may ask about an unsent feedback draft; Esc discards it and exits. The
// shell must be back within EXIT_WAIT_MS (a long session can take 20 s and more to quit),
// then the relaunch is typed, once more if Claude isn't in front after a while. A session
// that doesn't exit or start again is left alone for FAILED_MS. One restart per tick.
//
// hc runs with every HC_* variable cleared: with one set (Herdr's own environment can carry
// HC_TERMINAL_ID), `hc send` delivers the text as a message from that terminal
// (<hc from="t3">/exit</hc>) instead of typing it, and Claude Code doesn't run it.
//
// No herdr import, so node --test can load it: main.js hands in { exec, cursor }.

export const RESTART_TICK_MS = 60000;
const IDLE_MS = 3 * 60000;
const RETRY_MS = 30 * 60000;
const EXIT_WAIT_MS = 45000;
// A session that didn't exit is left alone this long: something about it isn't understood.
const FAILED_MS = 24 * 3600000;

const HC = 'for v in $(env | sed -n "s/^\\(HC_[A-Za-z0-9_]*\\)=.*/\\1/p"); do unset "$v"; done; H=$(command -v hc || echo "$HOME/.local/bin/hc"); exec "$H" "$@"';

// Flags that pass through to the relaunch, by how many values they take.
const BOOL = new Set([
  "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--ax-screen-reader",
  "--bare", "--brief", "--chrome", "--no-chrome", "--ide", "--disable-slash-commands",
  "--exclude-dynamic-system-prompt-sections", "--strict-mcp-config", "--verbose", "--restricted", "--safe-mode",
]);
const ONE = new Set([
  "--agent", "--agents", "--append-system-prompt", "--append-system-prompt-file", "--autocompact",
  "--effort", "--fallback-model", "--model", "--permission-mode", "--plugin-dir", "--plugin-url",
  "--setting-sources", "--settings", "--system-prompt", "--system-prompt-file", "--debug-file",
  "-n", "--name", "--system-prompt-snapshot", "--remote-control-session-name-prefix",
]);
// <values...>: everything up to the next flag.
const MANY = new Set([
  "--add-dir", "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools",
  "--mcp-config", "--betas", "--tools",
]);
// [value]: kept only bare.
const OPTIONAL = new Set(["-d", "--debug", "--prompt-suggestions", "--remote-control"]);
// Pick the session: dropped, the relaunch names it. [value] / <value> after some.
const SESSION_BOOL = new Set(["-c", "--continue", "--fork-session"]);
const SESSION_OPTIONAL = new Set(["-r", "--resume", "--from-pr", "--teleport"]);
const SESSION_ONE = new Set(["--session-id"]);

// Single-quoted for sh.
const quote = (s) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

// The command line again, resuming `sid`. null when it holds anything it doesn't know
// (a prompt, --print, a worktree, a flag added later...).
export function relaunch(argv, sid, remote = false) {
  if (!Array.isArray(argv) || !argv.length || !/(^|\/)claude$/.test(argv[0])) return null;
  const out = [];
  const value = (i) => argv[i] != null && !argv[i].startsWith("-");
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf("=");
    const name = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
    if (name !== a) { // --flag=value
      if (SESSION_OPTIONAL.has(name) || SESSION_ONE.has(name)) continue;
      if (ONE.has(name) || MANY.has(name) || OPTIONAL.has(name)) { out.push(a); continue; }
      return null;
    }
    if (SESSION_BOOL.has(a)) continue;
    if (SESSION_OPTIONAL.has(a)) { if (value(i + 1)) i++; continue; }
    if (SESSION_ONE.has(a)) { if (!value(i + 1)) return null; i++; continue; }
    if (BOOL.has(a)) { out.push(a); continue; }
    if (OPTIONAL.has(a)) { if (value(i + 1)) return null; out.push(a); continue; }
    if (ONE.has(a)) { if (argv[i + 1] == null) return null; out.push(a, argv[++i]); continue; }
    if (MANY.has(a)) {
      if (!value(i + 1)) return null;
      out.push(a);
      while (value(i + 1)) out.push(argv[++i]);
      continue;
    }
    return null;
  }
  if (remote && !out.some((a) => a === "--remote-control" || a.startsWith("--remote-control="))) out.push("--remote-control");
  return ["claude", ...out, "--resume", sid].map(quote).join(" ");
}

// The bottom of a Claude Code screen: whether an update is waiting and the prompt is empty.
export function readScreen(text) {
  const lines = String(text ?? "").replace(/\n+$/, "").split("\n");
  // The prompt box: a ❯ line under a rule; the last one on screen.
  let p = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^❯/.test(lines[i])) { p = i; break; }
  // The top rule may carry the session title: "──── <title> ─".
  const rule = (l) => /^─{10,}(.* ─)?\s*$/.test(l ?? "");
  if (p < 1 || !rule(lines[p - 1])) return { ok: false, why: "no prompt" };
  let end = p + 1;
  while (end < lines.length && !rule(lines[end])) end++;
  if (end >= lines.length) return { ok: false, why: "no prompt" };
  const typed = lines.slice(p, end).join("\n").replace(/^❯/, "").trim();
  if (!/Update installed/.test(lines[p - 2] ?? "")) return { ok: false, why: "no update" };
  if (typed) return { ok: false, why: "draft", typed };
  return { ok: true };
}

// The text in the prompt is Claude Code's grey suggestion, not a draft: a single line with
// the cursor still at its start, right after "❯ ". `cur`: { col, line }, the cursor's
// column and the text of its row (null when it couldn't be read).
export function isSuggestion(cur, typed) {
  if (!cur || !typed || typed.includes("\n") || !Number.isInteger(cur.col)) return false;
  const line = String(cur.line ?? "");
  return /^❯/.test(line) && cur.col <= 2 && line.slice(1).trim() === typed;
}

// Prints the session file of `pid`, then a line per child process: pid, elapsed
// ([[dd-]hh:]mm:ss, the same on macOS and Linux) and command.
const PROBE = 'f="$HOME/.claude/sessions/$1.json"; [ -f "$f" ] || exit 3; cat "$f"; echo; echo "--children--"; ps -A -o ppid= -o pid= -o etime= -o comm= | awk -v p="$1" \'$1 == p { $1 = ""; print }\'';
const SHELLS = /(^|\/)-?(sh|bash|zsh|dash|fish|ksh)$/;
export const OLD_SHELL_S = 3600;
// Kills each pid given and everything under it: children first, so none is left orphaned.
const KILL = 'tree() { for c in $(pgrep -P "$1"); do tree "$c"; done; echo "$1"; }; for p in "$@"; do kill $(tree "$p") 2>/dev/null; done; true';

// [[dd-]hh:]mm:ss -> seconds.
export function seconds(etime) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(etime ?? "").trim());
  if (!m) return NaN;
  return ((+(m[1] ?? 0) * 24 + +(m[2] ?? 0)) * 60 + +m[3]) * 60 + +m[4];
}

export function readProbe(stdout) {
  const [json, kids = ""] = String(stdout ?? "").split("--children--");
  let s = null;
  try { s = JSON.parse(json); } catch { return null; }
  const shells = [];
  for (const line of kids.split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (m && SHELLS.test(m[3])) shells.push({ pid: +m[1], age: seconds(m[2]), cmd: m[3] });
  }
  return { sessionId: s?.sessionId ?? null, remote: s?.bridgeSessionId != null, shells };
}

// A shell blocks the restart unless it has run for OLD_SHELL_S (unknown age blocks).
export const busyShells = (shells) => shells.filter((sh) => !(sh.age >= OLD_SHELL_S));

// Ready to restart, from a fresh `hc get --json`: idle (or done and seen) long enough.
export function settled(g, now) {
  const st = g?.status?.state;
  if (g?.state !== "live" || !g.foreground || g.foreground.pid === g.pid) return false;
  if (!/(^|\/)claude$/.test(g.foreground.argv?.[0] ?? "")) return false;
  const seen = st === "idle" || (st === "done" && g.labels?.["herdr.seen"] === String(g.turn));
  return seen && Number.isFinite(g.status_ms) && now - g.status_ms >= IDLE_MS;
}

const isClaude = (cmd) => /(^|\/)claude$/.test(cmd ?? "");
// The shell is in front again (no foreground, or the shell's own pid).
export const atShell = (g) => g?.state === "live" && (!g.foreground || g.foreground.pid === g.pid);
// What Claude Code asks on /exit with an unsent feedback draft.
export const EXIT_QUESTION = /Esc to discard and exit/i;

export class Restarter {
  constructor(api) {
    this.api = api;
    this.busy = false;
    this.hc = (args) => api.exec("sh", ["-c", HC, "sh", ...args]);
  }

  // Shared by every copy of the view (localStorage is the mod's), re-read before acting.
  tried() {
    try {
      const t = JSON.parse(localStorage.getItem("restart.tried") ?? "{}");
      return t && typeof t === "object" && !Array.isArray(t) ? t : {};
    } catch { return {}; }
  }

  // `until`: when it may be tried again.
  remember(address, until) {
    const now = Date.now();
    const tried = this.tried();
    tried[address] = until;
    for (const [k, at] of Object.entries(tried)) if (at < now) delete tried[k];
    localStorage.setItem("restart.tried", JSON.stringify(tried));
  }

  async get(address) {
    const r = await this.hc(["get", address, "--json"]).catch(() => null);
    try { return JSON.parse(r?.stdout ?? ""); } catch { return null; }
  }

  // At most one restart per tick. agentList: agents(); all: terminals(); windowActive:
  // whether Herdr's window is the one in front (a focused pane is skipped only then).
  async tick(cx, agentList, all, windowActive = true) {
    if (this.busy) return;
    this.busy = true;
    try {
      const live = all.filter((t) => t.state === "live");
      const tried = this.tried();
      for (const a of agentList) {
        if ((a.focused && windowActive) || (a.status !== "idle" && a.status !== "done")) continue;
        if (Date.now() < (tried[a.address] ?? 0)) continue;
        if (live.some((k) => k.parent === a.address)) continue;
        const t = live.find((x) => x.address === a.address);
        if (!/(^|\/)claude$/.test(t?.foreground?.argv?.[0] ?? "")) continue;
        if (await this.restart(cx, a.address)) return;
      }
    } finally {
      this.busy = false;
    }
  }

  // true when it went ahead (whether or not the relaunch worked).
  async restart(cx, address) {
    const { exec } = this.api;
    const hc = this.hc;
    const slash = address.indexOf("/");
    const on = slash > 0 ? address.slice(0, slash) : null;

    const g = await this.get(address);
    if (!settled(g, Date.now())) return false;
    const r = await hc(["read", address, "--json"]).catch(() => null);
    let text = null;
    try { text = JSON.parse(r?.stdout ?? "").text; } catch { return false; }
    const screen = readScreen(text);
    if (!screen.ok) {
      if (screen.why !== "draft" || !this.api.cursor) return false;
      const cur = await this.api.cursor(cx, address).catch(() => null);
      if (!isSuggestion(cur, screen.typed)) return false;
    }
    const pr = await exec("sh", ["-c", PROBE, "sh", String(g.foreground.pid)], { on }).catch(() => null);
    const probe = pr?.code === 0 ? readProbe(pr.stdout) : null;
    if (!probe?.sessionId || !/^[0-9a-f-]{36}$/.test(probe.sessionId) || busyShells(probe.shells).length) return false;
    const cmd = relaunch(g.foreground.argv, probe.sessionId, probe.remote);
    if (!cmd) return false;
    // Another copy may have just done it.
    if (Date.now() < (this.tried()[address] ?? 0)) return false;

    this.remember(address, Date.now() + RETRY_MS);
    console.log(`restart: ${address} -> ${cmd}`);
    if (probe.shells.length) {
      console.log(`restart: ${address} killing stuck shells ${probe.shells.map((sh) => sh.pid).join(" ")}`);
      await exec("sh", ["-c", KILL, "sh", ...probe.shells.map((sh) => String(sh.pid))], { on }).catch(() => null);
      await cx.sleep(1000);
    }
    const sent = await hc(["send", address, "/exit"]).catch(() => null);
    if (sent?.code !== 0) { console.log(`restart: ${address} /exit not sent: ${sent?.stderr ?? ""}`); this.remember(address, Date.now() + FAILED_MS); return true; }

    // Wait for the shell to be in front again, then start Claude where it was.
    if (!(await this.waitFor(cx, address, (g) => atShell(g), true))) {
      console.log(`restart: ${address} didn't exit, left alone for a day`);
      this.remember(address, Date.now() + FAILED_MS);
      return true;
    }
    // Typed into the shell; once more if Claude isn't in front after a while.
    for (let attempt = 0; attempt < 2; attempt++) {
      await hc(["send", address, cmd]).catch(() => null);
      if (await this.waitFor(cx, address, (g) => isClaude(g?.foreground?.argv?.[0]))) return true;
    }
    console.log(`restart: ${address} relaunch didn't start, left alone for a day`);
    this.remember(address, Date.now() + FAILED_MS);
    return true;
  }

  // Polls `hc get` until `done(g)`, for EXIT_WAIT_MS. A failed read is retried, not taken
  // as the terminal being gone. `answerExit`: on the way out, Claude Code may ask about an
  // unsent feedback draft ("Esc to discard and exit"): Esc lets it exit.
  async waitFor(cx, address, done, answerExit = false) {
    const until = Date.now() + EXIT_WAIT_MS;
    let answered = false;
    while (Date.now() < until) {
      await cx.sleep(1000);
      const g = await this.get(address);
      if (!g) continue;
      if (g.state !== "live") return false;
      if (done(g)) return true;
      if (answerExit && !answered) {
        const r = await this.hc(["read", address, "--json"]).catch(() => null);
        let text = "";
        try { text = JSON.parse(r?.stdout ?? "").text ?? ""; } catch {}
        if (EXIT_QUESTION.test(text.split("\n").slice(-6).join("\n"))) {
          answered = true;
          console.log(`restart: ${address} answered the exit question with Esc`);
          await this.hc(["keys", address, "esc"]).catch(() => null);
        }
      }
    }
    return false;
  }
}
