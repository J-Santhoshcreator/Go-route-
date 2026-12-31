"""Staff/Admin live GPS location ingestion and Socket.IO broadcast endpoint."""

from flask import current_app, g, jsonify, request

from app.routes.api import api_bp
from app.services.auth_service import require_roles
from app.services.location_service import record_bus_location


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
