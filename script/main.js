/**
 * GoRoute Application Router & Bootstrap
 * Pure HTML5, CSS3, Vanilla ES6+ JavaScript + Bootstrap 5 + Firebase Auth & Cloud Firestore.
 */
import {
  completeAuthFromEmailOtpLink,
  hydrateAdminState,
  hydratePublicState,
  hydrateStaffInbox,
  resolveAdminFromCurrentUser,
  resolveStaffFromCurrentUser,
  seedInitialFirestoreIfNeeded,
} from './core/api.js';
import {
  auth,
  clearPendingEmailLinkMeta,
  isBootstrappedAdminEmail,
  isCurrentUrlEmailOtpLink,
  readPendingEmailLinkMeta,
  signOutFirebase,
  subscribeAuthState,
} from './core/firebase.js';
import {
  removePersistentPassengerNav,
  renderBookTicketPage,
  renderBusHomePage,
  renderContactPage,
  renderCorridorPage,
  renderEmergencyPage,
  renderExtraTimePage,
  renderFeedbackPage,
  renderLookupPage,
  renderMyTicketsPage,
  renderNotFoundPage,
  renderPrivacyPage,
  renderRequestStatusPage,
  renderRoutePage,
} from './pages/passenger/index.js';
import { renderStaffLoginPage, renderStaffSection } from './pages/staff/index.js';
import { renderAdminSection } from './pages/admin/index.js';
import {
  initRealtimeSocket,
  joinAdminRoom,
  joinBusRoom,
  joinStaffRoom,
  leaveProtectedRooms,
  onRealtimeEvent,
  subscribeExtraTimeUpdates,
  unsubscribeBusSeatLocks,
} from './core/realtime.js';
import {
  clearAdminSession,
  clearSession,
  getAdminSession,
  getOrCreateDeviceId,
  getSeenDecisions,
  getSession,
  getState,
  getTrackedRequestIds,
  markDecisionSeen,
  purgeSensitiveCachedState,
  subscribe,
} from './core/store.js';
import { closeModal, openModal, showToast } from './core/ui.js';

const appRoot = document.getElementById('app');
const offlineBanner = document.getElementById('offline-banner');

function navigate(hash) {
  if (window.location.hash === hash) {
    renderRoute();
  } else {
    window.location.hash = hash;
  }
}

function updateOfflineBanner() {
  if (!offlineBanner) return;
  if (!navigator.onLine) {
    offlineBanner.textContent =
      'You are currently offline. Viewing cached route information; live updates require a connection.';
    offlineBanner.hidden = false;
  } else {
    offlineBanner.hidden = true;
  }
}

function checkPassengerNotifications(nextState) {
  const portal = document.body?.dataset?.portal;
  const hash = window.location.hash || getDefaultPortalHash();
  if (portal === 'staff' || portal === 'admin' || hash.startsWith('#/staff') || hash.startsWith('#/admin')) {
    return;
  }

  const deviceId = getOrCreateDeviceId();
  const tracked = getTrackedRequestIds();
  const seen = getSeenDecisions();
  const requests = nextState.extraTimeRequests || [];

  requests.forEach((req) => {
    const isRelevant = req.deviceId
      ? req.deviceId === deviceId
      : tracked.includes(req.requestId);
    if (!isRelevant) return;
    if (!['Approved', 'Declined', 'Acknowledged', 'Handled'].includes(req.status)) return;

    const statusKey = `${req.status}_${req.decidedAt || ''}`;
    if (seen[req.requestId] === statusKey) return;

    markDecisionSeen(req.requestId, statusKey);

    if (req.status === 'Approved') {
      showToast({
        title: 'Request Approved',
        message: 'Your extra-time request has been approved by the bus staff.',
        type: 'success',
        duration: 7000,
      });
    } else if (req.status === 'Declined') {
      showToast({
        title: 'Request Declined',
        message: "Your extra-time request has been declined. Please follow the bus staff's instructions.",
        type: 'danger',
        duration: 7000,
      });
    }
  });

  // Notify all passengers when staff triggers a 2-minute break departure alert
  const nowMs = Date.now();
  (nextState.buses || []).forEach((bus) => {
    const loc = bus?.location;
    if (!loc || loc.breakAlertActive !== true || !loc.breakAlertId) return;
    const leaveAtMs = Date.parse(loc.breakAlertLeaveAt || '');
    const sentAtMs = Date.parse(loc.breakAlertSentAt || '');
    const isFresh = Number.isFinite(leaveAtMs)
      ? nowMs < leaveAtMs + 60_000
      : Number.isFinite(sentAtMs) && nowMs - sentAtMs < 3 * 60_000;
    if (!isFresh) return;

    const seenKey = `brk_${bus.busNumber}`;
    if (seen[seenKey] === loc.breakAlertId) return;
    markDecisionSeen(seenKey, loc.breakAlertId);

    const busLabel = bus.displayCode || bus.busNumber;
    const message =
      loc.breakAlertMessage ||
      `Bus ${busLabel} is ready to leave ${loc.breakAlertStop || 'the break stop'} in 2 minutes. Please board now.`;

    showToast({
      title: `Leaving Break Stop Soon · ${busLabel}`,
      message,
      type: 'warning',
      duration: 12000,
    });

    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(`Go Route · ${busLabel} Leaving Soon`, { body: message });
      } catch {
        // ignore notification API errors in restricted iframes
      }
    }
  });
}

function getDefaultPortalHash() {
  if (document.body?.dataset?.defaultHash) return document.body.dataset.defaultHash;
  const portal = document.body?.dataset?.portal;
  if (portal === 'staff') return '#/staff';
  if (portal === 'admin') return '#/admin';
  return '#/';
}

function isUserTypingOrModalOpen() {
  const modalRoot = document.getElementById('modal-root');
  if (modalRoot && modalRoot.children.length > 0) return true;
  const active = document.activeElement;
  if (!active) return false;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName);
}

function syncTrackedRequestSubscriptions() {
  const portal = document.body?.dataset?.portal;
  if (portal === 'staff' || portal === 'admin') return;
  const tracked = getTrackedRequestIds();
  if (tracked.length) {
    subscribeExtraTimeUpdates(tracked);
  }
}

let restoringPortalRole = null;

async function restorePortalSessionIfNeeded(targetRole) {
  const user = auth.currentUser;
  if (!user || restoringPortalRole === targetRole) return;
  restoringPortalRole = targetRole;
  try {
    if (targetRole === 'admin') {
      const admin = await resolveAdminFromCurrentUser(user);
      if (admin && auth.currentUser?.uid === user.uid) {
        await seedInitialFirestoreIfNeeded();
        await hydrateAdminState();
        if (auth.currentUser?.uid === user.uid) joinAdminRoom();
      }
    } else if (targetRole === 'staff') {
      const staff = await resolveStaffFromCurrentUser(user);
      if (staff && auth.currentUser?.uid === user.uid) {
        if (isBootstrappedAdminEmail(user.email)) {
          await seedInitialFirestoreIfNeeded();
        }
        await hydrateStaffInbox();
        if (auth.currentUser?.uid === user.uid) joinStaffRoom();
      }
    }
    const rawHash = window.location.hash || getDefaultPortalHash();
    const seg0 = rawHash.replace(/^#/, '').split('?')[0].split('/').filter(Boolean)[0];
    if (seg0 === targetRole && !isUserTypingOrModalOpen()) {
      renderRoute({ preserveScroll: true });
    }
  } catch (err) {
    if (err?.code === 'DRIVER_BUS_MOVING') {
      clearSession();
      await signOutFirebase();
      showToast({
        title: 'Login Blocked — Bus Is Moving',
        message: err.message,
        type: 'warning',
      });
      renderRoute({ preserveScroll: false });
    } else {
      console.warn('Portal session restoration error:', err?.message || err);
    }
  } finally {
    if (restoringPortalRole === targetRole) {
      restoringPortalRole = null;
    }
  }
}

function renderRoute({ preserveScroll = false } = {}) {
  if (!preserveScroll) {
    closeModal();
  }
  const rawHash = window.location.hash || getDefaultPortalHash();
  const [path, rawQuery = ''] = rawHash.replace(/^#/, '').split('?');
  const hashParams = new URLSearchParams(rawQuery);
  const segments = path.split('/').filter(Boolean);

  if (!preserveScroll) {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  if (segments[0] !== 'book') {
    unsubscribeBusSeatLocks();
  }

  // Staff Portal
  if (segments[0] === 'staff') {
    removePersistentPassengerNav();
    if (getSession()) {
      joinStaffRoom();
    } else if (segments[1] !== 'login' && auth.currentUser) {
      restorePortalSessionIfNeeded('staff');
    }
    if (segments[1] === 'login') {
      renderStaffLoginPage(appRoot, navigate);
      return;
    }
    renderStaffSection(appRoot, segments[1] || 'dashboard', navigate);
    return;
  }

  // Admin Portal — strictly guarded: direct #/admin URLs are blocked without a verified in-memory session
  if (segments[0] === 'admin') {
    if (!getAdminSession()) {
      window.history.replaceState(null, '', `${window.location.pathname}#/`);
      syncTrackedRequestSubscriptions();
      renderLookupPage(appRoot, navigate);
      return;
    }
    removePersistentPassengerNav();
    joinAdminRoom();
    renderAdminSection(appRoot, segments[1] || 'dashboard', navigate);
    return;
  }

  // Online Concurrency-Safe Ticket Booking Page
  if (segments[0] === 'book') {
    syncTrackedRequestSubscriptions();
    const initialBus = segments[1] ? decodeURIComponent(segments[1]) : '';
    renderBookTicketPage(appRoot, initialBus, navigate, {
      fromStop: hashParams.get('from') || '',
      toStop: hashParams.get('to') || '',
      qrWalkIn: hashParams.get('qr') === '1',
      paxCount: Number(hashParams.get('pax')) || 1,
    });
    return;
  }

  // Passenger My Tickets & Cancellation / Refund Calculator Page
  if (segments[0] === 'my-tickets') {
    syncTrackedRequestSubscriptions();
    renderMyTicketsPage(appRoot, navigate);
    return;
  }

  // Live Corridor Finder (Non-Booking / Walk-In & Booking District/State Buses)
  if (segments[0] === 'corridor') {
    syncTrackedRequestSubscriptions();
    renderCorridorPage(appRoot, navigate);
    return;
  }

  // Separate Contact, Feedback & Privacy Policy pages
  if (segments[0] === 'contact') {
    renderContactPage(appRoot);
    return;
  }
  if (segments[0] === 'feedback') {
    renderFeedbackPage(appRoot);
    return;
  }
  if (segments[0] === 'privacy') {
    renderPrivacyPage(appRoot);
    return;
  }

  // Passenger Bus Pages
  if (segments[0] === 'bus' && segments[1]) {
    const busNumber = decodeURIComponent(segments[1]);
    joinBusRoom(busNumber);
    syncTrackedRequestSubscriptions();
    const sub = segments[2] || '';
    if (sub === 'location' || sub === 'route' || sub === 'map') {
      renderRoutePage(appRoot, busNumber);
    } else if (sub === 'extra-time') {
      renderExtraTimePage(appRoot, busNumber);
    } else if (sub === 'requests') {
      renderRequestStatusPage(appRoot, busNumber);
    } else if (sub === 'emergency') {
      renderEmergencyPage(appRoot, busNumber);
    } else if (!sub) {
      renderBusHomePage(appRoot, busNumber, navigate);
    } else {
      renderNotFoundPage(appRoot, path, navigate);
      return;
    }
    checkPassengerNotifications(getState());
    return;
  }

  // Unified Role-Based Login / Default Passenger Ticket Lookup
  if (segments.length === 0 || segments[0] === 'login') {
    syncTrackedRequestSubscriptions();
    renderLookupPage(appRoot, navigate);
    return;
  }

  // Custom 404 for unknown hash routes
  syncTrackedRequestSubscriptions();
  renderNotFoundPage(appRoot, path, navigate);
}

window.addEventListener('hashchange', () => renderRoute());
window.addEventListener('online', updateOfflineBanner);
window.addEventListener('offline', updateOfflineBanner);

subscribe((nextState) => {
  checkPassengerNotifications(nextState);
  syncTrackedRequestSubscriptions();
});

initRealtimeSocket();

onRealtimeEvent((evt) => {
  const rawHash = window.location.hash || getDefaultPortalHash();
  const path = rawHash.replace(/^#/, '').split('?')[0];
  const segments = path.split('/').filter(Boolean);

  if (segments[0] === 'staff' && getSession()) {
    if (evt.type === 'created') {
      showToast({
        title: 'New Extra-Time Request',
        message: `${evt.record?.passengerName || 'Passenger'} on ${evt.record?.busNumber || 'bus'}`,
        type: 'info',
      });
    } else if (evt.type === 'emergency:created') {
      showToast({
        title: 'Urgent Emergency Alert',
        message: `${evt.record?.category || 'Emergency'} reported on ${evt.record?.busNumber || 'bus'}`,
        type: 'danger',
        duration: 7000,
      });
    }
    if (!isUserTypingOrModalOpen() && ['dashboard', 'extra-time', 'emergencies', 'verification'].includes(segments[1] || 'dashboard')) {
      renderRoute({ preserveScroll: true });
    }
    return;
  }

  if (segments[0] === 'admin' && getAdminSession()) {
    if (evt.type === 'contact') {
      showToast({
        title: 'New Contact Message',
        message: `From ${evt.entry?.name || 'Passenger'}`,
        type: 'info',
      });
    }
    if (!isUserTypingOrModalOpen()) {
      renderRoute({ preserveScroll: true });
    }
    return;
  }

  if (segments[0] === 'bus' && segments[2] === 'requests' && evt.type === 'updated') {
    if (!isUserTypingOrModalOpen()) {
      renderRoute({ preserveScroll: true });
    }
  }
});

// Restore Firebase Auth session on reload for Staff & Admin portals
subscribeAuthState(async (user) => {
  const rawHash = window.location.hash || getDefaultPortalHash();
  const path = rawHash.replace(/^#/, '').split('?')[0];
  const segments = path.split('/').filter(Boolean);

  if (!user) {
    clearSession();
    clearAdminSession();
    purgeSensitiveCachedState();
    leaveProtectedRooms();
    if (segments[0] === 'staff' || segments[0] === 'admin') {
      renderRoute({ preserveScroll: true });
    }
    return;
  }

  try {
    if (segments[0] === 'admin') {
      const admin = await resolveAdminFromCurrentUser(user);
      if (admin && auth.currentUser?.uid === user.uid) {
        await seedInitialFirestoreIfNeeded();
        await hydrateAdminState();
        if (auth.currentUser?.uid === user.uid) joinAdminRoom();
        if (segments[1] === 'login') {
          navigate('#/admin');
          return;
        }
        renderRoute({ preserveScroll: true });
      } else {
        window.history.replaceState(null, '', `${window.location.pathname}#/`);
        renderRoute({ preserveScroll: true });
      }
    } else if (segments[0] === 'staff') {
      const staff = await resolveStaffFromCurrentUser(user);
      if (staff && auth.currentUser?.uid === user.uid) {
        if (isBootstrappedAdminEmail(user.email)) {
          await seedInitialFirestoreIfNeeded();
        }
        await hydrateStaffInbox();
        if (auth.currentUser?.uid === user.uid) joinStaffRoom();
        if (segments[1] === 'login') {
          navigate('#/staff');
          return;
        }
      }
      renderRoute({ preserveScroll: true });
    }
  } catch (err) {
    if (err?.code === 'DRIVER_BUS_MOVING') {
      clearSession();
      await signOutFirebase();
      showToast({
        title: 'Login Blocked — Bus Is Moving',
        message: err.message,
        type: 'warning',
      });
      renderRoute({ preserveScroll: false });
    } else {
      console.warn('Auth state restoration error:', err?.message || err);
    }
  }
});

async function handleIncomingEmailOtpLink() {
  if (!isCurrentUrlEmailOtpLink()) return;
  const params = new URLSearchParams(window.location.search);
  const pendingMeta = readPendingEmailLinkMeta();
  const hashStr = window.location.hash || '';
  const preferredRole =
    params.get('otpRole') === 'admin' ||
    pendingMeta?.role === 'admin' ||
    hashStr.startsWith('#/admin')
      ? 'admin'
      : 'staff';
  const targetHash = preferredRole === 'admin' ? '#/admin' : '#/staff';
  const cleanUrl = `${window.location.pathname}${targetHash}`;

  const finishWithEmail = async (email) => {
    const res = await completeAuthFromEmailOtpLink(email, preferredRole);
    window.history.replaceState({}, document.title, cleanUrl);
    showToast({
      title: res.role === 'admin' ? 'Admin signed in' : `Welcome, ${res.session.name}`,
      message: 'Email OTP sign-in verified.',
      type: 'success',
    });
    if (res.role === 'admin') {
      joinAdminRoom();
      navigate('#/admin');
    } else {
      joinStaffRoom();
      navigate('#/staff');
    }
  };

  if (pendingMeta?.email) {
    try {
      await finishWithEmail(pendingMeta.email);
      return;
    } catch (err) {
      clearPendingEmailLinkMeta();
      window.history.replaceState({}, document.title, cleanUrl);
      showToast({
        title: 'Email OTP link error',
        message: err?.message || 'Unable to verify this OTP sign-in link.',
        type: 'danger',
        duration: 7000,
      });
      return;
    }
  }

  openModal({
    title: 'Confirm Email to Complete Sign-In',
    bodyHtml: `
      <div class="stack-md">
        <p class="text-sm text-muted">
          Confirm the authorized ${preferredRole} email address that requested this OTP sign-in link.
        </p>
        <div class="form-field">
          <label for="otp-confirm-email" class="form-label">Email ID</label>
          <input id="otp-confirm-email" type="email" class="input" placeholder="name@goroute-transit.example" required />
        </div>
        <p id="otp-confirm-err" class="form-error" hidden></p>
      </div>
    `,
    footerButtons: [
      {
        label: 'Cancel',
        variant: 'btn--secondary',
        onClick: () => {
          window.history.replaceState({}, document.title, cleanUrl);
        },
      },
      {
        label: 'Complete Sign-In',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const emailVal = backdrop.querySelector('#otp-confirm-email')?.value?.trim() || '';
          const errEl = backdrop.querySelector('#otp-confirm-err');
          if (!emailVal) {
            if (errEl) {
              errEl.textContent = 'Please enter your email address.';
              errEl.hidden = false;
            }
            return false;
          }
          try {
            await finishWithEmail(emailVal);
          } catch (err) {
            if (errEl) {
              errEl.textContent = err?.message || 'Verification failed.';
              errEl.hidden = false;
            }
            return false;
          }
        },
      },
    ],
  });
}

updateOfflineBanner();
renderRoute();
handleIncomingEmailOtpLink();

hydratePublicState()
  .then(() => {
    const rawHash = window.location.hash || getDefaultPortalHash();
    const path = rawHash.replace(/^#/, '').split('?')[0];
    const segments = path.split('/').filter(Boolean);
    if (!segments[0] || segments[0] === 'bus') {
      if (!isUserTypingOrModalOpen()) {
        renderRoute({ preserveScroll: true });
      }
    }
  })
  .catch(() => {
    // Graceful fallback if offline
  });
