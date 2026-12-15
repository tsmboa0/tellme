// The picture that goes with every reply: a 1200×675 card (X's 16:9) in Tell's dark theme, verdict first.
//   range model   the tag (wilder / calmer / normal day), tomorrow's 80% range huge, and the 7-day chart fanning into a
//                 forecast cone
//   dump model    the tag (risk band), the verdict in words, and a gauge with the probability
//   everything else (wallets, markets, perps, tokens without a model): Tell's read, the headline number and the chart
// Generic numbers sit in a quiet strip at the bottom. Drawn with satori (layout -> SVG) and resvg (SVG -> PNG): no browser.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import type { Answer, Tone, Verdict } from "./lookup.js";
import { pct, price } from "./fmt.js";
import { imageData } from "./sources.js";

const C = { bg: "#0B0F14", surface: "#121820", surface2: "#18202A", line: "#222C38", line2: "#323E4D", fg: "#E6EBF0", fg2: "#A0ABB8", fg3: "#7D8A99",
  accent: "#2DD4BF", up: "#45CF7B", down: "#FF6B78", warn: "#F2B13C", orange: "#FF8A4C" };
const toneColor = (t: Tone | undefined) => (t === "up" ? C.up : t === "down" ? C.down : t === "accent" ? C.accent : t === "warn" ? C.warn : C.fg2);
const levelColor = (l: Verdict["level"]) => (l === "good" ? C.up : l === "warn" ? C.warn : l === "bad" ? C.down : C.accent);

const font = (pkg: string, file: string) => readFileSync(fileURLToPath(new URL(`../node_modules/@fontsource/${pkg}/files/${file}`, import.meta.url)));
let fonts: Parameters<typeof satori>[1]["fonts"] | null = null;
const loadFonts = () => (fonts ??= [
  { name: "Inter", data: font("inter", "inter-latin-400-normal.woff"), weight: 400, style: "normal" },
  { name: "Inter", data: font("inter", "inter-latin-600-normal.woff"), weight: 600, style: "normal" },
  { name: "Grotesk", data: font("space-grotesk", "space-grotesk-latin-500-normal.woff"), weight: 500, style: "normal" },
  { name: "Grotesk", data: font("space-grotesk", "space-grotesk-latin-700-normal.woff"), weight: 700, style: "normal" },
  { name: "Mono", data: font("jetbrains-mono", "jetbrains-mono-latin-500-normal.woff"), weight: 500, style: "normal" },
  { name: "Mono", data: font("jetbrains-mono", "jetbrains-mono-latin-700-normal.woff"), weight: 700, style: "normal" },
]);

type Node = { type: string; props: Record<string, unknown> };
type Kid = Node | string | null | false | undefined;
function h(type: string, style: Record<string, unknown>, ...children: Kid[]): Node {
  const kids = children.filter((c): c is Node | string => !!c || c === "");
  return { type, props: { style: type === "div" ? { display: "flex", boxSizing: "border-box", ...style } : style, children: kids.length === 1 ? kids[0] : kids } };
}
const el = (type: string, props: Record<string, unknown>, ...children: Node[]): Node => ({ type, props: { ...props, children } });
/** CoinGecko's attribution guide: "Data provided by CoinGecko" wherever its data is shown. */
const attribution = (src: string[]) => !src.length ? "" : src.includes("CoinGecko")
  ? `DATA PROVIDED BY COINGECKO${src.filter((x) => x !== "CoinGecko").map((x) => ` · ${x.toUpperCase()}`).join("")}` : `DATA: ${src.join(" · ").toUpperCase()}`;
const fit = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Tell's mark: two square-cut bars and a teal dot, on a 32 grid. */
const mark = (size: number) => el("svg", { width: size, height: size, viewBox: "0 0 32 32" },
  el("path", { d: "M14 5.5h13v5h-8v17h-5z", fill: C.fg }), el("circle", { cx: 7.5, cy: 8, r: 3.5, fill: C.accent }));
const wordmark = (size: number) => h("div", { alignItems: "center" }, mark(Math.round(size * 1.25)),
  h("div", { fontFamily: "Grotesk", fontWeight: 700, fontSize: size, marginLeft: 6, color: C.fg }, "tell me", h("span", { color: C.accent }, ".")));
const check = (color: string) => el("svg", { width: 22, height: 22, viewBox: "0 0 24 24" },
  el("circle", { cx: 12, cy: 12, r: 11, fill: color, "fill-opacity": "0.16", stroke: color, "stroke-width": 1.5 }),
  el("path", { d: "M7 12.5l3.2 3.2L17 9", fill: "none", stroke: color, "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round" }));

// ------------------------------------------------------------------------------------------------ visuals
/** The 7-day line fanning into the model's 24h range: a cone from the last price to the range's ends. */
function cone(points: number[], v: NonNullable<Verdict["range"]>, W: number, H: number): Node {
  const labelW = 112, plotW = W - labelW, histW = plotW * 0.7;
  const all = [...points, v.lo, v.hi];
  const lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || hi * 0.01 || 1;
  const pad = 26;
  const y = (p: number) => pad + (1 - (p - lo) / span) * (H - 2 * pad);
  const xy = points.map((p, i) => [(i / Math.max(1, points.length - 1)) * histW, y(p)] as const);
  const line = xy.map(([x, yy], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${yy.toFixed(1)}`).join(" ");
  const [lx, ly] = xy[xy.length - 1] ?? [histW, y(v.price)];
  const yHi = y(v.hi), yLo = y(v.lo);
  const svg = el("svg", { width: plotW, height: H, viewBox: `0 0 ${plotW} ${H}` },
    el("defs", {},
      el("linearGradient", { id: "hist", x1: "0", y1: "0", x2: "0", y2: "1" },
        el("stop", { offset: "0%", "stop-color": C.fg2, "stop-opacity": "0.16" }), el("stop", { offset: "100%", "stop-color": C.fg2, "stop-opacity": "0" })),
      el("linearGradient", { id: "cone", x1: "0", y1: "0", x2: "1", y2: "0" },
        el("stop", { offset: "0%", "stop-color": C.accent, "stop-opacity": "0.05" }), el("stop", { offset: "100%", "stop-color": C.accent, "stop-opacity": "0.32" }))),
    el("path", { d: `${line} L${lx} ${H} L0 ${H} Z`, fill: "url(#hist)" }),
    el("path", { d: line, fill: "none", stroke: C.fg2, "stroke-width": 2.5, "stroke-linejoin": "round", "stroke-linecap": "round" }),
    el("path", { d: `M${lx} ${ly} L${plotW} ${yHi} L${plotW} ${yLo} Z`, fill: "url(#cone)" }),
    el("path", { d: `M${lx} ${ly} L${plotW} ${yHi} M${lx} ${ly} L${plotW} ${yLo}`, fill: "none", stroke: C.accent, "stroke-width": 2.5, "stroke-linecap": "round" }),
    el("path", { d: `M${lx} ${ly} L${plotW} ${ly}`, fill: "none", stroke: C.fg3, "stroke-width": 1.5, "stroke-dasharray": "5 6" }),
    el("rect", { x: plotW - 3, y: yHi, width: 3, height: Math.max(2, yLo - yHi), fill: C.accent }),
    el("circle", { cx: lx, cy: ly, r: 7, fill: C.bg, stroke: C.fg, "stroke-width": 3 }));
  const tag = (top: number, value: string, sub: string, color: string) => h("div", { position: "absolute", left: plotW + 14, top: top - 18, flexDirection: "column" },
    h("div", { fontFamily: "Mono", fontWeight: 700, fontSize: value.length > 10 ? 15 : 19, color }, value),
    h("div", { fontFamily: "Mono", fontSize: 14, color: C.fg3 }, sub));
  return h("div", { position: "relative", width: W, height: H },
    svg,
    h("div", { position: "absolute", left: 0, top: -4, fontFamily: "Mono", fontSize: 13, letterSpacing: 2, color: C.fg3 }, "LAST 7 DAYS"),
    h("div", { position: "absolute", left: histW + 12, top: -4, fontFamily: "Mono", fontSize: 13, letterSpacing: 2, color: C.accent }, "NEXT 24H"),
    tag(yHi, price(v.hi), pct(v.hiPct, 1), C.accent),
    tag(Math.max(yLo, yHi + 52), price(v.lo), pct(v.loPct, 1), C.accent));
}

/** A half-circle gauge in four bands with a marker at the model's probability, the number in the middle. */
function gauge(r: NonNullable<Verdict["risk"]>, color: string, W: number, H: number): Node {
  const cx = W / 2, cy = H - 40, R = Math.min(W / 2 - 24, H - 70), sw = 24;
  const pt = (t: number, rad = R) => { const a = Math.PI * (1 - t); return [cx + rad * Math.cos(a), cy - rad * Math.sin(a)] as const; };
  const arc = (t0: number, t1: number) => { const [x0, y0] = pt(t0), [x1, y1] = pt(t1); return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${R} ${R} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`; };
  const bands: Array<[number, number, string]> = [[0, 0.35, C.up], [0.35, 0.65, C.warn], [0.65, 0.85, C.orange], [0.85, 1, C.down]];
  const gap = 0.006;
  const active = bands.find(([a, b]) => r.p >= a && r.p < b) ?? bands[3]!;
  const [mx, my] = pt(Math.min(0.995, Math.max(0.005, r.p)));
  const svg = el("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}` },
    ...bands.map(([a, b, c]) => el("path", { d: arc(a + (a ? gap : 0), b - (b < 1 ? gap : 0)), fill: "none", stroke: c, "stroke-width": sw, "stroke-opacity": c === active[2] ? "1" : "0.22" })),
    el("circle", { cx: mx, cy: my, r: sw / 2 + 5, fill: C.bg, stroke: C.fg, "stroke-width": 4 }));
  const pctText = `${Math.round(r.p * 100)}%`;
  return h("div", { position: "relative", width: W, height: H },
    svg,
    h("div", { position: "absolute", left: 0, width: W, top: cy - 108, flexDirection: "column", alignItems: "center" },
      h("div", { fontFamily: "Grotesk", fontWeight: 700, fontSize: 92, lineHeight: 1, color }, pctText),
      h("div", { fontFamily: "Mono", fontSize: 14, letterSpacing: 2, color: C.fg3, marginTop: 10 }, "DEAD-OR-DUMPED ODDS")),
    h("div", { position: "absolute", left: cx - R - sw / 2, top: cy + 14, fontFamily: "Mono", fontSize: 13, letterSpacing: 1.5, color: C.fg3 }, "LOW"),
    h("div", { position: "absolute", left: cx + R - 70, top: cy + 14, fontFamily: "Mono", fontSize: 13, letterSpacing: 1.5, color: C.fg3 }, "VERY HIGH"));
}

/** A plain line chart (wallet PnL, market price, perp price). */
function sparkline(points: number[], W: number, H: number, color: string): Node {
  const lo = Math.min(...points), hi = Math.max(...points), span = hi - lo || Math.abs(hi) * 0.01 || 1;
  const xy = points.map((p, i) => [(i / Math.max(1, points.length - 1)) * W, H - 10 - ((p - lo) / span) * (H - 20)] as const);
  const line = xy.map(([x, yy], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${yy.toFixed(1)}`).join(" ");
  const [lx, ly] = xy[xy.length - 1]!;
  return el("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}` },
    el("defs", {}, el("linearGradient", { id: "g", x1: "0", y1: "0", x2: "0", y2: "1" },
      el("stop", { offset: "0%", "stop-color": color, "stop-opacity": "0.24" }), el("stop", { offset: "100%", "stop-color": color, "stop-opacity": "0" }))),
    el("path", { d: `${line} L${W} ${H} L0 ${H} Z`, fill: "url(#g)" }),
    el("path", { d: line, fill: "none", stroke: color, "stroke-width": 3, "stroke-linejoin": "round", "stroke-linecap": "round" }),
    el("circle", { cx: lx, cy: ly, r: 6, fill: color }));
}

function rows(list: NonNullable<Answer["list"]>, W: number): Node {
  return h("div", { flexDirection: "column", width: W },
    h("div", { fontFamily: "Mono", fontSize: 13, letterSpacing: 2, color: C.fg3, marginBottom: 14 }, list.title.toUpperCase()),
    ...list.rows.slice(0, 5).map((r) => h("div", { flexDirection: "column", marginBottom: 14 },
      h("div", { justifyContent: "space-between", fontSize: 21 },
        h("div", { color: C.fg }, fit(r.label, 28)), h("div", { fontFamily: "Mono", fontWeight: 700, color: r.tone ? toneColor(r.tone) : C.fg }, r.value)),
      h("div", { height: 6, background: C.surface2, borderRadius: 3, marginTop: 7 },
        h("div", { width: `${Math.max(2, Math.min(100, (r.bar ?? 0) * 100))}%`, background: C.accent, borderRadius: 3 })))));
}

// ------------------------------------------------------------------------------------------------ the card
export async function card(a: Answer): Promise<Buffer> {
  const logo = a.image && !/\.webp(\?|$)/i.test(a.image) ? await imageData(a.image) : null;
  try { return await render(a, logo); }
  catch (e) { if (!logo) throw e; return render(a, null); }   // a logo satori can't decode shouldn't cost the reply its card
}

async function render(a: Answer, logo: string | null): Promise<Buffer> {
  const W = 1200, H = 675, P = 48, inner = W - 2 * P;
  const v = a.verdict;
  const vc = v ? levelColor(v.level) : C.accent;
  const leftW = 560, rightW = inner - leftW - 40, visH = 300;

  // header: who this is, and (when a model leads) the live price on the right
  const header = h("div", { justifyContent: "space-between", alignItems: "center", width: inner },
    h("div", { alignItems: "center", maxWidth: 760 },
      logo ? el("img", { src: logo, width: 60, height: 60, style: { borderRadius: 30, marginRight: 18, background: C.surface2 } }) : null as unknown as Node,
      h("div", { flexDirection: "column" },
        h("div", { fontFamily: "Mono", fontSize: 14, letterSpacing: 2, color: C.fg3, marginBottom: 4 }, fit(a.chip, 56)),
        h("div", { fontFamily: "Grotesk", fontWeight: 700, fontSize: a.title.length > 34 ? 28 : 36, color: C.fg, lineHeight: 1.1 }, fit(a.title, 54)))),
    v && a.big ? h("div", { flexDirection: "column", alignItems: "flex-end" },
      h("div", { fontFamily: "Mono", fontWeight: 700, fontSize: a.big.value.length > 11 ? 26 : 34, color: C.fg }, a.big.value),
      a.big.change ? h("div", { fontFamily: "Mono", fontSize: 18, color: toneColor(a.big.tone), marginTop: 2 }, a.big.change) : null)
      : wordmark(26));

  // the verdict column
  const pill = (text: string, color: string) => h("div", { alignSelf: "flex-start", alignItems: "center", borderRadius: 999, padding: "7px 16px 7px 12px",
    background: `${color}1F`, border: `1.5px solid ${color}66` },
    h("div", { width: 10, height: 10, borderRadius: 5, background: color, marginRight: 10 }),
    h("div", { fontFamily: "Mono", fontWeight: 700, fontSize: 15, letterSpacing: 2, color }, text));
  let left: Node;
  if (v) {
    const isRange = v.kind === "range";
    const hl = v.headline;
    const headline = isRange
      ? h("div", { fontFamily: "Mono", fontWeight: 700, fontSize: hl.length > 24 ? 40 : hl.length > 19 ? 48 : 58, color: C.fg, marginTop: 22, lineHeight: 1.05 }, hl)
      : h("div", { fontFamily: "Grotesk", fontWeight: 700, fontSize: 48, color: C.fg, marginTop: 20, lineHeight: 1.06 }, hl);
    left = h("div", { flexDirection: "column", width: leftW },
      pill(v.tag, vc),
      headline,
      h("div", { fontSize: 21, lineHeight: 1.42, color: C.fg2, marginTop: 16 }, fit(v.sub, 170)),
      h("div", { alignItems: "center", marginTop: 24, paddingTop: 16, borderTop: `1px solid ${C.line}` },
        check(C.accent),
        h("div", { fontFamily: "Mono", fontWeight: 700, fontSize: 13, letterSpacing: 1.5, color: C.accent, marginLeft: 10, marginRight: 12 }, "MODEL CHECK"),
        h("div", { fontSize: 16, color: C.fg2, maxWidth: 380 }, fit(v.proof, 90))));
  } else {
    left = h("div", { flexDirection: "column", width: leftW },
      pill(a.kind === "help" || a.kind === "none" ? "TELL ME" : "TELL'S READ", C.accent),
      a.big ? h("div", { alignItems: "baseline", marginTop: 20, flexWrap: "wrap" },
        h("div", { fontFamily: "Mono", fontWeight: 700, fontSize: a.big.value.length > 12 ? 52 : 64, color: a.kind === "wallet" ? toneColor(a.big.tone ?? "accent") : C.fg }, a.big.value),
        a.big.change ? h("div", { fontFamily: "Mono", fontSize: 24, marginLeft: 16, color: toneColor(a.big.tone) }, a.big.change) : null) : null,
      a.big?.caption ? h("div", { fontSize: 17, color: C.fg3, marginTop: 4 }, a.big.caption) : null,
      a.read ? h("div", { fontSize: a.read.length > 140 ? 20 : 23, lineHeight: 1.42, color: C.fg, marginTop: 20 }, fit(a.read, 210)) : null,
      a.kind === "help" ? h("div", { flexDirection: "column", marginTop: 16 }, ...(a.lines ?? []).slice(0, 4).map((l) => h("div", { fontSize: 18, color: C.fg2, marginTop: 6 }, `· ${fit(l, 70)}`))) : null);
  }

  // the visual column
  let right: Node | null = null;
  if (v?.kind === "range" && v.range && (a.series?.length ?? 0) >= 5) right = cone(a.series!, v.range, rightW, visH);
  else if (v?.kind === "risk" && v.risk) right = gauge(v.risk, vc, rightW, visH);
  else if ((a.series?.length ?? 0) >= 5) {
    const s0 = a.series![0]!, s1 = a.series![a.series!.length - 1]!;
    right = h("div", { flexDirection: "column", width: rightW },
      h("div", { fontFamily: "Mono", fontSize: 13, letterSpacing: 2, color: C.fg3, marginBottom: 10 }, (a.seriesLabel ?? "").toUpperCase()),
      sparkline(a.series!, rightW, visH - 30, s1 > s0 ? C.up : s1 < s0 ? C.down : C.accent));
  } else if (a.list) right = rows(a.list, rightW);

  // the quiet strip: generic numbers, small and grey
  const stats = a.stats.slice(0, 6);
  const strip = stats.length ? h("div", { width: inner, borderTop: `1px solid ${C.line}`, paddingTop: 16 },
    ...stats.map((s, i) => h("div", { flexDirection: "column", flexGrow: 1, flexBasis: 0, minWidth: 0, paddingLeft: i ? 18 : 0, borderLeft: i ? `1px solid ${C.line}` : "none", marginLeft: i ? 18 : 0 },
      h("div", { fontSize: 13, color: C.fg3, marginBottom: 4 }, fit(s.label, 24)),
      h("div", { fontFamily: "Mono", fontWeight: 500, fontSize: s.value.length > 14 ? 15 : 19, color: s.tone === "up" || s.tone === "down" || s.tone === "warn" ? toneColor(s.tone) : C.fg2 }, fit(s.value, 20))))) : null;

  const footer = h("div", { justifyContent: "space-between", alignItems: "center", width: inner, marginTop: 14 },
    v && a.big ? wordmark(20) : h("div", { fontFamily: "Mono", fontSize: 13, color: C.fg3 }, a.link.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60)),
    h("div", { fontFamily: "Mono", fontSize: 13, color: C.fg3, letterSpacing: 1 }, attribution(a.sources)));

  const tree = h("div", { width: W, height: H, background: C.bg, color: C.fg, fontFamily: "Inter", flexDirection: "column", padding: `${P - 4}px ${P}px ${P - 10}px` },
    // a faint glow behind the verdict, in its colour
    h("div", { position: "absolute", left: -160, top: 60, width: 760, height: 520, borderRadius: 380,
      backgroundImage: `radial-gradient(closest-side, ${vc}22, ${vc}00)` }),
    header,
    h("div", { justifyContent: "space-between", alignItems: "center", marginTop: 26, flexGrow: 1, width: inner }, left, right),
    strip,
    footer);
  const svg = await satori(tree as any, { width: W, height: H, fonts: loadFonts() });
  return new Resvg(svg, { fitTo: { mode: "width", value: W } }).render().asPng();
}
