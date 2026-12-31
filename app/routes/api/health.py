"""Health check endpoint verifying backend and Firestore readiness."""

from flask import jsonify

from app.models.schemas import utc_now_iso
from app.routes.api import api_bp
from app.services.auth_service import get_firestore_client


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
