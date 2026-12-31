"""Business logic for recording and validating live GPS bus coordinates."""

from app.models.schemas import (
    BUS_NUMBER_RE,
    normalize_bus_number,
    utc_now_iso,
    validate_coordinates,
)
from app.services.auth_service import get_firestore_client


def record_bus_location(payload, uid):
    """Validate and persist live bus GPS coordinates."""
    code = normalize_bus_number((payload or {}).get("busNumber"))
    if not BUS_NUMBER_RE.match(code):
        return None, ("Invalid busNumber.", 400)

    lat, lng = validate_coordinates((payload or {}).get("lat"), (payload or {}).get("lng"))
    if lat is None or lng is None:
        return None, (
            "Valid latitude (-90..90) and longitude (-180..180) are required.",
            400,
        )

    location_payload = {
        "busNumber": code,
        "lat": lat,
        "lng": lng,
        "speedKmh": float((payload or {}).get("speedKmh") or 0.0),
        "heading": float((payload or {}).get("heading") or 0.0),
        "updatedByUid": uid,
        "updatedAt": utc_now_iso(),
    }

    db = get_firestore_client()
    if db is not None:
        db.collection("locations").document(code).set(location_payload, merge=True)

    return location_payload, None
