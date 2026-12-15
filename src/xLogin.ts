// Signs the bot's X account into our app with OAuth 2.0 (X apps created since 2026-12-01 can't use OAuth 1.0a) and saves
// the refresh token. Two steps, so it works without an interactive prompt:
//   tsx src/main.ts x-login            prints a link: open it while logged in to X as the BOT account and approve
//   tsx src/main.ts x-login "<url>"    paste the address X sent you back to (it holds a one-time code); saves
//                                      X_REFRESH_TOKEN to the .env file
// Needs X_CLIENT_ID (and X_CLIENT_SECRET for a confidential app) from the developer portal's OAuth 2.0 keys, and the
// callback below registered in the app's User authentication settings. Nothing secret is printed.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { TwitterApi } from "twitter-api-v2";

const PENDING = new URL("../.x-login-pending.json", import.meta.url);
export const X_CALLBACK = process.env.X_CALLBACK_URL ?? "https://tellanalytics.xyz/x-callback";
export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"];

export function xApp() {
  const clientId = process.env.X_CLIENT_ID || process.env.CLIENT_ID, clientSecret = process.env.X_CLIENT_SECRET || process.env.CLIENT_SECRET;
  if (!clientId) throw new Error("set X_CLIENT_ID (and X_CLIENT_SECRET) from the developer portal's OAuth 2.0 keys");
  return new TwitterApi(clientSecret ? { clientId, clientSecret } : { clientId });
}

export async function xLogin(arg: string | undefined, envFile: string) {
  const app = xApp();
  if (!arg) {
    const { url, codeVerifier, state } = app.generateOAuth2AuthLink(X_CALLBACK, { scope: X_SCOPES });
    writeFileSync(PENDING, JSON.stringify({ codeVerifier, state }), { mode: 0o600 });
    console.log(`1. Log in to X as the BOT account (not your personal one).\n2. Open: ${url}\n3. Approve. X sends you to ${X_CALLBACK}?state=…&code=… (the page itself may say "not found").\n4. Copy that whole address and run: x-login "<address>"`);
    return;
  }
  if (!existsSync(PENDING)) throw new Error("run x-login without arguments first");
  const p = JSON.parse(readFileSync(PENDING, "utf8")) as { codeVerifier: string; state: string };
  let code = arg.trim(), state: string | null = null;
  if (/^https?:\/\//.test(code)) { const u = new URL(code); code = u.searchParams.get("code") ?? ""; state = u.searchParams.get("state"); }
  if (state && state !== p.state) throw new Error("that address is from a different sign-in attempt; run x-login again");
  if (!code) throw new Error("no code in that address");
  const { client, refreshToken } = await app.loginWithOAuth2({ code, codeVerifier: p.codeVerifier, redirectUri: X_CALLBACK });
  rmSync(PENDING);
  if (!refreshToken) throw new Error("X returned no refresh token (is offline.access among the scopes?)");
  let env = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  env = /^X_REFRESH_TOKEN=.*$/m.test(env) ? env.replace(/^X_REFRESH_TOKEN=.*$/m, `X_REFRESH_TOKEN=${refreshToken}`) : `${env.replace(/\n?$/, "\n")}X_REFRESH_TOKEN=${refreshToken}\n`;
  writeFileSync(envFile, env);
  const me = await client.v2.me().catch(() => null);
  console.log(`Signed in as @${me?.data.username ?? "?"}. Saved X_REFRESH_TOKEN to ${envFile}. Copy that line to the server's .env too; the bot keeps it fresh from then on.`);
}
