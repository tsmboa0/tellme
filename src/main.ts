// Tell on Telegram, Discord and X: ask about any token, wallet, pool, Polymarket market or perp, get a reply and a card.
//   tsx src/main.ts ask "<query>" [--card out.png]   one lookup in the terminal (prints every channel's text)
//   tsx src/main.ts run                              start every channel whose token is set
import { writeFileSync } from "node:fs";
import { resolve } from "./resolve.js";
import { lookup } from "./lookup.js";
import { plain, telegram, x } from "./format.js";

const [mode, ...rest] = process.argv.slice(2);

if (mode === "ask") {
  const cardAt = rest.indexOf("--card");
  const out = cardAt >= 0 ? rest[cardAt + 1] : undefined;
  const q = rest.filter((_, i) => i !== cardAt && i !== cardAt + 1 || cardAt < 0).join(" ");
  const t0 = Date.now();
  const query = resolve(q);
  const a = await lookup(query);
  console.log(`query: ${JSON.stringify(query)}  (${Date.now() - t0} ms)\n`);
  console.log(plain(a));
  console.log(`\n--- X (${x(a).length} chars)\n${x(a)}`);
  console.log(`\n--- Telegram caption (${telegram(a).replace(/<[^>]+>/g, "").length} visible chars)\n${telegram(a)}`);
  if (out) {
    const { card } = await import("./card.js");
    const t1 = Date.now();
    writeFileSync(out, await card(a));
    console.log(`card: ${out} (${Date.now() - t1} ms)`);
  }
  process.exit(0);
} else if (mode === "x-login") {
  const { xLogin } = await import("./xLogin.js");
  // the .env to write the refresh token to: ENV_FILE, else ./.env (standalone repo), else the monorepo's root .env
  const { existsSync } = await import("node:fs");
  const envFile = process.env.ENV_FILE ?? (existsSync(".env") || !existsSync("../../.env") ? ".env" : "../../.env");
  await xLogin(rest[0], envFile);
  process.exit(0);
} else if (mode === "run") {
  const { runChannels } = await import("./channels/index.js");
  await runChannels();
} else {
  console.log('usage: main.ts ask "<query>" [--card out.png] | run | x-login [redirect address]');
  process.exit(1);
}
