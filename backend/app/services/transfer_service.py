"""Transfer lifecycle: PENDING -> APPROVED -> DISPATCHED -> RECEIVED (or REJECTED).

Inventory is touched ONLY at two points, both requiring a human action:
  * APPROVE  reserves stock (on-hand quantity is unchanged)
  * DISPATCH removes the units from the source hospital
  * RECEIVE  adds the units to the destination hospital
Nothing in the AI engines ever moves stock by itself.
"""
from __future__ import annotations

import json
import uuid
from datetime import date, datetime

from sqlalchemy.orm import Session, selectinload

from ..deps import can_approve, can_manage_inventory, is_super
from ..models import (
    Hospital, InventoryBatch, Medicine, MovementType, StockPolicy, Transfer, TransferAllocation,
    TransferStatus, User, utcnow,
)
from ..utils.audit import log_action
from .analysis import AnalysisContext, get_context
from .inventory_service import InventoryError, add_movement, ensure_policy
from .notifications import notify
from .redistribution_engine import (
    TransferValidationError, evaluate_transfer, generate_recommendations,
)

S = TransferStatus


class TransferError(ValueError):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def _load(db: Session, transfer_id: int) -> Transfer:
    t = (db.query(Transfer).options(selectinload(Transfer.allocations))
         .filter(Transfer.id == transfer_id).first())
    if t is None:
        raise TransferError("Transfer not found", 404)
    return t


def _both(user: User, t: Transfer) -> bool:
    return is_super(user) or user.hospital_id in (t.source_hospital_id, t.destination_hospital_id)


def allowed_actions(user: User, t: Transfer) -> list[str]:
    acts: list[str] = []
    if t.status == S.PENDING.value:
        if can_approve(user, t.source_hospital_id):
            acts += ["approve", "reject"]
    elif t.status == S.APPROVED.value:
        if can_manage_inventory(user, t.source_hospital_id):
            acts.append("dispatch")
        if can_approve(user, t.source_hospital_id):
            acts.append("reject")
    elif t.status == S.DISPATCHED.value:
        if can_manage_inventory(user, t.destination_hospital_id):
            acts.append("receive")
    return acts


def _notify_both(db: Session, t: Transfer, med_name: str, type_: str, priority: str, title: str, msg_src: str,
                 msg_dst: str) -> None:
    notify(db, type_, priority, title, msg_src, t.source_hospital_id, t.medicine_id, t.id, "/transfers")
    notify(db, type_, priority, title, msg_dst, t.destination_hospital_id, t.medicine_id, t.id, "/transfers")


# ------------------------------------------------------------------ create ---
def create_transfer(db: Session, user: User, data) -> Transfer:
    if not (is_super(user) or user.hospital_id in (data.source_hospital_id, data.destination_hospital_id)):
        raise TransferError("You can only propose transfers that involve your own hospital", 403)
    ctx = get_context(db)
    try:
        plan = evaluate_transfer(ctx, data.source_hospital_id, data.destination_hospital_id, data.medicine_id,
                                 data.quantity)
    except TransferValidationError as exc:
        raise TransferError(str(exc)) from exc

    src, dst, med = (ctx.hospitals[data.source_hospital_id], ctx.hospitals[data.destination_hospital_id],
                     ctx.medicines[data.medicine_id])
    dp = plan["destination"]
    rec = None
    if data.origin == "AI_RECOMMENDATION":
        rec = next((r for r in generate_recommendations(ctx)
                    if r["source"]["id"] == src.id and r["destination"]["id"] == dst.id
                    and r["medicine"]["id"] == med.id), None)
    if rec:
        reason, trigger = rec["reason"], rec["trigger"]
    else:
        reason = data.note or (f"Manual proposal: {data.quantity} units of {med.name} from {src.name} to {dst.name} "
                               f"(~{plan['distance_km']} km, ~{plan['eta_hours']} h).")
        trigger = "SHORTAGE"
    if data.note and rec:
        reason = f"{reason} Note from proposer: {data.note}"

    snapshot = {
        "source_usable_stock": plan["source"].usable_stock, "source_retain_level": plan["retain_level"],
        "source_max_transferable": plan["max_transferable"],
        "destination_usable_stock": dp.usable_stock if dp else None,
        "destination_risk": dp.risk if dp else None,
        "destination_days_to_stockout": dp.days_to_stockout if dp else None,
        "allocation_preview": plan["allocations"],
        "generated_on": ctx.today.isoformat(),
    }
    t = Transfer(reference="TMP-" + uuid.uuid4().hex[:10], source_hospital_id=src.id, destination_hospital_id=dst.id,
                 medicine_id=med.id, quantity=data.quantity, status=S.PENDING.value, origin=data.origin,
                 trigger=trigger, risk_level=(dp.risk if dp else ""), distance_km=plan["distance_km"],
                 eta_hours=plan["eta_hours"], reason=reason, snapshot=json.dumps(snapshot, default=str),
                 created_by=user.id)
    db.add(t)
    db.flush()
    t.reference = f"TRF-{t.id:05d}"
    log_action(db, user, "TRANSFER_PROPOSED", "transfer", t.id,
               f"{t.reference}: {data.quantity} x {med.name} {src.name} -> {dst.name}", hospital_id=user.hospital_id)
    _notify_both(db, t, med.name, "TRANSFER_PROPOSED", "HIGH" if (dp and dp.risk in ("CRITICAL", "HIGH")) else "MEDIUM",
                 f"New transfer proposal {t.reference}: {med.name}",
                 f"{dst.name} is requesting {data.quantity} units of {med.name} from {src.name}. "
                 f"Awaiting approval by the supplying hospital's administrator.",
                 f"{src.name} has been asked to supply {data.quantity} units of {med.name} to {dst.name}. "
                 f"Review and approve or reject; no stock moves until you approve and dispatch.")
    return t


# ----------------------------------------------------------------- approve ---
def approve_transfer(db: Session, user: User, transfer_id: int, note: str = "") -> Transfer:
    t = _load(db, transfer_id)
    if t.status != S.PENDING.value:
        raise TransferError(f"Only PENDING transfers can be approved (this one is {t.status})", 409)
    if not can_approve(user, t.source_hospital_id):
        raise TransferError("Only the supplying hospital's administrator (or a Super Admin) can approve this transfer", 403)

    ctx = get_context(db)
    try:
        plan = evaluate_transfer(ctx, t.source_hospital_id, t.destination_hospital_id, t.medicine_id, t.quantity,
                                 exclude_transfer_id=t.id)
    except TransferValidationError as exc:
        raise TransferError(f"Cannot approve - conditions changed since the proposal: {exc}") from exc

    reserved = []
    for a in plan["allocations"]:
        batch = db.get(InventoryBatch, a["batch_id"])
        if (batch is None or not batch.is_active or batch.expiry_date < date.today()
                or batch.quantity - batch.reserved_quantity < a["quantity"]):
            raise TransferError(f"Batch {a['batch_number']} is no longer available in the required quantity")
        batch.reserved_quantity += a["quantity"]
        reserved.append((batch, a))
    db.flush()
    for batch, a in reserved:
        t.allocations.append(TransferAllocation(
            batch_id=batch.id, batch_number=batch.batch_number, quantity=a["quantity"], expiry_date=batch.expiry_date,
            manufacturing_date=batch.manufacturing_date, unit_price=batch.unit_price))
    t.status, t.approved_by, t.approved_at = S.APPROVED.value, user.id, utcnow()
    med = ctx.medicines[t.medicine_id]
    log_action(db, user, "TRANSFER_APPROVED", "transfer", t.id,
               f"{t.reference} approved; {t.quantity} units of {med.name} reserved", hospital_id=t.source_hospital_id)
    _notify_both(db, t, med.name, "TRANSFER_APPROVED", "HIGH", f"Transfer approved {t.reference}: {med.name}",
                 f"You approved {t.quantity} units of {med.name} for {ctx.hospitals[t.destination_hospital_id].name}. "
                 f"Stock is reserved - dispatch it when it leaves.",
                 f"{ctx.hospitals[t.source_hospital_id].name} approved {t.quantity} units of {med.name}. "
                 f"Awaiting dispatch (~{t.eta_hours} h transit).")
    return t


# ------------------------------------------------------------------ reject ---
def _release(db: Session, t: Transfer) -> None:
    for a in t.allocations:
        if not a.released:
            batch = db.get(InventoryBatch, a.batch_id)
            if batch is not None:
                batch.reserved_quantity = max(0, batch.reserved_quantity - a.quantity)
            a.released = True


def reject_transfer(db: Session, user: User, transfer_id: int, reason: str) -> Transfer:
    t = _load(db, transfer_id)
    if t.status not in (S.PENDING.value, S.APPROVED.value):
        raise TransferError(f"Only PENDING or APPROVED transfers can be rejected (this one is {t.status})", 409)
    if not can_approve(user, t.source_hospital_id):
        raise TransferError("Only the supplying hospital's administrator (or a Super Admin) can reject this transfer", 403)
    _release(db, t)
    t.status, t.rejected_by, t.rejected_at, t.rejection_reason = S.REJECTED.value, user.id, utcnow(), reason
    med = db.get(Medicine, t.medicine_id)
    log_action(db, user, "TRANSFER_REJECTED", "transfer", t.id, f"{t.reference} rejected: {reason}",
               hospital_id=t.source_hospital_id)
    _notify_both(db, t, med.name, "TRANSFER_REJECTED", "MEDIUM", f"Transfer rejected {t.reference}: {med.name}",
                 f"You rejected {t.reference}. Any reserved stock has been released.",
                 f"{t.reference} for {t.quantity} units of {med.name} was rejected: {reason}. "
                 f"Consider another source or procurement.")
    return t


# ---------------------------------------------------------------- dispatch ---
def dispatch_transfer(db: Session, user: User, transfer_id: int) -> Transfer:
    t = _load(db, transfer_id)
    if t.status != S.APPROVED.value:
        raise TransferError(f"Only APPROVED transfers can be dispatched (this one is {t.status})", 409)
    if not can_manage_inventory(user, t.source_hospital_id):
        raise TransferError("Only the supplying hospital's staff (or a Super Admin) can dispatch this transfer", 403)
    today = date.today()
    batches = []
    for a in t.allocations:
        if a.released:
            continue
        batch = db.get(InventoryBatch, a.batch_id)
        if batch is None or not batch.is_active:
            raise TransferError(f"Batch {a.batch_number} is no longer active; cannot dispatch")
        if batch.expiry_date < today:
            raise TransferError(f"Batch {a.batch_number} has expired; expired medicines can never be dispatched")
        if batch.quantity < a.quantity or batch.reserved_quantity < a.quantity:
            raise TransferError(f"Batch {a.batch_number} no longer holds the reserved quantity")
        batches.append((batch, a))
    if not batches:
        raise TransferError("No reserved allocation exists for this transfer")
    for batch, a in batches:
        batch.quantity -= a.quantity
        batch.reserved_quantity -= a.quantity
        a.released = True
        db.flush()
        add_movement(db, hospital_id=t.source_hospital_id, medicine_id=t.medicine_id, batch=batch,
                     mtype=MovementType.TRANSFER_OUT, change=-a.quantity, user=user, ref_type="transfer",
                     ref_id=t.reference, note=f"Dispatched to hospital #{t.destination_hospital_id}")
    t.status, t.dispatched_by, t.dispatched_at = S.DISPATCHED.value, user.id, utcnow()
    med = db.get(Medicine, t.medicine_id)
    log_action(db, user, "TRANSFER_DISPATCHED", "transfer", t.id, f"{t.reference} dispatched",
               hospital_id=t.source_hospital_id)
    src, dst = db.get(Hospital, t.source_hospital_id), db.get(Hospital, t.destination_hospital_id)
    _notify_both(db, t, med.name, "TRANSFER_DISPATCHED", "HIGH", f"Transfer dispatched {t.reference}: {med.name}",
                 f"{t.quantity} units of {med.name} left {src.name}.",
                 f"{t.quantity} units of {med.name} are on the way from {src.name} (ETA ~{t.eta_hours} h). "
                 f"Confirm receipt when they arrive.")
    return t


# ----------------------------------------------------------------- receive ---
def receive_transfer(db: Session, user: User, transfer_id: int) -> Transfer:
    t = _load(db, transfer_id)
    if t.status != S.DISPATCHED.value:
        raise TransferError(f"Only DISPATCHED transfers can be received (this one is {t.status})", 409)
    if not can_manage_inventory(user, t.destination_hospital_id):
        raise TransferError("Only the receiving hospital's staff (or a Super Admin) can confirm receipt", 403)
    src, dst, med = db.get(Hospital, t.source_hospital_id), db.get(Hospital, t.destination_hospital_id), db.get(Medicine, t.medicine_id)
    src_policy = db.query(StockPolicy).filter_by(hospital_id=src.id, medicine_id=med.id).first()
    ensure_policy(db, dst.id, med.id, min_stock=None, max_stock=None,
                  lead_time_days=src_policy.lead_time_days if src_policy else None,
                  supplier=src_policy.supplier if src_policy else "", seed_quantity=t.quantity)
    for a in t.allocations:
        batch = (db.query(InventoryBatch).filter_by(hospital_id=dst.id, medicine_id=med.id,
                                                    batch_number=a.batch_number).first())
        if batch is None:
            batch = InventoryBatch(hospital_id=dst.id, medicine_id=med.id, batch_number=a.batch_number,
                                   quantity=a.quantity, reserved_quantity=0, manufacturing_date=a.manufacturing_date,
                                   expiry_date=a.expiry_date, unit_price=a.unit_price,
                                   supplier=f"Transfer from {src.name}", received_date=date.today())
            db.add(batch)
        else:
            batch.quantity += a.quantity
            batch.is_active = True
            batch.expiry_date = min(batch.expiry_date, a.expiry_date)
        db.flush()
        add_movement(db, hospital_id=dst.id, medicine_id=med.id, batch=batch, mtype=MovementType.TRANSFER_IN,
                     change=a.quantity, user=user, ref_type="transfer", ref_id=t.reference,
                     note=f"Received from {src.name}")
    t.status, t.received_by, t.received_at = S.RECEIVED.value, user.id, utcnow()
    log_action(db, user, "TRANSFER_RECEIVED", "transfer", t.id, f"{t.reference} received", hospital_id=dst.id)
    _notify_both(db, t, med.name, "TRANSFER_RECEIVED", "INFO", f"Transfer received {t.reference}: {med.name}",
                 f"{dst.name} confirmed receipt of {t.quantity} units of {med.name}.",
                 f"You confirmed receipt of {t.quantity} units of {med.name} from {src.name}. Stock is now available.")
    return t


# ------------------------------------------------------------------ queries ---
def serialize(t: Transfer, user: User | None = None, detail: bool = False) -> dict:
    out = {
        "id": t.id, "reference": t.reference, "status": t.status, "origin": t.origin, "trigger": t.trigger,
        "risk_level": t.risk_level, "quantity": t.quantity,
        "source": {"id": t.source_hospital_id, "name": t.source_hospital.name, "city": t.source_hospital.city},
        "destination": {"id": t.destination_hospital_id, "name": t.destination_hospital.name,
                        "city": t.destination_hospital.city},
        "medicine": {"id": t.medicine_id, "code": t.medicine.code, "name": t.medicine.name,
                     "category": t.medicine.category, "unit": t.medicine.unit},
        "distance_km": t.distance_km, "eta_hours": t.eta_hours, "reason": t.reason,
        "rejection_reason": t.rejection_reason,
        "created_at": t.created_at, "approved_at": t.approved_at, "dispatched_at": t.dispatched_at,
        "received_at": t.received_at, "rejected_at": t.rejected_at,
        "earliest_expiry": (min((a.expiry_date for a in t.allocations), default=None)),
        "actions": allowed_actions(user, t) if user else [],
    }
    if detail:
        snap = json.loads(t.snapshot or "{}")
        out["snapshot"] = snap
        out["allocations"] = [{"batch_number": a.batch_number, "quantity": a.quantity,
                               "expiry_date": a.expiry_date, "released": a.released} for a in t.allocations]
        if not out["allocations"]:
            out["allocations"] = [{"batch_number": a["batch_number"], "quantity": a["quantity"],
                                   "expiry_date": a["expiry_date"], "released": False, "preview": True}
                                  for a in snap.get("allocation_preview", [])]
    return out


def list_transfers(db: Session, user: User, scope: set[int] | None, status: str | None = None, q: str | None = None,
                   hospital_id: int | None = None) -> list[Transfer]:
    query = (db.query(Transfer)
             .options(selectinload(Transfer.allocations), selectinload(Transfer.source_hospital),
                      selectinload(Transfer.destination_hospital), selectinload(Transfer.medicine)))
    if scope is not None:
        query = query.filter((Transfer.source_hospital_id.in_(scope)) | (Transfer.destination_hospital_id.in_(scope)))
    if status:
        query = query.filter(Transfer.status == status)
    if hospital_id:
        query = query.filter((Transfer.source_hospital_id == hospital_id) | (Transfer.destination_hospital_id == hospital_id))
    rows = query.order_by(Transfer.created_at.desc(), Transfer.id.desc()).all()
    if q:
        needle = q.lower()
        rows = [t for t in rows if needle in f"{t.reference} {t.medicine.name} {t.source_hospital.name} "
                                             f"{t.destination_hospital.name}".lower()]
    return rows
