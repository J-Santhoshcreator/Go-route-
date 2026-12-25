import http from 'http';
import path from 'path';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import {
  attachOptionalSession,
  hashPasswordScrypt,
  requireAdmin,
  requireStaffOrAdmin,
  signSessionToken,
  timingSafeStringMatch,
  verifyFirebaseIdToken,
  verifyPasswordScrypt,
  type AuthedRequest,
} from './server/auth.js';
import {
  getDb,
  haversineKm,
  maskPhone,
  mutateDb,
  normalizeBusNumber,
  type BusRecord,
  type DatabaseSchema,
} from './server/storage.js';

const PORT = Number(process.env.PORT) || 3000;
const BOOTSTRAPPED_ADMIN_EMAIL = 'suyambusanthosh02@gmail.com';

function genId(prefix: string): string {
  const now = new Date();
  const y = String(now.getFullYear()).slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${y}${m}${d}-${rand}`;
}

function normalizeEmail(email: unknown): string {
  return String(email || '').trim().toLowerCase();
}

function normalizePhoneDigits(phone: unknown): string {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function assertUniqueStaffContact(
  draft: DatabaseSchema,
  { email, phone, excludeId = null }: { email?: string; phone?: string; excludeId?: string | null }
): void {
  const normEmail = normalizeEmail(email);
  const normPhone = normalizePhoneDigits(phone);
  const allStaff = [...draft.drivers, ...draft.conductors];

  if (normEmail) {
    const emailOwner = allStaff.find(
      (s) => s.id !== excludeId && normalizeEmail(s.email) === normEmail
    );
    if (emailOwner) {
      throw new Error(
        `Email "${String(email).trim()}" is already registered to ${emailOwner.fullName} (${emailOwner.id}).`
      );
    }
  }
  if (normPhone) {
    const phoneOwner = allStaff.find(
      (s) => s.id !== excludeId && normalizePhoneDigits(s.phone) === normPhone
    );
    if (phoneOwner) {
      throw new Error(
        `Phone number "${String(phone).trim()}" is already registered to ${phoneOwner.fullName} (${phoneOwner.id}).`
      );
    }
  }
}

function enrichPublicBus(bus: BusRecord, db: DatabaseSchema) {
  const route = db.routes.find((r) => r.id === bus.routeId) || null;
  const driver = db.drivers.find((d) => d.id === bus.driverId) || null;
  const conductor = db.conductors.find((c) => c.id === bus.conductorId) || null;

  return {
    ...bus,
    route,
    driver: driver
      ? {
          id: driver.id,
          fullName: driver.fullName,
          phone: maskPhone(driver.phone),
          licenceStatus: driver.licenceStatus,
          status: driver.status,
        }
      : null,
    conductor: conductor
      ? {
          id: conductor.id,
          fullName: conductor.fullName,
          phone: maskPhone(conductor.phone),
          verificationStatus: conductor.verificationStatus,
          status: conductor.status,
        }
      : null,
  };
}

function verifyPassengerRefInDb(db: DatabaseSchema, busNumber: string, passengerRef: string) {
  const code = normalizeBusNumber(busNumber);
  const ref = String(passengerRef || '').trim().toUpperCase();
  const bus = db.buses.find((b) => normalizeBusNumber(b.busNumber) === code);
  if (!bus || !ref) {
    return { status: 'Pending', source: 'Awaiting verification' };
  }
  if (bus.type === 'Private') {
    const match = db.privateBookings.find(
      (b) => normalizeBusNumber(b.busNumber) === code && b.referenceId.toUpperCase() === ref
    );
    return match
      ? { status: 'Verified', source: 'Private booking list (verified)' }
      : { status: 'Not Verified', source: 'Not found in private booking list' };
  }
  const ticketMatch = db.govtTicketFeed.find(
    (t) => normalizeBusNumber(t.busNumber) === code && t.ticketId.toUpperCase() === ref
  );
  return ticketMatch
    ? { status: 'Verified', source: 'Conductor ticket machine (verified)' }
    : { status: 'Pending', source: 'Awaiting conductor ticket machine sync' };
}

function reverifyMatchingRequests(
  draft: DatabaseSchema,
  busNumber: string,
  refId: string,
  sourceLabel: string
) {
  const code = normalizeBusNumber(busNumber);
  const ref = String(refId || '').trim().toUpperCase();
  const now = new Date().toISOString();
  const updatedRequests: DatabaseSchema['extraTimeRequests'] = [];

  draft.extraTimeRequests.forEach((req) => {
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
      updatedRequests.push(req);
    }
  });
  return updatedRequests;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '512kb' }));

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: { origin: false },
  });

  io.on('connection', (socket) => {
    socket.join('public:fleet');

    socket.on('join:bus', (busNumber: unknown) => {
      const code = normalizeBusNumber(busNumber);
      if (code) socket.join(`bus:${code}`);
    });

    socket.on('leave:bus', (busNumber: unknown) => {
      const code = normalizeBusNumber(busNumber);
      if (code) socket.leave(`bus:${code}`);
    });

    socket.on('join:staff', () => {
      socket.join('staff:portal');
    });

    socket.on('join:admin', () => {
      socket.join('admin:portal');
    });
  });

  const emitPublicFleet = () => {
    const db = getDb();
    io.to('public:fleet').emit('fleet:updated', {
      buses: db.buses.map((b) => enrichPublicBus(b, db)),
      routes: db.routes,
    });
  };

  /* ---------- Health ---------- */
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'goroute-backend', timestamp: new Date().toISOString() });
  });

  /* ---------- Public Fleet & Bus Lookup ---------- */
  app.get('/api/state/public', attachOptionalSession, (req: AuthedRequest, res) => {
    const db = getDb();
    const deviceId = String(req.headers['x-device-id'] || '').trim();
    const isStaff = Boolean(req.session && ['Admin', 'Driver', 'Conductor'].includes(req.session.role));

    const extraTimeRequests = isStaff
      ? db.extraTimeRequests
      : deviceId
        ? db.extraTimeRequests.filter((r) => r.deviceId === deviceId)
        : [];

    res.json({
      buses: db.buses.map((b) => enrichPublicBus(b, db)),
      routes: db.routes,
      extraTimeRequests,
    });
  });

  app.get('/api/buses/:busNumber', (req, res) => {
    const code = normalizeBusNumber(req.params.busNumber);
    if (!code) {
      res.status(400).json({ message: 'Please enter a valid bus number.' });
      return;
    }
    const db = getDb();
    const bus = db.buses.find(
      (b) => normalizeBusNumber(b.busNumber) === code || normalizeBusNumber(b.displayCode) === code
    );
    if (!bus) {
      res.status(404).json({ message: `No bus found matching "${code}".` });
      return;
    }
    res.json(enrichPublicBus(bus, db));
  });

  app.get('/api/routes/:routeId', (req, res) => {
    const db = getDb();
    const route = db.routes.find((r) => r.id === req.params.routeId);
    if (!route) {
      res.status(404).json({ message: 'Route not found.' });
      return;
    }
    res.json(route);
  });

  app.get('/api/buses/:busNumber/location', (req, res) => {
    const code = normalizeBusNumber(req.params.busNumber);
    const db = getDb();
    const bus = db.buses.find(
      (b) => normalizeBusNumber(b.busNumber) === code || normalizeBusNumber(b.displayCode) === code
    );
    if (!bus) {
      res.status(404).json({ message: 'Bus not found.' });
      return;
    }
    const loc = structuredClone(bus.location);
    if (loc.status === 'live' && loc.lastUpdated) {
      const ageMs = Date.now() - new Date(loc.lastUpdated).getTime();
      if (ageMs > 10 * 60 * 1000) {
        loc.status = 'stale';
      }
    }
    res.json(loc);
  });

  /* ---------- Live GPS Broadcast (Browser Geolocation API -> Staff/Driver Device) ---------- */
  app.post('/api/buses/:busNumber/location', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const code = normalizeBusNumber(req.params.busNumber);
    const lat = Number(req.body?.lat);
    const lng = Number(req.body?.lng);
    const accuracy = req.body?.accuracy != null ? Number(req.body.accuracy) : null;
    const currentLabel = String(req.body?.currentLabel || '').trim().slice(0, 180);

    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      res.status(400).json({ message: 'Valid latitude and longitude coordinates are required.' });
      return;
    }

    try {
      const now = new Date().toISOString();
      const result = mutateDb((draft) => {
        const bus = draft.buses.find(
          (b) => normalizeBusNumber(b.busNumber) === code || normalizeBusNumber(b.displayCode) === code
        );
        if (!bus) {
          throw new Error(`Bus "${code}" not found.`);
        }

        const route = draft.routes.find((r) => r.id === bus.routeId);
        let nextStopDist: number | null = null;
        let nextStopEta: number | null = null;
        let label = currentLabel;

        if (route && route.stops.length > 0) {
          const targetStop =
            route.stops.find((st) => st.state === 'current' || st.state === 'upcoming') ||
            route.stops[route.stops.length - 1];
          if (typeof targetStop.lat === 'number' && typeof targetStop.lng === 'number') {
            const km = haversineKm(lat, lng, targetStop.lat, targetStop.lng);
            nextStopDist = Math.round(km * 10) / 10;
            nextStopEta = Math.max(1, Math.round((km / 28) * 60));
            if (!label) {
              label = `GPS active (${nextStopDist} km to ${targetStop.name})`;
            }
          }
          const finalStop = route.stops[route.stops.length - 1];
          if (
            bus.type === 'Private' &&
            bus.destinationProgress &&
            typeof finalStop?.lat === 'number' &&
            typeof finalStop?.lng === 'number'
          ) {
            const remKm = Math.round(haversineKm(lat, lng, finalStop.lat, finalStop.lng));
            bus.destinationProgress.remainingDistanceKm = remKm;
            const etaDate = new Date(Date.now() + Math.max(5, Math.round((remKm / 48) * 60)) * 60000);
            bus.destinationProgress.eta = etaDate.toTimeString().slice(0, 5);
          }
        }

        bus.location = {
          status: 'live',
          lat,
          lng,
          accuracy,
          currentLabel: label || `Live GPS (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
          lastUpdated: now,
          nextStopDistanceKm: nextStopDist,
          nextStopEtaMin: nextStopEta,
        };

        draft.locationRecords.unshift({
          id: genId('LOC'),
          busNumber: bus.busNumber,
          lat,
          lng,
          accuracy,
          reportedBy: req.session?.sub || 'Staff',
          timestamp: now,
        });
        draft.locationRecords = draft.locationRecords.slice(0, 200);

        draft.activities.unshift({
          id: genId('ACT'),
          text: `Live GPS ping received for ${bus.busNumber} by ${req.session?.name || req.session?.sub}`,
          time: now,
        });
        draft.activities = draft.activities.slice(0, 40);

        return { busNumber: bus.busNumber, location: bus.location, destinationProgress: bus.destinationProgress };
      });

      io.to(`bus:${result.busNumber}`).to('public:fleet').to('staff:portal').emit('bus:location', result);
      res.json(result.location);
    } catch (err) {
      res.status(404).json({ message: err instanceof Error ? err.message : 'Unable to update location.' });
    }
  });

  /* ---------- Passenger Verification & Requests ---------- */
  app.post('/api/verify/passenger', (req, res) => {
    const busNumber = normalizeBusNumber(req.body?.bus_number || req.body?.busNumber);
    const passengerRef = String(req.body?.passenger_ref || req.body?.passengerRef || '').trim().toUpperCase();
    res.json(verifyPassengerRefInDb(getDb(), busNumber, passengerRef));
  });

  app.get('/api/requests/extra-time', attachOptionalSession, (req: AuthedRequest, res) => {
    const db = getDb();
    const isStaff = Boolean(req.session && ['Admin', 'Driver', 'Conductor'].includes(req.session.role));
    if (isStaff) {
      res.json(db.extraTimeRequests);
      return;
    }
    const deviceId = String(req.headers['x-device-id'] || '').trim();
    const busFilter = req.query.busNumber ? normalizeBusNumber(req.query.busNumber) : '';
    const list = db.extraTimeRequests.filter(
      (r) => r.deviceId === deviceId && (!busFilter || normalizeBusNumber(r.busNumber) === busFilter)
    );
    res.json(list);
  });

  app.post('/api/requests/extra-time', (req, res) => {
    const busNumber = normalizeBusNumber(req.body?.busNumber || req.body?.bus_number);
    const passengerName = String(req.body?.passengerName || '').trim().slice(0, 120);
    const passengerRef = String(req.body?.passengerRef || '').trim().toUpperCase().slice(0, 64);
    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    const minutesRequested = Math.min(60, Math.max(1, Number(req.body?.minutesRequested) || 5));
    const deviceId = String(req.body?.device_id || req.headers['x-device-id'] || 'DEV-WEB').trim().slice(0, 128);
    const tripCode = String(req.body?.tripCode || 'Scheduled Trip').trim().slice(0, 40);

    if (!busNumber || passengerName.length < 2 || passengerRef.length < 3 || reason.length < 5) {
      res.status(400).json({ message: 'Valid bus number, passenger name, reference, and reason are required.' });
      return;
    }

    const db = getDb();
    const busExists = db.buses.some((b) => normalizeBusNumber(b.busNumber) === busNumber);
    if (!busExists) {
      res.status(404).json({ message: `Bus ${busNumber} was not found.` });
      return;
    }

    const verification = verifyPassengerRefInDb(db, busNumber, passengerRef);
    const now = new Date().toISOString();
    const requestId = genId('REQ');

    const record = mutateDb((draft) => {
      const rec = {
        requestId,
        deviceId,
        passengerRef,
        passengerName,
        busNumber,
        tripCode,
        reason,
        minutesRequested,
        status: 'Pending' as const,
        verificationStatus: verification.status,
        verificationSource: verification.source,
        submittedAt: now,
        decidedAt: null,
        decidedBy: null,
        staffNote: '',
        history: [{ status: 'Pending', time: now, note: 'Request submitted by passenger.' }],
      };
      draft.extraTimeRequests.unshift(rec);
      draft.activities.unshift({
        id: genId('ACT'),
        text: `New extra-time request ${requestId} submitted for ${busNumber}`,
        time: now,
      });
      draft.activities = draft.activities.slice(0, 40);
      return rec;
    });

    io.to('staff:portal').to(`bus:${busNumber}`).emit('request:created', record);
    res.status(201).json(record);
  });

  app.get('/api/requests/:requestId', (req, res) => {
    const id = String(req.params.requestId || '').trim().toUpperCase();
    const db = getDb();
    const match = db.extraTimeRequests.find((r) => r.requestId.toUpperCase() === id);
    if (!match) {
      res.status(404).json({ message: `Request ${id} not found.` });
      return;
    }
    res.json(match);
  });

  app.patch('/api/requests/extra-time/:requestId/status', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const id = String(req.params.requestId || '').trim();
    const status = String(req.body?.status || '').trim();
    const staffNote = String(req.body?.staff_note ?? req.body?.staffNote ?? '').trim().slice(0, 500);

    if (!['Acknowledged', 'Approved', 'Declined'].includes(status)) {
      res.status(400).json({ message: 'Invalid status value.' });
      return;
    }

    const actor = req.session ? `${req.session.name} (${req.session.sub})` : 'Bus Staff';
    const now = new Date().toISOString();

    const updated = mutateDb((draft) => {
      const target = draft.extraTimeRequests.find((r) => r.requestId === id);
      if (!target) return null;
      target.status = status as 'Acknowledged' | 'Approved' | 'Declined';
      target.decidedAt = now;
      target.decidedBy = actor;
      target.staffNote = staffNote;
      target.history = target.history || [];
      target.history.push({
        status,
        time: now,
        note: staffNote || `Marked ${status} by ${actor}.`,
      });
      draft.activities.unshift({
        id: genId('ACT'),
        text: `${actor} marked extra-time request ${id} as ${status}`,
        time: now,
      });
      draft.activities = draft.activities.slice(0, 40);
      return target;
    });

    if (!updated) {
      res.status(404).json({ message: 'Request not found.' });
      return;
    }

    io.to('staff:portal').to(`bus:${updated.busNumber}`).to('public:fleet').emit('request:updated', updated);
    res.json(updated);
  });

  /* ---------- Emergency Reports ---------- */
  app.get('/api/emergencies', requireStaffOrAdmin, (_req, res) => {
    res.json(getDb().emergencyReports);
  });

  app.post('/api/emergencies', (req, res) => {
    const busNumber = normalizeBusNumber(req.body?.busNumber || req.body?.bus_number);
    const category = String(req.body?.category || '').trim().slice(0, 100);
    const passengerName = String(req.body?.passengerName || '').trim().slice(0, 120);
    const passengerRef = String(req.body?.passengerRef || '').trim().toUpperCase().slice(0, 64);
    const description = String(req.body?.description || '').trim().slice(0, 1000);
    const deviceId = String(req.body?.device_id || req.headers['x-device-id'] || 'DEV-WEB').trim().slice(0, 128);

    if (!busNumber || category.length < 3 || !passengerName || description.length < 8) {
      res.status(400).json({ message: 'Bus number, category, passenger name, and description are required.' });
      return;
    }

    const requestId = genId('EMG');
    const now = new Date().toISOString();

    const record = mutateDb((draft) => {
      const rec = {
        requestId,
        deviceId,
        busNumber,
        category,
        description,
        passengerRef,
        passengerName,
        status: 'Pending' as const,
        submittedAt: now,
        handledAt: null,
        handledBy: null,
        staffNote: '',
      };
      draft.emergencyReports.unshift(rec);
      draft.activities.unshift({
        id: genId('ACT'),
        text: `Emergency report ${requestId} submitted on ${busNumber}`,
        time: now,
      });
      draft.activities = draft.activities.slice(0, 40);
      return rec;
    });

    io.to('staff:portal').to(`bus:${busNumber}`).emit('emergency:created', record);
    res.status(201).json(record);
  });

  app.patch('/api/emergencies/:requestId/status', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const id = String(req.params.requestId || '').trim();
    const status = String(req.body?.status || '').trim();
    const staffNote = String(req.body?.staff_note ?? req.body?.staffNote ?? '').trim().slice(0, 500);

    if (!['Acknowledged', 'Handled'].includes(status)) {
      res.status(400).json({ message: 'Invalid emergency status.' });
      return;
    }

    const actor = req.session ? `${req.session.name} (${req.session.sub})` : 'Bus Staff';
    const now = new Date().toISOString();

    const updated = mutateDb((draft) => {
      const item = draft.emergencyReports.find((r) => r.requestId === id);
      if (!item) return null;
      item.status = status as 'Acknowledged' | 'Handled';
      item.handledAt = now;
      item.handledBy = actor;
      if (staffNote) item.staffNote = staffNote;
      draft.activities.unshift({
        id: genId('ACT'),
        text: `${actor} marked emergency report ${id} as ${status}`,
        time: now,
      });
      draft.activities = draft.activities.slice(0, 40);
      return item;
    });

    if (!updated) {
      res.status(404).json({ message: 'Emergency report not found.' });
      return;
    }

    io.to('staff:portal').to(`bus:${updated.busNumber}`).emit('emergency:updated', updated);
    res.json(updated);
  });

  /* ---------- Contact Form ---------- */
  app.post('/api/contact', (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 120);
    const email = String(req.body?.email || '').trim().slice(0, 200);
    const topic = String(req.body?.topic || 'General Feedback').trim().slice(0, 100);
    const message = String(req.body?.message || '').trim().slice(0, 2000);

    if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || message.length < 10) {
      res.status(400).json({ message: 'Valid name, email, and message (min 10 chars) are required.' });
      return;
    }

    const entry = mutateDb((draft) => {
      const item = {
        id: genId('MSG'),
        name,
        email,
        topic,
        message,
        status: 'Unread' as const,
        submittedAt: new Date().toISOString(),
      };
      draft.contactMessages.unshift(item);
      draft.activities.unshift({
        id: genId('ACT'),
        text: `New contact message ${item.id} received from ${name}`,
        time: item.submittedAt,
      });
      draft.activities = draft.activities.slice(0, 40);
      return item;
    });

    io.to('admin:portal').emit('contact:created', entry);
    res.status(201).json(entry);
  });

  /* ---------- Admin Authentication (Env / First-Run Claim / Firebase Google Auth) ---------- */
  app.get('/api/auth/admin/bootstrap-status', (_req, res) => {
    const db = getDb();
    const envConfigured = Boolean((process.env.ADMIN_PASSCODE || '').trim());
    const claimed = Boolean(db.adminCredential);
    res.json({ requiresSetup: !envConfigured && !claimed });
  });

  app.post('/api/auth/admin/setup', (req, res) => {
    const envConfigured = Boolean((process.env.ADMIN_PASSCODE || '').trim());
    const db = getDb();
    if (envConfigured || db.adminCredential) {
      res.status(409).json({ message: 'Administrator password is already configured.' });
      return;
    }
    const adminId = String(req.body?.admin_id || req.body?.adminId || 'ADMIN-01').trim().toUpperCase().slice(0, 40);
    const password = String(req.body?.password || '');
    if (adminId.length < 3 || password.length < 8) {
      res.status(400).json({ message: 'Admin ID (min 3 chars) and password (min 8 chars) are required.' });
      return;
    }

    const verifier = hashPasswordScrypt(password);
    mutateDb((draft) => {
      if (draft.adminCredential) throw new Error('Already configured');
      draft.adminCredential = {
        adminId,
        salt: verifier.salt,
        hash: verifier.hash,
        updatedAt: new Date().toISOString(),
      };
    });

    const token = signSessionToken({
      sub: adminId,
      role: 'Admin',
      name: 'Fleet Administrator',
      authProvider: 'password',
    });

    res.json({
      token,
      admin: {
        adminId,
        name: 'Fleet Administrator',
        role: 'Admin',
        loginAt: new Date().toISOString(),
      },
    });
  });

  app.post('/api/auth/admin/login', (req, res) => {
    const adminId = String(req.body?.admin_id || req.body?.adminId || '').trim().toUpperCase();
    const password = String(req.body?.password || '');
    if (!adminId || !password) {
      res.status(400).json({ message: 'Admin ID and password are required.' });
      return;
    }

    const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
    const db = getDb();

    if (envPasscode) {
      if (!timingSafeStringMatch(password, envPasscode)) {
        res.status(401).json({ message: 'Invalid Admin credentials.' });
        return;
      }
    } else if (db.adminCredential) {
      const idMatches = adminId === db.adminCredential.adminId;
      const pwMatches = verifyPasswordScrypt(password, db.adminCredential.salt, db.adminCredential.hash);
      if (!idMatches || !pwMatches) {
        res.status(401).json({ message: 'Invalid Admin ID or password.' });
        return;
      }
    } else {
      res.status(412).json({
        requiresSetup: true,
        message: 'Initial admin setup required. Claim your admin password first or sign in with Google.',
      });
      return;
    }

    const token = signSessionToken({
      sub: adminId,
      role: 'Admin',
      name: 'Fleet Administrator',
      authProvider: 'password',
    });

    res.json({
      token,
      admin: {
        adminId,
        name: 'Fleet Administrator',
        role: 'Admin',
        loginAt: new Date().toISOString(),
      },
    });
  });

  app.post('/api/auth/admin/firebase', async (req, res) => {
    try {
      const idToken = String(req.body?.idToken || '');
      const claims = await verifyFirebaseIdToken(idToken);
      if (!claims.emailVerified) {
        res.status(403).json({ message: 'Verified email is required for Firebase Admin access.' });
        return;
      }
      if (claims.email !== BOOTSTRAPPED_ADMIN_EMAIL) {
        res.status(403).json({
          message: `Account ${claims.email} is not authorized as a Fleet Administrator.`,
        });
        return;
      }

      const token = signSessionToken({
        sub: claims.uid,
        role: 'Admin',
        name: claims.name || 'Fleet Administrator',
        email: claims.email,
        authProvider: 'firebase',
      });

      res.json({
        token,
        admin: {
          adminId: claims.email,
          name: claims.name || 'Fleet Administrator',
          email: claims.email,
          role: 'Admin',
          uid: claims.uid,
          loginAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      res.status(401).json({ message: err instanceof Error ? err.message : 'Firebase authentication failed.' });
    }
  });

  /* ---------- Staff Authentication (Scrypt Claim/Login + Firebase Google Auth) ---------- */
  app.get('/api/auth/staff/bootstrap-status', (req, res) => {
    const id = String(req.query.staffId || '').trim().toUpperCase();
    const db = getDb();
    const envPass = Boolean((process.env.STAFF_DEFAULT_PASSCODE || '').trim());
    const hasCustom = id ? Boolean(db.staffCredentials[id]) : false;
    res.json({ needsClaim: !envPass && !hasCustom });
  });

  app.post('/api/auth/staff/claim', (req, res) => {
    const id = String(req.body?.staff_id || req.body?.staffId || '').trim().toUpperCase();
    const password = String(req.body?.password || '');
    if (!id || password.length < 6) {
      res.status(400).json({ message: 'Valid Staff ID and a password of at least 6 characters are required.' });
      return;
    }

    const db = getDb();
    const envPass = (process.env.STAFF_DEFAULT_PASSCODE || '').trim();
    if (envPass || db.staffCredentials[id]) {
      res.status(409).json({ message: 'A password is already configured for this Staff ID. Use Sign In.' });
      return;
    }

    const driver = db.drivers.find((d) => d.id.toUpperCase() === id);
    const conductor = db.conductors.find((c) => c.id.toUpperCase() === id);
    const person = driver || conductor;
    if (!person) {
      res.status(404).json({ message: 'Staff ID not found. Contact your fleet administrator.' });
      return;
    }
    if (person.status !== 'Active') {
      res.status(403).json({ message: 'This staff account is currently inactive.' });
      return;
    }

    const verifier = hashPasswordScrypt(password);
    mutateDb((draft) => {
      draft.staffCredentials[person.id] = {
        ...verifier,
        updatedAt: new Date().toISOString(),
      };
    });

    const role = driver ? 'Driver' : 'Conductor';
    const token = signSessionToken({
      sub: person.id,
      role,
      name: person.fullName,
      email: person.email,
      assignedBusNumber: person.assignedBusNumber || '',
      authProvider: 'password',
    });

    res.json({
      token,
      staff: {
        staffId: person.id,
        name: person.fullName,
        role,
        email: person.email,
        phone: person.phone,
        assignedBusNumber: person.assignedBusNumber || '',
        loginAt: new Date().toISOString(),
      },
    });
  });

  app.post('/api/auth/staff/login', (req, res) => {
    const id = String(req.body?.staff_id || req.body?.staffId || '').trim().toUpperCase();
    const password = String(req.body?.password || '');
    if (!id || !password) {
      res.status(400).json({ message: 'Staff ID and password are required.' });
      return;
    }

    const db = getDb();
    const driver = db.drivers.find((d) => d.id.toUpperCase() === id);
    const conductor = db.conductors.find((c) => c.id.toUpperCase() === id);
    const person = driver || conductor;

    if (!person) {
      res.status(401).json({ message: 'Invalid Staff ID or password.' });
      return;
    }
    if (person.status !== 'Active') {
      res.status(403).json({ message: 'This staff account is currently inactive.' });
      return;
    }

    const verifier = db.staffCredentials[person.id];
    const envPass = (process.env.STAFF_DEFAULT_PASSCODE || '').trim();

    if (verifier) {
      if (!verifyPasswordScrypt(password, verifier.salt, verifier.hash)) {
        res.status(401).json({ message: 'Invalid Staff ID or password.' });
        return;
      }
    } else if (envPass) {
      if (!timingSafeStringMatch(password, envPass)) {
        res.status(401).json({ message: 'Invalid Staff ID or password.' });
        return;
      }
    } else {
      res.status(412).json({
        needsClaim: true,
        message: 'First-time sign in: please set your staff password using "Claim Account" below or sign in with Google.',
      });
      return;
    }

    const role = driver ? 'Driver' : 'Conductor';
    const token = signSessionToken({
      sub: person.id,
      role,
      name: person.fullName,
      email: person.email,
      assignedBusNumber: person.assignedBusNumber || '',
      authProvider: 'password',
    });

    res.json({
      token,
      staff: {
        staffId: person.id,
        name: person.fullName,
        role,
        email: person.email,
        phone: person.phone,
        assignedBusNumber: person.assignedBusNumber || '',
        loginAt: new Date().toISOString(),
      },
    });
  });

  app.post('/api/auth/staff/firebase', async (req, res) => {
    try {
      const idToken = String(req.body?.idToken || '');
      const claims = await verifyFirebaseIdToken(idToken);
      if (!claims.emailVerified) {
        res.status(403).json({ message: 'Verified Google email is required.' });
        return;
      }

      const db = getDb();
      const driver = db.drivers.find((d) => normalizeEmail(d.email) === claims.email);
      const conductor = db.conductors.find((c) => normalizeEmail(c.email) === claims.email);
      const person = driver || conductor;

      if (person && person.status !== 'Active') {
        res.status(403).json({ message: 'This staff account is currently inactive.' });
        return;
      }

      if (!person && claims.email !== BOOTSTRAPPED_ADMIN_EMAIL) {
        res.status(403).json({
          message: `Email ${claims.email} is not registered to an active driver or conductor. Ask an administrator to assign your email.`,
        });
        return;
      }

      const role: 'Driver' | 'Conductor' | 'Admin' = driver
        ? 'Driver'
        : conductor
          ? 'Conductor'
          : 'Admin';
      const staffId = person ? person.id : 'ADMIN-STAFF';
      const name = person ? person.fullName : claims.name || 'Operations Supervisor';
      const assignedBusNumber = person ? person.assignedBusNumber : db.buses[0]?.busNumber || '';

      const token = signSessionToken({
        sub: staffId,
        role,
        name,
        email: claims.email,
        assignedBusNumber,
        authProvider: 'firebase',
      });

      res.json({
        token,
        staff: {
          staffId,
          name,
          role,
          email: claims.email,
          phone: person?.phone || '',
          assignedBusNumber,
          uid: claims.uid,
          loginAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      res.status(401).json({ message: err instanceof Error ? err.message : 'Firebase sign-in failed.' });
    }
  });

  /* ---------- Staff Operations & Verification ---------- */
  app.get('/api/staff/inbox', requireStaffOrAdmin, (_req, res) => {
    const db = getDb();
    res.json({
      buses: db.buses.map((b) => enrichPublicBus(b, db)),
      routes: db.routes,
      extraTimeRequests: db.extraTimeRequests,
      emergencyReports: db.emergencyReports,
      govtTicketFeed: db.govtTicketFeed,
      privateBookings: db.privateBookings,
      activities: db.activities,
    });
  });

  app.post('/api/staff/tickets', requireStaffOrAdmin, (req, res) => {
    const code = normalizeBusNumber(req.body?.bus_number || req.body?.busNumber);
    const id = String(req.body?.ticket_id || req.body?.ticketId || '').trim().toUpperCase().slice(0, 64);
    const name = String(req.body?.passenger_name || req.body?.passengerName || '').trim().slice(0, 120);
    if (!code || !id || !name) {
      res.status(400).json({ message: 'Bus number, ticket ID, and passenger name are required.' });
      return;
    }

    try {
      const now = new Date().toISOString();
      const out = mutateDb((draft) => {
        const exists = draft.govtTicketFeed.some(
          (t) => normalizeBusNumber(t.busNumber) === code && t.ticketId.toUpperCase() === id
        );
        if (exists) {
          throw new Error(`Ticket ID ${id} already exists for bus ${code}.`);
        }
        const entry = { busNumber: code, ticketId: id, passengerName: name, issuedAt: now };
        draft.govtTicketFeed.unshift(entry);
        const verified = reverifyMatchingRequests(draft, code, id, 'Conductor ticket machine (verified)');
        draft.activities.unshift({
          id: genId('ACT'),
          text: `Ticket ${id} issued on ${code}${verified.length ? ` (auto-verified ${verified.length} request)` : ''}`,
          time: now,
        });
        draft.activities = draft.activities.slice(0, 40);
        return { entry, verified };
      });

      io.to('staff:portal').emit('verification:updated', { type: 'ticket', entry: out.entry });
      out.verified.forEach((reqItem) => {
        io.to('staff:portal').to(`bus:${reqItem.busNumber}`).emit('request:updated', reqItem);
      });
      res.status(201).json({ ...out.entry, verifiedCount: out.verified.length });
    } catch (err) {
      res.status(409).json({ message: err instanceof Error ? err.message : 'Unable to issue ticket.' });
    }
  });

  app.post('/api/staff/bookings', requireStaffOrAdmin, (req, res) => {
    const code = normalizeBusNumber(req.body?.bus_number || req.body?.busNumber);
    const ref = String(req.body?.reference_id || req.body?.referenceId || '').trim().toUpperCase().slice(0, 64);
    const name = String(req.body?.passenger_name || req.body?.passengerName || '').trim().slice(0, 120);
    if (!code || !ref || !name) {
      res.status(400).json({ message: 'Bus number, booking reference, and passenger name are required.' });
      return;
    }

    try {
      const now = new Date().toISOString();
      const out = mutateDb((draft) => {
        const exists = draft.privateBookings.some(
          (b) => normalizeBusNumber(b.busNumber) === code && b.referenceId.toUpperCase() === ref
        );
        if (exists) {
          throw new Error(`Booking reference ${ref} already exists for bus ${code}.`);
        }
        const entry = { busNumber: code, referenceId: ref, passengerName: name, addedAt: now };
        draft.privateBookings.unshift(entry);
        const verified = reverifyMatchingRequests(draft, code, ref, 'Private booking list (verified)');
        draft.activities.unshift({
          id: genId('ACT'),
          text: `Private booking ${ref} added to ${code}${verified.length ? ` (auto-verified ${verified.length} request)` : ''}`,
          time: now,
        });
        draft.activities = draft.activities.slice(0, 40);
        return { entry, verified };
      });

      io.to('staff:portal').emit('verification:updated', { type: 'booking', entry: out.entry });
      out.verified.forEach((reqItem) => {
        io.to('staff:portal').to(`bus:${reqItem.busNumber}`).emit('request:updated', reqItem);
      });
      res.status(201).json({ ...out.entry, verifiedCount: out.verified.length });
    } catch (err) {
      res.status(409).json({ message: err instanceof Error ? err.message : 'Unable to add booking.' });
    }
  });

  app.patch('/api/staff/profile', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const staffId = req.session?.sub;
    if (!staffId) {
      res.status(401).json({ message: 'Not signed in.' });
      return;
    }
    try {
      const updated = mutateDb((draft) => {
        assertUniqueStaffContact(draft, {
          email: req.body?.email,
          phone: req.body?.phone,
          excludeId: staffId,
        });
        const driver = draft.drivers.find((d) => d.id === staffId);
        const conductor = draft.conductors.find((c) => c.id === staffId);
        const target = driver || conductor;
        if (!target) {
          return {
            staffId,
            name: String(req.body?.name || req.session?.name || '').trim(),
            email: String(req.body?.email || req.session?.email || '').trim(),
            phone: String(req.body?.phone || '').trim(),
            role: req.session?.role,
            assignedBusNumber: req.session?.assignedBusNumber || '',
          };
        }
        if (req.body?.name) target.fullName = String(req.body.name).trim().slice(0, 120);
        if (req.body?.email) target.email = String(req.body.email).trim().slice(0, 200);
        if (req.body?.phone) target.phone = String(req.body.phone).trim().slice(0, 40);
        return {
          staffId: target.id,
          name: target.fullName,
          email: target.email,
          phone: target.phone,
          role: driver ? 'Driver' : 'Conductor',
          assignedBusNumber: target.assignedBusNumber || '',
        };
      });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ message: err instanceof Error ? err.message : 'Unable to update profile.' });
    }
  });

  app.post('/api/staff/password', requireStaffOrAdmin, (req: AuthedRequest, res) => {
    const staffId = req.session?.sub;
    if (!staffId) {
      res.status(401).json({ message: 'Not signed in.' });
      return;
    }
    const currentPassword = String(req.body?.current_password || req.body?.currentPassword || '');
    const newPassword = String(req.body?.new_password || req.body?.newPassword || '');

    if (newPassword.length < 8) {
      res.status(400).json({ message: 'New password must be at least 8 characters long.' });
      return;
    }
    if (newPassword === currentPassword) {
      res.status(400).json({ message: 'New password must be different from your current password.' });
      return;
    }

    const db = getDb();
    const existing = db.staffCredentials[staffId];
    if (existing && !verifyPasswordScrypt(currentPassword, existing.salt, existing.hash)) {
      res.status(401).json({ message: 'Current password is incorrect.' });
      return;
    }

    const verifier = hashPasswordScrypt(newPassword);
    mutateDb((draft) => {
      draft.staffCredentials[staffId] = {
        ...verifier,
        updatedAt: new Date().toISOString(),
      };
      draft.activities.unshift({
        id: genId('ACT'),
        text: `Staff ${staffId} updated their account password`,
        time: new Date().toISOString(),
      });
      draft.activities = draft.activities.slice(0, 40);
    });

    res.json({ ok: true, message: 'Password updated on server. Only your new password can be used to sign in.' });
  });

  /* ---------- Admin Fleet State & CRUD ---------- */
  app.get('/api/admin/state', requireAdmin, (_req, res) => {
    const db = getDb();
    res.json({
      buses: db.buses,
      drivers: db.drivers,
      conductors: db.conductors,
      routes: db.routes,
      assignments: db.assignments,
      activities: db.activities,
      contactMessages: db.contactMessages,
      extraTimeRequests: db.extraTimeRequests,
      emergencyReports: db.emergencyReports,
      locationRecords: db.locationRecords.slice(0, 50),
    });
  });

  app.post('/api/admin/buses', requireAdmin, (req, res) => {
    const busData = req.body || {};
    const num = normalizeBusNumber(busData.busNumber);
    if (!num || !String(busData.origin || '').trim() || !String(busData.destination || '').trim()) {
      res.status(400).json({ message: 'Bus number, origin, and destination are required.' });
      return;
    }
    try {
      const saved = mutateDb((draft) => {
        if (draft.buses.some((b) => normalizeBusNumber(b.busNumber) === num)) {
          throw new Error(`Bus number ${num} already exists.`);
        }
        if (busData.driverId) {
          const other = draft.buses.find((b) => b.driverId === busData.driverId);
          if (other) throw new Error(`Driver ${busData.driverId} is already assigned to bus ${other.busNumber}.`);
        }
        if (busData.conductorId) {
          const other = draft.buses.find((b) => b.conductorId === busData.conductorId);
          if (other) throw new Error(`Conductor ${busData.conductorId} is already assigned to bus ${other.busNumber}.`);
        }

        const bus: BusRecord = {
          id: `bus-${Date.now()}`,
          busNumber: num,
          displayCode: String(busData.displayCode || num).trim(),
          type: busData.type === 'Private' ? 'Private' : 'Government',
          origin: String(busData.origin).trim(),
          destination: String(busData.destination).trim(),
          departureTime: String(busData.departureTime || '08:00'),
          tripStatus: String(busData.tripStatus || 'On Time'),
          activeTripCode: `TRP-${num.slice(-4)}`,
          routeId: String(busData.routeId || ''),
          driverId: String(busData.driverId || ''),
          conductorId: String(busData.conductorId || ''),
          active: busData.active !== false,
          qrActive: true,
          location: {
            status: 'unavailable',
            lat: null,
            lng: null,
            accuracy: null,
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
                  breakLocation: String(busData.breakLocation || 'Not configured').trim(),
                  breakDistanceKm: null,
                  breakEtaMin: null,
                }
              : null,
        };
        draft.buses.unshift(bus);
        if (bus.driverId) {
          const d = draft.drivers.find((x) => x.id === bus.driverId);
          if (d) d.assignedBusNumber = num;
        }
        if (bus.conductorId) {
          const c = draft.conductors.find((x) => x.id === bus.conductorId);
          if (c) c.assignedBusNumber = num;
        }
        draft.activities.unshift({
          id: genId('ACT'),
          text: `Added new ${bus.type.toLowerCase()} bus ${num}`,
          time: new Date().toISOString(),
        });
        return bus;
      });
      emitPublicFleet();
      res.status(201).json(saved);
    } catch (err) {
      res.status(400).json({ message: err instanceof Error ? err.message : 'Unable to save bus.' });
    }
  });

  app.put('/api/admin/buses/:id', requireAdmin, (req, res) => {
    const existingId = req.params.id;
    const busData = req.body || {};
    const num = normalizeBusNumber(busData.busNumber);
    if (!num) {
      res.status(400).json({ message: 'Bus number is required.' });
      return;
    }
    try {
      const saved = mutateDb((draft) => {
        const idx = draft.buses.findIndex((b) => b.id === existingId);
        if (idx === -1) throw new Error('Bus record not found.');
        if (draft.buses.some((b) => normalizeBusNumber(b.busNumber) === num && b.id !== existingId)) {
          throw new Error(`Bus number ${num} already exists.`);
        }
        if (busData.driverId) {
          const other = draft.buses.find((b) => b.driverId === busData.driverId && b.id !== existingId);
          if (other) throw new Error(`Driver ${busData.driverId} is already assigned to bus ${other.busNumber}.`);
        }
        if (busData.conductorId) {
          const other = draft.buses.find((b) => b.conductorId === busData.conductorId && b.id !== existingId);
          if (other) throw new Error(`Conductor ${busData.conductorId} is already assigned to bus ${other.busNumber}.`);
        }
        const prevDriverId = draft.buses[idx].driverId || '';
        const prevCondId = draft.buses[idx].conductorId || '';
        draft.buses[idx] = {
          ...draft.buses[idx],
          ...busData,
          busNumber: num,
          displayCode: String(busData.displayCode || draft.buses[idx].displayCode || num).trim(),
        };
        if (prevDriverId && prevDriverId !== busData.driverId) {
          const oldD = draft.drivers.find((x) => x.id === prevDriverId);
          if (oldD && normalizeBusNumber(oldD.assignedBusNumber) === num) oldD.assignedBusNumber = '';
        }
        if (prevCondId && prevCondId !== busData.conductorId) {
          const oldC = draft.conductors.find((x) => x.id === prevCondId);
          if (oldC && normalizeBusNumber(oldC.assignedBusNumber) === num) oldC.assignedBusNumber = '';
        }
        if (busData.driverId) {
          const d = draft.drivers.find((x) => x.id === busData.driverId);
          if (d) d.assignedBusNumber = num;
        }
        if (busData.conductorId) {
          const c = draft.conductors.find((x) => x.id === busData.conductorId);
          if (c) c.assignedBusNumber = num;
        }
        draft.activities.unshift({
          id: genId('ACT'),
          text: `Updated bus ${num} (${draft.buses[idx].type})`,
          time: new Date().toISOString(),
        });
        return draft.buses[idx];
      });
      emitPublicFleet();
      res.json(saved);
    } catch (err) {
      res.status(400).json({ message: err instanceof Error ? err.message : 'Unable to update bus.' });
    }
  });

  app.patch('/api/admin/buses/:id/toggle', requireAdmin, (req, res) => {
    const updated = mutateDb((draft) => {
      const bus = draft.buses.find((b) => b.id === req.params.id);
      if (!bus) return null;
      bus.active = !bus.active;
      draft.activities.unshift({
        id: genId('ACT'),
        text: `${bus.active ? 'Activated' : 'Deactivated'} bus ${bus.busNumber}`,
        time: new Date().toISOString(),
      });
      return bus;
    });
    if (!updated) {
      res.status(404).json({ message: 'Bus not found.' });
      return;
    }
    emitPublicFleet();
    res.json(updated);
  });

  app.patch('/api/admin/buses/:id/qr', requireAdmin, (req, res) => {
    const active = req.body?.active;
    const updated = mutateDb((draft) => {
      const bus = draft.buses.find((b) => b.id === req.params.id);
      if (!bus) return null;
      bus.qrActive = typeof active === 'boolean' ? active : !bus.qrActive;
      draft.activities.unshift({
        id: genId('ACT'),
        text: `${bus.qrActive ? 'Activated' : 'Deactivated'} QR code for ${bus.busNumber}`,
        time: new Date().toISOString(),
      });
      return bus;
    });
    if (!updated) {
      res.status(404).json({ message: 'Bus not found.' });
      return;
    }
    emitPublicFleet();
    res.json(updated);
  });

  app.delete('/api/admin/buses/:id', requireAdmin, (req, res) => {
    mutateDb((draft) => {
      const bus = draft.buses.find((b) => b.id === req.params.id);
      draft.buses = draft.buses.filter((b) => b.id !== req.params.id);
      if (bus) {
        const busNum = normalizeBusNumber(bus.busNumber);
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
        draft.assignments = draft.assignments.filter((a) => normalizeBusNumber(a.busNumber) !== busNum);
        draft.activities.unshift({
          id: genId('ACT'),
          text: `Removed bus ${bus.busNumber}; assigned crew marked unassigned`,
          time: new Date().toISOString(),
        });
      }
    });
    emitPublicFleet();
    res.json({ ok: true });
  });

  /* ---------- Admin Drivers ---------- */
  app.post('/api/admin/drivers', requireAdmin, (req, res) => {
    const data = req.body || {};
    const id = String(data.id || '').trim().toUpperCase();
    if (!id || !String(data.fullName || '').trim()) {
      res.status(400).json({ message: 'Driver ID and full name are required.' });
      return;
    }
    try {
      const saved = mutateDb((draft) => {
        if (draft.drivers.some((d) => d.id.toUpperCase() === id)) throw new Error(`Driver ID ${id} already exists.`);
        if (draft.conductors.some((c) => c.id.toUpperCase() === id)) throw new Error(`ID ${id} is already used by a conductor.`);
        assertUniqueStaffContact(draft, { email: data.email, phone: data.phone });
        const targetBusNum = normalizeBusNumber(data.assignedBusNumber);
        if (targetBusNum) {
          const targetBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
          if (targetBus && targetBus.driverId && targetBus.driverId !== id) {
            throw new Error(`Bus ${targetBus.busNumber} already has driver ${targetBus.driverId} assigned.`);
          }
        }
        const rec = {
          id,
          fullName: String(data.fullName).trim(),
          phone: String(data.phone || '').trim(),
          email: String(data.email || '').trim(),
          licenceStatus: String(data.licenceStatus || 'Pending'),
          assignedBusNumber: targetBusNum,
          status: String(data.status || 'Active'),
        };
        draft.drivers.unshift(rec);
        if (targetBusNum) {
          const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
          if (bus) bus.driverId = id;
        }
        draft.activities.unshift({ id: genId('ACT'), text: `Added driver ${rec.fullName} (${id})`, time: new Date().toISOString() });
        return rec;
      });
      emitPublicFleet();
      res.status(201).json(saved);
    } catch (err) {
      res.status(400).json({ message: err instanceof Error ? err.message : 'Unable to add driver.' });
    }
  });

  app.put('/api/admin/drivers/:id', requireAdmin, (req, res) => {
    const existingId = String(req.params.id || '');
    const data = req.body || {};
    try {
      const saved = mutateDb((draft) => {
        const idx = draft.drivers.findIndex((d) => d.id === existingId);
        if (idx === -1) throw new Error('Driver not found.');
        assertUniqueStaffContact(draft, { email: data.email, phone: data.phone, excludeId: existingId });
        const targetBusNum = normalizeBusNumber(data.assignedBusNumber);
        if (targetBusNum) {
          const targetBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
          if (targetBus && targetBus.driverId && targetBus.driverId !== existingId) {
            throw new Error(`Bus ${targetBus.busNumber} already has driver ${targetBus.driverId} assigned.`);
          }
        }
        const prevBusNum = normalizeBusNumber(draft.drivers[idx].assignedBusNumber);
        if (prevBusNum && prevBusNum !== targetBusNum) {
          const oldBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === prevBusNum);
          if (oldBus && oldBus.driverId === existingId) oldBus.driverId = '';
        }
        draft.drivers[idx] = { ...draft.drivers[idx], ...data, assignedBusNumber: targetBusNum, id: existingId };
        if (targetBusNum) {
          const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
          if (bus) bus.driverId = existingId;
        }
        draft.activities.unshift({ id: genId('ACT'), text: `Updated driver ${draft.drivers[idx].fullName} (${existingId})`, time: new Date().toISOString() });
        return draft.drivers[idx];
      });
      emitPublicFleet();
      res.json(saved);
    } catch (err) {
      res.status(400).json({ message: err instanceof Error ? err.message : 'Unable to update driver.' });
    }
  });

  app.delete('/api/admin/drivers/:id', requireAdmin, (req, res) => {
    const id = req.params.id;
    mutateDb((draft) => {
      const target = draft.drivers.find((d) => d.id === id);
      draft.drivers = draft.drivers.filter((d) => d.id !== id);
      draft.buses.forEach((b) => {
        if (b.driverId === id) b.driverId = '';
      });
      if (target) {
        draft.activities.unshift({ id: genId('ACT'), text: `Deleted driver ${target.fullName} (${id})`, time: new Date().toISOString() });
      }
    });
    emitPublicFleet();
    res.json({ ok: true });
  });

  /* ---------- Admin Conductors ---------- */
  app.post('/api/admin/conductors', requireAdmin, (req, res) => {
    const data = req.body || {};
    const id = String(data.id || '').trim().toUpperCase();
    if (!id || !String(data.fullName || '').trim()) {
      res.status(400).json({ message: 'Conductor ID and full name are required.' });
      return;
    }
    try {
      const saved = mutateDb((draft) => {
        if (draft.conductors.some((c) => c.id.toUpperCase() === id)) throw new Error(`Conductor ID ${id} already exists.`);
        if (draft.drivers.some((d) => d.id.toUpperCase() === id)) throw new Error(`ID ${id} is already used by a driver.`);
        assertUniqueStaffContact(draft, { email: data.email, phone: data.phone });
        const targetBusNum = normalizeBusNumber(data.assignedBusNumber);
        if (targetBusNum) {
          const targetBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
          if (targetBus && targetBus.conductorId && targetBus.conductorId !== id) {
            throw new Error(`Bus ${targetBus.busNumber} already has conductor ${targetBus.conductorId} assigned.`);
          }
        }
        const rec = {
          id,
          fullName: String(data.fullName).trim(),
          phone: String(data.phone || '').trim(),
          email: String(data.email || '').trim(),
          assignedBusNumber: targetBusNum,
          status: String(data.status || 'Active'),
          verificationStatus: String(data.verificationStatus || 'Verified'),
        };
        draft.conductors.unshift(rec);
        if (targetBusNum) {
          const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
          if (bus) bus.conductorId = id;
        }
        draft.activities.unshift({ id: genId('ACT'), text: `Added conductor ${rec.fullName} (${id})`, time: new Date().toISOString() });
        return rec;
      });
      emitPublicFleet();
      res.status(201).json(saved);
    } catch (err) {
      res.status(400).json({ message: err instanceof Error ? err.message : 'Unable to add conductor.' });
    }
  });

  app.put('/api/admin/conductors/:id', requireAdmin, (req, res) => {
    const existingId = String(req.params.id || '');
    const data = req.body || {};
    try {
      const saved = mutateDb((draft) => {
        const idx = draft.conductors.findIndex((c) => c.id === existingId);
        if (idx === -1) throw new Error('Conductor not found.');
        assertUniqueStaffContact(draft, { email: data.email, phone: data.phone, excludeId: existingId });
        const targetBusNum = normalizeBusNumber(data.assignedBusNumber);
        if (targetBusNum) {
          const targetBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
          if (targetBus && targetBus.conductorId && targetBus.conductorId !== existingId) {
            throw new Error(`Bus ${targetBus.busNumber} already has conductor ${targetBus.conductorId} assigned.`);
          }
        }
        const prevBusNum = normalizeBusNumber(draft.conductors[idx].assignedBusNumber);
        if (prevBusNum && prevBusNum !== targetBusNum) {
          const oldBus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === prevBusNum);
          if (oldBus && oldBus.conductorId === existingId) oldBus.conductorId = '';
        }
        draft.conductors[idx] = { ...draft.conductors[idx], ...data, assignedBusNumber: targetBusNum, id: existingId };
        if (targetBusNum) {
          const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
          if (bus) bus.conductorId = existingId;
        }
        draft.activities.unshift({ id: genId('ACT'), text: `Updated conductor ${draft.conductors[idx].fullName} (${existingId})`, time: new Date().toISOString() });
        return draft.conductors[idx];
      });
      emitPublicFleet();
      res.json(saved);
    } catch (err) {
      res.status(400).json({ message: err instanceof Error ? err.message : 'Unable to update conductor.' });
    }
  });

  app.delete('/api/admin/conductors/:id', requireAdmin, (req, res) => {
    const id = req.params.id;
    mutateDb((draft) => {
      const target = draft.conductors.find((c) => c.id === id);
      draft.conductors = draft.conductors.filter((c) => c.id !== id);
      draft.buses.forEach((b) => {
        if (b.conductorId === id) b.conductorId = '';
      });
      if (target) {
        draft.activities.unshift({ id: genId('ACT'), text: `Deleted conductor ${target.fullName} (${id})`, time: new Date().toISOString() });
      }
    });
    emitPublicFleet();
    res.json({ ok: true });
  });

  /* ---------- Admin Routes ---------- */
  app.post('/api/admin/routes', requireAdmin, (req, res) => {
    const data = req.body || {};
    if (!String(data.name || '').trim() || !String(data.origin || '').trim() || !String(data.destination || '').trim()) {
      res.status(400).json({ message: 'Route name, origin, and destination are required.' });
      return;
    }
    const saved = mutateDb((draft) => {
      const route = {
        id: `route-${Date.now()}`,
        name: String(data.name).trim(),
        origin: String(data.origin).trim(),
        destination: String(data.destination).trim(),
        distanceKm: Number(data.distanceKm) || 0,
        stops: Array.isArray(data.stops) ? data.stops : [],
      };
      draft.routes.unshift(route);
      draft.activities.unshift({ id: genId('ACT'), text: `Created route ${route.name}`, time: new Date().toISOString() });
      return route;
    });
    emitPublicFleet();
    res.status(201).json(saved);
  });

  app.put('/api/admin/routes/:id', requireAdmin, (req, res) => {
    const existingId = req.params.id;
    const data = req.body || {};
    const saved = mutateDb((draft) => {
      const idx = draft.routes.findIndex((r) => r.id === existingId);
      if (idx === -1) return null;
      draft.routes[idx] = { ...draft.routes[idx], ...data, id: existingId };
      draft.activities.unshift({ id: genId('ACT'), text: `Updated route ${draft.routes[idx].name}`, time: new Date().toISOString() });
      return draft.routes[idx];
    });
    if (!saved) {
      res.status(404).json({ message: 'Route not found.' });
      return;
    }
    emitPublicFleet();
    res.json(saved);
  });

  app.delete('/api/admin/routes/:id', requireAdmin, (req, res) => {
    const id = req.params.id;
    mutateDb((draft) => {
      const target = draft.routes.find((r) => r.id === id);
      draft.routes = draft.routes.filter((r) => r.id !== id);
      draft.buses.forEach((b) => {
        if (b.routeId === id) b.routeId = '';
      });
      if (target) {
        draft.activities.unshift({ id: genId('ACT'), text: `Deleted route ${target.name}`, time: new Date().toISOString() });
      }
    });
    emitPublicFleet();
    res.json({ ok: true });
  });

  /* ---------- Admin Assignments ---------- */
  app.post('/api/admin/assignments', requireAdmin, (req, res) => {
    saveAssignmentRoute(req, res, null, emitPublicFleet);
  });

  app.put('/api/admin/assignments/:id', requireAdmin, (req, res) => {
    saveAssignmentRoute(req, res, String(req.params.id || ''), emitPublicFleet);
  });

  app.delete('/api/admin/assignments/:id', requireAdmin, (req, res) => {
    const id = req.params.id;
    mutateDb((draft) => {
      draft.assignments = draft.assignments.filter((a) => a.id !== id);
      draft.activities.unshift({ id: genId('ACT'), text: `Removed assignment ${id}`, time: new Date().toISOString() });
    });
    emitPublicFleet();
    res.json({ ok: true });
  });

  /* ---------- Admin Contact Messages ---------- */
  app.patch('/api/admin/messages/:id', requireAdmin, (req, res) => {
    const status = String(req.body?.status || '').trim();
    if (!['Unread', 'Read', 'Resolved'].includes(status)) {
      res.status(400).json({ message: 'Invalid status.' });
      return;
    }
    const updated = mutateDb((draft) => {
      const msg = draft.contactMessages.find((m) => m.id === req.params.id);
      if (!msg) return null;
      msg.status = status as 'Unread' | 'Read' | 'Resolved';
      draft.activities.unshift({
        id: genId('ACT'),
        text: `Marked contact message ${msg.id} as ${status}`,
        time: new Date().toISOString(),
      });
      return msg;
    });
    if (!updated) {
      res.status(404).json({ message: 'Message not found.' });
      return;
    }
    res.json(updated);
  });

  app.delete('/api/admin/messages/:id', requireAdmin, (req, res) => {
    mutateDb((draft) => {
      draft.contactMessages = draft.contactMessages.filter((m) => m.id !== req.params.id);
      draft.activities.unshift({
        id: genId('ACT'),
        text: `Deleted contact message ${req.params.id}`,
        time: new Date().toISOString(),
      });
    });
    res.json({ ok: true });
  });

  /* ---------- Vite Dev Middleware or Static Production Build ---------- */
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`GoRoute server listening on http://0.0.0.0:${PORT}`);
  });
}

function saveAssignmentRoute(
  req: express.Request,
  res: express.Response,
  existingId: string | null,
  emitPublicFleet: () => void
) {
  const data = req.body || {};
  const busNumber = normalizeBusNumber(data.busNumber);
  const startDate = String(data.startDate || new Date().toISOString().slice(0, 10));
  const endDate = String(data.endDate || startDate);
  if (endDate < startDate) {
    res.status(400).json({ message: 'End date cannot be earlier than start date.' });
    return;
  }

  try {
    const saved = mutateDb((draft) => {
      const overlap = draft.assignments.find((a) => {
        if (a.id === existingId) return false;
        const datesOverlap = a.startDate <= endDate && a.endDate >= startDate;
        if (!datesOverlap) return false;
        if (data.driverId && a.driverId === data.driverId) return true;
        if (data.conductorId && a.conductorId === data.conductorId) return true;
        if (normalizeBusNumber(a.busNumber) === busNumber) return true;
        return false;
      });
      if (overlap) {
        if (normalizeBusNumber(overlap.busNumber) === busNumber) {
          throw new Error(`Conflict: Bus ${busNumber} already has an active assignment from ${overlap.startDate} to ${overlap.endDate}.`);
        }
        if (overlap.driverId === data.driverId) {
          throw new Error(`Conflict: Driver ${data.driverId} is already assigned to ${overlap.busNumber} during those dates.`);
        }
        throw new Error(`Conflict: Conductor ${data.conductorId} is already assigned to ${overlap.busNumber} during those dates.`);
      }

      const payload = {
        id: existingId || genId('ASN'),
        busNumber,
        driverId: String(data.driverId || ''),
        conductorId: String(data.conductorId || ''),
        startDate,
        endDate,
        notes: String(data.notes || '').trim(),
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
        id: genId('ACT'),
        text: `${existingId ? 'Updated' : 'Created'} staff assignment for ${busNumber} (${startDate})`,
        time: new Date().toISOString(),
      });
      return payload;
    });
    emitPublicFleet();
    res.status(existingId ? 200 : 201).json(saved);
  } catch (err) {
    res.status(409).json({ message: err instanceof Error ? err.message : 'Assignment conflict.' });
  }
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
