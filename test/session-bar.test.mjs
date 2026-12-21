// node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { level, timeLeft, ago, isStale, elapsed, meterView, modelName, windowLabel, STALE_MS, speedView, totalSpeed, addSample, sparkline, SPARK_BUCKET_MS, SPARK_BUCKETS } from "../mods/herdr-tsugliani-session-bar/usage.js";

const NOW = 1_800_000_000; // seconds
const H = 3600, D = 86400;

test("limits turn amber at 70 and red at 90; the context at 80 and 95", () => {
  assert.equal(level("5h", 69), "ok");
  assert.equal(level("5h", 70), "warn");
  assert.equal(level("7d", 90), "hot");
  assert.equal(level("ctx", 79), "ok");
  assert.equal(level("ctx", 80), "warn");
  assert.equal(level("ctx", 95), "hot");
});

test("time left reads like a clock", () => {
  assert.equal(timeLeft(30), "<1m");
  assert.equal(timeLeft(38 * 60), "38m");
  assert.equal(timeLeft(2 * H + 10 * 60), "2h 10m");
  assert.equal(timeLeft(2 * D + 10 * H + 59 * 60), "2d 10h");
});

test("a calm limit shows its percent only; a warm one adds the time to reset", () => {
  const calm = meterView({ label: "7d", percent: 41.2, resets_at: NOW + 2 * D + 10 * H }, NOW);
  assert.equal(calm.text, "41%");
  assert.equal(calm.brief, "41%");
  assert.equal(calm.level, "ok");
  assert.equal(calm.long, "Weekly");
  assert.equal(calm.left, "2d 10h");
  const warm = meterView({ label: "5h", percent: 74, resets_at: NOW + 38 * 60 }, NOW);
  assert.equal(warm.text, "74% · 38m");
  assert.equal(warm.brief, "74%");
  assert.equal(warm.level, "warn");
});

test("the tick is the share of the window already passed, and the hint reads it", () => {
  const v = meterView({ label: "5h", percent: 5, resets_at: NOW + 4 * H }, NOW); // 1 h into 5
  assert.ok(Math.abs(v.tick - 0.2) < 1e-9);
  assert.match(v.hint, /20% of the time has passed/);
  assert.match(v.hint, /room to spare/);
  assert.match(meterView({ label: "5h", percent: 60, resets_at: NOW + 4 * H }, NOW).hint, /too fast/);
  assert.match(meterView({ label: "5h", percent: 25, resets_at: NOW + 4 * H }, NOW).hint, /on pace/);
  assert.equal(elapsed({ label: "ctx", percent: 10 }, NOW), null);
  assert.equal(meterView({ label: "ctx", percent: 42 }, NOW).tick, null);
  assert.equal(meterView({ label: "ctx", percent: 42 }, NOW).long, "Context");
});

test("a passed reset shows — until the next reading", () => {
  const v = meterView({ label: "5h", percent: 99, resets_at: NOW - 1 }, NOW);
  assert.equal(v.text, "—");
  assert.equal(v.brief, "—");
  assert.equal(v.expired, true);
  assert.equal(v.fill, 0);
  assert.equal(v.level, "ok");
});

test("staleness, ago, model and window names", () => {
  const ms = NOW * 1000;
  assert.equal(isStale(ms - STALE_MS - 1, ms), true);
  assert.equal(isStale(ms - 60_000, ms), false);
  assert.equal(isStale(null, ms), true);
  assert.equal(ago(ms - 10_000, ms), "just now");
  assert.equal(ago(ms - 5 * 60_000, ms), "5 min ago");
  assert.equal(ago(ms - 3 * H * 1000, ms), "3 h ago");
  assert.equal(modelName("claude-fable-5-1[1m]"), "Fable 5.1");
  assert.equal(modelName("claude-opus-4-8"), "Opus 4.8");
  assert.equal(modelName(null), "");
  assert.equal(windowLabel(1_000_000), "1M");
  assert.equal(windowLabel(200_000), "200k");
  assert.equal(windowLabel(null), null);
});

test("speed reads per reply, with the session average in the card", () => {
  assert.equal(speedView(null), null);
  assert.equal(speedView({ last: null, avg: null }), null);
  const v = speedView({ last: { tps: 63, tokens: 1200, ms: 19000, at: 1 }, avg: 58 });
  assert.equal(v.bar, "63 tok/s");
  assert.equal(v.card, "63 tok/s · 58 avg");
  assert.equal(v.detail, "last reply: 1,200 tokens in 19s");
  assert.equal(speedView({ last: { tps: 90, tokens: 450, ms: 5000 }, avg: null }).card, "90 tok/s");
  assert.equal(speedView({ last: { tps: 90, tokens: 450, ms: 5000 } }).detail, "last reply: 450 tokens in 5s");
});

test("totalSpeed adds up the working agents' last speeds and lists them all", () => {
  assert.equal(totalSpeed([]), null);
  const none = totalSpeed([{ name: "a", speed: { last: null } }, { name: "b" }]);
  assert.deepEqual([none.count, none.measured, none.bar, none.rows.map((r) => r.tps)], [2, 0, null, [null, null]]);
  const one = totalSpeed([{ name: "b", address: "t2", speed: null }, { name: "a", address: "t1", pane: "p1", speed: { last: { tps: 80 } } }]);
  assert.deepEqual([one.tps, one.count, one.measured, one.bar], [80, 2, 1, "80 tok/s"]);
  assert.deepEqual(one.rows[0], { name: "a", address: "t1", pane: "p1", tps: 80 });
  assert.deepEqual(one.rows[1], { name: "b", address: "t2", pane: null, tps: null });
  const two = totalSpeed([{ name: "a", speed: { last: { tps: 80 } } }, { name: "b", speed: { last: { tps: 120 } } }]);
  assert.deepEqual([two.tps, two.count, two.bar, two.rows[0].name], [200, 2, "Σ 200 tok/s", "b"]);
});

test("the sparkline averages each 30 s bucket over the last 30 min", () => {
  const T = 1_800_000_000_000; // ms, on a bucket's start
  let h = addSample([], T, 100);
  h = addSample(h, T + 4000, 200);
  assert.deepEqual(h, [{ at: T, sum: 300, n: 2, max: 200 }]);
  h = addSample(h, T + SPARK_BUCKET_MS, 0);
  const s = sparkline(h, T + SPARK_BUCKET_MS);
  assert.equal(s.values.length, SPARK_BUCKETS);
  assert.deepEqual(s.values.slice(-3), [null, 150, 0]);
  assert.deepEqual([s.peak, s.avg], [200, 100]);
  // 30 min on, the first bucket has left the window.
  const later = addSample(h, T + SPARK_BUCKETS * SPARK_BUCKET_MS, 50);
  assert.equal(later.some((b) => b.at === T), false);
  assert.equal(sparkline(addSample([], T, 0), T), null);
  assert.equal(sparkline([], T), null);
});
