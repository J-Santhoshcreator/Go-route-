/**
 * GoRoute Firebase Auth & Cloud Firestore Service Layer
 * Connects Passenger, Staff, and Admin portals to Cloud Firestore and Firebase Auth (Google Sign-In).
 */
import { APP_CONFIG } from './config.js';
import { createDemoState } from './demo-data.js';
import {
  FIRESTORE_DATABASE_ID,
  OperationType,
  auth,
  changeCurrentUserPassword,
  completeEmailOtpSignIn,
  db,
  emailToKey,
  handleFirestoreError,
  isBootstrappedAdminEmail,
  isOfflineOrUnavailableError,
  phoneToKey,
  sendCurrentUserPasswordReset,
  sendEmailOtpSignInLink,
  signInWithEmailPassword,
  signInWithGoogle,
  signOutFirebase,
} from './firebase.js';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  addSavedBooking,
  addTrackedRequestId,
  clearAdminSession,
  clearPassengerSession,
  clearSession,
  getAdminSession,
  getOrCreateDeviceId,
  getPassengerSession,
  getSavedBookings,
  getSession,
  getState,
  purgeSensitiveCachedState,
  saveAdminSession,
  savePassengerSession,
  saveSession,
  setState,
} from './store.js';
import {
  generateId,
  isValidEmail,
  maskContact,
  normalizeBusNumber,
  normalizeTicketKey,
  todayISO,
} from './utils.js';
import { sendBookingCancellationEmail } from './email.js';
import { calculateCancellationRefund } from './cancellation.js';
import {
  BOOKING_MODES,
  OCCUPANCY_LEVELS,
  SERVICE_SCOPES,
  isWalkInBus,
} from './transit.js';

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function normalizePhoneDigits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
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
        `Email "${String(email).trim()}" is already registered to staff member ${emailOwner.fullName} (${emailOwner.id}).`
      );
    }
  }

  if (normPhone) {
    const phoneOwner = allStaff.find(
      (s) => s.id !== excludeId && normalizePhoneDigits(s.phone) === normPhone
    );
    if (phoneOwner) {
      throw new Error(
        `Phone number "${String(phone).trim()}" is already registered to staff member ${phoneOwner.fullName} (${phoneOwner.id}).`
      );
    }
  }
}

function serializeValue(val) {
  if (val && typeof val.toDate === 'function') {
    return val.toDate().toISOString();
  }
  return val;
}

function snapToObj(snap) {
  const raw = snap.data() || {};
  const obj = {};
  for (const [k, v] of Object.entries(raw)) {
    obj[k] = serializeValue(v);
  }
  return obj;
}

function upsertByKey(list, item, key) {
  const next = Array.isArray(list) ? [...list] : [];
  const idx = next.findIndex((x) => x[key] === item[key]);
  if (idx !== -1) next[idx] = { ...next[idx], ...item };
  else next.unshift(item);
  return next;
}

function buildDriverSummary(driver) {
  if (!driver) return null;
  return {
    id: driver.id,
    fullName: driver.fullName,
    maskedPhone: maskContact(driver.phone),
    licenceStatus: driver.licenceStatus || 'Pending',
    photoUrl: String(driver.photoUrl || '').trim(),
  };
}

function buildConductorSummary(conductor) {
  if (!conductor) return null;
  return {
    id: conductor.id,
    fullName: conductor.fullName,
    maskedPhone: maskContact(conductor.phone),
    verificationStatus: conductor.verificationStatus || 'Pending',
    photoUrl: String(conductor.photoUrl || '').trim(),
  };
}

function defaultLocationForBus(busNumber, busLocation = null) {
  const nowIso = new Date().toISOString();
  const base = busLocation || {};
  const loc = {
    busNumber,
    status: ['live', 'stale', 'unavailable', 'disconnected'].includes(base.status)
      ? base.status
      : 'unavailable',
    currentLabel: base.currentLabel || 'No live GPS source connected',
    lastUpdated: base.lastUpdated || nowIso,
    updatedAt: serverTimestamp(),
  };
  if (typeof base.lat === 'number' && !Number.isNaN(base.lat)) loc.lat = base.lat;
  if (typeof base.lng === 'number' && !Number.isNaN(base.lng)) loc.lng = base.lng;
  if (typeof base.accuracy === 'number' && !Number.isNaN(base.accuracy)) loc.accuracy = base.accuracy;
  if (typeof base.nextStopDistanceKm === 'number') loc.nextStopDistanceKm = base.nextStopDistanceKm;
  if (typeof base.nextStopEtaMin === 'number') loc.nextStopEtaMin = base.nextStopEtaMin;
  if (auth.currentUser?.uid) loc.updatedByUid = auth.currentUser.uid;
  return loc;
}

function mergeBusesWithLocationsAndRoutes(buses, locations, routes) {
  const locMap = new Map(
    (locations || []).map((l) => [normalizeBusNumber(l.busNumber), l])
  );
  const routeMap = new Map((routes || []).map((r) => [r.id, r]));

  return (buses || []).map((bus) => {
    const code = normalizeBusNumber(bus.busNumber);
    const loc = locMap.get(code) || bus.location || {
      busNumber: code,
      status: 'unavailable',
      currentLabel: 'No live GPS source connected',
      lastUpdated: null,
    };
    const route = bus.routeId ? routeMap.get(bus.routeId) || null : null;
    const driver = bus.driverSummary
      ? {
          id: bus.driverSummary.id,
          fullName: bus.driverSummary.fullName,
          phone: bus.driverSummary.maskedPhone,
          licenceStatus: bus.driverSummary.licenceStatus,
          photoUrl: bus.driverSummary.photoUrl || '',
        }
      : null;
    const conductor = bus.conductorSummary
      ? {
          id: bus.conductorSummary.id,
          fullName: bus.conductorSummary.fullName,
          phone: bus.conductorSummary.maskedPhone,
          verificationStatus: bus.conductorSummary.verificationStatus,
          photoUrl: bus.conductorSummary.photoUrl || '',
        }
      : null;

    return {
      ...bus,
      location: loc,
      route,
      driver,
      conductor,
    };
  });
}

async function logActivityToFirestore(text) {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;
  const id = generateId('ACT');
  const now = new Date().toISOString();
  const payload = {
    id,
    text: String(text || '').slice(0, 400),
    time: now,
    actorUid: uid,
    createdAt: serverTimestamp(),
  };
  const path = `activities/${id}`;
  try {
    await setDoc(doc(db, 'activities', id), payload);
    setState((draft) => {
      draft.activities = draft.activities || [];
      draft.activities.unshift({ id, text: payload.text, time: now, actorUid: uid });
      draft.activities = draft.activities.slice(0, 50);
      return draft;
    });
    return { id, text: payload.text, time: now };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/* ---------- 0. Initial Firestore Seed (Admin only, when empty) ---------- */
let seedPromise = null;

export async function seedInitialFirestoreIfNeeded() {
  if (!auth.currentUser) return false;
  if (seedPromise) return seedPromise;

  seedPromise = (async () => {
    try {
      const [busesCheck, lookupsCheck, phoneRosterCheck] = await Promise.all([
        getDocs(query(collection(db, 'buses'), limit(1))),
        getDocs(query(collection(db, 'ticketLookups'), limit(1))),
        getDocs(query(collection(db, 'staffPhoneRoster'), limit(1))),
      ]);
      const needsBaseSeed = busesCheck.empty;
      const needsPhoneRosterSeed = phoneRosterCheck.empty;
      const needsDepSeed = busesCheck.empty || lookupsCheck.empty;
      if (!needsBaseSeed && !needsDepSeed && !needsPhoneRosterSeed) return false;

      const demo = createDemoState();
      const uid = auth.currentUser.uid;
      const driverMap = new Map(demo.drivers.map((d) => [d.id, d]));
      const condMap = new Map(demo.conductors.map((c) => [c.id, c]));

      if (needsBaseSeed) {
        // Phase 1: Base collections (routes, drivers, conductors, staffRoster, buses)
        const baseBatch = writeBatch(db);

        for (const route of demo.routes) {
          baseBatch.set(doc(db, 'routes', route.id), {
            id: route.id,
            name: route.name,
            origin: route.origin,
            destination: route.destination,
            distanceKm: Number(route.distanceKm) || 0,
            stops: route.stops || [],
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        for (const drv of demo.drivers) {
          baseBatch.set(doc(db, 'drivers', drv.id), {
            id: drv.id,
            fullName: drv.fullName,
            phone: drv.phone,
            email: drv.email,
            licenceStatus: drv.licenceStatus || 'Pending',
            assignedBusNumber: normalizeBusNumber(drv.assignedBusNumber || ''),
            photoUrl: drv.photoUrl || '',
            status: drv.status || 'Active',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const eKey = emailToKey(drv.email);
          if (eKey) {
            baseBatch.set(doc(db, 'staffRoster', eKey), {
              emailKey: eKey,
              email: normalizeEmail(drv.email),
              staffId: drv.id,
              staffType: 'Driver',
              fullName: drv.fullName,
              assignedBusNumber: normalizeBusNumber(drv.assignedBusNumber || ''),
              status: drv.status || 'Active',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          const pKey = phoneToKey(drv.phone);
          if (pKey) {
            baseBatch.set(doc(db, 'staffPhoneRoster', pKey), {
              phoneKey: pKey,
              phone: String(drv.phone || '').trim(),
              email: normalizeEmail(drv.email),
              staffId: drv.id,
              staffType: 'Driver',
              fullName: drv.fullName,
              assignedBusNumber: normalizeBusNumber(drv.assignedBusNumber || ''),
              status: drv.status || 'Active',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }

        for (const cnd of demo.conductors) {
          baseBatch.set(doc(db, 'conductors', cnd.id), {
            id: cnd.id,
            fullName: cnd.fullName,
            phone: cnd.phone,
            email: cnd.email,
            assignedBusNumber: normalizeBusNumber(cnd.assignedBusNumber || ''),
            photoUrl: cnd.photoUrl || '',
            status: cnd.status || 'Active',
            verificationStatus: cnd.verificationStatus || 'Verified',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const eKey = emailToKey(cnd.email);
          if (eKey) {
            baseBatch.set(doc(db, 'staffRoster', eKey), {
              emailKey: eKey,
              email: normalizeEmail(cnd.email),
              staffId: cnd.id,
              staffType: 'Conductor',
              fullName: cnd.fullName,
              assignedBusNumber: normalizeBusNumber(cnd.assignedBusNumber || ''),
              status: cnd.status || 'Active',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          const pKey = phoneToKey(cnd.phone);
          if (pKey) {
            baseBatch.set(doc(db, 'staffPhoneRoster', pKey), {
              phoneKey: pKey,
              phone: String(cnd.phone || '').trim(),
              email: normalizeEmail(cnd.email),
              staffId: cnd.id,
              staffType: 'Conductor',
              fullName: cnd.fullName,
              assignedBusNumber: normalizeBusNumber(cnd.assignedBusNumber || ''),
              status: cnd.status || 'Active',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }

        for (const bus of demo.buses) {
          const code = normalizeBusNumber(bus.busNumber);
          const drv = bus.driverId ? driverMap.get(bus.driverId) : null;
          const cnd = bus.conductorId ? condMap.get(bus.conductorId) : null;
          baseBatch.set(doc(db, 'buses', code), {
            id: bus.id || code,
            busNumber: code,
            displayCode: bus.displayCode || code,
            type: bus.type || 'Government',
            origin: bus.origin,
            destination: bus.destination,
            departureTime: bus.departureTime || '08:00',
            tripStatus: bus.tripStatus || 'On Time',
            activeTripCode: bus.activeTripCode || `TRP-${code.slice(-4)}`,
            routeId: bus.routeId || '',
            driverId: bus.driverId || '',
            conductorId: bus.conductorId || '',
            driverSummary: buildDriverSummary(drv),
            conductorSummary: buildConductorSummary(cnd),
            active: Boolean(bus.active),
            qrActive: Boolean(bus.qrActive),
            qrPhotoUrl: bus.qrPhotoUrl || '',
            destinationProgress: bus.destinationProgress || null,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        await baseBatch.commit();
      }

      // Phase 2: Bus-dependent collections (locations, assignments, verification feeds, ticketLookups, activities)
      const [locCheck, asnCheck, govtCheck, privCheck, actCheck] = needsBaseSeed
        ? [{ empty: true }, { empty: true }, { empty: true }, { empty: true }, { empty: true }]
        : await Promise.all([
            getDocs(query(collection(db, 'locations'), limit(1))),
            getDocs(query(collection(db, 'assignments'), limit(1))),
            getDocs(query(collection(db, 'govtTicketFeed'), limit(1))),
            getDocs(query(collection(db, 'privateBookings'), limit(1))),
            getDocs(query(collection(db, 'activities'), limit(1))),
          ]);

      const depBatch = writeBatch(db);
      let depCount = 0;

      if (locCheck.empty) {
        for (const bus of demo.buses) {
          const code = normalizeBusNumber(bus.busNumber);
          depBatch.set(doc(db, 'locations', code), defaultLocationForBus(code, bus.location));
          depCount += 1;
        }
      }

      if (asnCheck.empty) {
        for (const asn of demo.assignments) {
          depBatch.set(doc(db, 'assignments', asn.id), {
            id: asn.id,
            busNumber: normalizeBusNumber(asn.busNumber),
            driverId: asn.driverId || '',
            conductorId: asn.conductorId || '',
            startDate: asn.startDate,
            endDate: asn.endDate,
            notes: asn.notes || '',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          depCount += 1;
        }
      }

      demo.govtTicketFeed.forEach((t, idx) => {
        const id = `TKT-SEED-${idx + 1}`;
        const busNum = normalizeBusNumber(t.busNumber);
        const ticketKey = normalizeTicketKey(t.ticketId);
        if (govtCheck.empty) {
          depBatch.set(doc(db, 'govtTicketFeed', id), {
            id,
            busNumber: busNum,
            ticketId: ticketKey,
            passengerName: t.passengerName,
            issuedAt: new Date().toISOString(),
            issuedByUid: uid,
            createdAt: serverTimestamp(),
          });
          depCount += 1;
        }
        if (ticketKey && lookupsCheck.empty) {
          depBatch.set(doc(db, 'ticketLookups', ticketKey), {
            ticketKey,
            busNumber: busNum,
            sourceType: 'govt',
            active: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          depCount += 1;
        }
      });

      demo.privateBookings.forEach((b, idx) => {
        const id = `BKG-SEED-${idx + 1}`;
        const busNum = normalizeBusNumber(b.busNumber);
        const ticketKey = normalizeTicketKey(b.referenceId);
        if (privCheck.empty) {
          depBatch.set(doc(db, 'privateBookings', id), {
            id,
            busNumber: busNum,
            referenceId: ticketKey,
            passengerName: b.passengerName,
            addedAt: new Date().toISOString(),
            addedByUid: uid,
            createdAt: serverTimestamp(),
          });
          depCount += 1;
        }
        if (ticketKey && lookupsCheck.empty) {
          depBatch.set(doc(db, 'ticketLookups', ticketKey), {
            ticketKey,
            busNumber: busNum,
            sourceType: 'private',
            active: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          depCount += 1;
        }
      });

      if (actCheck.empty) {
        demo.activities.forEach((act) => {
          depBatch.set(doc(db, 'activities', act.id), {
            id: act.id,
            text: act.text,
            time: act.time,
            actorUid: uid,
            createdAt: serverTimestamp(),
          });
          depCount += 1;
        });
      }

      if (depCount > 0) {
        await depBatch.commit();
      }

      if (!needsBaseSeed && needsPhoneRosterSeed) {
        const [existingDriversSnap, existingCondsSnap] = await Promise.all([
          getDocs(collection(db, 'drivers')),
          getDocs(collection(db, 'conductors')),
        ]);
        const phoneBatch = writeBatch(db);
        let phoneCount = 0;

        existingDriversSnap.docs.forEach((dSnap) => {
          const drv = snapToObj(dSnap);
          const pKey = phoneToKey(drv.phone);
          if (pKey) {
            phoneBatch.set(doc(db, 'staffPhoneRoster', pKey), {
              phoneKey: pKey,
              phone: String(drv.phone || '').trim(),
              email: normalizeEmail(drv.email),
              staffId: drv.id,
              staffType: 'Driver',
              fullName: drv.fullName || 'Driver',
              assignedBusNumber: normalizeBusNumber(drv.assignedBusNumber || ''),
              status: drv.status || 'Active',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            phoneCount += 1;
          }
        });

        existingCondsSnap.docs.forEach((cSnap) => {
          const cnd = snapToObj(cSnap);
          const pKey = phoneToKey(cnd.phone);
          if (pKey) {
            phoneBatch.set(doc(db, 'staffPhoneRoster', pKey), {
              phoneKey: pKey,
              phone: String(cnd.phone || '').trim(),
              email: normalizeEmail(cnd.email),
              staffId: cnd.id,
              staffType: 'Conductor',
              fullName: cnd.fullName || 'Conductor',
              assignedBusNumber: normalizeBusNumber(cnd.assignedBusNumber || ''),
              status: cnd.status || 'Active',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            phoneCount += 1;
          }
        });

        if (phoneCount > 0) {
          await phoneBatch.commit();
        }
      }
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'buses');
    } finally {
      seedPromise = null;
    }
  })();

  return seedPromise;
}

/* ---------- 1. Firebase Auth Role Resolution (Admin & Staff) ---------- */
async function ensureUserProfileDoc(user, role, staffExtras = null) {
  if (!user?.uid) return;
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const existing = await getDoc(ref);
    if (!existing.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email: normalizeEmail(user.email),
        displayName: user.displayName || user.email || 'Go Route User',
        role: 'passenger',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (role === 'admin') {
      const data = existing.data();
      if (data.role !== 'admin') {
        await updateDoc(ref, {
          role: 'admin',
          updatedAt: serverTimestamp(),
        });
      }
    } else if (staffExtras && existing.data()?.role === 'passenger') {
      // Passengers cannot self-escalate role in /users; staff authorization is authoritative in /staffRoster.
      await updateDoc(ref, {
        displayName: user.displayName || existing.data().displayName,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    // Non-fatal if rules prevent passenger profile escalation
    console.warn('User profile sync note:', error?.message || path);
  }
}

export async function resolveAdminFromCurrentUser(user = auth.currentUser) {
  if (!user?.uid) return null;
  const email = user.email ? normalizeEmail(user.email) : '';
  const phone = user.phoneNumber || '';
  let isAdminUser = email ? isBootstrappedAdminEmail(email) : false;

  if (!isAdminUser) {
    const path = `admins/${user.uid}`;
    try {
      const adminDoc = await getDoc(doc(db, 'admins', user.uid));
      if (adminDoc.exists()) {
        const storedEmail = normalizeEmail(adminDoc.data()?.email);
        isAdminUser = !email || storedEmail === email;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  }

  if (!isAdminUser) {
    return null;
  }

  if (email && isBootstrappedAdminEmail(email)) {
    const adminRef = doc(db, 'admins', user.uid);
    try {
      const existingAdmin = await getDoc(adminRef);
      if (!existingAdmin.exists()) {
        await setDoc(adminRef, {
          uid: user.uid,
          email,
          displayName: user.displayName || 'Fleet Administrator',
          phone: phone || '',
          adminFunction: 'Fleet Management, Staff & Ticket Administration',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `admins/${user.uid}`);
    }
  }

  if (email) {
    await ensureUserProfileDoc(user, 'admin');
  }

  const label = user.displayName || (email ? email.split('@')[0].toUpperCase() : phone || 'ADMIN');
  const session = {
    adminId: label,
    name: user.displayName || 'Fleet Administrator',
    role: 'Admin',
    email: email || phone,
    uid: user.uid,
    loginAt: new Date().toISOString(),
  };
  saveAdminSession(session);
  return session;
}

function mapFirebaseAuthError(err, providerLabel = '') {
  const code = err?.code || '';
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  if (code === 'auth/operation-not-allowed') {
    if (providerLabel === 'google') {
      return new Error(
        'Google Sign-In is not enabled yet in Firebase Authentication → Sign-in method → Google.'
      );
    }
    return new Error(
      'Email ID OTP (passwordless link) sign-in is not yet enabled in Firebase Authentication Console. Enable "Email link (passwordless sign-in)" under Authentication → Sign-in method → Email/Password, or use Password or Google sign-in.'
    );
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return new Error(
      'An account already exists with this email using a different sign-in method. Please sign in with your original provider (Password, Google, or Email link).'
    );
  }
  if (code === 'auth/unauthorized-domain' || code === 'auth/unauthorized-continue-uri' || code === 'auth/invalid-continue-uri') {
    return new Error(
      `Domain "${host || 'this URL'}" is not listed under Authorized domains in Firebase Authentication → Settings.`
    );
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return new Error('Sign-in window was closed before completing authentication.');
  }
  if (code === 'auth/invalid-action-code' || code === 'auth/expired-action-code') {
    return new Error('This email OTP link has expired or was already used. Please request a new one.');
  }
  if (code === 'auth/weak-password') {
    return new Error('New password must be at least 6 characters long.');
  }
  if (code === 'auth/requires-recent-login') {
    return new Error('Please verify your current password or sign in again before updating your password.');
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return new Error('Invalid email ID or password. Please check your credentials and try again.');
  }
  if (code === 'auth/invalid-email') {
    return new Error('Please enter a valid email address.');
  }
  if (code === 'auth/too-many-requests') {
    return new Error('Too many failed attempts. Please wait a moment before trying again.');
  }
  if (code === 'auth/invalid-phone-number' || code === 'auth/missing-phone-number') {
    return new Error('Enter a valid phone number with country code (e.g. +91 98401 11201).');
  }
  if (code === 'auth/invalid-verification-code') {
    return new Error('Invalid OTP code. Check the 6-digit code and try again.');
  }
  if (code === 'auth/code-expired') {
    return new Error('This OTP code has expired. Request a new OTP.');
  }
  if (code === 'auth/missing-verification-code') {
    return new Error('Enter the 6-digit OTP code.');
  }
  if (code === 'auth/quota-exceeded') {
    return new Error('SMS quota exceeded. Use a Firebase test phone number or try again later.');
  }
  return err instanceof Error ? err : new Error('Authentication failed. Please try again.');
}

async function completeAdminAuth(user) {
  let session = null;
  const accountLabel = user?.email || user?.phoneNumber || user?.uid || 'Unknown account';
  try {
    session = await resolveAdminFromCurrentUser(user);
  } catch (err) {
    clearAdminSession();
    clearSession();
    await signOutFirebase();
    throw err;
  }
  if (!session) {
    clearAdminSession();
    clearSession();
    await signOutFirebase();
    throw Object.assign(
      new Error(`Account "${accountLabel}" is not authorized as a Fleet Administrator.`),
      { code: 'UNAUTHORIZED_ADMIN', email: accountLabel }
    );
  }
  await seedInitialFirestoreIfNeeded();
  await hydrateAdminState();
  return session;
}

export async function signInAdminWithGoogle() {
  let user;
  try {
    user = await signInWithGoogle();
  } catch (err) {
    throw mapFirebaseAuthError(err, 'google');
  }
  if (!user?.email || !user?.emailVerified) {
    clearAdminSession();
    clearSession();
    await signOutFirebase();
    throw new Error('A verified Google email address is required for administrator access.');
  }
  return completeAdminAuth(user);
}

export async function signInAdminWithEmailPassword(email, password) {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !isValidEmail(cleanEmail) || !password) {
    throw new Error('Valid administrator email ID and password are required.');
  }
  let user;
  try {
    user = await signInWithEmailPassword(cleanEmail, password);
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
  if (normalizeEmail(user?.email) !== cleanEmail) {
    clearAdminSession();
    clearSession();
    await signOutFirebase();
    throw new Error('Signed-in account email does not match the entered administrator email ID.');
  }
  return completeAdminAuth(user);
}

export async function logoutAdminSession() {
  clearAdminSession();
  clearSession();
  purgeSensitiveCachedState();
  await signOutFirebase();
}

export async function resolveStaffFromCurrentUser(user = auth.currentUser) {
  if (!user?.email && !user?.phoneNumber) return null;
  const email = user.email ? normalizeEmail(user.email) : '';
  const phoneNumber = user.phoneNumber || '';

  let roster = null;
  if (email) {
    const eKey = emailToKey(email);
    try {
      const rosterSnap = await getDoc(doc(db, 'staffRoster', eKey));
      if (rosterSnap.exists()) {
        roster = snapToObj(rosterSnap);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `staffRoster/${eKey}`);
    }
    if (roster && normalizeEmail(roster.email) !== email) {
      roster = null;
    }
  } else if (phoneNumber) {
    const pKey = phoneToKey(phoneNumber);
    try {
      const phoneSnap = await getDoc(doc(db, 'staffPhoneRoster', pKey));
      if (phoneSnap.exists()) {
        roster = snapToObj(phoneSnap);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `staffPhoneRoster/${pKey}`);
    }
  }

  if (!roster) {
    return null;
  }

  if (roster.status !== 'Active') {
    throw Object.assign(
      new Error('This staff account is currently inactive. Contact your fleet administrator.'),
      { code: 'INACTIVE_STAFF', email: email || phoneNumber }
    );
  }

  let phone = roster.phone || phoneNumber || '';
  let resolvedEmail = roster.email || email || '';
  let assignedBus = roster.assignedBusNumber || '';
  const detailCollection = roster.staffType === 'Driver' ? 'drivers' : 'conductors';
  try {
    const detailSnap = await getDoc(doc(db, detailCollection, roster.staffId));
    if (!detailSnap.exists()) {
      return null;
    }
    const detailData = snapToObj(detailSnap);
    if (email && normalizeEmail(detailData.email) !== email) {
      return null;
    }
    if (detailData.status && detailData.status !== 'Active') {
      throw Object.assign(
        new Error('This staff account is currently inactive. Contact your fleet administrator.'),
        { code: 'INACTIVE_STAFF', email: email || phoneNumber }
      );
    }
    phone = detailData.phone || phone;
    resolvedEmail = detailData.email || resolvedEmail;
    if (detailData.assignedBusNumber !== undefined && detailData.assignedBusNumber !== '') {
      assignedBus = detailData.assignedBusNumber;
    }
  } catch (error) {
    if (error?.code === 'INACTIVE_STAFF') throw error;
    handleFirestoreError(error, OperationType.GET, `${detailCollection}/${roster.staffId}`);
  }

  // Road-safety lock: drivers cannot sign in while their assigned bus is moving.
  // Conductors and admins can still sign in to handle passenger updates.
  if (roster.staffType === 'Driver' && assignedBus) {
    const moveCheck = await checkBusMovingForDriver(assignedBus);
    if (moveCheck.moving) {
      const speedPart =
        moveCheck.speedKmh != null ? ` (~${Math.round(moveCheck.speedKmh)} km/h)` : '';
      throw Object.assign(
        new Error(
          `Your assigned bus (${moveCheck.busLabel}) is currently moving${speedPart}. For passenger and road safety, drivers cannot log in while the bus is moving. Please park safely first or let the conductor handle updates during the trip.`
        ),
        {
          code: 'DRIVER_BUS_MOVING',
          busNumber: moveCheck.busNumber,
          busLabel: moveCheck.busLabel,
          speedKmh: moveCheck.speedKmh,
          email: resolvedEmail || phoneNumber,
        }
      );
    }
  }

  if (email) {
    await ensureUserProfileDoc(user, 'staff', roster);
  }

  const session = {
    staffId: roster.staffId,
    name: roster.fullName || user.displayName || resolvedEmail || phoneNumber,
    role: roster.staffType,
    email: resolvedEmail,
    phone,
    assignedBusNumber: normalizeBusNumber(assignedBus),
    uid: user.uid,
    loginAt: new Date().toISOString(),
  };
  saveSession(session);
  return session;
}

const DRIVER_MOVING_SPEED_KMH = 5;
const DRIVER_MOVING_MAX_AGE_MS = 10 * 60 * 1000;

function calcDistanceKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function checkBusMovingForDriver(busNumber) {
  const code = normalizeBusNumber(busNumber);
  if (!code) {
    return { moving: false, busNumber: '', busLabel: '', speedKmh: null };
  }

  let busData = null;
  let locData = null;
  if (APP_CONFIG.MODE === 'firebase' && navigator.onLine) {
    try {
      const [busSnap, locSnap] = await Promise.all([
        getDoc(doc(db, 'buses', code)),
        getDoc(doc(db, 'locations', code)),
      ]);
      busData = busSnap.exists() ? snapToObj(busSnap) : null;
      locData = locSnap.exists() ? snapToObj(locSnap) : null;
    } catch {
      // Fall back to local cache if network read fails
      const cached = getBusDetailsSync(code);
      busData = cached || null;
      locData = cached?.location || null;
    }
  } else {
    const cached = getBusDetailsSync(code);
    busData = cached || null;
    locData = cached?.location || null;
  }

  const busLabel = busData?.displayCode || code;
  if (!busData || busData.active === false) {
    return { moving: false, busNumber: code, busLabel, speedKmh: null };
  }
  if (busData.tripStatus === 'Completed' || busData.tripStatus === 'Boarding') {
    return { moving: false, busNumber: code, busLabel, speedKmh: null };
  }
  if (!locData || locData.status !== 'live') {
    return { moving: false, busNumber: code, busLabel, speedKmh: null };
  }

  const updatedMs = locData.lastUpdated ? Date.parse(locData.lastUpdated) : NaN;
  if (Number.isFinite(updatedMs) && Date.now() - updatedMs > DRIVER_MOVING_MAX_AGE_MS) {
    return { moving: false, busNumber: code, busLabel, speedKmh: null };
  }

  if (typeof locData.speedKmh === 'number' && Number.isFinite(locData.speedKmh)) {
    const speedKmh = Math.max(0, Math.min(250, locData.speedKmh));
    return {
      moving: speedKmh >= DRIVER_MOVING_SPEED_KMH,
      busNumber: code,
      busLabel,
      speedKmh,
    };
  }

  // Fail-safe: live GPS active within the last 10 minutes with no parked speed reading
  return { moving: true, busNumber: code, busLabel, speedKmh: null };
}

async function completeStaffAuth(user) {
  let session = null;
  const accountLabel = user?.email || user?.phoneNumber || user?.uid || 'Unknown account';
  try {
    session = await resolveStaffFromCurrentUser(user);
  } catch (err) {
    clearSession();
    clearAdminSession();
    await signOutFirebase();
    throw err;
  }
  if (!session) {
    clearSession();
    clearAdminSession();
    await signOutFirebase();
    throw Object.assign(
      new Error(
        `Account "${accountLabel}" is not authorized as an active Driver or Conductor. Only registered staff accounts can sign in.`
      ),
      { code: 'UNAUTHORIZED_STAFF', email: accountLabel }
    );
  }
  await hydrateStaffInbox();
  return session;
}

export async function signInStaffWithGoogle() {
  let user;
  try {
    user = await signInWithGoogle();
  } catch (err) {
    throw mapFirebaseAuthError(err, 'google');
  }
  if (!user?.email || !user?.emailVerified) {
    clearSession();
    clearAdminSession();
    await signOutFirebase();
    throw new Error('A verified Google email address is required for staff sign-in.');
  }
  return completeStaffAuth(user);
}

export async function signInStaffWithEmailPassword(email, password) {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !isValidEmail(cleanEmail) || !password) {
    throw new Error('Valid staff email ID and password are required.');
  }
  let user;
  try {
    user = await signInWithEmailPassword(cleanEmail, password);
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
  if (normalizeEmail(user?.email) !== cleanEmail) {
    clearSession();
    clearAdminSession();
    await signOutFirebase();
    throw new Error('Signed-in account email does not match the entered staff email ID.');
  }
  return completeStaffAuth(user);
}

export async function requestAuthEmailOtpLink(email, role = 'staff') {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new Error('Please enter a valid email address to receive your OTP verification link.');
  }
  try {
    return await sendEmailOtpSignInLink(cleanEmail, role);
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
}

export async function completeAuthFromEmailOtpLink(email, preferredRole = 'staff', rawLinkOrCode = '') {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new Error('Please enter the email address you used to request the OTP link.');
  }
  let user;
  try {
    user = await completeEmailOtpSignIn(cleanEmail, rawLinkOrCode);
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
  if (preferredRole === 'admin') {
    const session = await completeAdminAuth(user);
    return { role: 'admin', session };
  }
  const session = await completeStaffAuth(user);
  return { role: 'staff', session };
}

export async function signInPassengerByTicket(ticketNumber) {
  const key = normalizeTicketKey(ticketNumber);
  if (!key || key.length < 3) {
    throw new Error('Please enter a valid ticket or booking number.');
  }

  let matchedBusNumber = '';
  let sourceType = 'govt';

  if (APP_CONFIG.MODE === 'firebase' && navigator.onLine) {
    try {
      const lookupSnap = await getDoc(doc(db, 'ticketLookups', key));
      if (lookupSnap.exists()) {
        const data = snapToObj(lookupSnap);
        if (data.active !== false && data.busNumber) {
          matchedBusNumber = normalizeBusNumber(data.busNumber);
          sourceType = data.sourceType || 'govt';
        }
      }
      if (!matchedBusNumber) {
        const fleetProbe = await getDocs(
          query(collection(db, 'buses'), where('active', '==', true), limit(1))
        );
        if (fleetProbe.empty) {
          const s = getState();
          const govtMatch = (s.govtTicketFeed || []).find(
            (t) => normalizeTicketKey(t.ticketId) === key
          );
          if (govtMatch) {
            matchedBusNumber = normalizeBusNumber(govtMatch.busNumber);
            sourceType = 'govt';
          } else {
            const privateMatch = (s.privateBookings || []).find(
              (b) => normalizeTicketKey(b.referenceId) === key
            );
            if (privateMatch) {
              matchedBusNumber = normalizeBusNumber(privateMatch.busNumber);
              sourceType = 'private';
            }
          }
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `ticketLookups/${key}`);
    }
  } else {
    const s = getState();
    const govtMatch = (s.govtTicketFeed || []).find(
      (t) => normalizeTicketKey(t.ticketId) === key
    );
    if (govtMatch) {
      matchedBusNumber = normalizeBusNumber(govtMatch.busNumber);
      sourceType = 'govt';
    } else {
      const privateMatch = (s.privateBookings || []).find(
        (b) => normalizeTicketKey(b.referenceId) === key
      );
      if (privateMatch) {
        matchedBusNumber = normalizeBusNumber(privateMatch.busNumber);
        sourceType = 'private';
      }
    }
  }

  if (!matchedBusNumber) {
    throw new Error(
      `Ticket or booking number "${key}" is invalid or not found. Please enter a valid ticket number.`
    );
  }

  const bus = await lookupBus(matchedBusNumber);
  const sNow = getState();
  const savedLocalBooking =
    getSavedBookings().find((b) => normalizeTicketKey(b.bookingId) === key) ||
    (sNow.ticketBookings || []).find((b) => normalizeTicketKey(b.bookingId) === key) ||
    null;
  const govtLocal = (sNow.govtTicketFeed || []).find((t) => normalizeTicketKey(t.ticketId) === key);
  const privLocal = (sNow.privateBookings || []).find((b) => normalizeTicketKey(b.referenceId) === key);

  const passengerSession = savePassengerSession({
    ticketNumber: key,
    busNumber: bus.busNumber,
    busDisplayCode: bus.displayCode || bus.busNumber,
    busType: bus.type || 'Government',
    origin: bus.origin,
    destination: bus.destination,
    departureTime: bus.departureTime || '',
    passengerName:
      savedLocalBooking?.passengerName || govtLocal?.passengerName || privLocal?.passengerName || '',
    travelDate: savedLocalBooking?.travelDate || '',
    boardingStop: savedLocalBooking?.boardingStop || '',
    dropStop: savedLocalBooking?.dropStop || '',
    seatNumbers: Array.isArray(savedLocalBooking?.seatNumbers) ? savedLocalBooking.seatNumbers : [],
    farePerSeat: savedLocalBooking?.farePerSeat ?? null,
    totalFare: savedLocalBooking?.totalFare ?? null,
    sourceType,
  });

  return { ticketNumber: key, bus, session: passengerSession };
}

export function logoutPassengerSession() {
  clearPassengerSession();
}

export async function logoutStaffSession() {
  clearSession();
  clearAdminSession();
  await signOutFirebase();
}

export async function updateStaffProfile(updates) {
  const session = getSession();
  if (!session) throw new Error('Not signed in.');
  if (APP_CONFIG.MODE !== 'firebase') return session;

  const fullName = String(updates.name || session.name).trim();
  const phone = String(updates.phone || session.phone).trim();
  if (!fullName || phone.length < 4) {
    throw new Error('Full name and a valid contact number are required.');
  }

  if (session.role === 'Driver' || session.role === 'Conductor') {
    const colName = session.role === 'Driver' ? 'drivers' : 'conductors';
    const docPath = `${colName}/${session.staffId}`;
    try {
      await updateDoc(doc(db, colName, session.staffId), {
        fullName,
        phone,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, docPath);
    }
  }

  const updated = {
    ...session,
    name: fullName,
    phone,
  };
  saveSession(updated);
  return updated;
}

export async function changeStaffPassword({ currentPassword, newPassword }) {
  const session = getSession();
  if (!session) throw new Error('Please sign in to the Staff Portal first.');
  if (!currentPassword) {
    throw new Error('Please enter your current password.');
  }
  if (!newPassword || String(newPassword).length < 6) {
    throw new Error('New password must be at least 6 characters long.');
  }
  if (currentPassword === newPassword) {
    throw new Error('New password must be different from your current password.');
  }
  try {
    await changeCurrentUserPassword(currentPassword, newPassword);
    await logActivityToFirestore(
      `${session.role} ${session.name} (${session.staffId}) updated their account password`
    );
    return { updated: true };
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
}

export async function requestStaffPasswordResetEmail() {
  const session = getSession();
  const targetEmail = session?.email || auth.currentUser?.email;
  if (!targetEmail) {
    throw new Error('No verified staff email address is associated with this account.');
  }
  try {
    await sendCurrentUserPasswordReset(targetEmail);
    return { email: targetEmail };
  } catch (err) {
    throw mapFirebaseAuthError(err);
  }
}

/* ---------- 2. Hydration (Public / Staff / Admin) ---------- */
function isBrowserOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

async function runWithOfflineRetry(fn) {
  try {
    return await fn();
  } catch (error) {
    if (!isOfflineOrUnavailableError(error) || isBrowserOffline()) {
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
    if (isBrowserOffline()) {
      throw error;
    }
    return fn();
  }
}

export async function hydratePublicState() {
  if (APP_CONFIG.MODE !== 'firebase') return getState();
  if (isBrowserOffline()) return getState();

  try {
    const [busesSnap, routesSnap] = await runWithOfflineRetry(() =>
      Promise.all([
        getDocs(query(collection(db, 'buses'), where('active', '==', true))),
        getDocs(query(collection(db, 'routes'), where('distanceKm', '>=', 0))),
      ])
    );

    const routes = routesSnap.docs.map(snapToObj);
    const busesRaw = busesSnap.docs.map(snapToObj);

    const locSnaps = await runWithOfflineRetry(() =>
      Promise.all(busesRaw.map((b) => getDoc(doc(db, 'locations', normalizeBusNumber(b.busNumber)))))
    );
    const locations = locSnaps.filter((s) => s.exists()).map(snapToObj);

    const stateNow = getState();
    const trackedIds = Array.from(
      new Set(
        (stateNow.extraTimeRequests || []).map((r) => r.requestId).filter(Boolean)
      )
    );
    let trackedRequests = [];
    if (trackedIds.length) {
      const reqSnaps = await Promise.all(
        trackedIds.slice(0, 20).map((id) => getDoc(doc(db, 'extraTimeRequests', id)))
      );
      trackedRequests = reqSnaps.filter((s) => s.exists()).map(snapToObj);
    }

    if (busesRaw.length > 0) {
      const mergedBuses = mergeBusesWithLocationsAndRoutes(busesRaw, locations, routes);
      setState((draft) => {
        draft.buses = mergedBuses;
        if (routes.length) draft.routes = routes;
        if (trackedRequests.length) {
          trackedRequests.forEach((rec) => {
            draft.extraTimeRequests = upsertByKey(draft.extraTimeRequests, rec, 'requestId');
          });
        }
        return draft;
      });
    }
  } catch (error) {
    if (isOfflineOrUnavailableError(error)) {
      console.warn('Firestore offline during public hydration; using cached state.');
      return getState();
    }
    handleFirestoreError(error, OperationType.LIST, 'buses');
  }
  return getState();
}

export async function hydrateStaffInbox() {
  if (APP_CONFIG.MODE !== 'firebase') return getState();
  if (!auth.currentUser || isBrowserOffline()) return getState();

  try {
    const [busesSnap, routesSnap, locsSnap, etSnap, emgSnap, tktSnap, bkgSnap, tbSnap, actSnap] =
      await runWithOfflineRetry(() =>
        Promise.all([
          getDocs(collection(db, 'buses')),
          getDocs(collection(db, 'routes')),
          getDocs(collection(db, 'locations')),
        getDocs(query(collection(db, 'extraTimeRequests'), orderBy('submittedAt', 'desc'), limit(100))),
        getDocs(query(collection(db, 'emergencyReports'), orderBy('submittedAt', 'desc'), limit(100))),
        getDocs(query(collection(db, 'govtTicketFeed'), orderBy('issuedAt', 'desc'), limit(100))),
        getDocs(query(collection(db, 'privateBookings'), orderBy('addedAt', 'desc'), limit(100))),
          getDocs(query(collection(db, 'ticketBookings'), orderBy('bookedAt', 'desc'), limit(100))),
          getDocs(query(collection(db, 'activities'), orderBy('time', 'desc'), limit(50))),
        ])
      );

    const routes = routesSnap.docs.map(snapToObj);
    const locations = locsSnap.docs.map(snapToObj);
    const buses = mergeBusesWithLocationsAndRoutes(
      busesSnap.docs.map(snapToObj),
      locations,
      routes
    );

    const extraTimeRequests = etSnap.docs.map(snapToObj);
    const govtTicketFeed = tktSnap.docs.map(snapToObj);
    const privateBookings = bkgSnap.docs.map(snapToObj);
    const ticketBookings = tbSnap.docs.map(snapToObj);

    const govtKeys = new Set(
      govtTicketFeed.map(
        (t) => `${normalizeBusNumber(t.busNumber)}::${normalizeTicketKey(t.ticketId)}`
      )
    );
    const privateKeys = new Set(
      privateBookings.map(
        (b) => `${normalizeBusNumber(b.busNumber)}::${normalizeTicketKey(b.referenceId)}`
      )
    );
    const onlineKeys = new Set(
      ticketBookings
        .filter((b) => b.status === 'Confirmed')
        .map((b) => `${normalizeBusNumber(b.busNumber)}::${normalizeTicketKey(b.bookingId)}`)
    );

    const reconcileUpdates = [];
    const nowIso = new Date().toISOString();
    const reconciledRequests = extraTimeRequests.map((req) => {
      if (req.verificationStatus === 'Verified' || ['Approved', 'Declined'].includes(req.status)) {
        return req;
      }
      const pairKey = `${normalizeBusNumber(req.busNumber)}::${normalizeTicketKey(req.passengerRef)}`;
      let sourceLabel = '';
      if (govtKeys.has(pairKey)) {
        sourceLabel = 'Govt Ticket Machine Feed';
      } else if (privateKeys.has(pairKey)) {
        sourceLabel = 'Private Bus Passenger List';
      } else if (onlineKeys.has(pairKey)) {
        sourceLabel = 'Online Seat Booking';
      }
      if (!sourceLabel) return req;

      const nextHistory = [
        ...(Array.isArray(req.history) ? req.history.slice(-18) : []),
        {
          status: req.status,
          time: nowIso,
          note: `Automatically verified via ${sourceLabel}.`,
        },
      ];
      reconcileUpdates.push(
        updateDoc(doc(db, 'extraTimeRequests', req.requestId), {
          verificationStatus: 'Verified',
          verificationSource: sourceLabel,
          history: nextHistory,
          updatedAt: serverTimestamp(),
        }).catch(() => null)
      );
      return {
        ...req,
        verificationStatus: 'Verified',
        verificationSource: sourceLabel,
        history: nextHistory,
      };
    });
    if (reconcileUpdates.length) {
      await Promise.all(reconcileUpdates);
    }

    setState((draft) => {
      draft.buses = buses;
      draft.routes = routes;
      draft.extraTimeRequests = reconciledRequests;
      draft.emergencyReports = emgSnap.docs.map(snapToObj);
      draft.govtTicketFeed = govtTicketFeed;
      draft.privateBookings = privateBookings;
      draft.ticketBookings = ticketBookings;
      draft.activities = actSnap.docs.map(snapToObj);
      return draft;
    });
  } catch (error) {
    if (isOfflineOrUnavailableError(error)) {
      console.warn('Firestore offline during staff inbox hydration; will retry when online.');
      return getState();
    }
    handleFirestoreError(error, OperationType.LIST, 'staffInbox');
  }
  return getState();
}

export async function hydrateAdminState() {
  if (APP_CONFIG.MODE !== 'firebase') return getState();
  if (!auth.currentUser || isBrowserOffline()) return getState();

  try {
    const [
      adminsSnap,
      busesSnap,
      driversSnap,
      conductorsSnap,
      routesSnap,
      locsSnap,
      assignmentsSnap,
      activitiesSnap,
      messagesSnap,
      etSnap,
      emgSnap,
      locRecsSnap,
      tbSnap,
      routeAuditsSnap,
    ] = await runWithOfflineRetry(() =>
      Promise.all([
        getDocs(collection(db, 'admins')),
        getDocs(collection(db, 'buses')),
        getDocs(collection(db, 'drivers')),
        getDocs(collection(db, 'conductors')),
        getDocs(collection(db, 'routes')),
        getDocs(collection(db, 'locations')),
        getDocs(collection(db, 'assignments')),
        getDocs(query(collection(db, 'activities'), orderBy('time', 'desc'), limit(50))),
        getDocs(query(collection(db, 'contactMessages'), orderBy('submittedAt', 'desc'), limit(100))),
        getDocs(query(collection(db, 'extraTimeRequests'), orderBy('submittedAt', 'desc'), limit(100))),
        getDocs(query(collection(db, 'emergencyReports'), orderBy('submittedAt', 'desc'), limit(100))),
        getDocs(query(collection(db, 'locationRecords'), orderBy('recordedAt', 'desc'), limit(50))),
        getDocs(query(collection(db, 'ticketBookings'), orderBy('bookedAt', 'desc'), limit(100))),
        getDocs(query(collection(db, 'routeAudits'), limit(100))),
      ])
    );

    const routes = routesSnap.docs.map(snapToObj);
    const locations = locsSnap.docs.map(snapToObj);
    const buses = mergeBusesWithLocationsAndRoutes(
      busesSnap.docs.map(snapToObj),
      locations,
      routes
    );

    setState((draft) => {
      draft.admins = adminsSnap.docs.map(snapToObj);
      draft.buses = buses;
      draft.drivers = driversSnap.docs.map(snapToObj);
      draft.conductors = conductorsSnap.docs.map(snapToObj);
      draft.routes = routes;
      draft.assignments = assignmentsSnap.docs.map(snapToObj);
      draft.activities = activitiesSnap.docs.map(snapToObj);
      draft.contactMessages = messagesSnap.docs.map(snapToObj);
      draft.extraTimeRequests = etSnap.docs.map(snapToObj);
      draft.emergencyReports = emgSnap.docs.map(snapToObj);
      draft.locationRecords = locRecsSnap.docs.map(snapToObj);
      draft.ticketBookings = tbSnap.docs.map(snapToObj);
      draft.routeAudits = routeAuditsSnap.docs.map(snapToObj);
      return draft;
    });
  } catch (error) {
    if (isOfflineOrUnavailableError(error)) {
      console.warn('Firestore offline during admin state hydration; will retry when online.');
      return getState();
    }
    handleFirestoreError(error, OperationType.LIST, 'adminState');
  }
  return getState();
}

/* ---------- 3. Bus Lookup & Details ---------- */
export async function lookupBus(busNumber) {
  const code = normalizeBusNumber(busNumber);
  if (!code) {
    throw new Error('Please enter a valid bus number.');
  }

  if (APP_CONFIG.MODE === 'firebase') {
    let busData = null;
    try {
      const busSnap = await getDoc(doc(db, 'buses', code));
      if (busSnap.exists()) {
        busData = snapToObj(busSnap);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `buses/${code}`);
    }

    if (busData) {
      const [locSnap, routeSnap] = await Promise.all([
        getDoc(doc(db, 'locations', code)).catch((error) => {
          handleFirestoreError(error, OperationType.GET, `locations/${code}`);
          return null;
        }),
        busData.routeId
          ? getDoc(doc(db, 'routes', busData.routeId)).catch((error) => {
              handleFirestoreError(error, OperationType.GET, `routes/${busData.routeId}`);
              return null;
            })
          : Promise.resolve(null),
      ]);

      const loc = locSnap && locSnap.exists() ? snapToObj(locSnap) : null;
      const route = routeSnap && routeSnap.exists() ? snapToObj(routeSnap) : null;
      const [merged] = mergeBusesWithLocationsAndRoutes(
        [busData],
        loc ? [loc] : [],
        route ? [route] : []
      );

      setState((draft) => {
        draft.buses = upsertByKey(draft.buses, merged, 'busNumber');
        if (route) draft.routes = upsertByKey(draft.routes, route, 'id');
        return draft;
      });
      return merged;
    }

    // Fallback to preloaded local buses if Firestore fleet has not yet been seeded by an Admin
    const localMatch = getBusDetailsSync(code);
    if (localMatch) return localMatch;

    throw new Error(
      `No bus found matching "${code}". Please check the bus number printed on the boarding pass or vehicle.`
    );
  }

  const s = getState();
  const bus = s.buses.find(
    (b) => normalizeBusNumber(b.busNumber) === code || normalizeBusNumber(b.displayCode) === code
  );
  if (!bus) {
    throw new Error(
      `No bus found matching "${code}". Please check the bus number printed on the boarding pass or vehicle.`
    );
  }
  return enrichBus(bus, s);
}

export function getBusDetailsSync(busNumber) {
  const code = normalizeBusNumber(busNumber);
  const s = getState();
  const bus = (s.buses || []).find(
    (b) => normalizeBusNumber(b.busNumber) === code || normalizeBusNumber(b.displayCode) === code
  );
  return bus ? enrichBus(bus, s) : null;
}

function enrichBus(bus, s) {
  const route = bus.route || (s.routes || []).find((r) => r.id === bus.routeId) || null;
  const driverMatch = (s.drivers || []).find((d) => d.id === bus.driverId) || null;
  const driver =
    bus.driver ||
    (bus.driverSummary
      ? {
          id: bus.driverSummary.id,
          fullName: bus.driverSummary.fullName,
          phone: bus.driverSummary.maskedPhone,
          licenceStatus: bus.driverSummary.licenceStatus,
          photoUrl: bus.driverSummary.photoUrl || driverMatch?.photoUrl || '',
        }
      : driverMatch);
  const condMatch = (s.conductors || []).find((c) => c.id === bus.conductorId) || null;
  const conductor =
    bus.conductor ||
    (bus.conductorSummary
      ? {
          id: bus.conductorSummary.id,
          fullName: bus.conductorSummary.fullName,
          phone: bus.conductorSummary.maskedPhone,
          verificationStatus: bus.conductorSummary.verificationStatus,
          photoUrl: bus.conductorSummary.photoUrl || condMatch?.photoUrl || '',
        }
      : condMatch);
  return { ...bus, route, driver, conductor };
}

/* ---------- 4. Route Details ---------- */
export async function fetchRouteDetails(routeId) {
  if (APP_CONFIG.MODE === 'firebase' && routeId) {
    try {
      const snap = await getDoc(doc(db, 'routes', routeId));
      if (snap.exists()) {
        const route = snapToObj(snap);
        setState((draft) => {
          draft.routes = upsertByKey(draft.routes, route, 'id');
          return draft;
        });
        return route;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `routes/${routeId}`);
    }
  }
  return getState().routes.find((r) => r.id === routeId) || null;
}

/* ---------- 5. Live Location Refresh & Staff GPS Transmission ---------- */
export async function refreshLiveLocation(busNumber) {
  const code = normalizeBusNumber(busNumber);
  if (APP_CONFIG.MODE === 'firebase') {
    try {
      const snap = await getDoc(doc(db, 'locations', code));
      if (snap.exists()) {
        const loc = snapToObj(snap);
        setState((draft) => {
          const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === code);
          if (bus) bus.location = loc;
          return draft;
        });
        return loc;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `locations/${code}`);
    }
  }
  const bus = getBusDetailsSync(code);
  return bus?.location || null;
}

export async function pushStaffLiveLocation(
  busNumber,
  { lat, lng, accuracy = null, speedKmh = null, currentLabel = '' }
) {
  const code = normalizeBusNumber(busNumber);
  if (!code) throw new Error('Assigned bus number is required to transmit GPS.');
  if (!auth.currentUser?.uid) throw new Error('Please sign in with Google to transmit GPS.');

  const now = new Date().toISOString();
  const prevLoc = getBusDetailsSync(code)?.location || {};

  // Use device GPS speed when available; otherwise derive speed from previous live fix
  let resolvedSpeedKmh = null;
  if (typeof speedKmh === 'number' && Number.isFinite(speedKmh) && speedKmh >= 0) {
    resolvedSpeedKmh = Math.min(250, Math.round(speedKmh * 10) / 10);
  } else if (
    typeof prevLoc.lat === 'number' &&
    typeof prevLoc.lng === 'number' &&
    prevLoc.lastUpdated
  ) {
    const prevMs = Date.parse(prevLoc.lastUpdated);
    const dtHours = (Date.now() - prevMs) / 3_600_000;
    if (Number.isFinite(prevMs) && dtHours > 0.0005 && dtHours <= 0.04) {
      const distKm = calcDistanceKm(prevLoc.lat, prevLoc.lng, Number(lat), Number(lng));
      const estSpeed = distKm / dtHours;
      if (Number.isFinite(estSpeed) && estSpeed >= 0 && estSpeed <= 160) {
        resolvedSpeedKmh = Math.round(estSpeed * 10) / 10;
      }
    }
  }

  const label = currentLabel || 'Live GPS signal active';
  const locPayload = {
    busNumber: code,
    status: 'live',
    lat: Number(lat),
    lng: Number(lng),
    currentLabel: label,
    lastUpdated: now,
    updatedByUid: auth.currentUser.uid,
    updatedAt: serverTimestamp(),
  };
  if (typeof accuracy === 'number' && !Number.isNaN(accuracy)) {
    locPayload.accuracy = Math.min(50000, Math.max(0, Math.round(accuracy)));
  }
  if (resolvedSpeedKmh !== null) {
    locPayload.speedKmh = resolvedSpeedKmh;
  }

  if (APP_CONFIG.MODE === 'firebase') {
    const locRef = doc(db, 'locations', code);
    const recId = generateId('LOC');
    const session = getSession();
    try {
      const existingLoc = await getDoc(locRef);
      if (existingLoc.exists()) {
        await updateDoc(locRef, locPayload);
      } else {
        await setDoc(locRef, locPayload);
      }

      const recPayload = {
        id: recId,
        busNumber: code,
        lat: Number(lat),
        lng: Number(lng),
        currentLabel: label,
        recordedByUid: auth.currentUser.uid,
        recordedByName: session?.name || auth.currentUser.displayName || 'Bus Staff',
        recordedAt: serverTimestamp(),
      };
      if (locPayload.accuracy !== undefined) {
        recPayload.accuracy = locPayload.accuracy;
      }
      await setDoc(doc(db, 'locationRecords', recId), recPayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `locations/${code}`);
    }
  }

  const clientLoc = {
    ...prevLoc,
    busNumber: code,
    status: 'live',
    lat: Number(lat),
    lng: Number(lng),
    accuracy: locPayload.accuracy ?? null,
    speedKmh: resolvedSpeedKmh,
    currentLabel: label,
    lastUpdated: now,
    nextStopDistanceKm: null,
    nextStopEtaMin: null,
  };
  setState((draft) => {
    const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === code);
    if (bus) bus.location = clientLoc;
    return draft;
  });
  return clientLoc;
}

export async function pushStaffOccupancyStatus(busNumber, occupancyStatus) {
  const code = normalizeBusNumber(busNumber);
  if (!code) throw new Error('Select a bus to update crowd status.');
  const allowed = OCCUPANCY_LEVELS.map((o) => o.id);
  if (!allowed.includes(occupancyStatus)) {
    throw new Error('Select a valid crowd / occupancy status.');
  }
  const nowIso = new Date().toISOString();
  const prevLoc = getBusDetailsSync(code)?.location || {};

  if (APP_CONFIG.MODE === 'firebase') {
    if (!auth.currentUser?.uid) {
      throw new Error('Please sign in to update live crowd status.');
    }
    const locRef = doc(db, 'locations', code);
    try {
      const snap = await getDoc(locRef);
      if (snap.exists()) {
        await updateDoc(locRef, {
          occupancyStatus,
          occupancyUpdatedAt: nowIso,
          updatedByUid: auth.currentUser.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(locRef, {
          busNumber: code,
          status: prevLoc.status || 'unavailable',
          currentLabel: prevLoc.currentLabel || 'Awaiting live GPS signal',
          lastUpdated: nowIso,
          occupancyStatus,
          occupancyUpdatedAt: nowIso,
          updatedByUid: auth.currentUser.uid,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `locations/${code}`);
    }
  }

  const nextLoc = {
    ...prevLoc,
    busNumber: code,
    occupancyStatus,
    occupancyUpdatedAt: nowIso,
  };
  setState((draft) => {
    const bus = draft.buses.find((b) => normalizeBusNumber(b.busNumber) === code);
    if (bus) bus.location = nextLoc;
    if (Array.isArray(draft.locations)) {
      draft.locations = upsertByKey(draft.locations, nextLoc, 'busNumber');
    }
    return draft;
  });
  return nextLoc;
}

export async function pushStaffBreakDepartureAlert(
  busNumber,
  { stopName = '', leaveInMinutes = 2, customNote = '', staffName = '' } = {}
) {
  if (getAdminSession() || !getSession()) {
    throw new Error('Only assigned bus staff (not admin) can send break departure notifications.');
  }
  const code = normalizeBusNumber(busNumber);
  if (!code) throw new Error('No bus assigned for break departure notification.');
  const bus = getBusDetailsSync(code);
  const displayCode = bus?.displayCode || code;
  const cleanStop = String(stopName || '').trim().slice(0, 160);
  if (!cleanStop) {
    throw new Error('Select or enter the break / restroom stop name.');
  }
  const mins = Math.max(1, Math.min(10, Math.round(Number(leaveInMinutes) || 2)));
  const cleanNote = String(customNote || '').trim().slice(0, 120);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaveAtIso = new Date(nowMs + mins * 60 * 1000).toISOString();
  const alertId = generateId('BRK');
  const senderLabel = String(staffName || getSession()?.name || 'Bus Staff').trim().slice(0, 120);
  const baseMessage = `Bus ${displayCode} is ready to leave ${cleanStop} in ${mins} minute${mins === 1 ? '' : 's'}. Please board now.`;
  const breakAlertMessage = (cleanNote ? `${baseMessage} Note: ${cleanNote}` : baseMessage).slice(0, 300);
  const prevLoc = bus?.location || {};

  if (APP_CONFIG.MODE === 'firebase') {
    if (!auth.currentUser?.uid) {
      throw new Error('Please sign in as bus staff to send break departure alerts.');
    }
    const locRef = doc(db, 'locations', code);
    try {
      const snap = await getDoc(locRef);
      if (snap.exists()) {
        await updateDoc(locRef, {
          breakAlertId: alertId,
          breakAlertStop: cleanStop,
          breakAlertMessage,
          breakAlertLeaveAt: leaveAtIso,
          breakAlertSentAt: nowIso,
          breakAlertBy: senderLabel,
          breakAlertActive: true,
          updatedByUid: auth.currentUser.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(locRef, {
          busNumber: code,
          status: prevLoc.status || 'unavailable',
          currentLabel: prevLoc.currentLabel || `At break stop: ${cleanStop}`,
          lastUpdated: nowIso,
          breakAlertId: alertId,
          breakAlertStop: cleanStop,
          breakAlertMessage,
          breakAlertLeaveAt: leaveAtIso,
          breakAlertSentAt: nowIso,
          breakAlertBy: senderLabel,
          breakAlertActive: true,
          updatedByUid: auth.currentUser.uid,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      if (error?.code === 'permission-denied') {
        throw new Error('Permission denied: only active onboard bus staff (not admin) can send break departure alerts.');
      }
      handleFirestoreError(error, OperationType.WRITE, `locations/${code}`);
    }
  }

  const nextLoc = {
    ...prevLoc,
    busNumber: code,
    breakAlertId: alertId,
    breakAlertStop: cleanStop,
    breakAlertMessage,
    breakAlertLeaveAt: leaveAtIso,
    breakAlertSentAt: nowIso,
    breakAlertBy: senderLabel,
    breakAlertActive: true,
  };
  setState((draft) => {
    const b = draft.buses.find((x) => normalizeBusNumber(x.busNumber) === code);
    if (b) b.location = nextLoc;
    if (Array.isArray(draft.locations)) {
      draft.locations = upsertByKey(draft.locations, nextLoc, 'busNumber');
    }
    return draft;
  });
  return nextLoc;
}

export async function clearStaffBreakDepartureAlert(busNumber) {
  if (getAdminSession() || !getSession()) {
    throw new Error('Only assigned bus staff (not admin) can clear break departure alerts.');
  }
  const code = normalizeBusNumber(busNumber);
  if (!code) throw new Error('No bus assigned.');
  const bus = getBusDetailsSync(code);
  const prevLoc = bus?.location || {};

  if (APP_CONFIG.MODE === 'firebase') {
    if (!auth.currentUser?.uid) {
      throw new Error('Please sign in as bus staff to clear this alert.');
    }
    const locRef = doc(db, 'locations', code);
    try {
      const snap = await getDoc(locRef);
      if (snap.exists()) {
        await updateDoc(locRef, {
          breakAlertActive: false,
          updatedByUid: auth.currentUser.uid,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      if (error?.code === 'permission-denied') {
        throw new Error('Permission denied: only active onboard bus staff (not admin) can clear break departure alerts.');
      }
      handleFirestoreError(error, OperationType.WRITE, `locations/${code}`);
    }
  }

  const nextLoc = {
    ...prevLoc,
    busNumber: code,
    breakAlertActive: false,
  };
  setState((draft) => {
    const b = draft.buses.find((x) => normalizeBusNumber(x.busNumber) === code);
    if (b) b.location = nextLoc;
    if (Array.isArray(draft.locations)) {
      draft.locations = upsertByKey(draft.locations, nextLoc, 'busNumber');
    }
    return draft;
  });
  return nextLoc;
}

/* ---------- 6. Extra-Time Requests ---------- */
function buildTicketInfoSnapshot(busNumber, passengerRef, passengerName = '') {
  const cleanRef = normalizeTicketKey(passengerRef);
  if (!cleanRef) return null;

  const code = normalizeBusNumber(busNumber);
  const session = getPassengerSession();
  const s = getState();
  const bus = getBusDetailsSync(code);

  const savedMatch =
    getSavedBookings().find((b) => normalizeTicketKey(b.bookingId) === cleanRef) ||
    (s.ticketBookings || []).find((b) => normalizeTicketKey(b.bookingId) === cleanRef) ||
    null;
  const govtMatch = (s.govtTicketFeed || []).find((t) => normalizeTicketKey(t.ticketId) === cleanRef);
  const privMatch = (s.privateBookings || []).find(
    (b) => normalizeTicketKey(b.referenceId) === cleanRef
  );

  const sessionMatchesRef =
    session &&
    normalizeTicketKey(session.ticketNumber) === cleanRef &&
    (!session.busNumber || normalizeBusNumber(session.busNumber) === code);

  const resolvedSourceType =
    savedMatch
      ? 'online'
      : govtMatch
        ? 'govt'
        : privMatch
          ? 'private'
          : sessionMatchesRef
            ? session.sourceType || 'ticket'
            : cleanRef.startsWith('BKG-')
              ? 'private'
              : cleanRef.startsWith('TKT-')
                ? 'govt'
                : 'ticket';

  const sourceLabel =
    resolvedSourceType === 'online'
      ? 'Online Seat Booking'
      : resolvedSourceType === 'private'
        ? 'Private Passenger List'
        : resolvedSourceType === 'govt'
          ? 'Conductor Ticket Machine'
          : 'Ticket Reference';

  const seatArr = savedMatch?.seatNumbers?.length
    ? savedMatch.seatNumbers
    : sessionMatchesRef && session.seatNumbers?.length
      ? session.seatNumbers
      : [];

  const routeStr = bus
    ? `${bus.origin} -> ${bus.destination}`
    : sessionMatchesRef && session.origin && session.destination
      ? `${session.origin} -> ${session.destination}`
      : '';

  const snapshot = {
    ticketNumber: cleanRef,
    sourceType: String(resolvedSourceType).slice(0, 24),
    sourceLabel: String(sourceLabel).slice(0, 64),
    busNumber: code,
    busDisplayCode: String(bus?.displayCode || session?.busDisplayCode || code).slice(0, 40),
    busType: String(bus?.type || session?.busType || '').slice(0, 24),
    routeSummary: String(routeStr).slice(0, 160),
    departureTime: String(bus?.departureTime || session?.departureTime || '').slice(0, 24),
    travelDate: String(savedMatch?.travelDate || (sessionMatchesRef ? session.travelDate : '') || '').slice(0, 24),
    boardingStop: String(savedMatch?.boardingStop || (sessionMatchesRef ? session.boardingStop : '') || '').slice(0, 120),
    dropStop: String(savedMatch?.dropStop || (sessionMatchesRef ? session.dropStop : '') || '').slice(0, 120),
    seatNumbers: String(seatArr.join(', ')).slice(0, 40),
    ticketHolderName: String(
      savedMatch?.passengerName ||
        govtMatch?.passengerName ||
        privMatch?.passengerName ||
        (sessionMatchesRef ? session.passengerName : '') ||
        passengerName ||
        ''
    ).slice(0, 120),
  };

  if (savedMatch?.totalFare != null) {
    snapshot.totalFare = String(savedMatch.totalFare);
  } else if (sessionMatchesRef && session.totalFare != null) {
    snapshot.totalFare = String(session.totalFare);
  }

  return snapshot;
}

export async function submitExtraTimeRequest(payload) {
  const deviceId = getOrCreateDeviceId();
  const busNumber = normalizeBusNumber(payload.busNumber);
  const activeTicketSession = getPassengerSession();
  const fallbackRef =
    activeTicketSession && normalizeBusNumber(activeTicketSession.busNumber) === busNumber
      ? activeTicketSession.ticketNumber
      : '';
  const passengerRef = normalizeTicketKey(payload.passengerRef || fallbackRef);
  if (passengerRef.length < 4) {
    throw new Error('A valid ticket / booking reference number is required.');
  }
  const passengerName = String(payload.passengerName || '').trim();
  const reason = String(payload.reason || '').trim();
  const minutesRequested = Math.min(30, Math.max(1, Number(payload.minutesRequested) || 5));
  const requestId = generateId('REQ');
  const now = new Date().toISOString();
  const ticketInfo = buildTicketInfoSnapshot(busNumber, passengerRef, passengerName);

  const record = {
    requestId,
    deviceId,
    ownerUid: auth.currentUser?.uid || null,
    passengerRef,
    passengerName,
    busNumber,
    tripCode: payload.tripCode || 'Scheduled Trip',
    reason,
    minutesRequested,
    status: 'Pending',
    verificationStatus: 'Pending',
    verificationSource: 'Awaiting staff verification',
    ticketInfo,
    submittedAt: now,
    decidedAt: null,
    decidedBy: null,
    decidedByUid: null,
    staffNote: '',
    history: [{ status: 'Pending', time: now, note: 'Request submitted by passenger.' }],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (APP_CONFIG.MODE === 'firebase') {
    const path = `extraTimeRequests/${requestId}`;
    try {
      await setDoc(doc(db, 'extraTimeRequests', requestId), record);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  const clientRecord = {
    ...record,
    createdAt: now,
    updatedAt: now,
  };
  setState((draft) => {
    draft.extraTimeRequests = upsertByKey(draft.extraTimeRequests, clientRecord, 'requestId');
    return draft;
  });
  addTrackedRequestId(requestId);
  return clientRecord;
}

export async function fetchRequestStatus(requestId) {
  const id = String(requestId || '').trim().toUpperCase();
  if (!id) return null;
  if (APP_CONFIG.MODE === 'firebase') {
    try {
      const snap = await getDoc(doc(db, 'extraTimeRequests', id));
      if (snap.exists()) {
        const record = snapToObj(snap);
        setState((draft) => {
          draft.extraTimeRequests = upsertByKey(draft.extraTimeRequests, record, 'requestId');
          return draft;
        });
        return record;
      }
      return null;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `extraTimeRequests/${id}`);
    }
  }
  const s = getState();
  return s.extraTimeRequests.find((r) => r.requestId === id) || null;
}

export async function updateExtraTimeStatus(requestId, status, staffNote = '') {
  if (!auth.currentUser?.uid) throw new Error('Staff authentication required.');
  const session = getSession();
  const actor = session ? `${session.name} (${session.staffId})` : 'Bus Staff';
  const now = new Date().toISOString();
  const cleanNote = String(staffNote || '').trim();

  if (APP_CONFIG.MODE === 'firebase') {
    const ref = doc(db, 'extraTimeRequests', requestId);
    const path = `extraTimeRequests/${requestId}`;
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) throw new Error('Extra-time request not found.');
      const current = snapToObj(snap);
      const nextHistory = [
        ...(Array.isArray(current.history) ? current.history.slice(-18) : []),
        {
          status,
          time: now,
          note: cleanNote || `Marked ${status} by ${actor}.`,
        },
      ];
      await updateDoc(ref, {
        status,
        decidedAt: now,
        decidedBy: actor,
        decidedByUid: auth.currentUser.uid,
        staffNote: cleanNote,
        history: nextHistory,
        updatedAt: serverTimestamp(),
      });
      const updated = {
        ...current,
        status,
        decidedAt: now,
        decidedBy: actor,
        decidedByUid: auth.currentUser.uid,
        staffNote: cleanNote,
        history: nextHistory,
      };
      setState((draft) => {
        draft.extraTimeRequests = upsertByKey(draft.extraTimeRequests, updated, 'requestId');
        return draft;
      });
      await logActivityToFirestore(`${actor} marked extra-time request ${requestId} as ${status}`);
      return updated;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
  return null;
}

/* ---------- 7. Emergency Reports ---------- */
export async function submitEmergencyReport(payload) {
  const deviceId = getOrCreateDeviceId();
  const requestId = generateId('EMG');
  const now = new Date().toISOString();
  const busNumber = normalizeBusNumber(payload.busNumber);
  const activeTicketSession = getPassengerSession();
  const fallbackRef =
    activeTicketSession && normalizeBusNumber(activeTicketSession.busNumber) === busNumber
      ? activeTicketSession.ticketNumber
      : '';
  const passengerRef = normalizeTicketKey(payload.passengerRef || fallbackRef);
  if (passengerRef.length < 4) {
    throw new Error('A valid ticket / booking reference number is required.');
  }
  const passengerName = String(payload.passengerName || '').trim();
  const ticketInfo = buildTicketInfoSnapshot(busNumber, passengerRef, passengerName);

  const record = {
    requestId,
    deviceId,
    ownerUid: auth.currentUser?.uid || null,
    busNumber,
    category: String(payload.category || '').trim(),
    description: String(payload.description || '').trim(),
    passengerRef,
    passengerName,
    ticketInfo,
    status: 'Pending',
    submittedAt: now,
    handledAt: null,
    handledBy: null,
    handledByUid: null,
    staffNote: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (APP_CONFIG.MODE === 'firebase') {
    const path = `emergencyReports/${requestId}`;
    try {
      await setDoc(doc(db, 'emergencyReports', requestId), record);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  const clientRecord = { ...record, createdAt: now, updatedAt: now };
  setState((draft) => {
    draft.emergencyReports = upsertByKey(draft.emergencyReports, clientRecord, 'requestId');
    return draft;
  });
  return clientRecord;
}

export async function updateEmergencyStatus(requestId, status, staffNote = '') {
  if (!auth.currentUser?.uid) throw new Error('Staff authentication required.');
  const session = getSession();
  const actor = session ? `${session.name} (${session.staffId})` : 'Bus Staff';
  const now = new Date().toISOString();
  const cleanNote = String(staffNote || '').trim();

  if (APP_CONFIG.MODE === 'firebase') {
    const ref = doc(db, 'emergencyReports', requestId);
    const path = `emergencyReports/${requestId}`;
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) throw new Error('Emergency report not found.');
      const current = snapToObj(snap);
      const patch = {
        status,
        handledAt: now,
        handledBy: actor,
        handledByUid: auth.currentUser.uid,
        updatedAt: serverTimestamp(),
      };
      if (cleanNote) patch.staffNote = cleanNote;
      await updateDoc(ref, patch);

      const updated = {
        ...current,
        status,
        handledAt: now,
        handledBy: actor,
        handledByUid: auth.currentUser.uid,
        staffNote: cleanNote || current.staffNote || '',
      };
      setState((draft) => {
        draft.emergencyReports = upsertByKey(draft.emergencyReports, updated, 'requestId');
        return draft;
      });
      await logActivityToFirestore(`${actor} marked emergency report ${requestId} as ${status}`);
      return updated;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
  return null;
}

/* ---------- 8. Contact Messages ---------- */
export async function submitContactMessage(payload) {
  const id = generateId('MSG');
  const now = new Date().toISOString();
  const entry = {
    id,
    name: String(payload.name || '').trim(),
    email: String(payload.email || '').trim(),
    topic: String(payload.topic || 'General Feedback').trim(),
    message: String(payload.message || '').trim(),
    status: 'Unread',
    submittedAt: now,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (APP_CONFIG.MODE === 'firebase') {
    const path = `contactMessages/${id}`;
    try {
      await setDoc(doc(db, 'contactMessages', id), entry);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  const clientEntry = { ...entry, createdAt: now, updatedAt: now };
  setState((draft) => {
    draft.contactMessages = upsertByKey(draft.contactMessages, clientEntry, 'id');
    return draft;
  });
  return clientEntry;
}

export async function adminUpdateContactMessageStatus(msgId, status) {
  if (APP_CONFIG.MODE !== 'firebase') return null;
  const path = `contactMessages/${msgId}`;
  try {
    const ref = doc(db, 'contactMessages', msgId);
    await updateDoc(ref, {
      status,
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(ref);
    const updated = snap.exists() ? snapToObj(snap) : { id: msgId, status };
    setState((draft) => {
      draft.contactMessages = upsertByKey(draft.contactMessages, updated, 'id');
      return draft;
    });
    await logActivityToFirestore(`Marked contact message ${msgId} as ${status}`);
    return updated;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function adminDeleteContactMessage(msgId) {
  if (APP_CONFIG.MODE !== 'firebase') return;
  const path = `contactMessages/${msgId}`;
  try {
    await deleteDoc(doc(db, 'contactMessages', msgId));
    setState((draft) => {
      draft.contactMessages = (draft.contactMessages || []).filter((m) => m.id !== msgId);
      return draft;
    });
    await logActivityToFirestore(`Deleted contact message ${msgId}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/* ---------- 9. Verification Sync (Ticket Machine & Private List) ---------- */
async function reverifyMatchingRequestsFirestore(busNumber, refId, sourceLabel) {
  const code = normalizeBusNumber(busNumber);
  const ref = String(refId || '').trim().toUpperCase();
  const now = new Date().toISOString();
  let matched = 0;

  try {
    const snap = await getDocs(
      query(collection(db, 'extraTimeRequests'), where('busNumber', '==', code))
    );
    for (const d of snap.docs) {
      const req = snapToObj(d);
      if (
        String(req.passengerRef || '').trim().toUpperCase() === ref &&
        req.verificationStatus !== 'Verified' &&
        !['Approved', 'Declined'].includes(req.status)
      ) {
        const nextHistory = [
          ...(Array.isArray(req.history) ? req.history.slice(-18) : []),
          {
            status: req.status,
            time: now,
            note: `Automatically verified via ${sourceLabel}.`,
          },
        ];
        await updateDoc(d.ref, {
          verificationStatus: 'Verified',
          verificationSource: sourceLabel,
          history: nextHistory,
          updatedAt: serverTimestamp(),
        });
        matched += 1;
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'extraTimeRequests');
  }
  return matched;
}

export async function staffIssueGovtTicket({ busNumber, ticketId, passengerName }) {
  const code = normalizeBusNumber(busNumber);
  const ticketCode = normalizeTicketKey(ticketId);
  const name = String(passengerName || '').trim();
  if (!code || !ticketCode || !name) {
    throw new Error('Bus number, ticket ID, and passenger name are required.');
  }
  if (!auth.currentUser?.uid) throw new Error('Staff authentication required.');

  const docId = `${code}_${ticketCode}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  const now = new Date().toISOString();
  const path = `govtTicketFeed/${docId}`;

  try {
    const existing = await getDoc(doc(db, 'govtTicketFeed', docId));
    if (existing.exists()) {
      throw new Error(`Ticket ID ${ticketCode} already exists for bus ${code}.`);
    }
    const lookupRef = doc(db, 'ticketLookups', ticketCode);
    const existingLookup = await getDoc(lookupRef);
    const batch = writeBatch(db);
    batch.set(doc(db, 'govtTicketFeed', docId), {
      id: docId,
      busNumber: code,
      ticketId: ticketCode,
      passengerName: name,
      issuedAt: now,
      issuedByUid: auth.currentUser.uid,
      createdAt: serverTimestamp(),
    });
    batch.set(lookupRef, {
      ticketKey: ticketCode,
      busNumber: code,
      sourceType: 'govt',
      active: true,
      createdAt: existingLookup.exists()
        ? existingLookup.data().createdAt || serverTimestamp()
        : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    const verifiedCount = await reverifyMatchingRequestsFirestore(
      code,
      ticketCode,
      'Conductor ticket machine'
    );
    await logActivityToFirestore(
      `Ticket ${ticketCode} issued on ${code}${verifiedCount ? ` (auto-verified ${verifiedCount} request)` : ''}`
    );
    await hydrateStaffInbox();
    return { busNumber: code, ticketId: ticketCode, passengerName: name, issuedAt: now, verifiedCount };
  } catch (error) {
    if (error.message?.includes('already exists')) throw error;
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function staffAddPrivateBooking({ busNumber, referenceId, passengerName }) {
  const code = normalizeBusNumber(busNumber);
  const refCode = normalizeTicketKey(referenceId);
  const name = String(passengerName || '').trim();
  if (!code || !refCode || !name) {
    throw new Error('Bus number, booking reference, and passenger name are required.');
  }
  if (!auth.currentUser?.uid) throw new Error('Staff authentication required.');

  const docId = `${code}_${refCode}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  const now = new Date().toISOString();
  const path = `privateBookings/${docId}`;

  try {
    const existing = await getDoc(doc(db, 'privateBookings', docId));
    if (existing.exists()) {
      throw new Error(`Booking reference ${refCode} already exists for bus ${code}.`);
    }
    const lookupRef = doc(db, 'ticketLookups', refCode);
    const existingLookup = await getDoc(lookupRef);
    const batch = writeBatch(db);
    batch.set(doc(db, 'privateBookings', docId), {
      id: docId,
      busNumber: code,
      referenceId: refCode,
      passengerName: name,
      addedAt: now,
      addedByUid: auth.currentUser.uid,
      createdAt: serverTimestamp(),
    });
    batch.set(lookupRef, {
      ticketKey: refCode,
      busNumber: code,
      sourceType: 'private',
      active: true,
      createdAt: existingLookup.exists()
        ? existingLookup.data().createdAt || serverTimestamp()
        : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    const verifiedCount = await reverifyMatchingRequestsFirestore(
      code,
      refCode,
      'Private passenger booking list'
    );
    await logActivityToFirestore(
      `Private booking ${refCode} added to ${code}${verifiedCount ? ` (auto-verified ${verifiedCount} request)` : ''}`
    );
    await hydrateStaffInbox();
    return { busNumber: code, referenceId: refCode, passengerName: name, addedAt: now, verifiedCount };
  } catch (error) {
    if (error.message?.includes('already exists')) throw error;
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/* ---------- 10. Admin CRUD Operations ---------- */
export async function adminSaveBus(busData, existingId = null) {
  const num = normalizeBusNumber(busData.busNumber);
  if (!num) throw new Error('Bus number is required.');
  if (!getAdminSession()) throw new Error('Administrator authentication required.');

  const s = getState();
  const conflict = s.buses.find(
    (b) => normalizeBusNumber(b.busNumber) === num && b.id !== existingId
  );
  if (conflict) throw new Error(`Bus number ${num} already exists.`);

  if (busData.driverId) {
    const otherBus = s.buses.find((b) => b.driverId === busData.driverId && b.id !== existingId);
    if (otherBus) {
      throw new Error(`Driver ${busData.driverId} is already assigned to bus ${otherBus.busNumber}.`);
    }
  }
  if (busData.conductorId) {
    const otherBus = s.buses.find(
      (b) => b.conductorId === busData.conductorId && b.id !== existingId
    );
    if (otherBus) {
      throw new Error(
        `Conductor ${busData.conductorId} is already assigned to bus ${otherBus.busNumber}.`
      );
    }
  }

  const prevBus = existingId ? s.buses.find((b) => b.id === existingId) : null;
  const targetBusDocId = prevBus ? normalizeBusNumber(prevBus.busNumber) : num;
  const driverObj = busData.driverId ? s.drivers.find((d) => d.id === busData.driverId) : null;
  const condObj = busData.conductorId ? s.conductors.find((c) => c.id === busData.conductorId) : null;

  const busDocRef = doc(db, 'buses', targetBusDocId);
  let createdAtVal = serverTimestamp();
  if (prevBus) {
    const existingSnap = await getDoc(busDocRef);
    if (existingSnap.exists()) {
      createdAtVal = existingSnap.data().createdAt || serverTimestamp();
    }
  }

  const busType = busData.type || 'Government';
  const prevDp = prevBus?.destinationProgress || {};
  const resolvedTotalDist = Number(busData.totalDistanceKm ?? prevDp.totalDistanceKm) || 120;
  const resolvedQrPhoto =
    busData.qrPhotoUrl !== undefined
      ? String(busData.qrPhotoUrl || '').trim()
      : String(prevBus?.qrPhotoUrl || '').trim();

  const resolvedBookingMode = BOOKING_MODES.includes(busData.bookingMode)
    ? busData.bookingMode
    : BOOKING_MODES.includes(prevBus?.bookingMode)
      ? prevBus.bookingMode
      : 'Booking';
  const resolvedServiceScope = SERVICE_SCOPES.includes(busData.serviceScope)
    ? busData.serviceScope
    : SERVICE_SCOPES.includes(prevBus?.serviceScope)
      ? prevBus.serviceScope
      : 'Inter-District';
  const resolvedPlatformBay = String(
    busData.platformBay !== undefined ? busData.platformBay : prevBus?.platformBay || ''
  )
    .trim()
    .slice(0, 40);
  const resolvedFrequencyNote = String(
    busData.frequencyNote !== undefined ? busData.frequencyNote : prevBus?.frequencyNote || ''
  )
    .trim()
    .slice(0, 80);

  const busRecord = {
    id: prevBus?.id || generateId('BUS'),
    busNumber: targetBusDocId,
    displayCode: String(busData.displayCode || prevBus?.displayCode || num).trim(),
    type: busType,
    bookingMode: resolvedBookingMode,
    serviceScope: resolvedServiceScope,
    platformBay: resolvedPlatformBay,
    frequencyNote: resolvedFrequencyNote,
    origin: String(busData.origin || '').trim(),
    destination: String(busData.destination || '').trim(),
    departureTime: busData.departureTime || '08:00',
    tripStatus: busData.tripStatus || 'On Time',
    activeTripCode: prevBus?.activeTripCode || `TRP-${targetBusDocId.slice(-4)}`,
    routeId: busData.routeId || '',
    driverId: busData.driverId || '',
    conductorId: busData.conductorId || '',
    driverSummary: buildDriverSummary(driverObj),
    conductorSummary: buildConductorSummary(condObj),
    active: Boolean(busData.active),
    qrActive: prevBus ? Boolean(prevBus.qrActive) : true,
    qrPhotoUrl: resolvedQrPhoto,
    destinationProgress:
      busType === 'Private'
        ? {
            totalDistanceKm: resolvedTotalDist,
            remainingDistanceKm:
              busData.remainingDistanceKm !== undefined
                ? Number(busData.remainingDistanceKm)
                : prevDp.remainingDistanceKm ?? resolvedTotalDist,
            eta: String(busData.eta ?? prevDp.eta ?? 'Pending GPS').trim(),
            breakLocation: String(
              busData.breakLocation ?? prevDp.breakLocation ?? 'Highway Rest Plaza'
            ).trim(),
            breakTime: String(busData.breakTime ?? prevDp.breakTime ?? '10:30').trim(),
            breakDurationMin:
              Number(busData.breakDurationMin ?? prevDp.breakDurationMin) || 20,
            breakDistanceKm: prevDp.breakDistanceKm ?? null,
            breakEtaMin: prevDp.breakEtaMin ?? null,
          }
        : null,
    ticketConfig: prevBus?.ticketConfig || null,
    createdAt: createdAtVal,
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(busDocRef, busRecord);

    const depBatch = writeBatch(db);
    if (!prevBus) {
      depBatch.set(doc(db, 'locations', targetBusDocId), defaultLocationForBus(targetBusDocId));
    }

    const syncMemberRosterBus = async (member, busCode) => {
      if (!member) return;
      if (member.email) {
        const ref = doc(db, 'staffRoster', emailToKey(member.email));
        const snap = await getDoc(ref);
        if (snap.exists()) {
          depBatch.update(ref, { assignedBusNumber: busCode, updatedAt: serverTimestamp() });
        }
      }
      const pKey = phoneToKey(member.phone);
      if (pKey) {
        const pRef = doc(db, 'staffPhoneRoster', pKey);
        const pSnap = await getDoc(pRef);
        if (pSnap.exists()) {
          depBatch.update(pRef, { assignedBusNumber: busCode, updatedAt: serverTimestamp() });
        }
      }
    };

    const prevDriverId = prevBus?.driverId || '';
    const prevCondId = prevBus?.conductorId || '';
    if (prevDriverId && prevDriverId !== busRecord.driverId) {
      const oldD = s.drivers.find((x) => x.id === prevDriverId);
      if (oldD) {
        depBatch.update(doc(db, 'drivers', oldD.id), {
          assignedBusNumber: '',
          updatedAt: serverTimestamp(),
        });
        await syncMemberRosterBus(oldD, '');
      }
    }
    if (prevCondId && prevCondId !== busRecord.conductorId) {
      const oldC = s.conductors.find((x) => x.id === prevCondId);
      if (oldC) {
        depBatch.update(doc(db, 'conductors', oldC.id), {
          assignedBusNumber: '',
          updatedAt: serverTimestamp(),
        });
        await syncMemberRosterBus(oldC, '');
      }
    }
    if (driverObj) {
      depBatch.update(doc(db, 'drivers', driverObj.id), {
        assignedBusNumber: targetBusDocId,
        updatedAt: serverTimestamp(),
      });
      await syncMemberRosterBus(driverObj, targetBusDocId);
    }
    if (condObj) {
      depBatch.update(doc(db, 'conductors', condObj.id), {
        assignedBusNumber: targetBusDocId,
        updatedAt: serverTimestamp(),
      });
      await syncMemberRosterBus(condObj, targetBusDocId);
    }

    await depBatch.commit();
    await logActivityToFirestore(
      `${prevBus ? 'Updated' : 'Added'} bus ${targetBusDocId} (${busRecord.type})`
    );
    await hydrateAdminState();
    return busRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `buses/${targetBusDocId}`);
  }
}

export async function adminDeleteBus(busId) {
  const s = getState();
  const bus = s.buses.find((b) => b.id === busId);
  if (!bus) return;
  const busNum = normalizeBusNumber(bus.busNumber);

  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'buses', busNum));
    batch.delete(doc(db, 'locations', busNum));

    const unassignPhoneRoster = async (member) => {
      const pKey = phoneToKey(member.phone);
      if (pKey) {
        const pRef = doc(db, 'staffPhoneRoster', pKey);
        const pSnap = await getDoc(pRef);
        if (pSnap.exists()) {
          batch.update(pRef, { assignedBusNumber: '', updatedAt: serverTimestamp() });
        }
      }
    };

    for (const d of s.drivers) {
      if (d.id === bus.driverId || normalizeBusNumber(d.assignedBusNumber) === busNum) {
        batch.update(doc(db, 'drivers', d.id), {
          assignedBusNumber: '',
          updatedAt: serverTimestamp(),
        });
        if (d.email) {
          batch.update(doc(db, 'staffRoster', emailToKey(d.email)), {
            assignedBusNumber: '',
            updatedAt: serverTimestamp(),
          });
        }
        await unassignPhoneRoster(d);
      }
    }

    for (const c of s.conductors) {
      if (c.id === bus.conductorId || normalizeBusNumber(c.assignedBusNumber) === busNum) {
        batch.update(doc(db, 'conductors', c.id), {
          assignedBusNumber: '',
          updatedAt: serverTimestamp(),
        });
        if (c.email) {
          batch.update(doc(db, 'staffRoster', emailToKey(c.email)), {
            assignedBusNumber: '',
            updatedAt: serverTimestamp(),
          });
        }
        await unassignPhoneRoster(c);
      }
    }

    (s.assignments || []).forEach((a) => {
      if (normalizeBusNumber(a.busNumber) === busNum) {
        batch.delete(doc(db, 'assignments', a.id));
      }
    });

    await batch.commit();
    await logActivityToFirestore(
      `Removed bus ${busNum}; assigned driver and conductor marked unassigned`
    );
    await hydrateAdminState();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `buses/${busNum}`);
  }
}

export async function adminToggleBusActive(busId) {
  const s = getState();
  const bus = s.buses.find((b) => b.id === busId);
  if (!bus) return null;
  const busNum = normalizeBusNumber(bus.busNumber);
  const nextActive = !bus.active;

  try {
    await updateDoc(doc(db, 'buses', busNum), {
      active: nextActive,
      updatedAt: serverTimestamp(),
    });
    await logActivityToFirestore(`${nextActive ? 'Activated' : 'Deactivated'} bus ${busNum}`);
    await hydrateAdminState();
    return { ...bus, active: nextActive };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `buses/${busNum}`);
  }
}

export async function adminSaveDriver(driverData, existingId = null) {
  const id = String(driverData.id || '').trim().toUpperCase();
  if (!id) throw new Error('Driver ID is required.');
  const s = getState();

  if (!existingId && s.drivers.some((d) => d.id.toUpperCase() === id)) {
    throw new Error(`Driver ID ${id} already exists.`);
  }
  if (s.conductors.some((c) => c.id.toUpperCase() === id)) {
    throw new Error(`ID ${id} is already used by a conductor.`);
  }
  assertUniqueStaffContact(s, {
    email: driverData.email,
    phone: driverData.phone,
    excludeId: existingId,
  });

  const targetId = existingId || id;
  const targetBusNum = normalizeBusNumber(driverData.assignedBusNumber);
  if (targetBusNum) {
    const targetBus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
    if (targetBus && targetBus.driverId && targetBus.driverId !== targetId) {
      throw new Error(`Bus ${targetBus.busNumber} already has driver ${targetBus.driverId} assigned.`);
    }
  }

  const prevDriver = existingId ? s.drivers.find((d) => d.id === existingId) : null;
  const driverRef = doc(db, 'drivers', targetId);
  let createdAtVal = serverTimestamp();
  if (prevDriver) {
    const snap = await getDoc(driverRef);
    if (snap.exists()) createdAtVal = snap.data().createdAt || serverTimestamp();
  }

  const email = normalizeEmail(driverData.email);
  const emailKey = emailToKey(email);
  const photoUrl =
    driverData.photoUrl !== undefined
      ? String(driverData.photoUrl || '').trim()
      : String(prevDriver?.photoUrl || '').trim();
  const driverRecord = {
    id: targetId,
    fullName: String(driverData.fullName || '').trim(),
    phone: String(driverData.phone || '').trim(),
    email,
    licenceStatus: driverData.licenceStatus || 'Pending',
    assignedBusNumber: targetBusNum,
    photoUrl,
    status: driverData.status || 'Active',
    createdAt: createdAtVal,
    updatedAt: serverTimestamp(),
  };

  const phoneKey = phoneToKey(driverRecord.phone);
  let rosterCreatedAt = serverTimestamp();
  if (emailKey) {
    const rSnap = await getDoc(doc(db, 'staffRoster', emailKey));
    if (rSnap.exists()) rosterCreatedAt = rSnap.data().createdAt || serverTimestamp();
  }
  let phoneRosterCreatedAt = serverTimestamp();
  if (phoneKey) {
    const prSnap = await getDoc(doc(db, 'staffPhoneRoster', phoneKey));
    if (prSnap.exists()) phoneRosterCreatedAt = prSnap.data().createdAt || serverTimestamp();
  }

  try {
    const batch = writeBatch(db);
    batch.set(driverRef, driverRecord);

    if (prevDriver?.email && emailToKey(prevDriver.email) !== emailKey) {
      batch.delete(doc(db, 'staffRoster', emailToKey(prevDriver.email)));
    }
    if (emailKey) {
      batch.set(doc(db, 'staffRoster', emailKey), {
        emailKey,
        email,
        staffId: targetId,
        staffType: 'Driver',
        fullName: driverRecord.fullName,
        assignedBusNumber: targetBusNum,
        status: driverRecord.status,
        createdAt: rosterCreatedAt,
        updatedAt: serverTimestamp(),
      });
    }

    if (prevDriver?.phone && phoneToKey(prevDriver.phone) !== phoneKey) {
      batch.delete(doc(db, 'staffPhoneRoster', phoneToKey(prevDriver.phone)));
    }
    if (phoneKey) {
      batch.set(doc(db, 'staffPhoneRoster', phoneKey), {
        phoneKey,
        phone: driverRecord.phone,
        email,
        staffId: targetId,
        staffType: 'Driver',
        fullName: driverRecord.fullName,
        assignedBusNumber: targetBusNum,
        status: driverRecord.status,
        createdAt: phoneRosterCreatedAt,
        updatedAt: serverTimestamp(),
      });
    }

    const prevBusNum = normalizeBusNumber(prevDriver?.assignedBusNumber);
    if (prevBusNum && prevBusNum !== targetBusNum) {
      const oldBus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === prevBusNum);
      if (oldBus && oldBus.driverId === targetId) {
        batch.update(doc(db, 'buses', prevBusNum), {
          driverId: '',
          driverSummary: null,
          updatedAt: serverTimestamp(),
        });
      }
    }
    if (targetBusNum) {
      const bus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
      if (bus) {
        batch.update(doc(db, 'buses', targetBusNum), {
          driverId: targetId,
          driverSummary: buildDriverSummary(driverRecord),
          updatedAt: serverTimestamp(),
        });
      }
    }

    await batch.commit();
    await logActivityToFirestore(
      `${existingId ? 'Updated' : 'Added'} driver ${driverRecord.fullName} (${targetId})`
    );
    await hydrateAdminState();
    return driverRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `drivers/${targetId}`);
  }
}

export async function adminDeleteDriver(driverId) {
  const s = getState();
  const target = s.drivers.find((d) => d.id === driverId);
  if (!target) return;

  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'drivers', driverId));
    if (target.email) {
      batch.delete(doc(db, 'staffRoster', emailToKey(target.email)));
    }
    if (target.phone) {
      const pKey = phoneToKey(target.phone);
      if (pKey) batch.delete(doc(db, 'staffPhoneRoster', pKey));
    }
    s.buses.forEach((b) => {
      if (b.driverId === driverId) {
        batch.update(doc(db, 'buses', normalizeBusNumber(b.busNumber)), {
          driverId: '',
          driverSummary: null,
          updatedAt: serverTimestamp(),
        });
      }
    });
    await batch.commit();
    await logActivityToFirestore(`Deleted driver ${target.fullName} (${driverId})`);
    await hydrateAdminState();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `drivers/${driverId}`);
  }
}

export async function adminSaveConductor(condData, existingId = null) {
  const id = String(condData.id || '').trim().toUpperCase();
  if (!id) throw new Error('Conductor ID is required.');
  const s = getState();

  if (!existingId && s.conductors.some((c) => c.id.toUpperCase() === id)) {
    throw new Error(`Conductor ID ${id} already exists.`);
  }
  if (s.drivers.some((d) => d.id.toUpperCase() === id)) {
    throw new Error(`ID ${id} is already used by a driver.`);
  }
  assertUniqueStaffContact(s, {
    email: condData.email,
    phone: condData.phone,
    excludeId: existingId,
  });

  const targetId = existingId || id;
  const targetBusNum = normalizeBusNumber(condData.assignedBusNumber);
  if (targetBusNum) {
    const targetBus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
    if (targetBus && targetBus.conductorId && targetBus.conductorId !== targetId) {
      throw new Error(
        `Bus ${targetBus.busNumber} already has conductor ${targetBus.conductorId} assigned.`
      );
    }
  }

  const prevCond = existingId ? s.conductors.find((c) => c.id === existingId) : null;
  const condRef = doc(db, 'conductors', targetId);
  let createdAtVal = serverTimestamp();
  if (prevCond) {
    const snap = await getDoc(condRef);
    if (snap.exists()) createdAtVal = snap.data().createdAt || serverTimestamp();
  }

  const email = normalizeEmail(condData.email);
  const emailKey = emailToKey(email);
  const photoUrl =
    condData.photoUrl !== undefined
      ? String(condData.photoUrl || '').trim()
      : String(prevCond?.photoUrl || '').trim();
  const condRecord = {
    id: targetId,
    fullName: String(condData.fullName || '').trim(),
    phone: String(condData.phone || '').trim(),
    email,
    assignedBusNumber: targetBusNum,
    photoUrl,
    status: condData.status || 'Active',
    verificationStatus: condData.verificationStatus || 'Verified',
    createdAt: createdAtVal,
    updatedAt: serverTimestamp(),
  };

  const phoneKey = phoneToKey(condRecord.phone);
  let rosterCreatedAt = serverTimestamp();
  if (emailKey) {
    const rSnap = await getDoc(doc(db, 'staffRoster', emailKey));
    if (rSnap.exists()) rosterCreatedAt = rSnap.data().createdAt || serverTimestamp();
  }
  let phoneRosterCreatedAt = serverTimestamp();
  if (phoneKey) {
    const prSnap = await getDoc(doc(db, 'staffPhoneRoster', phoneKey));
    if (prSnap.exists()) phoneRosterCreatedAt = prSnap.data().createdAt || serverTimestamp();
  }

  try {
    const batch = writeBatch(db);
    batch.set(condRef, condRecord);

    if (prevCond?.email && emailToKey(prevCond.email) !== emailKey) {
      batch.delete(doc(db, 'staffRoster', emailToKey(prevCond.email)));
    }
    if (emailKey) {
      batch.set(doc(db, 'staffRoster', emailKey), {
        emailKey,
        email,
        staffId: targetId,
        staffType: 'Conductor',
        fullName: condRecord.fullName,
        assignedBusNumber: targetBusNum,
        status: condRecord.status,
        createdAt: rosterCreatedAt,
        updatedAt: serverTimestamp(),
      });
    }

    if (prevCond?.phone && phoneToKey(prevCond.phone) !== phoneKey) {
      batch.delete(doc(db, 'staffPhoneRoster', phoneToKey(prevCond.phone)));
    }
    if (phoneKey) {
      batch.set(doc(db, 'staffPhoneRoster', phoneKey), {
        phoneKey,
        phone: condRecord.phone,
        email,
        staffId: targetId,
        staffType: 'Conductor',
        fullName: condRecord.fullName,
        assignedBusNumber: targetBusNum,
        status: condRecord.status,
        createdAt: phoneRosterCreatedAt,
        updatedAt: serverTimestamp(),
      });
    }

    const prevBusNum = normalizeBusNumber(prevCond?.assignedBusNumber);
    if (prevBusNum && prevBusNum !== targetBusNum) {
      const oldBus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === prevBusNum);
      if (oldBus && oldBus.conductorId === targetId) {
        batch.update(doc(db, 'buses', prevBusNum), {
          conductorId: '',
          conductorSummary: null,
          updatedAt: serverTimestamp(),
        });
      }
    }
    if (targetBusNum) {
      const bus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === targetBusNum);
      if (bus) {
        batch.update(doc(db, 'buses', targetBusNum), {
          conductorId: targetId,
          conductorSummary: buildConductorSummary(condRecord),
          updatedAt: serverTimestamp(),
        });
      }
    }

    await batch.commit();
    await logActivityToFirestore(
      `${existingId ? 'Updated' : 'Added'} conductor ${condRecord.fullName} (${targetId})`
    );
    await hydrateAdminState();
    return condRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `conductors/${targetId}`);
  }
}

export async function adminDeleteConductor(condId) {
  const s = getState();
  const target = s.conductors.find((c) => c.id === condId);
  if (!target) return;

  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'conductors', condId));
    if (target.email) {
      batch.delete(doc(db, 'staffRoster', emailToKey(target.email)));
    }
    if (target.phone) {
      const pKey = phoneToKey(target.phone);
      if (pKey) batch.delete(doc(db, 'staffPhoneRoster', pKey));
    }
    s.buses.forEach((b) => {
      if (b.conductorId === condId) {
        batch.update(doc(db, 'buses', normalizeBusNumber(b.busNumber)), {
          conductorId: '',
          conductorSummary: null,
          updatedAt: serverTimestamp(),
        });
      }
    });
    await batch.commit();
    await logActivityToFirestore(`Deleted conductor ${target.fullName} (${condId})`);
    await hydrateAdminState();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `conductors/${condId}`);
  }
}

export async function adminSaveRoute(routeData, existingId = null) {
  const targetId = existingId || generateId('RTE');
  const routeRef = doc(db, 'routes', targetId);
  let createdAtVal = serverTimestamp();

  try {
    if (existingId) {
      const snap = await getDoc(routeRef);
      if (!snap.exists()) throw new Error('Route not found.');
      createdAtVal = snap.data().createdAt || serverTimestamp();
    }
    const cleanStops = (Array.isArray(routeData.stops) ? routeData.stops : [])
      .slice(0, 50)
      .filter((st) => st && typeof st === 'object' && String(st.name || '').trim())
      .map((st, idx) => {
        const isBreak = Boolean(st.isBreakStop);
        const rawStay = Number(st.breakDurationMin);
        const stayMin =
          isBreak && Number.isFinite(rawStay)
            ? Math.max(1, Math.min(180, Math.round(rawStay)))
            : isBreak
              ? 15
              : null;
        return {
          ...st,
          id: String(st.id || `st-${Date.now()}-${idx}`).slice(0, 128),
          name: String(st.name).trim().slice(0, 160),
          isBreakStop: isBreak,
          breakDurationMin: stayMin,
        };
      });
    const routeRecord = {
      id: targetId,
      name: String(routeData.name || '').trim(),
      origin: String(routeData.origin || '').trim(),
      destination: String(routeData.destination || '').trim(),
      distanceKm: Math.max(0, Number(routeData.distanceKm) || 0),
      stops: cleanStops,
      createdAt: createdAtVal,
      updatedAt: serverTimestamp(),
    };
    await setDoc(routeRef, routeRecord);
    await logActivityToFirestore(
      `${existingId ? 'Updated' : 'Created'} route ${routeRecord.name}`
    );
    await hydrateAdminState();
    return routeRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `routes/${targetId}`);
  }
}

export function getRouteAuditSync(routeId) {
  if (!routeId) return null;
  const list = getState().routeAudits || [];
  return list.find((a) => a.routeId === routeId || a.id === routeId) || null;
}

export async function adminCheckRouteWithAi(routeInput, { routeId = null, saveToFirestore = true } = {}) {
  if (!getAdminSession() || !auth.currentUser) {
    throw new Error('Administrator authentication required.');
  }

  const origin = String(routeInput?.origin || '').trim().slice(0, 160);
  const destination = String(routeInput?.destination || '').trim().slice(0, 160);
  const routeName = String(routeInput?.name || routeInput?.routeName || `${origin} – ${destination}`)
    .trim()
    .slice(0, 160);
  const distanceNum = Number(routeInput?.distanceKm);
  const distanceKm =
    Number.isFinite(distanceNum) && distanceNum >= 0
      ? Math.min(20000, Math.round(distanceNum * 10) / 10)
      : 0;

  if (!origin || !destination) {
    throw new Error('Enter both starting point and destination before running AI check.');
  }

  const stops = Array.isArray(routeInput?.stops)
    ? routeInput.stops
        .slice(0, 50)
        .map((st) => ({
          name: String(typeof st === 'string' ? st : st?.name || '').trim().slice(0, 160),
          distanceKm:
            st && typeof st === 'object' && st.distanceKm != null && st.distanceKm !== ''
              ? Number(st.distanceKm)
              : null,
          eta: st && typeof st === 'object' && st.eta ? String(st.eta).trim().slice(0, 24) : null,
        }))
        .filter((st) => Boolean(st.name))
    : [];

  const res = await fetch('/api/ai/check-route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      routeName,
      origin,
      destination,
      distanceKm,
      stops,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || 'AI route checker is temporarily unavailable.');
  }

  const verdict = ['correct', 'warning', 'wrong'].includes(data.verdict) ? data.verdict : 'warning';
  const confidence = ['high', 'medium', 'low'].includes(data.confidence) ? data.confidence : 'medium';
  const estimatedDistanceKm =
    data.estimatedDistanceKm != null && Number.isFinite(Number(data.estimatedDistanceKm))
      ? Math.max(0, Math.min(20000, Math.round(Number(data.estimatedDistanceKm) * 10) / 10))
      : null;
  const differenceKm =
    estimatedDistanceKm !== null
      ? Math.max(-20000, Math.min(20000, Math.round((distanceKm - estimatedDistanceKm) * 10) / 10))
      : null;
  const issues = Array.isArray(data.issues)
    ? data.issues.slice(0, 15).map((s) => String(s || '').trim().slice(0, 220)).filter(Boolean)
    : [];
  const suggestedStopsOrder = Array.isArray(data.suggestedStopsOrder)
    ? data.suggestedStopsOrder.slice(0, 50).map((s) => String(s || '').trim().slice(0, 160)).filter(Boolean)
    : [];
  const auditId = routeId ? String(routeId).trim() : '';
  const checkedAt = String(data.checkedAt || new Date().toISOString()).slice(0, 64);

  const clientAudit = {
    id: auditId || `TEMP-${Date.now()}`,
    routeId: auditId || 'UNSAVED',
    routeName,
    origin,
    destination,
    enteredDistanceKm: distanceKm,
    estimatedDistanceKm,
    differenceKm,
    verdict,
    routeCorrect: Boolean(data.routeCorrect),
    distanceCorrect: Boolean(data.distanceCorrect),
    confidence,
    summary: String(data.summary || 'AI route audit completed.').trim().slice(0, 600),
    issues,
    suggestedStopsOrder,
    model: String(data.model || 'gemini-helium').slice(0, 64),
    checkedAt,
    checkedByUid: auth.currentUser.uid,
  };

  if (saveToFirestore && auditId && APP_CONFIG.MODE === 'firebase') {
    const auditRef = doc(db, 'routeAudits', auditId);
    try {
      let createdAtVal = serverTimestamp();
      const existingSnap = await getDoc(auditRef);
      if (existingSnap.exists()) {
        createdAtVal = existingSnap.data().createdAt || serverTimestamp();
      }
      const firestoreDoc = {
        ...clientAudit,
        createdAt: createdAtVal,
        updatedAt: serverTimestamp(),
      };
      await setDoc(auditRef, firestoreDoc);
      setState((draft) => {
        const list = Array.isArray(draft.routeAudits) ? draft.routeAudits : [];
        draft.routeAudits = [clientAudit, ...list.filter((a) => a.id !== auditId && a.routeId !== auditId)];
        return draft;
      });
      await logActivityToFirestore(
        `AI audited route ${routeName}: ${verdict.toUpperCase()} (${distanceKm} km entered vs ~${estimatedDistanceKm ?? '?'} km est.)`
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `routeAudits/${auditId}`);
    }
  }

  return clientAudit;
}

export async function adminRearrangeRouteWithAi(routeInput) {
  if (!getAdminSession() || !auth.currentUser) {
    throw new Error('Administrator authentication required.');
  }

  const origin = String(routeInput?.origin || '').trim().slice(0, 160);
  const destination = String(routeInput?.destination || '').trim().slice(0, 160);
  const routeName = String(routeInput?.name || routeInput?.routeName || `${origin} – ${destination}`)
    .trim()
    .slice(0, 160);
  const distanceNum = Number(routeInput?.distanceKm);
  const distanceKm =
    Number.isFinite(distanceNum) && distanceNum >= 0
      ? Math.min(20000, Math.round(distanceNum * 10) / 10)
      : 0;
  const departureTime = String(routeInput?.departureTime || '08:00').trim().slice(0, 24);

  if (!origin || !destination) {
    throw new Error('Enter both starting point and destination before rearranging with AI.');
  }

  const rawStops = Array.isArray(routeInput?.stops) ? routeInput.stops.slice(0, 50) : [];
  const stopsPayload = rawStops
    .map((st) => ({
      name: String(typeof st === 'string' ? st : st?.name || '').trim().slice(0, 160),
      distanceKm:
        st && typeof st === 'object' && st.distanceKm != null && st.distanceKm !== ''
          ? Number(st.distanceKm)
          : null,
      eta: st && typeof st === 'object' && st.eta ? String(st.eta).trim().slice(0, 24) : '',
    }))
    .filter((st) => Boolean(st.name));

  const res = await fetch('/api/ai/rearrange-route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      routeName,
      origin,
      destination,
      distanceKm,
      departureTime,
      stops: stopsPayload,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || 'AI route arranger is temporarily unavailable.');
  }

  const returnedStops = Array.isArray(data.orderedStops) ? data.orderedStops : [];
  const mappedStops = returnedStops.slice(0, 50).map((st, idx) => {
    const orig =
      Number.isInteger(st.originalIndex) && rawStops[st.originalIndex]
        ? rawStops[st.originalIndex]
        : null;
    const isStart = idx === 0;
    const isEnd = idx === returnedStops.length - 1 && returnedStops.length > 1;
    const distNum = Number(st.distanceKm);
    return {
      ...(orig && typeof orig === 'object' ? orig : {}),
      id: (orig && typeof orig === 'object' && orig.id) || `st-${Date.now()}-${idx}`,
      name: String(st.name || (isStart ? origin : isEnd ? destination : `Stop ${idx}`)).trim().slice(0, 160),
      distanceKm:
        Number.isFinite(distNum) && distNum >= 0
          ? Math.min(20000, Math.round(distNum * 10) / 10)
          : isStart
            ? 0
            : null,
      eta: String(st.eta || (orig && typeof orig === 'object' ? orig.eta : '') || 'TBD').trim().slice(0, 24) || 'TBD',
      state: (orig && typeof orig === 'object' && orig.state) || (isStart ? 'current' : 'upcoming'),
    };
  });

  const totalDistanceKm =
    Number.isFinite(Number(data.totalDistanceKm)) && Number(data.totalDistanceKm) >= 0
      ? Math.min(20000, Math.round(Number(data.totalDistanceKm) * 10) / 10)
      : distanceKm;

  return {
    routeName: String(data.routeName || routeName).trim().slice(0, 160),
    origin,
    destination,
    previousDistanceKm: distanceKm,
    totalDistanceKm,
    orderedStops: mappedStops,
    changedOrder: Boolean(data.changedOrder),
    changedDistance: Boolean(data.changedDistance),
    confidence: ['high', 'medium', 'low'].includes(data.confidence) ? data.confidence : 'medium',
    summary: String(data.summary || 'AI rearranged stops and updated distances.').trim().slice(0, 580),
    model: String(data.model || 'gemini-helium').slice(0, 64),
    rearrangedAt: String(data.rearrangedAt || new Date().toISOString()).slice(0, 64),
  };
}

export async function adminApplyRearrangedRoute(route, rearranged) {
  if (!route?.id) throw new Error('Route ID is required to apply rearrangement.');
  if (!getAdminSession() || !auth.currentUser) {
    throw new Error('Administrator authentication required.');
  }

  const routeRef = doc(db, 'routes', route.id);
  const auditRef = doc(db, 'routeAudits', route.id);
  const cleanStops = Array.isArray(rearranged?.orderedStops) ? rearranged.orderedStops.slice(0, 50) : [];
  const nextDist = Math.max(0, Math.min(20000, Number(rearranged?.totalDistanceKm) || 0));

  try {
    const snap = await getDoc(routeRef);
    if (!snap.exists()) throw new Error('Route not found.');
    const createdAtVal = snap.data().createdAt || serverTimestamp();

    const batch = writeBatch(db);
    batch.set(routeRef, {
      id: route.id,
      name: String(route.name || `${rearranged.origin} – ${rearranged.destination}`).trim().slice(0, 160),
      origin: String(route.origin || rearranged.origin).trim().slice(0, 160),
      destination: String(route.destination || rearranged.destination).trim().slice(0, 160),
      distanceKm: nextDist,
      stops: cleanStops,
      createdAt: createdAtVal,
      updatedAt: serverTimestamp(),
    });
    // Remove stale previous audit so admin does not see an outdated warning after applying the AI fix
    batch.delete(auditRef);
    await batch.commit();

    await logActivityToFirestore(
      `AI rearranged route ${route.name}: ${cleanStops.length} stops, ${nextDist} km`
    );
    await hydrateAdminState();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `routes/${route.id}`);
  }
}

export async function adminDeleteRoute(routeId) {
  const s = getState();
  const target = s.routes.find((r) => r.id === routeId);

  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'routes', routeId));
    batch.delete(doc(db, 'routeAudits', routeId));
    s.buses.forEach((b) => {
      if (b.routeId === routeId) {
        batch.update(doc(db, 'buses', normalizeBusNumber(b.busNumber)), {
          routeId: '',
          updatedAt: serverTimestamp(),
        });
      }
    });
    await batch.commit();
    if (target) {
      await logActivityToFirestore(`Deleted route ${target.name}`);
    }
    await hydrateAdminState();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `routes/${routeId}`);
  }
}

export async function adminToggleQr(busId, active) {
  const s = getState();
  const bus = s.buses.find((b) => b.id === busId);
  if (!bus) return null;
  const busNum = normalizeBusNumber(bus.busNumber);
  const nextQr = typeof active === 'boolean' ? active : !bus.qrActive;

  try {
    await updateDoc(doc(db, 'buses', busNum), {
      qrActive: nextQr,
      updatedAt: serverTimestamp(),
    });
    await logActivityToFirestore(
      `${nextQr ? 'Activated' : 'Deactivated'} QR code for ${busNum}`
    );
    await hydrateAdminState();
    return { ...bus, qrActive: nextQr };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `buses/${busNum}`);
  }
}

export async function adminSaveBusQrPhoto(busId, qrPhotoUrl) {
  if (!getAdminSession()) throw new Error('Administrator authentication required.');
  const s = getState();
  const bus = s.buses.find((b) => b.id === busId);
  if (!bus) throw new Error('Bus record not found.');
  const busNum = normalizeBusNumber(bus.busNumber);
  const cleanUrl = String(qrPhotoUrl || '').trim();

  try {
    await updateDoc(doc(db, 'buses', busNum), {
      qrPhotoUrl: cleanUrl,
      updatedAt: serverTimestamp(),
    });
    await logActivityToFirestore(
      `${cleanUrl ? 'Updated' : 'Cleared'} QR photo for ${busNum}`
    );
    await hydrateAdminState();
    return { ...bus, qrPhotoUrl: cleanUrl };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `buses/${busNum}`);
  }
}

export async function adminSaveAdminProfile(adminUid, updates = {}) {
  if (!getAdminSession()) throw new Error('Administrator authentication required.');
  const uid = String(adminUid || '').trim();
  if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
    throw new Error('Invalid administrator ID.');
  }
  const s = getState();
  const existing = (s.admins || []).find((a) => a.uid === uid);
  if (!existing) throw new Error('Administrator record not found.');

  const displayName = String(updates.displayName ?? existing.displayName ?? 'Fleet Administrator').trim().slice(0, 120);
  const email = normalizeEmail(updates.email ?? existing.email ?? '');
  const phone = String(updates.phone ?? existing.phone ?? '').trim().slice(0, 40);
  const adminFunction = String(updates.adminFunction ?? existing.adminFunction ?? '').trim().slice(0, 240);

  if (!displayName) throw new Error('Administrator name is required.');
  if (!email || email.length < 3 || email.length > 200 || !email.includes('@')) {
    throw new Error('A valid administrator email ID is required.');
  }

  const payload = {
    displayName,
    email,
    phone,
    adminFunction,
    updatedAt: serverTimestamp(),
  };

  try {
    await updateDoc(doc(db, 'admins', uid), payload);
    const updatedLocal = {
      ...existing,
      displayName,
      email,
      phone,
      adminFunction,
      updatedAt: new Date().toISOString(),
    };
    setState((draft) => {
      draft.admins = (draft.admins || []).map((a) => (a.uid === uid ? updatedLocal : a));
      return draft;
    });
    await logActivityToFirestore(`Updated admin profile for ${email}`);
    return updatedLocal;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `admins/${uid}`);
  }
}

export async function adminSaveAssignment(assignmentData, existingId = null) {
  const busNumber = normalizeBusNumber(assignmentData.busNumber);
  const startDate = assignmentData.startDate || todayISO();
  const endDate = assignmentData.endDate || startDate;
  if (endDate < startDate) {
    throw new Error('End date cannot be earlier than start date.');
  }

  const s = getState();
  const overlap = (s.assignments || []).find((a) => {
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
      throw new Error(
        `Conflict: Bus ${busNumber} already has an active assignment from ${overlap.startDate} to ${overlap.endDate}.`
      );
    }
    if (overlap.driverId === assignmentData.driverId) {
      throw new Error(
        `Conflict: Driver ${assignmentData.driverId} is already assigned to ${overlap.busNumber} during those dates.`
      );
    }
    throw new Error(
      `Conflict: Conductor ${assignmentData.conductorId} is already assigned to ${overlap.busNumber} during those dates.`
    );
  }

  const targetId = existingId || generateId('ASN');
  const asnRef = doc(db, 'assignments', targetId);
  let createdAtVal = serverTimestamp();
  if (existingId) {
    const snap = await getDoc(asnRef);
    if (snap.exists()) createdAtVal = snap.data().createdAt || serverTimestamp();
  }

  const payload = {
    id: targetId,
    busNumber,
    driverId: assignmentData.driverId || '',
    conductorId: assignmentData.conductorId || '',
    startDate,
    endDate,
    notes: String(assignmentData.notes || '').trim(),
    createdAt: createdAtVal,
    updatedAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    batch.set(asnRef, payload);

    const bus = s.buses.find((b) => normalizeBusNumber(b.busNumber) === busNumber);
    const driver = s.drivers.find((d) => d.id === payload.driverId);
    const cond = s.conductors.find((c) => c.id === payload.conductorId);

    if (bus) {
      batch.update(doc(db, 'buses', busNumber), {
        driverId: payload.driverId,
        conductorId: payload.conductorId,
        driverSummary: buildDriverSummary(driver),
        conductorSummary: buildConductorSummary(cond),
        updatedAt: serverTimestamp(),
      });
    }
    if (driver) {
      batch.update(doc(db, 'drivers', driver.id), {
        assignedBusNumber: busNumber,
        updatedAt: serverTimestamp(),
      });
      if (driver.email) {
        batch.update(doc(db, 'staffRoster', emailToKey(driver.email)), {
          assignedBusNumber: busNumber,
          updatedAt: serverTimestamp(),
        });
      }
      const dPhoneKey = phoneToKey(driver.phone);
      if (dPhoneKey) {
        const dpRef = doc(db, 'staffPhoneRoster', dPhoneKey);
        const dpSnap = await getDoc(dpRef);
        if (dpSnap.exists()) {
          batch.update(dpRef, { assignedBusNumber: busNumber, updatedAt: serverTimestamp() });
        }
      }
    }
    if (cond) {
      batch.update(doc(db, 'conductors', cond.id), {
        assignedBusNumber: busNumber,
        updatedAt: serverTimestamp(),
      });
      if (cond.email) {
        batch.update(doc(db, 'staffRoster', emailToKey(cond.email)), {
          assignedBusNumber: busNumber,
          updatedAt: serverTimestamp(),
        });
      }
      const cPhoneKey = phoneToKey(cond.phone);
      if (cPhoneKey) {
        const cpRef = doc(db, 'staffPhoneRoster', cPhoneKey);
        const cpSnap = await getDoc(cpRef);
        if (cpSnap.exists()) {
          batch.update(cpRef, { assignedBusNumber: busNumber, updatedAt: serverTimestamp() });
        }
      }
    }

    await batch.commit();
    await logActivityToFirestore(
      `${existingId ? 'Updated' : 'Created'} staff assignment for ${busNumber} (${startDate})`
    );
    await hydrateAdminState();
    return payload;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `assignments/${targetId}`);
  }
}

export async function adminDeleteAssignment(assignmentId) {
  try {
    await deleteDoc(doc(db, 'assignments', assignmentId));
    await logActivityToFirestore(`Removed assignment ${assignmentId}`);
    await hydrateAdminState();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `assignments/${assignmentId}`);
  }
}

/* ---------- 11. Concurrency-Safe Online Ticket Booking & Seat Locking ---------- */
const VALID_SEAT_CODES = new Set(
  Array.from({ length: 8 }, (_, r) => ['A', 'B', 'C', 'D'].map((c) => `${r + 1}${c}`)).flat()
);

export function computeSeatFare(bus, boardingStop = '', dropStop = '') {
  const isPrivate = bus?.type === 'Private';
  const tc = bus?.ticketConfig || null;
  const customBase = Number(tc?.baseFare);
  const customFull = Number(tc?.fullFare);
  const hasCustomBase = Number.isFinite(customBase) && customBase > 0;
  const hasCustomFull = Number.isFinite(customFull) && customFull > 0;
  const baseFare = hasCustomBase ? Math.round(customBase) : isPrivate ? 420 : 45;
  const stops = bus?.route?.stops || [];

  if (hasCustomFull && hasCustomBase) {
    if (stops.length >= 2 && boardingStop && dropStop) {
      const idx1 = stops.findIndex((s) => s.name === boardingStop);
      const idx2 = stops.findIndex((s) => s.name === dropStop);
      if (idx1 !== -1 && idx2 !== -1 && idx2 > idx1) {
        const ratio = (idx2 - idx1) / Math.max(1, stops.length - 1);
        const raw = customBase + Math.max(0, customFull - customBase) * ratio;
        return Math.max(baseFare, Math.round(raw / 5) * 5);
      }
    }
    return Math.round(customFull);
  }

  if (hasCustomFull) {
    return Math.round(customFull);
  }

  if (stops.length >= 2 && boardingStop && dropStop) {
    const idx1 = stops.findIndex((s) => s.name === boardingStop);
    const idx2 = stops.findIndex((s) => s.name === dropStop);
    if (idx1 !== -1 && idx2 !== -1 && idx2 > idx1) {
      const ratio = (idx2 - idx1) / Math.max(1, stops.length - 1);
      const distKm = Number(bus?.route?.distanceKm || bus?.destinationProgress?.totalDistanceKm || 60);
      if (isPrivate) {
        return Math.max(180, Math.round((baseFare + distKm * 0.65 * ratio) / 10) * 10);
      }
      return Math.max(20, Math.round((baseFare + distKm * 1.2 * ratio) / 5) * 5);
    }
  }
  return baseFare;
}

export async function fetchBusSeatLocks(busNumber, travelDate) {
  const code = normalizeBusNumber(busNumber);
  const dateStr = String(travelDate || todayISO()).trim();
  if (!code || !dateStr) return [];

  if (APP_CONFIG.MODE === 'firebase' && navigator.onLine) {
    try {
      const snap = await getDocs(
        query(
          collection(db, 'seatLocks'),
          where('busNumber', '==', code),
          where('travelDate', '==', dateStr),
          where('status', '==', 'Booked')
        )
      );
      return snap.docs.map(snapToObj);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'seatLocks');
    }
  }

  const s = getState();
  return (s.seatLocks || []).filter(
    (l) => l.busNumber === code && l.travelDate === dateStr && l.status === 'Booked'
  );
}

export async function fetchSeatLocksByDate(travelDate) {
  const dateStr = String(travelDate || todayISO()).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return [];

  if (APP_CONFIG.MODE === 'firebase' && navigator.onLine) {
    try {
      const snap = await getDocs(
        query(
          collection(db, 'seatLocks'),
          where('travelDate', '==', dateStr),
          where('status', '==', 'Booked'),
          limit(500)
        )
      );
      return snap.docs.map(snapToObj);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'seatLocks');
    }
  }

  const s = getState();
  return (s.seatLocks || []).filter(
    (l) => l.travelDate === dateStr && l.status === 'Booked'
  );
}

export async function bookTicketAtomic({
  busNumber,
  travelDate,
  boardingStop,
  dropStop,
  seatNumbers,
  passengerName,
  passengerPhone,
  passengerEmail = '',
  payment = null,
  seatAttributes = null,
}) {
  const code = normalizeBusNumber(busNumber);
  const dateStr = String(travelDate || todayISO()).trim();
  const cleanSeats = Array.from(
    new Set(
      (Array.isArray(seatNumbers) ? seatNumbers : [])
        .map((s) => String(s || '').trim().toUpperCase())
        .filter((s) => VALID_SEAT_CODES.has(s))
    )
  ).sort((a, b) => {
    const rA = parseInt(a, 10);
    const rB = parseInt(b, 10);
    if (rA !== rB) return rA - rB;
    return a.localeCompare(b);
  });

  if (!code) throw new Error('Select a valid active bus.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new Error('Select a valid travel date.');
  if (cleanSeats.length === 0 || cleanSeats.length > 4) {
    throw new Error('Select between 1 and 4 available seats.');
  }

  const cleanName = String(passengerName || '').trim();
  const cleanPhone = String(passengerPhone || '').trim();
  const cleanEmail = String(passengerEmail || '').trim();
  if (cleanName.length < 2) throw new Error('Enter passenger full name.');
  if (cleanPhone.replace(/\D/g, '').length < 6) {
    throw new Error('Enter a valid contact mobile number.');
  }

  const bus = getBusDetailsSync(code) || (await lookupBus(code));
  if (!bus || bus.active === false) {
    throw new Error(`Bus ${code} is not currently active for online booking.`);
  }
  if (isWalkInBus(bus)) {
    throw new Error(
      `Bus ${code} is a Walk-In (Non-Booking) service. Board directly and purchase your ticket from the conductor.`
    );
  }

  const cleanBoarding = String(boardingStop || bus.origin).trim();
  const cleanDrop = String(dropStop || bus.destination).trim();
  const farePerSeat = computeSeatFare(bus, cleanBoarding, cleanDrop);
  const totalFare = farePerSeat * cleanSeats.length;
  const bookingPrefix = bus.type === 'Private' ? 'BKG-BK' : 'TKT-BK';
  const bookingId = generateId(bookingPrefix);
  const deviceId = getOrCreateDeviceId();
  const nowIso = new Date().toISOString();

  const resolvedPayment = payment && typeof payment === 'object' ? payment : null;
  const resolvedSeatAttributes =
    seatAttributes && typeof seatAttributes === 'object'
      ? {
          gender: seatAttributes.gender === 'female' ? 'female' : 'general',
          isWomanSeat: Boolean(seatAttributes.isWomanSeat || seatAttributes.gender === 'female'),
          category:
            seatAttributes.category ||
            (seatAttributes.isWomanSeat || seatAttributes.gender === 'female'
              ? 'Woman Seat'
              : 'General'),
        }
      : { isWomanSeat: false, gender: 'general', category: 'General' };
  const bookingPayload = {
    bookingId,
    busNumber: code,
    busType: bus.type || 'Government',
    travelDate: dateStr,
    departureTime: bus.departureTime || '08:00',
    boardingStop: cleanBoarding,
    dropStop: cleanDrop,
    seatNumbers: cleanSeats,
    seatCount: cleanSeats.length,
    farePerSeat,
    totalFare,
    passengerName: cleanName,
    passengerPhone: cleanPhone,
    passengerEmail: cleanEmail || '',
    deviceId,
    ownerUid: auth.currentUser?.uid || null,
    seatAttributes: resolvedSeatAttributes,
    status: 'Confirmed',
    bookedAt: nowIso,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (resolvedPayment?.paymentProvider && resolvedPayment?.paymentId) {
    bookingPayload.paymentProvider = String(resolvedPayment.paymentProvider).slice(0, 24);
    bookingPayload.paymentStatus = 'Paid';
    bookingPayload.paymentId = String(resolvedPayment.paymentId).slice(0, 128);
    bookingPayload.paymentOrderId = String(resolvedPayment.orderId || resolvedPayment.paymentId).slice(0, 128);
    bookingPayload.paymentCurrency = String(resolvedPayment.currency || 'INR').slice(0, 8);
    bookingPayload.paidAt = String(resolvedPayment.paidAt || nowIso).slice(0, 64);
  }

  if (APP_CONFIG.MODE === 'firebase' && navigator.onLine) {
    try {
      await runTransaction(db, async (tx) => {
        const busRef = doc(db, 'buses', code);
        const busSnap = await tx.get(busRef);
        if (!busSnap.exists() || busSnap.data()?.active === false) {
          throw new Error(`Bus ${code} is unavailable for booking.`);
        }

        const lockRefs = cleanSeats.map((seat) =>
          doc(db, 'seatLocks', `${code}_${dateStr}_${seat}`)
        );
        const lockSnaps = await Promise.all(lockRefs.map((ref) => tx.get(ref)));

        const conflicts = [];
        lockSnaps.forEach((snap, idx) => {
          if (snap.exists()) {
            conflicts.push(cleanSeats[idx]);
          }
        });

        if (conflicts.length > 0) {
          const err = new Error(
            `Seat ${conflicts.join(', ')} ${conflicts.length === 1 ? 'was' : 'were'} just booked by another passenger. Choose another seat.`
          );
          err.code = 'SEAT_CONFLICT';
          err.conflictSeats = conflicts;
          throw err;
        }

        const bookingRef = doc(db, 'ticketBookings', bookingId);
        const lookupRef = doc(db, 'ticketLookups', bookingId);

        tx.set(bookingRef, bookingPayload);
        tx.set(lookupRef, {
          ticketKey: bookingId,
          busNumber: code,
          sourceType: bus.type === 'Private' ? 'private' : 'govt',
          active: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        cleanSeats.forEach((seat, idx) => {
          const lockId = `${code}_${dateStr}_${seat}`;
          tx.set(lockRefs[idx], {
            lockId,
            busNumber: code,
            travelDate: dateStr,
            seatNumber: seat,
            bookingId,
            status: 'Booked',
            seatAttributes: resolvedSeatAttributes,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        });
      });
    } catch (error) {
      if (error?.code === 'SEAT_CONFLICT' || /already|unavailable|just booked/i.test(error?.message || '')) {
        throw error;
      }
      if (error?.code === 'aborted' || error?.code === 'failed-precondition') {
        const conflictErr = new Error(
          'Another passenger completed booking one of those seats at the same time. Please review available seats and retry.'
        );
        conflictErr.code = 'SEAT_CONFLICT';
        throw conflictErr;
      }
      handleFirestoreError(error, OperationType.WRITE, `ticketBookings/${bookingId}`);
    }
  } else {
    const s = getState();
    const existingLocks = new Set(
      (s.seatLocks || [])
        .filter((l) => l.busNumber === code && l.travelDate === dateStr && l.status === 'Booked')
        .map((l) => l.seatNumber)
    );
    const conflicts = cleanSeats.filter((seat) => existingLocks.has(seat));
    if (conflicts.length > 0) {
      const err = new Error(
        `Seat ${conflicts.join(', ')} ${conflicts.length === 1 ? 'is' : 'are'} already booked.`
      );
      err.code = 'SEAT_CONFLICT';
      err.conflictSeats = conflicts;
      throw err;
    }
  }

  const clientBooking = {
    ...bookingPayload,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  setState((draft) => {
    draft.ticketBookings = upsertByKey(draft.ticketBookings || [], clientBooking, 'bookingId');
    draft.seatLocks = draft.seatLocks || [];
    cleanSeats.forEach((seat) => {
      const lockId = `${code}_${dateStr}_${seat}`;
      draft.seatLocks = upsertByKey(
        draft.seatLocks,
        {
          lockId,
          busNumber: code,
          travelDate: dateStr,
          seatNumber: seat,
          bookingId,
          status: 'Booked',
          seatAttributes: resolvedSeatAttributes,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        'lockId'
      );
    });
    if (bus.type === 'Private') {
      draft.privateBookings = upsertByKey(
        draft.privateBookings || [],
        { busNumber: code, referenceId: bookingId, passengerName: cleanName },
        'referenceId'
      );
    } else {
      draft.govtTicketFeed = upsertByKey(
        draft.govtTicketFeed || [],
        { busNumber: code, ticketId: bookingId, passengerName: cleanName },
        'ticketId'
      );
    }
    return draft;
  });

  addSavedBooking(clientBooking);
  savePassengerSession({
    ticketNumber: bookingId,
    busNumber: code,
    busDisplayCode: bus.displayCode || code,
    busType: bus.type || 'Government',
    origin: bus.origin,
    destination: bus.destination,
    departureTime: bus.departureTime || '',
    passengerName: cleanName,
    travelDate: dateStr,
    boardingStop: cleanBoarding,
    dropStop: cleanDrop,
    seatNumbers: cleanSeats,
    farePerSeat,
    totalFare,
    sourceType: bus.type === 'Private' ? 'private' : 'govt',
  });

  return clientBooking;
}

export async function bookWalkInQrTicket({
  busNumber,
  travelDate,
  boardingStop,
  dropStop,
  passengerCount = 1,
  passengerName,
  passengerPhone,
  passengerEmail = '',
  payment = null,
}) {
  const code = normalizeBusNumber(busNumber);
  const dateStr = String(travelDate || '').trim();
  const count = Math.max(1, Math.min(4, Math.floor(Number(passengerCount) || 1)));

  if (!code) throw new Error('Select a valid Walk-In bus.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new Error('Select a valid travel date.');

  const cleanName = String(passengerName || '').trim();
  const cleanPhone = String(passengerPhone || '').trim();
  const cleanEmail = String(passengerEmail || '').trim();
  if (cleanName.length < 2) throw new Error('Enter passenger full name.');
  if (cleanPhone.replace(/\D/g, '').length < 6) {
    throw new Error('Enter a valid contact mobile number.');
  }

  const bus = getBusDetailsSync(code) || (await lookupBus(code));
  if (!bus || bus.active === false) {
    throw new Error(`Bus ${code} is not currently active.`);
  }
  if (!isWalkInBus(bus)) {
    throw new Error(
      `QR ticket booking is only available for Walk-In buses. For ${bus.displayCode || code}, please book a reserved seat on the Book Ticket page.`
    );
  }

  const cleanBoarding = String(boardingStop || bus.origin || 'Origin').trim();
  const cleanDrop = String(dropStop || bus.destination || 'Destination').trim();
  if (!cleanBoarding || !cleanDrop || cleanBoarding === cleanDrop) {
    throw new Error('Select a valid boarding stop and a later drop stop.');
  }

  const farePerSeat = computeSeatFare(bus, cleanBoarding, cleanDrop);
  const totalFare = farePerSeat * count;
  const bookingId = generateId(bus.type === 'Private' ? 'BKG-QR' : 'TKT-QR');
  const deviceId = getOrCreateDeviceId();
  const nowIso = new Date().toISOString();

  const resolvedPayment = payment && typeof payment === 'object' ? payment : null;
  const bookingPayload = {
    bookingId,
    busNumber: code,
    busType: bus.type || 'Government',
    bookingChannel: 'qr-walkin',
    travelDate: dateStr,
    departureTime: bus.departureTime || '08:00',
    boardingStop: cleanBoarding,
    dropStop: cleanDrop,
    seatNumbers: [],
    seatCount: count,
    farePerSeat,
    totalFare,
    passengerName: cleanName,
    passengerPhone: cleanPhone,
    passengerEmail: cleanEmail || '',
    deviceId,
    ownerUid: auth.currentUser?.uid || null,
    seatAttributes: { isWomanSeat: false, gender: 'general', category: 'Walk-In QR' },
    status: 'Confirmed',
    bookedAt: nowIso,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (resolvedPayment?.paymentProvider && resolvedPayment?.paymentId) {
    bookingPayload.paymentProvider = String(resolvedPayment.paymentProvider).slice(0, 24);
    bookingPayload.paymentStatus = 'Paid';
    bookingPayload.paymentId = String(resolvedPayment.paymentId).slice(0, 128);
    bookingPayload.paymentOrderId = String(resolvedPayment.orderId || resolvedPayment.paymentId).slice(0, 128);
    bookingPayload.paymentCurrency = String(resolvedPayment.currency || 'INR').slice(0, 8);
    bookingPayload.paidAt = String(resolvedPayment.paidAt || nowIso).slice(0, 64);
  }

  if (APP_CONFIG.MODE === 'firebase' && navigator.onLine) {
    try {
      await runTransaction(db, async (tx) => {
        const busRef = doc(db, 'buses', code);
        const busSnap = await tx.get(busRef);
        if (!busSnap.exists() || busSnap.data()?.active === false) {
          throw new Error(`Bus ${code} is unavailable for QR ticket booking.`);
        }
        if (busSnap.data()?.bookingMode !== 'Walk-In') {
          throw new Error('QR ticket booking is only available for Walk-In buses.');
        }
        const bookingRef = doc(db, 'ticketBookings', bookingId);
        const lookupRef = doc(db, 'ticketLookups', bookingId);
        tx.set(bookingRef, bookingPayload);
        tx.set(lookupRef, {
          ticketKey: bookingId,
          busNumber: code,
          sourceType: bus.type === 'Private' ? 'private' : 'govt',
          active: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
    } catch (error) {
      if (/only available for Walk-In|unavailable/i.test(error?.message || '')) {
        throw error;
      }
      handleFirestoreError(error, OperationType.WRITE, `ticketBookings/${bookingId}`);
    }
  }

  const clientBooking = {
    ...bookingPayload,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  setState((draft) => {
    draft.ticketBookings = upsertByKey(draft.ticketBookings || [], clientBooking, 'bookingId');
    if (bus.type === 'Private') {
      draft.privateBookings = upsertByKey(
        draft.privateBookings || [],
        { busNumber: code, referenceId: bookingId, passengerName: cleanName },
        'referenceId'
      );
    } else {
      draft.govtTicketFeed = upsertByKey(
        draft.govtTicketFeed || [],
        { busNumber: code, ticketId: bookingId, passengerName: cleanName },
        'ticketId'
      );
    }
    return draft;
  });

  addSavedBooking(clientBooking);
  savePassengerSession({
    ticketNumber: bookingId,
    busNumber: code,
    busDisplayCode: bus.displayCode || code,
    busType: bus.type || 'Government',
    origin: bus.origin,
    destination: bus.destination,
    departureTime: bus.departureTime || '',
    passengerName: cleanName,
    travelDate: dateStr,
    boardingStop: cleanBoarding,
    dropStop: cleanDrop,
    seatNumbers: [],
    seatCount: count,
    bookingChannel: 'qr-walkin',
    farePerSeat,
    totalFare,
    sourceType: bus.type === 'Private' ? 'private' : 'govt',
  });

  return clientBooking;
}

export async function fetchPassengerBookingById(bookingId) {
  const key = normalizeTicketKey(bookingId);
  if (!key) throw new Error('Enter a valid Ticket / Booking ID.');

  if (APP_CONFIG.MODE !== 'firebase') {
    const local =
      (getState().ticketBookings || []).find((b) => normalizeTicketKey(b.bookingId) === key) ||
      getSavedBookings().find((b) => normalizeTicketKey(b.bookingId) === key);
    if (!local) throw new Error(`No ticket booking found matching "${key}".`);
    return local;
  }

  try {
    const snap = await getDoc(doc(db, 'ticketBookings', key));
    if (!snap.exists()) {
      throw new Error(`No ticket booking found matching "${key}".`);
    }
    const booking = { bookingId: snap.id, ...snapToObj(snap) };
    setState((draft) => {
      draft.ticketBookings = upsertByKey(draft.ticketBookings || [], booking, 'bookingId');
      return draft;
    });
    return booking;
  } catch (error) {
    if (error?.message?.includes('No ticket booking found')) throw error;
    handleFirestoreError(error, OperationType.GET, `ticketBookings/${key}`);
  }
}

export async function fetchMyGoogleBookings() {
  if (APP_CONFIG.MODE !== 'firebase' || !auth.currentUser) {
    return [];
  }
  const uid = auth.currentUser.uid;
  try {
    const snap = await getDocs(
      query(
        collection(db, 'ticketBookings'),
        where('ownerUid', '==', uid),
        limit(50)
      )
    );
    const rows = snap.docs
      .map((docSnap) => ({ bookingId: docSnap.id, ...snapToObj(docSnap) }))
      .sort((a, b) => String(b.bookedAt || '').localeCompare(String(a.bookedAt || '')));
    return rows;
  } catch {
    return [];
  }
}

export async function passengerCancelTicketBooking(bookingId, options = {}) {
  const key = normalizeTicketKey(bookingId);
  if (!key) throw new Error('Invalid booking ID.');

  const reason = String(options.reason || '').trim().slice(0, 240);
  const nowIso = new Date().toISOString();

  let target =
    (getState().ticketBookings || []).find((b) => normalizeTicketKey(b.bookingId) === key) ||
    getSavedBookings().find((b) => normalizeTicketKey(b.bookingId) === key) ||
    null;

  if (APP_CONFIG.MODE === 'firebase') {
    const snap = await getDoc(doc(db, 'ticketBookings', key));
    if (!snap.exists()) {
      throw new Error(`Booking "${key}" was not found.`);
    }
    target = { bookingId: snap.id, ...snapToObj(snap) };
  }

  if (!target) throw new Error('Booking record not found.');
  if ((target.status || 'Confirmed') === 'Cancelled') {
    throw new Error('This ticket is already cancelled.');
  }

  const calc = calculateCancellationRefund(target);
  const code = normalizeBusNumber(target.busNumber);
  const dateStr = target.travelDate;
  const seats = Array.isArray(target.seatNumbers) ? target.seatNumbers : [];

  const updateFields = {
    status: 'Cancelled',
    cancelledAt: nowIso,
    cancelledBy: 'passenger',
    cancellationReason: reason || 'Cancelled by passenger',
    refundPercent: calc.refundPercent,
    refundAmount: calc.refundAmount,
    cancellationFee: calc.cancellationFee,
    refundTier: calc.tierLabel,
    refundStatus: calc.refundStatus,
  };

  if (APP_CONFIG.MODE === 'firebase') {
    if (!auth.currentUser) {
      const err = new Error(
        'Please sign in with the Google account used for this booking, or submit a cancellation request below.'
      );
      err.code = 'AUTH_REQUIRED';
      throw err;
    }
    if (!target.ownerUid || target.ownerUid !== auth.currentUser.uid) {
      const err = new Error(
        'This booking is not linked to your signed-in Google account. Submit a cancellation request below for admin processing.'
      );
      err.code = 'OWNER_MISMATCH';
      throw err;
    }

    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'ticketBookings', key), {
        ...updateFields,
        updatedAt: serverTimestamp(),
      });
      seats.forEach((seat) => {
        batch.delete(doc(db, 'seatLocks', `${code}_${dateStr}_${seat}`));
      });
      const lookupSnap = await getDoc(doc(db, 'ticketLookups', key));
      if (lookupSnap.exists()) {
        batch.update(doc(db, 'ticketLookups', key), {
          active: false,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `ticketBookings/${key}`);
    }
  }

  const updatedBooking = {
    ...target,
    ...updateFields,
    updatedAt: nowIso,
  };

  setState((draft) => {
    draft.ticketBookings = upsertByKey(draft.ticketBookings || [], updatedBooking, 'bookingId');
    draft.seatLocks = (draft.seatLocks || []).filter(
      (l) => !(normalizeBusNumber(l.busNumber) === code && l.travelDate === dateStr && seats.includes(l.seatNumber))
    );
    return draft;
  });
  addSavedBooking(updatedBooking);

  if (updatedBooking.passengerEmail) {
    sendBookingCancellationEmail({
      bookingId: key,
      passengerName: updatedBooking.passengerName || '',
      passengerEmail: updatedBooking.passengerEmail,
      busNumber: updatedBooking.busNumber || code,
      travelDate: updatedBooking.travelDate || dateStr,
      boardingStop: updatedBooking.boardingStop || '',
      dropStop: updatedBooking.dropStop || '',
      seatNumbers: seats,
      totalFare: updatedBooking.totalFare || 0,
      refundAmount: calc.refundAmount,
      refundPercent: calc.refundPercent,
      cancellationFee: calc.cancellationFee,
      refundTier: calc.tierLabel,
      cancelledBy: 'passenger',
      paymentId: updatedBooking.paymentId || '',
      refundStatus: calc.refundStatus,
      reason: 'cancelled',
    }).catch(() => {});
  }

  return { booking: updatedBooking, refund: calc };
}

export async function adminCancelTicketBooking(bookingId, options = {}) {
  if (!getAdminSession()) throw new Error('Administrator authentication required.');
  const s = getState();
  const target = (s.ticketBookings || []).find((b) => b.bookingId === bookingId);
  if (!target) throw new Error('Booking record not found.');
  if ((target.status || 'Confirmed') === 'Cancelled') {
    throw new Error('This booking is already cancelled.');
  }

  const fullRefundOverride = Boolean(options.fullRefundOverride);
  const markRefunded = Boolean(options.markRefunded);
  const reason = String(options.reason || '').trim().slice(0, 240);
  const calc = calculateCancellationRefund(target, { forceFullRefund: fullRefundOverride });
  const nowIso = new Date().toISOString();

  const resolvedRefundStatus =
    calc.refundAmount <= 0
      ? calc.totalFare > 0
        ? 'No Refund'
        : 'None'
      : markRefunded
        ? 'Refunded'
        : 'Pending';

  const code = normalizeBusNumber(target.busNumber);
  const dateStr = target.travelDate;
  const seats = Array.isArray(target.seatNumbers) ? target.seatNumbers : [];

  try {
    const batch = writeBatch(db);
    const updateData = {
      status: 'Cancelled',
      cancelledAt: nowIso,
      cancelledBy: 'admin',
      cancellationReason:
        reason || (fullRefundOverride ? 'Cancelled by administrator (100% override)' : 'Cancelled by administrator'),
      refundPercent: calc.refundPercent,
      refundAmount: calc.refundAmount,
      cancellationFee: calc.cancellationFee,
      refundTier: calc.tierLabel,
      refundStatus: resolvedRefundStatus,
      updatedAt: serverTimestamp(),
    };
    if (resolvedRefundStatus === 'Refunded' && target.paymentStatus === 'Paid') {
      updateData.paymentStatus = 'Refunded';
    }
    batch.update(doc(db, 'ticketBookings', bookingId), updateData);
    seats.forEach((seat) => {
      batch.delete(doc(db, 'seatLocks', `${code}_${dateStr}_${seat}`));
    });
    const lookupSnap = await getDoc(doc(db, 'ticketLookups', bookingId));
    if (lookupSnap.exists()) {
      batch.update(doc(db, 'ticketLookups', bookingId), {
        active: false,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();

    const updatedBooking = {
      ...target,
      ...updateData,
      updatedAt: nowIso,
    };
    setState((draft) => {
      draft.ticketBookings = upsertByKey(draft.ticketBookings || [], updatedBooking, 'bookingId');
      draft.seatLocks = (draft.seatLocks || []).filter(
        (l) => !(normalizeBusNumber(l.busNumber) === code && l.travelDate === dateStr && seats.includes(l.seatNumber))
      );
      return draft;
    });

    if (target.passengerEmail) {
      sendBookingCancellationEmail({
        bookingId,
        passengerName: target.passengerName || '',
        passengerEmail: target.passengerEmail,
        busNumber: target.busNumber || code,
        travelDate: target.travelDate || dateStr,
        boardingStop: target.boardingStop || '',
        dropStop: target.dropStop || '',
        seatNumbers: seats,
        totalFare: target.totalFare || 0,
        refundAmount: calc.refundAmount,
        refundPercent: calc.refundPercent,
        cancellationFee: calc.cancellationFee,
        refundTier: calc.tierLabel,
        cancelledBy: 'admin',
        paymentId: target.paymentId || '',
        refundStatus: resolvedRefundStatus,
        reason: 'cancelled',
      }).catch(() => {});
    }
    await logActivityToFirestore(
      `Cancelled booking ${bookingId} on ${code} (released seat${seats.length === 1 ? '' : 's'} ${seats.join(', ')}; refund ₹${calc.refundAmount} [${calc.refundPercent}%], status: ${resolvedRefundStatus})`
    );
    await hydrateAdminState();
    return { booking: updatedBooking, refund: { ...calc, refundStatus: resolvedRefundStatus } };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `ticketBookings/${bookingId}`);
  }
}

export async function adminMarkBookingRefunded(bookingId) {
  if (!getAdminSession()) throw new Error('Administrator authentication required.');
  const s = getState();
  const target = (s.ticketBookings || []).find((b) => b.bookingId === bookingId);
  if (!target) throw new Error('Booking record not found.');
  if ((target.status || 'Confirmed') !== 'Cancelled') {
    throw new Error('Only cancelled bookings can be marked as refunded.');
  }

  try {
    const updateData = {
      refundStatus: 'Refunded',
      updatedAt: serverTimestamp(),
    };
    if (target.paymentStatus === 'Paid') {
      updateData.paymentStatus = 'Refunded';
    }
    await updateDoc(doc(db, 'ticketBookings', bookingId), updateData);
    await logActivityToFirestore(
      `Marked refund completed for ${bookingId} (₹${target.refundAmount ?? 0})`
    );
    await hydrateAdminState();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `ticketBookings/${bookingId}`);
  }
}

export async function adminUpdateTicketBooking(bookingId, updates) {
  if (!getAdminSession()) throw new Error('Administrator authentication required.');
  const s = getState();
  const target = (s.ticketBookings || []).find((b) => b.bookingId === bookingId);
  if (!target) throw new Error('Booking record not found.');

  const cleanName = String(updates.passengerName || target.passengerName).trim().slice(0, 120);
  const cleanPhone = String(updates.passengerPhone || target.passengerPhone).trim().slice(0, 40);
  const newFare = Number(updates.totalFare);
  const totalFare = Number.isFinite(newFare) && newFare >= 0 ? newFare : target.totalFare;
  const seatAttributes = updates.seatAttributes || target.seatAttributes || {};

  try {
    await updateDoc(doc(db, 'ticketBookings', bookingId), {
      passengerName: cleanName,
      passengerPhone: cleanPhone,
      totalFare,
      seatAttributes,
      updatedAt: serverTimestamp(),
    });
    await logActivityToFirestore(`Updated ticket booking details for ${bookingId} (${cleanName})`);
    await hydrateAdminState();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `ticketBookings/${bookingId}`);
  }
}

export async function adminUpdateBusTicketConfig(busNumber, config = {}) {
  if (!getAdminSession()) throw new Error('Administrator authentication required.');
  const code = normalizeBusNumber(busNumber);
  if (!code) throw new Error('Invalid bus number.');

  const baseFare = Number(config.baseFare);
  const fullFare = Number(config.fullFare);
  if (!Number.isFinite(baseFare) || baseFare < 1 || baseFare > 50000) {
    throw new Error('Base fare must be between ₹1 and ₹50,000.');
  }
  if (!Number.isFinite(fullFare) || fullFare < baseFare || fullFare > 100000) {
    throw new Error('Full-route fare must be greater than or equal to the base fare (max ₹100,000).');
  }

  const ticketConfig = {
    baseFare: Math.round(baseFare),
    fullFare: Math.round(fullFare),
    seatType: String(config.seatType || '').trim().slice(0, 80),
    womanSeatsNote: String(config.womanSeatsNote || '').trim().slice(0, 160),
    boardingPoint: String(config.boardingPoint || '').trim().slice(0, 160),
    fareNotes: String(config.fareNotes || '').trim().slice(0, 240),
  };

  try {
    await updateDoc(doc(db, 'buses', code), {
      ticketConfig,
      updatedAt: serverTimestamp(),
    });
    await logActivityToFirestore(
      `Updated ticket pricing & details for ${code} (₹${ticketConfig.baseFare}–₹${ticketConfig.fullFare})`
    );
    await hydrateAdminState();
    return ticketConfig;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `buses/${code}`);
  }
}

const ADMIN_BACKUP_LIMIT_PER_COLLECTION = 500;
const ADMIN_BACKUP_COLLECTIONS = Object.freeze([
  'users',
  'admins',
  'staffRoster',
  'staffPhoneRoster',
  'buses',
  'locations',
  'locationRecords',
  'routes',
  'drivers',
  'conductors',
  'assignments',
  'govtTicketFeed',
  'privateBookings',
  'extraTimeRequests',
  'emergencyReports',
  'contactMessages',
  'activities',
  'ticketLookups',
  'seatLocks',
  'ticketBookings',
]);

const SENSITIVE_BACKUP_KEYS = new Set([
  'password',
  'passwordHash',
  'accessToken',
  'refreshToken',
  'idToken',
  'secret',
  'apiKey',
]);

function serializeBackupValue(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;

  if (typeof value.toDate === 'function') {
    return value.toDate().toISOString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (
    typeof value.seconds === 'number' &&
    typeof value.nanoseconds === 'number' &&
    Object.keys(value).length === 2
  ) {
    return new Date(value.seconds * 1000 + Math.floor(value.nanoseconds / 1e6)).toISOString();
  }

  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => serializeBackupValue(item, seen));
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_BACKUP_KEYS.has(k)) continue;
    out[k] = serializeBackupValue(v, seen);
  }
  return out;
}

export async function adminExportDatabaseBackup() {
  const adminSession = getAdminSession();
  if (!adminSession) {
    throw new Error('Administrator authentication required.');
  }

  if (APP_CONFIG.MODE !== 'firebase') {
    const state = getState();
    const collections = {};
    const counts = {};
    let totalDocuments = 0;

    for (const colName of ADMIN_BACKUP_COLLECTIONS) {
      const rows = Array.isArray(state[colName]) ? state[colName] : [];
      const sliced = rows.slice(0, ADMIN_BACKUP_LIMIT_PER_COLLECTION).map((row) =>
        serializeBackupValue(row)
      );
      collections[colName] = sliced;
      counts[colName] = sliced.length;
      totalDocuments += sliced.length;
    }

    return {
      app: 'Go Route',
      formatVersion: 1,
      databaseId: 'local',
      exportedAt: new Date().toISOString(),
      exportedBy: adminSession.email || 'admin',
      limitPerCollection: ADMIN_BACKUP_LIMIT_PER_COLLECTION,
      counts,
      totalDocuments,
      truncatedCollections: [],
      collections,
    };
  }

  if (!auth.currentUser) {
    throw new Error('Administrator sign-in session expired. Please sign in again.');
  }

  const collections = {};
  const counts = {};
  const truncatedCollections = [];
  const errors = {};
  let totalDocuments = 0;

  const batchSize = 5;
  for (let i = 0; i < ADMIN_BACKUP_COLLECTIONS.length; i += batchSize) {
    const chunk = ADMIN_BACKUP_COLLECTIONS.slice(i, i + batchSize);
    const results = await Promise.all(
      chunk.map(async (colName) => {
        try {
          const snap = await getDocs(
            query(collection(db, colName), limit(ADMIN_BACKUP_LIMIT_PER_COLLECTION))
          );
          const docs = snap.docs.map((docSnap) => ({
            id: docSnap.id,
            ...serializeBackupValue(docSnap.data() || {}),
          }));
          return { colName, docs, error: null };
        } catch (error) {
          return { colName, docs: null, error };
        }
      })
    );

    for (const { colName, docs, error } of results) {
      if (error) {
        if (error?.code === 'permission-denied') {
          handleFirestoreError(error, OperationType.LIST, colName);
        }
        errors[colName] = error?.message || 'Unable to read collection.';
        collections[colName] = [];
        counts[colName] = 0;
        continue;
      }

      collections[colName] = docs;
      counts[colName] = docs.length;
      totalDocuments += docs.length;
      if (docs.length === ADMIN_BACKUP_LIMIT_PER_COLLECTION) {
        truncatedCollections.push(colName);
      }
    }
  }

  try {
    await logActivityToFirestore(
      `Downloaded admin-only JSON database backup (${totalDocuments} records across ${ADMIN_BACKUP_COLLECTIONS.length} collections)`
    );
  } catch {
    // Non-fatal: never block a completed backup download if activity logging fails.
  }

  return {
    app: 'Go Route',
    formatVersion: 1,
    databaseId: FIRESTORE_DATABASE_ID,
    exportedAt: new Date().toISOString(),
    exportedBy: auth.currentUser.email || adminSession.email || 'admin',
    limitPerCollection: ADMIN_BACKUP_LIMIT_PER_COLLECTION,
    counts,
    totalDocuments,
    truncatedCollections,
    errors: Object.keys(errors).length ? errors : undefined,
    collections,
  };
}

