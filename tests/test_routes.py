"""Automated unit and route tests for GoRoute Python backend modules."""

import importlib.util
import unittest

from app.models.schemas import mask_contact, normalize_bus_number, validate_coordinates


class TestGoRouteSchemas(unittest.TestCase):
    def test_normalize_bus_number(self):
        self.assertEqual(normalize_bus_number(" tn 01 ab 1234 "), "TN01AB1234")

    def test_mask_contact(self):
        self.assertEqual(mask_contact("9876543210"), "******3210")
        self.assertEqual(mask_contact("123"), "****")

    def test_validate_coordinates_bounds(self):
        self.assertEqual(validate_coordinates(13.0827, 80.2707), (13.0827, 80.2707))
        self.assertEqual(validate_coordinates(999, 80.2707), (None, None))
        self.assertEqual(validate_coordinates(13.0827, -200), (None, None))


@unittest.skipUnless(importlib.util.find_spec("flask") is not None, "Flask not installed in preview runtime")
class TestGoRouteRoutes(unittest.TestCase):
    def setUp(self):
        from app import create_app

        self.app = create_app()
        self.client = self.app.test_client()

    def test_service_facade_exports(self):
        from app.services.bus_service import (
            fetch_public_bus_summary,
            record_bus_location,
            update_extra_time_request_status,
        )

        self.assertTrue(callable(fetch_public_bus_summary))
        self.assertTrue(callable(record_bus_location))
        self.assertTrue(callable(update_extra_time_request_status))

    def test_health_endpoint(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["status"], "ok")

    def test_protected_location_requires_auth(self):
        response = self.client.post("/api/locations", json={"busNumber": "TN01N102", "lat": 13.08, "lng": 80.27})
        self.assertEqual(response.status_code, 401)

    def test_per_page_template_routes(self):
        for route in (
            "/template/passenger/lookup.html",
            "/template/passenger/book-ticket.html",
            "/template/staff/dashboard.html",
            "/template/admin/dashboard.html",
        ):
            response = self.client.get(route)
            self.assertEqual(response.status_code, 200)

        missing = self.client.get("/template/passenger/does-not-exist.html")
        self.assertEqual(missing.status_code, 404)


if __name__ == "__main__":
    unittest.main()
