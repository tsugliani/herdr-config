// node --test
// platform.js (Windows support) is copied into each mod that runs commands here: the copies
// must stay the same. It imports "herdr", so it is loaded here with that import stubbed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";

const MODS = new URL("../mods/", import.meta.url);
const copies = readdirSync(MODS).filter((m) => existsSync(new URL(`${m}/platform.js`, MODS)));
const source = readFileSync(new URL(`${copies[0]}/platform.js`, MODS), "utf8");

test("every mod's platform.js is the same file", () => {
  assert.ok(copies.length >= 6, copies.join(", "));
  for (const m of copies) assert.equal(readFileSync(new URL(`${m}/platform.js`, MODS), "utf8"), source, m);
});

// The module, with herdr's window(), settings() and exec() from `host`.
async function load(host) {
  globalThis.__host = host;
  const code = source.replace(/^import \{[^}]*\} from "herdr";$/m,
    "const { exec: hostExec, window, settings } = globalThis.__host;");
  return import(`data:text/javascript,${encodeURIComponent(code)}#${Math.random()}`);
}
const recorder = (answers = {}) => {
  const calls = [];
  const exec = async (cmd, args, opts) => {
    calls.push([cmd, args, opts]);
    const a = answers[cmd];
    if (a instanceof Error) throw a;
    return a ?? { code: 0, stdout: "", stderr: "" };
  };
  return { calls, exec };
};

test("macOS: sh and paths pass through untouched", async () => {
  const r = recorder();
  const p = await load({ exec: r.exec, window: () => ({ platform: "macos" }), settings: () => ({}) });
  assert.equal(p.shPath("/Users/me/x"), "/Users/me/x");
  await p.exec("sh", ["-c", "echo hi", "sh"], { cwd: "/tmp" });
  assert.deepEqual(r.calls, [["sh", ["-c", "echo hi", "sh"], { cwd: "/tmp" }]]);
});

test("native Windows: sh is Git's, found from git --exec-path, with path conversion off", async () => {
  const r = recorder({ git: { code: 0, stdout: "C:/Program Files/Git/mingw64/libexec/git-core\n", stderr: "" } });
  const p = await load({ exec: r.exec, window: () => ({ platform: "windows" }), settings: () => ({}) });
  assert.equal(p.nativeWindows(), true);
  assert.equal(p.shPath("C:\\Users\\me\\.config\\herdr-app\\data"), "C:/Users/me/.config/herdr-app/data");
  await p.exec("sh", ["-c", 'cat "$1"', "sh", "x"]);
  const last = r.calls.at(-1);
  assert.equal(last[0], "C:/Program Files/Git/bin/sh.exe");
  assert.deepEqual(last[1], ["-c", 'export MSYS_NO_PATHCONV=1; cat "$1"', "sh", "x"]);
  // On another machine: as given.
  await p.exec("sh", ["-c", "uname"], { on: "zboxdev" });
  assert.deepEqual(r.calls.at(-1), ["sh", ["-c", "uname"], { on: "zboxdev" }]);
});

test("native Windows without git on PATH: tries the usual install folder", async () => {
  const tried = [];
  const exec = async (cmd, args) => {
    tried.push(cmd);
    if (cmd === "git" || cmd === "sh") throw new Error(`cannot start ${cmd}: program not found`);
    return { code: 0, stdout: "", stderr: "" };
  };
  const p = await load({ exec, window: () => ({ platform: "windows" }), settings: () => ({}) });
  assert.equal(await p.localSh(), "C:/Program Files/Git/bin/sh.exe");
  assert.deepEqual(tried, ["git", "sh", "C:/Program Files/Git/bin/sh.exe"]);
});

test("Windows with WSL: the distro's sh, Windows paths under /mnt", async () => {
  const r = recorder();
  const p = await load({ exec: r.exec, window: () => ({ platform: "windows" }), settings: () => ({ wsl: "Ubuntu" }) });
  assert.equal(p.nativeWindows(), false);
  assert.equal(p.shPath("C:\\Users\\me\\.config\\herdr-app\\x.txt"), "/mnt/c/Users/me/.config/herdr-app/x.txt");
  assert.equal(p.shPath("/home/me/proj"), "/home/me/proj");
  await p.exec("sh", ["-c", "true"]);
  assert.deepEqual(r.calls, [["sh", ["-c", "true"], undefined]]);
});

test("psQuote doubles quotes, curly ones too", async () => {
  const p = await load({ exec: async () => ({}), window: () => null, settings: () => ({}) });
  assert.equal(p.psQuote("C:\\it's"), "'C:\\it''s'");
  assert.equal(p.psQuote("a’b"), "'a’’b'");
});
