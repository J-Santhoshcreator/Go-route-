"""Business logic for updating passenger extra-time request decisions."""

from app.models.schemas import (
    VALID_REQUEST_STATUSES,
    normalize_bus_number,
    utc_now_iso,
)
from app.services.auth_service import get_firestore_client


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
