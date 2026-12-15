# Tell Me

**Most new coins die by tomorrow. Ask which ones.**

Most people buy a new token on a hunch, after seeing a ticker in a group chat. A price page shows them what already happened. Tell Me answers the question they actually have: what happens next?

Paste a token, pool or wallet into Telegram, X or Discord. Tell Me replies in seconds with a verdict from two machine learning models trained on CoinGecko data:
- **Range model:** where a token will probably trade 24 hours from now.
- **Dump-or-die model:** the odds a new Solana pool is dead or 70%+ lower by tomorrow.

Every verdict says how its model did on data it never saw.

> Built from 1 December 2026 for the CoinGecko × Superteam **Long Tail** hackathon (Consumer apps track). Everything here is new: the bot, both models, the training pipeline and the cards. Wallet, prediction-market and perp answers also read the API of [Tell](https://tellanalytics.xyz), an existing on-chain analytics site by the same team. Tokens, pools and both models need only a CoinGecko API key.

- **Telegram:** [@tell_analytics_bot](https://t.me/tell_analytics_bot). Message it directly, or use `/tell $BONK` in a group.
- **X:** mention [@tellme_xyz](https://x.com/tellme_xyz) with a `$TICKER`, an address or a link. A bare `@tellme_xyz` under someone's post looks up what that post is about.
- **Discord:** [add Tell Me to your server](https://discord.com/oauth2/authorize?client_id=1582378747825229955&scope=bot%20applications.commands&permissions=274878024704&integration_type=0), then use `/tell $BONK` or @mention it.
- **Landing page:** https://tellanalytics.xyz/tellme

Every reply leads with the verdict. The 1200×675 card puts the model's answer first:
- **Range model:** a wilder, calmer or normal day ahead, with tomorrow's range drawn as a cone after the 7-day chart.
- **Dump-or-die model:** a risk gauge with the odds.

Each card ends with the held-out check behind the verdict, with generic numbers in a quiet strip below. The message text follows the same order.

## By the numbers

| | Range model | Dump-or-die model |
|---|---|---|
| Question | Where will a listed token trade in 24h? (80% range) | Will a new Solana pool be dead or 70%+ lower in 24h? |
| Data (all from CoinGecko) | Top 500 coins, hourly, 180 days: 6.1M price, volume and market-cap points | 21,184 Solana pools from 7 days of launches, with each pool's first 49 hours in 5-minute candles |
| Labelled data (training, calibration and test) | 1.42M hours across 423 coins | 18,372 snapshots of the 11,465 pools that traded enough to score |
| Model | Gradient-boosted trees: 300 trees, 20 features | Gradient-boosted trees: 316 trees, 25 features |
| Held-out test | The last 30 days: 280,288 forecasts | The newest quarter of pools: 4,595 snapshots |
| Headline result | 80.3% of 80% ranges held; interval score 4.1% better than a volatility baseline | AUC 0.90; "very high" pools were dead or dumped 95% of the time, "low" pools 17% |

Both models run live in the bot, scoring fresh CoinGecko data on every request. The TypeScript port reproduces the Python trainer's features and predictions exactly (`test/models.test.ts`).

## What you can ask

| You send | You get |
|---|---|
| `$BONK`, `bonk`, a CoinGecko link | Price, market cap, volume, news, and the **range model**'s 80% band for the next 24 hours. When Tell indexes a perp for the coin, also its funding, open interest and longs near liquidation |
| A token mint or contract (Solana or EVM) | The same for listed tokens. For unlisted ones: liquidity, holders, top-10 share, buys/sells, and the **dump-or-die model** for pools under 30 hours old |
| A pool address, or a GeckoTerminal or Dexscreener link | Liquidity, volume, traders, pool age, and the dump-or-die score |
| Any Solana or EVM wallet | Holdings across chains, token PnL, prediction-market record and skill, perps PnL, and who funded it |
| A Polymarket link, or a question ("fed rate cut") | Odds, the leading outcomes, where skilled money sits, and signals |
| `SOL perp` | Funding, open interest, liquidations, the positions closest to liquidation, and the last big move |

## The models

Plenty of bots repeat what CoinGecko already shows. Tell Me adds two models trained only on CoinGecko data. Each answers a question that a price page can't, and each was tested on data it never saw. Neither predicts whether a price goes up: with public data that's close to a coin flip, and claiming otherwise would mislead people.

### 1. Where will it be tomorrow? (`tellme-range-v1`)

This model gives an 80% range for a listed token's price 24 hours from now.

**Data.** Hourly prices, volumes and market caps for CoinGecko's top 500 coins over 180 days (`/coins/{id}/market_chart/range`). That's 423 coins after dropping stablecoins and pegged assets, and about 1.4 million labelled hours.

**Method.**
- A gradient-boosted model forecasts the size of the next 24h move (log |return|).
- Its inputs are the coin's volatility over 6h, 24h, 72h, 7 days and 30 days; its momentum; its distance from its 7-day high and low; volume against its own average and against market cap; and BTC's mood.
- The range is the price ± k times that forecast. k is set on a separate calibration slice so that 80% means 80%.

**Held-out test (the last 30 days, never trained on).**
- The 80% ranges contained the actual price **80.3%** of the time, over 280,288 forecasts.
- Its interval score (width plus a penalty for every miss, lower is better) is **4.1% better** than the obvious baseline: the last 7 days' volatility with its width calibrated the same way.

**What we dropped.** A first version predicted the 10th and 90th percentiles directly. It did no better than that baseline, so it isn't shipped.

### 2. Will this new pool still be alive tomorrow? (`tellme-dump-v1`)

This model gives the chance that a Solana pool 1 to 30 hours old is **dead** (no trades at all in the last 6 hours of the next day) or **dumped** (its price a day later is at most 30% of now).

**Data.**
- A sample of 21,184 Solana pools created over 7 days, listed by creation time with CoinGecko's `/onchain/pools/megafilter`: up to 60 per DEX for each hour. 11,465 of them traded enough to score. The megafilter lists dead pools as well as live ones, so the model learns from failures and not just survivors.
- Sampled across PumpSwap, Meteora (DAMM v2 and DLMM), Raydium (AMM and CLMM), Orca and pump.fun.
- Each pool's 5-minute candles from `/onchain/networks/solana/pools/{pool}/ohlcv/minute`.

**Method.**
- Each pool is looked at as it was at 1, 3, 6, 12 and 24 hours old, using only the candles up to that moment.
- Inputs: its returns since launch and over the last hour and 15 minutes; drawdown from its high; volume and how concentrated it is; trading activity; volatility; FDV; and which DEX it's on.
- Only pools that traded in the past hour are scored. That's when people ask about them, and it keeps already-dead pools from flattering the model.

**Held-out test (the newest quarter of pools by creation time, a day's gap after training).**
- Out of 4,595 pool snapshots, 65% were dead or dumped a day later: 60% dead and 12% down 70%+, with some both.
- **AUC 0.90.** It ranks pools well at every age: 0.80 to 0.90 for pools 1, 3, 6, 12 and 24 hours old. Drawdown alone scores 0.48, so the model isn't just reading the chart.
- **Brier score 0.118**, against 0.199 for "the base rate for its age". That's 41% lower error.
- The bands mean what they say:

| When Tell Me says | Share of pools | Actually dead or dumped a day later |
|---|---|---|
| Low (under 35%) | 24% | 17% |
| Medium (35–65%) | 18% | 47% |
| High (65–85%) | 14% | 76% |
| Very high (85%+) | 44% | 95% |

**Gone quiet.** A pool that traded earlier but not in the past hour isn't scored by the model. Instead it gets the measured outcome for pools like it: of 40,386 such cases, 87% were dead or dumped a day later.

## How it works

```
Telegram (long polling) ─┐
Discord (gateway)       ─┼─> handler ─> resolve (what was asked) ─> lookup ─> format (per channel) + card (PNG)
X (mentions polling)    ─┘                                            │
                                               CoinGecko Pro API ─────┤   models.ts: the two models, run live
                                               Tell API (wallets, markets, perps) ┘
```

- `src/resolve.ts` works out what was asked from the text alone: links, Solana or EVM addresses, `$TICKER`, `X perp`, or words.
- `src/lookup.ts` turns that into an answer. A bare address can be a wallet, a token or a pool; CoinGecko's `/onchain/search/pools` tells them apart.
- `src/models.ts` recomputes each model's features from live CoinGecko data and runs the exported trees. `test/models.test.ts` checks that the TypeScript port reproduces the Python trainer's features and predictions exactly.
- `src/card.ts` draws the card with satori and resvg, so no browser is needed on the server.
- `src/handler.ts` handles per-user rate limits and shares a lookup between identical questions asked within a minute. Requests are logged with user IDs stored only as a hash.
- `src/channels/x.ts` replies without links, because X charges 13× more for a post that contains a URL. The card shows where the full page is. It signs in with OAuth 2.0 and keeps its refresh token current in the database.

Training lives in `ml/`:
- `collect.mjs` downloads the data from CoinGecko.
- `range.py` and `dump.py` train and test the models and export them as plain trees. The shipped models are in `models/`, and their held-out results in `ml/results/`.

## How the CoinGecko API is used

CoinGecko is the core of Tell Me: both models were trained only on CoinGecko data, and every reply is built from it live. Every card and message credits it ("Data provided by CoinGecko").

| What | Endpoints | Used for |
|---|---|---|
| Training the range model | `/coins/markets`, `/coins/{id}/market_chart/range` (hourly) | The top 500 coins over 180 days: 6.1M price, volume and market-cap points |
| Training the dump-or-die model | `/onchain/pools/megafilter`, `/onchain/networks/solana/pools/{pool}/ohlcv/minute` | 21,184 Solana pools by creation time (dead ones included), each with 5-minute candles for its first 49 hours |
| Running the range model live | `/coins/{id}/market_chart/range` (last 32 days, hourly), `/coins/{id}` | The model's features (volatility, momentum, volume, BTC's mood) and the live price the range is centred on |
| Running the dump-or-die model live | `/onchain/networks/solana/pools/{pool}`, `.../ohlcv/minute` | The pool's age, DEX, FDV and its candles up to now |
| Telling tokens, pools and wallets apart | `/onchain/search/pools`, `/search` | A pasted address is a pool, a token or a wallet; a word is a ticker or a name |
| Token and pool details | `/onchain/networks/{net}/tokens/{addr}` (+ `top_pools`), `/onchain/networks/{net}/tokens/{addr}/info`, `/onchain/networks/{net}/pools/{pool}` | Liquidity, volume, buys and sells, holders, top-10 share, GeckoTerminal score |
| Wallets | `/onchain/wallets/{addr}/balances`, `/onchain/wallets/{addr}/pnl`, `/onchain/networks/{net}/wallets/{addr}/transfers`, `/onchain/networks/{net}/wallets/{addr}/trades` | Holdings across chains, token PnL, money received in the last 7 days |
| News | `/news` | The latest headline for a coin |

The key stays on the server: the bot calls CoinGecko itself, paced under the plan's rate limit and cached briefly, so a viral token costs one call, not thousands.

## How Solana is used

- **Solana pools are the dump-or-die model's world.** It was built from 21,184 Solana pools (PumpSwap, Meteora, Raydium, Orca, pump.fun), 11,465 of which traded enough to learn from, and scores live Solana pools from their on-chain trading.
- **Any Solana address works.** Paste a mint, a pool or a wallet: the bot tells them apart and answers. Wallets get their SPL token holdings and DEX trading PnL (CoinGecko's on-chain wallet API on Solana), their Solana perps record (Jupiter, Phoenix, Velocity) and who funded them, from Tell's Solana indexer.
- **Solana perps.** `SOL perp` answers come from Tell's index of Solana perp venues: funding, open interest, liquidations and the positions closest to liquidation.

## Screenshots

| The range model | The dump-or-die model |
|---|---|
| ![Tomorrow's 80% range for SOL, drawn as a cone after its 7-day chart](docs/card-range.png) | ![A 3-hour-old pool rated 96% likely to be dead or dumped by tomorrow](docs/card-dump.png) |

| A wallet | The landing page |
|---|---|
| ![A Polymarket wallet: top 1% trader, +$1.36M](docs/card-wallet.png) | ![tellanalytics.xyz/tellme](docs/landing.png) |

## Run it

You need Node 22+ and a CoinGecko API key. That key alone runs tokens, pools and both models.

```bash
git clone <this repo> && cd tellme
npm install
cp .env.example .env            # then set COINGECKO_API_KEY
npm test                        # the models' TypeScript port vs the Python trainer, and the input parser

# ask anything in the terminal: prints every channel's reply, and draws the card
npm run ask -- '$SOL' --card sol.png
npm run ask -- 'https://www.geckoterminal.com/solana/pools/<pool address>' --card pool.png
```

To run the bot itself, add the tokens of the channels you want to `.env`, then run `npm start`. It starts every channel whose credentials are set.
- **Telegram:** create a bot with @BotFather and set `TELEGRAM_BOT_TOKEN`.
- **Discord:** create an application with a bot user and set `DISCORD_BOT_TOKEN`. Invite it with the `bot` and `applications.commands` scopes.
- **X:** create an app with OAuth 2.0 (Read and write). Use `https://tellanalytics.xyz/x-callback`, or your own URL in `X_CALLBACK_URL`, as the callback, and set `X_CLIENT_ID` and `X_CLIENT_SECRET`. Then, logged in as the bot account, run `npm run x-login`, open the link it prints, and run `npm run x-login -- "<the address X sends you to>"` within 30 seconds. That saves `X_REFRESH_TOKEN`, which the bot keeps fresh.

Environment variables (see `.env.example`):
- `COINGECKO_API_KEY` (required)
- `TELL_API` and `INTEL_PREVIEW_TOKEN` (optional: wallets' prediction-market and perp records, markets, perps)
- `DATABASE_URL` (optional: request log and bot state; without it, state goes to `.bot-state.json`)
- `TELEGRAM_BOT_TOKEN`
- `DISCORD_BOT_TOKEN`
- `X_CLIENT_ID`, `X_CLIENT_SECRET` and `X_REFRESH_TOKEN`
- `X_POLL_SECONDS` (default 60)

### Retrain the models

```bash
python3 -m venv .venv && .venv/bin/pip install -r ml/requirements.txt
node --env-file=.env ml/collect.mjs coins     # about 1,000 calls, 10 minutes
node --env-file=.env ml/collect.mjs pools     # about 23,000 calls, 70 minutes
.venv/bin/python ml/range.py ml/data/coins.jsonl ml/results
.venv/bin/python ml/dump.py ml/data ml/results
cp ml/results/tellme-*-model.json ml/results/tellme-*-parity.json models/ && npm test
```

Not financial advice. The models estimate a range and a risk; they don't pick a direction.
