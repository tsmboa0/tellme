// Turns a resolved query into an Answer: the facts, Tell's read, a series for the chart and a link for the full page.
// Every channel (Telegram, Discord, X) formats the same Answer its own way (format.ts) and attaches the same card (card.ts).
import { ago, cents, pct, price, share, short, topPct, usd } from "./fmt.js";
import { cg, NotFound, polymarketEvent, tell } from "./sources.js";
import type { Query } from "./resolve.js";
import { dumpRisk, forecastRange, type DumpRisk, type RangeForecast } from "./models.js";

export type Tone = "up" | "down" | "accent" | "warn" | null;
export interface Stat { label: string; value: string; tone?: Tone }
export interface Row { label: string; value: string; sub?: string; tone?: Tone; bar?: number }
/** A model's answer, in the words every channel leads with. */
export interface Verdict {
  kind: "range" | "risk";
  level: "good" | "warn" | "bad" | "neutral";
  tag: string;          // the pill: "EXPECT A WILDER DAY", "VERY HIGH RISK"
  headline: string;     // "$51.43 – $58.48", "Likely dead or dumped by tomorrow"
  sub: string;          // one sentence
  proof: string;        // the held-out check behind it
  model: string;        // "Range model", "Dump-or-die model"
  range?: { lo: number; hi: number; price: number; loPct: number; hiPct: number; typicalPct: number };
  risk?: { p: number; band: string; bandRate: number | null };
}

export interface Answer {
  kind: "token" | "pool" | "wallet" | "market" | "perp" | "help" | "none";
  chip: string;                       // "TOKEN · SOLANA"
  title: string;
  subtitle?: string;
  image?: string | null;              // logo
  big?: { value: string; change?: string; tone?: Tone; caption?: string };
  stats: Stat[];                      // up to 6
  read?: string | null;               // Tell's one-sentence read: the point of asking
  lines?: string[];                   // more detail, for the channels with room for it
  list?: { title: string; rows: Row[] };
  series?: number[];
  seriesLabel?: string;
  forecast?: { lo: number; hi: number; label: string };   // the range model's band, drawn at the end of the chart
  model?: string;                                          // which Tell Me model spoke, shown on the card
  verdict?: Verdict;                                       // the model's answer: what every channel leads with
  link: string;
  linkLabel: string;
  sources: string[];
}

const WEB = (process.env.TELL_WEB ?? "https://tellanalytics.xyz").replace(/\/+$/, "");
const tone = (v: number | null | undefined): Tone => (v == null || !Number.isFinite(v) || v === 0 ? null : v > 0 ? "up" : "down");
const num = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const NET_NAMES: Record<string, string> = { solana: "Solana", eth: "Ethereum", base: "Base", polygon_pos: "Polygon", arbitrum: "Arbitrum", bsc: "BNB Chain", optimism: "Optimism", avax: "Avalanche" };
const netName = (n: string) => NET_NAMES[n] ?? n;

export async function lookup(q: Query): Promise<Answer> {
  try {
    switch (q.kind) {
      case "help": return help();
      case "coin": return await coin(q.id);
      case "pool": return await pool(q.network, q.address);
      case "address": return await address(q.chain, q.address, q.network);
      case "market": return await market(q.id);
      case "polymarket": return await polymarketLink(q.slug, q.market);
      case "perp": return await perp(q.symbol);
      case "symbol": return await symbol(q.symbol, q.strict);
      case "text": return await text(q.text);
    }
  } catch (e) {
    if (e instanceof NotFound) return none("I couldn't find that. Try a token ($BONK), a wallet or token address, a Polymarket link or a perp (SOL perp).");
    throw e;
  }
}

// ---------------------------------------------------------------- help / none
export function help(): Answer {
  return {
    kind: "help", chip: "TELL", title: "Ask Tell about anything on-chain",
    subtitle: "Send a token, wallet, pool, Polymarket link or perp",
    stats: [], link: WEB, linkLabel: "tellanalytics.xyz", sources: ["Tell", "CoinGecko"],
    lines: [
      "$BONK or bonk: price, liquidity, news and what traders are doing",
      "A Solana or EVM address: a wallet's holdings, PnL, track record and who funded it; a token mint; or a pool",
      "A Polymarket link or a question (\"fed rate cut\"): odds and where skilled money sits",
      "SOL perp: funding, open interest and who is close to liquidation",
    ],
  };
}
const none = (why: string): Answer => ({ kind: "none", chip: "TELL", title: "Nothing found", read: why, stats: [], link: WEB, linkLabel: "tellanalytics.xyz", sources: [] });

// ---------------------------------------------------------------- tokens
/** A CoinGecko-listed coin: market data, the 7-day chart, the latest news and (when Tell indexes one) its perp. */
async function coin(id: string, onchain?: { network: string; address: string }): Promise<Answer> {
  const [c, chart, news] = await Promise.all([
    cg<any>(`/coins/${encodeURIComponent(id)}`, { localization: "false", tickers: "false", community_data: "false", developer_data: "false", sparkline: "false" }, 60),
    cg<any>(`/coins/${encodeURIComponent(id)}/market_chart`, { vs_currency: "usd", days: 7 }, 300).catch(() => null),
    cg<any[]>("/news", { coin_id: id, per_page: 5 }, 600).catch(() => []),
  ]);
  const m = c.market_data ?? {};
  const sym = String(c.symbol ?? "").toUpperCase();
  const [p, fc] = await Promise.all([perpFor(sym), forecastRange(id, num(c.market_cap_rank), num(c.market_data?.current_price?.usd)).catch((e) => { console.error(`range ${id}: ${(e as Error).message}`); return null; })]);
  const px = num(m.current_price?.usd), ch24 = num(m.price_change_percentage_24h), ch7 = num(m.price_change_percentage_7d);
  const mcap = num(m.market_cap?.usd), vol = num(m.total_volume?.usd), fdv = num(m.fully_diluted_valuation?.usd);
  const athDist = num(m.ath_change_percentage?.usd);
  const stats: Stat[] = [
    { label: c.market_cap_rank ? `Market cap · #${c.market_cap_rank}` : "Market cap", value: usd(mcap) },
    { label: "24h volume", value: usd(vol) },
    { label: "7d", value: ch7 == null ? "n/a" : pct(ch7 / 100), tone: tone(ch7) },
  ];
  if (p) {
    stats.push({ label: `Perp funding (APR)`, value: p.funding?.apr != null ? pct(p.funding.apr) : "n/a", tone: p.funding?.apr > 0 ? "up" : p.funding?.apr < 0 ? "down" : null });
    stats.push({ label: "Perp open interest", value: usd(p.open_interest_est) });
    stats.push({ label: "Longs near liquidation", value: usd(p.near_liq?.long), tone: "warn" });
  } else {
    stats.push({ label: "Fully diluted", value: usd(fdv) });
    stats.push({ label: "From all-time high", value: athDist == null ? "n/a" : pct(athDist / 100, 0), tone: tone(athDist) });
    if (mcap && vol) stats.push({ label: "Volume / market cap", value: share(vol / mcap, vol / mcap < 0.1 ? 1 : 0) });
  }
  const headline = (news ?? []).find((n) => n?.title);
  const lines: string[] = [];
  if (headline) lines.push(`Latest news (${ago(headline.posted_at)}): ${headline.title} (${headline.source_name})`);
  if (p?.news?.summary && p.news.moments >= 10) {
    const s = p.news.summary;
    lines.push(`News clock: of ${p.news.moments} news moments, the price moved before the story ${s.price_first} times and after it ${s.story_first} times.`);
  }
  if (p?.read?.sentence) lines.push(`Perps: ${p.read.sentence}`);
  if (onchain) lines.push(`Contract on ${netName(onchain.network)}: ${onchain.address}`);
  let read = p?.read?.sentence && p.read.score >= 30 ? `Perps: ${stop(p.read.sentence)}` : tokenRead({ ch24, ch7, athDist, mcap, vol });
  const verdict = fc ? rangeVerdict(sym, fc) : undefined;
  if (verdict) { if (read) lines.unshift(read); read = `${verdict.headline}: ${verdict.sub}`; }
  const prices = fc?.series7d.length ? fc.series7d : ((chart?.prices ?? []) as [number, number][]).map((x) => x[1]);
  return {
    kind: "token", chip: onchain ? `TOKEN · ${netName(onchain.network).toUpperCase()}` : "TOKEN",
    title: `${c.name} (${sym})`, subtitle: c.categories?.slice(0, 2).join(" · ") || undefined, image: c.image?.large ?? null,
    big: { value: price(px), change: ch24 == null ? undefined : `${pct(ch24 / 100)} 24h`, tone: tone(ch24) },
    stats: stats.slice(0, 6), read, lines,
    series: thin(prices, 120), seriesLabel: fc ? "7 days · and the next 24h" : "7 days",
    forecast: fc ? { lo: fc.lo, hi: fc.hi, label: "80% range, next 24h" } : undefined, model: fc ? "Tell Me range model" : undefined, verdict,
    link: p ? `${WEB}/p/${p.market}` : `https://www.coingecko.com/en/coins/${id}`, linkLabel: p ? `${sym} perp on Tell` : "CoinGecko",
    sources: p ? ["CoinGecko", "Tell"] : ["CoinGecko"],
  };
}

/** The range model's verdict: tomorrow's 80% range, and whether that's a wilder or calmer day than this token's usual. */
function rangeVerdict(sym: string, fc: RangeForecast): Verdict {
  const ratio = fc.typical > 0 ? fc.move / fc.typical : 1;
  const [level, tag]: [Verdict["level"], string] = ratio >= 1.25 ? ["warn", "EXPECT A WILDER DAY"] : ratio <= 0.8 ? ["good", "EXPECT A CALMER DAY"] : ["neutral", "EXPECT A NORMAL DAY"];
  const loPct = fc.lo / fc.price - 1, hiPct = fc.hi / fc.price - 1, typicalPct = Math.expm1(fc.typical);
  return {
    kind: "range", level, tag, model: "Range model",
    headline: `${price(fc.lo)} – ${price(fc.hi)}`,
    sub: `80% chance ${sym} trades in this range 24h from now (${pct(loPct, 1)} to ${pct(hiPct, 1)}). A typical day lately: ±${share(typicalPct, 1)}.`,
    proof: `Held ${share(fc.coverage, 1)} of the time on ${fc.tested.toLocaleString("en-US")} forecasts it never saw`,
    range: { lo: fc.lo, hi: fc.hi, price: fc.price, loPct, hiPct, typicalPct },
  };
}

/** The dump-or-die model's verdict. Bands and their held-out rates come with the model (dump.py). */
function riskVerdict(r: DumpRisk): Verdict {
  const p = Math.round(r.p * 100);
  if (r.quiet) return {
    kind: "risk", level: "bad", tag: "GONE QUIET", model: "Dump-or-die model", headline: "No trades in the past hour",
    sub: `It traded earlier, then stopped. ${p}% of pools this young that went quiet were dead or ${share(1 - r.drop)}+ lower a day later.`,
    proof: `Measured on ${r.quiet.n.toLocaleString("en-US")} young pools that went quiet`,
    risk: { p: r.p, band: r.band, bandRate: r.bandRate },
  };
  const [level, headline]: [Verdict["level"], string] = r.p >= 0.85 ? ["bad", "Very likely dead or dumped by tomorrow"] : r.p >= 0.65 ? ["bad", "Likely dead or dumped by tomorrow"]
    : r.p >= 0.35 ? ["warn", "Could go either way by tomorrow"] : ["good", "Likely still trading tomorrow"];
  return {
    kind: "risk", level, tag: `${r.band.toUpperCase()} RISK`, model: "Dump-or-die model", headline,
    sub: `${p}% chance this pool has no trades, or trades ${share(1 - r.drop)}+ below today's price, 24 hours from now.`,
    proof: r.bandRate != null ? `${share(r.bandRate)} of held-out pools it rated ${r.band} were dead or dumped a day later` : `Tested on pools it never saw`,
    risk: { p: r.p, band: r.band, bandRate: r.bandRate },
  };
}
const poolRisk = (network: string, d: any) => network !== "solana" || !d?.attributes ? Promise.resolve(null) : dumpRisk({
  address: d.attributes.address, created: d.attributes.pool_created_at ?? null, dex: d.relationships?.dex?.data?.id ?? null,
  quote: d.relationships?.quote_token?.data?.id ?? null, fdv: num(d.attributes.fdv_usd), price: num(d.attributes.base_token_price_usd),
}).catch((e) => { console.error(`dump risk: ${(e as Error).message}`); return null; });

function tokenRead(x: { ch24: number | null; ch7: number | null; athDist: number | null; mcap: number | null; vol: number | null }): string {
  const parts: string[] = [];
  if (x.ch7 != null && Math.abs(x.ch7) >= 15) parts.push(`${x.ch7 > 0 ? "Up" : "Down"} ${Math.abs(x.ch7).toFixed(0)}% this week`);
  else if (x.ch24 != null) parts.push(Math.abs(x.ch24) < 0.05 ? "Flat today" : `${x.ch24 >= 0 ? "Up" : "Down"} ${Math.abs(x.ch24).toFixed(1)}% today`);
  if (x.mcap && x.vol) {
    const t = x.vol / x.mcap;
    parts.push(t >= 0.5 ? `heavy trading: a day's volume is ${share(t)} of its market cap` : t <= 0.02 ? `quiet trading: a day's volume is ${share(t, 1)} of its market cap` : `a day's volume is ${share(t)} of its market cap`);
  }
  if (x.athDist != null && x.athDist <= -80) parts.push(`still ${Math.abs(x.athDist).toFixed(0)}% below its all-time high`);
  return parts.length ? `${parts.join(", ")}.` : "";
}

/** A token by contract address: CoinGecko's on-chain data, upgraded to the coin page when CoinGecko lists it. */
async function onchainToken(network: string, address: string): Promise<Answer> {
  const [t, info] = await Promise.all([
    cg<any>(`/onchain/networks/${network}/tokens/${address}`, { include: "top_pools" }, 60),
    cg<any>(`/onchain/networks/${network}/tokens/${address}/info`, {}, 600).catch(() => null),
  ]);
  const a = t.data?.attributes ?? {};
  if (a.coingecko_coin_id) {
    const ans = await coin(a.coingecko_coin_id, { network, address }).catch(() => null);
    if (ans) {
      const holders = num(info?.data?.attributes?.holders?.count);
      if (holders) ans.lines = [...(ans.lines ?? []), `Holders on ${netName(network)}: ${holders.toLocaleString("en-US")}`];
      return ans;
    }
  }
  const pools = ((t.included ?? []) as any[]).filter((x) => x.type === "pool");
  const top = pools[0]?.attributes;
  const ch24 = num(top?.price_change_percentage?.h24);
  const tx = top?.transactions?.h24;
  const [ohlcv, risk] = await Promise.all([
    top ? cg<any>(`/onchain/networks/${network}/pools/${top.address}/ohlcv/hour`, { limit: 72 }, 300).catch(() => null) : null,
    poolRisk(network, pools[0]),
  ]);
  const ia = info?.data?.attributes ?? {};
  const holders = num(ia.holders?.count), top10 = num(ia.holders?.distribution_percentage?.top_10);
  const liq = num(a.total_reserve_in_usd), vol = num(a.volume_usd?.h24), mc = num(a.market_cap_usd) ?? num(a.fdv_usd);
  const stats: Stat[] = [
    { label: "Liquidity", value: usd(liq) },
    { label: "24h volume", value: usd(vol) },
    { label: num(a.market_cap_usd) ? "Market cap" : "Fully diluted", value: usd(mc) },
    { label: "Buys / sells 24h", value: tx ? `${Number(tx.buys).toLocaleString("en-US")} / ${Number(tx.sells).toLocaleString("en-US")}` : "n/a", tone: tx ? tone(tx.buys - tx.sells) : null },
  ];
  if (holders) stats.push({ label: "Holders", value: holders.toLocaleString("en-US") });
  if (top10 != null) stats.push({ label: "Top 10 hold", value: `${Number(top10).toFixed(0)}%`, tone: top10 >= 50 ? "warn" : null });
  const reads: string[] = [];
  if (tx && tx.buys + tx.sells >= 20) reads.push(tx.buys >= tx.sells ? `Buyers outnumber sellers ${(tx.buys / Math.max(1, tx.sells)).toFixed(1)} to 1 today` : `Sellers outnumber buyers ${(tx.sells / Math.max(1, tx.buys)).toFixed(1)} to 1 today`);
  if (liq != null && liq < 50_000) reads.push(`thin liquidity (${usd(liq)}), so prices move easily`);
  if (top10 != null && top10 >= 50) reads.push(`the top 10 holders own ${Number(top10).toFixed(0)}%`);
  if (ia.gt_score != null) reads.push(`GeckoTerminal trust score ${Number(ia.gt_score).toFixed(0)}/100`);
  const series = ((ohlcv?.data?.attributes?.ohlcv_list ?? []) as number[][]).map((x) => x[4]!).reverse();
  return {
    kind: "token", chip: `TOKEN · ${netName(network).toUpperCase()}`, title: `${a.name ?? "Unknown token"} (${String(a.symbol ?? "?").toUpperCase()})`,
    subtitle: `${short(address)} · not listed on CoinGecko`, image: a.image_url && a.image_url !== "missing.png" ? a.image_url : null,
    big: { value: price(num(a.price_usd)), change: ch24 == null ? undefined : `${pct(ch24 / 100)} 24h`, tone: tone(ch24) },
    stats: stats.slice(0, 6), read: risk ? `${riskVerdict(risk).headline}: ${riskVerdict(risk).sub}` : reads.length ? `${capital(reads.join(", "))}.` : null,
    model: risk ? "Tell Me dump-or-die model" : undefined, verdict: risk ? riskVerdict(risk) : undefined,
    lines: [...(risk && reads.length ? [`${capital(reads.join(", "))}.`] : []), ...(top ? [`Main pool: ${top.name} (${usd(num(top.reserve_in_usd))} liquidity)`] : [])],
    series, seriesLabel: "3 days, hourly",
    link: `https://www.geckoterminal.com/${network}/tokens/${address}`, linkLabel: "GeckoTerminal", sources: ["CoinGecko"],
  };
}

async function pool(network: string, address: string): Promise<Answer> {
  const [p, ohlcv] = await Promise.all([
    cg<any>(`/onchain/networks/${network}/pools/${address}`, { include: "dex,base_token" }, 60),
    cg<any>(`/onchain/networks/${network}/pools/${address}/ohlcv/hour`, { limit: 72 }, 300).catch(() => null),
  ]);
  const risk = await poolRisk(network, p.data);
  const a = p.data?.attributes ?? {};
  const inc = (type: string) => ((p.included ?? []) as any[]).find((x) => x.type === type)?.attributes;
  const dex = inc("dex")?.name, base = inc("token");
  const tx = a.transactions?.h24, ch24 = num(a.price_change_percentage?.h24), ch1 = num(a.price_change_percentage?.h1);
  const liq = num(a.reserve_in_usd), vol = num(a.volume_usd?.h24);
  const created = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
  const stats: Stat[] = [
    { label: "Liquidity", value: usd(liq) },
    { label: "24h volume", value: usd(vol) },
    { label: "1h", value: ch1 == null ? "n/a" : pct(ch1 / 100), tone: tone(ch1) },
    { label: "Buys / sells 24h", value: tx ? `${Number(tx.buys).toLocaleString("en-US")} / ${Number(tx.sells).toLocaleString("en-US")}` : "n/a", tone: tx ? tone(tx.buys - tx.sells) : null },
    { label: "Traders 24h", value: tx?.buyers != null ? `${(tx.buyers + tx.sellers).toLocaleString("en-US")}` : "n/a" },
    { label: "Pool age", value: created ? ago(created).replace(" ago", "") : "n/a" },
  ];
  const reads: string[] = [];
  if (liq && vol) reads.push(vol / liq >= 3 ? `Very busy: a day's volume is ${(vol / liq).toFixed(1)}× its liquidity` : `A day's volume is ${(vol / liq).toFixed(1)}× its liquidity`);
  if (tx && tx.buys + tx.sells >= 20) reads.push(tx.buys >= tx.sells ? `buyers outnumber sellers ${(tx.buys / Math.max(1, tx.sells)).toFixed(1)} to 1` : `sellers outnumber buyers ${(tx.sells / Math.max(1, tx.buys)).toFixed(1)} to 1`);
  if (created && Date.now() - created < 3 * 86400_000) reads.push("the pool is under 3 days old");
  const series = ((ohlcv?.data?.attributes?.ohlcv_list ?? []) as number[][]).map((x) => x[4]!).reverse();
  return {
    kind: "pool", chip: `POOL · ${netName(network).toUpperCase()}${dex ? ` · ${String(dex).toUpperCase()}` : ""}`, title: a.name ?? "Pool",
    subtitle: short(address), image: base?.image_url && base.image_url !== "missing.png" ? base.image_url : null,
    big: { value: price(num(a.base_token_price_usd)), change: ch24 == null ? undefined : `${pct(ch24 / 100)} 24h`, tone: tone(ch24), caption: base?.symbol ? `${base.symbol} price` : undefined },
    stats, read: risk ? `${riskVerdict(risk).headline}: ${riskVerdict(risk).sub}` : reads.length ? `${capital(reads.join(", "))}.` : null,
    model: risk ? "Tell Me dump-or-die model" : undefined, verdict: risk ? riskVerdict(risk) : undefined,
    lines: risk && reads.length ? [`${capital(reads.join(", "))}.`] : [],
    series, seriesLabel: "3 days, hourly",
    link: `https://www.geckoterminal.com/${network}/pools/${address}`, linkLabel: "GeckoTerminal", sources: ["CoinGecko"],
  };
}

// ---------------------------------------------------------------- addresses
/** A bare address: a pool, a token or a wallet. CoinGecko's pool search tells pools and tokens apart; the rest are wallets. */
async function address(chain: "solana" | "evm", addr: string, network?: string): Promise<Answer> {
  const res = await cg<any>("/onchain/search/pools", { query: addr, network: network ?? (chain === "solana" ? "solana" : undefined) }, 600).catch(() => null);
  const pools = (res?.data ?? []) as any[];
  const same = (a: string | undefined) => !!a && (chain === "evm" ? a.toLowerCase() === addr.toLowerCase() : a === addr);
  const asPool = pools.find((p) => same(p.attributes?.address));
  if (asPool) return pool(String(asPool.id).slice(0, String(asPool.id).lastIndexOf("_")), asPool.attributes.address);
  for (const p of pools) {
    for (const side of ["base_token", "quote_token"]) {
      const id = String(p.relationships?.[side]?.data?.id ?? "");
      const cut = id.lastIndexOf("_");
      if (cut > 0 && same(id.slice(cut + 1))) return onchainToken(id.slice(0, cut), id.slice(cut + 1));
    }
  }
  return wallet(chain, addr);
}

const SPAM_OK = (t: any) => Number(t.value_usd) >= 1 && (t.token_type === "native" || t.coingecko_coin_id || Number(t.total_reserve_in_usd ?? 0) >= 25_000);

async function wallet(chain: "solana" | "evm", addr: string): Promise<Answer> {
  const w = await tell<any>(`/intel/wallet/${addr}`, 120).catch(() => null);
  const onPolymarket = chain === "evm" && (w?.activity?.markets ?? 0) > 0;
  // holdings: Tell's endpoint for Solana and Polymarket wallets (it knows what Polymarket credits mean), CoinGecko's
  // multi-chain balances for any other EVM wallet
  const holdings = chain === "solana" || onPolymarket
    ? await tell<any>(`/intel/wallet-holdings/${addr}`, 600).catch(() => null)
    : await cg<any>(`/onchain/wallets/${addr}/balances`, { networks: "eth,base,arbitrum,polygon_pos,bsc" }, 600).then((r) => {
      const b = r?.data?.attributes ?? {};
      const tokens = ((b.balances ?? []) as any[]).filter(SPAM_OK).map((t) => ({ symbol: t.symbol, value: Number(t.value_usd), network: t.network, change_24h: num(t.h24_price_change_percentage) }))
        .sort((x, y) => y.value - x.value);
      return { total_usd: tokens.reduce((s, t) => s + t.value, 0), tokens, networks: b.networks ?? [] };
    }).catch(() => null);
  const tokens = ((holdings?.tokens ?? []) as any[]);
  const total = num(holdings?.total_usd) ?? 0;
  const act = w?.activity ?? {}, rd = w?.read ?? {};
  const perps = ((w?.perps ?? []) as any[]);
  const perpPnl = perps.reduce((s, p) => s + Number(p.pnl ?? 0), 0), perpVol = perps.reduce((s, p) => s + Number(p.volume ?? 0), 0);
  const funder = w?.trail?.funders?.find((f: any) => f.kind !== "service") ?? w?.trail?.funders?.[0];
  const stats: Stat[] = [];
  if (holdings?.pnl) stats.push({ label: "Token PnL (realised)", value: usd(num(holdings.pnl.realized), { sign: true }), tone: tone(num(holdings.pnl.realized)) });
  if (act.markets > 0) stats.push({ label: "Prediction-market PnL", value: usd(num(w.pnl?.total), { sign: true }), tone: tone(num(w.pnl?.total)) });
  if (act.markets > 0) stats.push({ label: "Markets traded", value: String(act.markets) });
  if (rd.skill_pct != null) stats.push({ label: "Skill", value: topPct(rd.skill_pct)!, tone: rd.skill_pct >= 0.9 ? "accent" : null });
  if (perps.length) stats.push({ label: "Perps PnL", value: usd(perpPnl, { sign: true }), tone: tone(perpPnl) });
  if (perps.length) stats.push({ label: "Perps volume", value: usd(perpVol) });
  if (holdings?.recent_usd) stats.push({ label: "Received, last 7 days", value: usd(num(holdings.recent_usd)) });
  if (num(holdings?.credited?.usd)) stats.push({ label: "Credited by Polymarket (7d)", value: usd(num(holdings.credited.usd)) });
  if (funder) stats.push({ label: "First funded by", value: funder.name ?? (funder.kind === "service" ? "an exchange or bridge" : short(funder.address ?? "")) });
  if (!stats.length) stats.push({ label: "Tokens worth $1+", value: String(tokens.length) });
  const lines: string[] = [];
  if (act.markets > 0 && rd.sentence) lines.push(`Prediction markets: ${rd.sentence}`);
  for (const p of perps.slice(0, 2)) lines.push(`${p.market} on ${p.venue}: ${usd(p.pnl, { sign: true })} over ${p.trades} trades${p.liquidations ? `, ${p.liquidations} liquidations` : ""}`);
  const topPnl = ((holdings?.pnl?.top ?? []) as any[])[0];
  if (topPnl) lines.push(`Best token trade: ${topPnl.symbol} (${usd(num(topPnl.realized), { sign: true })} realised)`);
  if (w?.trail?.siblings?.length) lines.push(`Its funder also funded ${w.trail.siblings.length} other wallet${w.trail.siblings.length === 1 ? "" : "s"}${w.trail.siblings.some((s: any) => s.linked) ? ", some of which trade together" : ""}.`);
  if (w?.signals?.length) lines.push(`Spotted by Tell's signals ${w.signals.length} time${w.signals.length === 1 ? "" : "s"}.`);
  const read = walletRead({ total, tokens, act, rd, w, perps, perpPnl, holdings, onPolymarket });
  const series = ((w?.pnl_series ?? []) as any[]).map((x) => Number(x.cum ?? x.pnl ?? x.v ?? 0));
  const rows = tokens.slice(0, 5).map((t) => ({ label: String(t.symbol).toUpperCase(), value: usd(t.value), sub: t.network ? netName(t.network) : undefined, bar: total ? t.value / total : 0 }));
  return {
    kind: "wallet", chip: `WALLET · ${chain === "solana" ? "SOLANA" : onPolymarket ? "POLYGON · POLYMARKET" : "EVM"}`,
    title: w?.label ?? w?.entity?.name ?? short(addr), subtitle: addr,
    big: walletBig({ total, act, w, perps, perpPnl, holdings }),
    stats: stats.slice(0, 6), read, lines,
    list: rows.length ? { title: "Biggest holdings", rows } : undefined,
    series: series.length >= 5 ? series : undefined, seriesLabel: "Prediction-market PnL",
    link: `${WEB}/w/${addr}`, linkLabel: "Full wallet on Tell", sources: ["CoinGecko", "Tell"],
  };
}

/** The wallet's headline number: holdings when it holds something, else the PnL it's known for. */
function walletBig(x: { total: number; act: any; w: any; perps: any[]; perpPnl: number; holdings: any }): Answer["big"] {
  if (x.act.markets > 0 && x.total < 1000) { const v = num(x.w?.pnl?.total); return { value: usd(v, { sign: true }), tone: tone(v), caption: "Prediction-market PnL" }; }
  if (x.total >= 1) return { value: usd(x.total), caption: "Token holdings (CoinGecko)" };
  if (x.perps.length) return { value: usd(x.perpPnl, { sign: true }), tone: tone(x.perpPnl), caption: "Perps PnL" };
  const r = num(x.holdings?.pnl?.realized);
  if (r) return { value: usd(r, { sign: true }), tone: tone(r), caption: "Token trading PnL (CoinGecko)" };
  return { value: "$0", caption: "Token holdings (CoinGecko)" };
}

function walletRead(x: { total: number; tokens: any[]; act: any; rd: any; w: any; perps: any[]; perpPnl: number; holdings: any; onPolymarket: boolean }): string {
  const parts: string[] = [];
  if (x.rd.skill_pct != null && x.rd.scored_markets >= 5) parts.push(`A ${topPct(x.rd.skill_pct)} prediction-market trader over ${x.rd.scored_markets} resolved markets${num(x.w?.pnl?.total) ? ` (${usd(num(x.w.pnl.total), { sign: true })})` : ""}`);
  else if (x.act.markets > 0) parts.push(`Has traded ${x.act.markets} prediction markets`);
  if (x.perps.length) parts.push(`${x.perpPnl >= 0 ? "up" : "down"} ${usd(Math.abs(x.perpPnl))} on perps`);
  const realized = num(x.holdings?.pnl?.realized);
  if (realized != null && Math.abs(realized) >= 1000) parts.push(`${realized >= 0 ? "up" : "down"} ${usd(Math.abs(realized))} trading tokens`);
  if (x.tokens[0] && x.total > 0) parts.push(`${share(x.tokens[0].value / x.total)} of its ${usd(x.total)} is in ${String(x.tokens[0].symbol).toUpperCase()}`);
  if (!parts.length) return x.total > 0 ? `Holds ${usd(x.total)} across ${x.tokens.length} token${x.tokens.length === 1 ? "" : "s"}.` : "No tokens worth $1 or more, and no trading history Tell can see.";
  return `${capital(parts.join(", "))}.`;
}

// ---------------------------------------------------------------- prediction markets
async function market(id: string): Promise<Answer> {
  const m = await tell<any>(`/intel/market/${encodeURIComponent(id)}`, 120);
  const ev = m.event ?? {};
  const outs = ((m.outcomes ?? []) as any[]);
  const focus = outs.find((o) => o.id === m.focus) ?? outs[0];
  const multi = !!ev.multi && outs.length > 1;
  const fair = String(id).startsWith("updown:") ? await tell<any>(`/intel/fair/${encodeURIComponent(id)}`, 10).catch(() => null) : null;
  const ch = num(focus?.change_24h);
  const stats: Stat[] = [
    { label: "Volume", value: usd(num(ev.volume)) },
    { label: "24h volume", value: usd(num(ev.volume_24h)) },
    { label: "Skilled wallets in it", value: String(m.tiles?.skilled_wallets ?? "n/a"), tone: "accent" },
    { label: "Signals, 14 days", value: String(m.tiles?.signals_14d ?? 0), tone: m.tiles?.signals_14d ? "accent" : null },
    { label: "New-wallet money (7d)", value: usd(num(m.tiles?.fresh_7d)) },
    { label: ev.status === "open" ? "Ends" : "Status", value: ev.status === "open" && ev.ends_at ? new Date(ev.ends_at).toUTCString().slice(5, 16) : String(ev.status ?? "n/a") },
  ];
  const r = focus?.read;
  const skilled = r?.components?.find((c: any) => c.key === "skilled")?.evidence;
  const lines: string[] = [];
  if (skilled) lines.push(`Skilled money: ${skilled}`);
  for (const c of (r?.components ?? []) as any[]) if (c.key !== "skilled" && c.strength > 0) lines.push(`${c.label}: ${c.evidence}`);
  if (fair?.fair_up != null) lines.push(`Fair value from the live ${fair.asset} price: ${cents(fair.fair_up)} for Up${fair.market_up != null ? ` vs ${cents(fair.market_up)} on the market` : ""}.`);
  const latest = m.news?.latest?.[0] ?? m.news?.items?.[0];
  if (latest?.title) lines.push(`Latest news (${ago(latest.t)}): ${latest.title}`);
  if (m.bubbles?.caption) lines.push(m.bubbles.caption);
  const rows = multi ? outs.slice().sort((a, b) => Number(b.price ?? 0) - Number(a.price ?? 0)).slice(0, 5)
    .map((o) => ({ label: o.name ?? o.question, value: cents(o.price), sub: Math.abs(o.change_24h ?? 0) >= 0.0005 ? `${o.change_24h > 0 ? "+" : "−"}${cents(Math.abs(o.change_24h))} 24h` : undefined, tone: tone(o.change_24h), bar: Number(o.price ?? 0) })) : [];
  const series = ((m.price ?? []) as any[]).map((x) => Number(x.p)).filter(Number.isFinite);
  return {
    kind: "market", chip: `MARKET · ${String(ev.venue ?? "polymarket").toUpperCase()}${ev.category ? ` · ${String(ev.category).toUpperCase()}` : ""}`,
    title: ev.title ?? focus?.question ?? "Market", subtitle: multi ? `${focus?.name ?? ""}: ${focus?.question ?? ""}`.trim() : undefined,
    image: ev.image ?? focus?.image ?? null,
    big: { value: cents(focus?.price), change: ch && Math.abs(ch) >= 0.0005 ? `${ch > 0 ? "+" : "−"}${cents(Math.abs(ch))} 24h` : undefined, tone: tone(ch), caption: multi ? `${focus?.name} · YES` : "YES" },
    stats, read: r?.sentence ? stop(r.sentence) : null, lines,
    list: rows.length ? { title: "Leading outcomes", rows } : undefined,
    series: thin(series.slice(-400), 120), seriesLabel: multi ? `${focus?.name} price` : "YES price",
    link: `${WEB}/m/${/^[\w:.-]+$/.test(id) ? id : encodeURIComponent(id)}`, linkLabel: "Full market on Tell", sources: ["Tell", "Polymarket"],
  };
}

async function polymarketLink(slug: string, marketSlug?: string): Promise<Answer> {
  const ev = await polymarketEvent(slug);
  if (!ev?.markets.length) return none("I couldn't find that Polymarket event.");
  const pick = (marketSlug && ev.markets.find((m) => m.slug === marketSlug)) || ev.markets.slice().sort((a, b) => b.volume - a.volume)[0]!;
  return market(`pm:${pick.conditionId.toLowerCase()}`).catch((e) => {
    if (e instanceof NotFound) return none("Tell doesn't track that market yet (it follows Polymarket markets with real volume).");
    throw e;
  });
}

// ---------------------------------------------------------------- perps
const perpFor = async (sym: string): Promise<any | null> => {
  if (!sym || sym.length > 12) return null;
  return tell<any>(`/intel/perp/${encodeURIComponent(`${sym}-PERP`)}`, 60).then((p) => (p?.price ? p : null)).catch(() => null);
};

async function perp(sym: string): Promise<Answer> {
  const p = await perpFor(sym);
  if (!p) return symbol(sym, true);   // no perp on the venues Tell indexes: answer about the token instead
  const ch = num(p.change_24h);
  const casc = p.cascade;
  const stats: Stat[] = [
    { label: "24h volume", value: usd(num(p.vol_24h)) },
    { label: "Open interest (est.)", value: usd(num(p.open_interest_est)) },
    { label: `Funding APR${p.funding?.venue ? ` · ${p.funding.venue}` : ""}`, value: p.funding?.apr != null ? pct(p.funding.apr) : "n/a", tone: tone(num(p.funding?.apr)) },
    { label: "Liquidated, 24h", value: usd(num(p.liq_24h)), tone: "warn" },
    { label: "Longs / shorts near liq.", value: `${usd(num(p.near_liq?.long))} / ${usd(num(p.near_liq?.short))}` },
    { label: "Cascade risk", value: casc ? `${String(casc.level)}${casc.vs_normal ? ` (${Number(casc.vs_normal).toFixed(1)}×)` : ""}` : "n/a", tone: casc && casc.level !== "normal" ? "warn" : null },
  ];
  const lines: string[] = [];
  for (const c of (p.read?.components ?? []) as any[]) if (c.evidence && !String(p.read?.sentence ?? "").startsWith(c.evidence)) lines.push(`${c.label}: ${c.evidence}`);
  const risky = (p.at_risk ?? [])[0];
  if (risky) lines.push(`Closest to liquidation: a ${usd(risky.size)} ${risky.side} at ${Number(risky.leverage).toFixed(1)}× liquidates at ${price(risky.liq_price)} (${share(risky.liq_distance, 1)} away).`);
  const pm = (p.postmortems ?? [])[0];
  if (pm?.sentence) lines.push(`Last big move (${pm.day}): ${pm.sentence}`);
  const latest = p.news?.latest?.[0];
  if (latest?.title) lines.push(`Latest news (${ago(latest.t)}): ${latest.title}`);
  const series = ((p.price_series ?? []) as any[]).map((x) => Number(x.p)).filter(Number.isFinite);
  return {
    kind: "perp", chip: `PERP · ${((p.venues ?? []) as string[]).join(" · ").toUpperCase()}`, title: p.market,
    subtitle: `${Number(p.traders_24h ?? 0).toLocaleString("en-US")} traders in 24h`,
    big: { value: price(num(p.price)), change: ch == null ? undefined : `${pct(ch)} 24h`, tone: tone(ch) },
    stats, read: p.read?.sentence ? stop(p.read.sentence) : null, lines,
    series: thin(series.slice(-168), 120), seriesLabel: "7 days, hourly",
    link: `${WEB}/p/${p.market}`, linkLabel: "Full perp on Tell", sources: ["Tell", "CoinGecko"],
  };
}

// ---------------------------------------------------------------- words
/** "$BONK" or "bonk": the best-ranked CoinGecko coin with that ticker or name; a lone word that isn't a coin searches markets. */
async function symbol(sym: string, strict: boolean): Promise<Answer> {
  const r = await cg<any>("/search", { query: sym }, 3600);
  const coins = ((r?.coins ?? []) as any[]);
  const exact = coins.filter((c) => String(c.symbol).toUpperCase() === sym || String(c.name).toUpperCase() === sym || String(c.id).toUpperCase() === sym)
    .sort((a, b) => (a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9));
  if (exact[0]) return coin(exact[0].id);
  if (!strict) {
    const t = await text(sym.toLowerCase(), false);
    if (t.kind !== "none") return t;
  }
  if (coins[0]) return coin(coins[0].id);
  return none(`No token called ${sym} on CoinGecko.`);
}

/** Free text: Tell's market search (and perps), then CoinGecko's coin search. */
async function text(q: string, coins = true): Promise<Answer> {
  const s = await tell<any>(`/intel/search?q=${encodeURIComponent(q)}`, 120).catch(() => null);
  if (s?.perps_first && s.perps?.[0]) return perp(String(s.perps[0].market).replace(/-PERP$/, ""));
  const m = (s?.markets ?? [])[0];
  if (m) return market(m.focus ?? m.id);
  if (coins) {
    const r = await cg<any>("/search", { query: q }, 3600).catch(() => null);
    if (r?.coins?.[0]) return coin(r.coins[0].id);
  }
  return none(`Nothing matched "${q}". Try a token ($BONK), an address, a Polymarket link or a perp (SOL perp).`);
}

// ---------------------------------------------------------------- helpers
const stop = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
function thin(xs: number[], n: number): number[] {
  if (xs.length <= n) return xs;
  const step = xs.length / n;
  return Array.from({ length: n }, (_, i) => xs[Math.min(xs.length - 1, Math.round(i * step))]!).concat(xs[xs.length - 1]!);
}
