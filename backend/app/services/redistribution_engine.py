"""AI Feature 3 - Smart resource redistribution.

Workflow (per the project brief):
  1. find hospitals with predicted shortages            (stockout model)
  2. find nearby hospitals with surplus                 (retain-level rule)
  3. check medicine compatibility & batch details       (same catalogue item, FEFO batches)
  4. check expiry dates                                 (never expired; shelf-life on arrival)
  5. check the supplier's minimum stock                 (never dip below the retain level)
  6. estimate transport distance / time                 (haversine x road factor)
  7. compute the safe transferable quantity
  8. generate recommendations (humans approve - nothing moves automatically)

A supplying hospital must always keep:
      retain = max(min_stock, forecast_daily x (lead_time + safety_days) + safety_stock)
so a transfer can never create a new shortage at the source.
"""
from __future__ import annotations

import math
from collections import defaultdict
from datetime import timedelta

from .analysis import AnalysisContext, BatchInfo, PairKey, Prediction, RISK_ORDER

SHORTAGE_RISKS = ("CRITICAL", "HIGH", "MEDIUM")
SHORT_DATED_MIN_DAYS = 14        # absolute floor for relaxed (short-dated) transfers
SHORT_DATED_CONSUME_RATIO = 0.8  # destination must be able to use the batch with 20% margin


class TransferValidationError(ValueError):
    """Raised when a proposed transfer breaks a business rule."""


# ------------------------------------------------------------- core maths ---
def retain_level(ctx: AnalysisContext, p: Prediction) -> int:
    cover = p.lead_time_days + ctx.cfg.safety_days
    need = p.forecast_daily * cover + p.safety_stock
    return int(math.ceil(max(p.min_stock, need)))


def pending_outbound(ctx: AnalysisContext, source_id: int, medicine_id: int, exclude_id: int | None = None) -> int:
    """Units already promised in PENDING proposals (not yet reserved)."""
    return sum(t.quantity for t in ctx.open_transfers_for(source=source_id, medicine_id=medicine_id)
               if t.status == "PENDING" and t.id != exclude_id)


def transferable_quantity(ctx: AnalysisContext, sp: Prediction, exclude_id: int | None = None) -> int:
    """Units the source can release without creating its own shortage."""
    if sp.risk in SHORTAGE_RISKS or sp.risk_score >= RISK_ORDER["MEDIUM"]:
        return 0
    free = sp.usable_stock - pending_outbound(ctx, sp.hospital_id, sp.medicine_id, exclude_id)
    return max(0, free - retain_level(ctx, sp))


def required_quantity(ctx: AnalysisContext, p: Prediction) -> int:
    """Units a shortage hospital needs to get back to a safe position."""
    target = p.reorder_point + int(math.ceil(p.forecast_daily * ctx.cfg.transfer_cover_days))
    target = max(target, p.min_stock)
    if p.max_stock:
        target = min(target, p.max_stock)
    position = p.usable_stock + p.incoming_qty + p.pending_inbound_qty
    return max(0, int(math.ceil(target - position)))


def _eligible_capacity(ctx: AnalysisContext, b: BatchInfo, arrival_days: float, dest_daily: float) -> tuple[int, int, bool]:
    """(max units of this batch we may send, days of shelf life left on arrival, standard_rule)."""
    left_on_arrival = (b.expiry_date - ctx.today).days - arrival_days
    if left_on_arrival < 1:
        return 0, int(left_on_arrival), False
    standard = left_on_arrival >= ctx.cfg.min_remaining_shelf_life_days
    if standard:
        return b.free, int(left_on_arrival), True
    if left_on_arrival >= SHORT_DATED_MIN_DAYS and dest_daily > 0:
        # relaxed rule: only what the destination will realistically use before expiry
        cap = int(math.floor(dest_daily * SHORT_DATED_CONSUME_RATIO * left_on_arrival))
        return min(b.free, cap), int(left_on_arrival), False
    return 0, int(left_on_arrival), False


def plan_allocation(ctx: AnalysisContext, source_id: int, medicine_id: int, want: int, eta_hours: float,
                    dest_daily: float, batch_used: dict[int, int] | None = None) -> list[dict]:
    """FEFO allocation across the source's eligible, non-expired batches."""
    batch_used = batch_used if batch_used is not None else {}
    arrival_days = eta_hours / 24.0
    allocs: list[dict] = []
    remaining = want
    for b in ctx.usable_batches((source_id, medicine_id)):
        if remaining <= 0:
            break
        cap, left, standard = _eligible_capacity(ctx, b, arrival_days, dest_daily)
        cap = min(cap, b.free - batch_used.get(b.id, 0))
        if cap <= 0:
            continue
        take = min(cap, remaining)
        allocs.append({
            "batch_id": b.id, "batch_number": b.batch_number, "quantity": take,
            "expiry_date": b.expiry_date.isoformat(), "days_to_expiry": (b.expiry_date - ctx.today).days,
            "days_left_on_arrival": left, "rule": "standard" if standard else "short-dated (consumable before expiry)",
            "unit_price": b.unit_price,
        })
        remaining -= take
    return allocs


# ----------------------------------------------------------- text helpers ---
def _fmt_days(d: float | None) -> str:
    return "beyond the 90-day horizon" if d is None else f"~{d:.1f} days"


def _needs_cold_chain(med) -> bool:
    return med.category == "Vaccine" or "insulin" in med.name.lower()


def _build_checks(ctx: AnalysisContext, sp: Prediction, dp: Prediction, qty: int, allocs: list[dict],
                  km: float, hours: float, on_time: bool, retain: int, trigger: str) -> list[dict]:
    med = ctx.medicines[sp.medicine_id]
    after = sp.usable_stock - qty
    cover_after = (after / sp.forecast_daily) if sp.forecast_daily > 0 else None
    earliest = min(allocs, key=lambda a: a["days_left_on_arrival"]) if allocs else None
    checks = [
        {"name": "Medicine compatibility",
         "passed": True,
         "detail": f"Same catalogue item at both sites: {med.name} ({med.code}), unit {med.unit}."},
        {"name": "Expiry & batch safety",
         "passed": bool(allocs) and all(a["days_left_on_arrival"] >= 1 for a in allocs),
         "detail": (f"{len(allocs)} batch(es) allocated FEFO; none expired; shortest shelf life on arrival is "
                    f"{earliest['days_left_on_arrival']} days (batch {earliest['batch_number']}).") if earliest
         else "No eligible batch."},
        {"name": "Source minimum stock preserved",
         "passed": after >= retain,
         "detail": (f"Source keeps {after} units after transfer; required retain level is {retain} "
                    f"(min stock {sp.min_stock}"
                    + (f", ~{cover_after:.0f} days of forecast cover" if cover_after is not None else "") + ").")},
        {"name": "Transport feasibility",
         "passed": km <= ctx.cfg.max_transfer_distance_km and (on_time or trigger != "SHORTAGE"),
         "detail": (f"Estimated {km} km road distance, ~{hours} h door-to-door"
                    + (f"; arrives before projected stockout ({_fmt_days(dp.days_to_stockout)})."
                       if on_time else "; WARNING: may arrive after the projected stockout - consider an emergency courier.")
                    if trigger == "SHORTAGE" else f"Estimated {km} km road distance, ~{hours} h door-to-door.")},
        {"name": "No duplicate proposal", "passed": True,
         "detail": "No open transfer exists for this medicine between these hospitals."},
    ]
    if _needs_cold_chain(med):
        checks.append({"name": "Cold-chain handling", "passed": True,
                       "detail": f"{med.name} must travel at 2-8 C. Confirm a validated refrigerated carrier before dispatch; "
                                 f"estimated transit ~{hours} h."})
    return checks


def _shortage_reason(ctx, dp: Prediction, sp: Prediction, qty: int, required: int, retain: int,
                     transferable: int, km: float, hours: float, on_time: bool) -> str:
    d_h, s_h, med = ctx.hospitals[dp.hospital_id], ctx.hospitals[sp.hospital_id], ctx.medicines[dp.medicine_id]
    if dp.usable_stock <= 0:
        lead = f"{d_h.name} has no usable {med.name} in stock"
    else:
        lead = (f"{d_h.name} is projected to run out of {med.name} in {_fmt_days(dp.days_to_stockout)}"
                f" ({dp.stockout_date.isoformat() if dp.stockout_date else 'n/a'})")
    return (f"{lead}: usable stock {dp.usable_stock} vs forecast demand {dp.forecast_daily:.1f}/day "
            f"(risk {dp.risk}). It needs about {required} units to restore a safe position. "
            f"{s_h.name} holds {sp.usable_stock} usable units against forecast demand of "
            f"{sp.forecast_daily:.1f}/day; after retaining {retain} units (min stock {sp.min_stock} + "
            f"{ctx.cfg.safety_days} days' cover + safety stock) it can safely release {transferable}. "
            f"Proposed: {qty} units over ~{km} km (~{hours} h)"
            + ("." if on_time else ", but arrival may follow the projected stockout."))


# ---------------------------------------------------------------- engine ---
def generate_recommendations(ctx: AnalysisContext) -> list[dict]:
    if "redistribution" in ctx.memo:
        return ctx.memo["redistribution"]

    recs: list[dict] = []
    committed: dict[PairKey, int] = defaultdict(int)     # units promised from a source in this run
    batch_used: dict[int, int] = defaultdict(int)
    open_pairs = {(t.source_id, t.dest_id, t.medicine_id) for t in ctx.open_transfers}

    # ---------- pass 1: shortage-driven ----------
    needs = [p for p in ctx.predictions.values() if p.risk in SHORTAGE_RISKS and p.forecast_daily > 0]
    needs.sort(key=lambda p: (-p.risk_score, p.days_to_stockout if p.days_to_stockout is not None else 9999))

    for dp in needs:
        required = required_quantity(ctx, dp)
        if required <= 0:
            continue
        candidates = []
        for s_id in ctx.hospitals:
            if s_id == dp.hospital_id:
                continue
            sp = ctx.predictions.get((s_id, dp.medicine_id))
            if sp is None or (s_id, dp.hospital_id, dp.medicine_id) in open_pairs:
                continue
            km, hours = ctx.distance(s_id, dp.hospital_id)
            if km > ctx.cfg.max_transfer_distance_km:
                continue
            avail = transferable_quantity(ctx, sp) - committed[sp.key]
            if avail <= 0:
                continue
            on_time = dp.days_to_stockout is None or (hours / 24.0) <= max(dp.days_to_stockout, 1.0)
            candidates.append((0 if on_time else 1, km, -avail, sp, km, hours, on_time, avail))
        candidates.sort(key=lambda c: c[:3])

        remaining = required
        for _a, _b, _c, sp, km, hours, on_time, avail in candidates:
            if remaining <= 0:
                break
            want = min(remaining, avail)
            allocs = plan_allocation(ctx, sp.hospital_id, sp.medicine_id, want, hours, dp.forecast_daily, batch_used)
            qty = sum(a["quantity"] for a in allocs)
            if qty <= 0:
                continue
            retain = retain_level(ctx, sp)
            transferable = transferable_quantity(ctx, sp)
            for a in allocs:
                batch_used[a["batch_id"]] += a["quantity"]
            committed[sp.key] += qty
            remaining -= qty
            recs.append(_make_rec(ctx, "SHORTAGE", dp, sp, qty, required, retain, transferable, km, hours, on_time,
                                  allocs, dp.risk,
                                  _shortage_reason(ctx, dp, sp, qty, required, retain, transferable, km, hours, on_time)))

    # ---------- pass 2: expiry-prevention (surplus that would otherwise be wasted) ----------
    for key, sp in ctx.predictions.items():
        for b in ctx.batches.get(key, []):
            waste = sp.waste_by_batch.get(b.id, 0.0)
            days_left = (b.expiry_date - ctx.today).days
            if waste < 1 or days_left < 10 or days_left > 75:
                continue
            avail_waste = int(math.floor(waste)) - batch_used.get(b.id, 0)
            if avail_waste < 1:
                continue
            options = []
            for d_id in ctx.hospitals:
                if d_id == sp.hospital_id:
                    continue
                dp = ctx.predictions.get((d_id, sp.medicine_id))
                if dp is None or dp.forecast_daily <= 0 or (sp.hospital_id, d_id, sp.medicine_id) in open_pairs:
                    continue
                km, hours = ctx.distance(sp.hospital_id, d_id)
                if km > ctx.cfg.max_transfer_distance_km:
                    continue
                left_arr = days_left - hours / 24.0
                if left_arr < SHORT_DATED_MIN_DAYS:
                    continue
                absorb = int(math.floor(dp.forecast_daily * SHORT_DATED_CONSUME_RATIO * (left_arr - 2))
                             ) - dp.usable_stock - dp.incoming_qty - dp.pending_inbound_qty
                if dp.max_stock:
                    absorb = min(absorb, dp.max_stock - dp.usable_stock - dp.incoming_qty - dp.pending_inbound_qty)
                if absorb >= 1:
                    options.append((km, hours, dp, absorb))
            options.sort(key=lambda o: (o[0], -o[3]))
            for km, hours, dp, absorb in options:
                if avail_waste < 1:
                    break
                want = min(avail_waste, absorb, b.free - batch_used.get(b.id, 0))
                if want < 1:
                    continue
                left_arr = days_left - hours / 24.0
                allocs = [{
                    "batch_id": b.id, "batch_number": b.batch_number, "quantity": int(want),
                    "expiry_date": b.expiry_date.isoformat(), "days_to_expiry": days_left,
                    "days_left_on_arrival": int(left_arr), "rule": "short-dated (consumable before expiry)",
                    "unit_price": b.unit_price,
                }]
                batch_used[b.id] += int(want)
                avail_waste -= int(want)
                s_h, d_h, med = ctx.hospitals[sp.hospital_id], ctx.hospitals[dp.hospital_id], ctx.medicines[sp.medicine_id]
                reason = (f"{s_h.name} is projected to waste about {int(math.floor(waste))} units of {med.name} "
                          f"(batch {b.batch_number}, expires {b.expiry_date.isoformat()} in {days_left} days) because "
                          f"its forecast demand ({sp.forecast_daily:.1f}/day) cannot use the stock in time. "
                          f"{d_h.name} uses {dp.forecast_daily:.1f}/day and can absorb ~{absorb} units before the expiry date. "
                          f"Moving {int(want)} units (~{km} km, ~{hours} h) avoids wastage of "
                          f"INR {int(want) * b.unit_price:,.0f}.")
                recs.append(_make_rec(ctx, "EXPIRY_PREVENTION", dp, sp, int(want), int(want),
                                      retain_level(ctx, sp), int(math.floor(waste)), km, hours, True, allocs,
                                      "HIGH" if days_left <= 21 else "MEDIUM", reason))

    recs.sort(key=lambda r: (-RISK_ORDER.get(r["priority"], 0), r["destination"]["days_to_stockout"] or 9999,
                             r["distance_km"]))
    ctx.memo["redistribution"] = recs
    return recs


def _make_rec(ctx: AnalysisContext, trigger: str, dp: Prediction, sp: Prediction, qty: int, required: int,
              retain: int, transferable: int, km: float, hours: float, on_time: bool, allocs: list[dict],
              priority: str, reason: str) -> dict:
    s_h, d_h, med = ctx.hospitals[sp.hospital_id], ctx.hospitals[dp.hospital_id], ctx.medicines[sp.medicine_id]
    earliest = min(a["expiry_date"] for a in allocs)
    after_src = sp.usable_stock - qty
    unit_price = ctx.unit_price(sp.hospital_id, sp.medicine_id)
    checks = _build_checks(ctx, sp, dp, qty, allocs, km, hours, on_time, retain, trigger)
    return {
        "id": f"{sp.hospital_id}-{dp.hospital_id}-{sp.medicine_id}" + ("" if trigger == "SHORTAGE" else f"-x{allocs[0]['batch_id']}"),
        "trigger": trigger,
        "priority": priority,
        "medicine": {"id": med.id, "code": med.code, "name": med.name, "category": med.category, "unit": med.unit},
        "source": {"id": s_h.id, "name": s_h.name, "city": s_h.city, "lat": s_h.lat, "lng": s_h.lng,
                   "available_quantity": sp.usable_stock, "forecast_daily": sp.forecast_daily,
                   "min_stock": sp.min_stock, "retain_level": retain, "transferable_quantity": transferable,
                   "stock_after_transfer": after_src,
                   "days_cover_after": round(after_src / sp.forecast_daily, 1) if sp.forecast_daily > 0 else None,
                   "risk": sp.risk},
        "destination": {"id": d_h.id, "name": d_h.name, "city": d_h.city, "lat": d_h.lat, "lng": d_h.lng,
                        "available_quantity": dp.usable_stock, "forecast_daily": dp.forecast_daily,
                        "avg_daily_consumption": dp.avg_daily_30, "min_stock": dp.min_stock,
                        "days_to_stockout": dp.days_to_stockout,
                        "stockout_date": dp.stockout_date.isoformat() if dp.stockout_date else None,
                        "risk": dp.risk, "required_quantity": required,
                        "days_cover_after": round((dp.usable_stock + qty) / dp.forecast_daily, 1)
                        if dp.forecast_daily > 0 else None},
        "suggested_quantity": int(qty),
        "estimated_value": round(qty * unit_price, 2),
        "allocations": allocs,
        "earliest_expiry": earliest,
        "distance_km": km, "eta_hours": hours, "on_time": bool(on_time),
        "reason": reason,
        "checks": checks,
        "all_checks_passed": all(c["passed"] for c in checks),
    }


# ------------------------------------------------------------ validation ---
def evaluate_transfer(ctx: AnalysisContext, source_id: int, dest_id: int, medicine_id: int, quantity: int,
                      exclude_transfer_id: int | None = None) -> dict:
    """Validate a proposed transfer against every business rule (server-side).

    Returns the allocation plan, or raises TransferValidationError.
    """
    if quantity is None or quantity < 1:
        raise TransferValidationError("Transfer quantity must be at least 1.")
    if source_id == dest_id:
        raise TransferValidationError("Source and destination hospitals must be different.")
    if source_id not in ctx.hospitals or dest_id not in ctx.hospitals:
        raise TransferValidationError("Both hospitals must exist and be active.")
    if medicine_id not in ctx.medicines:
        raise TransferValidationError("Unknown or inactive medicine.")
    sp = ctx.predictions.get((source_id, medicine_id))
    if sp is None or sp.usable_stock <= 0:
        raise TransferValidationError("The source hospital has no usable (unexpired, unreserved) stock of this medicine.")
    dp = ctx.predictions.get((dest_id, medicine_id))

    for t in ctx.open_transfers:
        if (t.source_id, t.dest_id, t.medicine_id) == (source_id, dest_id, medicine_id) and t.id != exclude_transfer_id:
            raise TransferValidationError(
                f"A transfer for this medicine between these hospitals is already open ({t.reference}, {t.status}).")

    km, hours = ctx.distance(source_id, dest_id)
    if km > ctx.cfg.max_transfer_distance_km:
        raise TransferValidationError(
            f"Estimated distance {km} km exceeds the maximum redistribution radius "
            f"({ctx.cfg.max_transfer_distance_km:.0f} km).")

    max_qty = transferable_quantity(ctx, sp, exclude_transfer_id)
    retain = retain_level(ctx, sp)
    if sp.risk_score >= RISK_ORDER["MEDIUM"]:
        raise TransferValidationError(
            f"The source hospital has its own predicted shortage ({sp.risk}); it cannot supply this medicine.")
    if quantity > max_qty:
        raise TransferValidationError(
            f"Requested {quantity} exceeds the safe transferable quantity of {max_qty}. The source must retain "
            f"{retain} units (minimum stock / forecast cover) of its {sp.usable_stock} usable units.")

    if dp is not None and dp.max_stock:
        room = dp.max_stock - dp.usable_stock - dp.incoming_qty - dp.pending_inbound_qty
        if quantity > room:
            raise TransferValidationError(
                f"Transfer would exceed the destination's maximum stock level ({dp.max_stock}); room for only {max(room, 0)} units.")

    dest_daily = dp.forecast_daily if dp else 0.0
    allocs = plan_allocation(ctx, source_id, medicine_id, quantity, hours, dest_daily)
    got = sum(a["quantity"] for a in allocs)
    if got < quantity:
        raise TransferValidationError(
            f"Only {got} units are eligible after expiry / shelf-life rules (expired and too-short-dated batches "
            f"are never transferred).")
    return {"allocations": allocs, "distance_km": km, "eta_hours": hours, "max_transferable": max_qty,
            "retain_level": retain, "source": sp, "destination": dp}


# --------------------------------------------------------------- surplus ---
def list_surplus(ctx: AnalysisContext) -> list[dict]:
    out = []
    for key, sp in ctx.predictions.items():
        t = transferable_quantity(ctx, sp)
        if t <= 0:
            continue
        # eligible (non-expired, long-enough shelf life) units only
        elig = sum(max(0, min(b.free, _eligible_capacity(ctx, b, 0.5, sp.forecast_daily or 1)[0]))
                   for b in ctx.usable_batches(key))
        t = min(t, elig)
        if t <= 0:
            continue
        h, m = ctx.hospitals[sp.hospital_id], ctx.medicines[sp.medicine_id]
        demand_sites = sum(1 for (hh, mm), dp in ctx.predictions.items()
                           if mm == sp.medicine_id and hh != sp.hospital_id and dp.risk in SHORTAGE_RISKS
                           and ctx.distance(sp.hospital_id, hh)[0] <= ctx.cfg.max_transfer_distance_km)
        nearest = min((b.expiry_date for b in ctx.usable_batches(key)), default=None)
        out.append({
            "hospital_id": h.id, "hospital_name": h.name, "hospital_city": h.city,
            "medicine_id": m.id, "medicine_code": m.code, "medicine_name": m.name, "category": m.category,
            "usable_stock": sp.usable_stock, "forecast_daily": sp.forecast_daily,
            "days_cover": sp.days_cover_forecast, "min_stock": sp.min_stock, "max_stock": sp.max_stock,
            "retain_level": retain_level(ctx, sp), "transferable_quantity": int(t),
            "overstock": sp.stock_status == "OVERSTOCK",
            "nearest_expiry": nearest.isoformat() if nearest else None,
            "hospitals_in_need_nearby": demand_sites,
            "estimated_value": round(t * ctx.unit_price(h.id, m.id), 2),
        })
    out.sort(key=lambda r: (-r["hospitals_in_need_nearby"], -r["transferable_quantity"]))
    return out
