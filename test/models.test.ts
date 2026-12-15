// The TypeScript port of Tell Me's models must match the Python trainer: same features from the same raw data, same
// predictions from the same features. The trainer writes the parity samples (ml/*.py).
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dumpFeatures, dumpModel, rangeFeatures, rangeModel, raw } from "../src/models.js";

const read = (name: string) => { const p = new URL(`../models/${name}`, import.meta.url); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null; };
const close = (a: number | null | undefined, b: number | null | undefined, tol = 1e-6) => {
  if (b == null) return a == null || Number.isNaN(a);
  return a != null && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
};

describe("range model parity", () => {
  const parity = read("tellme-range-v1-parity.json");
  it.skipIf(!parity)("recomputes the trainer's features and predictions", () => {
    const m = rangeModel()!;
    for (const s of parity) {
      const nn = (a: Array<number | null>) => a.map((x) => (x == null ? NaN : x));
      const f = rangeFeatures({ h0: s.h0, p: nn(s.p), v: nn(s.v), m: nn(s.m) }, null, null);
      for (const k of m.features) {
        if (k.startsWith("btc_")) continue;   // BTC's series isn't in the sample
        expect(close(f[k], s.feats[k]), `${s.id} ${k}: ${f[k]} vs ${s.feats[k]}`).toBe(true);
      }
      expect(raw(m.vol, s.x)).toBeCloseTo(s.pred, 4);   // leaves are exported rounded to 6 decimals
    }
  });
});

describe("dump model parity", () => {
  const parity = read("tellme-dump-v1-parity.json");
  it.skipIf(!parity)("recomputes the trainer's features and predictions", () => {
    const m = dumpModel()!;
    for (const s of parity) {
      const c = (s.candles as number[][]).map((k) => k.map(Number)).sort((a, b) => a[0]! - b[0]!);
      const f = dumpFeatures(c, s.created, s.obs, s.supply, s.dex, s.quote, m.dexes)!;
      for (const k of m.features) expect(close(f[k], s.feats[k]), `${s.address} ${k}: ${f[k]} vs ${s.feats[k]}`).toBe(true);
      expect(1 / (1 + Math.exp(-raw(m, s.x)))).toBeCloseTo(s.p, 5);
    }
  });
});
