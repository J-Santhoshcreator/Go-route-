/**
 * Shared Staff Portal Shell, Session Helpers & Geolocation State
 */
import { logoutStaffSession } from '../../core/api.js';
import { getState } from '../../core/store.js';
import { renderBrand, showToast } from '../../core/ui.js';

let hydratedStaffId = null;
let geoWatchId = null;
let lastGeoPushMs = 0;
let geoState = {
  active: false,
  busNumber: '',
  lat: null,
  lng: null,
  accuracy: null,
  timestamp: null,
  error: '',
};

export function getHydratedStaffId() {
  return hydratedStaffId;
}

export function setHydratedStaffId(id) {
  hydratedStaffId = id;
}

export function getGeoState() {
  return geoState;
}

export function setGeoState(next) {
  geoState = next;
}

export function getGeoWatchId() {
  return geoWatchId;
}

export function setGeoWatchId(id) {
  geoWatchId = id;
}

export function getLastGeoPushMs() {
  return lastGeoPushMs;
}

export function setLastGeoPushMs(ms) {
  lastGeoPushMs = ms;
}

export function stopStaffGeolocation() {
  if (geoWatchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
    navigator.geolocation.clearWatch(geoWatchId);
  }
  geoWatchId = null;
  geoState = { ...geoState, active: false };
}

export function renderStaffShell(activeSection, session, contentHtml) {
  const s = getState();
  const pendingEt = s.extraTimeRequests.filter((r) => r.status === 'Pending').length;
  const pendingEmg = s.emergencyReports.filter((r) => r.status === 'Pending').length;

  return `
    <div class="s-shell">
      <header class="s-header">
        <div class="s-header__inner">
          ${renderBrand({ light: true, href: '#/staff' })}
          <nav class="s-nav" aria-label="Staff navigation">
            <a href="#/staff" class="s-nav__link ${activeSection === 'dashboard' ? 'is-active' : ''}">Dashboard</a>
            <a href="#/staff/extra-time" class="s-nav__link ${activeSection === 'extra-time' ? 'is-active' : ''}">
              <span>Extra-Time</span>
              ${pendingEt > 0 ? `<span class="s-nav__count">${pendingEt}</span>` : ''}
            </a>
            <a href="#/staff/emergencies" class="s-nav__link ${activeSection === 'emergencies' ? 'is-active' : ''}">
              <span>Emergencies</span>
              ${pendingEmg > 0 ? `<span class="s-nav__count s-nav__count--danger">${pendingEmg}</span>` : ''}
            </a>
            <a href="#/staff/verification" class="s-nav__link ${activeSection === 'verification' ? 'is-active' : ''}">Verification</a>
            <a href="#/staff/profile" class="s-nav__link ${activeSection === 'profile' ? 'is-active' : ''}">Profile</a>
          </nav>
          <div class="row-wrap" style="flex-wrap:nowrap; flex-shrink:0;">
            <a href="#/" class="s-nav__link s-hide-mobile">Passenger View</a>
            <button type="button" id="staff-logout-btn" class="btn btn--secondary btn--sm">Sign Out</button>
          </div>
        </div>
      </header>

      <main id="app-main" class="s-main">
        ${contentHtml}
      </main>
    </div>
  `;
}

export function wireLogout(root, navigate) {
  root.querySelector('#staff-logout-btn')?.addEventListener('click', async () => {
    stopStaffGeolocation();
    hydratedStaffId = null;
    await logoutStaffSession();
    showToast({ title: 'Signed out', message: 'You have exited the staff portal.', type: 'info' });
    navigate('#/staff/login');
  });
}
