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

export function getState() {
  return state;
}

export function setState(updater, { silent = false } = {}) {
  const next = typeof updater === 'function' ? updater(structuredClone(state)) : updater;
  state = next;
  try {
    localStorage.setItem(APP_CONFIG.STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors in demo mode
  }
  if (!silent) {
    listeners.forEach((fn) => fn(state));
  }
  return state;
}

export function addActivity(text) {
  setState((draft) => {
    draft.activities.unshift({
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      text,
      time: new Date().toISOString(),
    });
    draft.activities = draft.activities.slice(0, 25);
    return draft;
  }, { silent: true });
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Session handling (NEVER stores passwords)
export function getSession() {
  try {
    const raw = localStorage.getItem(APP_CONFIG.SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSession(session) {
  try {
    if (!session) {
      localStorage.removeItem(APP_CONFIG.SESSION_KEY);
    } else {
      const sanitized = {
        staffId: session.staffId,
        name: session.name,
        role: session.role,
        email: session.email,
        phone: session.phone,
        assignedBusNumber: session.assignedBusNumber,
        loginAt: session.loginAt,
      };
      localStorage.setItem(APP_CONFIG.SESSION_KEY, JSON.stringify(sanitized));
    }
  } catch {
    // ignore
  }
}

export function clearSession() {
  saveSession(null);
}

// Separate Admin session handling (NEVER stores passwords)
const ADMIN_SESSION_KEY = 'goroute_admin_session_v1';

export function getAdminSession() {
  try {
    const raw = localStorage.getItem(ADMIN_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveAdminSession(session) {
  try {
    if (!session) {
      localStorage.removeItem(ADMIN_SESSION_KEY);
    } else {
      const sanitized = {
        adminId: session.adminId,
        name: session.name,
        role: session.role || 'Fleet Admin',
        loginAt: session.loginAt,
      };
      localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify(sanitized));
    }
  } catch {
    // ignore
  }
}

export function clearAdminSession() {
  saveAdminSession(null);
}

// Keep multiple open tabs synced (e.g., Staff approves request in tab 2 -> Passenger notified in tab 1)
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

// Track seen staff decision timestamps to prevent repeat toast notifications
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

// Persistent anonymous Device ID so different devices on the same bus number are treated as separate users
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

// One-way salted SHA-256 verifier storage for changed staff passwords (NEVER stores plaintext passwords)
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

