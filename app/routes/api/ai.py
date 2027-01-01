"""AI API endpoints mirroring server.ts inside the optional Python Flask backend."""

from flask import jsonify, request

from app.routes.api import api_bp
from app.services.ai_route_service import (
    ai_auto_locate,
    ai_check_route,
    ai_rearrange_route,
    ai_status,
)


def _client_ip():
    forwarded = str(request.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
    return forwarded or request.remote_addr or "unknown"


@api_bp.get("/ai/status")
def get_ai_status():
    return jsonify(ai_status())


@api_bp.post("/ai/auto-locate")
def post_ai_auto_locate():
    status, body = ai_auto_locate(request.get_json(silent=True) or {}, client_ip=_client_ip())
    return jsonify(body), status


@api_bp.post("/ai/check-route")
def post_ai_check_route():
    status, body = ai_check_route(request.get_json(silent=True) or {}, client_ip=_client_ip())
    return jsonify(body), status


@api_bp.post("/ai/rearrange-route")
def post_ai_rearrange_route():
    status, body = ai_rearrange_route(request.get_json(silent=True) or {}, client_ip=_client_ip())
    return jsonify(body), status
