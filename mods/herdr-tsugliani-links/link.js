// herdr-tsugliani-links: Cmd-click a localhost link printed in a remote machine's
// terminal (a dev server on zboxdev, say) and it opens on this Mac through an SSH
// tunnel to that machine, instead of this Mac's own localhost where nothing listens.
// Local terminals pass, so their links open as usual.
//
// Tunnels are plain `ssh -f -N -L` processes, reused while they still listen. Local
// port: the remote one when it's free (ports under 1024 go to 8000 + port), else the
// next free one. "Close port tunnels" in the palette (session bar) ends them all.
// Not on Windows (with or without WSL): no `ssh -f`, BSD `nc -G` or `open` there, so the
// link passes and opens as usual.

import { exec, hc, notify, window } from "herdr";

export const TUNNEL_TAG = "ssh -f -N -o ExitOnForwardFailure=yes";
const URL_RE = /^(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::(\d+))?(.*)$/i;

async function listening(port) {
  const r = await exec("nc", ["-z", "-G", "1", "127.0.0.1", String(port)], { timeout: 3000 }).catch(() => null);
  return r?.code === 0;
}

async function targetOf(machine) {
  const r = await hc(["machine", "ls", "--json"]);
  const list = JSON.parse(r.stdout || "{}").machines ?? [];
  return list.find((m) => m.name === machine || m.host === machine)?.target ?? null;
}

function load() {
  try { const v = JSON.parse(localStorage.getItem("tunnels") ?? "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

async function openTunnel(target, remote) {
  let local = remote >= 1024 ? remote : 8000 + remote;
  for (let i = 0; i < 50 && await listening(local); i++) local++;
  // ssh -f forks after connecting: its output goes to a file so exec doesn't wait
  // on a pipe the background ssh still holds.
  const script = `log=$(mktemp); ${TUNNEL_TAG} -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -L "127.0.0.1:$1:localhost:$2" "$3" </dev/null >/dev/null 2>"$log"; rc=$?; cat "$log"; rm -f "$log"; exit $rc`;
  const r = await exec("/bin/sh", ["-c", script, "sh", String(local), String(remote), target], { timeout: 25000 });
  if (r.code !== 0) throw new Error(r.stdout.trim() || r.stderr.trim() || `ssh exited ${r.code}`);
  return local;
}

export async function handleLink({ link, source }) {
  if (link.kind !== "url" || !source.machine || window()?.platform === "windows") return "pass";
  const m = URL_RE.exec(link.url);
  if (!m) return "pass";
  const [, scheme, , portText, rest] = m;
  const remote = Number(portText ?? (scheme.toLowerCase() === "https" ? 443 : 80));
  try {
    const target = await targetOf(source.machine);
    if (!target) throw new Error(`no machine named ${source.machine}`);
    const tunnels = load();
    const key = `${source.machine}:${remote}`;
    let local = tunnels[key];
    const reused = local && await listening(local);
    if (!reused) {
      local = await openTunnel(target, remote);
      tunnels[key] = local;
      localStorage.setItem("tunnels", JSON.stringify(tunnels));
    }
    const url = `${scheme}://localhost:${local}${rest}`;
    await exec("open", [url]);
    if (!reused) notify({ title: `Tunnel to ${source.machine}`, body: `localhost:${local} → ${source.machine}:${remote}`, level: "info", timeout: 4000 });
  } catch (e) {
    notify({ title: `Couldn't open a tunnel to ${source.machine}`, body: String(e?.message ?? e), level: "error" });
  }
  return "handled";
}
