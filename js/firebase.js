/**
 * GoRoute Firebase Initialization & Error Handling
 * Uses Cloud Firestore (named database from firebase-applet-config.json) and Firebase Auth (Google Sign-In).
 */
import { initializeApp } from 'firebase/app';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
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

function buildSignInLinkFromInput(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return window.location.href;

  // Case 1: Full URL pasted from email inbox
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Invalid protocol');
      }
      // Firebase wraps links via firebaseapp.com or directly on the app URL.
      // Pass through verbatim if Firebase recognizes it; otherwise unwrap `link` or `continueUrl` query params.
      if (isSignInWithEmailLink(auth, trimmed)) {
        return trimmed;
      }
      const nestedLink = parsed.searchParams.get('link') || parsed.searchParams.get('continueUrl');
      if (nestedLink && isSignInWithEmailLink(auth, nestedLink)) {
        return nestedLink;
      }
      const codeParam = parsed.searchParams.get('oobCode');
      if (codeParam) {
        const base = `${window.location.origin}${window.location.pathname}`;
        return `${base}?mode=signIn&oobCode=${encodeURIComponent(codeParam)}&apiKey=${encodeURIComponent(firebaseConfig.apiKey || '')}`;
      }
    } catch {
      const err = new Error('Please paste a valid verification link or code from your email.');
      err.code = 'auth/invalid-action-code';
      throw err;
    }
    const err = new Error('That link does not look like a valid sign-in verification link.');
    err.code = 'auth/invalid-action-code';
    throw err;
  }

  // Case 2: User pasted `oobCode=...` snippet or just the raw oobCode string
  let code = trimmed;
  const match = trimmed.match(/oobCode=([^&\s#]+)/i);
  if (match && match[1]) {
    try {
      code = decodeURIComponent(match[1]);
    } catch {
      code = match[1];
    }
  }
  code = code.trim();
  if (!/^[a-zA-Z0-9_-]{12,200}$/.test(code)) {
    const err = new Error('Please paste the full sign-in link or the verification code from your email.');
    err.code = 'auth/invalid-action-code';
    throw err;
  }
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}?mode=signIn&oobCode=${encodeURIComponent(code)}&apiKey=${encodeURIComponent(firebaseConfig.apiKey || '')}`;
}

export async function completeEmailOtpSignIn(email, rawLinkOrCode = '') {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const signInUrl = buildSignInLinkFromInput(rawLinkOrCode);
  const cred = await signInWithEmailLink(auth, cleanEmail, signInUrl);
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

export function isOfflineOrUnavailableError(error) {
  const code = error && typeof error === 'object' ? error.code : '';
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error || '').toLowerCase();
  return (
    code === 'unavailable' ||
    msg.includes('the client is offline') ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes('failed to fetch') ||
    msg.includes('network error')
  );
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
  const retryDelaysMs = [2500, 5000];
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      await getDocFromServer(ref);
      return;
    } catch (error) {
      if (!isOfflineOrUnavailableError(error)) {
        return;
      }
      if (attempt < retryDelaysMs.length) {
        await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          return;
        }
        continue;
      }
      const msg = error instanceof Error ? error.message.toLowerCase() : String(error || '').toLowerCase();
      if (msg.includes('the client is offline')) {
        console.error('Please check your Firebase configuration.');
      } else {
        console.warn('Firestore is temporarily unreachable; operating in offline mode until reconnected.');
      }
    }
  }
}

if (isBrowser) {
  testConnection();
}

export { firebaseConfig };
