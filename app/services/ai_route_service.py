"""
Simple Gemini AI helper functions for the optional Python Flask backend.

This file mirrors the AI endpoints in server.ts:
1. ai_status()          -> tells if GEMINI_API_KEY is configured
2. ai_auto_locate()     -> estimates where a bus is when staff GPS is off
3. ai_check_route()     -> checks if a route and distance look right (admin only)
4. ai_rearrange_route() -> sorts stops in driving order with road distances (admin only)

All functions return simple (http_status_code, response_dict) pairs.
"""

from collections import deque
import json
import os
import re
import threading
import time

from app.models.schemas import utc_now_iso

# google-genai is optional so basic unit tests can run without installing it
try:
    from google import genai
except ImportError:  # pragma: no cover
    genai = None

# Default Gemini model used by all AI features
AI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-helium").strip() or "gemini-helium"

# Thread-safe in-memory rate limit and cache storage
_rate_lock = threading.Lock()
_rate_buckets = {}
_locate_cache = {}
LOCATE_CACHE_SECONDS = 180.0


# ---------------------------------------------------------------------------
# 1. Small helper functions (easy to read & reuse)
# ---------------------------------------------------------------------------

def reset_ai_state():
    """Clear in-memory caches and rate limits (mainly used in tests)."""
    with _rate_lock:
        _rate_buckets.clear()
        _locate_cache.clear()


def sanitize_line(value, max_len=160):
    """Remove line breaks/tabs and trim text to a safe max length."""
    text = str(value or "")
    text = re.sub(r"[\r\n\t]+", " ", text).strip()
    return text[:max_len]


def norm_key(value):
    """Turn a stop name into lowercase words so matching is forgiving."""
    text = str(value or "").lower()
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return text.strip()


def to_number(value, default=None):
    """Safely convert a value to float. Returns default if invalid."""
    if value is None or value == "":
        return default
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if num != num or num in (float("inf"), float("-inf")):
        return default
    return num


def round_km(value, minimum=0.0, maximum=20000.0):
    """Clamp a distance in km to safe limits and round to 1 decimal place."""
    clamped = max(minimum, min(maximum, float(value)))
    return round(clamped, 1)


def pick_confidence(value):
    """Allow only high, medium, or low confidence labels."""
    if value in ("high", "medium", "low"):
        return value
    return "medium"


def check_rate_limit(key, max_requests=20, window_sec=60.0):
    """Allow up to max_requests calls per IP inside window_sec seconds."""
    now = time.monotonic()
    cutoff = now - window_sec
    with _rate_lock:
        if key not in _rate_buckets:
            _rate_buckets[key] = deque()
        bucket = _rate_buckets[key]

        # Remove timestamps older than the time window
        while bucket and bucket[0] < cutoff:
            bucket.popleft()

        if len(bucket) >= max_requests:
            return False

        bucket.append(now)
        return True


def _get_gemini_client():
    """Create a Gemini client using GEMINI_API_KEY from the server environment."""
    api_key = str(os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key or genai is None:
        return None
    return genai.Client(
        api_key=api_key,
        http_options={"headers": {"User-Agent": "aistudio-build"}},
    )


def _map_upstream_error(err, feature_label):
    """Turn Gemini errors into friendly HTTP status codes and messages."""
    msg = str(err or "")
    if re.search(r"429|RESOURCE_EXHAUSTED|quota", msg, re.IGNORECASE):
        return 429, "AI quota limit reached. Please try again shortly."
    if re.search(r"401|403|API_KEY_INVALID|PERMISSION_DENIED", msg, re.IGNORECASE):
        return 503, f"{feature_label} key is invalid or not configured in environment secrets."
    return 502, f"Unable to reach {feature_label.lower()} right now."


def _read_json_output(interaction):
    """Read and parse the JSON text returned by Gemini."""
    raw_text = getattr(interaction, "output_text", None) or ""
    raw_text = raw_text.strip()
    if not raw_text:
        raise ValueError("Empty response from AI model.")
    return json.loads(raw_text)


def _clean_stops_list(raw_stops):
    """Clean and limit up to 50 stops coming from the browser."""
    if not isinstance(raw_stops, list):
        return []

    cleaned = []
    for idx, stop in enumerate(raw_stops[:50]):
        if isinstance(stop, str):
            name = sanitize_line(stop, 160)
            distance_km = None
            eta = ""
            lat = None
            lng = None
        elif isinstance(stop, dict):
            name = sanitize_line(stop.get("name") or "", 160)
            raw_dist = to_number(stop.get("distanceKm"))
            distance_km = round_km(raw_dist) if raw_dist is not None and raw_dist >= 0 else None
            eta = sanitize_line(stop.get("eta") or "", 24)
            lat = to_number(stop.get("lat"))
            lng = to_number(stop.get("lng"))
        else:
            continue

        if not name:
            continue

        cleaned.append(
            {
                "index": idx,
                "name": name,
                "distanceKm": distance_km,
                "eta": eta,
                "lat": lat,
                "lng": lng,
            }
        )
    return cleaned


def clamp_coord_to_corridor(lat, lng, stops, active_stop_index):
    """Keep an AI-estimated bus pin close to the route's real stop coordinates."""
    stops_with_coords = []
    for stop in stops:
        if to_number(stop.get("lat")) is not None and to_number(stop.get("lng")) is not None:
            stops_with_coords.append(stop)

    lat_num = to_number(lat)
    lng_num = to_number(lng)

    if not stops_with_coords:
        return {
            "lat": round(lat_num, 6) if lat_num is not None else 0.0,
            "lng": round(lng_num, 6) if lng_num is not None else 0.0,
        }

    lats = [float(stop["lat"]) for stop in stops_with_coords]
    lngs = [float(stop["lng"]) for stop in stops_with_coords]

    # Add a small padding around the route box so pins do not jump far away
    pad_lat = max(0.08, (max(lats) - min(lats)) * 0.25)
    pad_lng = max(0.08, (max(lngs) - min(lngs)) * 0.25)

    safe_index = min(max(0, active_stop_index), len(stops) - 1)
    fallback_stop = stops[safe_index]
    fallback_lat = to_number(fallback_stop.get("lat"), float(stops_with_coords[0]["lat"]))
    fallback_lng = to_number(fallback_stop.get("lng"), float(stops_with_coords[0]["lng"]))

    if lat_num is None or lng_num is None:
        return {"lat": round(fallback_lat, 6), "lng": round(fallback_lng, 6)}

    safe_lat = max(min(lats) - pad_lat, min(max(lats) + pad_lat, lat_num))
    safe_lng = max(min(lngs) - pad_lng, min(max(lngs) + pad_lng, lng_num))
    return {"lat": round(safe_lat, 6), "lng": round(safe_lng, 6)}


def normalize_stops_for_rearrange(origin, destination, raw_stops):
    """Separate Start and End stops from the intermediate stops in between."""
    all_stops = _clean_stops_list(raw_stops)
    origin_key = norm_key(origin)
    dest_key = norm_key(destination)
    middle_stops = []

    for idx, stop in enumerate(all_stops):
        stop_key = norm_key(stop["name"])
        is_first = idx == 0 and (stop_key == origin_key or not stop_key)
        is_last = idx == len(all_stops) - 1 and len(all_stops) > 1 and stop_key == dest_key
        if is_first or is_last or stop_key == origin_key or stop_key == dest_key:
            continue
        middle_stops.append(stop)

    return all_stops, middle_stops


def build_rearranged_response(
    origin,
    destination,
    route_name,
    previous_distance_km,
    departure_time,
    normalized_inputs,
    intermediates,
    parsed,
):
    """
    Build the final rearranged route response.

    Safety checks:
    - Origin is always first at 0 km.
    - Destination is always last at totalDistanceKm.
    - Every intermediate stop is kept (nothing is dropped by mistake).
    - Cumulative distances never go backwards.
    """
    raw_total = to_number(parsed.get("totalDistanceKm"))
    if raw_total is not None and raw_total > 0:
        total_distance_km = round_km(raw_total)
    else:
        total_distance_km = previous_distance_km

    ai_middle_list = parsed.get("orderedIntermediateStops")
    if not isinstance(ai_middle_list, list):
        ai_middle_list = []

    # Build simple lookup tables so we can match AI stops back to original stops
    by_index = {}
    by_name = {}
    for stop in intermediates:
        by_index[stop["index"]] = stop
        key = norm_key(stop["name"])
        if key and key not in by_name:
            by_name[key] = stop

    used_indices = set()
    matched_middle = []

    for item in ai_middle_list:
        if not isinstance(item, dict):
            continue

        orig_idx = item.get("originalIndex")
        matched = None
        if isinstance(orig_idx, int) and not isinstance(orig_idx, bool):
            matched = by_index.get(orig_idx)
        if matched is None:
            matched = by_name.get(norm_key(item.get("name") or ""))

        if matched is not None and matched["index"] in used_indices:
            continue
        if matched is not None:
            used_indices.add(matched["index"])

        raw_dist = to_number(item.get("distanceKm"))
        max_km = total_distance_km if total_distance_km > 0 else 20000.0
        safe_dist = round_km(raw_dist, 0.0, max_km) if raw_dist is not None and raw_dist >= 0 else 0.0

        fallback_eta = matched["eta"] if matched is not None else ""
        matched_middle.append(
            {
                "originalIndex": matched["index"] if matched is not None else None,
                "name": matched["name"] if matched is not None else sanitize_line(item.get("name") or "", 160),
                "distanceKm": safe_dist,
                "eta": sanitize_line(item.get("eta") or fallback_eta or "TBD", 24) or "TBD",
            }
        )

    # Keep any stop that the AI accidentally left out
    for stop in intermediates:
        if stop["index"] in used_indices:
            continue
        fallback_dist = stop["distanceKm"] if stop["distanceKm"] is not None else 0.0
        if total_distance_km > 0:
            fallback_dist = min(total_distance_km, fallback_dist)
        matched_middle.append(
            {
                "originalIndex": stop["index"],
                "name": stop["name"],
                "distanceKm": round_km(fallback_dist),
                "eta": stop["eta"] or "TBD",
            }
        )

    # Limit to 48 intermediate stops (50 total with Start & Destination)
    capped_middle = matched_middle[:48]
    running_km = 0.0
    final_middle = []

    for idx, stop in enumerate(capped_middle):
        dist = to_number(stop["distanceKm"], running_km)
        if dist < running_km:
            dist = running_km
        if total_distance_km > 0 and dist > total_distance_km:
            dist = total_distance_km
        if total_distance_km > 0 and dist == 0:
            even_split = (total_distance_km * (idx + 1)) / (len(capped_middle) + 1)
            dist = max(running_km, round_km(even_split))

        running_km = round_km(dist)
        final_middle.append(
            {
                "originalIndex": stop["originalIndex"],
                "name": stop["name"],
                "distanceKm": running_km,
                "eta": stop["eta"] or "TBD",
            }
        )

    final_total_km = round_km(max(total_distance_km, running_km))
    origin_key = norm_key(origin)
    dest_key = norm_key(destination)

    first_input = normalized_inputs[0] if normalized_inputs else None
    last_input = normalized_inputs[-1] if len(normalized_inputs) > 1 else None

    origin_index = None
    if first_input and norm_key(first_input["name"]) == origin_key:
        origin_index = first_input["index"]

    dest_index = None
    if last_input and norm_key(last_input["name"]) == dest_key:
        dest_index = last_input["index"]

    origin_eta_fallback = (first_input["eta"] if first_input else "") or departure_time or "08:00"
    dest_eta_fallback = (last_input["eta"] if last_input else "") or "TBD"

    ordered_stops = [
        {
            "originalIndex": origin_index,
            "name": origin,
            "distanceKm": 0.0,
            "eta": sanitize_line(parsed.get("originEta") or origin_eta_fallback, 24) or "08:00",
        }
    ]
    ordered_stops.extend(final_middle)
    ordered_stops.append(
        {
            "originalIndex": dest_index,
            "name": destination,
            "distanceKm": final_total_km,
            "eta": sanitize_line(parsed.get("destinationEta") or dest_eta_fallback, 24) or "TBD",
        }
    )

    old_order = [norm_key(stop["name"]) for stop in intermediates]
    new_order = [norm_key(stop["name"]) for stop in final_middle]

    return {
        "routeName": route_name,
        "origin": origin,
        "destination": destination,
        "previousDistanceKm": previous_distance_km,
        "totalDistanceKm": final_total_km,
        "orderedStops": ordered_stops,
        "changedOrder": old_order != new_order,
        "changedDistance": abs(final_total_km - previous_distance_km) >= 1.0,
        "confidence": pick_confidence(parsed.get("confidence")),
        "summary": sanitize_line(
            parsed.get("summary") or "AI rearranged stops in geographic driving order and updated road distances.",
            580,
        ),
        "model": AI_MODEL,
        "rearrangedAt": utc_now_iso(),
    }


# ---------------------------------------------------------------------------
# 2. Public AI API functions called by app/routes/api/ai.py
# ---------------------------------------------------------------------------

def ai_status():
    """Return whether Gemini AI is configured (never exposes the API key)."""
    has_key = bool(str(os.environ.get("GEMINI_API_KEY") or "").strip())
    return {
        "enabled": has_key and genai is not None,
        "model": AI_MODEL,
    }


def ai_auto_locate(payload, client_ip="unknown"):
    """Estimate where a bus is along its route when staff GPS is turned off."""
    client = _get_gemini_client()
    if client is None:
        return 503, {"error": "AI auto-location is not configured yet (missing GEMINI_API_KEY on server)."}
    if not check_rate_limit(f"ai-locate:{client_ip}", max_requests=20, window_sec=60.0):
        return 429, {"error": "Too many AI location checks. Please wait a minute and try again."}

    body = payload if isinstance(payload, dict) else {}
    bus_number = re.sub(r"[^A-Z0-9_-]", "", str(body.get("busNumber") or "").strip().upper())[:32]
    if not bus_number:
        return 400, {"error": "Valid busNumber is required."}

    stops = _clean_stops_list(body.get("stops"))
    if not stops:
        return 400, {"error": "Route stops are required to estimate bus location."}

    current_time = sanitize_line(body.get("currentLocalTime") or "", 12)
    cache_key = f"{bus_number}:{current_time}"

    if not body.get("forceRefresh"):
        with _rate_lock:
            cached = _locate_cache.get(cache_key)
            if cached and (time.monotonic() - cached[0]) < LOCATE_CACHE_SECONDS:
                reply = dict(cached[1])
                reply["cached"] = True
                return 200, reply

    bus_context = {
        "busNumber": bus_number,
        "displayCode": sanitize_line(body.get("displayCode") or bus_number, 40),
        "type": "Private" if body.get("type") == "Private" else "Government",
        "origin": sanitize_line(body.get("origin") or stops[0]["name"], 120),
        "destination": sanitize_line(body.get("destination") or stops[-1]["name"], 120),
        "departureTime": sanitize_line(body.get("departureTime") or "", 20),
        "tripStatus": sanitize_line(body.get("tripStatus") or "On Time", 40),
        "totalDistanceKm": to_number(body.get("totalDistanceKm")),
        "destinationEta": sanitize_line(body.get("destinationEta"), 20) if body.get("destinationEta") else None,
        "breakLocation": sanitize_line(body.get("breakLocation"), 120) if body.get("breakLocation") else None,
        "breakTime": sanitize_line(body.get("breakTime"), 20) if body.get("breakTime") else None,
        "staffLocationStatus": sanitize_line(body.get("staffLocationStatus") or "unavailable", 32),
        "lastKnownLocation": body.get("lastKnownLocation") if isinstance(body.get("lastKnownLocation"), dict) else None,
        "currentLocalTime": current_time or utc_now_iso()[11:16],
        "stops": stops,
    }

    system_instruction = (
        "You are the Go Route AI Automatic Bus Location Agent. "
        "Estimate the most likely current bus position along its assigned route when staff GPS is off. "
        "Always describe it honestly as an AI estimate (never claim hardware GPS is connected)."
    )

    try:
        interaction = client.interactions.create(
            model=AI_MODEL,
            store=False,
            system_instruction=system_instruction,
            generation_config={"thinking_level": "low"},
            input=f"Estimate the current location of this bus right now:\n{json.dumps(bus_context)}",
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": {
                    "type": "object",
                    "properties": {
                        "lat": {"type": "number"},
                        "lng": {"type": "number"},
                        "currentLabel": {"type": "string"},
                        "activeStopIndex": {"type": "integer"},
                        "nextStopName": {"type": "string"},
                        "nextStopDistanceKm": {"type": "number"},
                        "nextStopEtaMin": {"type": "number"},
                        "progressPercent": {"type": "number"},
                        "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                        "reasoning": {"type": "string"},
                    },
                    "required": [
                        "lat", "lng", "currentLabel", "activeStopIndex", "nextStopName",
                        "nextStopDistanceKm", "nextStopEtaMin", "progressPercent",
                        "confidence", "reasoning",
                    ],
                },
            },
        )
        parsed = _read_json_output(interaction)
    except Exception as exc:
        status, message = _map_upstream_error(exc, "AI auto-location")
        return status, {"error": message}

    active_index = int(to_number(parsed.get("activeStopIndex"), 0) or 0)
    active_index = min(max(0, active_index), len(stops) - 1)
    next_index = min(active_index + 1, len(stops) - 1)
    coords = clamp_coord_to_corridor(parsed.get("lat"), parsed.get("lng"), stops, active_index)

    dist_val = to_number(parsed.get("nextStopDistanceKm"))
    eta_val = to_number(parsed.get("nextStopEtaMin"))
    progress_val = to_number(parsed.get("progressPercent"))

    result = {
        "busNumber": bus_number,
        "lat": coords["lat"],
        "lng": coords["lng"],
        "currentLabel": sanitize_line(
            parsed.get("currentLabel") or f"AI Estimated: Near {stops[active_index]['name']}",
            140,
        ),
        "activeStopIndex": active_index,
        "nextStopName": sanitize_line(parsed.get("nextStopName") or stops[next_index]["name"], 120),
        "nextStopDistanceKm": round_km(dist_val, 0.0, 5000.0) if dist_val is not None else None,
        "nextStopEtaMin": max(0, min(1440, round(eta_val))) if eta_val is not None else None,
        "progressPercent": max(0, min(100, round(progress_val))) if progress_val is not None else None,
        "confidence": pick_confidence(parsed.get("confidence")),
        "reasoning": sanitize_line(parsed.get("reasoning") or "", 300),
        "model": AI_MODEL,
        "estimatedAt": utc_now_iso(),
    }

    with _rate_lock:
        if len(_locate_cache) > 200:
            cutoff = time.monotonic() - LOCATE_CACHE_SECONDS
            old_keys = [key for key, (saved_at, _) in _locate_cache.items() if saved_at < cutoff]
            for old_key in old_keys:
                _locate_cache.pop(old_key, None)
        _locate_cache[cache_key] = (time.monotonic(), result)

    return 200, result


def ai_check_route(payload, client_ip="unknown"):
    """Admin-only AI check to verify stop order and total distance (km)."""
    client = _get_gemini_client()
    if client is None:
        return 503, {"error": "AI route checker is not configured yet (missing GEMINI_API_KEY on server)."}
    if not check_rate_limit(f"ai-route-check:{client_ip}", max_requests=20, window_sec=60.0):
        return 429, {"error": "Too many AI route checks. Please wait a minute and try again."}

    body = payload if isinstance(payload, dict) else {}
    origin = sanitize_line(body.get("origin") or "", 160)
    destination = sanitize_line(body.get("destination") or "", 160)
    if not origin or not destination:
        return 400, {"error": "Starting point (origin) and destination are required."}

    route_name = sanitize_line(body.get("routeName") or f"{origin} – {destination}", 160)
    raw_dist = to_number(body.get("distanceKm"), 0.0)
    entered_distance_km = round_km(raw_dist) if raw_dist is not None and raw_dist >= 0 else 0.0

    stops_for_prompt = []
    for idx, stop in enumerate(_clean_stops_list(body.get("stops"))):
        stops_for_prompt.append(
            {
                "order": idx + 1,
                "name": stop["name"],
                "distanceKm": stop["distanceKm"],
                "eta": stop["eta"] or None,
            }
        )

    audit_payload = {
        "routeName": route_name,
        "origin": origin,
        "destination": destination,
        "enteredDistanceKm": entered_distance_km,
        "stops": stops_for_prompt,
    }

    system_instruction = (
        "You are the Go Route Admin AI Route & Distance Auditor. "
        "Your output is strictly for administrators (never shown to passengers). "
        "Verify whether the entered bus route, intermediate stops sequence, and total road distance (km) "
        "are geographically accurate and realistic along real highways/roads (especially in India). "
        "Set verdict to 'correct' (~20% tolerance), 'warning' (20%-35% off or minor concern), or 'wrong' (>35% off or bad order)."
    )

    try:
        interaction = client.interactions.create(
            model=AI_MODEL,
            store=False,
            system_instruction=system_instruction,
            generation_config={"thinking_level": "low"},
            input=f"Audit this entered bus route and distance:\n{json.dumps(audit_payload)}",
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": {
                    "type": "object",
                    "properties": {
                        "verdict": {"type": "string", "enum": ["correct", "warning", "wrong"]},
                        "routeCorrect": {"type": "boolean"},
                        "distanceCorrect": {"type": "boolean"},
                        "estimatedDistanceKm": {"type": "number"},
                        "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                        "summary": {"type": "string"},
                        "issues": {"type": "array", "items": {"type": "string"}},
                        "suggestedStopsOrder": {"type": "array", "items": {"type": "string"}},
                    },
                    "required": [
                        "verdict", "routeCorrect", "distanceCorrect", "estimatedDistanceKm",
                        "confidence", "summary", "issues", "suggestedStopsOrder",
                    ],
                },
            },
        )
        parsed = _read_json_output(interaction)
    except Exception as exc:
        status, message = _map_upstream_error(exc, "AI route checker")
        return status, {"error": message}

    est_raw = to_number(parsed.get("estimatedDistanceKm"))
    estimated_distance_km = round_km(est_raw) if est_raw is not None and est_raw >= 0 else None
    difference_km = (
        round(entered_distance_km - estimated_distance_km, 1)
        if estimated_distance_km is not None
        else None
    )

    verdict = parsed.get("verdict")
    if verdict not in ("correct", "warning", "wrong"):
        verdict = "warning"

    issues = []
    raw_issues = parsed.get("issues")
    if isinstance(raw_issues, list):
        for item in raw_issues[:15]:
            clean_item = sanitize_line(item, 220)
            if clean_item:
                issues.append(clean_item)

    suggested_order = []
    raw_suggested = parsed.get("suggestedStopsOrder")
    if isinstance(raw_suggested, list):
        for item in raw_suggested[:50]:
            clean_stop = sanitize_line(item, 160)
            if clean_stop:
                suggested_order.append(clean_stop)

    return 200, {
        "routeName": route_name,
        "origin": origin,
        "destination": destination,
        "enteredDistanceKm": entered_distance_km,
        "estimatedDistanceKm": estimated_distance_km,
        "differenceKm": difference_km,
        "verdict": verdict,
        "routeCorrect": bool(parsed.get("routeCorrect")),
        "distanceCorrect": bool(parsed.get("distanceCorrect")),
        "confidence": pick_confidence(parsed.get("confidence")),
        "summary": sanitize_line(parsed.get("summary") or "AI route check completed.", 580),
        "issues": issues,
        "suggestedStopsOrder": suggested_order,
        "model": AI_MODEL,
        "checkedAt": utc_now_iso(),
    }


def ai_rearrange_route(payload, client_ip="unknown"):
    """Admin-only AI helper to reorder stops and update road distances (km)."""
    client = _get_gemini_client()
    if client is None:
        return 503, {"error": "AI route arranger is not configured yet (missing GEMINI_API_KEY on server)."}
    if not check_rate_limit(f"ai-route-rearrange:{client_ip}", max_requests=20, window_sec=60.0):
        return 429, {"error": "Too many AI route rearrangements. Please wait a minute and try again."}

    body = payload if isinstance(payload, dict) else {}
    origin = sanitize_line(body.get("origin") or "", 160)
    destination = sanitize_line(body.get("destination") or "", 160)
    if not origin or not destination:
        return 400, {"error": "Starting point (origin) and destination are required."}

    route_name = sanitize_line(body.get("routeName") or f"{origin} – {destination}", 160)
    raw_dist = to_number(body.get("distanceKm"), 0.0)
    previous_distance_km = round_km(raw_dist) if raw_dist is not None and raw_dist >= 0 else 0.0
    departure_time = sanitize_line(body.get("departureTime") or "08:00", 24) or "08:00"

    normalized_inputs, intermediates = normalize_stops_for_rearrange(
        origin, destination, body.get("stops")
    )

    stops_for_prompt = []
    for idx, stop in enumerate(intermediates):
        stops_for_prompt.append(
            {
                "originalIndex": stop["index"],
                "currentPosition": idx + 1,
                "name": stop["name"],
                "currentDistanceKm": stop["distanceKm"],
                "currentEta": stop["eta"] or None,
            }
        )

    input_payload = {
        "routeName": route_name,
        "origin": origin,
        "destination": destination,
        "enteredTotalDistanceKm": previous_distance_km,
        "departureTime": departure_time,
        "intermediateStops": stops_for_prompt,
    }

    system_instruction = (
        "You are the Go Route Admin AI Route Optimizer & Distance Calculator. "
        "Rearrange the given bus route stops into the exact realistic geographic driving sequence "
        "from origin to destination along real highways/roads (especially in India), and calculate "
        "accurate strictly non-decreasing cumulative road distances in km from the origin. "
        "Include EVERY provided intermediate stop exactly once with its originalIndex and name, "
        "and provide realistic HH:MM ETAs starting from departureTime."
    )

    try:
        interaction = client.interactions.create(
            model=AI_MODEL,
            store=False,
            system_instruction=system_instruction,
            generation_config={"thinking_level": "low"},
            input=f"Rearrange these stops in true driving order and assign accurate cumulative road distances:\n{json.dumps(input_payload)}",
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": {
                    "type": "object",
                    "properties": {
                        "totalDistanceKm": {"type": "number"},
                        "orderedIntermediateStops": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "originalIndex": {"type": "integer"},
                                    "name": {"type": "string"},
                                    "distanceKm": {"type": "number"},
                                    "eta": {"type": "string"},
                                },
                                "required": ["originalIndex", "name", "distanceKm", "eta"],
                            },
                        },
                        "originEta": {"type": "string"},
                        "destinationEta": {"type": "string"},
                        "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                        "summary": {"type": "string"},
                    },
                    "required": [
                        "totalDistanceKm", "orderedIntermediateStops", "originEta",
                        "destinationEta", "confidence", "summary",
                    ],
                },
            },
        )
        parsed = _read_json_output(interaction)
    except Exception as exc:
        status, message = _map_upstream_error(exc, "AI route arranger")
        return status, {"error": message}

    result = build_rearranged_response(
        origin=origin,
        destination=destination,
        route_name=route_name,
        previous_distance_km=previous_distance_km,
        departure_time=departure_time,
        normalized_inputs=normalized_inputs,
        intermediates=intermediates,
        parsed=parsed,
    )
    return 200, result
