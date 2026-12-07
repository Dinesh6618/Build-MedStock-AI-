"""Purchase-order workflow: PENDING_APPROVAL -> APPROVED -> RECEIVED (or REJECTED)."""
from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy.orm import Session

from ..deps import can_approve, can_manage_inventory, is_super
from ..models import (
    Hospital, Medicine, MovementType, OPEN_PO_STATUSES, POStatus, PurchaseOrder, User, utcnow,
)
from ..utils.audit import log_action
from .analysis import get_context
from .inventory_service import InventoryError, add_batch
from .notifications import notify
from .procurement_engine import generate_recommendations_procurement


class ProcurementError(ValueError):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def serialize_po(po: PurchaseOrder, user: User | None = None) -> dict:
    actions: list[str] = []
    if user:
        if po.status == POStatus.PENDING_APPROVAL.value and can_approve(user, po.hospital_id):
            actions = ["approve", "reject"]
        elif po.status == POStatus.APPROVED.value and can_manage_inventory(user, po.hospital_id):
            actions = ["receive"]
    return {
        "id": po.id, "po_number": po.po_number, "status": po.status, "priority": po.priority,
        "hospital": {"id": po.hospital_id, "name": po.hospital.name},
        "medicine": {"id": po.medicine_id, "code": po.medicine.code, "name": po.medicine.name,
                     "unit": po.medicine.unit},
        "quantity": po.quantity, "unit_cost": po.unit_cost, "total_cost": po.total_cost, "supplier": po.supplier,
        "expected_date": po.expected_date, "reason": po.reason, "decision_note": po.decision_note,
        "created_at": po.created_at, "approved_at": po.approved_at, "received_at": po.received_at,
        "actions": actions,
    }


def create_po(db: Session, user: User, data) -> PurchaseOrder:
    if not can_manage_inventory(user, data.hospital_id):
        raise ProcurementError("You can only raise purchase requests for your own hospital", 403)
    ctx = get_context(db)
    key = (data.hospital_id, data.medicine_id)
    pred = ctx.predictions.get(key)
    med = db.get(Medicine, data.medicine_id)
    hosp = db.get(Hospital, data.hospital_id)
    if med is None or hosp is None or pred is None:
        raise ProcurementError("Unknown hospital / medicine combination (add the medicine to this hospital's inventory first)", 404)

    open_pos = [i for i in ctx.inbound.get(key, []) if i.kind == "PO"]
    if open_pos:
        raise ProcurementError(
            f"A purchase order for this medicine is already open ({open_pos[0].ref}, "
            f"{open_pos[0].status.replace('_', ' ').lower()}). Duplicate procurement is blocked.", 409)

    rec = next((r for r in generate_recommendations_procurement(ctx)
                if r["hospital_id"] == data.hospital_id and r["medicine_id"] == data.medicine_id), None)
    override = bool(data.override)
    if override:
        if not can_approve(user, data.hospital_id):
            raise ProcurementError("Only a Hospital Administrator or Super Admin can order outside the recommendation", 403)
        if len(data.reason.strip()) < 10:
            raise ProcurementError("A justification (at least 10 characters) is required for an override order")
    else:
        if rec is None:
            raise ProcurementError(
                "No procurement is required: current stock, incoming supply and pending redistribution already cover "
                "forecast demand. (Administrators may use an override with a justification.)", 409)
        if rec["recommended_quantity"] <= 0:
            raise ProcurementError(
                f"Redistribution can cover this need ({rec['redistribution_potential']} units available from other "
                f"hospitals). Propose the transfer first - procurement is deferred to avoid duplication.", 409)
        room = (pred.max_stock - rec["inventory_position"]) if pred.max_stock else None
        if room is not None and data.quantity > max(room, rec["recommended_quantity"]):
            raise ProcurementError(f"Quantity exceeds the maximum stock level; at most {max(room, 0)} units fit.")

    unit_cost = data.unit_cost if data.unit_cost is not None else ctx.unit_price(*key) or med.unit_price
    lead = pred.lead_time_days
    po = PurchaseOrder(
        po_number="TMP", hospital_id=hosp.id, medicine_id=med.id, quantity=data.quantity, unit_cost=unit_cost,
        total_cost=round(unit_cost * data.quantity, 2), supplier=data.supplier or pred.supplier or "Unassigned",
        status=POStatus.PENDING_APPROVAL.value, priority=data.priority,
        expected_date=data.expected_date or (date.today() + timedelta(days=lead)),
        reason=data.reason or (rec["reason"] if rec else ""), created_by=user.id)
    db.add(po)
    db.flush()
    po.po_number = f"PO-{date.today().year}-{po.id:05d}"
    log_action(db, user, "PO_CREATED", "purchase_order", po.id,
               f"{po.po_number}: {po.quantity} x {med.name} for {hosp.name}", hospital_id=hosp.id)
    notify(db, "PROCUREMENT_UPDATE", "MEDIUM", f"Purchase request {po.po_number} awaiting approval",
           f"{po.quantity} units of {med.name} (INR {po.total_cost:,.0f}) requested for {hosp.name}.",
           hosp.id, med.id, link="/procurement")
    return po


def _load(db: Session, po_id: int) -> PurchaseOrder:
    po = db.get(PurchaseOrder, po_id)
    if po is None:
        raise ProcurementError("Purchase order not found", 404)
    return po


def approve_po(db: Session, user: User, po_id: int, note: str = "") -> PurchaseOrder:
    po = _load(db, po_id)
    if po.status != POStatus.PENDING_APPROVAL.value:
        raise ProcurementError(f"Only pending orders can be approved (this one is {po.status})", 409)
    if not can_approve(user, po.hospital_id):
        raise ProcurementError("Only the Hospital Administrator (or Super Admin) can approve purchases", 403)
    po.status, po.approved_by, po.approved_at, po.decision_note = POStatus.APPROVED.value, user.id, utcnow(), note
    log_action(db, user, "PO_APPROVED", "purchase_order", po.id, f"{po.po_number} approved", hospital_id=po.hospital_id)
    notify(db, "PROCUREMENT_UPDATE", "INFO", f"Purchase order {po.po_number} approved",
           f"{po.quantity} units of {po.medicine.name} approved; expected {po.expected_date}.",
           po.hospital_id, po.medicine_id, link="/procurement")
    return po


def reject_po(db: Session, user: User, po_id: int, reason: str) -> PurchaseOrder:
    po = _load(db, po_id)
    if po.status != POStatus.PENDING_APPROVAL.value:
        raise ProcurementError(f"Only pending orders can be rejected (this one is {po.status})", 409)
    if not can_approve(user, po.hospital_id):
        raise ProcurementError("Only the Hospital Administrator (or Super Admin) can reject purchases", 403)
    po.status, po.approved_by, po.approved_at, po.decision_note = POStatus.REJECTED.value, user.id, utcnow(), reason
    log_action(db, user, "PO_REJECTED", "purchase_order", po.id, f"{po.po_number} rejected: {reason}",
               hospital_id=po.hospital_id)
    return po


def receive_po(db: Session, user: User, po_id: int, data) -> PurchaseOrder:
    po = _load(db, po_id)
    if po.status != POStatus.APPROVED.value:
        raise ProcurementError(f"Only approved orders can be received (this one is {po.status})", 409)
    if not can_manage_inventory(user, po.hospital_id):
        raise ProcurementError("You can only receive orders for your own hospital", 403)
    qty = data.quantity or po.quantity
    if qty > po.quantity:
        raise ProcurementError("Received quantity cannot exceed the ordered quantity")
    try:
        add_batch(db, user, hospital_id=po.hospital_id, medicine=po.medicine, batch_number=data.batch_number,
                  quantity=qty, expiry_date=data.expiry_date, manufacturing_date=data.manufacturing_date,
                  unit_price=po.unit_cost, supplier=po.supplier, mtype=MovementType.RECEIPT,
                  note=f"Received against {po.po_number}")
    except InventoryError as exc:
        raise ProcurementError(str(exc), exc.status) from exc
    po.status, po.received_at = POStatus.RECEIVED.value, utcnow()
    if qty < po.quantity:
        po.decision_note = f"Short delivery: received {qty} of {po.quantity}"
    log_action(db, user, "PO_RECEIVED", "purchase_order", po.id, f"{po.po_number} received ({qty} units)",
               hospital_id=po.hospital_id)
    return po


def list_pos(db: Session, scope: set[int] | None, status: str | None = None) -> list[PurchaseOrder]:
    q = db.query(PurchaseOrder)
    if scope is not None:
        q = q.filter(PurchaseOrder.hospital_id.in_(scope))
    if status:
        q = q.filter(PurchaseOrder.status == status)
    return q.order_by(PurchaseOrder.created_at.desc(), PurchaseOrder.id.desc()).all()
