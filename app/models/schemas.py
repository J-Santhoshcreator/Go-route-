"""Validation helpers and domain constants matching Firestore rules."""

from datetime import datetime, timezone
import re

BUS_NUMBER_RE = re.compile(r"^[A-Z0-9-]{2,20}$")
VALID_REQUEST_STATUSES = frozenset({"Approved", "Declined", "Boarded"})


def utc_now_iso():
    """Return current UTC timestamp formatted as ISO-8601 string."""
    return datetime.now(timezone.utc).isoformat()


def normalize_bus_number(value):
    """Normalize bus identifiers to uppercase without whitespace."""
    return re.sub(r"\s+", "", str(value or "").strip().upper())


def mask_contact(value):
    """Mask phone/contact values before returning public crew summaries."""
    raw = str(value or "").strip()
    if len(raw) <= 4:
        return "****"
    return f"{'*' * max(4, len(raw) - 4)}{raw[-4:]}"


def validate_coordinates(lat, lng):
    """Validate geographic latitude (-90..90) and longitude (-180..180)."""
    try:
        lat_val = float(lat)
        lng_val = float(lng)
    except (TypeError, ValueError):
        return None, None
    if not (-90.0 <= lat_val <= 90.0 and -180.0 <= lng_val <= 180.0):
        return None, None
    return lat_val, lng_val
