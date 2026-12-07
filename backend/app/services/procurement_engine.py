"""AI Feature 4 - Intelligent procurement planning.

For every hospital + medicine we compute an order-up-to level and compare it with
the *inventory position*:

    position = usable stock                       (unexpired, unreserved)
             + approved purchase orders / transfers still on the way
             + purchase orders & transfer proposals awaiting approval   (duplicate guard)
             - stock the FEFO simulation says will expire unused

    order-up-to = forecast demand over (lead time + order cycle) + safety stock   (capped at max stock)

If a redistribution recommendation could already cover (part of) the shortage,
procurement is reduced or deferred so the two do not duplicate each other.
Nothing is ordered automatically - a human raises and approves the purchase order.
"""
from __future__ import annotations

import math
from datetime import timedelta

import numpy as np

from .analysis import AnalysisContext, Prediction, RISK_ORDER
from .redistribution_engine import generate_recommendations


def _order_date(ctx: AnalysisContext, p: Prediction) -> tuple[object, bool]:
    """Latest sensible order date and whether delivery beats the stockout."""
    today = ctx.today
    lead = p.lead_time_days
    if p.stockout_date is not None:
        latest = p.stockout_date - timedelta(days=lead + 1)
        beats = (today + timedelta(days=lead)) <= p.stockout_date
    else:
        floor = max(p.reorder_point, p.min_stock)
        below = np.where(p.stock_path_mean <= floor)[0]
        latest = today + timedelta(days=int(below[0])) if len(below) else today
        beats = True
    return max(latest, today), beats


def generate_recommendations_procurement(ctx: AnalysisContext) -> list[dict]:
    if "procurement" in ctx.memo:
        return ctx.memo["procurement"]

    redistribution = generate_recommendations(ctx)
    potential: dict[tuple[int, int], int] = {}
    potential_src: dict[tuple[int, int], list[str]] = {}
    for r in redistribution:
        if r["trigger"] != "SHORTAGE":
            continue
        k = (r["destination"]["id"], r["medicine"]["id"])
        potential[k] = potential.get(k, 0) + r["suggested_quantity"]
        potential_src.setdefault(k, []).append(f"{r['source']['name']} ({r['suggested_quantity']})")

    out: list[dict] = []
    for key, p in ctx.predictions.items():
        if p.forecast_daily <= 0:
            continue
        med, hosp = ctx.medicines[p.medicine_id], ctx.hospitals[p.hospital_id]
        cfg = ctx.cfg
        lead = p.lead_time_days

        unused = int(sum(p.waste_by_batch.values()))
        position = max(0, p.usable_stock - unused) + p.incoming_qty + p.pending_inbound_qty
        trigger_level = max(p.reorder_point, p.min_stock)
        if position > trigger_level:
            continue

        order_up_to = int(math.ceil(p.forecast_daily * (lead + cfg.order_cycle_days) + p.safety_stock))
        order_up_to = max(order_up_to, p.min_stock)
        if p.max_stock:
            order_up_to = min(order_up_to, p.max_stock)
        gross = max(0, order_up_to - position)
        if gross <= 0:
            continue

        pot = potential.get(key, 0)
        net = max(0, gross - pot)
        pack = med.pack_size
        qty = int(math.ceil(net / pack) * pack) if net > 0 else 0
        if p.max_stock and (position + qty) > p.max_stock and qty > 0:
            qty = max(0, int(math.floor((p.max_stock - position) / pack) * pack)) or int(math.ceil(net / pack) * pack)

        if qty == 0:
            status = "DEFERRED_TO_REDISTRIBUTION"
        elif pot > 0:
            status = "PARTIAL_REDISTRIBUTION"
        else:
            status = "REQUIRED"

        order_by, beats = _order_date(ctx, p)
        urgent = order_by <= ctx.today
        risk = p.risk
        if risk in ("CRITICAL", "HIGH"):
            priority = risk
        elif risk == "MEDIUM":
            priority = "HIGH" if urgent else "MEDIUM"
        else:
            priority = "MEDIUM" if urgent and p.usable_stock < p.min_stock else "LOW"

        unit_cost = ctx.unit_price(p.hospital_id, p.medicine_id) or med.unit_price
        open_pos = [i for i in ctx.inbound.get(key, []) if i.kind == "PO"]

        parts = [
            f"{hosp.name} holds {p.usable_stock} usable units of {med.name}"
            + (f" ({unused} more are projected to expire unused)" if unused else "")
            + f" against forecast demand of {p.forecast_daily:.1f}/day"
            + (f" (trend {p.trend_pct:+.0f}% vs prior fortnight)" if abs(p.trend_pct) >= 10 else "") + ".",
            f"Inventory position {position} is at/below the reorder trigger {trigger_level} "
            f"(lead time {lead} d, safety stock {p.safety_stock}).",
            f"Order-up-to level {order_up_to} (demand over lead time + {cfg.order_cycle_days}-day cycle"
            + (", capped at max stock" if p.max_stock and order_up_to == p.max_stock else "") + f") gives a gross need of {gross}.",
        ]
        if open_pos:
            parts.append("Existing purchase orders already counted: "
                         + ", ".join(f"{i.ref} ({i.quantity}, {i.status.lower().replace('_', ' ')})" for i in open_pos) + ".")
        if pot > 0:
            parts.append(f"Redistribution can supply {pot} units ({'; '.join(potential_src[key])}), so the purchase is "
                         + ("deferred." if qty == 0 else f"reduced to the residual {net}."))
        if not beats:
            parts.append(f"WARNING: supplier lead time ({lead} d) is longer than the predicted time to stockout - "
                         f"bridge the gap with redistribution or an emergency purchase.")

        out.append({
            "hospital_id": hosp.id, "hospital_name": hosp.name,
            "medicine_id": med.id, "medicine_code": med.code, "medicine_name": med.name, "category": med.category,
            "unit": med.unit, "status": status, "priority": priority, "risk": risk,
            "usable_stock": p.usable_stock, "projected_unused": unused, "incoming_qty": p.incoming_qty,
            "pending_inbound_qty": p.pending_inbound_qty, "inventory_position": position,
            "forecast_daily": p.forecast_daily, "expected_demand_30": p.expected_demand_30,
            "reorder_point": p.reorder_point, "safety_stock": p.safety_stock, "min_stock": p.min_stock,
            "max_stock": p.max_stock, "order_up_to": order_up_to,
            "gross_requirement": gross, "redistribution_potential": pot,
            "recommended_quantity": qty, "pack_size": pack,
            "suggested_order_date": order_by.isoformat(), "order_now": bool(urgent),
            "expected_delivery_date": (order_by + timedelta(days=lead)).isoformat(),
            "lead_time_days": lead, "delivery_before_stockout": bool(beats),
            "stockout_date": p.stockout_date.isoformat() if p.stockout_date else None,
            "supplier": p.supplier or "Unassigned", "unit_cost": round(unit_cost, 2),
            "estimated_cost": round(qty * unit_cost, 2),
            "open_purchase_orders": [{"po_number": i.ref, "quantity": i.quantity, "status": i.status} for i in open_pos],
            "reason": " ".join(parts),
            "model_confidence": p.forecast.confidence,
        })

    out.sort(key=lambda r: (-RISK_ORDER.get(r["priority"], 0), r["suggested_order_date"], r["hospital_name"]))
    ctx.memo["procurement"] = out
    return out
