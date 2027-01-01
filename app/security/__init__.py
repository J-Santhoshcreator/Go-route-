"""Security and cyber-deception defense modules for the GoRoute Flask backend."""

from app.security.deception import (
    DECOY_TRAP_PATHS,
    evaluate_request_deception,
    get_deception_events,
    register_deception_middleware,
    reset_deception_state,
)

__all__ = [
    "DECOY_TRAP_PATHS",
    "evaluate_request_deception",
    "get_deception_events",
    "register_deception_middleware",
    "reset_deception_state",
]
