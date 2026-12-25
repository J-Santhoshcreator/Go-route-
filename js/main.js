/**
 * GoRoute Application Router & Bootstrap
 * Pure Vanilla ES6+ JavaScript — Zero frameworks.
 */
import { hydratePublicState } from './api.js';
import {
  renderBusHomePage,
  renderContactPage,
  renderEmergencyPage,
  renderExtraTimePage,
  renderLookupPage,
  renderPrivacyPage,
  renderRequestStatusPage,
  renderRoutePage,
} from './pages/passenger.js';
import { renderStaffLoginPage, renderStaffSection } from './pages/staff.js';
import { renderAdminLoginPage, renderAdminSection } from './pages/admin.js';
import {
  initRealtimeSocket,
  joinAdminRoom,
  joinBusRoom,
  joinStaffRoom,
  onRealtimeEvent,
} from './realtime.js';
import {
  getAdminSession,
  getOrCreateDeviceId,
  getSeenDecisions,
  getSession,
  getState,
  getTrackedRequestIds,
  markDecisionSeen,
  subscribe,
} from './store.js';
import { closeModal, showToast } from './ui.js';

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
}

function getDefaultPortalHash() {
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

function renderRoute({ preserveScroll = false } = {}) {
  if (!preserveScroll) {
    closeModal();
  }
  const rawHash = window.location.hash || getDefaultPortalHash();
  const path = rawHash.replace(/^#/, '').split('?')[0];
  const segments = path.split('/').filter(Boolean);

  if (!preserveScroll) {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  // Staff Portal
  if (segments[0] === 'staff') {
    joinStaffRoom();
    if (segments[1] === 'login') {
      renderStaffLoginPage(appRoot, navigate);
      return;
    }
    renderStaffSection(appRoot, segments[1] || 'dashboard', navigate);
    return;
  }

  // Admin Portal
  if (segments[0] === 'admin') {
    joinAdminRoom();
    if (segments[1] === 'login') {
      renderAdminLoginPage(appRoot, navigate);
      return;
    }
    renderAdminSection(appRoot, segments[1] || 'dashboard', navigate);
    return;
  }

  // Separate Contact & Privacy Policy pages
  if (segments[0] === 'contact') {
    renderContactPage(appRoot);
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
    const sub = segments[2] || '';
    if (sub === 'route' || sub === 'map') {
      renderRoutePage(appRoot, busNumber);
    } else if (sub === 'extra-time') {
      renderExtraTimePage(appRoot, busNumber);
    } else if (sub === 'requests') {
      renderRequestStatusPage(appRoot, busNumber);
    } else if (sub === 'emergency') {
      renderEmergencyPage(appRoot, busNumber);
    } else {
      renderBusHomePage(appRoot, busNumber, navigate);
    }
    checkPassengerNotifications(getState());
    return;
  }

  // Default Passenger Bus Lookup
  renderLookupPage(appRoot, navigate);
}

window.addEventListener('hashchange', () => renderRoute());
window.addEventListener('online', updateOfflineBanner);
window.addEventListener('offline', updateOfflineBanner);

subscribe((nextState) => {
  checkPassengerNotifications(nextState);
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

updateOfflineBanner();
renderRoute();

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
