"""Extra-time request status update and Socket.IO broadcast endpoint."""

from flask import current_app, g, jsonify, request

from app.routes.api import api_bp
from app.services.auth_service import require_roles
from app.services.extra_time_service import update_extra_time_request_status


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
