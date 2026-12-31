"""Admin portal HTML routes (admin shell + per-page templates)."""

from flask import send_from_directory

from app.config import STATIC_ROOT
from app.routes.pages import pages_bp, serve_portal_template


@pages_bp.route("/admin")
@pages_bp.route("/admin.html")
def serve_admin_shell():
    return send_from_directory(STATIC_ROOT, "admin.html")


@pages_bp.route("/admin/<page_name>")
@pages_bp.route("/template/admin/<page_name>")
def serve_admin_page(page_name):
    return serve_portal_template("admin", page_name)
