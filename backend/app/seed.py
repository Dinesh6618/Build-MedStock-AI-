"""Simulated demonstration dataset.

EVERYTHING generated here is SIMULATED: hospital names are fictional (only the
neighbourhood coordinates are real map locations), suppliers are fictional and
consumption is drawn from a seeded random process. It exists to exercise every
AI module: some pairs are engineered to be short, some in surplus, some close to
expiry, some already expired and a few have too little history for the ML models.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, time, timedelta

import numpy as np
from sqlalchemy import delete, insert
from sqlalchemy.orm import Session

from .config import DEMO_PASSWORD
from .models import (
    AppSetting, AuditLog, ConsumptionRecord, Hospital, InventoryBatch, Medicine, Notification, POStatus,
    PurchaseOrder, StockMovement, StockPolicy, Transfer, TransferAllocation, User,
)
from .services import transfer_service as tsvc
from .services.analysis import invalidate_context
from .services.notifications import refresh_alerts, reset_scan_cache
from .schemas import TransferCreate
from .utils.audit import log_action
from .utils.security import hash_password

HISTORY_DAYS = 90
SUPPLIERS = ["Corvus Pharma Distribution", "Helix Medical Supplies", "Orion Healthcare Wholesale",
             "Nimbus Life Sciences Supply", "Vertex Pharma Traders"]

# code, name, generic, category, form, strength, unit, price(INR), pack, base_daily, lead_days, shelf_months, weekday_sensitivity
MEDICINES = [
    ("Paracetamol 500 mg", "Paracetamol", "Analgesic & Antipyretic", "Tablet", "500 mg", "strip", 15, 10, 8, 4, 36, 1.0),
    ("Ibuprofen 400 mg", "Ibuprofen", "Analgesic & Antipyretic", "Tablet", "400 mg", "strip", 22, 10, 5, 4, 36, 1.0),
    ("Amoxicillin 500 mg", "Amoxicillin", "Antibiotic", "Capsule", "500 mg", "strip", 85, 10, 7, 5, 24, 1.0),
    ("Azithromycin 500 mg", "Azithromycin", "Antibiotic", "Tablet", "500 mg", "strip", 120, 5, 4, 5, 24, 1.0),
    ("Ceftriaxone 1 g Injection", "Ceftriaxone", "Antibiotic", "Injection", "1 g", "vial", 65, 10, 9, 6, 24, 0.4),
    ("Metformin 500 mg", "Metformin", "Antidiabetic", "Tablet", "500 mg", "strip", 28, 10, 10, 5, 36, 0.8),
    ("Insulin Regular 40 IU/ml", "Insulin human", "Antidiabetic", "Injection", "40 IU/ml", "vial", 165, 5, 4, 10, 18, 0.3),
    ("Amlodipine 5 mg", "Amlodipine", "Cardiovascular", "Tablet", "5 mg", "strip", 24, 10, 8, 5, 36, 0.8),
    ("Atorvastatin 10 mg", "Atorvastatin", "Cardiovascular", "Tablet", "10 mg", "strip", 55, 10, 6, 5, 36, 0.8),
    ("Metoprolol 50 mg", "Metoprolol", "Cardiovascular", "Tablet", "50 mg", "strip", 32, 10, 5, 5, 36, 0.8),
    ("Omeprazole 20 mg", "Omeprazole", "Gastrointestinal", "Capsule", "20 mg", "strip", 40, 10, 8, 4, 30, 0.9),
    ("Ondansetron 4 mg", "Ondansetron", "Antiemetic", "Tablet", "4 mg", "strip", 35, 10, 4, 5, 30, 0.6),
    ("Oral Rehydration Salts", "ORS", "Gastrointestinal", "Sachet", "21.8 g", "sachet", 9, 25, 14, 3, 24, 0.5),
    ("Salbutamol Inhaler 100 mcg", "Salbutamol", "Respiratory", "Inhaler", "100 mcg", "inhaler", 110, 5, 3, 7, 24, 0.7),
    ("Cetirizine 10 mg", "Cetirizine", "Antihistamine", "Tablet", "10 mg", "strip", 14, 10, 5, 4, 36, 1.0),
    ("Diclofenac 50 mg", "Diclofenac", "Analgesic & Antipyretic", "Tablet", "50 mg", "strip", 20, 10, 4, 4, 36, 1.0),
    ("Normal Saline 0.9% 500 ml", "Sodium chloride", "IV Fluids", "Infusion", "0.9%", "bottle", 38, 12, 16, 3, 24, 0.2),
    ("Ringer Lactate 500 ml", "Ringer lactate", "IV Fluids", "Infusion", "500 ml", "bottle", 45, 12, 10, 3, 24, 0.2),
    ("Tetanus Toxoid Vaccine", "Tetanus toxoid", "Vaccine", "Injection", "0.5 ml", "vial", 24, 10, 2, 8, 12, 0.8),
    ("Furosemide 40 mg", "Furosemide", "Cardiovascular", "Tablet", "40 mg", "strip", 12, 10, 4, 5, 36, 0.5),
    ("Prednisolone 10 mg", "Prednisolone", "Corticosteroid", "Tablet", "10 mg", "strip", 30, 10, 3, 6, 30, 0.8),
    ("Adrenaline 1 mg/ml Injection", "Epinephrine", "Emergency", "Injection", "1 mg/ml", "ampoule", 22, 10, 2, 7, 24, 0.1),
    ("Lignocaine 2% Injection", "Lidocaine", "Anaesthetic", "Injection", "2%", "vial", 28, 10, 3, 6, 24, 0.5),
    ("Povidone Iodine 5%", "Povidone iodine", "Antiseptic", "Solution", "5%", "bottle", 55, 6, 3, 4, 36, 0.6),
]
MED_INDEX = {m[0]: i + 1 for i, m in enumerate(MEDICINES)}   # name -> 1-based number (MED-000n)

ALL = set(range(1, len(MEDICINES) + 1))
HOSPITALS = [
    dict(code="H001", name="Adyar Community Hospital", type="Secondary", city="Chennai", slug="adyar",
         address="Sardar Patel Road, Adyar", lat=13.0012, lng=80.2565, phone="+91 44 5550 0101",
         contact="Dr. Meera Raman", beds=220, size=1.0, carry=ALL - {16, 21, 23}),
    dict(code="H002", name="Tambaram District Hospital", type="District", city="Tambaram", slug="tambaram",
         address="GST Road, Tambaram", lat=12.9249, lng=80.1000, phone="+91 44 5550 0102",
         contact="Dr. Arvind Kumar", beds=400, size=1.4, carry=ALL),
    dict(code="H003", name="Ambattur Medical Centre", type="Secondary", city="Chennai", slug="ambattur",
         address="Industrial Estate Road, Ambattur", lat=13.1143, lng=80.1548, phone="+91 44 5550 0103",
         contact="Dr. Lakshmi Narayan", beds=180, size=1.1, carry=ALL - {7, 19, 22}),
    dict(code="H004", name="Porur Multispecialty Hospital", type="Tertiary", city="Chennai", slug="porur",
         address="Mount Poonamallee Road, Porur", lat=13.0382, lng=80.1565, phone="+91 44 5550 0104",
         contact="Dr. Sanjay Iyer", beds=350, size=1.5, carry=ALL),
    dict(code="H005", name="Sholinganallur Care Hospital", type="Secondary", city="Chennai", slug="sholinganallur",
         address="Old Mahabalipuram Road, Sholinganallur", lat=12.9010, lng=80.2279, phone="+91 44 5550 0105",
         contact="Dr. Priya Venkat", beds=150, size=0.9, carry=ALL - {7, 16, 23}),
    dict(code="H006", name="Poonamallee Rural Health Centre", type="Primary", city="Poonamallee", slug="poonamallee",
         address="Trunk Road, Poonamallee", lat=13.0473, lng=80.0945, phone="+91 44 5550 0106",
         contact="Dr. Ramesh Babu", beds=60, size=0.6, carry={1, 2, 3, 6, 8, 11, 12, 13, 15, 17, 18, 19, 20, 24}),
    dict(code="H007", name="Chengalpattu Regional Hospital", type="District", city="Chengalpattu", slug="chengalpattu",
         address="GST Road, Chengalpattu", lat=12.6819, lng=79.9888, phone="+91 44 5550 0107",
         contact="Dr. Fatima Sheikh", beds=300, size=1.2, carry=ALL),
]

# (hospital code, medicine name) -> engineered scenario.
#   final  = daily demand at the end of the history      trend = growth over the last 30 days
#   stock  = [(quantity, days_to_expiry)]  (negative = already expired)
#   hist   = days of history available (default 90)      minmax = (min_stock, max_stock)
P, IB, AMX, AZI, CEF = ("Paracetamol 500 mg", "Ibuprofen 400 mg", "Amoxicillin 500 mg", "Azithromycin 500 mg",
                        "Ceftriaxone 1 g Injection")
MET, INS, AML, MTP, OME = ("Metformin 500 mg", "Insulin Regular 40 IU/ml", "Amlodipine 5 mg", "Metoprolol 50 mg",
                           "Omeprazole 20 mg")
OND, ORS, SAL, CET, DIC = ("Ondansetron 4 mg", "Oral Rehydration Salts", "Salbutamol Inhaler 100 mcg",
                           "Cetirizine 10 mg", "Diclofenac 50 mg")
NS, RL, TET, PRED, ADR, POV = ("Normal Saline 0.9% 500 ml", "Ringer Lactate 500 ml", "Tetanus Toxoid Vaccine",
                               "Prednisolone 10 mg", "Adrenaline 1 mg/ml Injection", "Povidone Iodine 5%")
SCENARIOS: dict[tuple[str, str], dict] = {
    # ---- CRITICAL shortages
    ("H001", P): dict(final=10, trend=0.35, stock=[(5, 380)], minmax=(40, 420)),       # brief's flagship example
    ("H003", ORS): dict(final=20, trend=0.40, stock=[(30, 300)], minmax=(150, 1200)),
    ("H005", NS): dict(final=12, stock=[(24, 380)], minmax=(60, 720)),
    ("H004", INS): dict(final=5, stock=[(10, 150)], minmax=(60, 300)),
    # ---- HIGH
    ("H001", AMX): dict(final=8, trend=0.2, stock=[(40, 200)]),
    ("H006", MET): dict(final=7, stock=[(45, 300)]),
    ("H002", CEF): dict(final=11, trend=0.15, stock=[(60, 220)]),
    ("H007", AZI): dict(final=5, trend=0.3, stock=[(22, 180)]),
    # ---- MEDIUM
    ("H005", SAL): dict(final=3, stock=[(36, 260)]),
    ("H003", AML): dict(final=8, stock=[(70, 400)]),
    ("H004", OME): dict(final=9, stock=[(85, 260)]),
    ("H002", MTP): dict(final=5, stock=[(50, 320)]),
    # ---- surplus / overstock (potential sources)
    ("H002", P): dict(final=5, stock=[(60, 150), (40, 420)], minmax=(25, 300)),     # brief's "Hospital B"
    ("H004", P): dict(final=12, stock=[(110, 300)]),                                 # small surplus only
    ("H004", ORS): dict(final=14, stock=[(900, 300)], minmax=(200, 840)),
    ("H007", NS): dict(final=14, stock=[(600, 350)]),
    ("H004", CEF): dict(final=12, stock=[(400, 300)]),
    ("H005", AMX): dict(final=6, stock=[(260, 240)]),
    ("H001", MET): dict(final=9, stock=[(300, 260)]),
    ("H002", INS): dict(final=3.5, stock=[(90, 140)]),
    ("H001", INS): dict(final=4.5, stock=[(80, 110)]),
    # ---- expiry cases
    ("H003", CET): dict(final=4, stock=[(60, 5), (150, 400)]),
    ("H002", AMX): dict(final=6, stock=[(300, 25), (80, 400)]),
    ("H005", OND): dict(final=3, stock=[(90, 12), (100, 380)]),
    ("H006", TET): dict(final=1, stock=[(40, 9)]),
    ("H004", POV): dict(final=3, stock=[(50, 3), (70, 330)]),
    ("H002", DIC): dict(final=2, stock=[(160, 52), (100, 400)]),
    ("H003", RL): dict(final=9, stock=[(80, 27), (120, 360)]),
    # ---- already expired stock
    ("H001", POV): dict(final=3, stock=[(12, -14), (80, 300)]),
    ("H004", OND): dict(final=4, stock=[(25, -5), (110, 330)]),
    ("H003", PRED): dict(final=3, stock=[(30, -33), (60, 260)]),
    ("H007", ADR): dict(final=2, stock=[(8, -2), (30, 310)]),
    # ---- too little history for the ML models (fallback average is used)
    ("H005", ADR): dict(final=2, hist=12),
    ("H003", CEF): dict(final=8, hist=9),
    ("H007", TET): dict(final=2, hist=20),
    # ---- stock used by seeded transfers
    ("H007", IB): dict(final=5, stock=[(30, 300)]),
    ("H006", AMX): dict(final=4, stock=[(25, 210)]),
}

WEEKDAY_PATTERN = np.array([0.12, 0.10, 0.05, 0.05, 0.0, -0.15, -0.20])

USER_NAMES = {
    "adyar": ("Dr. Meera Raman", "Karthik Subramanian"), "tambaram": ("Dr. Arvind Kumar", "Divya Natarajan"),
    "ambattur": ("Dr. Lakshmi Narayan", "Suresh Pillai"), "porur": ("Dr. Sanjay Iyer", "Nisha Menon"),
    "sholinganallur": ("Dr. Priya Venkat", "Arjun Reddy"), "poonamallee": ("Dr. Ramesh Babu", "Hema Latha"),
    "chengalpattu": ("Dr. Fatima Sheikh", "Vikram Das"),
}


# ------------------------------------------------------------------ helpers ---
def _clear(db: Session) -> None:
    for model in (Notification, AuditLog, TransferAllocation, Transfer, PurchaseOrder, StockMovement,
                  ConsumptionRecord, InventoryBatch, StockPolicy, Medicine, User, Hospital, AppSetting):
        db.execute(delete(model))
    db.commit()


def _consumption(rng: np.random.Generator, today: date, hist_days: int, final: float, trend: float, sens: float) -> np.ndarray:
    n = hist_days
    t = np.arange(n)
    ramp = np.ones(n)
    window = min(30, n)
    ramp[n - window:] = 1.0 + trend * (np.arange(1, window + 1) / window)
    base = final / (1.0 + trend)
    dows = np.array([(today - timedelta(days=n - i)).weekday() for i in range(n)])
    mean = base * ramp * (1.0 + sens * WEEKDAY_PATTERN[dows])
    noise = rng.gamma(25.0, 1.0 / 25.0, size=n)
    return rng.poisson(np.maximum(mean * noise, 0.0)).astype(int)


def _split(rng: np.random.Generator, total: int, parts: int) -> list[int]:
    if parts <= 1 or total < parts * 4:
        return [total]
    cuts = np.sort(rng.dirichlet(np.ones(parts)))
    qty = [max(1, int(round(total * c))) for c in cuts]
    qty[-1] += total - sum(qty)
    return [q for q in qty if q > 0]


def _batch_number(med_name: str, expiry: date, rng, used: set) -> str:
    prefix = "".join(c for c in med_name.upper() if c.isalpha())[:3]
    while True:
        code = f"{prefix}{expiry.strftime('%y')}{int(rng.integers(1000, 9999))}"
        if code not in used:
            used.add(code)
            return code


# --------------------------------------------------------------------- seed ---
def seed(db: Session, today: date | None = None, rng_seed: int = 2026) -> dict:
    today = today or date.today()
    rng = np.random.default_rng(rng_seed)
    now = datetime.combine(today, time(10, 0))

    # ---- users (created first, in a fixed order, so ids stay stable on SQLite) ----
    hospitals: dict[str, Hospital] = {}
    for h in HOSPITALS:
        row = Hospital(code=h["code"], name=h["name"], hospital_type=h["type"], city=h["city"], address=h["address"],
                       latitude=h["lat"], longitude=h["lng"], phone=h["phone"],
                       email=f"stores@{h['slug']}.medstock.demo", contact_person=h["contact"],
                       bed_capacity=h["beds"], is_active=True, is_simulated=True)
        db.add(row)
        hospitals[h["code"]] = row
    db.flush()

    pw = hash_password(DEMO_PASSWORD)
    db.add(User(email="superadmin@medstock.demo", full_name="Aarav Menon (Network Super Admin)", password_hash=pw,
                role="SUPER_ADMIN", hospital_id=None, is_demo=True))
    users: dict[tuple[str, str], User] = {}
    for h in HOSPITALS:
        admin_name, mgr_name = USER_NAMES[h["slug"]]
        for role, name, prefix in (("HOSPITAL_ADMIN", admin_name, "admin"), ("INVENTORY_MANAGER", mgr_name, "manager")):
            u = User(email=f"{prefix}.{h['slug']}@medstock.demo", full_name=name, password_hash=pw, role=role,
                     hospital_id=hospitals[h["code"]].id, is_demo=True)
            db.add(u)
            users[(h["code"], prefix)] = u
    db.flush()
    superadmin = db.query(User).filter_by(email="superadmin@medstock.demo").one()

    # ---- medicines ----
    meds: dict[str, Medicine] = {}
    for i, (name, generic, cat, form, strength, unit, price, pack, _b, _l, _s, _w) in enumerate(MEDICINES, start=1):
        m = Medicine(code=f"MED-{i:04d}", name=name, generic_name=generic, category=cat, dosage_form=form,
                     strength=strength, unit=unit, unit_price=float(price), pack_size=pack, is_essential=True)
        db.add(m)
        meds[name] = m
    db.flush()

    # ---- per hospital/medicine: policy, batches, consumption history ----
    consumption_rows, movement_rows = [], []
    totals = {"pairs": 0, "batches": 0, "consumption_rows": 0}
    for h in HOSPITALS:
        hosp = hospitals[h["code"]]
        for idx, (name, generic, cat, form, strength, unit, price, pack, base, lead, shelf_m, sens) in enumerate(MEDICINES, start=1):
            scen = SCENARIOS.get((h["code"], name))
            if idx not in h["carry"] and scen is None:
                continue
            med = meds[name]
            sc = scen or {}
            final = float(sc.get("final", max(0.8, base * h["size"] * rng.uniform(0.85, 1.15))))
            hist = int(sc.get("hist", HISTORY_DAYS))
            c = _consumption(rng, today, hist, final, float(sc.get("trend", 0.0)), sens)
            first_day = today - timedelta(days=hist)
            for i, q in enumerate(c):
                consumption_rows.append({"hospital_id": hosp.id, "medicine_id": med.id,
                                         "usage_date": first_day + timedelta(days=i), "quantity": int(q),
                                         "is_simulated": True})

            min_stock, max_stock = sc.get("minmax", (max(5, int(round(final * (lead + 3)))), max(10, int(round(final * 60)))))
            supplier = SUPPLIERS[(idx - 1) % len(SUPPLIERS)]
            db.add(StockPolicy(hospital_id=hosp.id, medicine_id=med.id, min_stock=int(min_stock),
                               max_stock=int(max(max_stock, min_stock)), supplier=supplier, lead_time_days=lead))

            stock = sc.get("stock")
            if stock is None:
                total = max(6, int(round(final * rng.uniform(20, 50))))
                horizons = sorted(rng.uniform(70, 220, 1).tolist() + rng.uniform(220, 520, 2).tolist())
                parts = int(rng.choice([1, 2, 2, 3]))
                stock = [(q, int(min(d, shelf_m * 30 - 20))) for q, d in zip(_split(rng, total, parts), horizons)]
            used: set[str] = set()
            current_total = 0
            for qty, days in stock:
                expiry = today + timedelta(days=int(days))
                shelf_days = shelf_m * 30
                latest_mfg = min(today - timedelta(days=10), expiry - timedelta(days=30))
                mfg = min(latest_mfg, expiry - timedelta(days=int(shelf_days - rng.integers(0, 45))))
                batch = InventoryBatch(
                    hospital_id=hosp.id, medicine_id=med.id, batch_number=_batch_number(name, expiry, rng, used),
                    quantity=int(qty), reserved_quantity=0, manufacturing_date=mfg, expiry_date=expiry,
                    unit_price=round(price * float(rng.uniform(0.97, 1.05)), 2), supplier=supplier,
                    received_date=today - timedelta(days=int(rng.integers(5, 60))), is_active=True)
                db.add(batch)
                current_total += int(qty)
                totals["batches"] += 1
            totals["pairs"] += 1

            # ---- reconstruct a consistent receipts ledger by walking backwards from today's stock ----
            level = current_total
            peak = max(0.85 * max_stock, 1.05 * level, 10)
            for d in range(hist - 1, -1, -1):
                level_start = level + int(c[d])
                stamp = datetime.combine(first_day + timedelta(days=d), time(9, 0))
                if d == 0:
                    if level_start > 0:
                        movement_rows.append(_receipt(hosp.id, med.id, level_start, stamp, "Opening balance (simulated)"))
                    level = 0
                elif level_start > peak:
                    trough = int(rng.uniform(0.15, 0.35) * peak)
                    r = level_start - trough
                    movement_rows.append(_receipt(hosp.id, med.id, r, stamp, "Historical receipt (simulated)"))
                    level = trough
                else:
                    level = level_start
    db.flush()
    db.execute(insert(ConsumptionRecord), consumption_rows)
    if movement_rows:
        db.execute(insert(StockMovement), movement_rows)
    totals["consumption_rows"] = len(consumption_rows)
    db.commit()

    log_action(db, None, "SEED", "system", "", "Generated SIMULATED demo dataset", at=now - timedelta(days=1))

    # ---- purchase orders ----
    def po(code, med_name, qty, status, created_days_ago, expected_in, priority="MEDIUM", note="", reason=""):
        hosp, med = hospitals[code], meds[med_name]
        created = datetime.combine(today - timedelta(days=created_days_ago), time(11, 0))
        pol = db.query(StockPolicy).filter_by(hospital_id=hosp.id, medicine_id=med.id).one()
        cost = med.unit_price
        row = PurchaseOrder(po_number="TMP-" + uuid.uuid4().hex[:10], hospital_id=hosp.id, medicine_id=med.id, quantity=qty,
                            unit_cost=cost, total_cost=round(cost * qty, 2), supplier=pol.supplier, status=status,
                            priority=priority, expected_date=today + timedelta(days=expected_in), reason=reason,
                            created_by=users[(code, "manager")].id, created_at=created, decision_note=note,
                            approved_by=(users[(code, "admin")].id if status != POStatus.PENDING_APPROVAL.value else None),
                            approved_at=(created + timedelta(hours=5) if status != POStatus.PENDING_APPROVAL.value else None),
                            received_at=(created + timedelta(days=4) if status == POStatus.RECEIVED.value else None))
        db.add(row)
        db.flush()
        row.po_number = f"PO-{created.year}-{row.id:05d}"
        return row

    po("H004", OME, 200, "PENDING_APPROVAL", 1, 4, "MEDIUM", reason="Reorder raised by inventory manager (seed data)")
    po("H005", "Atorvastatin 10 mg", 300, "APPROVED", 2, 6, "LOW", reason="Routine replenishment (seed data)")
    po("H001", INS, 40, "APPROVED", 8, 2, "HIGH", reason="Cold-chain replenishment (seed data)")
    po("H007", RL, 200, "RECEIVED", 14, -8, "MEDIUM", reason="Routine replenishment (seed data)")
    po("H003", MET, 500, "REJECTED", 6, 5, "LOW", note="Exceeds maximum stock level - reduce quantity",
       reason="Bulk order (seed data)")
    db.commit()
    invalidate_context()

    # ---- transfers in every lifecycle state, driven through the real services (so every rule is applied) ----
    outcomes = _seed_transfers(db, users, hospitals, meds, today)
    db.commit()
    invalidate_context()
    reset_scan_cache()
    refresh_alerts(db, force=True)
    return {"hospitals": len(HOSPITALS), "medicines": len(MEDICINES), "users": len(HOSPITALS) * 2 + 1, **totals,
            "transfers": outcomes}


def _receipt(hospital_id: int, medicine_id: int, qty: int, stamp: datetime, note: str) -> dict:
    return {"hospital_id": hospital_id, "medicine_id": medicine_id, "batch_id": None, "batch_number": "",
            "movement_type": "RECEIPT", "quantity_change": int(qty), "balance_after": None, "reference_type": "seed",
            "reference_id": "", "note": note, "user_id": None, "created_at": stamp}


def _shift(db: Session, t: Transfer, days: int) -> None:
    """Backdate a seeded transfer (and its ledger/audit/notification rows) so the demo timeline looks lived-in."""
    delta = timedelta(days=days)
    for f in ("created_at", "approved_at", "dispatched_at", "received_at", "rejected_at"):
        v = getattr(t, f)
        if v is not None:
            setattr(t, f, v - delta)
    db.flush()
    for mv in db.query(StockMovement).filter(StockMovement.reference_id == t.reference).all():
        mv.created_at = mv.created_at - delta
    for n in db.query(Notification).filter(Notification.transfer_id == t.id).all():
        n.created_at = n.created_at - delta
        n.is_read = days >= 3
    for a in db.query(AuditLog).filter(AuditLog.summary.like(f"%{t.reference}%")).all():
        a.created_at = a.created_at - delta


def _seed_transfers(db, users, hospitals, meds, today) -> dict:
    results: dict[str, str] = {}

    def make(label, src, dst, med_name, qty, origin, actor_code, steps, backdate=0, reject_reason=""):
        med = meds[med_name]
        try:
            with db.begin_nested():            # savepoint: a failed demo row must not undo the others
                t = tsvc.create_transfer(db, users[(actor_code, "manager")], TransferCreate(
                    source_hospital_id=hospitals[src].id, destination_hospital_id=hospitals[dst].id,
                    medicine_id=med.id, quantity=qty, origin=origin,
                    note="Seeded demonstration transfer (simulated)"))
                db.flush()
                if "reject" in steps:
                    tsvc.reject_transfer(db, users[(src, "admin")], t.id, reject_reason)
                if "approve" in steps:
                    tsvc.approve_transfer(db, users[(src, "admin")], t.id, "")
                if "dispatch" in steps:
                    tsvc.dispatch_transfer(db, users[(src, "manager")], t.id)
                if "receive" in steps:
                    tsvc.receive_transfer(db, users[(dst, "manager")], t.id)
                if backdate:
                    _shift(db, t, backdate)
                db.flush()
                results[label] = t.status
        except Exception as exc:
            results[label] = f"SKIPPED: {exc}"

    make("pending", "H004", "H003", ORS, 250, "AI_RECOMMENDATION", "H003", [], 0)
    make("approved", "H002", "H007", IB, 60, "MANUAL", "H007", ["approve"], 1)
    make("dispatched", "H002", "H006", AMX, 60, "AI_RECOMMENDATION", "H006", ["approve", "dispatch"], 1)
    make("received_1", "H002", "H005", OME, 80, "AI_RECOMMENDATION", "H005", ["approve", "dispatch", "receive"], 4)
    make("received_2", "H001", "H006", CET, 40, "MANUAL", "H006", ["approve", "dispatch", "receive"], 8)
    make("rejected", "H003", "H001", P, 60, "MANUAL", "H001", ["reject"], 2,
         "Needed for the upcoming community health camp - cannot release stock this week")
    return results


def reset_and_seed(db: Session) -> dict:
    _clear(db)
    invalidate_context()
    reset_scan_cache()
    return seed(db)
