"""Inventory operations. Every stock change writes an immutable ledger row
(StockMovement) and an audit-log entry, and can never drive stock negative."""
from __future__ import annotations

import csv
import io
import re
from datetime import date, datetime, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import (
    ConsumptionRecord, Hospital, InventoryBatch, Medicine, MovementType, StockMovement, StockPolicy, User,
)
from ..utils.audit import log_action


class InventoryError(ValueError):
    """A business-rule violation (mapped to HTTP 422/409 by the routes)."""

    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def _next_medicine_code(db: Session) -> str:
    last = db.query(func.max(Medicine.id)).scalar() or 0
    code = f"MED-{last + 1:04d}"
    while db.query(Medicine.id).filter(Medicine.code == code).first():
        last += 1
        code = f"MED-{last + 1:04d}"
    return code


def add_movement(db: Session, *, hospital_id: int, medicine_id: int, batch: InventoryBatch | None, mtype: MovementType,
                 change: int, note: str = "", user: User | None = None, ref_type: str = "", ref_id: str | int = "",
                 at: datetime | None = None) -> StockMovement:
    mv = StockMovement(hospital_id=hospital_id, medicine_id=medicine_id, batch_id=batch.id if batch else None,
                       batch_number=batch.batch_number if batch else "", movement_type=mtype.value,
                       quantity_change=change, balance_after=batch.quantity if batch else None, note=note[:255],
                       user_id=user.id if user else None, reference_type=ref_type, reference_id=str(ref_id))
    if at is not None:
        mv.created_at = at
    db.add(mv)
    return mv


def ensure_policy(db: Session, hospital_id: int, medicine_id: int, *, min_stock: int | None = None,
                  max_stock: int | None = None, lead_time_days: int | None = None, supplier: str = "",
                  seed_quantity: int = 0) -> StockPolicy:
    pol = db.query(StockPolicy).filter_by(hospital_id=hospital_id, medicine_id=medicine_id).first()
    if pol is None:
        lo = min_stock if min_stock is not None else max(int(seed_quantity * 0.25), 0)
        hi = max_stock if max_stock is not None else max(int(seed_quantity * 2), lo)
        pol = StockPolicy(hospital_id=hospital_id, medicine_id=medicine_id, min_stock=lo, max_stock=max(hi, lo),
                          supplier=supplier, lead_time_days=lead_time_days or 5)
        db.add(pol)
    else:
        if min_stock is not None:
            pol.min_stock = min_stock
        if max_stock is not None:
            pol.max_stock = max_stock
        if pol.max_stock < pol.min_stock:
            raise InventoryError("Maximum stock level cannot be below the minimum stock level")
        if lead_time_days is not None:
            pol.lead_time_days = lead_time_days
        if supplier and not pol.supplier:
            pol.supplier = supplier
    return pol


# ------------------------------------------------------------------ batches ---
def add_batch(db: Session, user: User | None, *, hospital_id: int, medicine: Medicine, batch_number: str,
              quantity: int, expiry_date: date, manufacturing_date: date | None, unit_price: float,
              supplier: str = "", min_stock: int | None = None, max_stock: int | None = None,
              lead_time_days: int | None = None, mtype: MovementType = MovementType.RECEIPT,
              note: str = "Stock received", allow_expired: bool = False, at: datetime | None = None) -> InventoryBatch:
    hospital = db.get(Hospital, hospital_id)
    if hospital is None or not hospital.is_active:
        raise InventoryError("Hospital not found or inactive", 404)
    if expiry_date < date.today() and not allow_expired:
        raise InventoryError("Cannot receive an already-expired batch into inventory")
    if manufacturing_date and manufacturing_date >= expiry_date:
        raise InventoryError("Manufacturing date must be before the expiry date")
    batch_number = batch_number.strip()
    existing = db.query(InventoryBatch).filter_by(hospital_id=hospital_id, medicine_id=medicine.id,
                                                  batch_number=batch_number).first()
    if existing:
        raise InventoryError(
            f"Batch {batch_number} of {medicine.name} already exists at this hospital"
            + (" (deactivated - reactivate it instead)" if not existing.is_active else " - use Update stock to add quantity"),
            409)
    ensure_policy(db, hospital_id, medicine.id, min_stock=min_stock, max_stock=max_stock,
                  lead_time_days=lead_time_days, supplier=supplier, seed_quantity=quantity)
    batch = InventoryBatch(hospital_id=hospital_id, medicine_id=medicine.id, batch_number=batch_number,
                           quantity=quantity, reserved_quantity=0, manufacturing_date=manufacturing_date,
                           expiry_date=expiry_date, unit_price=unit_price, supplier=supplier,
                           received_date=(at.date() if at else date.today()))
    db.add(batch)
    db.flush()
    if quantity > 0:
        add_movement(db, hospital_id=hospital_id, medicine_id=medicine.id, batch=batch, mtype=mtype,
                     change=quantity, note=note, user=user, at=at)
    log_action(db, user, "INVENTORY_ADD", "batch", batch.id,
               f"Added batch {batch_number} of {medicine.name}: {quantity} units", hospital_id=hospital_id, at=at)
    return batch


def create_medicine(db: Session, data) -> Medicine:
    name = data.name.strip()
    dup = db.query(Medicine).filter(func.lower(Medicine.name) == name.lower(),
                                    func.lower(Medicine.strength) == (data.strength or "").strip().lower()).first()
    if dup:
        raise InventoryError(f"{dup.name} {dup.strength} already exists in the catalogue ({dup.code})", 409)
    code = (data.code or "").strip() or _next_medicine_code(db)
    if db.query(Medicine.id).filter(Medicine.code == code).first():
        raise InventoryError(f"Medicine ID {code} is already in use", 409)
    med = Medicine(code=code, name=name, generic_name=data.generic_name, category=data.category.strip(),
                   dosage_form=data.dosage_form, strength=data.strength, unit=data.unit or "unit",
                   unit_price=data.unit_price, pack_size=data.pack_size)
    db.add(med)
    db.flush()
    return med


def adjust_batch(db: Session, user: User, batch: InventoryBatch, action: str, quantity: int, reason: str) -> InventoryBatch:
    if not batch.is_active:
        raise InventoryError("This batch is deactivated; reactivate it before changing stock")
    old = batch.quantity
    if action == "RECEIVE":
        if quantity < 1:
            raise InventoryError("Quantity to receive must be at least 1")
        if batch.expiry_date < date.today():
            raise InventoryError("Cannot add stock to an expired batch")
        new, mtype = old + quantity, MovementType.RECEIPT
    elif action == "WRITE_OFF":
        if not reason.strip():
            raise InventoryError("A reason is required for write-offs")
        free = batch.quantity - batch.reserved_quantity
        if quantity < 1:
            raise InventoryError("Quantity to write off must be at least 1")
        if quantity > free:
            raise InventoryError(
                f"Cannot remove {quantity}: only {free} unreserved units are available"
                + (f" ({batch.reserved_quantity} reserved for approved transfers)" if batch.reserved_quantity else ""))
        new, mtype = old - quantity, MovementType.WRITE_OFF
    else:  # ADJUST (set absolute quantity after a stock-take)
        if not reason.strip():
            raise InventoryError("A reason is required for stock adjustments")
        if quantity < batch.reserved_quantity:
            raise InventoryError(f"Quantity cannot be below the {batch.reserved_quantity} units reserved for approved transfers")
        new, mtype = quantity, MovementType.ADJUSTMENT
    if new < 0:
        raise InventoryError("Inventory cannot be negative")
    if new == old:
        raise InventoryError("No change in quantity")
    batch.quantity = new
    db.flush()
    add_movement(db, hospital_id=batch.hospital_id, medicine_id=batch.medicine_id, batch=batch, mtype=mtype,
                 change=new - old, note=reason or f"{action.title()} via inventory screen", user=user)
    log_action(db, user, f"INVENTORY_{action}", "batch", batch.id,
               f"{action.title()} batch {batch.batch_number}: {old} -> {new}", hospital_id=batch.hospital_id)
    return batch


def deactivate_batch(db: Session, user: User, batch: InventoryBatch, reason: str) -> None:
    if not batch.is_active:
        raise InventoryError("Batch is already deactivated")
    if batch.reserved_quantity > 0:
        raise InventoryError("This batch is reserved for an approved transfer and cannot be deactivated yet")
    batch.is_active = False
    db.flush()
    if batch.quantity > 0:
        add_movement(db, hospital_id=batch.hospital_id, medicine_id=batch.medicine_id, batch=batch,
                     mtype=MovementType.DEACTIVATE, change=-batch.quantity, note=reason, user=user)
    log_action(db, user, "INVENTORY_DEACTIVATE", "batch", batch.id,
               f"Deactivated batch {batch.batch_number} ({batch.quantity} units): {reason}", hospital_id=batch.hospital_id)


def reactivate_batch(db: Session, user: User, batch: InventoryBatch) -> None:
    if batch.is_active:
        raise InventoryError("Batch is already active")
    batch.is_active = True
    db.flush()
    if batch.quantity > 0:
        add_movement(db, hospital_id=batch.hospital_id, medicine_id=batch.medicine_id, batch=batch,
                     mtype=MovementType.REACTIVATE, change=batch.quantity, note="Batch reactivated", user=user)
    log_action(db, user, "INVENTORY_REACTIVATE", "batch", batch.id,
               f"Reactivated batch {batch.batch_number}", hospital_id=batch.hospital_id)


# ------------------------------------------------------------- consumption ---
def record_consumption(db: Session, user: User | None, hospital_id: int, medicine_id: int, quantity: int,
                       usage_date: date | None = None, note: str = "") -> dict:
    """Dispense stock FEFO (earliest expiry first), skipping expired and reserved units."""
    usage_date = usage_date or date.today()
    if usage_date > date.today():
        raise InventoryError("Consumption cannot be recorded for a future date")
    med = db.get(Medicine, medicine_id)
    if med is None:
        raise InventoryError("Unknown medicine", 404)
    batches = (db.query(InventoryBatch)
               .filter(InventoryBatch.hospital_id == hospital_id, InventoryBatch.medicine_id == medicine_id,
                       InventoryBatch.is_active.is_(True), InventoryBatch.quantity > InventoryBatch.reserved_quantity,
                       InventoryBatch.expiry_date >= date.today())
               .order_by(InventoryBatch.expiry_date, InventoryBatch.id).all())
    available = sum(b.quantity - b.reserved_quantity for b in batches)
    if quantity > available:
        raise InventoryError(f"Insufficient usable stock: {available} unexpired, unreserved units available; "
                             f"cannot dispense {quantity} (inventory cannot go negative)")
    remaining, used = quantity, []
    for b in batches:
        if remaining <= 0:
            break
        take = min(b.quantity - b.reserved_quantity, remaining)
        b.quantity -= take
        remaining -= take
        db.flush()
        add_movement(db, hospital_id=hospital_id, medicine_id=medicine_id, batch=b, mtype=MovementType.CONSUMPTION,
                     change=-take, note=note or "Dispensed (FEFO)", user=user)
        used.append({"batch_number": b.batch_number, "quantity": take, "expiry_date": b.expiry_date.isoformat()})
    rec = db.query(ConsumptionRecord).filter_by(hospital_id=hospital_id, medicine_id=medicine_id,
                                                usage_date=usage_date).first()
    if rec:
        rec.quantity += quantity
    else:
        db.add(ConsumptionRecord(hospital_id=hospital_id, medicine_id=medicine_id, usage_date=usage_date,
                                 quantity=quantity))
    log_action(db, user, "CONSUMPTION", "medicine", medicine_id,
               f"Dispensed {quantity} x {med.name} (FEFO)", hospital_id=hospital_id)
    return {"dispensed": quantity, "batches": used}


# --------------------------------------------------------------- CSV import ---
_DATE_FORMATS = ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d")


def _parse_date(value: str) -> date | None:
    value = (value or "").strip()
    if not value:
        return None
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(value, fmt).date()
        except ValueError:
            continue
    raise ValueError(f"Unrecognised date '{value}' (use YYYY-MM-DD)")


def _norm_header(h: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", (h or "").strip().lower()).strip("_")


def import_csv(db: Session, user: User, hospital_id: int, text: str) -> dict:
    reader = csv.DictReader(io.StringIO(text.lstrip("﻿")))
    if not reader.fieldnames:
        raise InventoryError("The CSV file is empty")
    reader.fieldnames = [_norm_header(f) for f in reader.fieldnames]
    cols = set(reader.fieldnames)
    if not ({"medicine_code", "medicine_name"} & cols) or not {"batch_number", "quantity", "expiry_date"} <= cols:
        raise InventoryError("CSV must contain: (medicine_code or medicine_name), batch_number, quantity, expiry_date")

    created, errors = 0, []
    for i, row in enumerate(reader, start=2):
        if i > 5002:
            errors.append({"row": i, "error": "Import limited to 5000 rows"})
            break
        if not any((v or "").strip() for v in row.values() if isinstance(v, str)):
            continue
        try:
            with db.begin_nested():
                code, name = (row.get("medicine_code") or "").strip(), (row.get("medicine_name") or "").strip()
                med = None
                if code:
                    med = db.query(Medicine).filter(func.lower(Medicine.code) == code.lower()).first()
                if med is None and name:
                    med = db.query(Medicine).filter(func.lower(Medicine.name) == name.lower()).first()
                if med is None:
                    category = (row.get("category") or "").strip()
                    if not (name and category):
                        raise ValueError("Unknown medicine - provide medicine_name and category to create it")
                    med = Medicine(code=code or _next_medicine_code(db), name=name, category=category,
                                   unit=(row.get("unit") or "unit").strip(),
                                   unit_price=float(row.get("unit_price") or 0), generic_name=(row.get("generic_name") or "").strip())
                    db.add(med)
                    db.flush()
                qty = int(float(row.get("quantity") or ""))
                if qty < 0:
                    raise ValueError("Quantity cannot be negative")
                expiry = _parse_date(row.get("expiry_date") or "")
                if expiry is None:
                    raise ValueError("expiry_date is required")
                price = float(row.get("unit_price") or med.unit_price or 0)
                if price < 0:
                    raise ValueError("unit_price cannot be negative")
                mn = row.get("min_stock", "").strip() if row.get("min_stock") else ""
                mx = row.get("max_stock", "").strip() if row.get("max_stock") else ""
                batch_no = (row.get("batch_number") or "").strip()
                if not batch_no:
                    raise ValueError("batch_number is required")
                add_batch(db, user, hospital_id=hospital_id, medicine=med, batch_number=batch_no,
                          quantity=qty, expiry_date=expiry, manufacturing_date=_parse_date(row.get("manufacturing_date") or ""),
                          unit_price=price, supplier=(row.get("supplier") or "").strip(),
                          min_stock=int(float(mn)) if mn else None, max_stock=int(float(mx)) if mx else None,
                          mtype=MovementType.IMPORT, note="CSV import")
                created += 1
        except (ValueError, InventoryError) as exc:
            errors.append({"row": i, "error": str(exc)})
    log_action(db, user, "INVENTORY_IMPORT", "hospital", hospital_id,
               f"CSV import: {created} batch(es) created, {len(errors)} row(s) skipped", hospital_id=hospital_id)
    return {"created": created, "skipped": len(errors), "errors": errors[:100]}
