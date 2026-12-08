// node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { relaunch, readScreen, readProbe, settled, atShell, EXIT_QUESTION, seconds, busyShells, isSuggestion } from "../mods/herdr-tsugliani-agents/restart.js";

const SID = "c10da1f0-0084-4535-aced-21f27879dd35";
const RULE = "─".repeat(60);
// The bottom of a Claude Code screen, as hc read gives it.
const screen = (status, prompt, footer = "  ⏵⏵ bypass permissions on (shift+tab to cycle)") =>
  ["● Done.", "▸ plugin panel hidden · ctrl+x ctrl+a or click to show", `            ${status}`, RULE, prompt, RULE, "", footer].join("\n");

test("relaunch keeps the flags and swaps in the session to resume", () => {
  assert.equal(relaunch(["claude", "--dangerously-skip-permissions"], SID), `claude --dangerously-skip-permissions --resume ${SID}`);
  assert.equal(relaunch(["claude", "--dangerously-skip-permissions", "--resume", "5dc1b5a0-f649-4e78-9537-caf8a4d9441e"], SID), `claude --dangerously-skip-permissions --resume ${SID}`);
  assert.equal(relaunch(["/Users/x/.local/bin/claude", "-c", "--model", "opus"], SID), `claude --model opus --resume ${SID}`);
  assert.equal(relaunch(["claude", "-r"], SID), `claude --resume ${SID}`);
  assert.equal(relaunch(["claude", "--resume=abc", "--effort=high"], SID), `claude --effort=high --resume ${SID}`);
  assert.equal(relaunch(["claude", "--append-system-prompt", "be brief"], SID), `claude --append-system-prompt 'be brief' --resume ${SID}`);
  assert.equal(relaunch(["claude", "--add-dir", "../a", "../b", "--verbose"], SID), `claude --add-dir ../a ../b --verbose --resume ${SID}`);
  assert.equal(relaunch(["claude", "--remote-control"], SID), `claude --remote-control --resume ${SID}`);
  // Remote Control connected: it comes back on, once.
  assert.equal(relaunch(["claude", "--model", "opus"], SID, true), `claude --model opus --remote-control --resume ${SID}`);
  assert.equal(relaunch(["claude", "--remote-control"], SID, true), `claude --remote-control --resume ${SID}`);
});

test("relaunch refuses a prompt on the command line, print runs and unknown flags", () => {
  assert.equal(relaunch(["claude", "--dangerously-skip-permissions", "do X"], SID), null);
  assert.equal(relaunch(["claude", "do X"], SID), null);
  assert.equal(relaunch(["claude", "-p", "hi"], SID), null);
  assert.equal(relaunch(["claude", "--remote-control", "my phone"], SID), null);
  assert.equal(relaunch(["claude", "-w", "feature"], SID), null);
  assert.equal(relaunch(["claude", "--debug", "api"], SID), null);
  assert.equal(relaunch(["claude", "--some-new-flag"], SID), null);
  assert.equal(relaunch(["claude", "--model"], SID), null);
  assert.equal(relaunch(["codex"], SID), null);
  assert.equal(relaunch([], SID), null);
});

test("an update waiting and an empty prompt is ready, as Claude Code words it", () => {
  assert.deepEqual(readScreen(screen("✔ Update installed · /restart to apply", "❯")), { ok: true });
  assert.deepEqual(readScreen(screen("new task? /clear to save 124k tokens · ✔ Update installed · Restart to update", "❯ ")), { ok: true });
});

test("a draft, no update or no prompt box keeps it running", () => {
  assert.equal(readScreen(screen("✔ Update installed · Restart to update", "❯ push the branch")).why, "draft");
  assert.equal(readScreen(screen("✔ Update installed · Restart to update", "❯ first line\n  second line")).why, "draft");
  assert.equal(readScreen(screen("new task? /clear to save 124k tokens", "❯")).why, "no update");
  assert.equal(readScreen("just a shell $").why, "no prompt");
  assert.equal(readScreen(["x", RULE, "❯"].join("\n")).why, "no prompt");
});

test("a grey suggestion has the cursor at its start; typed text has it at the end", () => {
  const typed = readScreen(screen("✔ Update installed · Restart to update", "❯\u00a0look at the zcli gaps")).typed;
  assert.equal(typed, "look at the zcli gaps");
  const line = "❯\u00a0look at the zcli gaps" + " ".repeat(40);
  assert.equal(isSuggestion({ col: 2, line }, typed), true);
  assert.equal(isSuggestion({ col: 23, line }, typed), false);
  assert.equal(isSuggestion(null, typed), false);
  assert.equal(isSuggestion({ col: 2, line: "  second line" }, typed), false);
  assert.equal(isSuggestion({ col: 2, line: "❯ something else" }, typed), false);
  assert.equal(isSuggestion({ col: 2, line: "❯ first line" }, "first line\n  second line"), false);
});

test("the probe reads the session file and the shells under Claude, with their age", () => {
  const file = (bridge) => JSON.stringify({ pid: 1, sessionId: SID, status: "idle", bridgeSessionId: bridge });
  assert.deepEqual(readProbe(`${file(null)}\n--children--\n 390614 3-11:24:11 npm exec chrome\n`), { sessionId: SID, remote: false, shells: [] });
  assert.equal(readProbe(`${file("session_01GL")}\n--children--\n`).remote, true);
  assert.deepEqual(readProbe(`${file(null)}\n--children--\n 434635 3-10:22:30 /usr/bin/zsh\n 99 05:00 node\n`).shells,
    [{ pid: 434635, age: 3 * 86400 + 10 * 3600 + 22 * 60 + 30, cmd: "/usr/bin/zsh" }]);
  assert.equal(readProbe("garbage"), null);
});

test("shells under an hour old block the restart; older ones count as stuck", () => {
  assert.equal(seconds("05:07"), 307);
  assert.equal(seconds("01:00:00"), 3600);
  assert.equal(seconds("2-03:04:05"), 2 * 86400 + 3 * 3600 + 4 * 60 + 5);
  assert.ok(Number.isNaN(seconds("soon")));
  const sh = (age) => ({ pid: 1, age, cmd: "zsh" });
  assert.equal(busyShells([sh(59 * 60)]).length, 1);
  assert.equal(busyShells([sh(3600), sh(86400)]).length, 0);
  assert.equal(busyShells([sh(NaN)]).length, 1);
});

test("settled: idle, or done and seen, for three minutes", () => {
  const now = 10_000_000;
  const g = (state, extra = {}) => ({
    state: "live", pid: 1, turn: 5, labels: { "herdr.seen": "5" }, status: { state }, status_ms: now - 4 * 60000,
    foreground: { pid: 2, argv: ["claude", "--dangerously-skip-permissions"] }, ...extra,
  });
  assert.equal(settled(g("idle"), now), true);
  assert.equal(settled(g("done"), now), true);
  assert.equal(settled(g("done", { labels: { "herdr.seen": "4" } }), now), false); // not looked at yet
  assert.equal(settled(g("working"), now), false);
  assert.equal(settled(g("idle", { status_ms: now - 60000 }), now), false);
  assert.equal(settled(g("idle", { status_ms: undefined }), now), false);
  assert.equal(settled(g("idle", { foreground: { pid: 1, argv: ["/bin/zsh"] } }), now), false);
});

test("leaving: the shell back in front, and the feedback-draft question answered", () => {
  assert.equal(atShell({ state: "live", pid: 1, foreground: { pid: 1, argv: ["/usr/bin/zsh"] } }), true);
  assert.equal(atShell({ state: "live", pid: 1, foreground: null }), true);
  assert.equal(atShell({ state: "live", pid: 1, foreground: { pid: 2, argv: ["claude"] } }), false);
  assert.equal(atShell(null), false);
  assert.equal(EXIT_QUESTION.test("  You have 1 unsent feedback draft\n  Enter to review & send · Esc to discard and exit"), true);
});
