"""CSV export helper."""
from __future__ import annotations

import csv
import io
from typing import Iterable


def _safe(value):
    """Neutralise spreadsheet formula injection and flatten values."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, float):
        return round(value, 2)
    text = str(value)
    if text and text[0] in ("=", "+", "@") or (text.startswith("-") and not text[1:].replace(".", "", 1).isdigit()):
        return "'" + text
    return value


def to_csv(columns: list[dict], rows: Iterable[dict], preamble: list[str] | None = None) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    for line in preamble or []:
        writer.writerow([line])
    if preamble:
        writer.writerow([])
    writer.writerow([c["label"] for c in columns])
    for row in rows:
        writer.writerow([_safe(row.get(c["key"])) for c in columns])
    return buf.getvalue()
