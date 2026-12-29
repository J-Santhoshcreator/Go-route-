"""REST API endpoints for GoRoute health, bus lookups, GPS updates, and requests."""

from flask import Blueprint, current_app, g, jsonify, request

from app.models.schemas import utc_now_iso
from app.services.auth_service import get_firestore_client, require_roles
from app.services.bus_service import (
    fetch_public_bus_summary,
    record_bus_location,
    update_extra_time_request_status,
)

api_bp = Blueprint("api", __name__, url_prefix="/api")


@api_bp.get("/health")
def health_check():
    db = get_firestore_client()
    return jsonify(
        {
            "status": "ok",
            "service": "GoRoute Flask Backend",
            "firestoreConnected": db is not None,
            "timestamp": utc_now_iso(),
        }
    )


@api_bp.get("/buses/<bus_number>")
def get_bus_summary(bus_number):
    data, error = fetch_public_bus_summary(bus_number)
    if error:
        message, status_code = error
        return jsonify({"error": message}), status_code
    return jsonify(data)


@api_bp.post("/locations")
@require_roles("driver", "conductor", "staff", "admin")
def update_bus_location():
    payload = request.get_json(silent=True) or {}
    location_payload, error = record_bus_location(payload, g.current_user["uid"])
    if error:
        message, status_code = error
        return jsonify({"error": message}), status_code

    socketio = current_app.extensions.get("socketio")
    if socketio is not None:
        socketio.emit(
            "location_update",
            location_payload,
            to=f"bus:{location_payload['busNumber']}",
        )

    return jsonify({"ok": True, "location": location_payload})


@api_bp.post("/extra-time-requests/<request_id>/status")
@require_roles("driver", "conductor", "staff", "admin")
def update_extra_time_status(request_id):
    payload = request.get_json(silent=True) or {}
    event_payload, error = update_extra_time_request_status(
        request_id, payload, g.current_user["uid"]
    )
    if error:
        message, status_code = error
        return jsonify({"error": message}), status_code

    socketio = current_app.extensions.get("socketio")
    if socketio is not None and event_payload.get("busNumber"):
        socketio.emit(
            "extra_time_status_update",
            event_payload,
            to=f"bus:{event_payload['busNumber']}",
        )

    return jsonify({"ok": True, "request": event_payload})
