"""Passenger portal HTML routes (root shell + per-page templates)."""

from flask import send_from_directory

from app.config import STATIC_ROOT
from app.routes.pages import pages_bp, serve_portal_template


@pages_bp.route("/")
@pages_bp.route("/index.html")
def serve_passenger_shell():
    return send_from_directory(STATIC_ROOT, "index.html")


@pages_bp.route("/passenger/<page_name>")
@pages_bp.route("/template/passenger/<page_name>")
def serve_passenger_page(page_name):
    return serve_portal_template("passenger", page_name)
