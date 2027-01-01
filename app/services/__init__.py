"""Service layer exports for GoRoute authentication, transit operations, and AI helpers."""

__all__ = [
    "ai_auto_locate",
    "ai_check_route",
    "ai_rearrange_route",
    "ai_status",
    "fetch_public_bus_summary",
    "get_firestore_client",
    "record_bus_location",
    "require_roles",
    "update_extra_time_request_status",
    "verify_bearer_token",
]


def __getattr__(name):
    if name in ("get_firestore_client", "require_roles", "verify_bearer_token"):
        from app.services import auth_service

        return getattr(auth_service, name)
    if name in (
        "fetch_public_bus_summary",
        "record_bus_location",
        "update_extra_time_request_status",
    ):
        from app.services import bus_service

        return getattr(bus_service, name)
    if name in ("ai_auto_locate", "ai_check_route", "ai_rearrange_route", "ai_status"):
        from app.services import ai_route_service

        return getattr(ai_route_service, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
