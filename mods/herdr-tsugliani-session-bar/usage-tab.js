// The Usage tab: what Claude Code used on this computer and every connected machine, from
// its transcripts (~/.claude/projects), over the last 7, 14 or 30 days. Three pages: an
// overview split by model, machine or project, and one panel per machine and per model.
// The numbers are worked out in usage.js; this file reads the transcripts and draws.
import { div, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, machines, checking, window as shown } from "herdr";
import { exec } from "./platform.js";
import { modelName, meterView, isStale, ago, money, count, group, priceOf, lastDays, overview, fold, ticks, slopes } from "./usage.js";

const READ_MS = 15 * 60000, KEEP_DAYS = 60; // 30 days and the 30 before them
const ROWS_KEY = "usage.rows", HERE = "this computer";
// Categorical colors, in this order: checked for color blindness side by side and for
// contrast on the theme's dark background. A series keeps its color whatever its rank.
const SERIES = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const TYPES = [["cacheRead", "Cache read", 0.3], ["cacheWrite", "Cache write", 0.5], ["input", "Fresh input", 0.72], ["output", "Output", 1]];

// Every reply since $1 (epoch seconds) in transcripts changed in the last $2 days, counted
// once by message id, summed per model, local day and hour, project folder and price class.
const HISTORY_SH = String.raw`
dir="$HOME/.claude/projects"
[ -d "$dir" ] || { echo '[]'; exit 0; }
command -v jq >/dev/null 2>&1 || exit 1
find "$dir" -name '*.jsonl' -mtime -"$2" -exec grep -h '"usage"' {} + 2>/dev/null \
| jq -c --argjson since "$1" '
    select(.type == "assistant" and .message.usage != null and (.message.model // "<synthetic>") != "<synthetic>" and .timestamp != null)
    | (.timestamp | sub("\\.[0-9]+Z$"; "Z") | fromdate) as $t | select($t >= $since)
    | .message.usage as $u
    | ($u.input_tokens // 0) as $in | ($u.cache_read_input_tokens // 0) as $cr
    | [.message.id, .message.model, ($t | localtime | strftime("%Y-%m-%d")), ($t | localtime | strftime("%H") | tonumber),
       ((.cwd // "") | split("[/\\\\]"; null) | last // ""),
       ($in + $cr + ($u.cache_creation_input_tokens // 0) > 100000), ($u.speed == "fast"), $in,
       (if $u.cache_creation then ($u.cache_creation.ephemeral_5m_input_tokens // 0) else ($u.cache_creation_input_tokens // 0) end),
       ($u.cache_creation.ephemeral_1h_input_tokens // 0), $cr, ($u.output_tokens // 0)]' 2>/dev/null \
| jq -sc 'group_by(.[0]) | map(max_by(.[11])) | group_by(.[1:7])
    | map({ model: .[0][1], day: .[0][2], hour: .[0][3], project: .[0][4], long: .[0][5], fast: .[0][6], n: length,
            in: (map(.[7]) | add), cw5: (map(.[8]) | add), cw1: (map(.[9]) | add), cr: (map(.[10]) | add), out: (map(.[11]) | add) })'
`;

const dayLabel = (day) => `${MON[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8))}`;
const longDay = (day) => { const [y, m, d] = day.split("-").map(Number); return `${DOW[(new Date(y, m - 1, d).getDay() + 6) % 7]} ${dayLabel(day)}`; };
const pct = (part, all) => { const p = all > 0 ? (100 * part) / all : 0; return p > 0 && p < 1 ? "<1%" : `${Math.round(p)}%`; };
const plural = (n, word) => `${group(n)} ${word}${n === 1 ? "" : "s"}`;
const paint = (path, color) => globalThis.window.paint_path(path, color).absolute().top(0).left(0).size_full();

export class UsageTab {
  constructor(bar) {
    this.bar = bar; // the session bar's view: its limits, colors and meter
    this.page = "overview"; this.range = 7; this.by = "model"; this.width = 1100;
    this.hover = null; // { id, k }: the chart and day under the pointer
    this.reading = new Set(); this.failed = new Set(); this.version = 0;
    // { machine: { at, rows } }: the last reading of each, kept so the tab opens filled in
    // and a machine that is off keeps its numbers.
    try { this.read = JSON.parse(localStorage.getItem(ROWS_KEY) ?? "{}"); } catch { this.read = {}; }
  }

  start(cx) {
    cx.timer.every(READ_MS, (cx) => { if (shown()?.visible !== false) this.refresh(cx); });
    cx.timer.every(60000, (cx) => cx.notify()); // "updated … ago"
    this.refresh(cx, READ_MS);
  }

  // Each machine shows up as soon as it has answered. One read less than `fresh` ms ago is
  // left alone: opening the tab again and again would pile up scans on a slow machine.
  refresh(cx, fresh = 0) {
    if (checking()) return;
    const since = Math.floor(new Date(`${lastDays(KEEP_DAYS)[0]}T00:00:00`).getTime() / 1000);
    for (const name of [HERE, ...machines().filter((m) => m.name && m.layout === "ready").map((m) => m.name)]) {
      if (this.reading.has(name) || Date.now() - (this.read[name]?.at ?? 0) < fresh) continue;
      this.reading.add(name);
      cx.spawn(async (cx) => {
        try {
          const r = await exec("sh", ["-c", HISTORY_SH, "sh", String(since), String(KEEP_DAYS + 1)], { timeout: 120000, ...(name === HERE ? {} : { on: name }) });
          if (r.code !== 0) throw new Error(r.stderr);
          this.read[name] = { at: Date.now(), rows: JSON.parse(r.stdout || "[]").map((row) => ({ ...row, machine: name, project: row.project || "(no folder)" })) };
          this.version++; this.failed.delete(name);
          try { localStorage.setItem(ROWS_KEY, JSON.stringify(this.read)); } catch {}
        } catch { this.failed.add(name); } finally { this.reading.delete(name); cx.notify(); }
      });
    }
    cx.notify();
  }

  // ── data for the page ────────────────────────────────────────────────────────────────
  // Herdr stops a render that takes too long, so each split is worked out once and kept
  // until a machine is read again or the day changes.
  memo(key, make) {
    const today = lastDays(1)[0];
    if (this.kept?.read !== this.version || this.kept.today !== today) this.kept = { read: this.version, today, got: new Map() };
    if (!this.kept.got.has(key)) this.kept.got.set(key, make());
    return this.kept.got.get(key);
  }

  rows() { return this.memo("rows", () => Object.values(this.read).flatMap((m) => m.rows)); }

  // The period split by `by`; with `only`, just the rows of one model or machine.
  over(by, only = null) {
    return this.memo(`${this.range} ${by} ${only?.join("=")}`, () =>
      overview(only ? this.rows().filter((r) => r[only[0]] === only[1]) : this.rows(), lastDays(this.range), lastDays(this.range, this.range), by));
  }

  name(by, key) { return key === null ? "Other" : by === "model" ? modelName(key) : key; }

  // The groups to draw, each with its name and color, biggest first. Colors go by the sorted
  // names of everything read, so changing the range never repaints a model or a machine;
  // projects are too many for that and are colored among the ones shown.
  series(o, by) {
    const groups = fold(o.groups, 7);
    const all = this.memo(`keys ${by}`, () => [...new Set(this.rows().map((r) => r[by]))].sort());
    const keys = all.length <= SERIES.length ? all : groups.map((g) => g.key).filter((k) => k !== null).sort();
    return groups.map((g) => ({ ...g, name: this.name(by, g.key), slot: g.key === null ? 99 : keys.indexOf(g.key), color: g.key === null ? theme().dim : SERIES[keys.indexOf(g.key)] }));
  }

  // Claude Code deletes transcripts after 30 days unless told otherwise, so only 7 and 14
  // days have a whole period before them to compare with.
  change(now, before, short) {
    if (this.range > 14 || !(before > 0)) return null;
    const p = Math.round((100 * (now - before)) / before), than = short ? "before" : `the ${this.range} days before`;
    if (now > 50 * before) return `▲ over 50× ${than}`;
    return p >= 300 ? `▲ ${group(now / before)}× ${than}` : `${p > 0 ? "▲" : p < 0 ? "▼" : "="} ${Math.abs(p)}% vs ${than}`;
  }

  // ── pieces ───────────────────────────────────────────────────────────────────────────
  card(t, w) { return v_flex().w(w).flex_none().p(20).gap(16).rounded(12).border(1).border_color(t.border).bg(t.chrome); }

  title(t, text, sub, right) {
    return h_flex().gap(12).items_center()
      .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(14).font_semibold().child(text))
        .when(Boolean(sub), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(sub))))
      .when(Boolean(right), (el) => el.child(right));
  }

  // A row of choices, one picked.
  pick(t, id, choices, value, set) {
    return h_flex().id(id).flex_none().p(3).gap(2).rounded(8).bg(t.raised).children(choices.map(([key, label]) =>
      div().id(`${id}-${key}`).px(11).py(4).rounded(6).cursor_pointer().whitespace_nowrap().text_size(12)
        .when(key === value, (el) => el.bg(t.canvas).font_semibold().text_color(t.foreground))
        .when(key !== value, (el) => el.text_color(t.muted).hover((s) => s.bg(t.selected)))
        .on_click((_e, cx) => { set(key); this.hover = null; cx.notify(); }).child(label)));
  }

  swatch(color, size = 9) { return div().size(size).rounded(3).flex_none().bg(color); }

  // A number with its label, and a note under it.
  tile(t, w, label, value, note) {
    return this.card(t, w).px(16).gap(6).justify_between().child(div().text_size(12).text_color(t.muted).child(label))
      .child(div().text_size(24).font_semibold().child(value))
      .child(div().text_size(11.5).text_color(t.dim).child(note));
  }

  // Cost per day as smooth stacked areas; the pointer picks a day and lists it.
  chart(t, id, W, H, o, series) {
    const L = 48, R = 10, w = W - L - R, days = o.days, last = days.length - 1, dx = w / last;
    const axis = ticks(Math.max(...o.daily)), top = axis[axis.length - 1];
    const x = (k) => k * dx, y = (v) => H - (v / top) * H;
    const stack = [...series].filter((s) => s.cost > 0).sort((a, b) => a.slot - b.slot);
    // Each edge is { v, m }: heights and slopes, both summed up the stack, so edges never cross.
    let base = { v: days.map(() => 0), m: days.map(() => 0) };
    const bands = stack.map((s) => { const low = base, m = slopes(s.daily); base = { v: low.v.map((v, k) => v + s.daily[k]), m: low.m.map((v, k) => v + m[k]) }; return { ...s, low, high: base }; });
    const along = (path, edge, back) => {
      const ys = edge.v.map(y), m = edge.m.map((v) => (-v / top) * H);
      if (!back) for (let k = 1; k <= last; k++) path = path.cubic_bezier_to(x(k), ys[k], x(k - 1) + dx / 3, ys[k - 1] + m[k - 1] / 3, x(k) - dx / 3, ys[k] - m[k] / 3);
      else for (let k = last; k > 0; k--) path = path.cubic_bezier_to(x(k - 1), ys[k - 1], x(k) - dx / 3, ys[k] - m[k] / 3, x(k - 1) + dx / 3, ys[k - 1] + m[k - 1] / 3);
      return path;
    };
    const area = (b) => along(along(PathBuilder.fill().move_to(0, y(b.low.v[0])).line_to(0, y(b.high.v[0])), b.high).line_to(w, y(b.low.v[last])), b.low, true).close().build();
    const line = (b) => along(PathBuilder.stroke(2).move_to(0, y(b.high.v[0])), b.high).build();
    const on = this.hover?.id === id ? this.hover.k : null;
    const every = Math.ceil(days.length / Math.max(2, Math.floor(w / 62)));
    // Nothing drawn later may cover the day's list, so it stays inside the chart.
    const listed = on == null ? [] : series.filter((s) => s.daily[on] > 0).sort((a, b) => b.daily[on] - a.daily[on]);
    const fit = Math.floor((H - 48) / 20), list = listed.length > fit ? listed.slice(0, fit - 1) : listed;
    const BOX = 212, side = on != null && x(on) + BOX + 16 > w ? x(on) - BOX - 12 : x(on ?? 0) + 12;
    const money0 = (v) => (top >= 10 ? `$${group(v)}` : `$${v.toFixed(2)}`);
    return v_flex().w(W).gap(8).pt(6)
      .child(div().relative().w(W).h(H)
        .children(axis.map((v) => div().absolute().left(0).top(y(v) - 8).w(L - 10).h(16).text_right().text_size(10.5).text_color(t.dim).child(money0(v))))
        .children(axis.map((v) => div().absolute().left(L).top(Math.min(H - 1, y(v))).w(w).h(1).bg(t.border).opacity(v === 0 ? 1 : 0.55)))
        .child(div().absolute().left(L).top(0).w(w).h(H)
          .children(bands.map((b) => paint(area(b), Background.solid(b.color).opacity(0.28))))
          // Lowest band last: where a band is empty its line lies on the one below, whose color it is.
          .children([...bands].reverse().map((b) => paint(line(b), b.color)))
          .when(on != null, (el) => el
            .child(div().absolute().left(x(on)).top(0).w(1).h(H).bg(t.muted).opacity(0.6))
            .children(bands.filter((b) => b.daily[on] > 0).map((b) => div().absolute().left(x(on) - 5).top(y(b.high.v[on]) - 5).size(10).rounded(5).border(2).border_color(t.chrome).bg(b.color))))
          .children(days.map((_, k) => { const l = Math.max(0, x(k) - dx / 2), r = Math.min(w, x(k) + dx / 2);
            return div().id(`${id}-day-${k}`).absolute().left(l).top(0).w(r - l).h(H)
              .on_hover((inside, cx) => { if (inside) this.hover = { id, k }; else if (this.hover?.id === id && this.hover.k === k) this.hover = null; cx.notify(); }); }))
          .when(on != null, (el) => el.child(v_flex().absolute().left(side).top(4).w(BOX).p(10).gap(5).rounded(8).border(1).border_color(t.selected).bg(t.canvas).shadow_lg().text_size(11.5)
            .child(h_flex().gap(8).child(div().flex_1().font_semibold().child(longDay(days[on]))).child(div().font_semibold().child(money(o.daily[on]))))
            .children(list.map((s) => h_flex().gap(7).items_center()
              .child(this.swatch(s.color, 7)).child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(s.name)).child(div().child(money(s.daily[on])))))
            .when(list.length < listed.length, (e) => e.child(div().text_color(t.dim).child(`and ${listed.length - list.length} more, ${money(listed.slice(list.length).reduce((a, s) => a + s.daily[on], 0))}`)))
            .when(o.daily[on] === 0, (e) => e.child(div().text_color(t.dim).child("Nothing used")))))))
      .child(div().relative().w(W).h(14).children(days.map((d, k) => ((last - k) % every ? null
        : h_flex().absolute().left(L + Math.min(w - 40, Math.max(-20, x(k) - 30))).top(0).w(60).justify_center().text_size(10.5).text_color(k === on ? t.foreground : t.dim).child(dayLabel(d)))).filter(Boolean)));
  }

  legend(t, series) {
    return h_flex().flex_wrap().gap_x(16).gap_y(6).children(series.map((s) => h_flex().gap(6).items_center().text_size(12)
      .child(this.swatch(s.color)).child(div().text_color(t.muted).child(s.name))));
  }

  // Shares of the cost as a ring, the total in its middle.
  donut(t, size, o, series) {
    const c = size / 2, inner = c * 0.66;
    let from = 0;
    const slices = series.filter((s) => s.cost > 0).map((s) => {
      const a = from, b = (from += s.cost / o.cost), steps = Math.ceil((b - a) * 4); // arcs of a quarter at most
      const point = (r, k) => { const f = 2 * Math.PI * (a + ((b - a) * k) / steps) - Math.PI / 2; return [c + r * Math.cos(f), c + r * Math.sin(f)]; };
      let path = PathBuilder.fill().move_to(...point(c, 0));
      for (let k = 1; k <= steps; k++) path = path.arc_to(c, c, 0, false, true, ...point(c, k));
      path = path.line_to(...point(inner, steps));
      for (let k = steps - 1; k >= 0; k--) path = path.arc_to(inner, inner, 0, false, false, ...point(inner, k));
      return paint(path.close().build(), s.color);
    });
    // A gap of the card's color between slices, as wide at the rim as at the hole.
    let edge = 0;
    const gaps = slices.length < 2 ? [] : series.filter((s) => s.cost > 0).map((s) => {
      const f = 2 * Math.PI * edge - Math.PI / 2; edge += s.cost / o.cost;
      return paint(PathBuilder.stroke(2).move_to(c + (inner - 1) * Math.cos(f), c + (inner - 1) * Math.sin(f)).line_to(c + (c + 1) * Math.cos(f), c + (c + 1) * Math.sin(f)).build(), t.chrome);
    });
    return div().relative().size(size).flex_none().children(slices).children(gaps)
      .child(v_flex().absolute().top(0).left(0).size_full().items_center().justify_center()
        .child(div().text_size(20).font_semibold().child(money(o.cost)))
        .child(div().text_size(11.5).text_color(t.dim).child(`${this.range} days`)));
  }

  // Every group with its numbers, biggest first, over a bar as long as its share.
  table(t, W, o, series, by) {
    const cols = [["Cost", 70], ["Share", 46], ["Replies", 60], ["Tokens", 58], ["$ / reply", 62]].slice(0, W >= 540 ? 5 : W >= 420 ? 4 : 2);
    const cell = (w, text) => div().w(w).flex_none().text_right().whitespace_nowrap().child(text);
    return v_flex().w(W).gap(2)
      .child(h_flex().gap(8).pb(6).text_size(11).text_color(t.dim).child(div().flex_1().child(by[0].toUpperCase() + by.slice(1))).children(cols.map(([label, w]) => cell(w, label))))
      .children(series.map((s, k) => {
        const vals = [money(s.cost), pct(s.cost, o.cost), group(s.n), count(s.tokens), `$${(s.cost / s.n).toFixed(3)}`];
        return v_flex().id(`ut-row-${k}`).pt(7).gap(6)
          .child(h_flex().gap(8).items_center().text_size(12.5)
            .child(this.swatch(s.color)).child(div().flex_1().min_w(0).truncate().font_medium().child(s.name))
            .children(cols.map(([, w], i) => cell(w, vals[i]).text_color(i === 0 ? t.foreground : t.muted).when(i === 0, (el) => el.font_semibold()))))
          .child(div().w(W).h(3).rounded(2).bg(t.raised).child(div().h(3).rounded(2).bg(s.color).w(s.cost > 0 ? Math.max(3, (W * s.cost) / o.cost) : 0)));
      }));
  }

  // Replies per weekday and hour: darker to brighter, one hue.
  heat(t, W, o) {
    const L = 34, gap = 3, cell = Math.floor((W - L - 23 * gap) / 24), h = Math.min(24, Math.max(22, cell)), max = Math.max(1, ...o.heat.flat());
    const shade = (v) => (v ? div().bg(SERIES[0]).opacity(0.2 + 0.8 * Math.sqrt(v / max)) : div().bg(t.raised).opacity(0.55));
    return v_flex().gap(gap)
      .children(o.heat.map((row, d) => h_flex().gap(gap).items_center()
        .child(div().w(L - gap).flex_none().text_size(10.5).text_color(t.dim).child(DOW[d]))
        .children(row.map((v, hour) => shade(v).id(`ut-h-${d}-${hour}`).w(cell).h(h).flex_none().rounded(3)
          .tooltip(`${DOW[d]} ${String(hour).padStart(2, "0")}:00 · ${v === 1 ? "1 reply" : `${group(v)} replies`}`)))))
      .child(div().relative().h(14).w(W).children([0, 6, 12, 18].map((hour) => div().absolute().top(2).left(L + hour * (cell + gap)).text_size(10.5).text_color(t.dim).child(`${String(hour).padStart(2, "0")}:00`))));
  }

  // The same four kinds of tokens by how many there are and by what they cost.
  mix(t, W, o) {
    const bar = (label, values) => {
      const all = TYPES.reduce((a, [k]) => a + values[k], 0) || 1, room = W - 12; // the gaps, and slivers drawn 2 px wide
      return v_flex().gap(6).child(div().text_size(11.5).text_color(t.muted).child(label))
        .child(h_flex().h(16).gap(2).children(TYPES.filter(([k]) => values[k] > 0).map(([k, , shade]) => div().h(16).rounded(3).flex_none().bg(t.foreground).opacity(shade).w(Math.max(2, (room * values[k]) / all)))));
    };
    const tokens = TYPES.reduce((a, [k]) => a + o.tok[k], 0);
    const line = (cells, head) => h_flex().gap(8).items_center().text_size(head ? 11 : 12).text_color(head ? t.dim : t.foreground).children(cells);
    const num = (text, w = 58) => div().w(w).flex_none().text_right().whitespace_nowrap().child(text);
    return v_flex().gap(14).child(bar("Tokens", o.tok)).child(bar("Cost", o.type))
      .child(v_flex().gap(6)
        .child(line([div().flex_1(), num("Tokens"), num("", 38), num("Cost", 70), num("", 38)], true))
        .children(TYPES.map(([k, label, shade]) => line([div().size(9).rounded(3).flex_none().bg(t.foreground).opacity(shade), div().flex_1().text_color(t.muted).child(label),
          num(count(o.tok[k])), num(pct(o.tok[k], tokens), 38).text_color(t.dim), num(money(o.type[k]), 70), num(pct(o.type[k], o.cost), 38).text_color(t.dim)]))));
  }

  // The account's limits, as the bar shows them: percent used, against the time that passed.
  limits(t, W) {
    const got = this.bar.limits, now = Date.now(), LW = 150, w = W - 42 - LW - 24;
    if (!got?.meters.length) return null;
    const resets = (sec) => { const d = new Date(sec * 1000); return `Resets ${DOW[(d.getDay() + 6) % 7]} ${MON[d.getMonth()]} ${d.getDate()} at ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
    return this.card(t, W).gap(20).children(got.meters.map((m) => {
      const v = meterView(m, now / 1000);
      return h_flex().gap(24).items_center()
        .child(v_flex().w(LW).flex_none().gap(2)
          .child(div().text_size(12).text_color(t.muted).child(`${v.long} limit used`))
          .child(div().text_size(40).font_bold().text_color(this.bar.numberColor(t, v)).child(v.brief)))
        .child(v_flex().w(w).flex_none().gap(12)
          .child(this.bar.track(t, v, w, 12))
          .child(h_flex().flex_wrap().gap_x(16).gap_y(4).justify_between().text_size(12)
            .child(div().text_color(t.muted).child(v.hint?.replace("\n", " ") ?? ""))
            .child(div().text_color(t.foreground).child(v.left ? `${resets(m.resets_at)} · ${v.left} left` : "")))
          .when(isStale(got.at, now), (el) => el.child(div().text_size(11).text_color(t.dim).child(`Last known ${ago(got.at, now)}; updates with Claude's next reply`))));
    }));
  }

  // ── pages ────────────────────────────────────────────────────────────────────────────
  // The period in one or two sentences.
  story(o) {
    const model = o.groups[0], machine = this.over("machine").groups[0], k = o.daily.indexOf(Math.max(...o.daily)), quiet = o.daily.filter((v) => v === 0).length;
    return `${modelName(model.key)} is ${pct(model.cost, o.cost)} of the cost, and ${pct(machine.cost, o.cost)} was spent on ${machine.key}. The busiest day was ${longDay(o.days[k])} with ${money(o.daily[k])}${quiet ? `; ${plural(quiet, "day")} had no use` : ""}.`;
  }

  overviewPage(t, W) {
    const o = this.over(this.by), series = this.series(o, this.by);
    const G = 14, wide = W >= 900, row = W >= 680, tile = (W - 3 * G) / (wide ? 5 : 4.5), half = wide ? Math.floor((W - G) / 2) - 1 : W, input = o.tok.input + o.tok.cacheRead + o.tok.cacheWrite;
    const tw = Math.floor(row ? tile : (W - 2 * G) / 3), heroW = row ? Math.floor(W - 3 * tw - 3 * G) - 1 : W;
    const donut = wide ? 210 : 170, inner = W - 42;
    const byPick = this.pick(t, "ut-by", [["model", "Model"], ["machine", "Machine"], ["project", "Project"]], this.by, (v) => { this.by = v; });
    return v_flex().gap(G)
      .child(h_flex().flex_wrap().gap(G).items_stretch()
        .child(this.card(t, heroW).gap(6).justify_between()
          .child(div().text_size(12).text_color(t.muted).child(`Cost, last ${this.range} days`))
          .child(div().text_size(40).font_bold().child(money(o.cost)))
          .child(div().text_size(12).text_color(t.muted).child(this.change(o.cost, o.prev.cost) ?? `${money(o.cost / this.range)} a day`)))
        .child(this.tile(t, tw, "Replies", group(o.n), this.change(o.n, o.prev.n, true) ?? `${group(o.n / this.range)} a day`))
        .child(this.tile(t, tw, "Tokens", count(o.tokens), this.change(o.tokens, o.prev.tokens, true) ?? `${count(o.tokens / this.range)} a day`))
        .child(this.tile(t, tw, "Saved by caching", money(o.saved), `${pct(o.tok.cacheRead, input)} cache hits`)))
      .child(div().px(4).text_size(13).text_color(t.muted).child(this.story(this.over("model"))))
      .child(this.card(t, W)
        .child(this.title(t, "Cost per day", "Point at a day for its details", byPick))
        .child(this.chart(t, "all", inner, wide ? 250 : 200, o, series))
        .when(series.length > 1, (el) => el.child(this.legend(t, series)))
        .child(div().h(1).bg(t.border))
        .child(h_flex().gap(32).items_center()
          .child(this.donut(t, donut, o, series))
          .child(this.table(t, inner - donut - 32, o, series, this.by))))
      .child(h_flex().flex_wrap().gap(G).items_stretch()
        .child(this.card(t, half).child(this.title(t, "When you use it", "Replies by weekday and hour; brighter is more")).child(this.heat(t, half - 42, o)))
        .child(this.card(t, half).child(this.title(t, "What you pay for", "Tokens by kind, against what they cost")).child(this.mix(t, half - 42, o))));
  }

  // One panel per machine (split by model) or per model (split by machine).
  panelsPage(t, W, by) {
    const split = by === "machine" ? "model" : "machine", all = this.over(by);
    // Columns rather than a wrapping row: rounding to pixels can push the second panel of a
    // row to the next line. Each panel goes to the column that is shorter so far.
    const G = 14, cols = Array.from({ length: W >= 900 ? 2 : 1 }, () => ({ rows: 0, panels: [] }));
    const w = Math.floor((W - G * (cols.length - 1)) / cols.length), inner = w - 42;
    all.groups.forEach((g, i) => {
      const o = this.over(split, [by, g.key]), series = this.series(o, split), price = by === "model" ? priceOf(g.key) : null;
      const input = o.tok.input + o.tok.cacheRead + o.tok.cacheWrite, read = by === "machine" ? this.read[g.key] : null;
      const fact = (label, value) => v_flex().flex_1().min_w(0).gap(1).child(div().truncate().text_size(11).text_color(t.dim).child(label)).child(div().truncate().text_size(13.5).font_semibold().child(value));
      const sub = price ? `$${price[0]} in · $${price[4]} out per million tokens` : by === "model" ? "No list price known: cost not counted"
        : this.failed.has(g.key) ? `Couldn't be read; numbers from ${ago(read.at, Date.now())}` : `Read ${ago(read.at, Date.now())}`;
      const col = cols.reduce((a, b) => (b.rows < a.rows ? b : a));
      col.rows += 9 + series.length; // the chart and headings are about 9 table rows tall
      col.panels.push(this.card(t, w)
        .child(this.title(t, this.name(by, g.key), sub, v_flex().flex_none().items_end()
          .child(div().text_size(22).font_semibold().child(money(o.cost)))
          .child(div().text_size(11).text_color(t.dim).child(this.change(o.cost, o.prev.cost, true) ?? `last ${this.range} days`))))
        .child(h_flex().gap(12).child(fact("Share", pct(o.cost, all.cost))).child(fact("Replies", group(o.n))).child(fact("Tokens", count(o.tokens)))
          .child(fact("$ / reply", `$${(o.cost / o.n).toFixed(3)}`)).child(fact("From cache", pct(o.tok.cacheRead, input))))
        .child(this.chart(t, `p${i}`, inner, 140, o, series))
        .child(this.table(t, inner, o, series, split)));
    });
    return h_flex().gap(G).items_start().children(cols.map((c) => v_flex().w(w).flex_none().gap(G).children(c.panels)));
  }

  status() {
    if (this.reading.size) return `Reading ${this.reading.size === 1 ? [...this.reading][0] : `${this.reading.size} machines`}…`;
    const ats = Object.values(this.read).map((m) => m.at);
    return `${ats.length ? `Updated ${ago(Math.max(...ats), Date.now())}` : ""}${this.failed.size ? ` · couldn't read ${[...this.failed].join(", ")}` : ""}`;
  }

  render() {
    const t = theme(), W = Math.max(520, Math.min(1240, this.width - 56)), all = this.over("model"), some = all.n > 0;
    return v_flex().id("sb-usage").size_full().bg(t.background).text_size(12.5).text_color(t.foreground)
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 4) { this.width = size.width; cx.notify(); } })
      .child(v_flex().id("ut-scroll").flex_1().min_h(0).w_full().overflow_y_scrollbar()
        .child(v_flex().w(W).mx_auto().py(24).gap(14)
          .child(h_flex().flex_wrap().gap(12).items_center()
            .child(v_flex().flex_1().min_w(180).gap(2).child(div().text_size(20).font_bold().child("Claude Code usage"))
              .child(h_flex().gap(8).text_size(11.5).text_color(t.dim).child(div().min_w(0).truncate().child(this.status()))
                .when(!this.reading.size, (el) => el.child(div().id("ut-refresh").flex_none().cursor_pointer().text_color(t.muted).hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.refresh(cx)).child("Refresh")))))
            .child(this.pick(t, "ut-page", [["overview", "Overview"], ["machine", "Machines"], ["model", "Models"]], this.page, (v) => { this.page = v; }))
            .child(this.pick(t, "ut-range", [[7, "7 days"], [14, "14 days"], [30, "30 days"]], this.range, (v) => { this.range = v; })))
          .children([this.limits(t, W)].filter(Boolean))
          .child(!some ? this.card(t, W).child(div().text_color(t.muted).child(this.reading.size ? "Reading Claude Code's transcripts…" : `No Claude Code replies in the last ${this.range} days`))
            : this.page === "overview" ? this.overviewPage(t, W) : this.panelsPage(t, W, this.page))
          .child(div().px(4).text_size(11).text_color(t.dim).child(`Costs are estimates at Anthropic's API list prices, not what a subscription bills.${all.unpriced ? " Models without a known price count as $0." : ""}`))));
  }
}
