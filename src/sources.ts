// The two places the bot reads from: Tell's API (wallet, market and perp intelligence) and CoinGecko's Pro API (prices,
// tokens, pools, on-chain wallets, news). Both cached briefly in memory, so a tweet storm about one token costs one call.
// Keys come from the environment and are never logged.

const TELL_API = (process.env.TELL_API ?? "http://127.0.0.1:8790/api").replace(/\/+$/, "");
const CG = "https://pro-api.coingecko.com/api/v3";

const cache = new Map<string, { at: number; ttl: number; v: Promise<unknown> }>();
function memo<T>(key: string, ttlSec: number, f: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl * 1000) return hit.v as Promise<T>;
  const v = f();
  cache.set(key, { at: Date.now(), ttl: ttlSec, v });
  v.catch(() => cache.delete(key));   // failures aren't cached
  if (cache.size > 2000) for (const [k, e] of cache) if (Date.now() - e.at > e.ttl * 1000) cache.delete(k);
  return v;
}

export class NotFound extends Error {}

/** Tell's API. The preview token unlocks the full responses for this trusted internal client. */
export function tell<T>(path: string, ttlSec = 60): Promise<T> {
  return memo(`tell:${path}`, ttlSec, async () => {
    const token = process.env.INTEL_PREVIEW_TOKEN;
    const url = `${TELL_API}${path}${token ? `${path.includes("?") ? "&" : "?"}preview=${encodeURIComponent(token)}` : ""}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    if (r.status === 404) throw new NotFound(path);
    if (!r.ok) throw new Error(`tell ${path.split("?")[0]}: ${r.status}`);
    return (await r.json()) as T;
  });
}

let last = 0;
const GAP_MS = 110;   // stays well under the Analyst plan's rate limit
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** CoinGecko Pro API: paced, retried on 429/5xx. */
export function cg<T>(path: string, params: Record<string, string | number | undefined> = {}, ttlSec = 60): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
  const full = `${path}${qs.size ? `?${qs}` : ""}`;
  return memo(`cg:${full}`, ttlSec, async () => {
    const key = process.env.COINGECKO_API_KEY;
    if (!key) throw new Error("COINGECKO_API_KEY is not set");
    for (let attempt = 0; ; attempt++) {
      const wait = last + GAP_MS - Date.now();
      if (wait > 0) { last += GAP_MS; await sleep(wait); } else last = Date.now();
      let r: Response;
      try { r = await fetch(`${CG}${full}`, { headers: { "x-cg-pro-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(20_000) }); }
      catch (e) { if (attempt < 2) { await sleep(700 * 2 ** attempt); continue; } throw e; }
      if (r.ok) return (await r.json()) as T;
      if (r.status === 404) throw new NotFound(path);
      if ((r.status === 429 || r.status >= 500) && attempt < 3) { await sleep(1000 * 2 ** attempt); continue; }
      throw new Error(`coingecko ${path.split("/").slice(0, 3).join("/")}: ${r.status}`);
    }
  });
}

/** Polymarket's public event lookup: a link's slug to the condition ids of its markets. */
export function polymarketEvent(slug: string): Promise<{ title: string; markets: Array<{ conditionId: string; slug: string; question: string; volume: number }> } | null> {
  return memo(`pm-event:${slug}`, 600, async () => {
    const r = await fetch(`https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(slug)}`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    const [ev] = (await r.json()) as any[];
    if (!ev) {
      // a market slug rather than an event slug
      const m = await fetch(`https://gamma-api.polymarket.com/markets?slug=${encodeURIComponent(slug)}`, { signal: AbortSignal.timeout(10_000) });
      const [mk] = m.ok ? ((await m.json()) as any[]) : [];
      return mk ? { title: mk.question, markets: [{ conditionId: mk.conditionId, slug: mk.slug, question: mk.question, volume: Number(mk.volume ?? 0) }] } : null;
    }
    return { title: ev.title, markets: ((ev.markets ?? []) as any[]).map((m) => ({ conditionId: m.conditionId, slug: m.slug, question: m.question, volume: Number(m.volume ?? 0) })) };
  });
}

/** An image as a data URI (for the cards), or null. */
export function imageData(url: string | null | undefined): Promise<string | null> {
  if (!url || !/^https:\/\//.test(url)) return Promise.resolve(null);
  return memo(`img:${url}`, 3600, async () => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6_000) });
      const type = r.headers.get("content-type") ?? "";
      if (!r.ok || !/^image\/(png|jpe?g|gif|webp|svg)/.test(type)) return null;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 1_500_000) return null;
      return `data:${type.split(";")[0]};base64,${buf.toString("base64")}`;
    } catch { return null; }
  });
}
