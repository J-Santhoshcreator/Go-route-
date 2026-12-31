"""Staff portal HTML routes (staff shell + per-page templates)."""

from flask import send_from_directory

from app.config import STATIC_ROOT
from app.routes.pages import pages_bp, serve_portal_template


@pages_bp.route("/staff")
@pages_bp.route("/staff.html")
def serve_staff_shell():
    return send_from_directory(STATIC_ROOT, "staff.html")


@pages_bp.route("/staff/<page_name>")
@pages_bp.route("/template/staff/<page_name>")
def serve_staff_page(page_name):
    return serve_portal_template("staff", page_name)
