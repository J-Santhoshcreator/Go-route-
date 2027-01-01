/**
 * GoRoute App State Store
 * Keeps the app's current data in memory, saves a safe copy to localStorage,
 * and strips admin-only AI routeAudits before caching so passengers never see them.
 */
import { APP_CONFIG } from './config.js';
import { createDemoState } from './demo-data.js';

const listeners = new Set();

function loadState() {
  try {
    const raw = localStorage.getItem(APP_CONFIG.STORAGE_KEY);
    if (!raw) {
      const seeded = createDemoState();
      localStorage.setItem(APP_CONFIG.STORAGE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.buses)) {
      throw new Error('Invalid state');
    }
    return parsed;
  } catch {
    const seeded = createDemoState();
    try {
      localStorage.setItem(APP_CONFIG.STORAGE_KEY, JSON.stringify(seeded));
    } catch {
      // ignore storage quota issues
    }
    return seeded;
  }
}

let state = loadState();

// Firebase-authenticated sessions held strictly in JS memory (never localStorage/sessionStorage)
let currentStaffSession = null;
let currentAdminSession = null;

export function getState() {
  return state;
}

function sanitizeStateForLocalStorage(fullState) {
  if (!fullState || typeof fullState !== 'object') return fullState;
  return {
    ...fullState,
    contactMessages: [],
    ticketBookings: [],
    activities: [],
    staffRoster: [],
    admins: [],
    drivers: [],
    conductors: [],
    emergencyReports: [],
    routeAudits: [],
  };
}

export function setState(updater, { silent = false } = {}) {
  const next = typeof updater === 'function' ? updater(structuredClone(state)) : updater;
  state = next;
  try {
    localStorage.setItem(APP_CONFIG.STORAGE_KEY, JSON.stringify(sanitizeStateForLocalStorage(state)));
  } catch {
    // ignore storage quota errors
  }
  if (!silent) {
    listeners.forEach((fn) => fn(state));
  }
  return state;
}

export function purgeSensitiveCachedState() {
  state = sanitizeStateForLocalStorage(state);
  try {
    localStorage.setItem(APP_CONFIG.STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function addActivity(text) {
  setState(
    (draft) => {
      draft.activities = draft.activities || [];
      draft.activities.unshift({
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        text,
        time: new Date().toISOString(),
      });
      draft.activities = draft.activities.slice(0, 25);
      return draft;
    },
    { silent: true }
  );
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// In-memory Staff session (auth credentials never saved to browser storage)
export function getSession() {
  return currentStaffSession;
}

export function saveSession(session) {
  if (!session) {
    currentStaffSession = null;
    return;
  }
  currentStaffSession = {
    staffId: session.staffId,
    name: session.name,
    role: session.role,
    email: session.email,
    phone: session.phone || '',
    assignedBusNumber: session.assignedBusNumber || '',
    uid: session.uid || null,
    loginAt: session.loginAt || new Date().toISOString(),
  };
}

export function clearSession() {
  currentStaffSession = null;
}

// In-memory Admin session (auth credentials never saved to browser storage)
export function getAdminSession() {
  return currentAdminSession;
}

export function saveAdminSession(session) {
  if (!session) {
    currentAdminSession = null;
    return;
  }
  currentAdminSession = {
    adminId: session.adminId,
    name: session.name,
    role: session.role || 'Admin',
    email: session.email || null,
    uid: session.uid || null,
    loginAt: session.loginAt || new Date().toISOString(),
  };
}

export function clearAdminSession() {
  currentAdminSession = null;
}

const PASSENGER_SESSION_KEY = 'goroute_passenger_ticket_session_v1';

export function getPassengerSession() {
  try {
    const raw = sessionStorage.getItem(PASSENGER_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function savePassengerSession(session) {
  if (!session) {
    clearPassengerSession();
    return null;
  }
  const clean = {
    ticketNumber: String(session.ticketNumber || '').trim().toUpperCase(),
    busNumber: String(session.busNumber || '').trim().toUpperCase(),
    busDisplayCode: String(session.busDisplayCode || '').trim(),
    busType: String(session.busType || '').trim(),
    origin: String(session.origin || '').trim(),
    destination: String(session.destination || '').trim(),
    departureTime: String(session.departureTime || '').trim(),
    passengerName: String(session.passengerName || '').trim(),
    travelDate: String(session.travelDate || '').trim(),
    boardingStop: String(session.boardingStop || '').trim(),
    dropStop: String(session.dropStop || '').trim(),
    seatNumbers: Array.isArray(session.seatNumbers) ? session.seatNumbers : [],
    farePerSeat: session.farePerSeat ?? null,
    totalFare: session.totalFare ?? null,
    sourceType: session.sourceType || 'ticket',
    loginAt: session.loginAt || new Date().toISOString(),
  };
  try {
    sessionStorage.setItem(PASSENGER_SESSION_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
  return clean;
}

export function clearPassengerSession() {
  try {
    sessionStorage.removeItem(PASSENGER_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}

window.addEventListener('storage', (event) => {
  if (event.key === APP_CONFIG.STORAGE_KEY && event.newValue) {
    try {
      const prevRequests = state.extraTimeRequests || [];
      state = JSON.parse(event.newValue);
      listeners.forEach((fn) => fn(state, prevRequests));
    } catch {
      // ignore invalid JSON
    }
  }
});

// Track passenger's submitted request IDs so notifications stay relevant
const TRACKED_KEY = 'goroute_tracked_requests_v1';

export function getTrackedRequestIds() {
  try {
    const raw = localStorage.getItem(TRACKED_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function addTrackedRequestId(requestId) {
  try {
    const list = getTrackedRequestIds();
    if (!list.includes(requestId)) {
      list.unshift(requestId);
      localStorage.setItem(TRACKED_KEY, JSON.stringify(list.slice(0, 30)));
    }
  } catch {
    // ignore
  }
}

const SEEN_DECISIONS_KEY = 'goroute_seen_decisions_v1';

export function getSeenDecisions() {
  try {
    const raw = localStorage.getItem(SEEN_DECISIONS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function markDecisionSeen(requestId, statusKey) {
  try {
    const map = getSeenDecisions();
    map[requestId] = statusKey;
    localStorage.setItem(SEEN_DECISIONS_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

const DEVICE_ID_KEY = 'goroute_device_id_v1';

export function getOrCreateDeviceId() {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      const rand =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      id = `DEV-${rand.toUpperCase()}`;
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return 'DEV-SESSION';
  }
}

const SAVED_BOOKINGS_KEY = 'goroute_saved_bookings_v1';

export function getSavedBookings() {
  try {
    const raw = localStorage.getItem(SAVED_BOOKINGS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function addSavedBooking(booking) {
  if (!booking?.bookingId) return;
  try {
    const list = getSavedBookings().filter((b) => b.bookingId !== booking.bookingId);
    list.unshift(booking);
    localStorage.setItem(SAVED_BOOKINGS_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    // ignore storage quota errors
  }
}
