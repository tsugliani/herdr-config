// The Claude side of the bar as plain functions: what a meter's number, bar, tick and
// time mean. No Herdr imports, so `node --test` checks them (test/session-bar.test.mjs).
// Thresholds, tick and wording follow nozikov/herdr-usage-limits (MIT).

export const WARN = 70, HOT = 90;          // a limit turns amber, then red
export const CTX_WARN = 80, CTX_HOT = 95;  // the context window: compaction territory
export const STALE_MS = 15 * 60 * 1000;    // a reading older than this is dimmed
export const PACE_MARGIN = 10;             // percentage points before "ahead" / "under"
const SPAN = { "5h": 5 * 3600, "7d": 7 * 86400 }; // seconds a limit's window covers
export const LONG = { ctx: "Context", "5h": "5-hour", "7d": "Weekly" };

// "claude-opus-4-8[1m]" → "Opus 4.8"; anything else as given.
export function modelName(id) {
  const m = /(opus|sonnet|haiku|fable)[-_ ]?(\d+)?(?:[-.](\d+))?/i.exec(id ?? "");
  if (!m) return id ?? "";
  return `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()}${m[2] ? ` ${m[2]}${m[3] ? `.${m[3]}` : ""}` : ""}`;
}

export const windowLabel = (n) => (!n ? null : n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`);

export function level(label, percent) {
  const [warn, hot] = label === "ctx" ? [CTX_WARN, CTX_HOT] : [WARN, HOT];
  return percent >= hot ? "hot" : percent >= warn ? "warn" : "ok";
}

export function timeLeft(sec) {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return "<1m";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function ago(ms, nowMs) {
  const s = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export const isStale = (atMs, nowMs) => atMs == null || nowMs - atMs > STALE_MS;

// How much of a limit's window has passed, 0..1; null when the meter has no window.
export function elapsed(m, nowSec) {
  const span = SPAN[m.label];
  if (!span || m.resets_at == null) return null;
  return Math.min(1, Math.max(0, 1 - (m.resets_at - nowSec) / span));
}

const VERDICT = { ahead: "you're using it up too fast", under: "you have room to spare", "on pace": "you're on pace" };

// One meter as the bar and the card draw it. `text` is the full reading, `brief` what is
// left when the bar runs out of room: an amber or red limit keeps its time, a calm one
// never shows it.
export function meterView(m, nowSec) {
  const long = LONG[m.label] ?? m.label;
  if (m.resets_at != null && m.resets_at <= nowSec) {
    return { label: m.label, long, percent: null, text: "—", brief: "—", level: "ok", fill: 0, tick: null, left: "", hint: "Reset: waiting for Claude's next reply", expired: true };
  }
  const percent = Math.max(0, Math.round(m.percent ?? 0));
  const lv = level(m.label, percent);
  const left = m.resets_at != null ? timeLeft(m.resets_at - nowSec) : "";
  const tick = elapsed(m, nowSec);
  const clock = tick == null ? null : Math.round(tick * 100);
  const verdict = clock == null ? null : percent > clock + PACE_MARGIN ? "ahead" : percent < clock - PACE_MARGIN ? "under" : "on pace";
  const hint = clock == null ? null : `Tick: ${clock}% of the time has passed.\nYou've used ${percent}%, so ${VERDICT[verdict]}.`;
  const brief = `${percent}%`;
  return { label: m.label, long, percent, text: lv !== "ok" && left ? `${brief} · ${left}` : brief, brief, level: lv, fill: Math.min(1, percent / 100), tick, left, hint, expired: false };
}

// Writing speed, from the status line script's per-reply estimate (claude-statusline.sh).
// null until a reply of 100+ tokens was measured. `bar` is the chip text; `card` the
// card's line, with the reply's tokens and seconds and the session average.
export function speedView(speed) {
  const last = speed?.last;
  if (!last || !(last.tps > 0)) return null;
  const secs = last.ms >= 10000 ? Math.round(last.ms / 1000) : Math.round(last.ms / 100) / 10;
  const detail = `last reply: ${last.tokens.toLocaleString("en-US")} tokens in ${secs}s`;
  return {
    bar: `${last.tps} tok/s`,
    card: speed.avg ? `${last.tps} tok/s · ${speed.avg} avg` : `${last.tps} tok/s`,
    detail,
    at: last.at ?? null,
  };
}

// Every working Claude agent's writing speed added up: entries are { name, address, pane,
// speed } with speed as claude-statusline.sh writes it; each counts its last reply's tok/s.
// Every entry is a row (the card lists them, a click focuses one), measured ones first,
// fastest first; one not measured yet has tps null. Null when there are no entries; `bar`
// is null while none is measured.
export function totalSpeed(entries) {
  const rows = (entries ?? []).filter(Boolean)
    .map((e) => ({ name: e.name, address: e.address ?? null, pane: e.pane ?? null, tps: e.speed?.last?.tps > 0 ? e.speed.last.tps : null }));
  if (!rows.length) return null;
  const measured = rows.filter((r) => r.tps != null);
  const tps = measured.reduce((n, r) => n + r.tps, 0);
  rows.sort((a, b) => (b.tps ?? -1) - (a.tps ?? -1));
  const bar = !measured.length ? null : measured.length > 1 ? `Σ ${tps} tok/s` : `${tps} tok/s`;
  return { tps, count: rows.length, measured: measured.length, rows, bar };
}

// The speed chip's total over the last half hour, for the card's sparkline. history is
// [{ at, sum, n, max }]: one bucket per SPARK_BUCKET_MS, `at` its start, holding the
// samples taken in it (the chip's total, 0 when nothing works). addSample returns a new
// array and drops buckets older than the window.
export const SPARK_BUCKET_MS = 30_000, SPARK_BUCKETS = 60; // 30 min

export function addSample(history, nowMs, tps) {
  const at = nowMs - (nowMs % SPARK_BUCKET_MS);
  const since = at - (SPARK_BUCKETS - 1) * SPARK_BUCKET_MS;
  const kept = (history ?? []).filter((b) => b && b.at >= since && b.at <= at);
  const last = kept[kept.length - 1];
  const v = Math.max(0, Number(tps) || 0);
  if (last && last.at === at) return [...kept.slice(0, -1), { at, sum: last.sum + v, n: last.n + 1, max: Math.max(last.max, v) }];
  return [...kept, { at, sum: v, n: 1, max: v }];
}

// SPARK_BUCKETS values, oldest first, each its bucket's average (null where nothing was
// sampled: the app wasn't running), with the peak and the average over the sampled time.
// Null when every sample was 0.
export function sparkline(history, nowMs) {
  const at = nowMs - (nowMs % SPARK_BUCKET_MS);
  const byAt = new Map((history ?? []).map((b) => [b.at, b]));
  const values = [];
  let peak = 0, sum = 0, n = 0;
  for (let k = SPARK_BUCKETS - 1; k >= 0; k--) {
    const b = byAt.get(at - k * SPARK_BUCKET_MS);
    if (!b || !b.n) { values.push(null); continue; }
    values.push(Math.round(b.sum / b.n));
    peak = Math.max(peak, b.max);
    sum += b.sum; n += b.n;
  }
  if (!(peak > 0)) return null;
  return { values, peak: Math.round(peak), avg: Math.round(sum / n) };
}
