"""AI Feature 5 - explainable decision assistant.

Deliberately NOT a free-text language model: every sentence is assembled from
numbers in the analysis context (forecast, stock simulation, redistribution and
procurement engines), so nothing can be invented. A small keyword/fuzzy parser
maps a typed question to a hospital + medicine; the answer lists the evidence
("facts") it used.
"""
from __future__ import annotations

import difflib
import re
from datetime import date

from .analysis import AnalysisContext, Prediction, RISK_ORDER
from .procurement_engine import generate_recommendations_procurement
from .redistribution_engine import (
    SHORTAGE_RISKS, generate_recommendations, list_surplus, required_quantity, retain_level,
)

GENERIC_HOSPITAL_WORDS = {"hospital", "community", "medical", "centre", "center", "care", "district", "multispecialty",
                          "general", "health", "rural", "regional", "primary", "clinic", "the", "of", "and"}
STOP = {"why", "will", "would", "run", "out", "of", "the", "at", "in", "is", "are", "what", "which", "how", "much",
        "does", "do", "need", "needs", "shortage", "stock", "for", "to", "from", "a", "an", "and", "on", "be", "can",
        "should", "we", "i", "my", "hospital", "medicine", "explain", "tell", "me", "about", "show"}


def _d(value: date | None) -> str:
    return value.strftime("%d %b %Y") if value else "n/a"


def _days(value: float | None) -> str:
    return "not within the 90-day horizon" if value is None else f"about {value:.1f} day(s)"


# ----------------------------------------------------------------- parsing ---
def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def match_medicine(ctx: AnalysisContext, text: str):
    t = " " + " ".join(_words(text)) + " "
    best, best_len = None, 0
    for m in ctx.medicines.values():
        candidates = {m.name.lower(), m.generic_name.lower(), m.code.lower(),
                      " ".join(_words(m.name)[:1]), " ".join(_words(m.generic_name)[:1])}
        for c in candidates:
            c = " ".join(_words(c))
            if len(c) >= 3 and f" {c} " in t and len(c) > best_len:
                best, best_len = m, len(c)
    if best:
        return best
    # typo tolerance on single words
    firsts = {}
    for m in ctx.medicines.values():
        for c in (" ".join(_words(m.name)[:1]), " ".join(_words(m.generic_name)[:1])):
            if len(c) >= 4:
                firsts[c] = m
    for w in _words(text):
        if len(w) >= 4 and w not in STOP:
            close = difflib.get_close_matches(w, list(firsts), n=1, cutoff=0.82)
            if close:
                return firsts[close[0]]
    return None


def match_hospital(ctx: AnalysisContext, text: str):
    t = " ".join(_words(text))
    for h in ctx.hospitals.values():
        if h.name.lower() in t or h.code.lower() in _words(text):
            return h
    for h in ctx.hospitals.values():
        keys = [w for w in _words(h.name) + _words(h.city) if len(w) >= 4 and w not in GENERIC_HOSPITAL_WORDS]
        if any(k in _words(text) for k in keys):
            return h
    words = [w for w in _words(text) if len(w) >= 5 and w not in STOP]
    vocab = {}
    for h in ctx.hospitals.values():
        for w in _words(h.name) + _words(h.city):
            if len(w) >= 5 and w not in GENERIC_HOSPITAL_WORDS:
                vocab[w] = h
    for w in words:
        close = difflib.get_close_matches(w, list(vocab), n=1, cutoff=0.84)
        if close:
            return vocab[close[0]]
    return None


def detect_focus(text: str) -> str:
    t = text.lower()
    if re.search(r"expir|waste|shelf", t):
        return "expiry"
    if re.search(r"procure|purchase|order|buy|supplier", t):
        return "procurement"
    if re.search(r"transfer|redistribut|surplus|nearby|borrow|who has|which hospital", t):
        return "redistribution"
    if re.search(r"how much|quantity|required|need", t):
        return "required"
    return "why"


# ------------------------------------------------------------- explanation ---
def explain_pair(ctx: AnalysisContext, hospital_id: int, medicine_id: int, focus: str = "why") -> dict | None:
    p = ctx.predictions.get((hospital_id, medicine_id))
    if p is None:
        return None
    h, m, fc, cfg = ctx.hospitals[hospital_id], ctx.medicines[medicine_id], p.forecast, ctx.cfg
    sections: list[dict] = []
    actions: list[dict] = []

    # 1 - why
    if p.risk in ("SAFE", "LOW") and p.days_to_stockout is None:
        why = (f"{h.name} is not expected to run out of {m.name} within the 90-day forecast window. Usable stock is "
               f"{p.usable_stock} units against forecast demand of {p.forecast_daily:.1f}/day"
               + (f" (about {p.days_cover_forecast:.0f} days of cover)" if p.days_cover_forecast else "")
               + f". Risk level: {p.risk}.")
        if p.stock_status == "BELOW_MIN":
            why += f" Stock is below the configured minimum level of {p.min_stock}, so keep it under review."
        if p.stock_status == "OVERSTOCK":
            why += f" Stock exceeds the maximum level of {p.max_stock}: this hospital is a candidate source for redistribution."
    else:
        when = f"in {_days(p.days_to_stockout)} (around {_d(p.stockout_date)})" if p.days_to_stockout is not None else "soon"
        trend = ""
        if abs(p.trend_pct) >= 10:
            trend = f", {'rising' if p.trend_pct > 0 else 'falling'} {abs(p.trend_pct):.0f}% versus the prior fortnight"
        why = (f"{h.name} may run out of {m.name} {when} because its average daily consumption "
               f"({p.avg_daily_30:.1f} units/day over the last 30 days; forecast {p.forecast_daily:.1f}/day{trend}) is high "
               f"relative to its usable stock of {p.usable_stock} units"
               + (f" ({p.days_remaining:.1f} days at the current rate)" if p.days_remaining is not None else "") + ".")
        if p.incoming_qty:
            why += f" {p.incoming_qty} unit(s) of approved incoming supply are already counted."
        else:
            why += " No approved incoming supply is scheduled."
        if p.days_to_stockout_early is not None and p.days_to_stockout_late != p.days_to_stockout:
            why += (f" Allowing for forecast uncertainty the stockout window is {_d(p.stockout_date_early)} to "
                    f"{_d(p.stockout_date_late) if p.stockout_date_late else 'later than 90 days'}.")
        if p.days_to_stockout is not None and p.lead_time_days > p.days_to_stockout:
            why += (f" The supplier lead time ({p.lead_time_days} days) is longer than the time to stockout, so a normal "
                    f"purchase order cannot arrive in time.")
        unused = int(sum(p.waste_by_batch.values()))
        if unused:
            why += f" Additionally {unused} unit(s) are projected to expire before use, reducing effective stock."
        why += f" Risk level: {p.risk}."
    sections.append({"key": "why", "title": "Why this may happen", "text": why})

    # 2 - hospital
    sections.append({"key": "hospital", "title": "Affected hospital",
                     "text": f"{h.name} ({h.city}, {h.hospital_type}). Stock status: {p.stock_status.replace('_', ' ').lower()} "
                             f"(minimum {p.min_stock}, maximum {p.max_stock}, supplier lead time {p.lead_time_days} days)."})

    # 3 - required
    required = required_quantity(ctx, p) if p.risk in SHORTAGE_RISKS else 0
    if required > 0:
        target = max(p.reorder_point + int(round(p.forecast_daily * cfg.transfer_cover_days)), p.min_stock)
        req_text = (f"About {required} units are required to return to a safe position: the target is {target} units "
                    f"(reorder point {p.reorder_point} = {p.lead_time_days} days of forecast demand + {p.safety_stock} safety stock, "
                    f"plus {cfg.transfer_cover_days} days of cover) versus an inventory position of "
                    f"{p.usable_stock + p.incoming_qty + p.pending_inbound_qty} units.")
    elif p.risk in SHORTAGE_RISKS:
        req_text = ("Current usable stock, approved supply and pending proposals already cover the target level; "
                    "no additional units are required right now.")
    else:
        req_text = "No additional stock is required at the moment."
    sections.append({"key": "required", "title": "Stock required", "text": req_text})

    # 4/5 - redistribution
    recs = [r for r in generate_recommendations(ctx)
            if r["destination"]["id"] == hospital_id and r["medicine"]["id"] == medicine_id and r["trigger"] == "SHORTAGE"]
    outgoing = [r for r in generate_recommendations(ctx)
                if r["source"]["id"] == hospital_id and r["medicine"]["id"] == medicine_id]
    surplus = [s for s in list_surplus(ctx) if s["medicine_id"] == medicine_id and s["hospital_id"] != hospital_id
               and ctx.distance(hospital_id, s["hospital_id"])[0] <= cfg.max_transfer_distance_km]
    if p.risk in SHORTAGE_RISKS:
        if surplus:
            lines = []
            for s in surplus[:4]:
                km, hrs = ctx.distance(hospital_id, s["hospital_id"])
                lines.append(f"{s['hospital_name']} (~{km} km, ~{hrs} h) holds {s['usable_stock']} units against forecast "
                             f"demand of {s['forecast_daily']:.1f}/day and can release up to {s['transferable_quantity']} "
                             f"after keeping {s['retain_level']}")
            sections.append({"key": "surplus", "title": "Nearby surplus", "text": "; ".join(lines) + "."})
        else:
            sections.append({"key": "surplus", "title": "Nearby surplus",
                             "text": f"No hospital within {cfg.max_transfer_distance_km:.0f} km currently has transferable surplus "
                                     f"of {m.name} that satisfies the minimum-stock, expiry and risk rules."})
        if recs:
            r = recs[0]
            passed = sum(1 for c in r["checks"] if c["passed"])
            sections.append({"key": "redistribution", "title": "Why redistribution is suitable",
                             "text": f"{r['reason']} Safety checks passed: {passed}/{len(r['checks'])} "
                                     f"(compatibility, expiry, source minimum stock, transport, duplicates). "
                                     f"This is a proposal only - it needs human approval, dispatch and receipt confirmation "
                                     f"before any inventory changes."})
            actions.append({"label": "Review redistribution proposal", "route": "/redistribution"})
        else:
            sections.append({"key": "redistribution", "title": "Why redistribution is suitable",
                             "text": "No redistribution proposal is recommended right now"
                                     + (" - an open proposal already covers this need." if p.pending_inbound_qty or p.incoming_qty
                                        else " because no eligible source passes the safety checks.")})
    elif outgoing:
        r = outgoing[0]
        sections.append({"key": "redistribution", "title": "Redistribution role",
                         "text": f"{h.name} can act as a source: {r['reason']}"})
    else:
        mine = [s for s in list_surplus(ctx) if s["medicine_id"] == medicine_id and s["hospital_id"] == hospital_id]
        if mine:
            s = mine[0]
            sections.append({"key": "redistribution", "title": "Redistribution role",
                             "text": f"{h.name} holds {s['usable_stock']} units and could release up to "
                                     f"{s['transferable_quantity']} without breaching its retain level of {s['retain_level']}; "
                                     f"{s['hospitals_in_need_nearby']} nearby hospital(s) currently face shortage."})

    # 6 - procurement
    proc = next((x for x in generate_recommendations_procurement(ctx)
                 if x["hospital_id"] == hospital_id and x["medicine_id"] == medicine_id), None)
    if proc:
        if proc["status"] == "DEFERRED_TO_REDISTRIBUTION":
            ptxt = (f"Procurement is deferred: redistribution can supply the {proc['gross_requirement']}-unit requirement "
                    f"({proc['redistribution_potential']} units available), which avoids duplicate buying.")
        else:
            ptxt = (f"Procurement is necessary: order {proc['recommended_quantity']} units (est. INR {proc['estimated_cost']:,.0f}) "
                    f"from {proc['supplier']} by {proc['suggested_order_date']} "
                    f"(delivery {proc['expected_delivery_date']}, lead time {proc['lead_time_days']} days). "
                    + (f"Redistribution only covers {proc['redistribution_potential']} of the {proc['gross_requirement']}-unit requirement. "
                       if proc['redistribution_potential'] else "")
                    + ("Delivery would arrive after the projected stockout - bridge the gap with redistribution. "
                       if not proc["delivery_before_stockout"] else ""))
        sections.append({"key": "procurement", "title": "Procurement", "text": ptxt})
        actions.append({"label": "Open procurement planning", "route": "/procurement"})
    else:
        sections.append({"key": "procurement", "title": "Procurement",
                         "text": "No purchase is recommended: the inventory position (stock + approved/pending supply) is above the reorder trigger."})

    # 7 - expiry
    near = [b for b in ctx.batches.get(p.key, []) if (b.expiry_date - ctx.today).days <= 60]
    if near:
        parts = []
        for b in sorted(near, key=lambda b: b.expiry_date):
            dleft = (b.expiry_date - ctx.today).days
            w = int(p.waste_by_batch.get(b.id, 0))
            parts.append(f"batch {b.batch_number}: {b.quantity} units, "
                         + ("EXPIRED" if dleft < 0 else f"expires in {dleft} day(s)")
                         + (f", ~{w} projected unused" if w and dleft >= 0 else ""))
        sections.append({"key": "expiry", "title": "Expiry watch",
                         "text": "FEFO order - " + "; ".join(parts) + ". Expired units are never dispensed or transferred."})
        actions.append({"label": "View expiry intelligence", "route": "/expiry"})

    facts = [
        {"label": "Usable stock", "value": f"{p.usable_stock} units"},
        {"label": "Avg daily consumption (30d)", "value": f"{p.avg_daily_30:.1f}"},
        {"label": "Forecast daily demand (14d)", "value": f"{p.forecast_daily:.1f}"},
        {"label": "Days remaining (stock / avg use)", "value": "-" if p.days_remaining is None else f"{p.days_remaining:.1f}"},
        {"label": "Projected stockout", "value": _d(p.stockout_date) if p.stockout_date else "None within 90 days"},
        {"label": "Reorder point / safety stock", "value": f"{p.reorder_point} / {p.safety_stock}"},
        {"label": "Supplier lead time", "value": f"{p.lead_time_days} days"},
        {"label": "Incoming (approved)", "value": f"{p.incoming_qty} units"},
        {"label": "Forecast model", "value": fc.method_label},
        {"label": "History used", "value": f"{fc.history_days} days"},
        {"label": "Back-test error (WAPE)", "value": "n/a" if fc.wape is None else f"{fc.wape * 100:.0f}%"},
        {"label": "Confidence", "value": fc.confidence.replace("_", " ")},
    ]
    caveats = ["Data and forecasts are SIMULATED for this demo and are not clinically validated.",
               "All redistribution and procurement actions require human approval."]
    if fc.is_fallback:
        caveats.insert(0, f"FALLBACK estimate: {fc.note}")
    elif fc.confidence in ("LOW", "VERY_LOW"):
        caveats.insert(0, f"Low model confidence ({fc.note}) - treat the dates as indicative.")

    headline = (f"{p.risk}: {h.name} - {m.name}" +
                (f" may run out in {_days(p.days_to_stockout)}" if p.days_to_stockout is not None else " - no stockout predicted"))
    return {
        "kind": "explanation", "focus": focus, "headline": headline, "risk": p.risk,
        "hospital": {"id": h.id, "name": h.name, "city": h.city},
        "medicine": {"id": m.id, "name": m.name, "code": m.code},
        "sections": sections, "facts": facts, "actions": actions, "caveats": caveats,
        "recommendation_ids": [r["id"] for r in recs],
    }


# --------------------------------------------------------------- overview ---
def top_risks(ctx: AnalysisContext, scope: set[int] | None, hospital_id: int | None = None, limit: int = 6) -> list[Prediction]:
    items = [p for p in ctx.predictions.values()
             if p.risk in SHORTAGE_RISKS and (scope is None or p.hospital_id in scope)
             and (hospital_id is None or p.hospital_id == hospital_id)]
    items.sort(key=lambda p: (-p.risk_score, p.days_to_stockout if p.days_to_stockout is not None else 9999))
    return items[:limit]


def overview(ctx: AnalysisContext, scope: set[int] | None, hospital_id: int | None = None) -> dict:
    risks = top_risks(ctx, scope, hospital_id)
    items = []
    for p in risks:
        h, m = ctx.hospitals[p.hospital_id], ctx.medicines[p.medicine_id]
        items.append({"hospital_id": h.id, "hospital_name": h.name, "medicine_id": m.id, "medicine_name": m.name,
                      "risk": p.risk, "days_to_stockout": p.days_to_stockout,
                      "summary": f"{m.name} at {h.name}: {p.usable_stock} units vs {p.forecast_daily:.1f}/day "
                                 f"({p.risk}{', stockout ' + _d(p.stockout_date) if p.stockout_date else ''})"})
    counts = {k: 0 for k in RISK_ORDER}
    for p in ctx.predictions.values():
        if scope is None or p.hospital_id in scope:
            counts[p.risk] += 1
    text = (f"Across the {'network' if scope is None else 'hospital'} there are {counts['CRITICAL']} critical, "
            f"{counts['HIGH']} high and {counts['MEDIUM']} medium shortage risks. "
            + ("The most urgent items are listed below; select one to see a full explanation."
               if items else "No shortage risks are currently predicted."))
    return {"kind": "overview", "headline": "Current top risks", "text": text, "items": items, "caveats": [
        "Data and forecasts are SIMULATED for this demo and are not clinically validated."]}


def suggested_questions(ctx: AnalysisContext, scope: set[int] | None) -> list[str]:
    qs = []
    for p in top_risks(ctx, scope, limit=3):
        h, m = ctx.hospitals[p.hospital_id], ctx.medicines[p.medicine_id]
        qs.append(f"Why will {m.name.split(' ')[0]} run out at {h.name}?")
    qs.append("What are the top risks right now?")
    qs.append("Which hospital has surplus stock that can be transferred?")
    return qs[:5]


def ask(ctx: AnalysisContext, question: str, scope: set[int] | None, own_hospital_id: int | None,
        hospital_id: int | None = None) -> dict:
    med = match_medicine(ctx, question)
    hosp = ctx.hospitals.get(hospital_id) if hospital_id else match_hospital(ctx, question)
    notes: list[str] = []
    focus = detect_focus(question)

    if scope is not None:
        allowed = own_hospital_id
        if hosp is not None and hosp.id not in scope:
            notes.append("You can only ask about your own hospital's inventory; showing your hospital instead.")
            hosp = None
        if hosp is None:
            hosp = ctx.hospitals.get(allowed) if allowed else None

    if med is None:
        if re.search(r"surplus|transfer|redistribut|nearby|who has", question.lower()):
            res = overview(ctx, scope, hosp.id if hosp else None)
            surplus = list_surplus(ctx)
            if scope is not None:
                # hospital users see shared supply that is relevant to their own shortages only
                needed = {p.medicine_id for p in ctx.predictions.values() if p.hospital_id in scope and p.risk in SHORTAGE_RISKS}
                surplus = [s for s in surplus if s["medicine_id"] in needed and s["hospital_id"] not in scope]
            res["headline"] = "Transferable surplus"
            res["text"] = (f"{len(surplus)} hospital/medicine combinations currently have transferable surplus"
                           + ("" if scope is None else " relevant to your shortages") + ". Top items are listed.")
            res["surplus"] = surplus[:8]
            res["notes"] = notes
            return res
        res = overview(ctx, scope, hosp.id if hosp else None)
        if not notes and re.search(r"[a-z]{4,}", question.lower()) and not re.search(r"risk|top|overview|status|summary", question.lower()):
            notes.append("I could not match a medicine in your question, so here is the current overview.")
        res["notes"] = notes
        return res

    if hosp is None:
        # choose the worst-affected hospital for this medicine within scope
        cands = [p for p in ctx.predictions.values() if p.medicine_id == med.id and (scope is None or p.hospital_id in scope)]
        if not cands:
            return {"kind": "overview", "headline": "Medicine not stocked",
                    "text": f"{med.name} is not stocked at any hospital you can access.", "items": [], "caveats": [], "notes": notes}
        cands.sort(key=lambda p: (-p.risk_score, p.days_to_stockout if p.days_to_stockout is not None else 9999))
        hosp = ctx.hospitals[cands[0].hospital_id]
        if len([c for c in cands if c.risk in SHORTAGE_RISKS]) > 1:
            others = ", ".join(ctx.hospitals[c.hospital_id].name for c in cands[1:4] if c.risk in SHORTAGE_RISKS)
            notes.append(f"Showing the most affected hospital for {med.name}. Also at risk: {others}.")

    res = explain_pair(ctx, hosp.id, med.id, focus)
    if res is None:
        return {"kind": "overview", "headline": "No data", "text": f"{hosp.name} does not stock {med.name}.",
                "items": [], "caveats": [], "notes": notes}
    res["notes"] = notes
    return res
