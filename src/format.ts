// One Answer, three shapes, all verdict first: Telegram (HTML caption, 1,024 visible characters with a photo), Discord
// (an embed) and X (a reply in 280 characters, no links; the card carries the rest).
import type { Answer, Tone, Verdict } from "./lookup.js";
import { pct, share } from "./fmt.js";

const CG_API = "https://www.coingecko.com/en/api";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const dot = (t: Tone | undefined) => (t === "up" ? "🟢" : t === "down" ? "🔴" : t === "warn" ? "🟡" : "");
const levelDot = (l: Verdict["level"]) => (l === "good" ? "🟢" : l === "warn" ? "🟡" : l === "bad" ? "🔴" : "🔵");
/** What Telegram counts against its caption limit: the text without tags. */
const visible = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt|quot);/g, "_").length;
const pctOf = (r: NonNullable<Verdict["risk"]>) => `${Math.round(r.p * 100)}%`;

/** The verdict block, in Telegram HTML. */
function verdictHtml(v: Verdict, sym: string): string[] {
  if (v.kind === "range" && v.range) return [
    `${levelDot(v.level)} <b>${esc(v.tag)}</b>`,
    `Tomorrow's 80% range for ${esc(sym)}: <b>${esc(v.headline)}</b>`,
    `<i>${esc(pct(v.range.loPct, 1))} to ${esc(pct(v.range.hiPct, 1))} from here · a typical day lately: ±${esc(share(v.range.typicalPct, 1))}</i>`,
    `✅ Model check: ${esc(v.proof.charAt(0).toLowerCase() + v.proof.slice(1))}.`,
  ];
  if (v.kind === "risk" && v.risk) return [
    `${levelDot(v.level)} <b>${esc(v.tag)} · ${pctOf(v.risk)}</b>`,
    `<b>${esc(v.headline)}.</b>`,
    esc(v.sub),
    `✅ Model check: ${esc(v.proof)}.`,
  ];
  return [`${levelDot(v.level)} <b>${esc(v.tag)}</b>`, `<b>${esc(v.headline)}</b>`, esc(v.sub), `✅ Model check: ${esc(v.proof)}.`];
}

/** Telegram HTML. `max` is 1,024 for a photo caption, 4,096 for a plain message. */
export function telegram(a: Answer, max = 1024): string {
  const sym = a.title.match(/\(([^)]+)\)\s*$/)?.[1] ?? a.title;
  const head = [`<b>${esc(a.title)}</b>${a.subtitle && a.kind !== "token" ? ` · ${esc(a.subtitle.length > 24 ? a.subtitle.slice(0, 4) + "…" + a.subtitle.slice(-4) : a.subtitle)}` : ""}`];
  if (a.big) head.push(`<b>${esc(a.big.value)}</b>${a.big.change ? `  ${dot(a.big.tone)} ${esc(a.big.change)}` : ""}${a.big.caption && !a.verdict ? `  <i>${esc(a.big.caption)}</i>` : ""}`);
  const verdict = a.verdict ? verdictHtml(a.verdict, sym) : a.read ? [`🔎 <b>Tell's read</b>`, esc(a.read)] : [];
  const stats = a.stats.length ? [`📊 <b>Key numbers</b>`, ...a.stats.map((s) => `• ${esc(s.label)}: <b>${esc(s.value)}</b>${dot(s.tone) ? ` ${dot(s.tone)}` : ""}`)] : [];
  const list = a.list ? [`💼 <b>${esc(a.list.title)}</b>`, ...a.list.rows.map((r) => `• ${esc(r.label)}: <b>${esc(r.value)}</b>${r.sub ? ` <i>(${esc(r.sub)})</i>` : ""}`)] : [];
  const news = (a.lines ?? []).filter((l) => /^Latest news/.test(l)).map((l) => `📰 ${esc(l.replace(/^Latest news \(([^)]+)\): /, ""))} <i>(${esc(l.match(/^Latest news \(([^)]+)\)/)?.[1] ?? "")})</i>`);
  const more = (a.lines ?? []).filter((l) => !/^Latest news/.test(l) && !/^Range model check/.test(l)).map((l) => `› ${esc(l)}`);
  const others = a.sources.filter((x) => x !== "CoinGecko");
  const credit = a.sources.includes("CoinGecko") ? `\n<i>Data provided by <a href="${CG_API}">CoinGecko</a>${others.length ? ` and ${esc(others.join(", "))}` : ""}</i>` : "";
  const link = `🔗 <a href="${esc(a.link)}">${esc(a.linkLabel)}</a>${credit}`;
  // whole blocks in order of importance, each trimmed line by line when the caption runs out of room
  const blocks: string[][] = [head, verdict, stats, list, news, more];
  let out = "";
  const tail = `\n\n${link}`;
  for (const b of blocks) {
    if (!b.length) continue;
    let chunk = "";
    for (const line of b) {
      const next = `${chunk}${chunk ? "\n" : ""}${line}`;
      if (visible(`${out}\n\n${next}${tail}`) > max) break;
      chunk = next;
    }
    if (chunk && !(b === stats && chunk === b[0]) && !(b === list && chunk === b[0])) out += `${out ? "\n\n" : ""}${chunk}`;
  }
  return out + tail;
}

/** A Discord embed (the card goes in as its image). */
export function discord(a: Answer, imageName?: string) {
  const v = a.verdict;
  const color = v ? (v.level === "bad" ? 0xff6b78 : v.level === "warn" ? 0xf2b13c : v.level === "good" ? 0x45cf7b : 0x2dd4bf)
    : a.big?.tone === "down" ? 0xff6b78 : a.big?.tone === "up" ? 0x45cf7b : 0x2dd4bf;
  const price = a.big ? `**${a.big.value}**${a.big.change ? `  ${dot(a.big.tone)} ${a.big.change}` : ""}` : "";
  const desc = (v
    ? [price, "", `${levelDot(v.level)} **${v.tag}${v.risk ? ` · ${pctOf(v.risk)}` : ""}**`, `### ${v.headline}`, v.sub, `✅ *Model check: ${v.proof}.*`]
    : [price, a.read ? `🔎 **Tell's read:** ${a.read}` : ""]).concat((a.lines ?? []).filter((l) => !/^Range model check/.test(l)).slice(0, 3).map((l) => `› ${l}`))
    .filter((x, i, arr) => x !== "" || (i > 0 && arr[i - 1] !== "")).join("\n")
    + (a.sources.includes("CoinGecko") ? `\n\n-# Data provided by [CoinGecko](${CG_API})` : "");
  return {
    title: a.title.slice(0, 256), url: a.link, color, description: desc.slice(0, 4000),
    fields: [...a.stats.map((s) => ({ name: s.label.slice(0, 256), value: `${s.value}${dot(s.tone) ? ` ${dot(s.tone)}` : ""}`.slice(0, 1024) || "n/a", inline: true })),
      ...(a.list ? [{ name: a.list.title, value: a.list.rows.map((r) => `${r.label}: **${r.value}**${r.sub ? ` (${r.sub})` : ""}`).join("\n").slice(0, 1024), inline: false }] : [])].slice(0, 25),
    ...(imageName ? { image: { url: `attachment://${imageName}` } } : {}),
    ...(a.image ? { thumbnail: { url: a.image } } : {}),
    footer: { text: `Tell Me · ${a.chip}${a.sources.includes("CoinGecko") ? " · Data provided by CoinGecko" : a.sources.length ? ` · Data: ${a.sources.join(", ")}` : ""}` },
  };
}

/**
 * An X reply, verdict first. No link: X charges about 13 times more for a post that contains a URL ($0.20 vs $0.015),
 * and the card already shows where the full page is. Domain-like text (pump.fun) gets a lookalike dot so X doesn't
 * turn it into a link.
 */
export function x(a: Answer): string {
  const v = a.verdict;
  const head = `${a.title}${a.big ? ` ${a.big.value}${a.big.change ? ` (${a.big.change})` : ""}` : ""}`;
  const parts = [head];
  if (v?.kind === "range") parts.push(`${levelDot(v.level)} ${cap(v.tag.toLowerCase())}\nTomorrow's 80% range: ${v.headline}`, `✅ Held ${v.proof.replace(/^Held /, "")}`);
  else if (v?.kind === "risk" && v.risk && v.risk.band === "gone quiet") parts.push(`${levelDot(v.level)} Gone quiet: no trades in the past hour`, `✅ ${v.sub.replace(/^It traded earlier, then stopped\. /, "")}`);
  else if (v?.kind === "risk" && v.risk) parts.push(`${levelDot(v.level)} ${cap(v.tag.toLowerCase())}: ${pctOf(v.risk)} odds it's dead or 70%+ lower by tomorrow`,
    `✅ In testing, ${v.risk.bandRate != null ? `${Math.round(v.risk.bandRate * 100)}% of pools rated ${v.risk.band} were` : "checked on pools it never saw"}`);
  else if (a.read) parts.push(a.read);
  let body = parts.join("\n\n");
  const stats = a.stats.slice(0, 3).map((s) => `${s.label}: ${s.value}`).join("\n");
  if (stats && `${body}\n\n${stats}`.length <= 270) body = `${body}\n\n${stats}`;
  if (a.sources.includes("CoinGecko") && `${body}\n\nData provided by CoinGecko`.length <= 280) body = `${body}\n\nData provided by CoinGecko`;
  else if (a.sources.includes("CoinGecko")) body = `${body.slice(0, 280 - 22).replace(/\s+\S*$/, "")}…\n\nData: CoinGecko`;
  body = noLinks(body);
  if (body.length > 280) body = `${body.slice(0, 279).replace(/\s+\S*$/, "")}…`;
  return body;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const noLinks = (s: string) => s.replace(/https?:\/\/\S+/g, "").replace(/\b([\w-]+)\.([a-z]{2,10})\b/gi, (m, a: string, tld: string) => (/^\d+$/.test(a) ? m : `${a}․${tld}`)).trim();

/** Plain text, for the terminal and logs. */
export function plain(a: Answer): string {
  const v = a.verdict;
  return [
    `[${a.chip}] ${a.title}${a.subtitle ? ` · ${a.subtitle}` : ""}`,
    a.big ? `${a.big.value}${a.big.change ? `  ${a.big.change}` : ""}${a.big.caption ? `  (${a.big.caption})` : ""}` : "",
    v ? `VERDICT [${v.level}] ${v.tag} | ${v.headline} | ${v.sub} | check: ${v.proof}` : "",
    ...a.stats.map((s) => `  ${s.label}: ${s.value}`),
    a.read ? `READ: ${a.read}` : "",
    ...(a.lines ?? []).map((l) => `  › ${l}`),
    ...(a.list ? [`${a.list.title}:`, ...a.list.rows.map((r) => `  • ${r.label}: ${r.value}${r.sub ? ` (${r.sub})` : ""}`)] : []),
    a.series ? `series: ${a.series.length} points (${a.seriesLabel})` : "",
    `${a.linkLabel}: ${a.link}`,
  ].filter(Boolean).join("\n");
}
