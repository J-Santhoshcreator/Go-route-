"""Flask-SocketIO event handlers for live bus tracking rooms."""

from flask_socketio import emit, join_room, leave_room

from app.models.schemas import BUS_NUMBER_RE, normalize_bus_number


def register_socket_handlers(socketio):
    """Register room join/leave Socket.IO handlers for authorized bus channels."""

    @socketio.on("join_bus_room")
    def handle_join_bus_room(data):
        code = normalize_bus_number((data or {}).get("busNumber"))
        if not BUS_NUMBER_RE.match(code):
            emit("error_event", {"message": "Invalid bus room code."})
            return
        join_room(f"bus:{code}")
        emit("joined_bus_room", {"busNumber": code})

    @socketio.on("leave_bus_room")
    def handle_leave_bus_room(data):
        code = normalize_bus_number((data or {}).get("busNumber"))
        if BUS_NUMBER_RE.match(code):
            leave_room(f"bus:{code}")
