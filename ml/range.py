"""Tell Me range model: where a listed token will probably be in 24 hours (an 80% range), from CoinGecko hourly prices.

A gradient-boosted model forecasts the size of the next 24h move (log |return|) from the token's recent volatility at
several horizons, momentum, volume and the market's mood (BTC); the range is the price +- k of that forecast, with k set
on a calibration slice so 80% of outcomes land inside. Judged on the last 30 days, which it never saw, by coverage and
interval score against the plain baseline of "the last 7 days' volatility", calibrated the same way.
(A first version predicted the 10th and 90th percentiles directly; it did no better than the baseline, so it was dropped.)

Usage: python ml/range.py ml/data/coins.jsonl ml/results
Writes tellme-range-v1-model.json (trees for the TypeScript port), -results.json (the held-out check) and -parity.json.
"""
import json
import math
import sys
import warnings

warnings.filterwarnings("ignore", category=RuntimeWarning)

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

H = 24
STABLE = {"usdt", "usdc", "dai", "fdusd", "tusd", "usde", "usds", "pyusd", "usdd", "usd1", "rlusd", "susde", "usdg", "gusd", "frax", "lusd",
          "eurc", "busd", "usdb", "usdx", "usd0", "crvusd", "gho", "dola", "susds", "usdtb", "bfusd", "usdf", "buidl", "usyc", "ousg", "xaut", "paxg"}
FEATS = ["rv_6h", "rv_24h", "rv_72h", "rv_7d", "rv_30d", "ret_1h", "ret_6h", "ret_24h", "ret_72h", "ret_7d", "range_24h",
         "dd_7d", "up_7d", "vol_ratio", "vol_mcap", "log_mcap", "btc_rv_24h", "btc_ret_24h", "hour", "dow"]
# no market-cap rank: today's rank would leak how prices moved since (log_mcap carries size, as of each hour)
Q_LO, Q_HI = 0.10, 0.90


def hourly(series):
    """CoinGecko points ([ms, v]) onto an hourly grid (last value in each hour)."""
    if not series:
        return pd.Series(dtype=float)
    s = pd.DataFrame(series, columns=["t", "v"]).dropna()
    s["h"] = (s["t"] // 3_600_000).astype(np.int64)
    return s.groupby("h")["v"].last()


def coin_frame(c):
    p = hourly(c["prices"])
    if len(p) < 24 * 40:
        return None
    idx = pd.RangeIndex(p.index.min(), p.index.max() + 1)
    p = p.reindex(idx).ffill(limit=3)
    v = hourly(c["volumes"]).reindex(idx).ffill(limit=3)
    m = hourly(c["mcaps"]).reindex(idx).ffill(limit=3)
    lp = np.log(p.where(p > 0))
    r1 = lp.diff()
    f = pd.DataFrame(index=idx)
    f["h"] = idx
    for name, w in [("6h", 6), ("24h", 24), ("72h", 72), ("7d", 168), ("30d", 720)]:
        f[f"rv_{name}"] = r1.rolling(w, min_periods=int(w * 0.8)).std() * math.sqrt(24)   # daily-scaled volatility
    for name, w in [("1h", 1), ("6h", 6), ("24h", 24), ("72h", 72), ("7d", 168)]:
        f[f"ret_{name}"] = lp - lp.shift(w)
    f["range_24h"] = np.log(p.rolling(24).max() / p.rolling(24).min())
    f["dd_7d"] = lp - np.log(p.rolling(168).max())
    f["up_7d"] = lp - np.log(p.rolling(168).min())
    v24 = v  # CoinGecko's volume is already a trailing 24h figure
    f["vol_ratio"] = np.log((v24 + 1) / (v24.rolling(168, min_periods=100).mean() + 1))
    f["vol_mcap"] = np.log((v24 + 1) / (m + 1))
    f["log_mcap"] = np.log10(m + 1)
    f["rank"] = c.get("rank") or 500        # for the by-size report only, not a feature
    f["p"], f["v"], f["m"] = p, v, m        # kept for the parity sample
    f["y"] = lp.shift(-H) - lp
    f["id"] = c["id"]
    return f


RAW = {}   # each coin's unfiltered hourly frame, for the parity sample


def load(path):
    frames, btc = [], None
    with open(path) as fh:
        for line in fh:
            c = json.loads(line)
            if c["symbol"].lower() in STABLE:
                continue
            f = coin_frame(c)
            if f is None:
                continue
            RAW[c["id"]] = f[["h", "p", "v", "m"]]
            if c["id"] == "bitcoin":
                btc = f[["rv_24h", "ret_24h"]].rename(columns={"rv_24h": "btc_rv_24h", "ret_24h": "btc_ret_24h"})
            frames.append(f)
    d = pd.concat(frames)
    d = d.join(btc, on="h") if btc is not None else d.assign(btc_rv_24h=np.nan, btc_ret_24h=np.nan)
    d["hour"] = d["h"] % 24
    d["dow"] = (d["h"] // 24 + 4) % 7   # 1970-01-01 was a Thursday
    # pegged and dead coins: no movement to forecast
    d = d[(d["rv_30d"] > 0.003) & d["rv_7d"].notna() & d["rv_24h"].notna()]
    d["scale"] = d["rv_7d"].clip(lower=0.005)
    d["z"] = d["y"] / d["scale"]
    return d.reset_index(drop=True)


def params():
    return dict(max_iter=300, learning_rate=0.05, max_leaf_nodes=31, min_samples_leaf=500, l2_regularization=1.0, random_state=7)


def export(model, name):
    trees = []
    for it in model._predictors:
        nd = it[0].nodes
        trees.append({"v": [round(float(x), 6) for x in nd["value"]], "f": nd["feature_idx"].astype(int).tolist(), "t": [float(x) for x in nd["num_threshold"]],
                      "m": nd["missing_go_to_left"].astype(int).tolist(), "l": nd["left"].astype(int).tolist(), "r": nd["right"].astype(int).tolist(), "leaf": nd["is_leaf"].astype(int).tolist()})
    return {"name": name, "baseline": float(np.ravel(model._baseline_prediction)[0]), "trees": trees}


def main(path, out):
    d = load(path)
    lab = d.dropna(subset=["z"])
    t_end = lab["h"].max()
    test = (lab["h"] > t_end - 30 * 24).to_numpy()                                  # the last 30 days: never seen in training
    cal = ((lab["h"] > t_end - 45 * 24) & (lab["h"] <= t_end - 30 * 24)).to_numpy()  # 15 days before that: sets the width
    trn = (lab["h"] <= t_end - 45 * 24 - H).to_numpy()                                # a day's gap, so no label overlaps
    X = lab[FEATS].replace([np.inf, -np.inf], np.nan)
    y = lab["y"].to_numpy()
    sc7 = lab["scale"].to_numpy()
    print(f"rows: train {trn.sum():,}  calibrate {cal.sum():,}  test {test.sum():,}  coins {lab['id'].nunique()}")

    # the model forecasts the size of the next 24h move (log |return|); the range is +-k of it, k set on the calibration
    # slice so that 80% of outcomes land inside
    t = np.log(np.abs(y) + 1e-4)
    m = HistGradientBoostingRegressor(loss="squared_error", **params()).fit(X[trn], t[trn])
    s_hat = np.exp(m.predict(X))
    k = float(np.quantile(np.abs(y[cal] / s_hat[cal]), 0.80))
    k_base = float(np.quantile(np.abs(y[cal] / sc7[cal]), 0.80))   # baseline: the last 7 days' volatility, width set the same way

    def wink(a, b, yy, alpha=0.2):   # interval score (lower is better): width plus a penalty for each miss
        return (b - a) + (2 / alpha) * np.maximum(a - yy, 0) + (2 / alpha) * np.maximum(yy - b, 0)

    def check(mask):
        yy, s, b7 = y[mask], s_hat[mask] * k, sc7[mask] * k_base
        return {"n": int(mask.sum()), "coverage": float((np.abs(yy) <= s).mean()), "below": float((yy < -s).mean()), "above": float((yy > s).mean()),
                "median_width": float(np.median(np.exp(s) - np.exp(-s))), "interval_score": float(wink(-s, s, yy).mean()),
                "baseline_coverage": float((np.abs(yy) <= b7).mean()), "baseline_median_width": float(np.median(np.exp(b7) - np.exp(-b7))),
                "baseline_interval_score": float(wink(-b7, b7, yy).mean())}

    res = {"model": "tellme-range-v1", "target": "80% range for the price 24 hours ahead", "method": "gradient-boosted forecast of the 24h move size, +-k",
           "coins": int(lab["id"].nunique()), "train_rows": int(trn.sum()), "test_days": 30, "k": k, "baseline_k": k_base, "test": check(test)}
    res["test"]["improvement_vs_baseline"] = 1 - res["test"]["interval_score"] / res["test"]["baseline_interval_score"]
    res["test_by_rank"] = {name: check(test & sel) for name, sel in {"top 50": (lab["rank"] <= 50).to_numpy(), "51-200": ((lab["rank"] > 50) & (lab["rank"] <= 200)).to_numpy(),
                                                                    "201-500": (lab["rank"] > 200).to_numpy()}.items()}
    print(json.dumps(res, indent=1))

    # ship: refit on everything labelled up to 15 days ago, set k on the last 15 days
    keep = (lab["h"] <= t_end - 15 * 24 - H).to_numpy()
    last = (lab["h"] > t_end - 15 * 24).to_numpy()
    mf = HistGradientBoostingRegressor(loss="squared_error", **params()).fit(X[keep], t[keep])
    kf = float(np.quantile(np.abs(y[last] / np.exp(mf.predict(X[last]))), 0.80))
    model = {"version": "tellme-range-v1", "features": FEATS, "k": kf, "baseline_k": k_base, "vol": export(mf, "log_move"), "check": res["test"]}   # baseline_k: a typical day, from 30-day volatility
    with open(f"{out}/tellme-range-v1-model.json", "w") as fh:
        json.dump(model, fh, separators=(",", ":"))
    with open(f"{out}/tellme-range-v1-results.json", "w") as fh:
        json.dump(res, fh, indent=1)
    sample = lab[test].groupby("id").tail(1).head(20)
    Xs = sample[FEATS].replace([np.inf, -np.inf], np.nan)
    nan = lambda v: None if pd.isna(v) or not np.isfinite(v) else float(v)
    parity = []
    for (_, r), pr in zip(sample.iterrows(), mf.predict(Xs)):
        f = RAW[r["id"]]
        hist = f[(f["h"] > r["h"] - 800) & (f["h"] <= r["h"])]   # unfiltered: the live series has every hour
        parity.append({"id": r["id"], "h": int(r["h"]), "h0": int(hist["h"].iloc[0]), "p": [nan(x) for x in hist["p"]], "v": [nan(x) for x in hist["v"]], "m": [nan(x) for x in hist["m"]],
                       "feats": {f: nan(r[f]) for f in FEATS}, "x": [nan(r[f]) for f in FEATS], "pred": float(pr)})
    with open(f"{out}/tellme-range-v1-parity.json", "w") as fh:
        json.dump(parity, fh)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
