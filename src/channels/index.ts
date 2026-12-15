// Starts every channel whose credentials are set; one crashing channel restarts itself without taking the others down.
import { runDiscord } from "./discord.js";
import { runTelegram } from "./telegram.js";
import { runX } from "./x.js";

async function keep(name: string, f: () => Promise<unknown>) {
  for (let delay = 5_000; ; delay = Math.min(delay * 2, 300_000)) {
    try { await f(); console.error(`${name}: stopped`); }
    catch (e) { console.error(`${name}: ${(e as Error).message}; restarting in ${delay / 1000}s`); }
    await new Promise((r) => setTimeout(r, delay));
  }
}

export async function runChannels() {
  const e = process.env;
  const runs: Promise<unknown>[] = [];
  if (e.TELEGRAM_BOT_TOKEN) runs.push(keep("telegram", () => runTelegram(e.TELEGRAM_BOT_TOKEN!)));
  if (e.DISCORD_BOT_TOKEN) runs.push(keep("discord", () => runDiscord(e.DISCORD_BOT_TOKEN!)));
  const xClient = e.X_CLIENT_ID || e.CLIENT_ID;   // the developer portal shows them as "Client ID" / "Client Secret"
  if (xClient && e.X_REFRESH_TOKEN) runs.push(keep("x", () => runX(e.X_REFRESH_TOKEN!)));
  else if (xClient) console.error("x: X_CLIENT_ID set but no X_REFRESH_TOKEN yet (run: main.ts x-login, signed in as the bot account)");
  if (!runs.length) { console.error("bot: no channel credentials set (TELEGRAM_BOT_TOKEN, DISCORD_BOT_TOKEN, X_CLIENT_ID + X_REFRESH_TOKEN)"); }
  console.log(`bot: ${runs.length} channel${runs.length === 1 ? "" : "s"} running`);
  if (!runs.length) setInterval(() => {}, 1 << 30);   // idle rather than crash-loop under pm2 until a token is added
  await Promise.all(runs);
}
