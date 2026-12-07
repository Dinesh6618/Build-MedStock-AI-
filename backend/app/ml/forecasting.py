"""Demand forecasting for medicine consumption.

For every (hospital, medicine) daily consumption series we fit four candidate
models and keep the one with the lowest error on a 14-day walk-forward hold-out:

    moving_average   flat mean of the last 14 days (baseline)
    weekday_profile  exponentially smoothed level x day-of-week factors
    damped_trend     Holt damped-trend smoothing x day-of-week factors
    ridge_regression scikit-learn Ridge on lag / rolling-mean / weekday features,
                     rolled forward recursively

A simpler model is preferred unless a more complex one improves hold-out WAPE
by more than 3%. When the history is too short for a meaningful back-test the
module falls back to a plainly-labelled average and says so in the output.

Uncertainty: the hold-out residual standard deviation is used to build an ~80%
band (+/-1.28 sigma). This is an approximation (errors are assumed roughly
independent and symmetric) and is *not* a clinical-grade interval.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from sklearn.linear_model import Ridge

HORIZON = 90
BACKTEST_DAYS = 14
MIN_HISTORY_FOR_ML = 28
Z80 = 1.2816

METHOD_LABELS = {
    "moving_average": "14-day moving average",
    "weekday_profile": "Weekday-profile exponential smoothing",
    "damped_trend": "Damped-trend (Holt) smoothing",
    "ridge_regression": "Ridge regression on lag features (scikit-learn)",
    "fallback_average": "FALLBACK - simple average of limited history",
    "no_data": "No consumption history",
}


@dataclass
class Forecast:
    method: str
    is_fallback: bool
    history_days: int
    mean: np.ndarray                     # daily point forecast, length HORIZON
    sigma: float                         # daily residual std (units)
    avg_daily_7: float
    avg_daily_30: float
    trend_pct: float
    wape: float | None = None
    mae: float | None = None
    candidates: dict[str, float] = field(default_factory=dict)
    confidence: str = "LOW"              # HIGH | MEDIUM | LOW | VERY_LOW
    note: str = ""

    @property
    def method_label(self) -> str:
        return METHOD_LABELS.get(self.method, self.method)

    def lower(self) -> np.ndarray:
        return np.clip(self.mean - Z80 * self.sigma, 0, None)

    def upper(self) -> np.ndarray:
        return self.mean + Z80 * self.sigma

    def expected_demand(self, days: int) -> float:
        return float(self.mean[:days].sum())

    def demand_band(self, days: int) -> tuple[float, float]:
        total = float(self.mean[:days].sum())
        spread = Z80 * self.sigma * np.sqrt(max(days, 1))
        return max(0.0, total - spread), total + spread


# ------------------------------------------------------------ primitives ---
def _dow_factors(y: np.ndarray, dows: np.ndarray) -> np.ndarray:
    """Multiplicative weekday factors from up to the last 8 weeks, shrunk toward 1."""
    y, dows = y[-56:], dows[-56:]
    overall = y.mean()
    factors = np.ones(7)
    if overall <= 0:
        return factors
    for d in range(7):
        sel = y[dows == d]
        if len(sel):
            raw = sel.mean() / overall
            weight = min(1.0, len(sel) / 6.0) * 0.8
            factors[d] = 1.0 + weight * (raw - 1.0)
    factors = np.clip(factors, 0.4, 2.0)
    return factors / factors.mean()


def _hist_dows(n: int, start_weekday: int) -> np.ndarray:
    """Weekday of each history day, given the weekday of the first forecast day."""
    return (start_weekday - n + np.arange(n)) % 7


def _fc_dows(horizon: int, start_weekday: int) -> np.ndarray:
    return (start_weekday + np.arange(horizon)) % 7


def _moving_average(y: np.ndarray, start_weekday: int, horizon: int) -> np.ndarray:
    return np.full(horizon, y[-14:].mean())


def _weekday_profile(y: np.ndarray, start_weekday: int, horizon: int) -> np.ndarray:
    dows = _hist_dows(len(y), start_weekday)
    f = _dow_factors(y, dows)
    deseason = y / f[dows]
    level = deseason[0]
    for v in deseason[1:]:
        level = 0.25 * v + 0.75 * level
    return np.clip(level * f[_fc_dows(horizon, start_weekday)], 0, None)


def _damped_trend(y: np.ndarray, start_weekday: int, horizon: int,
                  alpha: float = 0.3, beta: float = 0.1, phi: float = 0.9) -> np.ndarray:
    dows = _hist_dows(len(y), start_weekday)
    f = _dow_factors(y, dows)
    d = y / f[dows]
    level = d[:7].mean()
    trend = (d[7:14].mean() - d[:7].mean()) / 7.0 if len(d) >= 14 else 0.0
    for v in d[7:]:
        prev = level
        level = alpha * v + (1 - alpha) * (prev + phi * trend)
        trend = beta * (level - prev) + (1 - beta) * phi * trend
    steps = np.arange(1, horizon + 1)
    damp = np.cumsum(phi ** steps)
    path = level + damp * trend
    return np.clip(path * f[_fc_dows(horizon, start_weekday)], 0, None)


def _row(h: list, t: int, dow: int) -> list:
    """Feature row for predicting day `t` from the history list `h` (plain floats - fast in tight loops)."""
    r = [0.0] * 12
    r[0] = h[t - 1]
    r[1] = h[t - 2]
    r[2] = h[t - 7]
    r[3] = sum(h[t - 7:t]) / 7.0
    r[4] = sum(h[t - 14:t]) / 14.0
    r[5 + dow] = 1.0
    return r


def _ridge(y: np.ndarray, start_weekday: int, horizon: int) -> np.ndarray:
    n = len(y)
    scale = max(float(y.mean()), 1e-6)
    ys = (y / scale).tolist()
    dows = _hist_dows(n, start_weekday)
    X = np.array([_row(ys, t, int(dows[t])) for t in range(14, n)])
    model = Ridge(alpha=2.0).fit(X, np.array(ys[14:]))
    coef = model.coef_.tolist()
    intercept = float(model.intercept_)
    hist = list(ys)
    cap = 3.0 * max(max(ys[-28:]), 1.0)
    fdows = _fc_dows(horizon, start_weekday).tolist()
    out = []
    for i in range(horizon):
        t = len(hist)
        pred = (intercept + coef[0] * hist[t - 1] + coef[1] * hist[t - 2] + coef[2] * hist[t - 7]
                + coef[3] * (sum(hist[t - 7:t]) / 7.0) + coef[4] * (sum(hist[t - 14:t]) / 14.0)
                + coef[5 + fdows[i]])
        pred = min(max(pred, 0.0), cap)
        out.append(pred)
        hist.append(pred)
    return np.array(out) * scale


CANDIDATES = [
    ("moving_average", _moving_average, 1),
    ("weekday_profile", _weekday_profile, 14),
    ("damped_trend", _damped_trend, 21),
    ("ridge_regression", _ridge, 28),
]


def _wape(actual: np.ndarray, pred: np.ndarray) -> float:
    denom = float(np.abs(actual).sum())
    err = float(np.abs(actual - pred).sum())
    if denom <= 0:
        return 0.0 if err <= 1e-9 else 1.0
    return err / denom


def _trend_pct(y: np.ndarray) -> float:
    if len(y) < 28:
        return 0.0
    recent, prior = y[-14:].mean(), y[-28:-14].mean()
    if prior <= 0:
        return 0.0
    return float((recent - prior) / prior * 100.0)


# ------------------------------------------------------------- front door ---
def forecast_series(y: np.ndarray, start_weekday: int, horizon: int = HORIZON) -> Forecast:
    """Forecast daily demand for `horizon` days after the end of `y`.

    `y` is the chronological daily consumption (oldest first, ending yesterday).
    `start_weekday` is the weekday (Mon=0) of the first forecast day.
    """
    y = np.asarray(y, dtype=float)
    n = len(y)

    if n == 0:
        return Forecast("no_data", True, 0, np.zeros(horizon), 0.0, 0.0, 0.0, 0.0,
                        confidence="VERY_LOW",
                        note="No consumption history is recorded, so demand cannot be forecast.")

    avg7 = float(y[-7:].mean())
    avg30 = float(y[-30:].mean())

    if n < MIN_HISTORY_FOR_ML:
        recent = y[-28:]
        mean = float(recent.mean())
        sigma = float(recent.std(ddof=1)) if n >= 3 else 0.5 * mean
        return Forecast(
            "fallback_average", True, n, np.full(horizon, mean), sigma, avg7, avg30, 0.0,
            confidence="VERY_LOW" if n < 7 else "LOW",
            note=(f"Only {n} day(s) of history (<{MIN_HISTORY_FOR_ML} needed for the ML models). "
                  f"Using a simple average of available days - treat as a rough estimate."),
        )

    # ---- walk-forward hold-out to choose a model ----
    train, test = y[:-BACKTEST_DAYS], y[-BACKTEST_DAYS:]
    bt_start = (start_weekday - BACKTEST_DAYS) % 7
    scores: dict[str, float] = {}
    preds: dict[str, np.ndarray] = {}
    for name, fn, min_len in CANDIDATES:
        if len(train) < min_len + 7:
            continue
        try:
            p = fn(train, bt_start, BACKTEST_DAYS)
            if not np.all(np.isfinite(p)):
                continue
            preds[name] = p
            scores[name] = _wape(test, p)
        except Exception:  # a failing candidate must never break the pipeline
            continue

    if not scores:
        best = "moving_average"
        wape = mae = None
        sigma = float(y[-28:].std(ddof=1))
    else:
        best = None
        for name, _fn, _m in CANDIDATES:
            if name not in scores:
                continue
            if best is None or scores[name] < scores[best] * 0.97:
                best = name
        resid = test - preds[best]
        wape = scores[best]
        mae = float(np.abs(resid).mean())
        sigma = float(resid.std(ddof=1))

    fn = dict((n_, f_) for n_, f_, _ in CANDIDATES)[best]
    try:
        mean = fn(y, start_weekday, horizon)
        if not np.all(np.isfinite(mean)):
            raise ValueError("non-finite forecast")
    except Exception:
        best, mean = "moving_average", _moving_average(y, start_weekday, horizon)

    sigma = max(sigma, 0.3 * float(np.sqrt(max(float(mean.mean()), 0.01))))

    if wape is None:
        confidence = "LOW"
    elif n >= 60 and wape <= 0.30:
        confidence = "HIGH"
    elif wape <= 0.50:
        confidence = "MEDIUM"
    else:
        confidence = "LOW"

    note = (f"Model selected by {BACKTEST_DAYS}-day hold-out back-test "
            f"(WAPE {wape * 100:.0f}%)." if wape is not None else "Back-test unavailable; baseline used.")
    return Forecast(best, False, n, np.asarray(mean, dtype=float), sigma, avg7, avg30,
                    _trend_pct(y), wape, mae, {k: round(v, 4) for k, v in scores.items()},
                    confidence, note)
