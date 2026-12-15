"""Tell Me dump-or-die model: how likely a new Solana pool is to be dead or 70%+ lower a day from now.

"Dead": no trades at all in the last 6 hours of that day (56% of new pools simply stop trading, which leaves a holder
with no one to sell to). "Dumped": the last price of that day is at most 30% of the price now. Only pools that traded in
the hour before the moment we look are scored: that's when people ask, and it keeps already-dead pools from flattering
the model.

Data: pools CoinGecko's megafilter listed by creation time (dead ones included, so no survivor bias), with their 5-minute
candles (ml/collect.mjs). Each pool is looked at as it was at 1, 3, 6, 12 and 24 hours old, using only the candles up
to that moment, and labelled by its price 24 hours later. Held out: the newest quarter of pools by creation time.

Usage: python ml/dump.py ml/data ml/results
Writes tellme-dump-v1-model.json (trees + risk bands for the TypeScript port), -results.json and -parity.json.
"""
import json
import math
import sys

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import brier_score_loss, roc_auc_score

AGES = [1, 3, 6, 12, 24]
POOLS = {}
QUIET = [0, 0]   # young pools that traded before but not in the last hour: how many, and how many were dead or dumped a day later
HORIZON = 24 * 3600
DROP = 0.30          # "dumped": the price a day later is at most 30% of the price now
DEAD_TAIL = 6 * 3600 # "dead": no trades in the last 6 hours of the day after
SOL = "solana_So11111111111111111111111111111111111111112"
DEXES = ["pumpswap", "meteora-damm-v2", "pump-fun", "raydium", "meteora", "orca"]
FEATS = ["age_h", *[f"dex_{d}" for d in DEXES], "quote_sol", "lfdv0", "ret_all", "ret_1h", "ret_15m", "dd", "up", "lvol_all", "lvol_1h",
         "vol_share_1h", "act_1h", "act_all", "rv_1h", "since_last_min", "max_candle_share", "green_share_1h", "hour"]


def features(c, created, obs, supply, dex, quote):
    """Features of a pool at time obs from its candles [t, o, h, l, c, v] (t = candle start). Same code path as live."""
    pre = c[c[:, 0] + 300 <= obs]
    if len(pre) < 3:
        return None
    p0 = pre[-1, 4]
    if not p0 > 0:
        return None
    last1h = pre[pre[:, 0] >= obs - 3600]
    last15 = pre[pre[:, 0] >= obs - 900]
    before1h = pre[pre[:, 0] + 300 <= obs - 3600]
    before15 = pre[pre[:, 0] + 300 <= obs - 900]
    v_all, v_1h = pre[:, 5].sum(), last1h[:, 5].sum()
    lr = np.log(last1h[:, 4] / last1h[:, 1]) if len(last1h) >= 2 else np.array([])
    age = (obs - created) / 3600
    f = {"age_h": age, **{f"dex_{d}": float(dex == d or (d == "raydium" and dex == "raydium-clmm")) for d in DEXES},
         "quote_sol": float(quote == SOL),
         "lfdv0": math.log10(supply * p0) if supply and supply * p0 > 0 else np.nan,
         "ret_all": math.log(p0 / pre[0, 1]) if pre[0, 1] > 0 else np.nan,
         "ret_1h": math.log(p0 / (before1h[-1, 4] if len(before1h) else pre[0, 1])) if (before1h[-1, 4] if len(before1h) else pre[0, 1]) > 0 else np.nan,
         "ret_15m": math.log(p0 / before15[-1, 4]) if len(before15) and before15[-1, 4] > 0 else 0.0,
         "dd": math.log(p0 / pre[:, 2].max()) if pre[:, 2].max() > 0 else np.nan,
         "up": math.log(p0 / pre[:, 3].min()) if pre[:, 3].min() > 0 else np.nan,
         "lvol_all": math.log1p(v_all), "lvol_1h": math.log1p(v_1h), "vol_share_1h": v_1h / v_all if v_all > 0 else np.nan,
         "act_1h": len(last1h) / 12, "act_all": len(pre) / max(1, age * 12), "rv_1h": float(lr.std()) if len(lr) >= 2 else np.nan,
         "since_last_min": (obs - (pre[-1, 0] + 300)) / 60, "max_candle_share": pre[:, 5].max() / v_all if v_all > 0 else np.nan,
         "green_share_1h": float((last1h[:, 4] > last1h[:, 1]).mean()) if len(last1h) else np.nan,
         "hour": (obs // 3600) % 24}
    return f, p0


def load(folder):
    pools = {}
    with open(f"{folder}/pools.jsonl") as fh:
        for line in fh:
            p = json.loads(line); pools[p["address"]] = p
    rows = []
    global POOLS
    POOLS = pools
    with open(f"{folder}/candles.jsonl") as fh:
        for line in fh:
            r = json.loads(line); p = pools.get(r["address"])
            if not p or not r["c"]:
                continue
            c = np.array(r["c"], dtype=float)
            p["_c"] = r["c"]
            created = pd.Timestamp(p["created"]).timestamp()
            try:
                supply = float(p["fdv_now"]) / float(p["price_now"])
            except (TypeError, ValueError, ZeroDivisionError):
                supply = None
            for a in AGES:
                obs = created + a * 3600
                if obs + HORIZON > r["until"]:
                    continue                      # the day after isn't in the data yet
                got = features(c, created, obs, supply, p["dex"], p.get("quote"))
                if got is not None and got[0]["act_1h"] == 0:   # already quiet: not scored, but counted for the "gone quiet" verdict
                    post = c[(c[:, 0] >= obs) & (c[:, 0] + 300 <= obs + HORIZON)]
                    p24 = post[-1, 4] if len(post) else got[1]
                    QUIET[0] += 1
                    QUIET[1] += int((not (post[:, 0] >= obs + HORIZON - DEAD_TAIL).any() if len(post) else True) or p24 <= DROP * got[1])
                    continue
                if got is None:
                    continue
                f, p0 = got
                post = c[(c[:, 0] >= obs) & (c[:, 0] + 300 <= obs + HORIZON)]
                p24 = post[-1, 4] if len(post) else p0
                lo24 = post[:, 3].min() if len(post) else p0
                dumped = p24 <= DROP * p0
                dead = not ((post[:, 0] >= obs + HORIZON - DEAD_TAIL).any() if len(post) else False)
                rows.append({**f, "address": r["address"], "created": created, "obs": obs, "supply": supply, "quote": p.get("quote"), "dex": p["dex"],
                             "y": int(dumped or dead), "y_dumped": int(dumped), "y_dead": int(dead), "y_low": int(lo24 <= DROP * p0),
                             "ret_24h": math.log(p24 / p0) if p24 > 0 else -10})
    return pd.DataFrame(rows)


def params():
    return dict(max_iter=400, learning_rate=0.04, max_leaf_nodes=31, min_samples_leaf=200, l2_regularization=1.0, random_state=7)


def export(model):
    trees = []
    for it in model._predictors:
        nd = it[0].nodes
        trees.append({"v": [round(float(x), 6) for x in nd["value"]], "f": nd["feature_idx"].astype(int).tolist(), "t": [float(x) for x in nd["num_threshold"]],
                      "m": nd["missing_go_to_left"].astype(int).tolist(), "l": nd["left"].astype(int).tolist(), "r": nd["right"].astype(int).tolist(), "leaf": nd["is_leaf"].astype(int).tolist()})
    return trees


def main(folder, out):
    d = load(folder)
    cut = d["created"].quantile(0.75)
    trn, test = (d["created"] < cut - HORIZON).to_numpy(), (d["created"] >= cut).to_numpy()   # a day's gap between them
    X = d[FEATS].replace([np.inf, -np.inf], np.nan); y = d["y"].to_numpy()
    print(f"rows {len(d):,} (pools {d['address'].nunique():,}); train {trn.sum():,}, test {test.sum():,}; dumped {y.mean():.1%}")
    m = HistGradientBoostingClassifier(**params()).fit(X[trn], y[trn])
    p = m.predict_proba(X[test])[:, 1]; yt = y[test]
    # naive comparison: the base rate for the pool's age, and the single most telling raw number (drawdown so far)
    base = d[trn].groupby("age_h")["y"].mean()
    p_base = d.loc[test, "age_h"].map(base).fillna(y[trn].mean()).to_numpy()
    bands = [("low", 0.0, 0.35), ("medium", 0.35, 0.65), ("high", 0.65, 0.85), ("very high", 0.85, 1.01)]
    res = {"model": "tellme-dump-v1", "target": f"a day later: no trades in its last 6 hours, or the price at most {DROP:.0%} of now",
           "pools": int(d["address"].nunique()), "rows": int(len(d)),
           "test": {"n": int(test.sum()), "dumped_rate": float(yt.mean()), "dead_rate": float(d.loc[test, "y_dead"].mean()), "price_dump_rate": float(d.loc[test, "y_dumped"].mean()), "auc": float(roc_auc_score(yt, p)), "brier": float(brier_score_loss(yt, p)),
                    "brier_base_rate_by_age": float(brier_score_loss(yt, p_base)), "auc_drawdown_only": float(roc_auc_score(yt, -d.loc[test, "dd"].fillna(0)))},
           "bands": [], "by_age": {}, "by_dex": {}}
    for name, lo, hi in bands:
        sel = (p >= lo) & (p < hi)
        res["bands"].append({"band": name, "from": lo, "to": min(hi, 1.0), "share_of_pools": float(sel.mean()), "dumped_rate": float(yt[sel].mean()) if sel.any() else None,
                             "median_24h_change": float(np.expm1(np.median(d.loc[test, "ret_24h"].to_numpy()[sel]))) if sel.any() else None})
    for a in AGES:
        s = (d.loc[test, "age_h"].round() == a).to_numpy()
        if s.sum() > 50 and 0 < yt[s].mean() < 1:
            res["by_age"][f"{a}h"] = {"n": int(s.sum()), "dumped_rate": float(yt[s].mean()), "auc": float(roc_auc_score(yt[s], p[s]))}
    for dx in d["dex"].unique():
        s = (d.loc[test, "dex"] == dx).to_numpy()
        if s.sum() > 50 and 0 < yt[s].mean() < 1:
            res["by_dex"][dx] = {"n": int(s.sum()), "dumped_rate": float(yt[s].mean()), "auc": float(roc_auc_score(yt[s], p[s]))}
    print(json.dumps(res, indent=1))

    full = HistGradientBoostingClassifier(**params()).fit(X, y)
    model = {"version": "tellme-dump-v1", "features": FEATS, "dexes": DEXES, "ages": AGES, "drop": DROP, "baseline": float(np.ravel(full._baseline_prediction)[0]),
             "trees": export(full), "bands": res["bands"], "check": res["test"], "quiet": {"n": QUIET[0], "rate": QUIET[1] / max(1, QUIET[0])}}
    with open(f"{out}/tellme-dump-v1-model.json", "w") as fh:
        json.dump(model, fh, separators=(",", ":"))
    with open(f"{out}/tellme-dump-v1-results.json", "w") as fh:
        json.dump(res, fh, indent=1)
    s = d[test].sample(20, random_state=3)
    nan = lambda v: None if v is None or pd.isna(v) or not np.isfinite(v) else float(v)
    parity = [{"address": r["address"], "candles": POOLS[r["address"]]["_c"], "created": r["created"], "obs": r["obs"], "supply": nan(r["supply"]), "dex": r["dex"],
               "quote": r["quote"], "feats": {f: nan(r[f]) for f in FEATS}, "x": [nan(r[f]) for f in FEATS], "p": float(q)}
              for (_, r), q in zip(s.iterrows(), full.predict_proba(s[FEATS].replace([np.inf, -np.inf], np.nan))[:, 1])]
    with open(f"{out}/tellme-dump-v1-parity.json", "w") as fh:
        json.dump(parity, fh)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
