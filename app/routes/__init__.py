"""HTTP blueprint and Socket.IO route registration."""

from app.routes.api import api_bp
from app.routes.pages import pages_bp
from app.routes.sockets import register_socket_handlers


def register_routes(app, socketio):
    """Attach HTTP blueprints and Socket.IO event listeners to the Flask app."""
    app.register_blueprint(pages_bp)
    app.register_blueprint(api_bp)
    register_socket_handlers(socketio)
