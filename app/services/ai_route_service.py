"""Server-side Gemini AI helpers mirrored for the optional Python Flask backend."""

from collections import deque
import json
import os
import re
import threading
import time

from app.models.schemas import utc_now_iso

try:
    from google import genai
except ImportError:  # pragma: no cover - optional when running bare stdlib tests
    genai = None

AI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-helium").strip() or "gemini-helium"

_rate_lock = threading.Lock()
_rate_buckets: dict[str, deque[float]] = {}
_locate_cache: dict[str, tuple[float, dict]] = {}
_LOCATE_CACHE_TTL_SEC = 180.0


def reset_ai_state():
    """Clear in-memory AI rate-limit and estimate caches (used by unit tests)."""
    with _rate_lock:
        _rate_buckets.clear()
        _locate_cache.clear()


def sanitize_line(value, max_len=160):
    """Collapse control characters/whitespace and bound string length."""
    cleaned = re.sub(r"[\r\n\t]+", " ", str(value or "")).strip()
    return cleaned[:max_len]


def norm_key(value):
    """Normalize stop/place names for reliable duplicate and endpoint matching."""
    return re.sub(r"[^a-z0-9]+", " ", str(value or "").lower()).strip()


def _safe_float(value, default=None):
    if value is None or value == "":
        return default
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if num != num or num in (float("inf"), float("-inf")):
        return default
    return num


def _round_km(value, minimum=0.0, maximum=20000.0):
    clamped = max(minimum, min(maximum, float(value)))
    return round(clamped, 1)


def check_rate_limit(key, max_requests=20, window_sec=60.0):
    """Sliding-window in-memory rate limit matching the Express backend."""
    now = time.monotonic()
    cutoff = now - window_sec
    with _rate_lock:
        bucket = _rate_buckets.setdefault(key, deque())
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= max_requests:
            return False
        bucket.append(now)
        return True


def _get_gemini_client():
    api_key = str(os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key or genai is None:
        return None, api_key
    client = genai.Client(
        api_key=api_key,
        http_options={"headers": {"User-Agent": "aistudio-build"}},
    )
    return client, api_key


def _map_upstream_error(err, feature_label):
    msg = str(err or "")
    if re.search(r"429|RESOURCE_EXHAUSTED|quota", msg, re.IGNORECASE):
        return 429, "AI quota limit reached. Please try again shortly."
    if re.search(r"401|403|API_KEY_INVALID|PERMISSION_DENIED", msg, re.IGNORECASE):
        return 503, f"{feature_label} key is invalid or not configured in environment secrets."
    return 502, f"Unable to reach {feature_label.lower()} right now."


def ai_status():
    """Return non-secret AI configuration readiness."""
    enabled = bool(str(os.environ.get("GEMINI_API_KEY") or "").strip()) and genai is not None
    return {"enabled": enabled, "model": AI_MODEL}


def _extract_interaction_json(interaction):
    raw_text = (getattr(interaction, "output_text", None) or "").strip()
    if not raw_text:
        raise ValueError("Empty response from AI model.")
    return json.loads(raw_text)


def clamp_coord_to_corridor(lat, lng, stops, active_stop_index):
    """Keep estimated bus coordinates inside a valid corridor bounding box."""
    coord_stops = [
        st for st in stops
        if _safe_float(st.get("lat")) is not None and _safe_float(st.get("lng")) is not None
    ]
    lat_num = _safe_float(lat)
    lng_num = _safe_float(lng)
    if not coord_stops:
        return {
            "lat": round(lat_num, 6) if lat_num is not None else 0.0,
            "lng": round(lng_num, 6) if lng_num is not None else 0.0,
        }
    lats = [float(st["lat"]) for st in coord_stops]
    lngs = [float(st["lng"]) for st in coord_stops]
    pad_lat = max(0.08, (max(lats) - min(lats)) * 0.25)
    pad_lng = max(0.08, (max(lngs) - min(lngs)) * 0.25)
    fallback = stops[min(max(0, active_stop_index), len(stops) - 1)]
    fb_lat = _safe_float(fallback.get("lat"), float(coord_stops[0]["lat"]))
    fb_lng = _safe_float(fallback.get("lng"), float(coord_stops[0]["lng"]))
    if lat_num is None or lng_num is None:
        return {"lat": round(fb_lat, 6), "lng": round(fb_lng, 6)}
    return {
        "lat": round(max(min(lats) - pad_lat, min(max(lats) + pad_lat, lat_num)), 6),
        "lng": round(max(min(lngs) - pad_lng, min(max(lngs) + pad_lng, lng_num)), 6),
    }


def _sanitize_stops(raw_stops):
    if not isinstance(raw_stops, list):
        return []
    cleaned = []
    for idx, st in enumerate(raw_stops[:50]):
        if isinstance(st, str):
            name = sanitize_line(st, 160)
            dist = None
            eta = ""
            lat = None
            lng = None
        elif isinstance(st, dict):
            name = sanitize_line(st.get("name") or "", 160)
            d_raw = _safe_float(st.get("distanceKm"))
            dist = _round_km(d_raw) if d_raw is not None and d_raw >= 0 else None
            eta = sanitize_line(st.get("eta") or "", 24)
            lat = _safe_float(st.get("lat"))
            lng = _safe_float(st.get("lng"))
        else:
            continue
        if not name:
            continue
        cleaned.append(
            {
                "index": idx,
                "name": name,
                "distanceKm": dist,
                "eta": eta,
                "lat": lat,
                "lng": lng,
            }
        )
    return cleaned


def normalize_stops_for_rearrange(origin, destination, raw_stops):
    """Split input stops into endpoints and unique intermediate stops."""
    normalized = _sanitize_stops(raw_stops)
    origin_key = norm_key(origin)
    dest_key = norm_key(destination)
    intermediates = []
    for idx, st in enumerate(normalized):
        k = norm_key(st["name"])
        if idx == 0 and (k == origin_key or not k):
            continue
        if idx == len(normalized) - 1 and len(normalized) > 1 and k == dest_key:
            continue
        if k in (origin_key, dest_key):
            continue
        intermediates.append(st)
    return normalized, intermediates


def build_rearranged_response(origin, destination, route_name, previous_distance_km, departure_time, normalized_inputs, intermediates, parsed):
    """Apply monotonic distance invariants and preserve every admin stop."""
    total_raw = _safe_float(parsed.get("totalDistanceKm"))
    total_distance_km = _round_km(total_raw) if total_raw is not None and total_raw > 0 else previous_distance_km

    ai_middle_raw = parsed.get("orderedIntermediateStops")
    if not isinstance(ai_middle_raw, list):
        ai_middle_raw = []

    by_orig_idx = {st["index"]: st for st in intermediates}
    by_norm_name = {}
    for st in intermediates:
        k = norm_key(st["name"])
        if k and k not in by_norm_name:
            by_norm_name[k] = st

    used_indices = set()
    resolved_middle = []

    for item in ai_middle_raw:
        if not isinstance(item, dict):
            continue
        orig_idx_val = item.get("originalIndex")
        matched = by_orig_idx.get(orig_idx_val) if isinstance(orig_idx_val, int) and not isinstance(orig_idx_val, bool) else None
        if matched is None:
            matched = by_norm_name.get(norm_key(item.get("name") or ""))
        if matched is not None and matched["index"] in used_indices:
            continue
        if matched is not None:
            used_indices.add(matched["index"])

        dist_val = _safe_float(item.get("distanceKm"))
        cap = total_distance_km if total_distance_km > 0 else 20000.0
        safe_dist = _round_km(dist_val, 0.0, cap) if dist_val is not None and dist_val >= 0 else 0.0
        resolved_middle.append(
            {
                "originalIndex": matched["index"] if matched is not None else None,
                "name": matched["name"] if matched is not None else sanitize_line(item.get("name") or "", 160),
                "distanceKm": safe_dist,
                "eta": sanitize_line(item.get("eta") or (matched["eta"] if matched else "") or "TBD", 24) or "TBD",
            }
        )

    for st in intermediates:
        if st["index"] not in used_indices:
            fallback_dist = st["distanceKm"] if st["distanceKm"] is not None else 0.0
            if total_distance_km > 0:
                fallback_dist = min(total_distance_km, fallback_dist)
            resolved_middle.append(
                {
                    "originalIndex": st["index"],
                    "name": st["name"],
                    "distanceKm": _round_km(fallback_dist),
                    "eta": st["eta"] or "TBD",
                }
            )

    capped_middle = resolved_middle[:48]
    running_dist = 0.0
    final_middle = []
    for idx, st in enumerate(capped_middle):
        d = _safe_float(st["distanceKm"], running_dist)
        if d < running_dist:
            d = running_dist
        if total_distance_km > 0 and d > total_distance_km:
            d = total_distance_km
        if total_distance_km > 0 and d == 0:
            d = _round_km((total_distance_km * (idx + 1)) / (len(capped_middle) + 1))
            if d < running_dist:
                d = running_dist
        running_dist = _round_km(d)
        final_middle.append(
            {
                "originalIndex": st["originalIndex"],
                "name": st["name"],
                "distanceKm": running_dist,
                "eta": st["eta"] or "TBD",
            }
        )

    final_total = _round_km(max(total_distance_km, running_dist))
    origin_key = norm_key(origin)
    dest_key = norm_key(destination)
    start_orig = normalized_inputs[0] if normalized_inputs else None
    end_orig = normalized_inputs[-1] if len(normalized_inputs) > 1 else None

    ordered_stops = [
        {
            "originalIndex": start_orig["index"] if start_orig and norm_key(start_orig["name"]) == origin_key else None,
            "name": origin,
            "distanceKm": 0.0,
            "eta": sanitize_line(
                parsed.get("originEta") or (start_orig["eta"] if start_orig else "") or departure_time or "08:00",
                24,
            ) or "08:00",
        },
        *final_middle,
        {
            "originalIndex": end_orig["index"] if end_orig and norm_key(end_orig["name"]) == dest_key else None,
            "name": destination,
            "distanceKm": final_total,
            "eta": sanitize_line(
                parsed.get("destinationEta") or (end_orig["eta"] if end_orig else "") or "TBD",
                24,
            ) or "TBD",
        },
    ]

    orig_mid_keys = [norm_key(st["name"]) for st in intermediates]
    new_mid_keys = [norm_key(st["name"]) for st in final_middle]
    changed_order = orig_mid_keys != new_mid_keys
    changed_distance = abs(final_total - previous_distance_km) >= 1.0
    confidence = parsed.get("confidence") if parsed.get("confidence") in ("high", "medium", "low") else "medium"

    return {
        "routeName": route_name,
        "origin": origin,
        "destination": destination,
        "previousDistanceKm": previous_distance_km,
        "totalDistanceKm": final_total,
        "orderedStops": ordered_stops,
        "changedOrder": changed_order,
        "changedDistance": changed_distance,
        "confidence": confidence,
        "summary": sanitize_line(
            parsed.get("summary") or "AI rearranged stops in geographic driving order and updated road distances.",
            580,
        ),
        "model": AI_MODEL,
        "rearrangedAt": utc_now_iso(),
    }


def ai_auto_locate(payload, client_ip="unknown"):
    """Estimate current bus position along route when staff GPS is unavailable."""
    client, _ = _get_gemini_client()
    if client is None:
        return 503, {"error": "AI auto-location is not configured yet (missing GEMINI_API_KEY on server)."}
    if not check_rate_limit(f"ai-locate:{client_ip}", 20, 60.0):
        return 429, {"error": "Too many AI location checks. Please wait a minute and try again."}

    body = payload if isinstance(payload, dict) else {}
    bus_number = re.sub(r"[^A-Z0-9_-]", "", str(body.get("busNumber") or "").strip().upper())[:32]
    if not bus_number:
        return 400, {"error": "Valid busNumber is required."}
    stops = _sanitize_stops(body.get("stops"))
    if not stops:
        return 400, {"error": "Route stops are required to estimate bus location."}

    current_local_time = sanitize_line(body.get("currentLocalTime") or "", 12)
    cache_key = f"{bus_number}:{current_local_time}"
    if not body.get("forceRefresh"):
        with _rate_lock:
            cached = _locate_cache.get(cache_key)
            if cached and (time.monotonic() - cached[0]) < _LOCATE_CACHE_TTL_SEC:
                return 200, {**cached[1], "cached": True}

    bus_context = {
        "busNumber": bus_number,
        "displayCode": sanitize_line(body.get("displayCode") or bus_number, 40),
        "type": "Private" if body.get("type") == "Private" else "Government",
        "origin": sanitize_line(body.get("origin") or stops[0]["name"], 120),
        "destination": sanitize_line(body.get("destination") or stops[-1]["name"], 120),
        "departureTime": sanitize_line(body.get("departureTime") or "", 20),
        "tripStatus": sanitize_line(body.get("tripStatus") or "On Time", 40),
        "totalDistanceKm": _safe_float(body.get("totalDistanceKm")),
        "destinationEta": sanitize_line(body.get("destinationEta"), 20) if body.get("destinationEta") else None,
        "breakLocation": sanitize_line(body.get("breakLocation"), 120) if body.get("breakLocation") else None,
        "breakTime": sanitize_line(body.get("breakTime"), 20) if body.get("breakTime") else None,
        "staffLocationStatus": sanitize_line(body.get("staffLocationStatus") or "unavailable", 32),
        "lastKnownLocation": body.get("lastKnownLocation") if isinstance(body.get("lastKnownLocation"), dict) else None,
        "currentLocalTime": current_local_time or utc_now_iso()[11:16],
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
        parsed = _extract_interaction_json(interaction)
    except Exception as exc:
        status, msg = _map_upstream_error(exc, "AI auto-location")
        return status, {"error": msg}

    active_idx = min(max(0, int(_safe_float(parsed.get("activeStopIndex"), 0) or 0)), len(stops) - 1)
    next_idx = min(active_idx + 1, len(stops) - 1)
    coords = clamp_coord_to_corridor(parsed.get("lat"), parsed.get("lng"), stops, active_idx)
    dist_val = _safe_float(parsed.get("nextStopDistanceKm"))
    eta_val = _safe_float(parsed.get("nextStopEtaMin"))
    prog_val = _safe_float(parsed.get("progressPercent"))

    result = {
        "busNumber": bus_number,
        "lat": coords["lat"],
        "lng": coords["lng"],
        "currentLabel": sanitize_line(
            parsed.get("currentLabel") or f"AI Estimated: Near {stops[active_idx]['name']}",
            140,
        ),
        "activeStopIndex": active_idx,
        "nextStopName": sanitize_line(parsed.get("nextStopName") or stops[next_idx]["name"], 120),
        "nextStopDistanceKm": _round_km(dist_val, 0.0, 5000.0) if dist_val is not None else None,
        "nextStopEtaMin": max(0, min(1440, round(eta_val))) if eta_val is not None else None,
        "progressPercent": max(0, min(100, round(prog_val))) if prog_val is not None else None,
        "confidence": parsed.get("confidence") if parsed.get("confidence") in ("high", "medium", "low") else "medium",
        "reasoning": sanitize_line(parsed.get("reasoning") or "", 300),
        "model": AI_MODEL,
        "estimatedAt": utc_now_iso(),
    }

    with _rate_lock:
        if len(_locate_cache) > 200:
            cutoff = time.monotonic() - _LOCATE_CACHE_TTL_SEC
            for k in [k for k, (ts, _) in _locate_cache.items() if ts < cutoff]:
                _locate_cache.pop(k, None)
        _locate_cache[cache_key] = (time.monotonic(), result)

    return 200, result


def ai_check_route(payload, client_ip="unknown"):
    """Admin-only AI auditor checking route order and road distance accuracy."""
    client, _ = _get_gemini_client()
    if client is None:
        return 503, {"error": "AI route checker is not configured yet (missing GEMINI_API_KEY on server)."}
    if not check_rate_limit(f"ai-route-check:{client_ip}", 20, 60.0):
        return 429, {"error": "Too many AI route checks. Please wait a minute and try again."}

    body = payload if isinstance(payload, dict) else {}
    origin = sanitize_line(body.get("origin") or "", 160)
    destination = sanitize_line(body.get("destination") or "", 160)
    if not origin or not destination:
        return 400, {"error": "Starting point (origin) and destination are required."}

    route_name = sanitize_line(body.get("routeName") or f"{origin} – {destination}", 160)
    dist_raw = _safe_float(body.get("distanceKm"), 0.0)
    entered_distance_km = _round_km(dist_raw) if dist_raw is not None and dist_raw >= 0 else 0.0
    stops = [
        {
            "order": idx + 1,
            "name": st["name"],
            "distanceKm": st["distanceKm"],
            "eta": st["eta"] or None,
        }
        for idx, st in enumerate(_sanitize_stops(body.get("stops")))
    ]

    audit_payload = {
        "routeName": route_name,
        "origin": origin,
        "destination": destination,
        "enteredDistanceKm": entered_distance_km,
        "stops": stops,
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
        parsed = _extract_interaction_json(interaction)
    except Exception as exc:
        status, msg = _map_upstream_error(exc, "AI route checker")
        return status, {"error": msg}

    est_raw = _safe_float(parsed.get("estimatedDistanceKm"))
    estimated_distance_km = _round_km(est_raw) if est_raw is not None and est_raw >= 0 else None
    difference_km = (
        round(entered_distance_km - estimated_distance_km, 1)
        if estimated_distance_km is not None
        else None
    )
    issues = [
        sanitize_line(x, 220)
        for x in (parsed.get("issues") if isinstance(parsed.get("issues"), list) else [])[:15]
        if sanitize_line(x, 220)
    ]
    suggested = [
        sanitize_line(x, 160)
        for x in (parsed.get("suggestedStopsOrder") if isinstance(parsed.get("suggestedStopsOrder"), list) else [])[:50]
        if sanitize_line(x, 160)
    ]

    return 200, {
        "routeName": route_name,
        "origin": origin,
        "destination": destination,
        "enteredDistanceKm": entered_distance_km,
        "estimatedDistanceKm": estimated_distance_km,
        "differenceKm": difference_km,
        "verdict": parsed.get("verdict") if parsed.get("verdict") in ("correct", "warning", "wrong") else "warning",
        "routeCorrect": bool(parsed.get("routeCorrect")),
        "distanceCorrect": bool(parsed.get("distanceCorrect")),
        "confidence": parsed.get("confidence") if parsed.get("confidence") in ("high", "medium", "low") else "medium",
        "summary": sanitize_line(parsed.get("summary") or "AI route check completed.", 580),
        "issues": issues,
        "suggestedStopsOrder": suggested,
        "model": AI_MODEL,
        "checkedAt": utc_now_iso(),
    }


def ai_rearrange_route(payload, client_ip="unknown"):
    """Admin-only AI optimizer rearranging stops and fixing cumulative road distances."""
    client, _ = _get_gemini_client()
    if client is None:
        return 503, {"error": "AI route arranger is not configured yet (missing GEMINI_API_KEY on server)."}
    if not check_rate_limit(f"ai-route-rearrange:{client_ip}", 20, 60.0):
        return 429, {"error": "Too many AI route rearrangements. Please wait a minute and try again."}

    body = payload if isinstance(payload, dict) else {}
    origin = sanitize_line(body.get("origin") or "", 160)
    destination = sanitize_line(body.get("destination") or "", 160)
    if not origin or not destination:
        return 400, {"error": "Starting point (origin) and destination are required."}

    route_name = sanitize_line(body.get("routeName") or f"{origin} – {destination}", 160)
    dist_raw = _safe_float(body.get("distanceKm"), 0.0)
    previous_distance_km = _round_km(dist_raw) if dist_raw is not None and dist_raw >= 0 else 0.0
    departure_time = sanitize_line(body.get("departureTime") or "08:00", 24) or "08:00"

    normalized_inputs, intermediates = normalize_stops_for_rearrange(
        origin, destination, body.get("stops")
    )
    input_payload = {
        "routeName": route_name,
        "origin": origin,
        "destination": destination,
        "enteredTotalDistanceKm": previous_distance_km,
        "departureTime": departure_time,
        "intermediateStops": [
            {
                "originalIndex": st["index"],
                "currentPosition": idx + 1,
                "name": st["name"],
                "currentDistanceKm": st["distanceKm"],
                "currentEta": st["eta"] or None,
            }
            for idx, st in enumerate(intermediates)
        ],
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
        parsed = _extract_interaction_json(interaction)
    except Exception as exc:
        status, msg = _map_upstream_error(exc, "AI route arranger")
        return status, {"error": msg}

    return 200, build_rearranged_response(
        origin=origin,
        destination=destination,
        route_name=route_name,
        previous_distance_km=previous_distance_km,
        departure_time=departure_time,
        normalized_inputs=normalized_inputs,
        intermediates=intermediates,
        parsed=parsed,
    )
