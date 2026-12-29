"""Business logic for bus summaries, live GPS coordinates, and extra-time requests."""

from app.models.schemas import (
    BUS_NUMBER_RE,
    VALID_REQUEST_STATUSES,
    mask_contact,
    normalize_bus_number,
    utc_now_iso,
    validate_coordinates,
)
from app.services.auth_service import get_firestore_client


def _sanitize_crew_summary(summary):
    if not summary:
        return None
    cleaned = dict(summary)
    if "phone" in cleaned:
        cleaned["maskedPhone"] = mask_contact(cleaned.pop("phone"))
    return cleaned


def fetch_public_bus_summary(bus_number):
    """Fetch public bus metadata, masked crew summary, and latest GPS coordinate."""
    code = normalize_bus_number(bus_number)
    if not BUS_NUMBER_RE.match(code):
        return None, ("Invalid bus number format.", 400)

    db = get_firestore_client()
    if db is None:
        return None, ("Firestore backend is not initialized in this environment.", 503)

    bus_snap = db.collection("buses").document(code).get()
    if not bus_snap.exists:
        return None, ("Bus not found.", 404)

    bus_data = bus_snap.to_dict() or {}
    loc_snap = db.collection("locations").document(code).get()
    loc_data = loc_snap.to_dict() if loc_snap.exists else None

    return (
        {
            "busNumber": code,
            "routeName": bus_data.get("routeName"),
            "status": bus_data.get("status", "Active"),
            "driver": _sanitize_crew_summary(bus_data.get("driverSummary")),
            "conductor": _sanitize_crew_summary(bus_data.get("conductorSummary")),
            "location": loc_data,
        },
        None,
    )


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


def update_extra_time_request_status(request_id, payload, uid):
    """Validate and update passenger extra-time request status."""
    status = str((payload or {}).get("status") or "").strip()
    if status not in VALID_REQUEST_STATUSES:
        return None, ("Status must be Approved, Declined, or Boarded.", 400)

    bus_number = normalize_bus_number((payload or {}).get("busNumber"))
    db = get_firestore_client()
    if db is not None:
        req_ref = db.collection("extraTimeRequests").document(request_id)
        snap = req_ref.get()
        if not snap.exists:
            return None, ("Request not found.", 404)
        req_data = snap.to_dict() or {}
        bus_number = bus_number or normalize_bus_number(req_data.get("busNumber"))
        req_ref.update(
            {
                "status": status,
                "handledByUid": uid,
                "updatedAt": utc_now_iso(),
            }
        )

    return {
        "id": request_id,
        "busNumber": bus_number,
        "status": status,
        "updatedAt": utc_now_iso(),
    }, None
