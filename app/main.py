"""Entry point to run the GoRoute Flask-SocketIO server."""

from app import create_app, socketio
from app.config import Config


def main():
    app = create_app()
    socketio.run(
        app,
        host=Config.HOST,
        port=Config.PORT,
        debug=Config.DEBUG,
        allow_unsafe_werkzeug=True,
    )


if __name__ == "__main__":
    main()
