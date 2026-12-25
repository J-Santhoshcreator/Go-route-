/**
 * GoRoute Firebase Web Modular SDK Integration
 * Uses Firebase Auth (Google Sign-In via signInWithPopup) and Firestore
 * with explicit firestoreDatabaseId and structured FirestoreErrorInfo handling.
 */
import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const BOOTSTRAPPED_ADMIN_EMAIL = 'suyambusanthosh02@gmail.com';
const EMAIL_KEY_REGEX = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid || null,
      email: auth.currentUser?.email || null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId || null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}

let authReady = false;
let currentFirebaseUser = null;
const authListeners = new Set();
let cachedRoleInfo = { uid: null, role: null, checkedAt: 0 };

export function invalidateFirestoreRoleCache() {
  cachedRoleInfo = { uid: null, role: null, checkedAt: 0 };
}

onAuthStateChanged(auth, (user) => {
  authReady = true;
  currentFirebaseUser = user;
  invalidateFirestoreRoleCache();
  authListeners.forEach((fn) => fn({ authReady, user }));
});

export function getFirebaseAuthState() {
  return { authReady, user: currentFirebaseUser };
}

export function onFirebaseAuthChange(listener) {
  authListeners.add(listener);
  if (authReady) listener({ authReady, user: currentFirebaseUser });
  return () => authListeners.delete(listener);
}

export async function signInWithGooglePopup() {
  const cred = await signInWithPopup(auth, googleProvider);
  const idToken = await cred.user.getIdToken();
  invalidateFirestoreRoleCache();
  return { user: cred.user, idToken };
}

export async function signOutFirebase() {
  invalidateFirestoreRoleCache();
  try {
    await signOut(auth);
  } catch {
    // ignore signOut errors when not signed in
  }
}

function normalizeEmailKey(email) {
  return String(email || '').trim().toLowerCase();
}

export async function resolveFirestoreRole(user = auth.currentUser) {
  if (!user?.uid || !user.emailVerified) return null;

  const now = Date.now();
  if (cachedRoleInfo.uid === user.uid && cachedRoleInfo.role && now - cachedRoleInfo.checkedAt < 60_000) {
    return cachedRoleInfo.role;
  }

  const emailKey = normalizeEmailKey(user.email);
  let resolvedRole = 'Passenger';

  try {
    if (emailKey === BOOTSTRAPPED_ADMIN_EMAIL) {
      resolvedRole = 'Admin';
    } else {
      const adminSnap = await getDoc(doc(db, 'admins', user.uid));
      if (adminSnap.exists()) {
        resolvedRole = 'Admin';
      } else {
        const userSnap = await getDoc(doc(db, 'users', user.uid));
        if (userSnap.exists()) {
          const docRole = userSnap.data()?.role;
          if (docRole === 'Admin' || docRole === 'Staff') {
            resolvedRole = docRole;
          }
        }
        if (resolvedRole === 'Passenger' && EMAIL_KEY_REGEX.test(emailKey)) {
          const inviteSnap = await getDoc(doc(db, 'staffEmails', emailKey));
          if (inviteSnap.exists() && inviteSnap.data()?.status === 'Active') {
            resolvedRole = 'Staff';
          }
        }
      }
    }
  } catch {
    // Preserve conservative Passenger fallback if offline or denied
  }

  cachedRoleInfo = { uid: user.uid, role: resolvedRole, checkedAt: now };
  return resolvedRole;
}

export async function syncUserProfileToFirestore(user, requestedRole = 'Passenger', staffId = '') {
  if (!user?.uid || !user.emailVerified) return;
  const path = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);
  try {
    invalidateFirestoreRoleCache();
    const permittedRole = await resolveFirestoreRole(user);
    const snap = await getDoc(userRef);
    const displayName = String(user.displayName || user.email || 'GoRoute User').slice(0, 120);

    let effectiveRole = 'Passenger';
    if (permittedRole === 'Admin') {
      effectiveRole = ['Passenger', 'Staff', 'Admin'].includes(requestedRole) ? requestedRole : 'Admin';
    } else if (permittedRole === 'Staff') {
      effectiveRole = requestedRole === 'Passenger' ? 'Passenger' : 'Staff';
    }

    if (!snap.exists()) {
      const payload = {
        uid: user.uid,
        displayName,
        email: normalizeEmailKey(user.email).slice(0, 200),
        role: effectiveRole,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (staffId) payload.staffId = String(staffId).slice(0, 40);
      await setDoc(userRef, payload);
    } else {
      const existing = snap.data() || {};
      const updates = {
        displayName,
        updatedAt: serverTimestamp(),
      };
      if (permittedRole === 'Admin' && effectiveRole !== existing.role) {
        updates.role = effectiveRole;
      } else if (permittedRole === 'Staff' && existing.role !== 'Staff' && effectiveRole === 'Staff') {
        updates.role = 'Staff';
        if (staffId) updates.staffId = String(staffId).slice(0, 40);
      }
      await updateDoc(userRef, updates);
    }
    invalidateFirestoreRoleCache();
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // Do not block primary backend operation on non-fatal profile sync error
    }
  }
}

export async function syncStaffInviteToFirestore(staffRecord) {
  const user = auth.currentUser;
  const emailKey = normalizeEmailKey(staffRecord?.email);
  if (!user?.uid || !staffRecord?.id || !EMAIL_KEY_REGEX.test(emailKey)) return;

  const role = await resolveFirestoreRole(user);
  if (role !== 'Admin') return;

  const path = `staffEmails/${emailKey}`;
  const ref = doc(db, 'staffEmails', emailKey);
  try {
    const snap = await getDoc(ref);
    const staffId = String(staffRecord.id).trim().toUpperCase().slice(0, 40);
    const status = staffRecord.status === 'Inactive' ? 'Inactive' : 'Active';
    const assignedBusNumber = String(staffRecord.assignedBusNumber || '').trim().toUpperCase().slice(0, 24);

    if (!snap.exists()) {
      await setDoc(ref, {
        email: emailKey,
        staffId,
        role: 'Staff',
        status,
        assignedBusNumber,
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        staffId,
        status,
        assignedBusNumber,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // Non-fatal mirror write
    }
  }
}

export async function deleteStaffEmailFromFirestore(email) {
  const user = auth.currentUser;
  const emailKey = normalizeEmailKey(email);
  if (!user?.uid || !EMAIL_KEY_REGEX.test(emailKey)) return;

  const role = await resolveFirestoreRole(user);
  if (role !== 'Admin') return;

  const path = `staffEmails/${emailKey}`;
  try {
    await deleteDoc(doc(db, 'staffEmails', emailKey));
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch {
      // Non-fatal mirror delete
    }
  }
}

export async function syncStaffDirectoryToFirestore(drivers = [], conductors = []) {
  const user = auth.currentUser;
  if (!user?.uid) return;
  const role = await resolveFirestoreRole(user);
  if (role !== 'Admin') return;

  const staffList = [...(drivers || []), ...(conductors || [])];
  for (const person of staffList) {
    if (EMAIL_KEY_REGEX.test(normalizeEmailKey(person?.email))) {
      await syncStaffInviteToFirestore(person);
    }
  }
}

export async function syncBusLocationToFirestore(busNumber, location) {
  const user = auth.currentUser;
  if (!user?.uid || !busNumber || !location) return;

  const role = await resolveFirestoreRole(user);
  if (role !== 'Admin' && role !== 'Staff') {
    // Browser's Firebase session belongs to a non-staff Passenger or unlinked account;
    // primary live GPS persists via Express + Socket.IO without firing an unprivileged Firestore write.
    return;
  }

  const cleanNum = String(busNumber).trim().toUpperCase();
  const path = `locations/${cleanNum}`;
  const locRef = doc(db, 'locations', cleanNum);
  try {
    const snap = await getDoc(locRef);
    const mutableFields = {
      status: ['live', 'stale', 'unavailable', 'disconnected'].includes(location.status)
        ? location.status
        : 'live',
      reportedByUid: user.uid,
      updatedAt: serverTimestamp(),
    };
    if (typeof location.lat === 'number') mutableFields.lat = location.lat;
    if (typeof location.lng === 'number') mutableFields.lng = location.lng;
    if (typeof location.accuracy === 'number') mutableFields.accuracy = location.accuracy;
    if (location.currentLabel) mutableFields.currentLabel = String(location.currentLabel).slice(0, 200);

    if (!snap.exists()) {
      await setDoc(locRef, {
        busNumber: cleanNum,
        ...mutableFields,
      });
    } else {
      await updateDoc(locRef, mutableFields);
    }
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // Non-fatal mirror write
    }
  }
}

export async function syncBusToFirestore(bus) {
  const user = auth.currentUser;
  if (!user?.uid || !bus?.id) return;

  const role = await resolveFirestoreRole(user);
  if (role !== 'Admin') return;

  const path = `buses/${bus.id}`;
  const busRef = doc(db, 'buses', bus.id);
  try {
    const snap = await getDoc(busRef);
    const mutableFields = {
      busNumber: String(bus.busNumber).toUpperCase().slice(0, 24),
      displayCode: String(bus.displayCode || bus.busNumber).slice(0, 32),
      type: bus.type === 'Private' ? 'Private' : 'Government',
      origin: String(bus.origin).slice(0, 120),
      destination: String(bus.destination).slice(0, 120),
      departureTime: String(bus.departureTime || '08:00').slice(0, 20),
      tripStatus: ['On Time', 'Boarding', 'Delayed', 'Completed'].includes(bus.tripStatus)
        ? bus.tripStatus
        : 'On Time',
      activeTripCode: String(bus.activeTripCode || '').slice(0, 40),
      routeId: String(bus.routeId || '').slice(0, 64),
      driverId: String(bus.driverId || '').slice(0, 40),
      conductorId: String(bus.conductorId || '').slice(0, 40),
      active: Boolean(bus.active),
      qrActive: Boolean(bus.qrActive),
      updatedAt: serverTimestamp(),
    };

    if (!snap.exists()) {
      await setDoc(busRef, {
        id: String(bus.id).slice(0, 64),
        ...mutableFields,
      });
    } else {
      await updateDoc(busRef, mutableFields);
    }
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // Non-fatal mirror write
    }
  }
}

export async function syncRouteToFirestore(route) {
  const user = auth.currentUser;
  if (!user?.uid || !route?.id) return;

  const role = await resolveFirestoreRole(user);
  if (role !== 'Admin') return;

  const path = `routes/${route.id}`;
  const routeRef = doc(db, 'routes', route.id);
  try {
    const snap = await getDoc(routeRef);
    const mutableFields = {
      name: String(route.name).slice(0, 160),
      origin: String(route.origin).slice(0, 120),
      destination: String(route.destination).slice(0, 120),
      distanceKm: Number(route.distanceKm) || 0,
      stops: Array.isArray(route.stops) ? route.stops.slice(0, 60) : [],
      updatedAt: serverTimestamp(),
    };

    if (!snap.exists()) {
      await setDoc(routeRef, {
        id: String(route.id).slice(0, 64),
        ...mutableFields,
      });
    } else {
      await updateDoc(routeRef, mutableFields);
    }
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // Non-fatal mirror write
    }
  }
}

export async function syncExtraTimeRequestToFirestore(req) {
  const user = auth.currentUser;
  if (!user?.uid || !user.emailVerified || !req?.requestId) return;

  const path = `extraTimeRequests/${req.requestId}`;
  const reqRef = doc(db, 'extraTimeRequests', req.requestId);
  try {
    const snap = await getDoc(reqRef);
    if (!snap.exists()) {
      await setDoc(reqRef, {
        requestId: String(req.requestId).slice(0, 64),
        ownerUid: user.uid,
        deviceId: String(req.deviceId || 'DEV-WEB').slice(0, 128),
        busNumber: String(req.busNumber).toUpperCase().slice(0, 24),
        passengerName: String(req.passengerName).slice(0, 120),
        passengerRef: String(req.passengerRef).slice(0, 64),
        minutesRequested: Math.min(60, Math.max(1, Number(req.minutesRequested) || 5)),
        reason: String(req.reason).slice(0, 500),
        status: 'Pending',
        verificationStatus: ['Verified', 'Pending', 'Not Verified'].includes(req.verificationStatus)
          ? req.verificationStatus
          : 'Pending',
        staffNote: String(req.staffNote || '').slice(0, 500),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const role = await resolveFirestoreRole(user);
      const existing = snap.data() || {};
      if (role === 'Admin' || (role === 'Staff' && ['Pending', 'Acknowledged'].includes(existing.status))) {
        await updateDoc(reqRef, {
          status: ['Pending', 'Acknowledged', 'Approved', 'Declined'].includes(req.status)
            ? req.status
            : existing.status,
          verificationStatus: ['Verified', 'Pending', 'Not Verified'].includes(req.verificationStatus)
            ? req.verificationStatus
            : existing.verificationStatus || 'Pending',
          staffNote: String(req.staffNote || '').slice(0, 500),
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // Non-fatal mirror write
    }
  }
}

export async function syncEmergencyReportToFirestore(rep) {
  const user = auth.currentUser;
  if (!user?.uid || !user.emailVerified || !rep?.requestId) return;

  const path = `emergencyReports/${rep.requestId}`;
  const repRef = doc(db, 'emergencyReports', rep.requestId);
  try {
    const snap = await getDoc(repRef);
    if (!snap.exists()) {
      await setDoc(repRef, {
        requestId: String(rep.requestId).slice(0, 64),
        ownerUid: user.uid,
        busNumber: String(rep.busNumber).toUpperCase().slice(0, 24),
        category: String(rep.category).slice(0, 100),
        passengerName: String(rep.passengerName).slice(0, 120),
        description: String(rep.description).slice(0, 1000),
        status: 'Pending',
        staffNote: String(rep.staffNote || '').slice(0, 500),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const role = await resolveFirestoreRole(user);
      const existing = snap.data() || {};
      if (role === 'Admin' || (role === 'Staff' && existing.status !== 'Handled')) {
        await updateDoc(repRef, {
          status: ['Pending', 'Acknowledged', 'Handled'].includes(rep.status) ? rep.status : existing.status,
          staffNote: String(rep.staffNote || '').slice(0, 500),
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // Non-fatal mirror write
    }
  }
}
