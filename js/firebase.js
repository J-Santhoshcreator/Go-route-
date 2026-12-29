/**
 * GoRoute Firebase Initialization & Error Handling
 * Uses Cloud Firestore (named database from firebase-applet-config.json) and Firebase Auth (Google Sign-In).
 */
import { initializeApp } from 'firebase/app';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  getAuth,
  isSignInWithEmailLink,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  sendSignInLinkToEmail,
  signInWithEmailAndPassword,
  signInWithEmailLink,
  signInWithPopup,
  signOut,
  updatePassword,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, initializeFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

const isBrowser = typeof window !== 'undefined';

export const db = isBrowser
  ? initializeFirestore(
      app,
      {
        experimentalForceLongPolling: true,
        experimentalLongPollingOptions: { timeoutSeconds: 25 },
      },
      firebaseConfig.firestoreDatabaseId || undefined
    )
  : firebaseConfig.firestoreDatabaseId
    ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
    : getFirestore(app);

export const auth = getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const appleProvider = new OAuthProvider('apple.com');
appleProvider.addScope('email');
appleProvider.addScope('name');

const PENDING_EMAIL_LINK_KEY = 'goroute_pending_email_link_v1';

export const BOOTSTRAPPED_ADMIN_EMAILS = [
  'suyambusanthosh02@gmail.com',
  'r25cs074@vvcoe.org',
];

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function emailToKey(email) {
  return String(email || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_');
}

export function normalizeE164Phone(phone) {
  const raw = String(phone || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (raw.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

export function phoneToKey(phone) {
  const digits = normalizeE164Phone(phone).replace(/\D/g, '');
  return digits ? `p_${digits}` : '';
}

export function isBootstrappedAdminEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  return BOOTSTRAPPED_ADMIN_EMAILS.includes(normalized);
}

export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid || null,
      email: auth.currentUser?.email || null,
      phoneNumber: auth.currentUser?.phoneNumber || null,
      emailVerified: auth.currentUser?.emailVerified || false,
      isAnonymous: auth.currentUser?.isAnonymous || false,
      tenantId: auth.currentUser?.tenantId || null,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function signInWithGoogle() {
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
}

export async function signInWithApple() {
  const cred = await signInWithPopup(auth, appleProvider);
  return cred.user;
}

export async function signInWithEmailPassword(email, password) {
  const cred = await signInWithEmailAndPassword(
    auth,
    String(email || '').trim(),
    String(password || '')
  );
  return cred.user;
}

export function readPendingEmailLinkMeta() {
  try {
    const raw = window.localStorage.getItem(PENDING_EMAIL_LINK_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearPendingEmailLinkMeta() {
  try {
    window.localStorage.removeItem(PENDING_EMAIL_LINK_KEY);
  } catch {
    // ignore storage issues
  }
}

export async function sendEmailOtpSignInLink(email, targetRole = 'staff') {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const safeRole = targetRole === 'admin' ? 'admin' : 'staff';
  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const continueUrl = `${baseUrl}?otpRole=${encodeURIComponent(safeRole)}#/${safeRole}`;
  await sendSignInLinkToEmail(auth, cleanEmail, {
    url: continueUrl,
    handleCodeInApp: true,
  });
  try {
    window.localStorage.setItem(
      PENDING_EMAIL_LINK_KEY,
      JSON.stringify({ email: cleanEmail, role: safeRole, sentAt: new Date().toISOString() })
    );
  } catch {
    // ignore storage issues
  }
  return { email: cleanEmail, role: safeRole };
}

export function isCurrentUrlEmailOtpLink() {
  if (typeof window === 'undefined') return false;
  return isSignInWithEmailLink(auth, window.location.href);
}

export async function completeEmailOtpSignIn(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cred = await signInWithEmailLink(auth, cleanEmail, window.location.href);
  clearPendingEmailLinkMeta();
  return cred.user;
}

export function hasPasswordProvider(user = auth.currentUser) {
  return Boolean(user?.providerData?.some((p) => p.providerId === 'password'));
}

export async function changeCurrentUserPassword(currentPassword, newPassword) {
  const user = auth.currentUser;
  if (!user || !user.email) {
    throw new Error('You must be signed in to change your password.');
  }
  const credential = EmailAuthProvider.credential(user.email, String(currentPassword || ''));
  await reauthenticateWithCredential(user, credential);
  await updatePassword(user, String(newPassword || ''));
}

export async function sendCurrentUserPasswordReset(email = auth.currentUser?.email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) {
    throw new Error('A verified email address is required to send a password reset link.');
  }
  await sendPasswordResetEmail(auth, cleanEmail);
  return cleanEmail;
}

const beforeSignOutListeners = new Set();

export function onBeforeSignOut(fn) {
  if (typeof fn === 'function') {
    beforeSignOutListeners.add(fn);
  }
  return () => beforeSignOutListeners.delete(fn);
}

export async function signOutFirebase() {
  beforeSignOutListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore teardown errors
    }
  });
  await signOut(auth);
}

export function subscribeAuthState(callback) {
  return onAuthStateChanged(auth, callback);
}

function isOfflineOrUnavailableError(error) {
  const code = error && typeof error === 'object' ? error.code : '';
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error || '').toLowerCase();
  return code === 'unavailable' || msg.includes('the client is offline') || msg.includes('could not reach cloud firestore');
}

async function testConnection() {
  if (!firebaseConfig?.projectId || !firebaseConfig?.apiKey || !firebaseConfig?.firestoreDatabaseId) {
    console.error('Please check your Firebase configuration.');
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  const ref = doc(db, 'test', 'connection');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await getDocFromServer(ref);
      return;
    } catch (error) {
      if (!isOfflineOrUnavailableError(error)) {
        return;
      }
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          return;
        }
        continue;
      }
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (isBrowser) {
  testConnection();
}

export { firebaseConfig };
