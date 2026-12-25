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
  const detail = `last reply: ${group(last.tokens)} tokens in ${secs}s`;
  return {
    bar: `${last.tps} tok/s`,
    card: speed.avg ? `${last.tps} tok/s · ${speed.avg} avg` : `${last.tps} tok/s`,
    detail,
    at: last.at ?? null,
  };
}

// Every working Claude agent's writing speed added up: entries are { name, address, pane,
// speed, cost, tokens } as claude-statusline.sh writes them; each counts its last reply's tok/s.
// Every entry is a row (the card lists them, a click focuses one), measured ones first,
// fastest first; one not measured yet has tps null. Null when there are no entries; `bar`
// is null while none is measured.
export function totalSpeed(entries) {
  const rows = (entries ?? []).filter(Boolean)
    .map((e) => ({ name: e.name, address: e.address ?? null, pane: e.pane ?? null, tps: e.speed?.last?.tps > 0 ? e.speed.last.tps : null,
      cost: Number.isFinite(e.cost) ? e.cost : null, tokens: (e.tokens?.in ?? 0) + (e.tokens?.out ?? 0) || null }));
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

// 12345 → "12,345" (Herdr's toLocaleString doesn't group digits).
export const group = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ",");
// Card numbers: "$1.23", "$1,234", "1.2B", "56.5M", "940k", "312".
export const money = (n) => (n == null ? "—" : `$${n >= 1000 ? group(n) : n.toFixed(2)}`);
export function count(n) {
  if (n == null) return "—";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k`;
  return String(Math.round(n));
}

// ── The Usage tab's numbers, from Claude Code's transcripts ───────────────────────────
// Rows are { machine, model, day: "YYYY-MM-DD", hour, project, long, fast, n, in, cw5, cw1,
// cr, out }: token sums of the n replies that share the rest (HISTORY_SH in usage-tab.js).
// API list prices in USD per million tokens: input, 5m cache write, 1h cache write, cache
// read, output (platform.claude.com/docs/en/about-claude/pricing, December 2026).
// shortcut: US-only inference (1.1x) is priced as standard; add it if someone uses it.
const PRICES = [
  [/^(fable|mythos) 5\.2$/, [8, 10, 16, 0.2, 40]],
  [/^(fable|mythos) 5\.1$/, [10, 12.5, 20, 0.25, 50]],
  [/^(fable|mythos) 5$/, [10, 12.5, 20, 1, 50]],
  [/^opus 5\.[56]$/, [4, 5, 8, 0.2, 20]],
  [/^opus (5|4\.[5-8])$/, [5, 6.25, 10, 0.5, 25]],
  [/^opus 4(\.1)?$/, [15, 18.75, 30, 1.5, 75]],
  [/^sonnet 5\.[56]$/, [2, 2.5, 4, 0.1, 10]],
  [/^sonnet 5$/, [2, 2.5, 4, 0.2, 10]],
  [/^sonnet 4(\.[56])?$/, [3, 3.75, 6, 0.3, 15]],
  [/^haiku 5\.5$/, [0.1, 0.125, 0.2, 0.01, 0.5]],
  [/^haiku 4\.5$/, [1, 1.25, 2, 0.1, 5]],
];

// "claude-sonnet-4-5-20250929" → "sonnet 4.5"; null for an id that names no family.
export function modelKey(id) {
  const m = /(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id ?? "");
  return m ? `${m[1].toLowerCase()} ${m[2]}${m[3] ? `.${m[3]}` : ""}` : null;
}
const priced = new Map(); // by id: thousands of rows share a few models
export function priceOf(id) {
  if (!priced.has(id)) priced.set(id, PRICES.find(([re]) => re.test(modelKey(id) ?? ""))?.[1] ?? null);
  return priced.get(id);
}

// A row's cost by type and what its cache reads saved; null for a model without a price.
// Haiku 5.5 costs 5x for prompts over 100k tokens (long), fast mode 2x.
export function rowCost(r) {
  const p = priceOf(r.model);
  if (!p) return null;
  const f = (r.long && p[0] === 0.1 ? 5 : 1) * (r.fast ? 2 : 1) / 1e6;
  return { input: r.in * p[0] * f, cacheWrite: (r.cw5 * p[1] + r.cw1 * p[2]) * f, cacheRead: r.cr * p[3] * f, output: r.out * p[4] * f, saved: r.cr * (p[0] - p[3]) * f };
}

// The last n local dates before `skip` more recent ones, oldest first.
export function lastDays(n, skip = 0, now = new Date()) {
  return Array.from({ length: n }, (_, k) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - skip - (n - 1 - k));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
}

const sums = () => ({ cost: 0, tokens: 0, n: 0, saved: 0 });

// Everything a page or a panel draws: the totals over `days` (and over `before`, the period
// it is compared with), the same split by row[by], per day, and per weekday and hour.
export function overview(rows, days, before, by) {
  const at = new Map(days.map((d, k) => [d, k])), was = new Set(before);
  const o = { ...sums(), prev: sums(), unpriced: false, days, daily: days.map(() => 0),
    type: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }, tok: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 },
    heat: Array.from({ length: 7 }, () => Array(24).fill(0)) }; // Monday first; replies
  const groups = new Map();
  const weekday = days.map((day) => { const [y, m, d] = day.split("-").map(Number); return (new Date(y, m - 1, d).getDay() + 6) % 7; });
  for (const r of rows) {
    const k = at.get(r.day);
    if (k === undefined && !was.has(r.day)) continue;
    const c = rowCost(r), cost = c ? c.input + c.cacheWrite + c.cacheRead + c.output : 0;
    const tokens = r.in + r.cw5 + r.cw1 + r.cr + r.out;
    const add = (s) => { s.cost += cost; s.tokens += tokens; s.n += r.n; s.saved += c?.saved ?? 0; };
    if (!groups.has(r[by])) groups.set(r[by], { key: r[by], ...sums(), prev: sums(), daily: days.map(() => 0) });
    const g = groups.get(r[by]);
    if (k === undefined) { add(o.prev); add(g.prev); continue; }
    add(o); add(g);
    o.daily[k] += cost; g.daily[k] += cost;
    if (!c) o.unpriced = true;
    for (const x in o.type) o.type[x] += c?.[x] ?? 0;
    o.tok.input += r.in; o.tok.cacheWrite += r.cw5 + r.cw1; o.tok.cacheRead += r.cr; o.tok.output += r.out;
    o.heat[weekday[k]][r.hour] += r.n;
  }
  o.groups = [...groups.values()].filter((g) => g.n > 0).sort((a, b) => b.cost - a.cost || b.n - a.n);
  return o;
}

// The biggest `max` groups, the rest added up as one called "Other" (key null).
export function fold(groups, max = 7) {
  if (groups.length <= max + 1) return groups;
  const other = { key: null, ...sums(), prev: sums(), daily: groups[0].daily.map(() => 0) };
  for (const g of groups.slice(max)) {
    for (const k in sums()) { other[k] += g[k]; other.prev[k] += g.prev[k]; }
    g.daily.forEach((v, k) => { other.daily[k] += v; });
  }
  return [...groups.slice(0, max), other];
}

// An axis from 0 with 3 to 5 round steps that covers `max`.
export function ticks(max) {
  if (!(max > 0)) return [0, 1];
  const raw = max / 4, pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, k) => k * step);
}

// Slopes for a smooth line through ys (one x apart) that never overshoots a point
// (Fritsch-Carlson), so a quiet day's curve doesn't dip below zero.
export function slopes(ys) {
  const d = ys.slice(1).map((y, k) => y - ys[k]);
  return ys.map((_, k) => {
    if (k === 0) return d[0] ?? 0;
    if (k === ys.length - 1) return d[k - 1];
    return d[k - 1] * d[k] <= 0 ? 0 : (2 * d[k - 1] * d[k]) / (d[k - 1] + d[k]);
  });
}
