// Number formatting shared by the text replies and the cards: compact dollars, signed percents, small prices that stay
// readable ($0.00001234), cents for prediction-market prices.

export function usd(v: number | null | undefined, opts: { sign?: boolean } = {}): string {
  if (v == null || !Number.isFinite(v)) return "n/a";
  const s = opts.sign ? (v > 0 ? "+" : v < 0 ? "−" : "") : v < 0 ? "−" : "";
  const a = Math.abs(v);
  const body = a >= 1e12 ? `${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(2)}M`
    : a >= 1e4 ? `${(a / 1e3).toFixed(1)}K` : a >= 1e3 ? `${(a / 1e3).toFixed(2)}K` : a >= 1 ? a.toFixed(0) : a.toFixed(2);
  return `${s}$${body}`;
}

/** A token price: 4 significant digits, more zeros allowed for tiny prices. */
export function price(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "n/a";
  if (v >= 1000) return `$${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (v >= 1) return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (v === 0) return "$0";
  const digits = Math.min(12, Math.max(4, -Math.floor(Math.log10(v)) + 3));
  return `$${v.toFixed(digits).replace(/0+$/, "")}`;
}

/** A fraction as a signed percent: 0.0312 -> "+3.1%". */
export function pct(frac: number | null | undefined, digits = 1): string {
  if (frac == null || !Number.isFinite(frac)) return "n/a";
  const v = frac * 100;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}%`;
}
/** A fraction as a plain percent: 0.42 -> "42%". */
export const share = (frac: number | null | undefined, digits = 0) => (frac == null || !Number.isFinite(frac) ? "n/a" : `${(frac * 100).toFixed(digits)}%`);

/** A prediction-market price in cents: 0.625 -> "62.5¢" (whole cents when round). */
export function cents(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return "n/a";
  const c = p * 100;
  return `${Math.abs(c - Math.round(c)) < 0.05 ? Math.round(c) : c.toFixed(1)}¢`;
}

export const short = (a: string) => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);

export function ago(iso: string | number | null | undefined): string {
  if (iso == null) return "";
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** Top-percent phrasing for a skill percentile: 0.97 -> "top 3%". */
export const topPct = (p: number | null | undefined) => (p == null ? null : `top ${Math.max(1, Math.round((1 - p) * 100))}%`);
