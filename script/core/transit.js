/**
 * GoRoute Shared Transit Metadata & Corridor Finder Helpers
 * Supports Booking vs. Walk-In (Non-Booking) buses, District/Inter-District/Inter-State scopes,
 * and live conductor-reported crowd / occupancy levels.
 */
import { normalizeBusNumber } from './utils.js';

export const BOOKING_MODES = Object.freeze(['Booking', 'Walk-In']);

export const SERVICE_SCOPES = Object.freeze(['District', 'Inter-District', 'Inter-State']);

export const OCCUPANCY_LEVELS = Object.freeze([
  Object.freeze({
    id: 'Available',
    label: 'Seats Available',
    shortLabel: 'Seats Available',
    badgeClass: 'badge--success',
    description: 'Comfortable seating available onboard.',
  }),
  Object.freeze({
    id: 'Few Seats',
    label: 'Few Seats Left',
    shortLabel: 'Few Seats',
    badgeClass: 'badge--warning',
    description: 'Limited seats remaining; filling quickly.',
  }),
  Object.freeze({
    id: 'Standing Only',
    label: 'Standing Only',
    shortLabel: 'Standing Only',
    badgeClass: 'badge--warning',
    description: 'All seats occupied; standing room available.',
  }),
  Object.freeze({
    id: 'Full',
    label: 'Bus Full',
    shortLabel: 'Full',
    badgeClass: 'badge--danger',
    description: 'At capacity — consider waiting for the next bus.',
  }),
]);

export function getBusBookingMode(bus) {
  return bus?.bookingMode === 'Walk-In' ? 'Walk-In' : 'Booking';
}

export function isWalkInBus(bus) {
  return getBusBookingMode(bus) === 'Walk-In';
}

export function getBusServiceScope(bus) {
  const scope = String(bus?.serviceScope || '').trim();
  return SERVICE_SCOPES.includes(scope) ? scope : 'Inter-District';
}

export function getOccupancyMeta(status) {
  const clean = String(status || '').trim();
  return OCCUPANCY_LEVELS.find((item) => item.id === clean) || null;
}

export function getOrderedStopNames(bus, routes = []) {
  const route =
    bus?.route || (routes || []).find((r) => r.id === bus?.routeId) || null;
  const rawStops = Array.isArray(route?.stops) ? route.stops : [];
  const names = rawStops
    .map((st) => (typeof st === 'string' ? st : st?.name || ''))
    .map((n) => String(n || '').trim())
    .filter(Boolean);

  if (bus?.origin && !names.some((n) => n.toLowerCase() === bus.origin.toLowerCase())) {
    names.unshift(String(bus.origin).trim());
  }
  if (bus?.destination && !names.some((n) => n.toLowerCase() === bus.destination.toLowerCase())) {
    names.push(String(bus.destination).trim());
  }
  return names;
}

export function collectAllCorridorStops(buses = [], routes = []) {
  const seen = new Set();
  const list = [];
  (buses || [])
    .filter((b) => b.active !== false)
    .forEach((bus) => {
      getOrderedStopNames(bus, routes).forEach((name) => {
        const key = name.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          list.push(name);
        }
      });
    });
  return list.sort((a, b) => a.localeCompare(b));
}

export function findCorridorBuses({
  buses = [],
  routes = [],
  locations = [],
  fromQuery = '',
  toQuery = '',
  scopeFilter = 'all',
  modeFilter = 'all',
  typeFilter = 'all',
  estimateFareFn = null,
}) {
  const fromQ = String(fromQuery || '').trim().toLowerCase();
  const toQ = String(toQuery || '').trim().toLowerCase();

  const locMap = new Map();
  (locations || []).forEach((loc) => {
    if (loc?.busNumber) {
      locMap.set(normalizeBusNumber(loc.busNumber), loc);
    }
  });

  const results = [];

  (buses || []).forEach((bus) => {
    if (bus?.active === false) return;

    const mode = getBusBookingMode(bus);
    const scope = getBusServiceScope(bus);
    if (modeFilter !== 'all' && mode !== modeFilter) return;
    if (scopeFilter !== 'all' && scope !== scopeFilter) return;
    if (typeFilter !== 'all' && bus.type !== typeFilter) return;

    const stops = getOrderedStopNames(bus, routes);
    const lowerStops = stops.map((s) => s.toLowerCase());

    let fromIdx = -1;
    let toIdx = -1;

    if (fromQ) {
      fromIdx = lowerStops.findIndex((s) => s.includes(fromQ));
      if (fromIdx === -1) return;
    }
    if (toQ) {
      const startSearch = fromIdx >= 0 ? fromIdx + 1 : 0;
      toIdx = lowerStops.findIndex((s, idx) => idx >= startSearch && s.includes(toQ));
      if (toIdx === -1) return;
    }

    const matchedFrom = fromIdx >= 0 ? stops[fromIdx] : bus.origin || stops[0] || '';
    const matchedTo = toIdx >= 0 ? stops[toIdx] : bus.destination || stops[stops.length - 1] || '';
    const loc = locMap.get(normalizeBusNumber(bus.busNumber)) || null;
    const estimatedFare =
      typeof estimateFareFn === 'function' ? estimateFareFn(bus, matchedFrom, matchedTo) : null;

    results.push({
      bus,
      mode,
      scope,
      stops,
      matchedFrom,
      matchedTo,
      location: loc,
      occupancy: getOccupancyMeta(loc?.occupancyStatus),
      estimatedFare,
      isLive: loc?.status === 'live',
    });
  });

  return results.sort((a, b) => {
    if (a.isLive !== b.isLive) return a.isLive ? -1 : 1;
    return String(a.bus.departureTime || '').localeCompare(String(b.bus.departureTime || ''));
  });
}
