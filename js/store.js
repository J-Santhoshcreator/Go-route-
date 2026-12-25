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

// Server-verified Bearer tokens held strictly in JS memory (never localStorage/sessionStorage)
let staffAuthToken = null;
let adminAuthToken = null;
let currentStaffSession = null;
let currentAdminSession = null;

export function getStaffToken() {
  return staffAuthToken;
}

export function setStaffToken(token) {
  staffAuthToken = token || null;
}

export function getAdminToken() {
  return adminAuthToken;
}

export function setAdminToken(token) {
  adminAuthToken = token || null;
}

export function getState() {
  return state;
}

export function setState(updater, { silent = false } = {}) {
  const next = typeof updater === 'function' ? updater(structuredClone(state)) : updater;
  state = next;
  try {
    localStorage.setItem(APP_CONFIG.STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
  if (!silent) {
    listeners.forEach((fn) => fn(state));
  }
  return state;
}

export function addActivity(text) {
  setState(
    (draft) => {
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

// In-memory Staff session (tokens never saved to browser storage)
export function getSession() {
  return currentStaffSession;
}

export function saveSession(session, token = undefined) {
  if (!session) {
    currentStaffSession = null;
    staffAuthToken = null;
    return;
  }
  currentStaffSession = {
    staffId: session.staffId,
    name: session.name,
    role: session.role,
    email: session.email,
    phone: session.phone,
    assignedBusNumber: session.assignedBusNumber,
    uid: session.uid || null,
    loginAt: session.loginAt,
  };
  if (token !== undefined) {
    staffAuthToken = token;
  }
}

export function clearSession() {
  saveSession(null, null);
}

// In-memory Admin session (tokens never saved to browser storage)
export function getAdminSession() {
  return currentAdminSession;
}

export function saveAdminSession(session, token = undefined) {
  if (!session) {
    currentAdminSession = null;
    adminAuthToken = null;
    return;
  }
  currentAdminSession = {
    adminId: session.adminId,
    name: session.name,
    role: session.role || 'Admin',
    email: session.email || null,
    uid: session.uid || null,
    loginAt: session.loginAt,
  };
  if (token !== undefined) {
    adminAuthToken = token;
  }
}

export function clearAdminSession() {
  saveAdminSession(null, null);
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

const STAFF_AUTH_KEY = 'goroute_staff_auth_v1';

export function getStaffAuthVerifier(staffId) {
  try {
    const raw = localStorage.getItem(STAFF_AUTH_KEY);
    const map = raw ? JSON.parse(raw) : {};
    return map[String(staffId || '').trim().toUpperCase()] || null;
  } catch {
    return null;
  }
}

export function saveStaffAuthVerifier(staffId, verifier) {
  try {
    const raw = localStorage.getItem(STAFF_AUTH_KEY);
    const map = raw ? JSON.parse(raw) : {};
    map[String(staffId || '').trim().toUpperCase()] = {
      salt: verifier.salt,
      hash: verifier.hash,
      updatedAt: new Date().toISOString(),
    };
    localStorage.setItem(STAFF_AUTH_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}
