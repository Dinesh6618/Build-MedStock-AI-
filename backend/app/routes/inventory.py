from __future__ import annotations

from datetime import date, timedelta

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import Response
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import (
    assert_hospital_access, assert_inventory_write, can_manage_inventory, get_current_user, is_super, scope_hospitals,
)
from ..models import Hospital, InventoryBatch, Medicine, StockMovement, StockPolicy, User
from ..schemas import (
    BatchPatch, ConsumptionIn, DeactivateIn, InventoryCreate, MedicineIn, MedicineOut, PolicyUpdate, StockAdjust,
)
from ..services import inventory_service as inv
from ..services.analysis import get_context
from ..utils.audit import log_action

router = APIRouter(prefix="/inventory", tags=["Medicine Inventory"])
catalog_router = APIRouter(prefix="/medicines", tags=["Medicine Inventory"])


def _wrap(fn):
    try:
        return fn()
    except inv.InventoryError as exc:
        raise HTTPException(exc.status, str(exc)) from exc


def _batch_or_404(db: Session, batch_id: int, user: User) -> InventoryBatch:
    b = db.get(InventoryBatch, batch_id)
    if b is None:
        raise HTTPException(404, "Batch not found")
    assert_hospital_access(user, b.hospital_id)
    return b


def _serialize_batch(b: InventoryBatch, today: date) -> dict:
    days = (b.expiry_date - today).days
    if not b.is_active:
        st = "INACTIVE"
    elif days < 0:
        st = "EXPIRED"
    elif days <= 30:
        st = "EXPIRING"
    else:
        st = "ACTIVE"
    return {
        "id": b.id, "hospital_id": b.hospital_id, "hospital_name": b.hospital.name,
        "medicine_id": b.medicine_id, "medicine_code": b.medicine.code, "medicine_name": b.medicine.name,
        "category": b.medicine.category, "unit": b.medicine.unit, "batch_number": b.batch_number,
        "quantity": b.quantity, "reserved": b.reserved_quantity, "available": b.quantity - b.reserved_quantity,
        "manufacturing_date": b.manufacturing_date, "expiry_date": b.expiry_date, "days_to_expiry": days,
        "unit_price": b.unit_price, "value": round(b.quantity * b.unit_price, 2), "supplier": b.supplier,
        "is_active": b.is_active, "status": st, "received_date": b.received_date,
    }


# ----------------------------------------------------------------- catalogue ---
@catalog_router.get("", response_model=list[MedicineOut], summary="Medicine catalogue")
def list_medicines(q: str | None = None, category: str | None = None, user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)):
    query = db.query(Medicine).filter(Medicine.is_active.is_(True))
    if q:
        like = f"%{q.lower()}%"
        query = query.filter(or_(func.lower(Medicine.name).like(like), func.lower(Medicine.code).like(like),
                                 func.lower(Medicine.generic_name).like(like)))
    if category:
        query = query.filter(Medicine.category == category)
    return query.order_by(Medicine.name).all()


@catalog_router.post("", response_model=MedicineOut, status_code=201, summary="Add a medicine to the catalogue")
def create_medicine(body: MedicineIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    med = _wrap(lambda: inv.create_medicine(db, body))
    log_action(db, user, "MEDICINE_CREATED", "medicine", med.id, f"Added {med.name} ({med.code}) to the catalogue")
    db.commit()
    return med


# --------------------------------------------------------------- stock view ---
@router.get("/stock", summary="Hospital-wise stock per medicine (aggregated over batches)")
def stock_overview(hospital_id: int | None = None, category: str | None = None, q: str | None = None,
                   status: str | None = Query(None, description="OUT_OF_STOCK | BELOW_MIN | NORMAL | OVERSTOCK"),
                   user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = get_context(db)
    scope = scope_hospitals(user)
    if hospital_id:
        assert_hospital_access(user, hospital_id)
    rows = []
    for p in ctx.predictions.values():
        if scope is not None and p.hospital_id not in scope:
            continue
        if hospital_id and p.hospital_id != hospital_id:
            continue
        m, h = ctx.medicines[p.medicine_id], ctx.hospitals[p.hospital_id]
        if category and m.category != category:
            continue
        if status and p.stock_status != status:
            continue
        if q and q.lower() not in f"{m.name} {m.code} {m.generic_name} {h.name}".lower():
            continue
        batches = ctx.batches.get(p.key, [])
        live = [b for b in batches if b.expiry_date >= ctx.today]
        rows.append({
            "hospital_id": h.id, "hospital_name": h.name, "medicine_id": m.id, "medicine_code": m.code,
            "medicine_name": m.name, "category": m.category, "unit": m.unit, "usable_stock": p.usable_stock,
            "on_hand": p.on_hand, "reserved": p.reserved, "expired_qty": p.expired_qty,
            "min_stock": p.min_stock, "max_stock": p.max_stock, "lead_time_days": p.lead_time_days,
            "supplier": p.supplier, "status": p.stock_status, "risk": p.risk, "days_remaining": p.days_remaining,
            "avg_daily": p.avg_daily_30, "batch_count": len(batches),
            "nearest_expiry": min((b.expiry_date for b in live), default=None),
            "value": round(sum(b.quantity * (b.unit_price or m.unit_price) for b in live), 2),
        })
    rows.sort(key=lambda r: (r["hospital_name"], r["medicine_name"]))
    categories = sorted({m.category for m in ctx.medicines.values()})
    return {"items": rows, "total": len(rows), "categories": categories}


@router.get("/batches", summary="Batch-wise inventory")
def list_batches(hospital_id: int | None = None, medicine_id: int | None = None, category: str | None = None,
                 q: str | None = None, status: str | None = Query(None, description="ACTIVE|EXPIRING|EXPIRED|INACTIVE"),
                 limit: int = Query(200, ge=1, le=1000), offset: int = Query(0, ge=0),
                 user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    scope = scope_hospitals(user)
    query = db.query(InventoryBatch).join(Medicine).join(Hospital, Hospital.id == InventoryBatch.hospital_id)
    if scope is not None:
        query = query.filter(InventoryBatch.hospital_id.in_(scope))
    if hospital_id:
        assert_hospital_access(user, hospital_id)
        query = query.filter(InventoryBatch.hospital_id == hospital_id)
    if medicine_id:
        query = query.filter(InventoryBatch.medicine_id == medicine_id)
    if category:
        query = query.filter(Medicine.category == category)
    if q:
        like = f"%{q.lower()}%"
        query = query.filter(or_(func.lower(Medicine.name).like(like), func.lower(InventoryBatch.batch_number).like(like),
                                 func.lower(Medicine.code).like(like), func.lower(InventoryBatch.supplier).like(like)))
    today = date.today()
    if status == "INACTIVE":
        query = query.filter(InventoryBatch.is_active.is_(False))
    elif status:
        query = query.filter(InventoryBatch.is_active.is_(True))
        if status == "EXPIRED":
            query = query.filter(InventoryBatch.expiry_date < today)
        elif status == "EXPIRING":
            query = query.filter(InventoryBatch.expiry_date >= today, InventoryBatch.expiry_date <= today + timedelta(days=30))
        elif status == "ACTIVE":
            query = query.filter(InventoryBatch.expiry_date > today + timedelta(days=30))
    total = query.count()
    rows = query.order_by(InventoryBatch.expiry_date, InventoryBatch.id).offset(offset).limit(limit).all()
    return {"total": total, "items": [_serialize_batch(b, today) for b in rows]}


@router.post("/batches", status_code=201, summary="Add a medicine batch (creates the medicine if new)")
def create_batch(body: InventoryCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    assert_inventory_write(user, body.hospital_id)

    def run():
        med = db.get(Medicine, body.medicine_id) if body.medicine_id else inv.create_medicine(db, body.new_medicine)
        if med is None or not med.is_active:
            raise inv.InventoryError("Medicine not found", 404)
        return inv.add_batch(db, user, hospital_id=body.hospital_id, medicine=med, batch_number=body.batch_number,
                             quantity=body.quantity, expiry_date=body.expiry_date,
                             manufacturing_date=body.manufacturing_date, unit_price=body.unit_price,
                             supplier=body.supplier, min_stock=body.min_stock, max_stock=body.max_stock,
                             lead_time_days=body.lead_time_days)
    batch = _wrap(run)
    db.commit()
    db.refresh(batch)
    return _serialize_batch(batch, date.today())


@router.patch("/batches/{batch_id}", summary="Edit batch details (dates, price, supplier)")
def patch_batch(batch_id: int, body: BatchPatch, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    b = _batch_or_404(db, batch_id, user)
    assert_inventory_write(user, b.hospital_id)
    exp = body.expiry_date or b.expiry_date
    mfg = body.manufacturing_date if body.manufacturing_date is not None else b.manufacturing_date
    if mfg and mfg >= exp:
        raise HTTPException(422, "Manufacturing date must be before the expiry date")
    if body.expiry_date and body.expiry_date != b.expiry_date and b.reserved_quantity:
        raise HTTPException(422, "Expiry date cannot be changed while stock is reserved for an approved transfer")
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(b, k, v)
    log_action(db, user, "INVENTORY_EDIT", "batch", b.id, f"Edited batch {b.batch_number}", hospital_id=b.hospital_id)
    db.commit()
    return _serialize_batch(b, date.today())


@router.post("/batches/{batch_id}/adjust", summary="Receive, write off or adjust stock (never below zero)")
def adjust(batch_id: int, body: StockAdjust, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    b = _batch_or_404(db, batch_id, user)
    assert_inventory_write(user, b.hospital_id)
    _wrap(lambda: inv.adjust_batch(db, user, b, body.action, body.quantity, body.reason))
    db.commit()
    return _serialize_batch(b, date.today())


@router.post("/batches/{batch_id}/deactivate", summary="Deactivate (soft-remove) a batch")
def deactivate(batch_id: int, body: DeactivateIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    b = _batch_or_404(db, batch_id, user)
    assert_inventory_write(user, b.hospital_id)
    _wrap(lambda: inv.deactivate_batch(db, user, b, body.reason))
    db.commit()
    return _serialize_batch(b, date.today())


@router.post("/batches/{batch_id}/reactivate", summary="Reactivate a deactivated batch")
def reactivate(batch_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    b = _batch_or_404(db, batch_id, user)
    assert_inventory_write(user, b.hospital_id)
    _wrap(lambda: inv.reactivate_batch(db, user, b))
    db.commit()
    return _serialize_batch(b, date.today())


@router.put("/policies", summary="Set min / max stock level, lead time and supplier for a hospital's medicine")
def update_policy(hospital_id: int, medicine_id: int, body: PolicyUpdate, user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)):
    assert_inventory_write(user, hospital_id)
    if db.get(Medicine, medicine_id) is None or db.get(Hospital, hospital_id) is None:
        raise HTTPException(404, "Unknown hospital or medicine")
    pol = db.query(StockPolicy).filter_by(hospital_id=hospital_id, medicine_id=medicine_id).first()
    if pol is None:
        pol = StockPolicy(hospital_id=hospital_id, medicine_id=medicine_id)
        db.add(pol)
    pol.min_stock, pol.max_stock, pol.lead_time_days, pol.supplier = (
        body.min_stock, body.max_stock, body.lead_time_days, body.supplier)
    log_action(db, user, "POLICY_UPDATED", "medicine", medicine_id,
               f"Stock levels set to min {body.min_stock} / max {body.max_stock}", hospital_id=hospital_id)
    db.commit()
    return {"hospital_id": hospital_id, "medicine_id": medicine_id, "min_stock": pol.min_stock,
            "max_stock": pol.max_stock, "lead_time_days": pol.lead_time_days, "supplier": pol.supplier}


@router.post("/consumption", summary="Record dispensed quantity (FEFO deduction, creates ML training data)")
def record_consumption(body: ConsumptionIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    assert_inventory_write(user, body.hospital_id)
    result = _wrap(lambda: inv.record_consumption(db, user, body.hospital_id, body.medicine_id, body.quantity,
                                                   body.usage_date, body.note))
    db.commit()
    return result


@router.get("/movements", summary="Stock movement history (immutable ledger)")
def movements(hospital_id: int | None = None, medicine_id: int | None = None, movement_type: str | None = None,
              batch_id: int | None = None, limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0),
              user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    scope = scope_hospitals(user)
    query = db.query(StockMovement)
    if scope is not None:
        query = query.filter(StockMovement.hospital_id.in_(scope))
    if hospital_id:
        assert_hospital_access(user, hospital_id)
        query = query.filter(StockMovement.hospital_id == hospital_id)
    if medicine_id:
        query = query.filter(StockMovement.medicine_id == medicine_id)
    if batch_id:
        query = query.filter(StockMovement.batch_id == batch_id)
    if movement_type:
        query = query.filter(StockMovement.movement_type == movement_type)
    total = query.count()
    rows = query.order_by(StockMovement.created_at.desc(), StockMovement.id.desc()).offset(offset).limit(limit).all()
    return {"total": total, "items": [{
        "id": m.id, "created_at": m.created_at, "hospital_id": m.hospital_id, "hospital_name": m.hospital.name,
        "medicine_id": m.medicine_id, "medicine_name": m.medicine.name, "batch_number": m.batch_number,
        "movement_type": m.movement_type, "quantity_change": m.quantity_change, "balance_after": m.balance_after,
        "note": m.note, "reference": m.reference_id, "user": m.user.full_name if m.user else "System / seed data",
    } for m in rows]}


SAMPLE_CSV = """medicine_code,medicine_name,category,batch_number,quantity,manufacturing_date,expiry_date,unit_price,supplier,min_stock,max_stock
,Cetirizine 10 mg,Antihistamine,CET-SAMPLE-01,240,2026-06-01,2028-05-31,1.4,Helix Medical Supplies,60,400
,Salbutamol Inhaler 100 mcg,Respiratory,SAL-SAMPLE-01,80,2026-07-15,2028-07-14,96,Orion Healthcare Wholesale,20,150
,Ondansetron 4 mg,Antiemetic,OND-SAMPLE-01,150,2026-05-20,2028-05-19,6.5,Corvus Pharma Distribution,40,260
"""


@router.get("/sample-csv", summary="Sample CSV for the import feature")
def sample_csv(user: User = Depends(get_current_user)):
    return Response(SAMPLE_CSV, media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="medstock_sample_import.csv"'})


@router.post("/import", summary="Import inventory batches from CSV")
async def import_csv(hospital_id: int, file: UploadFile = File(...), user: User = Depends(get_current_user),
                     db: Session = Depends(get_db)):
    assert_inventory_write(user, hospital_id)
    if db.get(Hospital, hospital_id) is None:
        raise HTTPException(404, "Hospital not found")
    raw = await file.read()
    if len(raw) > 2_000_000:
        raise HTTPException(413, "CSV file is too large (limit 2 MB)")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(422, "The file must be UTF-8 encoded CSV")
    result = _wrap(lambda: inv.import_csv(db, user, hospital_id, text))
    db.commit()
    return result
