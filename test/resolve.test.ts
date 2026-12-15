import { describe, expect, it } from "vitest";
import { clean, resolve } from "../src/resolve.js";

describe("resolve", () => {
  it("reads tickers, names and perps", () => {
    expect(resolve("$BONK")).toEqual({ kind: "symbol", symbol: "BONK", strict: true });
    expect(resolve("@tell_bot $jup please")).toEqual({ kind: "symbol", symbol: "JUP", strict: true });
    expect(resolve("bonk")).toEqual({ kind: "symbol", symbol: "BONK", strict: false });
    expect(resolve("SOL perp")).toEqual({ kind: "perp", symbol: "SOL" });
    expect(resolve("/tell btc-perp")).toEqual({ kind: "perp", symbol: "BTC" });
    expect(resolve("perps eth")).toEqual({ kind: "perp", symbol: "ETH" });
  });
  it("finds addresses anywhere in the message", () => {
    expect(resolve("check 5Nky6uHEpufa3TWYnBeq2wdAoj5AJzcuQno5bFGqvRGi")).toEqual({ kind: "address", chain: "solana", address: "5Nky6uHEpufa3TWYnBeq2wdAoj5AJzcuQno5bFGqvRGi" });
    expect(resolve("@TellBot what is 0xD8dA6BF26964aF9D7eEd9e03E53415D37aA96045 up to")).toEqual({ kind: "address", chain: "evm", address: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045" });
  });
  it("reads links", () => {
    expect(resolve("https://polymarket.com/event/how-many-fed-rate-cuts-in-2026")).toEqual({ kind: "polymarket", slug: "how-many-fed-rate-cuts-in-2026", market: undefined });
    expect(resolve("https://polymarket.com/event/fed/fed-cut-in-march?tid=1")).toEqual({ kind: "polymarket", slug: "fed", market: "fed-cut-in-march" });
    expect(resolve("https://www.coingecko.com/en/coins/bonk")).toEqual({ kind: "coin", id: "bonk" });
    expect(resolve("https://www.geckoterminal.com/solana/pools/58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2")).toEqual({ kind: "pool", network: "solana", address: "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2" });
    expect(resolve("https://dexscreener.com/base/0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")).toEqual({ kind: "address", chain: "evm", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", network: "base" });
    expect(resolve("https://tellanalytics.xyz/p/SOL-PERP")).toEqual({ kind: "perp", symbol: "SOL" });
    expect(resolve("https://tellanalytics.xyz/m/pm:0xabc")).toEqual({ kind: "market", id: "pm:0xabc" });
  });
  it("treats questions as text and greetings as help", () => {
    expect(resolve("@tell_bot who wins the 2028 election?")).toEqual({ kind: "text", text: "who wins the 2028 election?" });
    expect(resolve("@tell_bot")).toEqual({ kind: "help" });
    expect(resolve("/start")).toEqual({ kind: "help" });
    expect(clean("lookup: $SOL")).toBe("$SOL");
  });
});
