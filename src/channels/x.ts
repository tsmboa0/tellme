// X: polls the bot account's mentions and replies to each with the answer and its card.
//   X_CLIENT_ID, X_CLIENT_SECRET   the app's OAuth 2.0 keys (developer portal -> Keys and tokens)
//   X_REFRESH_TOKEN                from `main.ts x-login`, signed in as the bot account; X rotates it on every renewal,
//                                  so the bot stores the newest one (bot_state) and only falls back to the .env value
//                                  after a fresh x-login
//   X_POLL_SECONDS                 how often to check mentions (default 60)
// Reading mentions and posting replies each cost API usage, so the poll interval and the per-user limits matter.
// "@bot" under someone else's post with no query of its own looks up what that post is about (its address, link or $TICKER).
import { createHash } from "node:crypto";
import { TwitterApi, type TweetV2 } from "twitter-api-v2";
import { answer, allowed, getState, hashUser, setState } from "../handler.js";
import { noLinks, x as fmt } from "../format.js";
import { clean, resolve } from "../resolve.js";
import { xApp } from "../xLogin.js";

/** A user-context client that renews its 2-hour access token before it runs out. */
async function session(envRefresh: string) {
  const app = xApp();
  const fromEnv = createHash("sha256").update(envRefresh).digest("hex").slice(0, 16);
  const saved = JSON.parse((await getState("x_oauth2")) ?? "null") as { from: string; refresh: string } | null;
  let refresh = saved && saved.from === fromEnv ? saved.refresh : envRefresh;   // a new x-login replaces the stored chain
  let client: TwitterApi | null = null, expires = 0;
  return async (): Promise<TwitterApi> => {
    if (client && Date.now() < expires - 120_000) return client;
    const r = await app.refreshOAuth2Token(refresh);
    if (r.refreshToken) { refresh = r.refreshToken; await setState("x_oauth2", JSON.stringify({ from: fromEnv, refresh })); }
    client = r.client; expires = Date.now() + r.expiresIn * 1000;
    return client;
  };
}

export async function runX(envRefresh: string) {
  const get = await session(envRefresh);
  // the bot's own id and handle: looked up once and kept (each lookup is a billed user read)
  let who = JSON.parse((await getState("x_me")) ?? "null") as { id: string; username: string } | null;
  if (!who) { const r = await (await get()).v2.me(); who = { id: r.data.id, username: r.data.username }; await setState("x_me", JSON.stringify(who)); }
  const me = { data: who };
  const username = who.username;
  const every = Math.max(15, Number(process.env.X_POLL_SECONDS ?? 60)) * 1000;
  let since = await getState("x_since_id");
  console.log(`x: @${username} polling mentions every ${every / 1000}s${since ? ` since ${since}` : ""}`);
  const started = new Date().toISOString();

  for (;;) {
    try {
      const client = await get();
      const page = await client.v2.userMentionTimeline(me.data.id, {
        ...(since ? { since_id: since } : { start_time: started }),   // first run: only mentions from now on
        max_results: 25, expansions: ["referenced_tweets.id", "author_id"], "tweet.fields": ["referenced_tweets", "author_id", "conversation_id", "created_at"],
      });
      const tweets = (page.data.data ?? []).slice().reverse();   // oldest first
      const parents = new Map(((page.includes?.tweets ?? []) as TweetV2[]).map((t) => [t.id, t]));
      for (const t of tweets) {
        since = t.id;
        if (t.author_id === me.data.id) continue;
        await handle(client, t, parents).catch((e) => console.error(`x reply ${t.id}: ${(e as Error).message}`));
      }
      if (tweets.length) await setState("x_since_id", since!);
    } catch (e) {
      const err = e as { code?: number; rateLimit?: { reset: number }; message: string };
      if (err.code === 429 && err.rateLimit?.reset) {
        const wait = Math.max(every, err.rateLimit.reset * 1000 - Date.now() + 1000);
        console.error(`x: rate limited, waiting ${Math.round(wait / 1000)}s`);
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      console.error(`x poll: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, every));
  }

  async function handle(client: TwitterApi, t: TweetV2, parents: Map<string, TweetV2>) {
    let q = t.text;
    // nothing to look up in the mention itself ("@bot", "@bot what's this?"): use the post it replies to or quotes
    const own = resolve(q);
    if (own.kind === "help" || (own.kind === "text" && clean(q).split(/\s+/).length <= 4 && !/[a-z]{4,}\s+[a-z]{4,}\s+[a-z]{4,}/i.test(clean(q)))) {
      const ref = t.referenced_tweets?.find((r) => r.type === "replied_to" || r.type === "quoted");
      const parent = ref ? parents.get(ref.id) : undefined;
      if (parent && resolve(parent.text).kind !== "help") q = parent.text;
    }
    const user = hashUser("x", t.author_id ?? t.id);
    if (!allowed(user)) return;   // silently: a public "slow down" reply would itself be spam
    const r = await answer(q, { channel: "x", user });
    if (r.answer.kind === "help" || r.answer.kind === "none") {
      await client.v2.reply(r.answer.kind === "help" ? "Send me a $TICKER, a wallet or token address, a Polymarket link or a perp (SOL perp) and I'll reply with what the data says." : noLinks(r.answer.read ?? "Nothing found.").slice(0, 270), t.id);
      return;
    }
    let media: string | undefined;
    if (r.png) media = await client.v2.uploadMedia(r.png, { media_type: "image/png" }).catch((e) => { console.error(`x media: ${(e as Error).message}`); return undefined; });
    await client.v2.reply(fmt(r.answer), t.id, media ? { media: { media_ids: [media] } } : undefined);
  }
}
