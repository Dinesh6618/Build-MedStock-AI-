"""Tunable system parameters (stored in `app_settings`, editable by Super Admin)."""
from __future__ import annotations

from dataclasses import asdict, dataclass, fields

from sqlalchemy.orm import Session

from ..models import AppSetting


@dataclass(frozen=True)
class SystemConfig:
    max_transfer_distance_km: float = 120.0     # redistribution radius (estimated road km)
    road_circuity_factor: float = 1.35          # straight-line -> road distance multiplier
    avg_transport_speed_kmph: float = 30.0      # urban/peri-urban medicine transport
    min_remaining_shelf_life_days: int = 30     # shelf life required on arrival (standard rule)
    safety_days: int = 3                        # extra cover a source hospital must keep
    service_level_z: float = 1.65               # ~95% service level for safety stock
    critical_days: int = 3                      # stockout within N days => CRITICAL
    high_days: int = 7                          # stockout within N days (or lead time) => HIGH
    transfer_cover_days: int = 10               # cover a transfer should restore beyond reorder point
    order_cycle_days: int = 30                  # procurement order-up-to coverage


SETTING_META = {
    "max_transfer_distance_km": ("Max redistribution distance (km)", "Hospitals farther than this (estimated road km) are never proposed as sources.", 5, 500),
    "road_circuity_factor": ("Road circuity factor", "Multiplier converting straight-line distance to estimated road distance.", 1.0, 2.5),
    "avg_transport_speed_kmph": ("Average transport speed (km/h)", "Used to estimate delivery time for feasibility checks.", 10, 90),
    "min_remaining_shelf_life_days": ("Minimum shelf life on arrival (days)", "Batches with less remaining life on arrival are excluded from standard transfers.", 7, 365),
    "safety_days": ("Source safety cover (days)", "Extra days of demand a supplying hospital must retain after a transfer.", 0, 30),
    "service_level_z": ("Service-level z-score", "1.65 ~ 95% service level; drives safety stock and reorder points.", 0.5, 3.5),
    "critical_days": ("CRITICAL threshold (days)", "Predicted stockout within this many days is CRITICAL.", 1, 14),
    "high_days": ("HIGH threshold (days)", "Predicted stockout within this many days (or the lead time) is HIGH.", 2, 30),
    "transfer_cover_days": ("Transfer cover (days)", "Days of demand a transfer should restore above the reorder point.", 1, 60),
    "order_cycle_days": ("Procurement cycle (days)", "Days of demand a purchase order should cover beyond the lead time.", 7, 120),
}


def load_config(db: Session) -> SystemConfig:
    rows = {r.key: r.value for r in db.query(AppSetting).all()}
    defaults = SystemConfig()
    values = {}
    for f in fields(SystemConfig):
        raw = rows.get(f.name)
        default = getattr(defaults, f.name)
        if raw is None:
            values[f.name] = default
            continue
        try:
            values[f.name] = type(default)(float(raw)) if isinstance(default, int) else float(raw)
        except ValueError:
            values[f.name] = default
    return SystemConfig(**values)


def config_as_list(cfg: SystemConfig) -> list[dict]:
    out = []
    for key, value in asdict(cfg).items():
        label, desc, lo, hi = SETTING_META[key]
        out.append({"key": key, "label": label, "description": desc, "value": value,
                    "default": getattr(SystemConfig(), key), "min": lo, "max": hi})
    return out


def save_config(db: Session, updates: dict[str, float]) -> SystemConfig:
    for key, value in updates.items():
        if key not in SETTING_META:
            raise ValueError(f"Unknown setting '{key}'")
        _, _, lo, hi = SETTING_META[key]
        if not (lo <= float(value) <= hi):
            raise ValueError(f"{SETTING_META[key][0]} must be between {lo} and {hi}")
        row = db.get(AppSetting, key)
        if row:
            row.value = str(value)
        else:
            db.add(AppSetting(key=key, value=str(value)))
    db.flush()
    cfg = load_config(db)
    if cfg.high_days < cfg.critical_days:
        raise ValueError("HIGH threshold must be >= CRITICAL threshold")
    return cfg
