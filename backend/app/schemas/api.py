"""Pydantic request/response models (input validation lives here)."""
from __future__ import annotations

import re
from datetime import date, datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
RoleLiteral = Literal["SUPER_ADMIN", "HOSPITAL_ADMIN", "INVENTORY_MANAGER"]


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ------------------------------------------------------------------- auth ---
class LoginRequest(BaseModel):
    email: str
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def _email(cls, v: str) -> str:
        v = v.strip().lower()
        if not EMAIL_RE.match(v):
            raise ValueError("Enter a valid email address")
        return v


class UserOut(ORM):
    id: int
    email: str
    full_name: str
    role: str
    hospital_id: Optional[int]
    hospital_name: Optional[str] = None
    is_active: bool
    is_demo: bool = False
    last_login_at: Optional[datetime] = None


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    user: UserOut


class UserCreate(BaseModel):
    email: str
    full_name: str = Field(min_length=2, max_length=120)
    password: str = Field(min_length=8, max_length=128)
    role: RoleLiteral
    hospital_id: Optional[int] = None

    @field_validator("email")
    @classmethod
    def _email(cls, v: str) -> str:
        v = v.strip().lower()
        if not EMAIL_RE.match(v):
            raise ValueError("Enter a valid email address")
        return v

    @model_validator(mode="after")
    def _hospital_required(self):
        if self.role != "SUPER_ADMIN" and not self.hospital_id:
            raise ValueError("Hospital users must be assigned to a hospital")
        return self


class UserUpdate(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    role: Optional[RoleLiteral] = None
    hospital_id: Optional[int] = None
    is_active: Optional[bool] = None
    password: Optional[str] = Field(default=None, min_length=8, max_length=128)


class PasswordChange(BaseModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=128)


# --------------------------------------------------------------- hospitals ---
class HospitalIn(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    code: Optional[str] = Field(default=None, max_length=20)
    hospital_type: str = Field(default="Secondary", max_length=40)
    city: str = Field(default="", max_length=80)
    address: str = Field(default="", max_length=255)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    phone: str = Field(default="", max_length=40)
    email: str = Field(default="", max_length=120)
    contact_person: str = Field(default="", max_length=120)
    bed_capacity: int = Field(default=0, ge=0, le=20000)
    is_active: bool = True

    @field_validator("email")
    @classmethod
    def _email(cls, v: str) -> str:
        v = v.strip()
        if v and not EMAIL_RE.match(v):
            raise ValueError("Enter a valid contact email")
        return v


class HospitalOut(ORM):
    id: int
    code: str
    name: str
    hospital_type: str
    city: str
    address: str
    latitude: float
    longitude: float
    phone: str
    email: str
    contact_person: str
    bed_capacity: int
    is_active: bool
    is_simulated: bool


# --------------------------------------------------------------- inventory ---
class MedicineIn(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    code: Optional[str] = Field(default=None, max_length=30)
    generic_name: str = Field(default="", max_length=160)
    category: str = Field(min_length=2, max_length=80)
    dosage_form: str = Field(default="", max_length=40)
    strength: str = Field(default="", max_length=40)
    unit: str = Field(default="unit", max_length=30)
    unit_price: float = Field(default=0, ge=0, le=10_000_000)
    pack_size: int = Field(default=1, ge=1, le=100000)


class MedicineOut(ORM):
    id: int
    code: str
    name: str
    generic_name: str
    category: str
    dosage_form: str
    strength: str
    unit: str
    unit_price: float
    pack_size: int
    is_active: bool


class InventoryCreate(BaseModel):
    hospital_id: int
    medicine_id: Optional[int] = None
    new_medicine: Optional[MedicineIn] = None
    batch_number: str = Field(min_length=1, max_length=60)
    quantity: int = Field(ge=0, le=10_000_000)
    manufacturing_date: Optional[date] = None
    expiry_date: date
    unit_price: float = Field(ge=0, le=10_000_000)
    supplier: str = Field(default="", max_length=120)
    min_stock: Optional[int] = Field(default=None, ge=0)
    max_stock: Optional[int] = Field(default=None, ge=0)
    lead_time_days: Optional[int] = Field(default=None, ge=1, le=365)

    @model_validator(mode="after")
    def _checks(self):
        if not self.medicine_id and not self.new_medicine:
            raise ValueError("Select an existing medicine or provide new medicine details")
        if self.manufacturing_date and self.manufacturing_date >= self.expiry_date:
            raise ValueError("Manufacturing date must be before the expiry date")
        if self.min_stock is not None and self.max_stock is not None and self.max_stock < self.min_stock:
            raise ValueError("Maximum stock level cannot be below the minimum stock level")
        return self


class StockAdjust(BaseModel):
    action: Literal["RECEIVE", "WRITE_OFF", "ADJUST"]
    quantity: int = Field(ge=0, le=10_000_000)
    reason: str = Field(default="", max_length=255)


class BatchPatch(BaseModel):
    expiry_date: Optional[date] = None
    manufacturing_date: Optional[date] = None
    unit_price: Optional[float] = Field(default=None, ge=0)
    supplier: Optional[str] = Field(default=None, max_length=120)


class DeactivateIn(BaseModel):
    reason: str = Field(min_length=3, max_length=255)


class PolicyUpdate(BaseModel):
    min_stock: int = Field(ge=0)
    max_stock: int = Field(ge=0)
    lead_time_days: int = Field(ge=1, le=365)
    supplier: str = Field(default="", max_length=120)

    @model_validator(mode="after")
    def _levels(self):
        if self.max_stock < self.min_stock:
            raise ValueError("Maximum stock level cannot be below the minimum stock level")
        return self


class ConsumptionIn(BaseModel):
    hospital_id: int
    medicine_id: int
    quantity: int = Field(ge=1, le=1_000_000)
    usage_date: Optional[date] = None
    note: str = Field(default="", max_length=255)


# --------------------------------------------------------------- transfers ---
class TransferCreate(BaseModel):
    source_hospital_id: int
    destination_hospital_id: int
    medicine_id: int
    quantity: int = Field(ge=1, le=10_000_000)
    origin: Literal["AI_RECOMMENDATION", "MANUAL"] = "MANUAL"
    recommendation_id: Optional[str] = None
    note: str = Field(default="", max_length=500)


class DecisionIn(BaseModel):
    note: str = Field(default="", max_length=255)


class RejectIn(BaseModel):
    reason: str = Field(min_length=3, max_length=255)


# ------------------------------------------------------------- procurement ---
class POCreate(BaseModel):
    hospital_id: int
    medicine_id: int
    quantity: int = Field(ge=1, le=10_000_000)
    supplier: str = Field(default="", max_length=120)
    expected_date: Optional[date] = None
    unit_cost: Optional[float] = Field(default=None, ge=0)
    priority: Literal["CRITICAL", "HIGH", "MEDIUM", "LOW"] = "MEDIUM"
    reason: str = Field(default="", max_length=1000)
    override: bool = False   # approvers only: order outside the engine's recommendation (reason required)


class POReceive(BaseModel):
    batch_number: str = Field(min_length=1, max_length=60)
    expiry_date: date
    manufacturing_date: Optional[date] = None
    quantity: Optional[int] = Field(default=None, ge=1)

    @model_validator(mode="after")
    def _dates(self):
        if self.manufacturing_date and self.manufacturing_date >= self.expiry_date:
            raise ValueError("Manufacturing date must be before the expiry date")
        return self


# --------------------------------------------------------------- misc ------
class AskIn(BaseModel):
    question: str = Field(min_length=2, max_length=400)
    hospital_id: Optional[int] = None


class SettingsUpdate(BaseModel):
    values: dict[str, float]
