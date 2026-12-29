/**
 * Client helper for the server-side AI Auto-Locate Bus Agent.
 * Activates automatically when staff GPS is unavailable, disconnected, or stale.
 * Never holds or exposes GEMINI_API_KEY in the browser.
 */
import { normalizeBusNumber } from './utils.js';

const CLIENT_CACHE_TTL_MS = 30_000;
const clientEstimateCache = new Map();

function sanitizeStopsForAi(bus) {
  const rawStops = Array.isArray(bus?.route?.stops) ? bus.route.stops : [];
  return rawStops.slice(0, 40).map((s, idx) => ({
    index: idx,
    id: String(s?.id || `st-${idx}`),
    name: String(s?.name || '').trim().slice(0, 120),
    state: String(s?.state || 'upcoming'),
    distanceKm:
      s?.distanceKm != null && Number.isFinite(Number(s.distanceKm)) ? Number(s.distanceKm) : null,
    eta: s?.eta ? String(s.eta).trim().slice(0, 20) : null,
    lat: typeof s?.lat === 'number' && Number.isFinite(s.lat) ? s.lat : null,
    lng: typeof s?.lng === 'number' && Number.isFinite(s.lng) ? s.lng : null,
  }));
}

export function clearAiAutoLocationCache(busNumber = '') {
  if (!busNumber) {
    clientEstimateCache.clear();
    return;
  }
  clientEstimateCache.delete(normalizeBusNumber(busNumber));
}

export function shouldUseAiAutoLocate(loc) {
  const status = String(loc?.status || 'unavailable').toLowerCase();
  return status !== 'live';
}

export async function requestAiAutoLocation(bus, { forceRefresh = false } = {}) {
  const busNumber = normalizeBusNumber(bus?.busNumber);
  if (!busNumber) {
    throw new Error('Bus number is required for AI auto-location.');
  }

  if (!forceRefresh) {
    const cached = clientEstimateCache.get(busNumber);
    if (cached && Date.now() - cached.storedAt < CLIENT_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');

  const loc = bus?.location || {};
  const payload = {
    busNumber,
    displayCode: String(bus?.displayCode || busNumber).slice(0, 40),
    type: bus?.type === 'Private' ? 'Private' : 'Government',
    origin: String(bus?.origin || '').slice(0, 120),
    destination: String(bus?.destination || '').slice(0, 120),
    departureTime: String(bus?.departureTime || '').slice(0, 20),
    tripStatus: String(bus?.tripStatus || 'On Time').slice(0, 40),
    totalDistanceKm:
      Number(bus?.route?.distanceKm || bus?.destinationProgress?.totalDistanceKm || 0) || null,
    destinationEta: bus?.destinationProgress?.eta ? String(bus.destinationProgress.eta).slice(0, 20) : null,
    breakLocation: bus?.destinationProgress?.breakLocation
      ? String(bus.destinationProgress.breakLocation).slice(0, 120)
      : null,
    breakTime: bus?.destinationProgress?.breakTime
      ? String(bus.destinationProgress.breakTime).slice(0, 20)
      : null,
    staffLocationStatus: String(loc.status || 'unavailable').slice(0, 32),
    lastKnownLocation:
      typeof loc.lat === 'number' && typeof loc.lng === 'number'
        ? {
            lat: loc.lat,
            lng: loc.lng,
            currentLabel: String(loc.currentLabel || '').slice(0, 200),
            lastUpdated: String(loc.lastUpdated || '').slice(0, 64),
          }
        : null,
    stops: sanitizeStopsForAi(bus),
    currentLocalTime: `${hh}:${mm}`,
    currentIsoTime: now.toISOString(),
    forceRefresh: Boolean(forceRefresh),
  };

  const res = await fetch('/api/ai/auto-locate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || 'AI auto-location service is temporarily unavailable.');
    err.status = res.status;
    throw err;
  }

  const normalized = {
    status: 'ai-estimated',
    source: 'ai',
    isAiEstimate: true,
    busNumber,
    lat: typeof data.lat === 'number' ? data.lat : null,
    lng: typeof data.lng === 'number' ? data.lng : null,
    currentLabel: String(data.currentLabel || 'AI Estimated route position'),
    activeStopIndex: Number.isFinite(Number(data.activeStopIndex)) ? Number(data.activeStopIndex) : 0,
    nextStopName: data.nextStopName ? String(data.nextStopName) : '',
    nextStopDistanceKm:
      data.nextStopDistanceKm != null && Number.isFinite(Number(data.nextStopDistanceKm))
        ? Number(data.nextStopDistanceKm)
        : null,
    nextStopEtaMin:
      data.nextStopEtaMin != null && Number.isFinite(Number(data.nextStopEtaMin))
        ? Number(data.nextStopEtaMin)
        : null,
    progressPercent:
      data.progressPercent != null && Number.isFinite(Number(data.progressPercent))
        ? Number(data.progressPercent)
        : null,
    confidence: ['high', 'medium', 'low'].includes(data.confidence) ? data.confidence : 'medium',
    reasoning: String(data.reasoning || ''),
    model: String(data.model || 'gemini-helium'),
    lastUpdated: String(data.estimatedAt || new Date().toISOString()),
  };

  clientEstimateCache.set(busNumber, { value: normalized, storedAt: Date.now() });
  return normalized;
}
