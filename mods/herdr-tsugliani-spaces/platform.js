// Windows support, shared by the mods that run commands here (one copy per mod folder,
// kept identical: test/platform.test.mjs checks). On Windows, Herdr runs a mod's local
// `exec` as a native Windows program, unless WSL is on (Settings › Machines), when it runs
// in the distro. The mods' scripts are sh: natively they go to Git for Windows' sh.exe,
// which Git's installer doesn't put on PATH (only git.exe). Commands `on` another machine
// are left alone. pbcopy and open have no stand-in here: use cx.write_to_clipboard and
// cx.open_url.
import { exec as hostExec, window, settings } from "herdr";

export const isWindows = () => window()?.platform === "windows";
// Windows without WSL: no sh, cp, rm, ps... unless Git's.
export const nativeWindows = () => isWindows() && !settings()?.wsl;

// Git for Windows' sh.exe: beside the git found on PATH, else where its installers put it.
let gitSh = null;
async function findGitSh() {
  const tries = [];
  const r = await hostExec("git", ["--exec-path"]).catch(() => null);
  const dir = r?.code === 0 ? r.stdout.trim().replace(/\\/g, "/") : "";
  const root = dir.replace(/\/(mingw64|mingw32|clangarm64|ucrt64)\/libexec\/git-core$/i, "");
  if (root && root !== dir) tries.push(`${root}/bin/sh.exe`);
  tries.push("sh", "C:/Program Files/Git/bin/sh.exe", "C:/Program Files (x86)/Git/bin/sh.exe");
  for (const sh of tries) {
    const ok = await hostExec(sh, ["-c", "exit 0"], { timeout: 10000 }).then((x) => x.code === 0, () => false);
    if (ok) return sh;
  }
  return "sh";
}
// The sh to run here: "sh", or Git's on native Windows.
export function localSh() {
  if (!nativeWindows()) return Promise.resolve("sh");
  gitSh ??= findGitSh();
  return gitSh;
}

// Herdr's exec, with `sh` here meaning Git's sh on native Windows. There, the script runs
// with MSYS_NO_PATHCONV=1: Git's sh otherwise rewrites arguments that look like paths
// (/dev/null, a=/x) on their way to Windows programs such as git.exe and hc.exe.
export async function exec(command, args = [], options) {
  if (command === "sh" && !options?.on && nativeWindows()) {
    command = await localSh();
    if (args[0] === "-c" && typeof args[1] === "string") args = ["-c", `export MSYS_NO_PATHCONV=1; ${args[1]}`, ...args.slice(2)];
  }
  return hostExec(command, args, options);
}

// A path of this computer's (from appHome() or home()) as the local sh reads it: forward
// slashes for Git's sh, /mnt/<drive>/... in WSL (its default mount root). Others unchanged.
export function shPath(p) {
  if (!isWindows() || !/^[A-Za-z]:[\\/]/.test(p ?? "")) return p;
  if (settings()?.wsl) return `/mnt/${p[0].toLowerCase()}/${p.slice(3).replace(/\\/g, "/")}`;
  return p.replace(/\\/g, "/");
}

// PowerShell, natively or from WSL (through interop, as powershell.exe).
export const POWERSHELL = "powershell.exe";
// A literal for a PowerShell script: single-quoted, quotes doubled (curly ones too).
export const psQuote = (s) => `'${String(s).replace(/['‘’‚‛]/g, (q) => q + q)}'`;
