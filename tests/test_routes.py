"""Automated unit and route tests for GoRoute Python backend and cyber-deception modules."""

import importlib.util
import unittest

from app.models.schemas import mask_contact, normalize_bus_number, validate_coordinates
from app.security.deception import (
    evaluate_request_deception,
    get_deception_events,
    reset_deception_state,
)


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


class TestCyberDeceptionDefense(unittest.TestCase):
    def setUp(self):
        reset_deception_state()

    def test_normal_requests_pass_cleanly(self):
        self.assertIsNone(
            evaluate_request_deception("/", "/", "Mozilla/5.0", "198.51.100.10")
        )
        self.assertIsNone(
            evaluate_request_deception("/api/health", "/api/health", "Mozilla/5.0", "198.51.100.10")
        )

    def test_honeypot_decoy_traps_log_and_lock(self):
        verdict = evaluate_request_deception(
            "/actuator/env", "/actuator/env", "Mozilla/5.0", "198.51.100.20"
        )
        self.assertIsNotNone(verdict)
        status, content_type, body, category, strikes = verdict
        self.assertEqual(status, 401)
        self.assertEqual(content_type, "application/json")
        self.assertEqual(body.get("node"), "edge-decoy-01")
        self.assertEqual(category, "honeypot_trap")
        self.assertEqual(strikes, 1)
        self.assertEqual(len(get_deception_events()), 1)

    def test_exploit_and_scanner_signatures_blocked(self):
        exploit = evaluate_request_deception(
            "/api/buses/test",
            "/api/buses/test?q=../../etc/passwd",
            "Mozilla/5.0",
            "198.51.100.30",
        )
        self.assertIsNotNone(exploit)
        self.assertEqual(exploit[0], 403)
        self.assertEqual(exploit[3], "exploit_probe")

        scanner = evaluate_request_deception(
            "/", "/", "sqlmap/1.8", "198.51.100.31"
        )
        self.assertIsNotNone(scanner)
        self.assertEqual(scanner[0], 403)
        self.assertEqual(scanner[3], "scanner_ua")

    def test_repeated_probes_trigger_cooldown(self):
        attacker_ip = "198.51.100.99"
        for _ in range(6):
            evaluate_request_deception("/wp-login.php", "/wp-login.php", "Mozilla/5.0", attacker_ip)

        cooldown = evaluate_request_deception(
            "/api/health", "/api/health", "Mozilla/5.0", attacker_ip
        )
        self.assertIsNotNone(cooldown)
        self.assertEqual(cooldown[0], 429)
        self.assertEqual(cooldown[3], "cooldown_lock")


@unittest.skipUnless(importlib.util.find_spec("flask") is not None, "Flask not installed in preview runtime")
class TestGoRouteRoutes(unittest.TestCase):
    def setUp(self):
        from app import create_app

        reset_deception_state()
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

    def test_deception_decoy_route_and_header(self):
        response = self.client.get("/actuator/env")
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.headers.get("X-Robots-Tag"), "noindex, nofollow")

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
