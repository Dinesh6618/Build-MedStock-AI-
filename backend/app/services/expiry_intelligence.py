"""AI Feature 2 - Medicine expiry intelligence (FEFO).

Quantity "at risk" is not simply "everything that expires soon": it is the part
the hospital is *not forecast to dispense before the expiry date*, found by
simulating First-Expiry-First-Out depletion with the demand forecast
(see analysis.simulate). Expired stock is reported separately and is never
recommended for dispensing or transfer.
"""
from __future__ import annotations

import math
from collections import defaultdict
from datetime import timedelta

from .analysis import AnalysisContext
from .redistribution_engine import generate_recommendations

BUCKET_LABELS = {
    "EXPIRED": "Expired", "WITHIN_7": "Expiring within 7 days", "WITHIN_30": "Expiring in 8-30 days",
    "WITHIN_60": "Expiring in 31-60 days", "SAFE": "More than 60 days",
}


def bucket_for(days: int) -> str:
    if days < 0:
        return "EXPIRED"
    if days <= 7:
        return "WITHIN_7"
    if days <= 30:
        return "WITHIN_30"
    if days <= 60:
        return "WITHIN_60"
    return "SAFE"


def build_expiry_report(ctx: AnalysisContext, hospital_ids: set[int] | None = None,
                        bucket: str | None = None, hospital_id: int | None = None, q: str | None = None,
                        include_safe: bool = False) -> dict:
    today = ctx.today
    recs = [r for r in generate_recommendations(ctx) if r["trigger"] == "EXPIRY_PREVENTION"]
    rec_by_batch = {r["allocations"][0]["batch_id"]: r for r in recs}

    rows: list[dict] = []
    for key, blist in ctx.batches.items():
        h_id, m_id = key
        if hospital_ids is not None and h_id not in hospital_ids:
            continue
        pred = ctx.predictions.get(key)
        h, m = ctx.hospitals[h_id], ctx.medicines[m_id]
        live_sorted = sorted((b for b in blist if b.expiry_date >= today), key=lambda b: b.expiry_date)
        rank = {b.id: i + 1 for i, b in enumerate(live_sorted)}
        for b in blist:
            days = (b.expiry_date - today).days
            bkt = bucket_for(days)
            waste = 0
            if bkt == "EXPIRED":
                waste = b.quantity
            elif pred is not None:
                waste = min(b.free, int(math.ceil(pred.waste_by_batch.get(b.id, 0.0) - 1e-6)))
            rec = rec_by_batch.get(b.id)
            if bkt == "EXPIRED":
                action = "Quarantine and dispose per protocol. Expired stock must NOT be dispensed or transferred."
                transferable = False
            elif waste > 0 and rec:
                action = (f"Projected {waste} units unused before expiry. Propose transferring "
                          f"{rec['suggested_quantity']} units to {rec['destination']['name']} (approval required).")
                transferable = days >= 10
            elif waste > 0:
                action = (f"Projected {waste} units unused before expiry. Dispense first (FEFO); no safe "
                          f"redistribution target found - plan supplier return or controlled disposal.")
                transferable = False
            elif rank.get(b.id) == 1 and days <= 60:
                action = "Dispense first (FEFO) - forecast demand is expected to use this batch before expiry."
                transferable = days >= 30
            else:
                action = "No action needed."
                transferable = days >= 30
            price = b.unit_price or m.unit_price
            row = {
                "batch_id": b.id, "hospital_id": h.id, "hospital_name": h.name,
                "medicine_id": m.id, "medicine_code": m.code, "medicine_name": m.name, "category": m.category,
                "batch_number": b.batch_number, "quantity": b.quantity, "reserved": b.reserved,
                "expiry_date": b.expiry_date.isoformat(),
                "manufacturing_date": b.manufacturing_date.isoformat() if b.manufacturing_date else None,
                "days_to_expiry": days, "bucket": bkt, "bucket_label": BUCKET_LABELS[bkt],
                "unit_price": round(price, 2), "value": round(b.quantity * price, 2),
                "at_risk_quantity": int(waste), "at_risk_value": round(waste * price, 2),
                "fefo_rank": rank.get(b.id), "can_redistribute": bool(transferable and bkt != "EXPIRED"),
                "action": action,
                "redistribution_option": ({"recommendation_id": rec["id"], "destination": rec["destination"]["name"],
                                           "quantity": rec["suggested_quantity"]} if rec else None),
            }
            rows.append(row)

    rows.sort(key=lambda r: (r["days_to_expiry"], r["hospital_name"], r["medicine_name"]))

    # ------- summary over ALL scoped rows (before display filters) -------
    def blank():
        return {"batches": 0, "quantity": 0, "value": 0.0, "at_risk_quantity": 0, "at_risk_value": 0.0}

    buckets = {k: blank() for k in BUCKET_LABELS}
    by_hospital: dict[str, dict] = defaultdict(lambda: {k: 0.0 for k in ("expired_value", "within_7_value", "within_30_value", "within_60_value")})
    weekly: dict[int, dict] = defaultdict(lambda: {"quantity": 0, "value": 0.0})
    for r in rows:
        b = buckets[r["bucket"]]
        b["batches"] += 1
        b["quantity"] += r["quantity"]
        b["value"] += r["value"]
        b["at_risk_quantity"] += r["at_risk_quantity"]
        b["at_risk_value"] += r["at_risk_value"]
        hv = by_hospital[r["hospital_name"]]
        if r["bucket"] == "EXPIRED":
            hv["expired_value"] += r["value"]
        elif r["bucket"] == "WITHIN_7":
            hv["within_7_value"] += r["value"]
        elif r["bucket"] == "WITHIN_30":
            hv["within_30_value"] += r["value"]
        elif r["bucket"] == "WITHIN_60":
            hv["within_60_value"] += r["value"]
        if 0 <= r["days_to_expiry"] <= 62:
            wk = r["days_to_expiry"] // 7
            weekly[wk]["quantity"] += r["quantity"]
            weekly[wk]["value"] += r["value"]

    def cumulative(max_bucket_keys):
        out = blank()
        for k in max_bucket_keys:
            for f in out:
                out[f] += buckets[k][f]
        return {k: (round(v, 2) if isinstance(v, float) else v) for k, v in out.items()}

    for b in buckets.values():
        b["value"], b["at_risk_value"] = round(b["value"], 2), round(b["at_risk_value"], 2)

    expired_value = buckets["EXPIRED"]["value"]
    projected_waste_value = round(sum(buckets[k]["at_risk_value"] for k in ("WITHIN_7", "WITHIN_30", "WITHIN_60", "SAFE")), 2)
    summary = {
        "expired": cumulative(["EXPIRED"]),
        "within_7": cumulative(["WITHIN_7"]),
        "within_30": cumulative(["WITHIN_7", "WITHIN_30"]),
        "within_60": cumulative(["WITHIN_7", "WITHIN_30", "WITHIN_60"]),
        "buckets": buckets,
        "quantity_at_risk": sum(b["at_risk_quantity"] for b in buckets.values()),
        "financial_wastage": {
            "expired_stock_value": expired_value,
            "projected_wastage_value": projected_waste_value,
            "total": round(expired_value + projected_waste_value, 2),
            "note": ("Expired value is stock already unusable. Projected wastage is stock that FEFO simulation says "
                     "will not be dispensed before expiry unless redistributed."),
        },
        "redistribution_options": len(recs),
    }

    weekly_rows = [{"week": f"Week {i + 1}" if i else "This week", "quantity": weekly[i]["quantity"],
                    "value": round(weekly[i]["value"], 2)} for i in range(0, 9)]
    hospital_rows = [{"hospital": name, **{k: round(v, 2) for k, v in vals.items()}}
                     for name, vals in sorted(by_hospital.items())]

    # ------- display filters -------
    shown = rows
    if bucket:
        shown = [r for r in shown if r["bucket"] == bucket]
    elif not include_safe:
        shown = [r for r in shown if r["bucket"] != "SAFE"]
    if hospital_id:
        shown = [r for r in shown if r["hospital_id"] == hospital_id]
    if q:
        needle = q.lower()
        shown = [r for r in shown if needle in f"{r['medicine_name']} {r['batch_number']} {r['hospital_name']}".lower()]

    # FEFO dispensing order for pairs that have at least one near-expiry batch
    groups: dict[tuple, dict] = {}
    for r in rows:
        if r["bucket"] == "EXPIRED":
            continue
        g = groups.setdefault((r["hospital_id"], r["medicine_id"]), {
            "hospital_name": r["hospital_name"], "medicine_name": r["medicine_name"], "batches": [], "near": False})
        g["batches"].append({"batch_number": r["batch_number"], "quantity": r["quantity"],
                             "expiry_date": r["expiry_date"], "days_to_expiry": r["days_to_expiry"],
                             "fefo_rank": r["fefo_rank"]})
        if r["days_to_expiry"] <= 60:
            g["near"] = True
    fefo = [g for g in groups.values() if g["near"]][:30]

    return {
        "as_of": today.isoformat(), "summary": summary, "items": shown,
        "by_hospital": hospital_rows, "timeline": weekly_rows, "fefo_queue": fefo,
        "rules": ["FEFO: the batch with the earliest expiry date is dispensed first.",
                  "Expired medicines are never recommended for dispensing or transfer.",
                  f"Batches with < {ctx.cfg.min_remaining_shelf_life_days} days of shelf life on arrival are excluded "
                  f"from standard transfers; short-dated batches move only when the destination can use them before expiry."],
    }
