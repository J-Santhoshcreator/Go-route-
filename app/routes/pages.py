"""Routes serving existing GoRoute HTML portals and CSS/JS assets."""

from flask import Blueprint, abort, send_from_directory

from app.config import ALLOWED_ASSET_PREFIXES, ALLOWED_PORTAL_FILES, STATIC_ROOT

pages_bp = Blueprint("pages", __name__)


@pages_bp.route("/")
def serve_root():
    return send_from_directory(STATIC_ROOT, "index.html")


@pages_bp.route("/<path:filename>")
def serve_frontend_assets(filename):
    normalized = filename.lstrip("/")
    if normalized in ALLOWED_PORTAL_FILES:
        return send_from_directory(STATIC_ROOT, normalized)

    if normalized.startswith(ALLOWED_ASSET_PREFIXES):
        target = (STATIC_ROOT / normalized).resolve()
        if STATIC_ROOT.resolve() in target.parents and target.is_file():
            return send_from_directory(STATIC_ROOT, normalized)

    abort(404)
