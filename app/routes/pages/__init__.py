"""Page blueprint registering modular passenger, staff, admin, and asset routes."""

from flask import Blueprint, abort, send_from_directory

from app.config import STATIC_ROOT, TEMPLATE_DIR

pages_bp = Blueprint("pages", __name__)


def serve_portal_template(portal: str, page_name: str):
    """Safely serve a per-page semantic HTML template from template/<portal>/."""
    clean_name = page_name.strip().lstrip("/")
    if not clean_name.endswith(".html"):
        clean_name = f"{clean_name}.html"

    base_dir = (TEMPLATE_DIR / portal).resolve()
    target = (base_dir / clean_name).resolve()
    if base_dir not in target.parents or not target.is_file():
        abort(404)
    return send_from_directory(base_dir, target.name)


from app.routes.pages import admin_pages, assets, passenger_pages, staff_pages  # noqa: E402, F401
