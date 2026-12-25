/**
 * GoRoute Real-Time Socket.IO Client
 * Connects to the Express + Socket.IO server on port 3000 to synchronize
 * live GPS locations, extra-time request decisions, emergency alerts, and fleet updates.
 */
import { io } from 'socket.io-client';
import { setState } from './store.js';
import { normalizeBusNumber } from './utils.js';

let socket = null;
let joinedBusRoom = '';
const locationListeners = new Set();
const requestListeners = new Set();

export function initRealtimeSocket() {
  if (socket) return socket;

  socket = io({
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1000,
  });

  socket.on('bus:location', (payload) => {
    if (!payload?.busNumber || !payload?.location) return;
    const code = normalizeBusNumber(payload.busNumber);
    setState((draft) => {
      const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === code);
      if (bus) {
        bus.location = payload.location;
        if (payload.destinationProgress !== undefined) {
          bus.destinationProgress = payload.destinationProgress;
        }
      }
      return draft;
    });
    locationListeners.forEach((fn) => fn(payload));
  });

  socket.on('request:created', (record) => {
    if (!record?.requestId) return;
    setState((draft) => {
      if (!draft.extraTimeRequests.some((r) => r.requestId === record.requestId)) {
        draft.extraTimeRequests.unshift(record);
      }
      return draft;
    });
    requestListeners.forEach((fn) => fn({ type: 'created', record }));
  });

  socket.on('request:updated', (record) => {
    if (!record?.requestId) return;
    setState((draft) => {
      const idx = draft.extraTimeRequests.findIndex((r) => r.requestId === record.requestId);
      if (idx !== -1) {
        draft.extraTimeRequests[idx] = record;
      } else {
        draft.extraTimeRequests.unshift(record);
      }
      return draft;
    });
    requestListeners.forEach((fn) => fn({ type: 'updated', record }));
  });

  socket.on('emergency:created', (record) => {
    if (!record?.requestId) return;
    setState((draft) => {
      if (!draft.emergencyReports.some((r) => r.requestId === record.requestId)) {
        draft.emergencyReports.unshift(record);
      }
      return draft;
    });
    requestListeners.forEach((fn) => fn({ type: 'emergency:created', record }));
  });

  socket.on('emergency:updated', (record) => {
    if (!record?.requestId) return;
    setState((draft) => {
      const idx = draft.emergencyReports.findIndex((r) => r.requestId === record.requestId);
      if (idx !== -1) {
        draft.emergencyReports[idx] = record;
      } else {
        draft.emergencyReports.unshift(record);
      }
      return draft;
    });
    requestListeners.forEach((fn) => fn({ type: 'emergency:updated', record }));
  });

  socket.on('verification:updated', ({ type, entry }) => {
    if (!entry) return;
    setState((draft) => {
      if (type === 'ticket') {
        draft.govtTicketFeed = draft.govtTicketFeed || [];
        if (!draft.govtTicketFeed.some((t) => t.ticketId === entry.ticketId)) {
          draft.govtTicketFeed.unshift(entry);
        }
      } else if (type === 'booking') {
        draft.privateBookings = draft.privateBookings || [];
        if (!draft.privateBookings.some((b) => b.referenceId === entry.referenceId)) {
          draft.privateBookings.unshift(entry);
        }
      }
      return draft;
    });
    requestListeners.forEach((fn) => fn({ type: 'verification', entry }));
  });

  socket.on('fleet:updated', (payload) => {
    if (!payload) return;
    setState((draft) => {
      if (Array.isArray(payload.buses)) draft.buses = payload.buses;
      if (Array.isArray(payload.routes)) draft.routes = payload.routes;
      return draft;
    });
    requestListeners.forEach((fn) => fn({ type: 'fleet', payload }));
  });

  socket.on('contact:created', (entry) => {
    if (!entry?.id) return;
    setState((draft) => {
      draft.contactMessages = draft.contactMessages || [];
      if (!draft.contactMessages.some((m) => m.id === entry.id)) {
        draft.contactMessages.unshift(entry);
      }
      return draft;
    });
    requestListeners.forEach((fn) => fn({ type: 'contact', entry }));
  });

  return socket;
}

export function joinBusRoom(busNumber) {
  const s = initRealtimeSocket();
  const code = normalizeBusNumber(busNumber);
  if (joinedBusRoom && joinedBusRoom !== code) {
    s.emit('leave:bus', joinedBusRoom);
  }
  if (code) {
    joinedBusRoom = code;
    s.emit('join:bus', code);
  }
}

export function joinStaffRoom() {
  initRealtimeSocket().emit('join:staff');
}

export function joinAdminRoom() {
  initRealtimeSocket().emit('join:admin');
}

export function onLocationUpdate(listener) {
  locationListeners.add(listener);
  return () => locationListeners.delete(listener);
}

export function onRealtimeEvent(listener) {
  requestListeners.add(listener);
  return () => requestListeners.delete(listener);
}
