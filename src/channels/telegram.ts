// Telegram: long polling (no public webhook needed). In a private chat every message is a lookup; in groups the bot
// answers /tell <query>, an @mention, or a reply to one of its own messages.
//   TELEGRAM_BOT_TOKEN   from @BotFather
import { answer, allowed, hashUser, SLOW_DOWN, SORRY } from "../handler.js";
import { telegram as fmt } from "../format.js";

const API = (token: string, method: string) => `https://api.telegram.org/bot${token}/${method}`;
const strip = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export async function runTelegram(token: string) {
  const call = async <T>(method: string, body: Record<string, unknown> | FormData, timeoutMs = 30_000): Promise<T> => {
    const r = await fetch(API(token, method), body instanceof FormData ? { method: "POST", body, signal: AbortSignal.timeout(timeoutMs) }
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const j = (await r.json()) as { ok: boolean; result: T; description?: string };
    if (!j.ok) throw new Error(`telegram ${method}: ${j.description ?? r.status}`);
    return j.result;
  };
  const me = await call<{ username: string; id: number }>("getMe", {});
  console.log(`telegram: @${me.username} polling`);
  await call("setMyCommands", { commands: [
    { command: "tell", description: "Look up a token, wallet, pool, Polymarket market or perp" },
    { command: "help", description: "What you can ask" },
  ] }).catch(() => {});

  let offset = 0;
  for (;;) {
    let updates: any[] = [];
    try { updates = await call<any[]>("getUpdates", { offset, timeout: 50, allowed_updates: ["message"] }, 60_000); }
    catch (e) { console.error(`telegram poll: ${(e as Error).message}`); await new Promise((r) => setTimeout(r, 5000)); continue; }
    for (const u of updates) {
      offset = u.update_id + 1;
      const m = u.message;
      if (!m?.text || m.from?.is_bot) continue;
      void handle(m).catch((e) => console.error(`telegram: ${(e as Error).message}`));
    }
  }

  async function handle(m: any) {
    const text: string = m.text;
    const isPrivate = m.chat.type === "private";
    const mention = new RegExp(`@${me.username}\\b`, "i");
    const command = /^\/(tell|lookup|t)(@\w+)?\b/i.test(text);
    const toBot = m.reply_to_message?.from?.id === me.id;
    if (!isPrivate && !command && !mention.test(text) && !toBot && !/^\/(help|start)(@\w+)?\b/i.test(text)) return;
    const ask = text.replace(mention, " ").trim();
    const base = { chat_id: m.chat.id, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } };
    if (/^\/(help|start)(@\w+)?\s*$/i.test(ask) || !ask.replace(/^\/(tell|lookup|t)(@\w+)?/i, "").trim()) {
      await call("sendMessage", { ...base, parse_mode: "HTML", link_preview_options: { is_disabled: true }, text: [
        "<b>Tell Me</b> · ask before you buy",
        "",
        "Send me any of these and I'll answer in seconds, verdict first:",
        "",
        "🪙 <b>$SOL</b>, <b>bonk</b> or any token → tomorrow's 80% price range",
        "🧪 <b>a pool or mint address</b> → odds it's dead or dumped by tomorrow",
        "👛 <b>a wallet</b> → holdings, PnL, skill, who funded it",
        "🎯 <b>a Polymarket link</b> or a question → odds and where skilled money sits",
        "📈 <b>SOL perp</b> → funding, open interest, liquidation risk",
        "",
        `In groups: <code>/tell $SOL</code> or mention @${me.username}.`,
        "<i>Not financial advice. The models estimate a range and a risk; they never call direction.</i>",
      ].join("\n") });
      return;
    }
    const user = hashUser("telegram", String(m.from?.id ?? m.chat.id));
    if (!allowed(user)) { await call("sendMessage", { ...base, text: SLOW_DOWN }); return; }
    void call("sendChatAction", { chat_id: m.chat.id, action: "upload_photo" }).catch(() => {});
    let r;
    try { r = await answer(ask, { channel: "telegram", user }); }
    catch (e) { console.error(`telegram lookup: ${(e as Error).message}`); await call("sendMessage", { ...base, text: SORRY }); return; }
    const keyboard = r.answer.kind === "none" ? undefined : { inline_keyboard: [[{ text: `${r.answer.linkLabel} →`, url: r.answer.link }]] };
    if (r.png) {
      const form = new FormData();
      form.set("chat_id", String(m.chat.id));
      form.set("reply_parameters", JSON.stringify(base.reply_parameters));
      form.set("parse_mode", "HTML");
      form.set("caption", fmt(r.answer, 1024));
      if (keyboard) form.set("reply_markup", JSON.stringify(keyboard));
      form.set("photo", new Blob([new Uint8Array(r.png)], { type: "image/png" }), "tell.png");
      try { await call("sendPhoto", form, 60_000); return; }
      catch (e) {
        console.error(`telegram photo: ${(e as Error).message}`);
        if (/parse entities|can't parse/i.test((e as Error).message)) {   // formatting rejected: same photo, plain caption
          form.delete("parse_mode"); form.set("caption", strip(fmt(r.answer, 1024)));
          try { await call("sendPhoto", form, 60_000); return; } catch (e2) { console.error(`telegram photo (plain): ${(e2 as Error).message}`); }
        }
      }
    }
    try { await call("sendMessage", { ...base, parse_mode: "HTML", text: fmt(r.answer, 4096), link_preview_options: { is_disabled: true }, ...(keyboard ? { reply_markup: keyboard } : {}) }); }
    catch { await call("sendMessage", { ...base, text: strip(fmt(r.answer, 4096)), link_preview_options: { is_disabled: true }, ...(keyboard ? { reply_markup: keyboard } : {}) }); }
  }
}
