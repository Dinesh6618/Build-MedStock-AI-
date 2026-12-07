"""Unit tests for the forecasting model and the FEFO stock simulation."""
from datetime import date, timedelta

import numpy as np

from app.ml.forecasting import MIN_HISTORY_FOR_ML, forecast_series
from app.services.analysis import BatchInfo, simulate


def _series(n=90, base=20.0, weekly=0.3, trend=0.0, seed=1):
    rng = np.random.default_rng(seed)
    t = np.arange(n)
    dows = t % 7
    mean = base * (1 + trend * t / n) * (1 + weekly * np.where(dows >= 5, -1, 0.4))
    return rng.poisson(mean).astype(float)


def test_forecast_beats_naive_on_holdout():
    y = _series(120, trend=0.5)
    train, test = y[:-14], y[-14:]
    fc = forecast_series(train, start_weekday=(len(train)) % 7, horizon=14)
    naive = np.full(14, train.mean())
    assert not fc.is_fallback
    assert np.abs(test - fc.mean[:14]).sum() <= np.abs(test - naive).sum() * 1.05
    assert fc.wape is not None and fc.wape < 0.5
    assert (fc.mean >= 0).all() and (fc.upper() >= fc.mean).all() and (fc.lower() <= fc.mean).all()


def test_short_history_uses_clearly_labelled_fallback():
    fc = forecast_series(np.array([5, 7, 6, 8, 5, 6, 9, 7], dtype=float), start_weekday=0)
    assert fc.is_fallback and fc.method == "fallback_average" and "FALLBACK" in fc.method_label.upper()
    assert fc.confidence in ("LOW", "VERY_LOW") and "history" in fc.note.lower()
    assert len(fc.mean) > 0 and np.isclose(fc.mean[0], 6.625)


def test_no_history_never_invents_demand():
    fc = forecast_series(np.zeros(0), start_weekday=0)
    assert fc.method == "no_data" and fc.mean.sum() == 0 and fc.confidence == "VERY_LOW"


def test_model_selection_threshold():
    assert MIN_HISTORY_FOR_ML == 28
    fc = forecast_series(_series(MIN_HISTORY_FOR_ML), start_weekday=0)
    assert not fc.is_fallback


def _b(i, qty, days, today):
    return BatchInfo(i, 1, 1, f"B{i}", qty, 0, today + timedelta(days=days), None, 1.0, "s")


def test_fefo_consumes_earliest_expiry_first_and_records_waste():
    today = date(2026, 1, 1)
    batches = [_b(1, 100, 10, today), _b(2, 100, 200, today)]
    res = simulate(batches, np.full(90, 5.0), [], today, horizon=30)
    # a batch is usable THROUGH its expiry date: days 0..10 = 11 days x 5 = 55 used, 45 expire unused
    assert round(res.waste[1]) == 45 and 2 not in res.waste
    assert res.stockout_day is None


def test_stockout_day_is_fractional_and_expired_stock_is_unusable():
    today = date(2026, 1, 1)
    res = simulate([_b(1, 5, 30, today)], np.full(30, 10.0), [], today, horizon=30)
    assert abs(res.stockout_day - 0.5) < 1e-6
    expired = simulate([_b(1, 500, -3, today)], np.full(30, 1.0), [], today, horizon=30)
    assert expired.stockout_day == 0.0


def test_incoming_supply_delays_stockout():
    today = date(2026, 1, 1)
    base = simulate([_b(1, 20, 90, today)], np.full(30, 5.0), [], today, horizon=30)
    with_po = simulate([_b(1, 20, 90, today)], np.full(30, 5.0), [(3, 200, None)], today, horizon=30)
    assert base.stockout_day is not None and with_po.stockout_day is None
