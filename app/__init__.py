"""GoRoute application factory initializing Flask and Flask-SocketIO."""

from app.config import Config

try:
    from flask import Flask
    from flask_socketio import SocketIO

    socketio = SocketIO(cors_allowed_origins="*", async_mode="threading")
except ImportError:  # pragma: no cover - allows importing app.models without Flask installed
    Flask = None
    socketio = None


def create_app(config_class=Config):
    """Create and configure the GoRoute Flask + Socket.IO application."""
    if Flask is None or socketio is None:
        raise RuntimeError(
            "Flask and Flask-SocketIO are required to run the server. Install with: pip install -e ."
        )

    from app.routes import register_routes
    from app.security import register_deception_middleware

    app = Flask(__name__, static_folder=None)
    app.config.from_object(config_class)

    socketio.init_app(app)
    app.extensions["socketio"] = socketio

    register_deception_middleware(app)
    register_routes(app, socketio)
    return app
