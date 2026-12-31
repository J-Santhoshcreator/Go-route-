"""Public bus lookup API endpoint."""

from flask import jsonify

from app.routes.api import api_bp
from app.services.bus_summary_service import fetch_public_bus_summary


@api_bp.get("/buses/<bus_number>")
def get_bus_summary(bus_number):
    data, error = fetch_public_bus_summary(bus_number)
    if error:
        message, status_code = error
        return jsonify({"error": message}), status_code
    return jsonify(data)
