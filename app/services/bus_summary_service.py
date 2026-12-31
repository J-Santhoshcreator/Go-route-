"""Business logic for public bus overview summaries and crew masking."""

from app.models.schemas import BUS_NUMBER_RE, mask_contact, normalize_bus_number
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
