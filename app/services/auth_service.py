"""Firebase Admin initialization, ID token verification, and role-based access guards."""

from functools import wraps
import os

from flask import g, jsonify, request

from app.config import BOOTSTRAPPED_ADMIN_EMAILS, Config

try:
    import firebase_admin
    from firebase_admin import auth as fb_auth
    from firebase_admin import credentials, firestore
except ImportError:  # pragma: no cover
    firebase_admin = None
    fb_auth = None
    credentials = None
    firestore = None

_firestore_client = None
_firestore_initialized = False


def get_firestore_client():
    """Lazily initialize and return the named Cloud Firestore client when configured."""
    global _firestore_client, _firestore_initialized
    if _firestore_initialized:
        return _firestore_client

    _firestore_initialized = True
    if firebase_admin is None or firestore is None:
        return None

    try:
        if not firebase_admin._apps:
            options = (
                {"projectId": Config.FIREBASE_PROJECT_ID}
                if Config.FIREBASE_PROJECT_ID
                else None
            )
            cred_path = Config.GOOGLE_APPLICATION_CREDENTIALS
            if cred_path and os.path.exists(cred_path):
                firebase_admin.initialize_app(credentials.Certificate(cred_path), options)
            else:
                firebase_admin.initialize_app(options=options)

        if Config.FIRESTORE_DATABASE_ID:
            _firestore_client = firestore.client(database_id=Config.FIRESTORE_DATABASE_ID)
        else:
            _firestore_client = firestore.client()
    except Exception:
        _firestore_client = None

    return _firestore_client


def verify_bearer_token():
    """Verify Firebase Bearer ID token and resolve user role."""
    auth_header = request.headers.get("Authorization", "")
    if not auth_header.startswith("Bearer "):
        return None

    token = auth_header.split(" ", 1)[1].strip()
    if not token or fb_auth is None:
        return None

    try:
        decoded = fb_auth.verify_id_token(token)
    except Exception:
        return None

    email = str(decoded.get("email") or "").strip().lower()
    role = "passenger"
    db = get_firestore_client()

    if email in BOOTSTRAPPED_ADMIN_EMAILS and decoded.get("email_verified"):
        role = "admin"
    elif db is not None:
        user_doc = db.collection("users").document(decoded["uid"]).get()
        if user_doc.exists:
            role = (user_doc.to_dict() or {}).get("role", "passenger")

    return {
        "uid": decoded.get("uid"),
        "email": email,
        "email_verified": bool(decoded.get("email_verified")),
        "role": role,
    }


def require_roles(*allowed_roles):
    """Protect Flask API endpoints using verified Firebase ID tokens and role allowlists."""
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            user = verify_bearer_token()
            if not user:
                return jsonify({"error": "Authentication required."}), 401
            if allowed_roles and user["role"] not in allowed_roles:
                return jsonify({"error": "Forbidden: insufficient role permissions."}), 403
            g.current_user = user
            return fn(*args, **kwargs)

        return wrapper

    return decorator
