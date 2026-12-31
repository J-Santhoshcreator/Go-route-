"""API blueprint registering modular health, bus, location, and extra-time endpoints."""

from flask import Blueprint

api_bp = Blueprint("api", __name__, url_prefix="/api")

from app.routes.api import buses, extra_time, health, locations  # noqa: E402, F401
