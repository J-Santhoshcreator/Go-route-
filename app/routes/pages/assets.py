"""Static asset routes serving allowlisted style/, script/, and template/ assets."""

from flask import abort, send_from_directory

from app.config import ALLOWED_ASSET_PREFIXES, ALLOWED_PORTAL_FILES, STATIC_ROOT
from app.routes.pages import pages_bp


@pages_bp.route("/<path:filename>")
def serve_frontend_assets(filename):
    normalized = filename.lstrip("/")
    if normalized in ALLOWED_PORTAL_FILES:
        return send_from_directory(STATIC_ROOT, normalized)

    if normalized.startswith(ALLOWED_ASSET_PREFIXES):
        root_resolved = STATIC_ROOT.resolve()
        target = (root_resolved / normalized).resolve()
        if root_resolved in target.parents and target.is_file():
            return send_from_directory(STATIC_ROOT, normalized)

    abort(404)
