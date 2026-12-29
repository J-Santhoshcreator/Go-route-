/**
 * GoRoute Real-Time Cloud Firestore Listener Module
 * Subscribes via bounded onSnapshot listeners to live bus locations,
 * tracked passenger requests, staff operational queues, and admin collections.
 */
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { OperationType, auth, db, handleFirestoreError, onBeforeSignOut } from './firebase.js';
import { getAdminSession, getSession, setState } from './store.js';
import { normalizeBusNumber } from './utils.js';

let activeBusNumber = '';
let unsubBusDoc = null;
let unsubBusLoc = null;
let unsubSeatLocks = null;
const requestListenersById = new Map();
const staffUnsubs = [];
const adminUnsubs = [];

const locationListeners = new Set();
const requestListeners = new Set();

function serializeFirestoreValue(val) {
  if (val && typeof val.toDate === 'function') {
    return val.toDate().toISOString();
  }
  return val;
}

function cleanDoc(snap) {
  const data = snap.data() || {};
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    out[k] = serializeFirestoreValue(v);
  }
  return out;
}

function upsertItem(list, item, key) {
  const next = Array.isArray(list) ? [...list] : [];
  const idx = next.findIndex((x) => x[key] === item[key]);
  if (idx !== -1) next[idx] = { ...next[idx], ...item };
  else next.unshift(item);
  return next;
}

export function initRealtimeSocket() {
  return true;
}

export function joinBusRoom(busNumber) {
  const code = normalizeBusNumber(busNumber);
  if (!code || code === activeBusNumber) return;

  if (typeof unsubBusDoc === 'function') unsubBusDoc();
  if (typeof unsubBusLoc === 'function') unsubBusLoc();
  activeBusNumber = code;

  const busPath = `buses/${code}`;
  unsubBusDoc = onSnapshot(
    doc(db, 'buses', code),
    (snap) => {
      if (!snap.exists()) return;
      const busData = cleanDoc(snap);
      setState((draft) => {
        const existing = (draft.buses || []).find(
          (b) => normalizeBusNumber(b.busNumber) === code
        );
        const merged = {
          ...(existing || {}),
          ...busData,
          driver: busData.driverSummary || existing?.driver || null,
          conductor: busData.conductorSummary || existing?.conductor || null,
        };
        draft.buses = upsertItem(draft.buses, merged, 'busNumber');
        return draft;
      });
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, busPath);
    }
  );

  const locPath = `locations/${code}`;
  unsubBusLoc = onSnapshot(
    doc(db, 'locations', code),
    (snap) => {
      if (!snap.exists()) return;
      const loc = cleanDoc(snap);
      setState((draft) => {
        const bus = (draft.buses || []).find(
          (b) => normalizeBusNumber(b.busNumber) === code
        );
        if (bus) {
          bus.location = loc;
        }
        return draft;
      });
      const payload = { busNumber: code, location: loc };
      locationListeners.forEach((fn) => fn(payload));
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, locPath);
    }
  );
}

export function subscribeExtraTimeUpdates(requestIds = []) {
  const normalized = new Set(
    (Array.isArray(requestIds) ? requestIds : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean)
      .slice(0, 20)
  );

  for (const [reqId, unsub] of requestListenersById.entries()) {
    if (!normalized.has(reqId)) {
      unsub();
      requestListenersById.delete(reqId);
    }
  }

  for (const reqId of normalized) {
    if (requestListenersById.has(reqId)) continue;
    const path = `extraTimeRequests/${reqId}`;
    const unsub = onSnapshot(
      doc(db, 'extraTimeRequests', reqId),
      (snap) => {
        if (!snap.exists()) return;
        const record = cleanDoc(snap);
        setState((draft) => {
          draft.extraTimeRequests = upsertItem(
            draft.extraTimeRequests,
            record,
            'requestId'
          );
          return draft;
        });
        requestListeners.forEach((fn) => fn({ type: 'updated', record }));
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, path);
      }
    );
    requestListenersById.set(reqId, unsub);
  }
}

export function leaveProtectedRooms() {
  while (staffUnsubs.length) {
    const fn = staffUnsubs.pop();
    if (typeof fn === 'function') fn();
  }
  while (adminUnsubs.length) {
    const fn = adminUnsubs.pop();
    if (typeof fn === 'function') fn();
  }
}

onBeforeSignOut(leaveProtectedRooms);

export function joinStaffRoom() {
  const session = getSession();
  if (!auth.currentUser?.uid || !session || staffUnsubs.length > 0) return;

  let isInitialEtSnapshot = true;
  const etQuery = query(
    collection(db, 'extraTimeRequests'),
    orderBy('submittedAt', 'desc'),
    limit(100)
  );
  staffUnsubs.push(
    onSnapshot(
      etQuery,
      (snap) => {
        const items = snap.docs.map(cleanDoc);
        setState((draft) => {
          draft.extraTimeRequests = items;
          return draft;
        });
        if (isInitialEtSnapshot) {
          isInitialEtSnapshot = false;
          return;
        }
        snap.docChanges().forEach((change) => {
          const record = cleanDoc(change.doc);
          if (change.type === 'added') {
            requestListeners.forEach((fn) => fn({ type: 'created', record }));
          } else if (change.type === 'modified') {
            requestListeners.forEach((fn) => fn({ type: 'updated', record }));
          }
        });
      },
      (error) => {
        if (!auth.currentUser?.uid) {
          leaveProtectedRooms();
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'extraTimeRequests');
      }
    )
  );

  let isInitialEmgSnapshot = true;
  const emgQuery = query(
    collection(db, 'emergencyReports'),
    orderBy('submittedAt', 'desc'),
    limit(100)
  );
  staffUnsubs.push(
    onSnapshot(
      emgQuery,
      (snap) => {
        const items = snap.docs.map(cleanDoc);
        setState((draft) => {
          draft.emergencyReports = items;
          return draft;
        });
        if (isInitialEmgSnapshot) {
          isInitialEmgSnapshot = false;
          return;
        }
        snap.docChanges().forEach((change) => {
          const record = cleanDoc(change.doc);
          if (change.type === 'added') {
            requestListeners.forEach((fn) =>
              fn({ type: 'emergency:created', record })
            );
          } else if (change.type === 'modified') {
            requestListeners.forEach((fn) =>
              fn({ type: 'emergency:updated', record })
            );
          }
        });
      },
      (error) => {
        if (!auth.currentUser?.uid) {
          leaveProtectedRooms();
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'emergencyReports');
      }
    )
  );

  const tktQuery = query(
    collection(db, 'govtTicketFeed'),
    orderBy('issuedAt', 'desc'),
    limit(100)
  );
  staffUnsubs.push(
    onSnapshot(
      tktQuery,
      (snap) => {
        const items = snap.docs.map(cleanDoc);
        setState((draft) => {
          draft.govtTicketFeed = items;
          return draft;
        });
      },
      (error) => {
        if (!auth.currentUser?.uid) {
          leaveProtectedRooms();
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'govtTicketFeed');
      }
    )
  );

  const bkgQuery = query(
    collection(db, 'privateBookings'),
    orderBy('addedAt', 'desc'),
    limit(100)
  );
  staffUnsubs.push(
    onSnapshot(
      bkgQuery,
      (snap) => {
        const items = snap.docs.map(cleanDoc);
        setState((draft) => {
          draft.privateBookings = items;
          return draft;
        });
      },
      (error) => {
        if (!auth.currentUser?.uid) {
          leaveProtectedRooms();
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'privateBookings');
      }
    )
  );

  const tbStaffQuery = query(
    collection(db, 'ticketBookings'),
    orderBy('bookedAt', 'desc'),
    limit(100)
  );
  staffUnsubs.push(
    onSnapshot(
      tbStaffQuery,
      (snap) => {
        const items = snap.docs.map(cleanDoc);
        setState((draft) => {
          draft.ticketBookings = items;
          return draft;
        });
      },
      (error) => {
        if (!auth.currentUser?.uid) {
          leaveProtectedRooms();
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'ticketBookings');
      }
    )
  );
}

export function joinAdminRoom() {
  const admin = getAdminSession();
  if (!auth.currentUser?.uid || !admin || adminUnsubs.length > 0) return;

  let isInitialMsgSnapshot = true;
  const msgQuery = query(
    collection(db, 'contactMessages'),
    orderBy('submittedAt', 'desc'),
    limit(100)
  );
  adminUnsubs.push(
    onSnapshot(
      msgQuery,
      (snap) => {
        const items = snap.docs.map(cleanDoc);
        setState((draft) => {
          draft.contactMessages = items;
          return draft;
        });
        if (isInitialMsgSnapshot) {
          isInitialMsgSnapshot = false;
          return;
        }
        snap.docChanges().forEach((change) => {
          if (change.type === 'added') {
            const entry = cleanDoc(change.doc);
            requestListeners.forEach((fn) => fn({ type: 'contact', entry }));
          }
        });
      },
      (error) => {
        if (!auth.currentUser?.uid) {
          leaveProtectedRooms();
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'contactMessages');
      }
    )
  );

  const actQuery = query(
    collection(db, 'activities'),
    orderBy('time', 'desc'),
    limit(50)
  );
  adminUnsubs.push(
    onSnapshot(
      actQuery,
      (snap) => {
        const items = snap.docs.map(cleanDoc);
        setState((draft) => {
          draft.activities = items;
          return draft;
        });
      },
      (error) => {
        if (!auth.currentUser?.uid) {
          leaveProtectedRooms();
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'activities');
      }
    )
  );

  const tbAdminQuery = query(
    collection(db, 'ticketBookings'),
    orderBy('bookedAt', 'desc'),
    limit(100)
  );
  adminUnsubs.push(
    onSnapshot(
      tbAdminQuery,
      (snap) => {
        const items = snap.docs.map(cleanDoc);
        setState((draft) => {
          draft.ticketBookings = items;
          return draft;
        });
      },
      (error) => {
        if (!auth.currentUser?.uid) {
          leaveProtectedRooms();
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'ticketBookings');
      }
    )
  );
}

export function unsubscribeBusSeatLocks() {
  if (typeof unsubSeatLocks === 'function') {
    unsubSeatLocks();
    unsubSeatLocks = null;
  }
}

export function subscribeBusSeatLocks(busNumber, travelDate, onChange) {
  unsubscribeBusSeatLocks();
  const code = normalizeBusNumber(busNumber);
  const dateStr = String(travelDate || '').trim();
  if (!code || !dateStr) return () => {};

  const lockQuery = query(
    collection(db, 'seatLocks'),
    where('busNumber', '==', code),
    where('travelDate', '==', dateStr),
    where('status', '==', 'Booked')
  );

  unsubSeatLocks = onSnapshot(
    lockQuery,
    (snap) => {
      const locks = snap.docs.map(cleanDoc);
      onChange?.(locks);
    },
    (error) => {
      console.warn('Seat lock live listener note:', error?.message || error);
    }
  );

  return unsubscribeBusSeatLocks;
}

export function onLocationUpdate(listener) {
  locationListeners.add(listener);
  return () => locationListeners.delete(listener);
}

export function onRealtimeEvent(listener) {
  requestListeners.add(listener);
  return () => requestListeners.delete(listener);
}
