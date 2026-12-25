/**
 * GoRoute Application Router & Bootstrap
 * Pure Vanilla ES6+ JavaScript — Zero frameworks.
 */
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
  getOrCreateDeviceId,
  getSeenDecisions,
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
  const hash = window.location.hash || '#/';
  if (hash.startsWith('#/staff') || hash.startsWith('#/admin')) return;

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

function renderRoute() {
  closeModal();
  const rawHash = window.location.hash || getDefaultPortalHash();
  const path = rawHash.replace(/^#/, '').split('?')[0];
  const segments = path.split('/').filter(Boolean);

  window.scrollTo({ top: 0, behavior: 'auto' });

  // Staff Portal
  if (segments[0] === 'staff') {
    if (segments[1] === 'login') {
      renderStaffLoginPage(appRoot, navigate);
      return;
    }
    renderStaffSection(appRoot, segments[1] || 'dashboard', navigate);
    return;
  }

  // Admin Portal
  if (segments[0] === 'admin') {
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

window.addEventListener('hashchange', renderRoute);
window.addEventListener('online', updateOfflineBanner);
window.addEventListener('offline', updateOfflineBanner);

subscribe((nextState) => {
  checkPassengerNotifications(nextState);
});

updateOfflineBanner();
renderRoute();
