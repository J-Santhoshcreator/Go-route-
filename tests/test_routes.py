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


class TestAiRouteService(unittest.TestCase):
    def setUp(self):
        from app.services.ai_route_service import reset_ai_state

        reset_ai_state()

    def test_ai_status_shape(self):
        from app.services.ai_route_service import ai_status

        status = ai_status()
        self.assertIn("enabled", status)
        self.assertIn("model", status)

    def test_check_and_rearrange_require_api_key(self):
        import os
        from unittest.mock import patch
        from app.services.ai_route_service import ai_check_route, ai_rearrange_route

        with patch.dict(os.environ, {"GEMINI_API_KEY": ""}, clear=False):
            c_status, c_body = ai_check_route({"origin": "Chennai", "destination": "Madurai", "distanceKm": 460})
            r_status, r_body = ai_rearrange_route({"origin": "Chennai", "destination": "Madurai", "distanceKm": 460})
        self.assertEqual(c_status, 503)
        self.assertIn("error", c_body)
        self.assertEqual(r_status, 503)
        self.assertIn("error", r_body)

    def test_rearrange_preserves_stops_and_monotonic_distances(self):
        from app.services.ai_route_service import (
            build_rearranged_response,
            normalize_stops_for_rearrange,
        )

        raw_stops = [
            {"name": "Chennai", "distanceKm": 0, "eta": "08:00"},
            {"name": "Trichy", "distanceKm": 330, "eta": "14:00"},
            {"name": "Villupuram", "distanceKm": 160, "eta": "11:00"},
            {"name": "Tindivanam", "distanceKm": 120, "eta": "10:15"},
            {"name": "Madurai", "distanceKm": 520, "eta": "17:00"},
        ]
        normalized, intermediates = normalize_stops_for_rearrange("Chennai", "Madurai", raw_stops)
        self.assertEqual(len(intermediates), 3)

        # Intentionally omit Tindivanam & give out-of-order distance to verify invariants
        parsed = {
            "totalDistanceKm": 462,
            "orderedIntermediateStops": [
                {"originalIndex": 2, "name": "Villupuram", "distanceKm": 165, "eta": "11:00"},
                {"originalIndex": 1, "name": "Trichy", "distanceKm": 150, "eta": "14:00"},
            ],
            "originEta": "08:00",
            "destinationEta": "16:30",
            "confidence": "high",
            "summary": "Reordered Villupuram before Trichy.",
        }
        result = build_rearranged_response(
            origin="Chennai",
            destination="Madurai",
            route_name="Chennai – Madurai",
            previous_distance_km=520,
            departure_time="08:00",
            normalized_inputs=normalized,
            intermediates=intermediates,
            parsed=parsed,
        )

        ordered = result["orderedStops"]
        self.assertEqual(ordered[0]["name"], "Chennai")
        self.assertEqual(ordered[0]["distanceKm"], 0.0)
        self.assertEqual(ordered[-1]["name"], "Madurai")
        self.assertEqual(ordered[-1]["distanceKm"], 462.0)
        self.assertEqual({s["name"] for s in ordered}, {"Chennai", "Villupuram", "Trichy", "Tindivanam", "Madurai"})
        dists = [s["distanceKm"] for s in ordered]
        self.assertEqual(dists, sorted(dists))
        self.assertTrue(result["changedOrder"])
        self.assertTrue(result["changedDistance"])

    def test_clamp_coord_and_rate_limit(self):
        from app.services.ai_route_service import check_rate_limit, clamp_coord_to_corridor

        stops = [
            {"name": "A", "lat": 13.0, "lng": 80.2},
            {"name": "B", "lat": 12.0, "lng": 79.8},
        ]
        clamped = clamp_coord_to_corridor(50.0, 100.0, stops, 0)
        self.assertLessEqual(clamped["lat"], 13.26)
        self.assertLessEqual(clamped["lng"], 80.31)

        self.assertTrue(check_rate_limit("test-bucket", max_requests=2, window_sec=60.0))
        self.assertTrue(check_rate_limit("test-bucket", max_requests=2, window_sec=60.0))
        self.assertFalse(check_rate_limit("test-bucket", max_requests=2, window_sec=60.0))


if __name__ == "__main__":
    unittest.main()
