/**
 * GoRoute REST API Service Module
 * Prepared for future Python Flask + MySQL backend integration.
 *
 * All endpoint paths reflect the planned Flask REST contract.
 * When APP_CONFIG.MODE === 'demo' (current standalone frontend mode),
 * functions operate against the clearly labeled demonstration store (js/store.js).
 */
import { APP_CONFIG } from './config.js';
import {
  addActivity,
  addTrackedRequestId,
  getOrCreateDeviceId,
  getSession,
  getStaffAuthVerifier,
  getState,
  saveAdminSession,
  saveSession,
  saveStaffAuthVerifier,
  setState,
} from './store.js';
import { generateId, normalizeBusNumber, todayISO } from './utils.js';

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function normalizePhoneDigits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  // Compare last 10 digits when country code is included so +91 98401 11201 matches 9840111201
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function assertUniqueStaffContact(draft, { email, phone, excludeId = null }) {
  const normEmail = normalizeEmail(email);
  const normPhone = normalizePhoneDigits(phone);
  const allStaff = [...(draft.drivers || []), ...(draft.conductors || [])];

  if (normEmail) {
    const emailOwner = allStaff.find(
      (s) => s.id !== excludeId && normalizeEmail(s.email) === normEmail
    );
    if (emailOwner) {
      throw new Error(
        `Email "${String(email).trim()}" is already registered to staff member ${emailOwner.fullName} (${emailOwner.id}). Two staff members cannot share the same email.`
      );
    }
  }

  if (normPhone) {
    const phoneOwner = allStaff.find(
      (s) => s.id !== excludeId && normalizePhoneDigits(s.phone) === normPhone
    );
    if (phoneOwner) {
      throw new Error(
        `Phone number "${String(phone).trim()}" is already registered to staff member ${phoneOwner.fullName} (${phoneOwner.id}). Two staff members cannot share the same phone number.`
      );
    }
  }
}

async function computeSaltedHash(password, salt) {
  const input = `${salt}:${password}`;
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    const buf = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback non-plaintext deterministic digest when crypto.subtle is unavailable
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function generateSalt() {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = new Uint8Array(12);
    crypto.getRandomValues(arr);
    return Array.from(arr)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
}

const delay = (ms = 260) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestJson(endpoint, options = {}) {
  const url = `${APP_CONFIG.API_BASE_URL}${endpoint}`;
  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.message || `Request failed (${response.status})`);
  }
  return payload;
}

function isApiMode() {
  return APP_CONFIG.MODE === 'api';
}

/* ---------- 1. Bus Lookup & Details ---------- */
export async function lookupBus(busNumber) {
  const code = normalizeBusNumber(busNumber);
  if (!code) {
    throw new Error('Please enter a valid bus number.');
  }
  if (isApiMode()) {
    return requestJson(`/buses/${encodeURIComponent(code)}`);
  }
  await delay(300);
  const s = getState();
  const bus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === code || normalizeBusNumber(b.displayCode) === code);
  if (!bus) {
    throw new Error(`No bus found matching "${code}". Please check the bus number printed on the boarding pass or vehicle.`);
  }
  return enrichBus(bus, s);
}

export function getBusDetailsSync(busNumber) {
  const code = normalizeBusNumber(busNumber);
  const s = getState();
  const bus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === code || normalizeBusNumber(b.displayCode) === code);
  return bus ? enrichBus(bus, s) : null;
}

function enrichBus(bus, s) {
  const route = s.routes.find((r) => r.id === bus.routeId) || null;
  const driver = s.drivers.find((d) => d.id === bus.driverId) || null;
  const conductor = s.conductors.find((c) => c.id === bus.conductorId) || null;
  return { ...bus, route, driver, conductor };
}

/* ---------- 2. Route Details ---------- */
export async function fetchRouteDetails(routeId) {
  if (isApiMode()) {
    return requestJson(`/routes/${encodeURIComponent(routeId)}`);
  }
  await delay(180);
  return getState().routes.find((r) => r.id === routeId) || null;
}

/* ---------- 3. Live Location Refresh ---------- */
export async function refreshLiveLocation(busNumber) {
  const code = normalizeBusNumber(busNumber);
  if (isApiMode()) {
    return requestJson(`/buses/${encodeURIComponent(code)}/location`);
  }
  await delay(650);
  let updated = null;
  setState((draft) => {
    const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === code);
    if (!bus) return draft;
    if (bus.location.status === 'live') {
      bus.location.lastUpdated = new Date().toISOString();
    }
    updated = structuredClone(bus.location);
    return draft;
  });
  return updated;
}

/* ---------- 4. Passenger Verification (Demo Preview — Backend Must Verify in Production) ---------- */
export async function verifyPassengerReference(busNumber, passengerRef) {
  const code = normalizeBusNumber(busNumber);
  const ref = String(passengerRef || '').trim().toUpperCase();
  if (isApiMode()) {
    return requestJson('/verify/passenger', {
      method: 'POST',
      body: JSON.stringify({ bus_number: code, passenger_ref: ref }),
    });
  }
  const s = getState();
  const bus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === code);
  if (!bus || !ref) {
    return { status: 'Pending', source: 'Awaiting backend verification' };
  }
  if (bus.type === 'Private') {
    const match = s.privateBookings.find(
      (b) => normalizeBusNumber(b.busNumber) === code && b.referenceId.toUpperCase() === ref
    );
    return match
      ? { status: 'Verified', source: 'Private booking list (demo record)' }
      : { status: 'Not Verified', source: 'Not found in demo booking list' };
  }
  const ticketMatch = s.govtTicketFeed.find(
    (t) => normalizeBusNumber(t.busNumber) === code && t.ticketId.toUpperCase() === ref
  );
  return ticketMatch
    ? { status: 'Verified', source: 'Conductor ticket machine (demo record)' }
    : { status: 'Pending', source: 'Awaiting ticket machine sync (demo mode)' };
}

/* ---------- 5. Extra-Time Requests ---------- */
export async function submitExtraTimeRequest(payload) {
  const deviceId = getOrCreateDeviceId();
  if (isApiMode()) {
    return requestJson('/requests/extra-time', {
      method: 'POST',
      body: JSON.stringify({ ...payload, device_id: deviceId }),
    });
  }
  await delay(550);
  const busNumber = normalizeBusNumber(payload.busNumber);
  const passengerRef = String(payload.passengerRef || '').trim().toUpperCase();
  const verification = await verifyPassengerReference(busNumber, passengerRef);
  const requestId = generateId('REQ');
  const now = new Date().toISOString();

  const record = {
    requestId,
    deviceId,
    passengerRef,
    passengerName: String(payload.passengerName || '').trim(),
    busNumber,
    tripCode: payload.tripCode || 'Scheduled Trip',
    reason: String(payload.reason || '').trim(),
    minutesRequested: Number(payload.minutesRequested) || 5,
    status: 'Pending',
    verificationStatus: verification.status,
    verificationSource: verification.source,
    submittedAt: now,
    decidedAt: null,
    decidedBy: null,
    staffNote: '',
    history: [{ status: 'Pending', time: now, note: 'Request submitted by passenger.' }],
  };

  setState((draft) => {
    draft.extraTimeRequests.unshift(record);
    return draft;
  });
  addTrackedRequestId(requestId);
  addActivity(`New extra-time request ${requestId} submitted for ${busNumber}`);
  return record;
}

export async function fetchRequestStatus(requestId) {
  if (isApiMode()) {
    return requestJson(`/requests/${encodeURIComponent(requestId)}`);
  }
  await delay(150);
  const s = getState();
  return s.extraTimeRequests.find((r) => r.requestId === requestId) || null;
}

export async function updateExtraTimeStatus(requestId, status, staffNote = '') {
  if (isApiMode()) {
    return requestJson(`/requests/extra-time/${encodeURIComponent(requestId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, staff_note: staffNote }),
    });
  }
  await delay(320);
  const session = getSession();
  const actor = session ? `${session.name} (${session.staffId})` : 'Bus Staff';
  const now = new Date().toISOString();
  let updated = null;

  setState((draft) => {
    const req = draft.extraTimeRequests.find((r) => r.requestId === requestId);
    if (!req) return draft;
    req.status = status;
    req.decidedAt = now;
    req.decidedBy = actor;
    req.staffNote = staffNote.trim();
    req.history = req.history || [];
    req.history.push({
      status,
      time: now,
      note: staffNote.trim() || `Marked ${status} by ${actor}.`,
    });
    updated = structuredClone(req);
    return draft;
  });

  if (updated) {
    addActivity(`${actor} marked extra-time request ${requestId} as ${status}`);
  }
  return updated;
}

/* ---------- 6. Emergency Reports ---------- */
export async function submitEmergencyReport(payload) {
  const deviceId = getOrCreateDeviceId();
  if (isApiMode()) {
    return requestJson('/emergencies', {
      method: 'POST',
      body: JSON.stringify({ ...payload, device_id: deviceId }),
    });
  }
  await delay(500);
  const requestId = generateId('EMG');
  const now = new Date().toISOString();
  const record = {
    requestId,
    deviceId,
    busNumber: normalizeBusNumber(payload.busNumber),
    category: payload.category,
    description: String(payload.description || '').trim(),
    passengerRef: String(payload.passengerRef || '').trim().toUpperCase(),
    passengerName: String(payload.passengerName || '').trim(),
    status: 'Pending',
    submittedAt: now,
    handledAt: null,
    handledBy: null,
    staffNote: '',
  };
  setState((draft) => {
    draft.emergencyReports.unshift(record);
    return draft;
  });
  addActivity(`Emergency report ${requestId} submitted on ${record.busNumber}`);
  return record;
}

export async function updateEmergencyStatus(requestId, status, staffNote = '') {
  if (isApiMode()) {
    return requestJson(`/emergencies/${encodeURIComponent(requestId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, staff_note: staffNote }),
    });
  }
  await delay(300);
  const session = getSession();
  const actor = session ? `${session.name} (${session.staffId})` : 'Bus Staff';
  const now = new Date().toISOString();
  let updated = null;
  setState((draft) => {
    const item = draft.emergencyReports.find((r) => r.requestId === requestId);
    if (!item) return draft;
    item.status = status;
    item.handledAt = now;
    item.handledBy = actor;
    if (staffNote) item.staffNote = staffNote.trim();
    updated = structuredClone(item);
    return draft;
  });
  if (updated) {
    addActivity(`${actor} marked emergency report ${requestId} as ${status}`);
  }
  return updated;
}

/* ---------- 7. Contact Form & Admin Contact Message Management ---------- */
export async function submitContactMessage(payload) {
  if (isApiMode()) {
    return requestJson('/contact', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  await delay(350);
  const entry = {
    id: generateId('MSG'),
    ...payload,
    status: 'Unread',
    submittedAt: new Date().toISOString(),
  };
  setState((draft) => {
    draft.contactMessages = draft.contactMessages || [];
    draft.contactMessages.unshift(entry);
    return draft;
  });
  addActivity(`New contact message ${entry.id} received from ${entry.name}`);
  return entry;
}

export function adminUpdateContactMessageStatus(msgId, status) {
  setState((draft) => {
    const msg = (draft.contactMessages || []).find((m) => m.id === msgId);
    if (!msg) return draft;
    msg.status = status;
    draft.activities.unshift({
      id: generateId('ACT'),
      text: `Marked contact message ${msgId} as ${status}`,
      time: new Date().toISOString(),
    });
    return draft;
  });
}

export function adminDeleteContactMessage(msgId) {
  setState((draft) => {
    draft.contactMessages = (draft.contactMessages || []).filter((m) => m.id !== msgId);
    draft.activities.unshift({
      id: generateId('ACT'),
      text: `Deleted contact message ${msgId}`,
      time: new Date().toISOString(),
    });
    return draft;
  });
}

/* ---------- 7b. Ticket Machine & Private Passenger List Verification Sync ---------- */
function reverifyMatchingRequests(draft, busNumber, refId, sourceLabel) {
  const code = normalizeBusNumber(busNumber);
  const ref = String(refId || '').trim().toUpperCase();
  const now = new Date().toISOString();
  let matched = 0;

  (draft.extraTimeRequests || []).forEach((req) => {
    if (
      normalizeBusNumber(req.busNumber) === code &&
      String(req.passengerRef || '').trim().toUpperCase() === ref &&
      req.verificationStatus !== 'Verified'
    ) {
      req.verificationStatus = 'Verified';
      req.verificationSource = sourceLabel;
      req.history = req.history || [];
      req.history.push({
        status: req.status,
        time: now,
        note: `Automatically verified via ${sourceLabel}.`,
      });
      matched += 1;
    }
  });

  return matched;
}

export async function staffIssueGovtTicket({ busNumber, ticketId, passengerName }) {
  const code = normalizeBusNumber(busNumber);
  const id = String(ticketId || '').trim().toUpperCase();
  const name = String(passengerName || '').trim();
  if (!code || !id || !name) {
    throw new Error('Bus number, ticket ID, and passenger name are required.');
  }
  if (isApiMode()) {
    return requestJson('/staff/tickets', {
      method: 'POST',
      body: JSON.stringify({ bus_number: code, ticket_id: id, passenger_name: name }),
    });
  }
  await delay(250);
  const now = new Date().toISOString();
  let verifiedCount = 0;
  setState((draft) => {
    draft.govtTicketFeed = draft.govtTicketFeed || [];
    const exists = draft.govtTicketFeed.some(
      (t) => normalizeBusNumber(t.busNumber) === code && String(t.ticketId).toUpperCase() === id
    );
    if (exists) {
      throw new Error(`Ticket ID ${id} already exists for bus ${code}.`);
    }
    draft.govtTicketFeed.unshift({
      busNumber: code,
      ticketId: id,
      passengerName: name,
      issuedAt: now,
    });
    verifiedCount = reverifyMatchingRequests(draft, code, id, 'Conductor ticket machine (demo record)');
    draft.activities.unshift({
      id: generateId('ACT'),
      text: `Ticket ${id} issued on ${code} via ticket machine${verifiedCount ? ` (auto-verified ${verifiedCount} request)` : ''}`,
      time: now,
    });
    return draft;
  });
  return { busNumber: code, ticketId: id, passengerName: name, issuedAt: now, verifiedCount };
}

export async function staffAddPrivateBooking({ busNumber, referenceId, passengerName }) {
  const code = normalizeBusNumber(busNumber);
  const ref = String(referenceId || '').trim().toUpperCase();
  const name = String(passengerName || '').trim();
  if (!code || !ref || !name) {
    throw new Error('Bus number, booking reference, and passenger name are required.');
  }
  if (isApiMode()) {
    return requestJson('/staff/bookings', {
      method: 'POST',
      body: JSON.stringify({ bus_number: code, reference_id: ref, passenger_name: name }),
    });
  }
  await delay(250);
  const now = new Date().toISOString();
  let verifiedCount = 0;
  setState((draft) => {
    draft.privateBookings = draft.privateBookings || [];
    const exists = draft.privateBookings.some(
      (b) => normalizeBusNumber(b.busNumber) === code && String(b.referenceId).toUpperCase() === ref
    );
    if (exists) {
      throw new Error(`Booking reference ${ref} already exists for bus ${code}.`);
    }
    draft.privateBookings.unshift({
      busNumber: code,
      referenceId: ref,
      passengerName: name,
      addedAt: now,
    });
    verifiedCount = reverifyMatchingRequests(draft, code, ref, 'Private booking list (demo record)');
    draft.activities.unshift({
      id: generateId('ACT'),
      text: `Private booking ${ref} added to ${code}${verifiedCount ? ` (auto-verified ${verifiedCount} request)` : ''}`,
      time: now,
    });
    return draft;
  });
  return { busNumber: code, referenceId: ref, passengerName: name, addedAt: now, verifiedCount };
}

/* ---------- 7c. Admin Authentication (Demo mode — NO hardcoded passwords stored or exposed) ---------- */
export async function loginAdmin(adminId, password) {
  const id = String(adminId || '').trim().toUpperCase();
  const pw = String(password || '');
  if (!id || !pw) {
    throw new Error('Admin ID and password are required.');
  }
  if (isApiMode()) {
    const res = await requestJson('/auth/admin/login', {
      method: 'POST',
      body: JSON.stringify({ admin_id: id, password: pw }),
    });
    saveAdminSession(res.admin);
    return res.admin;
  }
  await delay(380);
  if (id.length < 3 || pw.length < 6) {
    throw new Error('Invalid Admin ID or password. Password must be at least 6 characters.');
  }
  const session = {
    adminId: id,
    name: 'Fleet Administrator',
    role: 'Admin',
    loginAt: new Date().toISOString(),
  };
  saveAdminSession(session);
  return session;
}

/* ---------- 8. Staff Authentication (Demo mode — NO hardcoded passwords stored or exposed) ---------- */
export async function loginStaff(staffId, password) {
  const id = String(staffId || '').trim().toUpperCase();
  const pw = String(password || '');
  if (!id || !pw) {
    throw new Error('Staff ID and password are required.');
  }
  if (isApiMode()) {
    const res = await requestJson('/auth/staff/login', {
      method: 'POST',
      body: JSON.stringify({ staff_id: id, password: pw }),
    });
    saveSession(res.staff);
    return res.staff;
  }
  await delay(420);
  const s = getState();
  const driver = s.drivers.find((d) => d.id.toUpperCase() === id);
  const conductor = s.conductors.find((c) => c.id.toUpperCase() === id);
  const person = driver || conductor;

  if (!person) {
    throw new Error('Invalid Staff ID or password. Please verify your assigned ID with your administrator.');
  }
  if (person.status !== 'Active') {
    throw new Error('This staff account is currently inactive. Contact your fleet administrator.');
  }
  const verifier = getStaffAuthVerifier(person.id);
  if (verifier) {
    // Password was updated: reject the old password and accept ONLY the new password
    const attemptHash = await computeSaltedHash(pw, verifier.salt);
    if (attemptHash !== verifier.hash) {
      throw new Error('Invalid Staff ID or password. Please use your updated password.');
    }
  } else if (pw.length < 4) {
    throw new Error('Invalid Staff ID or password.');
  }

  const session = {
    staffId: person.id,
    name: person.fullName,
    role: driver ? 'Driver' : 'Conductor',
    email: person.email,
    phone: person.phone,
    assignedBusNumber: person.assignedBusNumber || '',
    loginAt: new Date().toISOString(),
  };
  saveSession(session);
  return session;
}

export async function updateStaffProfile(updates) {
  if (isApiMode()) {
    return requestJson('/staff/profile', {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  }
  await delay(280);
  const session = getSession();
  if (!session) throw new Error('Not signed in.');
  const updatedSession = {
    ...session,
    name: updates.name?.trim() || session.name,
    email: updates.email?.trim() || session.email,
    phone: updates.phone?.trim() || session.phone,
  };
  setState((draft) => {
    assertUniqueStaffContact(draft, {
      email: updatedSession.email,
      phone: updatedSession.phone,
      excludeId: session.staffId,
    });
    const targetList = session.role === 'Driver' ? draft.drivers : draft.conductors;
    const item = targetList.find((x) => x.id === session.staffId);
    if (item) {
      item.fullName = updatedSession.name;
      item.email = updatedSession.email;
      item.phone = updatedSession.phone;
    }
    return draft;
  });
  saveSession(updatedSession);
  return updatedSession;
}

export async function changeStaffPassword(currentPassword, newPassword) {
  if (isApiMode()) {
    return requestJson('/staff/password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
  }
  await delay(300);
  const session = getSession();
  if (!session) throw new Error('Not signed in.');
  if (!currentPassword || !newPassword || newPassword.length < 8) {
    throw new Error('New password must be at least 8 characters long.');
  }
  if (newPassword === currentPassword) {
    throw new Error('New password must be different from your current password.');
  }
  const existing = getStaffAuthVerifier(session.staffId);
  if (existing) {
    const curHash = await computeSaltedHash(currentPassword, existing.salt);
    if (curHash !== existing.hash) {
      throw new Error('Current password is incorrect.');
    }
  }
  const salt = generateSalt();
  const hash = await computeSaltedHash(newPassword, salt);
  saveStaffAuthVerifier(session.staffId, { salt, hash });
  addActivity(`Staff ${session.staffId} updated their account password`);
  return {
    ok: true,
    message: 'Password updated. Only your new password can be used to sign in.',
  };
}

/* ---------- 9. Admin CRUD Operations (Buses, Drivers, Conductors, Routes, QR, Assignments) ---------- */
export function adminSaveBus(busData, existingId = null) {
  const num = normalizeBusNumber(busData.busNumber);
  if (!num) throw new Error('Bus number is required.');
  setState((draft) => {
    const conflict = draft.buses.find(
      (b) => normalizeBusNumber(b.busNumber) === num && b.id !== existingId
    );
    if (conflict) throw new Error(`Bus number ${num} already exists.`);

    // Prevent overlapping the same driver or conductor onto two buses
    if (busData.driverId) {
      const otherBus = draft.buses.find(
        (b) => b.driverId === busData.driverId && b.id !== existingId
      );
      if (otherBus) {
        throw new Error(`Driver ${busData.driverId} is already assigned to bus ${otherBus.busNumber}. Unassign them first to avoid overlapping.`);
      }
    }
    if (busData.conductorId) {
      const otherBus = draft.buses.find(
        (b) => b.conductorId === busData.conductorId && b.id !== existingId
      );
      if (otherBus) {
        throw new Error(`Conductor ${busData.conductorId} is already assigned to bus ${otherBus.busNumber}. Unassign them first to avoid overlapping.`);
      }
    }

    let prevDriverId = '';
    let prevConductorId = '';

    if (existingId) {
      const idx = draft.buses.findIndex((b) => b.id === existingId);
      if (idx === -1) throw new Error('Bus record not found.');
      prevDriverId = draft.buses[idx].driverId || '';
      prevConductorId = draft.buses[idx].conductorId || '';
      draft.buses[idx] = {
        ...draft.buses[idx],
        ...busData,
        busNumber: num,
        displayCode: busData.displayCode?.trim() || draft.buses[idx].displayCode || num,
      };
      draft.activities.unshift({ id: generateId('ACT'), text: `Updated bus ${num} (${busData.type})`, time: new Date().toISOString() });
    } else {
      draft.buses.unshift({
        id: `bus-${Date.now()}`,
        busNumber: num,
        displayCode: busData.displayCode?.trim() || num,
        type: busData.type || 'Government',
        origin: busData.origin.trim(),
        destination: busData.destination.trim(),
        departureTime: busData.departureTime || '08:00',
        tripStatus: busData.tripStatus || 'On Time',
        activeTripCode: `TRP-${num.slice(-4)}`,
        routeId: busData.routeId || '',
        driverId: busData.driverId || '',
        conductorId: busData.conductorId || '',
        active: Boolean(busData.active),
        qrActive: true,
        location: {
          status: 'unavailable',
          lat: null,
          lng: null,
          currentLabel: 'No live GPS source connected',
          lastUpdated: null,
          nextStopDistanceKm: null,
          nextStopEtaMin: null,
        },
        destinationProgress:
          busData.type === 'Private'
            ? {
                totalDistanceKm: Number(busData.totalDistanceKm) || 120,
                remainingDistanceKm: Number(busData.totalDistanceKm) || 120,
                eta: 'Pending GPS',
                breakLocation: busData.breakLocation?.trim() || 'Not configured',
                breakDistanceKm: null,
                breakEtaMin: null,
              }
            : null,
      });
      draft.activities.unshift({ id: generateId('ACT'), text: `Added new ${busData.type.toLowerCase()} bus ${num}`, time: new Date().toISOString() });
    }

    // Clear previous driver/conductor if replaced or removed
    if (prevDriverId && prevDriverId !== busData.driverId) {
      const oldD = draft.drivers.find((x) => x.id === prevDriverId);
      if (oldD && normalizeBusNumber(oldD.assignedBusNumber) === num) oldD.assignedBusNumber = '';
    }
    if (prevConductorId && prevConductorId !== busData.conductorId) {
      const oldC = draft.conductors.find((x) => x.id === prevConductorId);
      if (oldC && normalizeBusNumber(oldC.assignedBusNumber) === num) oldC.assignedBusNumber = '';
    }

    // Mirror assignedBusNumber on selected driver/conductor
    if (busData.driverId) {
      const d = draft.drivers.find((x) => x.id === busData.driverId);
      if (d) d.assignedBusNumber = num;
    }
    if (busData.conductorId) {
      const c = draft.conductors.find((x) => x.id === busData.conductorId);
      if (c) c.assignedBusNumber = num;
    }
    return draft;
  });
}

export function adminDeleteBus(busId) {
  setState((draft) => {
    const bus = draft.buses.find((b) => b.id === busId);
    draft.buses = draft.buses.filter((b) => b.id !== busId);
    if (bus) {
      const busNum = normalizeBusNumber(bus.busNumber);
      // Treat the deleted bus's driver and conductor as unassigned staff
      draft.drivers.forEach((d) => {
        if (d.id === bus.driverId || normalizeBusNumber(d.assignedBusNumber) === busNum) {
          d.assignedBusNumber = '';
        }
      });
      draft.conductors.forEach((c) => {
        if (c.id === bus.conductorId || normalizeBusNumber(c.assignedBusNumber) === busNum) {
          c.assignedBusNumber = '';
        }
      });
      draft.assignments = (draft.assignments || []).filter(
        (a) => normalizeBusNumber(a.busNumber) !== busNum
      );
      draft.activities.unshift({
        id: generateId('ACT'),
        text: `Removed bus ${bus.busNumber}; assigned driver and conductor marked unassigned`,
        time: new Date().toISOString(),
      });
    }
    return draft;
  });
}

export function adminToggleBusActive(busId) {
  setState((draft) => {
    const bus = draft.buses.find((b) => b.id === busId);
    if (!bus) return draft;
    bus.active = !bus.active;
    draft.activities.unshift({
      id: generateId('ACT'),
      text: `${bus.active ? 'Activated' : 'Deactivated'} bus ${bus.busNumber}`,
      time: new Date().toISOString(),
    });
    return draft;
  });
}

export function adminSaveDriver(driverData, existingId = null) {
  const id = String(driverData.id || '').trim().toUpperCase();
  if (!id) throw new Error('Driver ID is required.');
  setState((draft) => {
    if (!existingId && draft.drivers.some((d) => d.id.toUpperCase() === id)) {
      throw new Error(`Driver ID ${id} already exists.`);
    }
    // Cross-table rule: drivers and conductors cannot share the same ID, email, or phone
    if (draft.conductors.some((c) => c.id.toUpperCase() === id)) {
      throw new Error(`ID ${id} is already used by a conductor. Drivers and conductors cannot have the same ID.`);
    }
    assertUniqueStaffContact(draft, {
      email: driverData.email,
      phone: driverData.phone,
      excludeId: existingId,
    });

    const targetBusNum = normalizeBusNumber(driverData.assignedBusNumber);
    if (targetBusNum) {
      const targetBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
      if (targetBus && targetBus.driverId && targetBus.driverId !== (existingId || id)) {
        throw new Error(`Bus ${targetBus.busNumber} already has driver ${targetBus.driverId} assigned. Avoid overlapping two drivers on one bus.`);
      }
    }

    if (existingId) {
      const idx = draft.drivers.findIndex((d) => d.id === existingId);
      if (idx === -1) throw new Error('Driver not found.');
      const prevBusNum = normalizeBusNumber(draft.drivers[idx].assignedBusNumber);
      if (prevBusNum && prevBusNum !== targetBusNum) {
        const oldBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === prevBusNum);
        if (oldBus && oldBus.driverId === existingId) oldBus.driverId = '';
      }
      draft.drivers[idx] = { ...draft.drivers[idx], ...driverData, assignedBusNumber: targetBusNum, id: existingId };
      draft.activities.unshift({ id: generateId('ACT'), text: `Updated driver ${driverData.fullName} (${existingId})`, time: new Date().toISOString() });
    } else {
      draft.drivers.unshift({
        id,
        fullName: driverData.fullName.trim(),
        phone: driverData.phone.trim(),
        email: driverData.email.trim(),
        licenceStatus: driverData.licenceStatus || 'Pending',
        assignedBusNumber: targetBusNum,
        status: driverData.status || 'Active',
      });
      draft.activities.unshift({ id: generateId('ACT'), text: `Added driver ${driverData.fullName} (${id})`, time: new Date().toISOString() });
    }
    if (targetBusNum) {
      const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
      if (bus) bus.driverId = existingId || id;
    }
    return draft;
  });
}

export function adminDeleteDriver(driverId) {
  setState((draft) => {
    const target = draft.drivers.find((d) => d.id === driverId);
    draft.drivers = draft.drivers.filter((d) => d.id !== driverId);
    draft.buses.forEach((b) => {
      if (b.driverId === driverId) b.driverId = '';
    });
    if (target) {
      draft.activities.unshift({ id: generateId('ACT'), text: `Deleted driver ${target.fullName} (${driverId})`, time: new Date().toISOString() });
    }
    return draft;
  });
}

export function adminSaveConductor(condData, existingId = null) {
  const id = String(condData.id || '').trim().toUpperCase();
  if (!id) throw new Error('Conductor ID is required.');
  setState((draft) => {
    if (!existingId && draft.conductors.some((c) => c.id.toUpperCase() === id)) {
      throw new Error(`Conductor ID ${id} already exists.`);
    }
    // Cross-table rule: drivers and conductors cannot share the same ID, email, or phone
    if (draft.drivers.some((d) => d.id.toUpperCase() === id)) {
      throw new Error(`ID ${id} is already used by a driver. Drivers and conductors cannot have the same ID.`);
    }
    assertUniqueStaffContact(draft, {
      email: condData.email,
      phone: condData.phone,
      excludeId: existingId,
    });

    const targetBusNum = normalizeBusNumber(condData.assignedBusNumber);
    if (targetBusNum) {
      const targetBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
      if (targetBus && targetBus.conductorId && targetBus.conductorId !== (existingId || id)) {
        throw new Error(`Bus ${targetBus.busNumber} already has conductor ${targetBus.conductorId} assigned. Avoid overlapping two conductors on one bus.`);
      }
    }

    if (existingId) {
      const idx = draft.conductors.findIndex((c) => c.id === existingId);
      if (idx === -1) throw new Error('Conductor not found.');
      const prevBusNum = normalizeBusNumber(draft.conductors[idx].assignedBusNumber);
      if (prevBusNum && prevBusNum !== targetBusNum) {
        const oldBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === prevBusNum);
        if (oldBus && oldBus.conductorId === existingId) oldBus.conductorId = '';
      }
      draft.conductors[idx] = { ...draft.conductors[idx], ...condData, assignedBusNumber: targetBusNum, id: existingId };
      draft.activities.unshift({ id: generateId('ACT'), text: `Updated conductor ${condData.fullName} (${existingId})`, time: new Date().toISOString() });
    } else {
      draft.conductors.unshift({
        id,
        fullName: condData.fullName.trim(),
        phone: condData.phone.trim(),
        email: condData.email.trim(),
        assignedBusNumber: targetBusNum,
        status: condData.status || 'Active',
        verificationStatus: condData.verificationStatus || 'Verified',
      });
      draft.activities.unshift({ id: generateId('ACT'), text: `Added conductor ${condData.fullName} (${id})`, time: new Date().toISOString() });
    }
    if (targetBusNum) {
      const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
      if (bus) bus.conductorId = existingId || id;
    }
    return draft;
  });
}

export function adminDeleteConductor(condId) {
  setState((draft) => {
    const target = draft.conductors.find((c) => c.id === condId);
    draft.conductors = draft.conductors.filter((c) => c.id !== condId);
    draft.buses.forEach((b) => {
      if (b.conductorId === condId) b.conductorId = '';
    });
    if (target) {
      draft.activities.unshift({ id: generateId('ACT'), text: `Deleted conductor ${target.fullName} (${condId})`, time: new Date().toISOString() });
    }
    return draft;
  });
}

export function adminSaveRoute(routeData, existingId = null) {
  setState((draft) => {
    if (existingId) {
      const idx = draft.routes.findIndex((r) => r.id === existingId);
      if (idx === -1) throw new Error('Route not found.');
      draft.routes[idx] = { ...draft.routes[idx], ...routeData, id: existingId };
      draft.activities.unshift({ id: generateId('ACT'), text: `Updated route ${routeData.name}`, time: new Date().toISOString() });
    } else {
      draft.routes.unshift({
        id: `route-${Date.now()}`,
        name: routeData.name.trim(),
        origin: routeData.origin.trim(),
        destination: routeData.destination.trim(),
        distanceKm: Number(routeData.distanceKm) || 0,
        stops: routeData.stops || [],
      });
      draft.activities.unshift({ id: generateId('ACT'), text: `Created route ${routeData.name}`, time: new Date().toISOString() });
    }
    return draft;
  });
}

export function adminDeleteRoute(routeId) {
  setState((draft) => {
    const target = draft.routes.find((r) => r.id === routeId);
    draft.routes = draft.routes.filter((r) => r.id !== routeId);
    draft.buses.forEach((b) => {
      if (b.routeId === routeId) b.routeId = '';
    });
    if (target) {
      draft.activities.unshift({ id: generateId('ACT'), text: `Deleted route ${target.name}`, time: new Date().toISOString() });
    }
    return draft;
  });
}

export function adminToggleQr(busId, active) {
  setState((draft) => {
    const bus = draft.buses.find((b) => b.id === busId);
    if (!bus) return draft;
    bus.qrActive = typeof active === 'boolean' ? active : !bus.qrActive;
    draft.activities.unshift({
      id: generateId('ACT'),
      text: `${bus.qrActive ? 'Activated' : 'Deactivated'} QR code for ${bus.busNumber}`,
      time: new Date().toISOString(),
    });
    return draft;
  });
}

export function adminSaveAssignment(assignmentData, existingId = null) {
  const s = getState();
  const busNumber = normalizeBusNumber(assignmentData.busNumber);
  const startDate = assignmentData.startDate || todayISO();
  const endDate = assignmentData.endDate || startDate;

  if (endDate < startDate) {
    throw new Error('End date cannot be earlier than start date.');
  }

  // Conflict prevention across overlapping dates for driver, conductor, or bus
  const overlap = s.assignments.find((a) => {
    if (a.id === existingId) return false;
    const datesOverlap = a.startDate <= endDate && a.endDate >= startDate;
    if (!datesOverlap) return false;
    if (assignmentData.driverId && a.driverId === assignmentData.driverId) return true;
    if (assignmentData.conductorId && a.conductorId === assignmentData.conductorId) return true;
    if (normalizeBusNumber(a.busNumber) === busNumber) return true;
    return false;
  });

  if (overlap) {
    if (normalizeBusNumber(overlap.busNumber) === busNumber) {
      throw new Error(`Conflict: Bus ${busNumber} already has an active assignment from ${overlap.startDate} to ${overlap.endDate}.`);
    }
    if (overlap.driverId === assignmentData.driverId) {
      throw new Error(`Conflict: Driver ${assignmentData.driverId} is already assigned to ${overlap.busNumber} during those dates.`);
    }
    throw new Error(`Conflict: Conductor ${assignmentData.conductorId} is already assigned to ${overlap.busNumber} during those dates.`);
  }

  setState((draft) => {
    const payload = {
      id: existingId || generateId('ASN'),
      busNumber,
      driverId: assignmentData.driverId,
      conductorId: assignmentData.conductorId,
      startDate,
      endDate,
      notes: (assignmentData.notes || '').trim(),
    };
    if (existingId) {
      const idx = draft.assignments.findIndex((a) => a.id === existingId);
      if (idx !== -1) draft.assignments[idx] = payload;
    } else {
      draft.assignments.unshift(payload);
    }

    const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === busNumber);
    if (bus) {
      bus.driverId = payload.driverId;
      bus.conductorId = payload.conductorId;
    }
    const driver = draft.drivers.find((d) => d.id === payload.driverId);
    if (driver) driver.assignedBusNumber = busNumber;
    const cond = draft.conductors.find((c) => c.id === payload.conductorId);
    if (cond) cond.assignedBusNumber = busNumber;

    draft.activities.unshift({
      id: generateId('ACT'),
      text: `${existingId ? 'Updated' : 'Created'} staff assignment for ${busNumber} (${startDate})`,
      time: new Date().toISOString(),
    });
    return draft;
  });
}

export function adminDeleteAssignment(assignmentId) {
  setState((draft) => {
    draft.assignments = draft.assignments.filter((a) => a.id !== assignmentId);
    draft.activities.unshift({ id: generateId('ACT'), text: `Removed assignment ${assignmentId}`, time: new Date().toISOString() });
    return draft;
  });
}
