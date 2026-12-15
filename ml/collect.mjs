// Training data for Tell Me's two models, all from CoinGecko's Pro API. Resumable: rerun and it skips what it has.
//   node --env-file=.env ml/collect.mjs coins     hourly prices for the top 500 coins, last 180 days
//   node --env-file=.env ml/collect.mjs pools     Solana pools created 38 to 206 hours ago (7 days) (megafilter,
//                                                                 which lists dead pools too, so there's no survivor bias),
//                                                                 then each pool's 5-minute candles for its first 49 hours
// Output: ml/data/*.jsonl (one JSON object per line). Paced under the 500/min plan limit.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const KEY = process.env.COINGECKO_API_KEY;
if (!KEY) throw new Error("COINGECKO_API_KEY is not set");
const OUT = new URL("./data/", import.meta.url).pathname;
import { mkdirSync } from "node:fs";
mkdirSync(OUT, { recursive: true });
const PER_MIN = Number(process.env.CG_PER_MIN ?? 440);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let next = 0, calls = 0;
async function cg(path) {
  for (let attempt = 0; ; attempt++) {
    const now = Date.now(); const at = Math.max(now, next); next = at + 60_000 / PER_MIN;
    if (at > now) await sleep(at - now);
    calls++;
    try {
      const r = await fetch(`https://pro-api.coingecko.com/api/v3${path}`, { headers: { "x-cg-pro-api-key": KEY }, signal: AbortSignal.timeout(30_000) });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
      if ((r.status === 429 || r.status >= 500 || r.status === 408) && attempt < 5) { await sleep(2000 * 2 ** attempt); continue; }
      throw new Error(`${r.status} ${path.split("?")[0]}`);
    } catch (e) { if (attempt < 5 && !String(e.message).startsWith("4")) { await sleep(2000 * 2 ** attempt); continue; } throw e; }
  }
}
const done = (file, key) => new Set(existsSync(OUT + file) ? readFileSync(OUT + file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)[key]) : []);
async function pool(items, n, f) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const x = items[i++]; try { await f(x); } catch (e) { console.error(`${String(x?.id ?? x?.address ?? x).slice(0, 20)}: ${e.message}`); } } })); }
const t0 = Date.now();
const progress = (label, k, n) => { if (k % 200 === 0 || k === n) console.log(`${label} ${k}/${n}  calls=${calls}  ${Math.round((Date.now() - t0) / 1000)}s`); };

async function coins() {
  const list = [];
  for (const page of [1, 2]) list.push(...(await cg(`/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}`)));
  const have = done("coins.jsonl", "id");
  const todo = list.filter((c) => !have.has(c.id));
  const now = Math.floor(Date.now() / 1000), D = 86400;
  let k = 0;
  await pool(todo, 6, async (c) => {
    const parts = [];
    for (const [from, to] of [[now - 180 * D, now - 90 * D], [now - 90 * D, now]]) parts.push(await cg(`/coins/${c.id}/market_chart/range?vs_currency=usd&from=${from}&to=${to}&interval=hourly`));
    const merge = (key) => parts.flatMap((p) => p?.[key] ?? []);
    appendFileSync(OUT + "coins.jsonl", JSON.stringify({ id: c.id, symbol: c.symbol, name: c.name, rank: c.market_cap_rank, prices: merge("prices"), volumes: merge("total_volumes"), mcaps: merge("market_caps") }) + "\n");
    progress("coins", ++k, todo.length);
  });
}

// per 1-hour creation window: how many pages (20 pools each) to take from each DEX
const DEXES = { pumpswap: 3, "meteora-damm-v2": 2, raydium: 1, "raydium-clmm": 1, "meteora": 1, orca: 1, "pump-fun": 1 };
async function pools() {
  const seen = done("pools.jsonl", "address");
  const windows = [];
  for (let h = 38; h < 206; h++) for (const [dex, pages] of Object.entries(DEXES)) windows.push({ h, dex, pages });
  const haveWin = done("pool_windows.jsonl", "key");
  let k = 0;
  await pool(windows.filter((w) => !haveWin.has(`${w.h}:${w.dex}`)), 6, async (w) => {
    for (let page = 1; page <= w.pages; page++) {
      const j = await cg(`/onchain/pools/megafilter?networks=solana&dexes=${w.dex}&pool_created_hour_min=${w.h}&pool_created_hour_max=${w.h + 1}&sort=pool_created_at_desc&page=${page}`);
      const rows = (j?.data ?? []).filter((d) => !seen.has(d.attributes.address));
      for (const d of rows) {
        seen.add(d.attributes.address);
        const a = d.attributes;
        appendFileSync(OUT + "pools.jsonl", JSON.stringify({ address: a.address, dex: w.dex, name: a.name, created: a.pool_created_at, base: d.relationships?.base_token?.data?.id,
          quote: d.relationships?.quote_token?.data?.id, fdv_now: a.fdv_usd, price_now: a.base_token_price_usd, reserve_now: a.reserve_in_usd }) + "\n");
      }
      if ((j?.data ?? []).length < 20) break;
    }
    appendFileSync(OUT + "pool_windows.jsonl", JSON.stringify({ key: `${w.h}:${w.dex}` }) + "\n");
    progress("windows", ++k, windows.length);
  });
  const all = readFileSync(OUT + "pools.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const haveC = done("candles.jsonl", "address");
  const todo = all.filter((p) => !haveC.has(p.address));
  console.log(`pools: ${all.length} listed, ${todo.length} need candles`);
  k = 0;
  await pool(todo, 8, async (p) => {
    const before = Math.min(Math.floor(Date.now() / 1000), Math.floor(Date.parse(p.created) / 1000) + 49 * 3600);
    const j = await cg(`/onchain/networks/solana/pools/${p.address}/ohlcv/minute?aggregate=5&limit=1000&currency=usd&before_timestamp=${before}`);
    const list = (j?.data?.attributes?.ohlcv_list ?? []).map((c) => c.map(Number)).sort((a, b) => a[0] - b[0]);
    appendFileSync(OUT + "candles.jsonl", JSON.stringify({ address: p.address, until: before, c: list }) + "\n");
    progress("candles", ++k, todo.length);
  });
}

const mode = process.argv[2];
if (mode === "coins") await coins();
else if (mode === "pools") await pools();
else { console.log("usage: collect.mjs coins|pools"); process.exit(1); }
console.log(`${mode}: done, ${calls} calls in ${Math.round((Date.now() - t0) / 1000)}s`);
