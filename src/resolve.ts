// Works out what someone asked about, from the text alone (no network): a link, an address, a perp, a ticker or words.
// Addresses stay ambiguous here (a Solana or EVM address can be a wallet, a token or a pool); lookup.ts settles that
// with CoinGecko's on-chain search.

export type Query =
  | { kind: "address"; chain: "solana" | "evm"; address: string; network?: string }
  | { kind: "pool"; network: string; address: string }
  | { kind: "coin"; id: string }                       // a CoinGecko coin id (from a coingecko.com link)
  | { kind: "polymarket"; slug: string; market?: string }
  | { kind: "market"; id: string }                     // a Tell market id ("pm:0x…", World ids)
  | { kind: "perp"; symbol: string }                   // "SOL" for SOL-PERP
  | { kind: "symbol"; symbol: string; strict: boolean }// "$BONK" (strict) or a lone word like "bonk"
  | { kind: "text"; text: string }
  | { kind: "help" };

export const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/;

// dexscreener / geckoterminal chain names -> CoinGecko on-chain network ids
const NETWORKS: Record<string, string> = {
  solana: "solana", ethereum: "eth", eth: "eth", base: "base", polygon: "polygon_pos", polygon_pos: "polygon_pos",
  arbitrum: "arbitrum", bsc: "bsc", optimism: "optimism", avalanche: "avax", avax: "avax",
};

/** Strip bot mentions, commands and filler ("/tell", "@TellBot", "lookup", "check") from a message. */
export function clean(raw: string): string {
  return raw
    .replace(/https?:\/\/t\.co\/\S+/g, " ")              // X's own link wrappers
    .replace(/(^|\s)@[A-Za-z0-9_]{2,32}\b/g, " ")         // @mentions (the bot, other people in a reply chain)
    .replace(/^\s*\/[a-z_]+(@[A-Za-z0-9_]+)?\b/i, " ")   // /tell, /lookup@TellBot
    .replace(/^\s*(look\s*up|lookup|check|scan|show( me)?|what about|info( on)?|analy[sz]e)\b[:\s]*/i, " ")
    .replace(/\s+/g, " ").trim();
}

export function resolve(raw: string): Query {
  const s = clean(raw);
  if (!s || /^(help|start|hi|hello|hey|\?)$/i.test(s)) return { kind: "help" };

  // links first: they say exactly what they point at
  const url = s.match(/https?:\/\/[^\s]+/)?.[0];
  if (url) {
    const q = fromUrl(url);
    if (q) return q;
  }
  // a bare address anywhere in the message
  const words = s.split(/\s+/);
  const evm = words.find((w) => EVM_ADDR.test(w));
  if (evm) return { kind: "address", chain: "evm", address: evm.toLowerCase() };
  const sol = words.find((w) => SOL_ADDR.test(w) && /\d/.test(w) && /[a-z]/.test(w) && /[A-Z]/.test(w));
  if (sol) return { kind: "address", chain: "solana", address: sol };

  // perps: "SOL-PERP", "sol perp", "btc perps"
  const perp = s.match(/^\$?([A-Za-z0-9]{2,12})[\s-]*perps?$/i) ?? s.match(/^perps?\s+\$?([A-Za-z0-9]{2,12})$/i);
  if (perp) return { kind: "perp", symbol: perp[1]!.toUpperCase() };

  // "$BONK" (alone or leading) is a ticker
  const cash = s.match(/^\$([A-Za-z][A-Za-z0-9]{0,14})\b/);
  if (cash) return { kind: "symbol", symbol: cash[1]!.toUpperCase(), strict: true };
  // one word: a ticker or a coin name ("bonk", "ethereum", "jup")
  if (words.length === 1 && /^[A-Za-z][A-Za-z0-9.-]{1,24}$/.test(s)) return { kind: "symbol", symbol: s.toUpperCase(), strict: false };
  return { kind: "text", text: s.slice(0, 120) };
}

function fromUrl(u: string): Query | null {
  let url: URL;
  try { url = new URL(u.replace(/[).,]+$/, "")); } catch { return null; }
  const host = url.hostname.replace(/^www\./, "");
  const p = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (host.endsWith("polymarket.com")) {
    const i = p.findIndex((x) => x === "event" || x === "market");
    if (i >= 0 && p[i + 1]) return { kind: "polymarket", slug: p[i + 1]!, market: p[i + 2] };
  }
  if (host === "tellanalytics.xyz" || host.endsWith(".tellanalytics.xyz")) {
    const [a, b] = [p[0], p[1]];
    if ((a === "m" || a === "markets") && b) return { kind: "market", id: b };
    if (a === "p" && b) return { kind: "perp", symbol: b.toUpperCase().replace(/-PERP$/, "") };
    if ((a === "w" || a === "wallets") && b) return EVM_ADDR.test(b) ? { kind: "address", chain: "evm", address: b.toLowerCase() } : { kind: "address", chain: "solana", address: b };
  }
  if (host === "coingecko.com" && p.includes("coins")) {
    const id = p[p.indexOf("coins") + 1];
    if (id) return { kind: "coin", id };
  }
  if (host === "geckoterminal.com" && p.length >= 3 && p[1] === "pools") return { kind: "pool", network: NETWORKS[p[0]!] ?? p[0]!, address: p[2]! };
  if (host === "dexscreener.com" && p.length >= 2) {
    const net = NETWORKS[p[0]!] ?? p[0]!;
    return { kind: "address", chain: EVM_ADDR.test(p[1]!) ? "evm" : "solana", address: EVM_ADDR.test(p[1]!) ? p[1]!.toLowerCase() : p[1]!, network: net };
  }
  // explorers: solscan, etherscan, polygonscan, basescan
  const addr = p.find((x) => EVM_ADDR.test(x) || SOL_ADDR.test(x));
  if (addr && /(solscan\.io|explorer\.solana\.com|solana\.fm|etherscan\.io|polygonscan\.com|basescan\.org|arbiscan\.io|bscscan\.com)$/.test(host)) {
    const network = host.startsWith("polygonscan") ? "polygon_pos" : host.startsWith("basescan") ? "base" : host.startsWith("arbiscan") ? "arbitrum"
      : host.startsWith("bscscan") ? "bsc" : host.startsWith("etherscan") ? "eth" : "solana";
    return EVM_ADDR.test(addr) ? { kind: "address", chain: "evm", address: addr.toLowerCase(), network } : { kind: "address", chain: "solana", address: addr, network };
  }
  return null;
}
