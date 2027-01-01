"""API blueprint registering modular health, bus, location, extra-time, and AI endpoints."""

from flask import Blueprint

api_bp = Blueprint("api", __name__, url_prefix="/api")

from app.routes.api import ai, buses, extra_time, health, locations  # noqa: E402, F401
