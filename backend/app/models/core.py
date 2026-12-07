"""ORM models for MedStock AI.

Enumerated values are stored as plain strings (validated in the schema/service
layer) so migrations stay portable between SQLite and PostgreSQL.
"""
from __future__ import annotations

import enum
from datetime import date, datetime, timezone

from sqlalchemy import (
    Boolean, CheckConstraint, Date, DateTime, Float, ForeignKey, Index, Integer,
    String, Text, UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from ..database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


# ----------------------------------------------------------------- enums ---
class Role(str, enum.Enum):
    SUPER_ADMIN = "SUPER_ADMIN"
    HOSPITAL_ADMIN = "HOSPITAL_ADMIN"
    INVENTORY_MANAGER = "INVENTORY_MANAGER"


class TransferStatus(str, enum.Enum):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    DISPATCHED = "DISPATCHED"
    RECEIVED = "RECEIVED"
    REJECTED = "REJECTED"


OPEN_TRANSFER_STATUSES = (TransferStatus.PENDING.value, TransferStatus.APPROVED.value, TransferStatus.DISPATCHED.value)


class POStatus(str, enum.Enum):
    PENDING_APPROVAL = "PENDING_APPROVAL"
    APPROVED = "APPROVED"
    RECEIVED = "RECEIVED"
    REJECTED = "REJECTED"


OPEN_PO_STATUSES = (POStatus.PENDING_APPROVAL.value, POStatus.APPROVED.value)


class MovementType(str, enum.Enum):
    RECEIPT = "RECEIPT"
    IMPORT = "IMPORT"
    ADJUSTMENT = "ADJUSTMENT"
    CONSUMPTION = "CONSUMPTION"
    TRANSFER_OUT = "TRANSFER_OUT"
    TRANSFER_IN = "TRANSFER_IN"
    WRITE_OFF = "WRITE_OFF"
    DEACTIVATE = "DEACTIVATE"
    REACTIVATE = "REACTIVATE"


# ---------------------------------------------------------------- tables ---
class Hospital(Base):
    __tablename__ = "hospitals"

    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(20), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(160), index=True)
    hospital_type: Mapped[str] = mapped_column(String(40), default="Secondary")
    city: Mapped[str] = mapped_column(String(80), default="")
    address: Mapped[str] = mapped_column(String(255), default="")
    latitude: Mapped[float] = mapped_column(Float)
    longitude: Mapped[float] = mapped_column(Float)
    phone: Mapped[str] = mapped_column(String(40), default="")
    email: Mapped[str] = mapped_column(String(120), default="")
    contact_person: Mapped[str] = mapped_column(String(120), default="")
    bed_capacity: Mapped[int] = mapped_column(Integer, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(160), unique=True, index=True)
    full_name: Mapped[str] = mapped_column(String(120))
    password_hash: Mapped[str] = mapped_column(String(200))
    role: Mapped[str] = mapped_column(String(30), default=Role.INVENTORY_MANAGER.value)
    hospital_id: Mapped[int | None] = mapped_column(ForeignKey("hospitals.id"), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    hospital: Mapped[Hospital | None] = relationship()


class Medicine(Base):
    """Medicine catalogue entry (shared by all hospitals)."""
    __tablename__ = "medicines"

    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(30), unique=True, index=True)   # Medicine ID, e.g. MED-0001
    name: Mapped[str] = mapped_column(String(160), index=True)
    generic_name: Mapped[str] = mapped_column(String(160), default="")
    category: Mapped[str] = mapped_column(String(80), index=True)
    dosage_form: Mapped[str] = mapped_column(String(40), default="")
    strength: Mapped[str] = mapped_column(String(40), default="")
    unit: Mapped[str] = mapped_column(String(30), default="unit")
    unit_price: Mapped[float] = mapped_column(Float, default=0.0)
    pack_size: Mapped[int] = mapped_column(Integer, default=1)
    is_essential: Mapped[bool] = mapped_column(Boolean, default=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class StockPolicy(Base):
    """Per hospital + medicine stocking rules (min/max level, supplier, lead time)."""
    __tablename__ = "stock_policies"
    __table_args__ = (
        UniqueConstraint("hospital_id", "medicine_id", name="uq_policy_pair"),
        CheckConstraint("min_stock >= 0 AND max_stock >= min_stock", name="ck_policy_levels"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    hospital_id: Mapped[int] = mapped_column(ForeignKey("hospitals.id"), index=True)
    medicine_id: Mapped[int] = mapped_column(ForeignKey("medicines.id"), index=True)
    min_stock: Mapped[int] = mapped_column(Integer, default=0)
    max_stock: Mapped[int] = mapped_column(Integer, default=0)
    supplier: Mapped[str] = mapped_column(String(120), default="")
    lead_time_days: Mapped[int] = mapped_column(Integer, default=5)


class InventoryBatch(Base):
    __tablename__ = "inventory_batches"
    __table_args__ = (
        UniqueConstraint("hospital_id", "medicine_id", "batch_number", name="uq_batch_identity"),
        CheckConstraint("quantity >= 0", name="ck_batch_qty_nonneg"),
        CheckConstraint("reserved_quantity >= 0 AND reserved_quantity <= quantity", name="ck_batch_reserved"),
        Index("ix_batch_pair", "hospital_id", "medicine_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    hospital_id: Mapped[int] = mapped_column(ForeignKey("hospitals.id"))
    medicine_id: Mapped[int] = mapped_column(ForeignKey("medicines.id"))
    batch_number: Mapped[str] = mapped_column(String(60))
    quantity: Mapped[int] = mapped_column(Integer, default=0)
    reserved_quantity: Mapped[int] = mapped_column(Integer, default=0)   # held for APPROVED transfers
    manufacturing_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    expiry_date: Mapped[date] = mapped_column(Date, index=True)
    unit_price: Mapped[float] = mapped_column(Float, default=0.0)
    supplier: Mapped[str] = mapped_column(String(120), default="")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    received_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)

    hospital: Mapped[Hospital] = relationship()
    medicine: Mapped[Medicine] = relationship()


class StockMovement(Base):
    """Immutable inventory ledger - the audit trail of every stock change."""
    __tablename__ = "stock_movements"
    __table_args__ = (Index("ix_move_pair_time", "hospital_id", "medicine_id", "created_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    hospital_id: Mapped[int] = mapped_column(ForeignKey("hospitals.id"), index=True)
    medicine_id: Mapped[int] = mapped_column(ForeignKey("medicines.id"), index=True)
    batch_id: Mapped[int | None] = mapped_column(ForeignKey("inventory_batches.id"), nullable=True)
    batch_number: Mapped[str] = mapped_column(String(60), default="")
    movement_type: Mapped[str] = mapped_column(String(20), index=True)
    quantity_change: Mapped[int] = mapped_column(Integer)         # signed
    balance_after: Mapped[int | None] = mapped_column(Integer, nullable=True)   # batch balance after the change
    reference_type: Mapped[str] = mapped_column(String(30), default="")
    reference_id: Mapped[str] = mapped_column(String(40), default="")
    note: Mapped[str] = mapped_column(String(255), default="")
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)

    hospital: Mapped[Hospital] = relationship()
    medicine: Mapped[Medicine] = relationship()
    user: Mapped[User | None] = relationship()


class ConsumptionRecord(Base):
    """Daily dispensed quantity per hospital + medicine (the ML training data)."""
    __tablename__ = "consumption_records"
    __table_args__ = (
        UniqueConstraint("hospital_id", "medicine_id", "usage_date", name="uq_consumption_day"),
        CheckConstraint("quantity >= 0", name="ck_consumption_nonneg"),
        Index("ix_consumption_pair_date", "hospital_id", "medicine_id", "usage_date"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    hospital_id: Mapped[int] = mapped_column(ForeignKey("hospitals.id"))
    medicine_id: Mapped[int] = mapped_column(ForeignKey("medicines.id"))
    usage_date: Mapped[date] = mapped_column(Date)
    quantity: Mapped[int] = mapped_column(Integer, default=0)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=False)


class PurchaseOrder(Base):
    __tablename__ = "purchase_orders"

    id: Mapped[int] = mapped_column(primary_key=True)
    po_number: Mapped[str] = mapped_column(String(30), unique=True, index=True)
    hospital_id: Mapped[int] = mapped_column(ForeignKey("hospitals.id"), index=True)
    medicine_id: Mapped[int] = mapped_column(ForeignKey("medicines.id"), index=True)
    quantity: Mapped[int] = mapped_column(Integer)
    unit_cost: Mapped[float] = mapped_column(Float, default=0.0)
    total_cost: Mapped[float] = mapped_column(Float, default=0.0)
    supplier: Mapped[str] = mapped_column(String(120), default="")
    status: Mapped[str] = mapped_column(String(20), default=POStatus.PENDING_APPROVAL.value, index=True)
    priority: Mapped[str] = mapped_column(String(10), default="MEDIUM")
    expected_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    reason: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    approved_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    approved_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    received_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    decision_note: Mapped[str] = mapped_column(String(255), default="")

    hospital: Mapped[Hospital] = relationship()
    medicine: Mapped[Medicine] = relationship()


class Transfer(Base):
    __tablename__ = "transfers"
    __table_args__ = (CheckConstraint("quantity > 0", name="ck_transfer_qty_pos"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    reference: Mapped[str] = mapped_column(String(30), unique=True, index=True)
    source_hospital_id: Mapped[int] = mapped_column(ForeignKey("hospitals.id"), index=True)
    destination_hospital_id: Mapped[int] = mapped_column(ForeignKey("hospitals.id"), index=True)
    medicine_id: Mapped[int] = mapped_column(ForeignKey("medicines.id"), index=True)
    quantity: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default=TransferStatus.PENDING.value, index=True)
    origin: Mapped[str] = mapped_column(String(30), default="MANUAL")     # AI_RECOMMENDATION | MANUAL
    trigger: Mapped[str] = mapped_column(String(30), default="SHORTAGE")  # SHORTAGE | EXPIRY_PREVENTION
    risk_level: Mapped[str] = mapped_column(String(10), default="")
    distance_km: Mapped[float] = mapped_column(Float, default=0.0)
    eta_hours: Mapped[float] = mapped_column(Float, default=0.0)
    reason: Mapped[str] = mapped_column(Text, default="")
    snapshot: Mapped[str] = mapped_column(Text, default="{}")             # JSON evidence at proposal time
    rejection_reason: Mapped[str] = mapped_column(String(255), default="")
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    approved_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    dispatched_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    received_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    rejected_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    approved_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    dispatched_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    received_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    rejected_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    source_hospital: Mapped[Hospital] = relationship(foreign_keys=[source_hospital_id])
    destination_hospital: Mapped[Hospital] = relationship(foreign_keys=[destination_hospital_id])
    medicine: Mapped[Medicine] = relationship()
    allocations: Mapped[list["TransferAllocation"]] = relationship(
        back_populates="transfer", cascade="all, delete-orphan")


class TransferAllocation(Base):
    """FEFO batch allocation reserved at approval time."""
    __tablename__ = "transfer_allocations"
    __table_args__ = (CheckConstraint("quantity > 0", name="ck_alloc_qty_pos"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    transfer_id: Mapped[int] = mapped_column(ForeignKey("transfers.id"), index=True)
    batch_id: Mapped[int] = mapped_column(ForeignKey("inventory_batches.id"))
    batch_number: Mapped[str] = mapped_column(String(60))
    quantity: Mapped[int] = mapped_column(Integer)
    expiry_date: Mapped[date] = mapped_column(Date)
    manufacturing_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    unit_price: Mapped[float] = mapped_column(Float, default=0.0)
    released: Mapped[bool] = mapped_column(Boolean, default=False)   # reservation released (rejected/dispatched)

    transfer: Mapped[Transfer] = relationship(back_populates="allocations")


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(primary_key=True)
    hospital_id: Mapped[int | None] = mapped_column(ForeignKey("hospitals.id"), nullable=True, index=True)
    medicine_id: Mapped[int | None] = mapped_column(ForeignKey("medicines.id"), nullable=True)
    transfer_id: Mapped[int | None] = mapped_column(ForeignKey("transfers.id"), nullable=True)
    type: Mapped[str] = mapped_column(String(30), index=True)
    priority: Mapped[str] = mapped_column(String(10), index=True)
    title: Mapped[str] = mapped_column(String(200))
    message: Mapped[str] = mapped_column(Text)
    link: Mapped[str] = mapped_column(String(120), default="")
    source: Mapped[str] = mapped_column(String(10), default="EVENT")   # SCAN (auto-resolving) | EVENT
    dedupe_key: Mapped[str | None] = mapped_column(String(160), unique=True, nullable=True)
    is_read: Mapped[bool] = mapped_column(Boolean, default=False)
    is_resolved: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)

    hospital: Mapped[Hospital | None] = relationship()
    medicine: Mapped[Medicine | None] = relationship()


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    user_email: Mapped[str] = mapped_column(String(160), default="system")
    hospital_id: Mapped[int | None] = mapped_column(ForeignKey("hospitals.id"), nullable=True, index=True)
    action: Mapped[str] = mapped_column(String(50), index=True)
    entity_type: Mapped[str] = mapped_column(String(30), default="")
    entity_id: Mapped[str] = mapped_column(String(40), default="")
    summary: Mapped[str] = mapped_column(String(300), default="")
    detail: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[str] = mapped_column(String(120))
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)
