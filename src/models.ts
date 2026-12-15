// Tell Me's two models, run live from CoinGecko data. Trained in ml/ (range.py, dump.py) and shipped as plain
// trees in models/*.json; the feature code here mirrors the Python line for line (parity checked in
// test/models.test.ts against the trainer's own predictions).
//   range  where a listed token will probably be in 24 hours: an 80% range around a forecast of the move size
//   dump   how likely a new Solana pool is to be dead (no trades) or 70%+ lower a day from now (active pools, 1 to 30 hours old)
import { existsSync, readFileSync } from "node:fs";
import { cg } from "./sources.js";

interface Tree { v: number[]; f: number[]; t: number[]; m: number[]; l: number[]; r: number[]; leaf: number[] }
interface Ensemble { baseline: number; trees: Tree[] }
export interface RangeModel { version: string; features: string[]; k: number; baseline_k: number; vol: Ensemble; check: { coverage: number; n: number; median_width: number; improvement_vs_baseline: number } }
export interface DumpModel { version: string; features: string[]; dexes: string[]; baseline: number; trees: Tree[]; drop: number;
  bands: Array<{ band: string; from: number; to: number; dumped_rate: number | null; share_of_pools: number }>; check: { auc: number; dumped_rate: number; n: number };
  quiet?: { n: number; rate: number } }

const dir = new URL("../models/", import.meta.url);
const load = <T>(name: string): T | null => { const p = new URL(name, dir); return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : null; };
let rangeM: RangeModel | null | undefined, dumpM: DumpModel | null | undefined;
export const rangeModel = () => (rangeM === undefined ? (rangeM = load<RangeModel>("tellme-range-v1-model.json")) : rangeM);
export const dumpModel = () => (dumpM === undefined ? (dumpM = load<DumpModel>("tellme-dump-v1-model.json")) : dumpM);

/** sklearn HistGradientBoosting raw score: NaN follows missing_go_to_left, otherwise x <= threshold goes left. */
export function raw(e: { baseline: number; trees: Tree[] }, x: Array<number | null>): number {
  let s = e.baseline;
  for (const tr of e.trees) {
    let n = 0;
    while (!tr.leaf[n]) { const v = x[tr.f[n]!]; n = v == null || Number.isNaN(v) ? (tr.m[n] ? tr.l[n]! : tr.r[n]!) : v <= tr.t[n]! ? tr.l[n]! : tr.r[n]!; }
    s += tr.v[n]!;
  }
  return s;
}
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

// ------------------------------------------------------------------------------------------------ range
const H = 3_600_000;
/** CoinGecko points onto an hourly grid (the last value in each hour), forward-filled up to 3 hours, like range.py. */
function hourly(points: Array<[number, number]>, from: number, to: number): number[] {
  const m = new Map<number, number>();
  for (const [t, v] of points) if (v != null && Number.isFinite(v)) m.set(Math.floor(t / H), v);
  const out: number[] = []; let last = NaN, gap = 0;
  for (let h = from; h <= to; h++) {
    const v = m.get(h);
    if (v !== undefined) { out.push(v); last = v; gap = 0; } else if (gap < 3 && Number.isFinite(last)) { out.push(last); gap++; } else { out.push(NaN); gap++; }
  }
  return out;
}
const tail = (a: number[], w: number) => a.slice(Math.max(0, a.length - w));
function std(a: number[], minN: number): number {
  const v = a.filter(Number.isFinite); if (v.length < Math.max(2, minN)) return NaN;
  const mu = v.reduce((s, x) => s + x, 0) / v.length; return Math.sqrt(v.reduce((s, x) => s + (x - mu) ** 2, 0) / (v.length - 1));
}
const full = (a: number[], w: number) => { const t = tail(a, w); return t.length === w && t.every(Number.isFinite) ? t : null; };

interface Series { h0: number; p: number[]; v: number[]; m: number[] }
async function series(id: string): Promise<Series | null> {
  const now = Math.floor(Date.now() / 1000);
  const j = await cg<any>(`/coins/${encodeURIComponent(id)}/market_chart/range`, { vs_currency: "usd", from: now - 32 * 86400, to: now, interval: "hourly" }, 600).catch(() => null);
  const pts = (j?.prices ?? []) as Array<[number, number]>;
  if (pts.length < 24 * 20) return null;
  const h0 = Math.floor(pts[0]![0] / H), h1 = Math.floor(pts[pts.length - 1]![0] / H);
  return { h0, p: hourly(pts, h0, h1), v: hourly(j.total_volumes ?? [], h0, h1), m: hourly(j.market_caps ?? [], h0, h1) };
}

/** The range model's features at the series' last hour (same definitions as range.py coin_frame). */
export function rangeFeatures(s: Series, rank: number | null, btc: Series | null): Record<string, number> {
  const lp = s.p.map((x) => (x > 0 ? Math.log(x) : NaN));
  const r1 = lp.map((x, i) => (i ? x - lp[i - 1]! : NaN));
  const n = lp.length, last = lp[n - 1]!;
  const rv = (w: number) => std(tail(r1, w), Math.floor(w * 0.8)) * Math.sqrt(24);
  const ret = (w: number) => (n > w ? last - lp[n - 1 - w]! : NaN);
  const p24 = full(s.p, 24), p168 = full(s.p, 168);
  const v = s.v[n - 1]!, m = s.m[n - 1]!;
  const v168 = tail(s.v, 168).filter(Number.isFinite);
  const h = s.h0 + n - 1;
  const f: Record<string, number> = {
    rv_6h: rv(6), rv_24h: rv(24), rv_72h: rv(72), rv_7d: rv(168), rv_30d: rv(720),
    ret_1h: ret(1), ret_6h: ret(6), ret_24h: ret(24), ret_72h: ret(72), ret_7d: ret(168),
    range_24h: p24 ? Math.log(Math.max(...p24) / Math.min(...p24)) : NaN,
    dd_7d: p168 ? last - Math.log(Math.max(...p168)) : NaN, up_7d: p168 ? last - Math.log(Math.min(...p168)) : NaN,
    vol_ratio: v168.length >= 100 ? Math.log((v + 1) / (v168.reduce((a, b) => a + b, 0) / v168.length + 1)) : NaN,
    vol_mcap: Math.log((v + 1) / (m + 1)), log_mcap: Math.log10(m + 1), rank: rank ?? 500,
    btc_rv_24h: NaN, btc_ret_24h: NaN, hour: h % 24, dow: (Math.floor(h / 24) + 4) % 7,
  };
  if (btc) { const b = rangeFeatures({ ...btc, p: btc.p, v: btc.v, m: btc.m }, 1, null); f.btc_rv_24h = b.rv_24h!; f.btc_ret_24h = b.ret_24h!; }
  return f;
}

export interface RangeForecast { lo: number; hi: number; price: number; move: number; typical: number; coverage: number; tested: number; series7d: number[] }
/** An 80% range for the price 24 hours from now (around `now`, the live price, when given), or null for coins the model
 * doesn't cover (pegged, too new). */
export async function forecastRange(id: string, rank: number | null, now?: number | null): Promise<RangeForecast | null> {
  const m = rangeModel(); if (!m) return null;
  const [s, btc] = await Promise.all([series(id), id === "bitcoin" ? Promise.resolve(null) : series("bitcoin")]);
  if (!s) return null;
  const f = rangeFeatures(s, rank, id === "bitcoin" ? s : btc);
  if (!(f.rv_30d! > 0.003) || !Number.isFinite(f.rv_7d!) || !Number.isFinite(f.rv_24h!)) return null;
  const x = m.features.map((k) => (Number.isFinite(f[k]!) ? f[k]! : null));
  const price = now && now > 0 ? now : s.p.filter(Number.isFinite).at(-1)!;
  const move = Math.exp(raw(m.vol, x)) * m.k;   // the forecast size of the next 24h move, widened to an 80% range
  const typical = f.rv_30d! * (m.baseline_k ?? 1.07);   // an 80% band on a typical day of the last 30
  return { lo: price * Math.exp(-move), hi: price * Math.exp(move), price, move, typical, coverage: m.check.coverage, tested: m.check.n,
    series7d: tail(s.p, 168).filter(Number.isFinite) };
}

// ------------------------------------------------------------------------------------------------ dump
const SOL = "solana_So11111111111111111111111111111111111111112";
/** dump.py features() on candles [t, o, h, l, c, v] (t = candle start, seconds), as seen at time obs. */
export function dumpFeatures(c: number[][], created: number, obs: number, supply: number | null, dex: string, quote: string | null, dexes: string[]): Record<string, number> | null {
  const pre = c.filter((k) => k[0]! + 300 <= obs);
  if (pre.length < 3) return null;
  const p0 = pre[pre.length - 1]![4]!;
  if (!(p0 > 0)) return null;
  const last1h = pre.filter((k) => k[0]! >= obs - 3600), last15 = pre.filter((k) => k[0]! >= obs - 900);
  const before1h = pre.filter((k) => k[0]! + 300 <= obs - 3600), before15 = pre.filter((k) => k[0]! + 300 <= obs - 900);
  const vAll = pre.reduce((s, k) => s + k[5]!, 0), v1h = last1h.reduce((s, k) => s + k[5]!, 0);
  const lr = last1h.length >= 2 ? last1h.map((k) => Math.log(k[4]! / k[1]!)) : [];
  const age = (obs - created) / 3600;
  const ref1h = before1h.length ? before1h[before1h.length - 1]![4]! : pre[0]![1]!;
  const hi = Math.max(...pre.map((k) => k[2]!)), lo = Math.min(...pre.map((k) => k[3]!));
  const sd = (a: number[]) => { const mu = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - mu) ** 2, 0) / a.length); };   // numpy std: ddof 0
  void last15;
  const f: Record<string, number> = {
    age_h: age, quote_sol: quote === SOL ? 1 : 0,
    lfdv0: supply && supply * p0 > 0 ? Math.log10(supply * p0) : NaN,
    ret_all: pre[0]![1]! > 0 ? Math.log(p0 / pre[0]![1]!) : NaN,
    ret_1h: ref1h > 0 ? Math.log(p0 / ref1h) : NaN,
    ret_15m: before15.length && before15[before15.length - 1]![4]! > 0 ? Math.log(p0 / before15[before15.length - 1]![4]!) : 0,
    dd: hi > 0 ? Math.log(p0 / hi) : NaN, up: lo > 0 ? Math.log(p0 / lo) : NaN,
    lvol_all: Math.log1p(vAll), lvol_1h: Math.log1p(v1h), vol_share_1h: vAll > 0 ? v1h / vAll : NaN,
    act_1h: last1h.length / 12, act_all: pre.length / Math.max(1, age * 12), rv_1h: lr.length >= 2 ? sd(lr) : NaN,
    since_last_min: (obs - (pre[pre.length - 1]![0]! + 300)) / 60, max_candle_share: vAll > 0 ? Math.max(...pre.map((k) => k[5]!)) / vAll : NaN,
    green_share_1h: last1h.length ? last1h.filter((k) => k[4]! > k[1]!).length / last1h.length : NaN,
    hour: Math.floor(obs / 3600) % 24,
  };
  for (const d of dexes) f[`dex_${d}`] = dex === d || (d === "raydium" && dex === "raydium-clmm") ? 1 : 0;
  return f;
}

export interface DumpRisk { p: number; band: string; bandRate: number | null; ageHours: number; auc: number; drop: number; quiet?: { n: number } }
/** Dump risk for a Solana pool 1 to 30 hours old, from its live 5-minute candles. */
export async function dumpRisk(pool: { address: string; created: string | null; dex: string | null; quote: string | null; fdv: number | null; price: number | null }): Promise<DumpRisk | null> {
  const m = dumpModel(); if (!m || !pool.created) return null;
  const created = Date.parse(pool.created) / 1000, now = Math.floor(Date.now() / 1000);
  const age = (now - created) / 3600;
  if (age < 0.75 || age > 30) return null;
  const j = await cg<any>(`/onchain/networks/solana/pools/${pool.address}/ohlcv/minute`, { aggregate: 5, limit: 1000, currency: "usd", before_timestamp: now }, 120).catch(() => null);
  const c = ((j?.data?.attributes?.ohlcv_list ?? []) as number[][]).map((k) => k.map(Number)).sort((a, b) => a[0]! - b[0]!);
  const supply = pool.fdv && pool.price ? pool.fdv / pool.price : null;
  const f = dumpFeatures(c, created, now, supply, pool.dex ?? "", pool.quote, m.dexes);
  if (!f) return null;
  // traded before, nothing in the past hour: the model isn't for these, but how such pools fared is known (dump.py)
  if (f.act_1h === 0) return m.quiet ? { p: m.quiet.rate, band: "gone quiet", bandRate: m.quiet.rate, ageHours: age, auc: m.check.auc, drop: m.drop, quiet: { n: m.quiet.n } } : null;
  const p = sigmoid(raw(m, m.features.map((k) => (Number.isFinite(f[k]!) ? f[k]! : null))));
  const b = m.bands.find((x) => p >= x.from && p < x.to) ?? m.bands[m.bands.length - 1]!;
  return { p, band: b.band, bandRate: b.dumped_rate, ageHours: age, auc: m.check.auc, drop: m.drop };
}
