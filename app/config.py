"""Application configuration and Firebase settings for GoRoute."""

import json
import os
from pathlib import Path

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover - optional in bare stdlib environments
    def load_dotenv(*_args, **_kwargs):
        return False

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = BASE_DIR / "dist"
STATIC_ROOT = DIST_DIR if DIST_DIR.exists() else BASE_DIR
TEMPLATE_DIR = BASE_DIR / "template"

ALLOWED_PORTAL_FILES = ("index.html", "staff.html", "admin.html")
ALLOWED_ASSET_PREFIXES = ("style/", "script/", "template/", "css/", "js/")

BOOTSTRAPPED_ADMIN_EMAILS = frozenset({
    "suyambusanthosh02@gmail.com",
    "r25cs074@vvcoe.org",
})


def load_firebase_applet_config():
    """Load non-secret Firebase client identifiers from firebase-applet-config.json."""
    config_path = BASE_DIR / "firebase-applet-config.json"
    if not config_path.exists():
        return {}
    try:
        return json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


class Config:
    SECRET_KEY = os.environ.get("FLASK_SECRET_KEY") or os.urandom(32).hex()
    PORT = int(os.environ.get("PORT", "3000"))
    HOST = os.environ.get("HOST", "0.0.0.0")
    DEBUG = os.environ.get("FLASK_DEBUG", "false").lower() == "true"
    GOOGLE_APPLICATION_CREDENTIALS = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "").strip()
    FIREBASE_CONFIG = load_firebase_applet_config()
    FIREBASE_PROJECT_ID = (
        os.environ.get("FIREBASE_PROJECT_ID")
        or FIREBASE_CONFIG.get("projectId", "")
    )
    FIRESTORE_DATABASE_ID = FIREBASE_CONFIG.get("firestoreDatabaseId", "")
