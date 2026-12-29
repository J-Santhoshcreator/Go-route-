/**
 * GoRoute Staff Portal
 * Supports mobile, tablet, and desktop layouts.
 * Zero example credentials shown on login screen; passwords never stored in localStorage.
 */
import { APP_CONFIG } from '../config.js';
import {
  changeStaffPassword,
  getBusDetailsSync,
  hydrateStaffInbox,
  logoutStaffSession,
  pushStaffLiveLocation,
  requestStaffPasswordResetEmail,
  staffAddPrivateBooking,
  staffIssueGovtTicket,
  updateEmergencyStatus,
  updateExtraTimeStatus,
  updateStaffProfile,
} from '../api.js';
import { hasPasswordProvider } from '../firebase.js';
import { icons } from '../icons.js';
import { getSession, getState } from '../store.js';
import { renderUnifiedLoginCard } from './login.js';
import {
  openModal,
  renderBrand,
  setButtonLoading,
  showConfirmModal,
  showToast,
} from '../ui.js';
import {
  escapeHtml,
  formatDateTime,
  normalizeBusNumber,
  statusBadgeClass,
} from '../utils.js';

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

function stopStaffGeolocation() {
  if (geoWatchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
    navigator.geolocation.clearWatch(geoWatchId);
  }
  geoWatchId = null;
  geoState = { ...geoState, active: false };
}

function renderStaffShell(activeSection, session, contentHtml) {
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

function wireLogout(root, navigate) {
  root.querySelector('#staff-logout-btn')?.addEventListener('click', async () => {
    stopStaffGeolocation();
    hydratedStaffId = null;
    await logoutStaffSession();
    showToast({ title: 'Signed out', message: 'You have exited the staff portal.', type: 'info' });
    navigate('#/staff/login');
  });
}

/* ---------- 7.1 Staff Login (Unified Role-Based Login: Email/Password or Google) ---------- */
export function renderStaffLoginPage(root, navigate) {
  root.innerHTML = `
    <div class="s-login-page">
      <div class="s-login-card">
        <div id="unified-staff-login"></div>
        <hr class="divider" />
        <div class="row-between text-xs text-muted">
          <a href="#/">Back to Passenger Portal</a>
          <a href="#/contact">Need help?</a>
        </div>
      </div>
    </div>
  `;

  renderUnifiedLoginCard({
    container: root.querySelector('#unified-staff-login'),
    defaultRole: 'staff',
    navigate,
    compact: true,
  });
}

/* ---------- Main Staff Router Entry ---------- */
export function renderStaffSection(root, section, navigate) {
  const session = getSession();
  if (!session) {
    hydratedStaffId = null;
    renderStaffLoginPage(root, navigate);
    return;
  }

  if (hydratedStaffId !== session.staffId) {
    hydratedStaffId = session.staffId;
    hydrateStaffInbox()
      .then(() => {
        if (getSession()?.staffId === session.staffId) {
          renderStaffView(root, session, section, navigate);
        }
      })
      .catch(() => {
        // Keep rendering local state if offline
      });
  }

  renderStaffView(root, session, section, navigate);
}

function renderStaffView(root, session, section, navigate) {
  if (section === 'extra-time') {
    renderExtraTimeInbox(root, session, navigate);
  } else if (section === 'emergencies') {
    renderEmergencyInbox(root, session, navigate);
  } else if (section === 'verification') {
    renderVerificationSection(root, session, navigate);
  } else if (section === 'profile') {
    renderStaffProfile(root, session, navigate);
  } else {
    renderStaffDashboard(root, session, navigate);
  }
}

/* ---------- 7.2 Staff Dashboard + Browser Geolocation API GPS Broadcaster ---------- */
function renderStaffDashboard(root, session, navigate) {
  const s = getState();
  const targetBusNum = geoState.busNumber || session.assignedBusNumber || s.buses[0]?.busNumber || '';
  const bus = targetBusNum ? getBusDetailsSync(targetBusNum) : null;
  const connStatus = navigator.onLine
    ? ['api', 'firebase'].includes(APP_CONFIG.MODE)
      ? 'Connected · Live'
      : 'Online'
    : 'Offline';

  const pendingEt = s.extraTimeRequests.filter((r) => r.status === 'Pending');
  const pendingEmg = s.emergencyReports.filter((r) => r.status === 'Pending');

  root.innerHTML = renderStaffShell(
    'dashboard',
    session,
    `
      <div class="s-page-head">
        <div>
          <h1 class="s-page-title">Staff Operations Dashboard</h1>
          <p class="s-page-sub">${escapeHtml(session.name)} · ${escapeHtml(session.role)} · ID ${escapeHtml(session.staffId)}</p>
        </div>
        <span class="badge ${navigator.onLine ? 'badge--success' : 'badge--danger'}">${escapeHtml(connStatus)}</span>
      </div>

      <section class="s-kpi-grid" aria-label="Assignment and inbox summary">
        <div class="s-kpi">
          <div class="s-kpi__label">Assigned Bus</div>
          <div class="s-kpi__value mono" style="font-size:1.25rem;">${escapeHtml(bus?.displayCode || session.assignedBusNumber || 'Unassigned')}</div>
          <div class="s-kpi__sub">${escapeHtml(bus ? `${bus.type} service` : 'Contact admin for assignment')}</div>
        </div>
        <div class="s-kpi">
          <div class="s-kpi__label">Active Trip</div>
          <div class="s-kpi__value mono" style="font-size:1.25rem;">${escapeHtml(bus?.activeTripCode || 'None')}</div>
          <div class="s-kpi__sub">${escapeHtml(bus ? `${bus.origin} → ${bus.destination}` : 'No scheduled trip')}</div>
        </div>
        <div class="s-kpi">
          <div class="s-kpi__label">Pending Extra-Time</div>
          <div class="s-kpi__value">${pendingEt.length}</div>
          <div class="s-kpi__sub">${s.extraTimeRequests.length} total in inbox</div>
        </div>
        <div class="s-kpi">
          <div class="s-kpi__label">Pending Emergencies</div>
          <div class="s-kpi__value" style="color:${pendingEmg.length ? 'var(--color-danger)' : 'var(--color-navy)'};">${pendingEmg.length}</div>
          <div class="s-kpi__sub">${s.emergencyReports.length} total reports</div>
        </div>
      </section>

      <section class="card stack-md mt-6" aria-label="Live Bus GPS Sharing">
        <div class="card__header" style="margin-bottom:0;">
          <div>
            <h2 class="card__title">Live Bus GPS Transmission (Geolocation API)</h2>
            <p class="text-xs text-muted mt-1">
              Uses browser Geolocation API after explicit device permission to broadcast live latitude, longitude, and accuracy to connected passengers.
            </p>
          </div>
          <span id="geo-badge" class="badge ${geoState.active ? 'badge--success' : 'badge--neutral'}">
            ${geoState.active ? 'Live Transmitting' : 'Inactive'}
          </span>
        </div>

        <div class="form-grid">
          <div class="form-field">
            <label for="geo-bus-select" class="form-label">Target Bus</label>
            <select id="geo-bus-select" class="select">
              ${
                s.buses.length
                  ? s.buses
                      .map(
                        (b) =>
                          `<option value="${escapeHtml(b.busNumber)}" ${normalizeBusNumber(targetBusNum) === normalizeBusNumber(b.busNumber) ? 'selected' : ''}>${escapeHtml(b.displayCode || b.busNumber)} — ${escapeHtml(b.origin)} to ${escapeHtml(b.destination)}</option>`
                      )
                      .join('')
                  : '<option value="">No active buses</option>'
              }
            </select>
          </div>
          <div class="kv-list">
            <div>
              <div class="kv-item__label">Last Coordinates</div>
              <div id="geo-coords-val" class="kv-item__value mono tabular">
                ${geoState.lat != null ? `${geoState.lat.toFixed(5)}, ${geoState.lng.toFixed(5)}` : 'Awaiting GPS fix'}
              </div>
            </div>
            <div>
              <div class="kv-item__label">Accuracy / Timestamp</div>
              <div id="geo-meta-val" class="kv-item__value text-xs tabular">
                ${
                  geoState.timestamp
                    ? `±${Math.round(geoState.accuracy || 0)} m · ${formatDateTime(geoState.timestamp)}`
                    : 'Permission requested on start'
                }
              </div>
            </div>
          </div>
        </div>

        <div id="geo-error-box" class="alert alert--danger" role="alert" ${geoState.error ? '' : 'hidden'}>
          ${icons.alert(16)}
          <span id="geo-error-text">${escapeHtml(geoState.error || '')}</span>
        </div>

        <div class="row-wrap">
          <button type="button" id="geo-toggle-btn" class="btn ${geoState.active ? 'btn--danger-outline' : 'btn--primary'}" ${s.buses.length ? '' : 'disabled'}>
            ${icons.locate(16)}
            <span>${geoState.active ? 'Stop Sharing Live GPS' : 'Start Sharing Live GPS'}</span>
          </button>
          <button type="button" id="geo-once-btn" class="btn btn--secondary" ${s.buses.length ? '' : 'disabled'}>
            ${icons.refresh(16)}
            <span>Send Single GPS Ping</span>
          </button>
        </div>
      </section>

      <div class="s-inbox-grid mt-6">
        <section class="card stack-sm">
          <div class="card__header">
            <h2 class="card__title">Extra-Time Requests</h2>
            <a href="#/staff/extra-time" class="btn btn--secondary btn--sm">Open Inbox</a>
          </div>
          ${
            pendingEt.length
              ? pendingEt.slice(0, 3).map((r) => `
                  <div class="a-activity-item">
                    <div>
                      <strong>${escapeHtml(r.passengerName)}</strong>
                      <span class="text-xs text-muted"> · +${escapeHtml(r.minutesRequested)} min</span>
                      <div class="text-xs text-muted mt-1 mono">${escapeHtml(r.requestId)} · ${escapeHtml(r.busNumber)}</div>
                    </div>
                    <span class="badge ${statusBadgeClass(r.verificationStatus)}">${escapeHtml(r.verificationStatus)}</span>
                  </div>`).join('')
              : `<p class="text-sm text-muted">No pending extra-time requests.</p>`
          }
        </section>

        <section class="card stack-sm">
          <div class="card__header">
            <h2 class="card__title">Emergency Requests</h2>
            <a href="#/staff/emergencies" class="btn btn--danger-outline btn--sm">Open Inbox</a>
          </div>
          ${
            pendingEmg.length
              ? pendingEmg.slice(0, 3).map((r) => `
                  <div class="a-activity-item">
                    <div>
                      <strong>${escapeHtml(r.category)}</strong>
                      <div class="text-xs text-muted mt-1">${escapeHtml(r.passengerName)} · ${escapeHtml(r.busNumber)}</div>
                    </div>
                    <span class="badge badge--danger">${escapeHtml(r.status)}</span>
                  </div>`).join('')
              : `<p class="text-sm text-muted">No pending emergency reports.</p>`
          }
        </section>
      </div>
    `
  );

  wireLogout(root, navigate);

  const busSelect = root.querySelector('#geo-bus-select');
  const toggleBtn = root.querySelector('#geo-toggle-btn');
  const onceBtn = root.querySelector('#geo-once-btn');

  const syncGeoDom = () => {
    const badge = root.querySelector('#geo-badge');
    const coordsEl = root.querySelector('#geo-coords-val');
    const metaEl = root.querySelector('#geo-meta-val');
    const errBox = root.querySelector('#geo-error-box');
    const errText = root.querySelector('#geo-error-text');

    if (badge) {
      badge.textContent = geoState.active ? 'Live Transmitting' : 'Inactive';
      badge.className = `badge ${geoState.active ? 'badge--success' : 'badge--neutral'}`;
    }
    if (coordsEl && geoState.lat != null) {
      coordsEl.textContent = `${geoState.lat.toFixed(5)}, ${geoState.lng.toFixed(5)}`;
    }
    if (metaEl && geoState.timestamp) {
      metaEl.textContent = `±${Math.round(geoState.accuracy || 0)} m · ${formatDateTime(geoState.timestamp)}`;
    }
    if (errBox && errText) {
      errText.textContent = geoState.error || '';
      errBox.hidden = !geoState.error;
    }
    if (toggleBtn) {
      toggleBtn.className = `btn ${geoState.active ? 'btn--danger-outline' : 'btn--primary'}`;
      toggleBtn.innerHTML = `${icons.locate(16)}<span>${geoState.active ? 'Stop Sharing Live GPS' : 'Start Sharing Live GPS'}</span>`;
    }
  };

  const transmitFix = async (position) => {
    const selectedBus = busSelect?.value || targetBusNum;
    const lat = position.coords.latitude;
    const lng = position.coords.longitude;
    const accuracy = position.coords.accuracy;
    const ts = new Date(position.timestamp || Date.now()).toISOString();

    geoState = {
      ...geoState,
      busNumber: selectedBus,
      lat,
      lng,
      accuracy,
      timestamp: ts,
      error: '',
    };
    syncGeoDom();

    try {
      await pushStaffLiveLocation(selectedBus, { lat, lng, accuracy });
    } catch (err) {
      geoState.error = err.message || 'Failed to push GPS update to server.';
      syncGeoDom();
    }
  };

  toggleBtn?.addEventListener('click', () => {
    if (geoState.active) {
      stopStaffGeolocation();
      syncGeoDom();
      showToast({ title: 'GPS sharing paused', type: 'info' });
      return;
    }
    if (!navigator.geolocation) {
      geoState.error = 'Browser Geolocation API is not supported on this device.';
      syncGeoDom();
      return;
    }
    const selectedBus = busSelect?.value || targetBusNum;
    if (!selectedBus) return;
    geoState = { ...geoState, active: true, busNumber: selectedBus, error: '' };
    syncGeoDom();

    geoWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        if (now - lastGeoPushMs < 4000) return;
        lastGeoPushMs = now;
        transmitFix(pos);
      },
      (geoErr) => {
        geoState.error = geoErr.message || 'Unable to acquire GPS coordinates.';
        stopStaffGeolocation();
        syncGeoDom();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );
  });

  onceBtn?.addEventListener('click', () => {
    if (!navigator.geolocation) {
      geoState.error = 'Browser Geolocation API is not supported on this device.';
      syncGeoDom();
      return;
    }
    setButtonLoading(onceBtn, true, 'Acquiring GPS...');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        await transmitFix(pos);
        setButtonLoading(onceBtn, false);
        showToast({ title: 'GPS ping sent', message: `Updated live location for ${busSelect?.value || targetBusNum}.`, type: 'success' });
      },
      (geoErr) => {
        geoState.error = geoErr.message || 'Unable to acquire GPS coordinates.';
        setButtonLoading(onceBtn, false);
        syncGeoDom();
      },
      { enableHighAccuracy: true, timeout: 15000 }
    );
  });
}

/* ---------- 7.3 Extra-Time Inbox + Verification ---------- */
function renderExtraTimeInbox(root, session, navigate) {
  let statusFilter = 'all';
  const draw = () => {
    const s = getState();
    const list = s.extraTimeRequests.filter((r) =>
      statusFilter === 'all' ? true : r.status.toLowerCase() === statusFilter
    );

    root.innerHTML = renderStaffShell(
      'extra-time',
      session,
      `
        <div class="s-page-head">
          <div>
            <h1 class="s-page-title">Extra-Time Requests Inbox</h1>
            <p class="s-page-sub">Review passenger assistance requests. Verification badges sync with live ticket-machine and booking records.</p>
          </div>
          <div class="segmented" role="tablist" aria-label="Filter requests by status">
            ${['all', 'pending', 'acknowledged', 'approved', 'declined']
              .map(
                (key) =>
                  `<button type="button" class="segmented__btn ${statusFilter === key ? 'is-active' : ''}" data-et-filter="${key}">
                    ${key[0].toUpperCase() + key.slice(1)}
                  </button>`
              )
              .join('')}
          </div>
        </div>

        <div class="s-request-list">
          ${
            list.length
              ? list
                  .map(
                    (req) => `
                    <article class="s-request-card">
                      <div class="s-request-card__top">
                        <div>
                          <div class="row-wrap">
                            <strong style="font-size:var(--text-base);">${escapeHtml(req.passengerName)}</strong>
                            <span class="badge ${statusBadgeClass(req.verificationStatus)}">${escapeHtml(req.verificationStatus)}</span>
                          </div>
                          <div class="meta-line mt-1">
                            <span class="mono">${escapeHtml(req.busNumber)}</span>
                            <span aria-hidden="true">·</span>
                            <span>+${escapeHtml(req.minutesRequested)} minutes</span>
                            <span aria-hidden="true">·</span>
                            <span class="tabular">${escapeHtml(formatDateTime(req.submittedAt))}</span>
                          </div>
                        </div>
                        <span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span>
                      </div>

                      <div class="ref-pair">
                        <div>
                          <div class="ref-pair__label">Request Reference ID</div>
                          <div class="ref-pair__val">${escapeHtml(req.requestId)}</div>
                        </div>
                        <div>
                          <div class="ref-pair__label">Passenger / Ticket Reference ID</div>
                          <div class="ref-pair__val">${escapeHtml(req.passengerRef)}</div>
                        </div>
                      </div>

                      <p class="text-sm">${escapeHtml(req.reason)}</p>

                      <div class="s-request-card__footer">
                        <span class="text-xs text-muted">Verification source: ${escapeHtml(req.verificationSource || 'Backend pending')}</span>
                        <div class="row-wrap">
                          <button type="button" class="btn btn--secondary btn--sm" data-view-et="${escapeHtml(req.requestId)}">View Details</button>
                          ${
                            ['Pending', 'Acknowledged'].includes(req.status)
                              ? `<button type="button" class="btn btn--success btn--sm" data-approve-et="${escapeHtml(req.requestId)}">Approve</button>
                                 <button type="button" class="btn btn--danger-outline btn--sm" data-decline-et="${escapeHtml(req.requestId)}">Decline</button>`
                              : ''
                          }
                        </div>
                      </div>
                    </article>`
                  )
                  .join('')
              : `<div class="card empty-state">
                  <span class="empty-state__icon">${icons.clock(20)}</span>
                  <p class="empty-state__title">No requests match this filter</p>
                  <p class="empty-state__desc">Passenger extra-time requests will appear here as soon as they are submitted.</p>
                </div>`
          }
        </div>
      `
    );

    wireLogout(root, navigate);

    root.querySelectorAll('[data-et-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        statusFilter = btn.dataset.etFilter;
        draw();
      });
    });

    root.querySelectorAll('[data-view-et]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const req = getState().extraTimeRequests.find((r) => r.requestId === btn.dataset.viewEt);
        if (req) openExtraTimeDetailModal(req, draw);
      });
    });

    root.querySelectorAll('[data-approve-et]').forEach((btn) => {
      btn.addEventListener('click', () => confirmDecision(btn.dataset.approveEt, 'Approved', draw));
    });

    root.querySelectorAll('[data-decline-et]').forEach((btn) => {
      btn.addEventListener('click', () => confirmDecision(btn.dataset.declineEt, 'Declined', draw));
    });
  };

  draw();
}

function confirmDecision(requestId, status, refreshFn) {
  const isApprove = status === 'Approved';
  showConfirmModal({
    title: isApprove ? 'Approve Extra-Time Request' : 'Decline Extra-Time Request',
    message: isApprove
      ? `Confirm approval of request ${requestId}? The passenger will be notified: "Your extra-time request has been approved by the bus staff."`
      : `Confirm declining request ${requestId}? The passenger will be notified: "Your extra-time request has been declined. Please follow the bus staff's instructions."`,
    confirmLabel: isApprove ? 'Confirm Approval' : 'Confirm Decline',
    variant: isApprove ? 'btn--success' : 'btn--danger',
    onConfirm: async () => {
      const note = isApprove
        ? 'Approved by onboard staff. Please reach the boarding gate promptly.'
        : 'Unable to hold departure beyond scheduled time.';
      await updateExtraTimeStatus(requestId, status, note);
      showToast({
        title: `Request ${status}`,
        message: `${requestId} status updated and sent to passenger view.`,
        type: isApprove ? 'success' : 'warning',
      });
      refreshFn();
    },
  });
}

function openExtraTimeDetailModal(req, refreshFn) {
  const bus = getBusDetailsSync(req.busNumber);
  openModal({
    title: `Request Details · ${req.requestId}`,
    size: 'lg',
    bodyHtml: `
      <div class="stack-md">
        <div class="ref-pair">
          <div>
            <div class="ref-pair__label">Request Reference ID</div>
            <div class="ref-pair__val">${escapeHtml(req.requestId)}</div>
          </div>
          <div>
            <div class="ref-pair__label">Passenger / Ticket Reference ID</div>
            <div class="ref-pair__val">${escapeHtml(req.passengerRef)}</div>
          </div>
        </div>

        <div class="kv-list">
          <div>
            <div class="kv-item__label">Passenger Name</div>
            <div class="kv-item__value">${escapeHtml(req.passengerName)}</div>
          </div>
          <div>
            <div class="kv-item__label">Bus &amp; Type</div>
            <div class="kv-item__value mono">${escapeHtml(req.busNumber)} · ${escapeHtml(bus?.type || 'Scheduled')}</div>
          </div>
          <div>
            <div class="kv-item__label">Additional Time Requested</div>
            <div class="kv-item__value tabular">+${escapeHtml(req.minutesRequested)} minutes</div>
          </div>
          <div>
            <div class="kv-item__label">Submitted Time</div>
            <div class="kv-item__value tabular">${escapeHtml(formatDateTime(req.submittedAt))}</div>
          </div>
          <div>
            <div class="kv-item__label">Passenger Verification</div>
            <div class="kv-item__value">
              <span class="badge ${statusBadgeClass(req.verificationStatus)}">${escapeHtml(req.verificationStatus)}</span>
              <div class="text-xs text-muted mt-1">${escapeHtml(req.verificationSource || '')}</div>
            </div>
          </div>
          <div>
            <div class="kv-item__label">Current Status</div>
            <div class="kv-item__value">
              <span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span>
            </div>
          </div>
        </div>

        <div>
          <div class="kv-item__label">Reason</div>
          <p class="text-sm mt-1">${escapeHtml(req.reason)}</p>
        </div>

        <div class="form-field">
          <label for="staff-response-note" class="form-label">Staff Response Note (visible to passenger)</label>
          <textarea id="staff-response-note" class="textarea" placeholder="Add brief instructions for the passenger...">${escapeHtml(req.staffNote || '')}</textarea>
        </div>

        ${
          req.decidedBy
            ? `<p class="text-xs text-muted">Last decision by ${escapeHtml(req.decidedBy)} on ${escapeHtml(formatDateTime(req.decidedAt))}.</p>`
            : ''
        }
      </div>
    `,
    footerButtons: [
      { label: 'Close', variant: 'btn--secondary' },
      ...(req.status === 'Pending'
        ? [
            {
              label: 'Acknowledge',
              variant: 'btn--primary',
              onClick: async (backdrop) => {
                const note = backdrop.querySelector('#staff-response-note').value;
                await updateExtraTimeStatus(req.requestId, 'Acknowledged', note || 'Seen by bus crew.');
                showToast({ title: 'Request acknowledged', message: req.requestId, type: 'info' });
                refreshFn();
              },
            },
          ]
        : []),
      ...(['Pending', 'Acknowledged'].includes(req.status)
        ? [
            {
              label: 'Decline',
              variant: 'btn--danger-outline',
              onClick: (backdrop) => {
                const note = backdrop.querySelector('#staff-response-note').value;
                showConfirmModal({
                  title: 'Confirm Decline',
                  message: `Decline extra-time request ${req.requestId}?`,
                  confirmLabel: 'Decline',
                  variant: 'btn--danger',
                  onConfirm: async () => {
                    await updateExtraTimeStatus(req.requestId, 'Declined', note || 'Please follow scheduled departure time.');
                    showToast({ title: 'Request declined', message: req.requestId, type: 'warning' });
                    refreshFn();
                  },
                });
                return true;
              },
            },
            {
              label: 'Approve',
              variant: 'btn--success',
              onClick: (backdrop) => {
                const note = backdrop.querySelector('#staff-response-note').value;
                showConfirmModal({
                  title: 'Confirm Approval',
                  message: `Approve extra-time request ${req.requestId} for ${req.passengerName}?`,
                  confirmLabel: 'Approve',
                  variant: 'btn--success',
                  onConfirm: async () => {
                    await updateExtraTimeStatus(req.requestId, 'Approved', note || 'Approved. Please proceed directly to boarding bay.');
                    showToast({ title: 'Request approved', message: req.requestId, type: 'success' });
                    refreshFn();
                  },
                });
                return true;
              },
            },
          ]
        : []),
    ],
  });
}

/* ---------- 7.4 Emergency Inbox ---------- */
function renderEmergencyInbox(root, session, navigate) {
  const draw = () => {
    const reports = getState().emergencyReports;
    root.innerHTML = renderStaffShell(
      'emergencies',
      session,
      `
        <div class="s-page-head">
          <div>
            <h1 class="s-page-title">Emergency Reports Inbox</h1>
            <p class="s-page-sub">Acknowledge urgent passenger reports and mark handled once resolved by crew.</p>
          </div>
        </div>

        <div class="s-request-list">
          ${
            reports.length
              ? reports
                  .map(
                    (rep) => `
                    <article class="s-request-card" style="border-color:${rep.status === 'Pending' ? '#e6b7b7' : 'var(--color-border)'};">
                      <div class="s-request-card__top">
                        <div>
                          <div class="row-wrap">
                            <strong style="color:var(--color-danger);">${escapeHtml(rep.category)}</strong>
                            <span class="badge badge--neutral mono">${escapeHtml(rep.busNumber)}</span>
                          </div>
                          <div class="meta-line mt-1">
                            <span>${escapeHtml(rep.passengerName)}</span>
                            ${rep.passengerRef ? `<span aria-hidden="true">·</span><span class="mono">${escapeHtml(rep.passengerRef)}</span>` : ''}
                            <span aria-hidden="true">·</span>
                            <span class="tabular">${escapeHtml(formatDateTime(rep.submittedAt))}</span>
                          </div>
                        </div>
                        <span class="badge ${rep.status === 'Pending' ? 'badge--danger' : statusBadgeClass(rep.status)}">${escapeHtml(rep.status)}</span>
                      </div>

                      <p class="text-sm">${escapeHtml(rep.description)}</p>

                      <div class="s-request-card__footer">
                        <span class="text-xs mono text-muted">Report Ref: ${escapeHtml(rep.requestId)}</span>
                        <div class="row-wrap">
                          <button type="button" class="btn btn--secondary btn--sm" data-view-emg="${escapeHtml(rep.requestId)}">Details</button>
                          ${
                            rep.status === 'Pending'
                              ? `<button type="button" class="btn btn--primary btn--sm" data-ack-emg="${escapeHtml(rep.requestId)}">Acknowledge</button>`
                              : ''
                          }
                          ${
                            rep.status !== 'Handled'
                              ? `<button type="button" class="btn btn--success btn--sm" data-handle-emg="${escapeHtml(rep.requestId)}">Mark Handled</button>`
                              : ''
                          }
                        </div>
                      </div>
                    </article>`
                  )
                  .join('')
              : `<div class="card empty-state">
                  <span class="empty-state__icon">${icons.shield(20)}</span>
                  <p class="empty-state__title">No emergency reports</p>
                  <p class="empty-state__desc">Reports submitted by passengers will appear immediately in this inbox.</p>
                </div>`
          }
        </div>
      `
    );

    wireLogout(root, navigate);

    root.querySelectorAll('[data-view-emg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rep = getState().emergencyReports.find((r) => r.requestId === btn.dataset.viewEmg);
        if (!rep) return;
        openModal({
          title: `Emergency Report · ${rep.requestId}`,
          bodyHtml: `
            <div class="stack-md">
              <div class="kv-list">
                <div><div class="kv-item__label">Category</div><div class="kv-item__value">${escapeHtml(rep.category)}</div></div>
                <div><div class="kv-item__label">Bus Number</div><div class="kv-item__value mono">${escapeHtml(rep.busNumber)}</div></div>
                <div><div class="kv-item__label">Passenger</div><div class="kv-item__value">${escapeHtml(rep.passengerName)}</div></div>
                <div><div class="kv-item__label">Passenger Reference</div><div class="kv-item__value mono">${escapeHtml(rep.passengerRef || 'Not provided')}</div></div>
                <div><div class="kv-item__label">Submitted</div><div class="kv-item__value tabular">${escapeHtml(formatDateTime(rep.submittedAt))}</div></div>
                <div><div class="kv-item__label">Status</div><div class="kv-item__value">${escapeHtml(rep.status)}</div></div>
              </div>
              <div>
                <div class="kv-item__label">Description</div>
                <p class="text-sm mt-1">${escapeHtml(rep.description)}</p>
              </div>
              ${rep.handledBy ? `<p class="text-xs text-muted">Updated by ${escapeHtml(rep.handledBy)} on ${escapeHtml(formatDateTime(rep.handledAt))}.</p>` : ''}
            </div>
          `,
          footerButtons: [{ label: 'Close', variant: 'btn--secondary' }],
        });
      });
    });

    root.querySelectorAll('[data-ack-emg]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await updateEmergencyStatus(btn.dataset.ackEmg, 'Acknowledged');
        showToast({ title: 'Report acknowledged', message: btn.dataset.ackEmg, type: 'info' });
        draw();
      });
    });

    root.querySelectorAll('[data-handle-emg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        showConfirmModal({
          title: 'Mark Report as Handled',
          message: `Confirm that emergency report ${btn.dataset.handleEmg} has been attended to by the crew?`,
          confirmLabel: 'Mark Handled',
          variant: 'btn--success',
          onConfirm: async () => {
            await updateEmergencyStatus(btn.dataset.handleEmg, 'Handled', 'Issue attended by onboard crew.');
            showToast({ title: 'Report marked handled', message: btn.dataset.handleEmg, type: 'success' });
            draw();
          },
        });
      });
    });
  };

  draw();
}

/* ---------- 7.6 Staff Profile ---------- */
function renderStaffProfile(root, session, navigate) {
  const passwordLinked = hasPasswordProvider();

  root.innerHTML = renderStaffShell(
    'profile',
    session,
    `
      <div class="s-page-head">
        <div>
          <h1 class="s-page-title">Staff Profile</h1>
          <p class="s-page-sub">${escapeHtml(session.staffId)} · ${escapeHtml(session.role)}</p>
        </div>
        <button type="button" id="profile-logout-btn" class="btn btn--danger-outline btn--sm">
          ${icons.logout(15)}
          <span>Logout</span>
        </button>
      </div>

      <div class="s-inbox-grid">
        <form id="staff-profile-form" class="card stack-md">
          <h2 class="card__title">Personal Details</h2>
          <div class="form-field">
            <label for="sp-name" class="form-label">Full name</label>
            <input id="sp-name" name="name" class="input" value="${escapeHtml(session.name)}" required />
          </div>
          <div class="form-field">
            <label for="sp-email" class="form-label">Staff Email ID</label>
            <input id="sp-email" name="email" type="email" class="input" value="${escapeHtml(session.email || '')}" readonly />
          </div>
          <div class="form-field">
            <label for="sp-phone" class="form-label">Contact number</label>
            <input id="sp-phone" name="phone" class="input" value="${escapeHtml(session.phone || '')}" required />
          </div>
          <div class="form-field">
            <label class="form-label">Assigned bus</label>
            <input class="input mono" value="${escapeHtml(session.assignedBusNumber || 'Unassigned')}" readonly />
          </div>
          <button type="submit" id="sp-save-btn" class="btn btn--primary">Save Profile</button>
        </form>

        <section class="card stack-md">
          <div class="card__header" style="margin-bottom:0;">
            <h2 class="card__title">Account Security</h2>
            <span class="badge ${passwordLinked ? 'badge--success' : 'badge--neutral'}">
              ${passwordLinked ? 'Password Linked' : 'Google / Apple / OTP'}
            </span>
          </div>
          <p class="text-sm text-muted">
            Your staff identity is verified by Firebase Authentication. Passwords can only be updated here after signing in.
          </p>
          <div class="kv-list">
            <div>
              <div class="kv-item__label">Verified Email</div>
              <div class="kv-item__value">${escapeHtml(session.email || 'Not set')}</div>
            </div>
            <div>
              <div class="kv-item__label">Staff ID / Role</div>
              <div class="kv-item__value mono">${escapeHtml(session.staffId)} · ${escapeHtml(session.role)}</div>
            </div>
          </div>

          ${
            passwordLinked
              ? `<form id="staff-change-password-form" class="stack-sm" novalidate>
                  <div class="form-field">
                    <label for="sp-cur-pwd" class="form-label">Current Password</label>
                    <input id="sp-cur-pwd" name="currentPassword" type="password" class="input" autocomplete="current-password" required />
                  </div>
                  <div class="form-field">
                    <label for="sp-new-pwd" class="form-label">New Password</label>
                    <input id="sp-new-pwd" name="newPassword" type="password" class="input" autocomplete="new-password" placeholder="At least 6 characters" required />
                  </div>
                  <div class="form-field">
                    <label for="sp-confirm-pwd" class="form-label">Confirm New Password</label>
                    <input id="sp-confirm-pwd" name="confirmPassword" type="password" class="input" autocomplete="new-password" required />
                  </div>
                  <p id="sp-pwd-err" class="form-error" hidden></p>
                  <div class="row-wrap">
                    <button type="submit" id="sp-pwd-btn" class="btn btn--primary">${icons.lock(15)}<span>Update Password</span></button>
                    <button type="button" id="sp-reset-email-btn" class="btn btn--secondary">Send Reset Email</button>
                  </div>
                </form>`
              : `<div class="stack-sm">
                  <p class="text-xs text-muted">
                    If Email/Password sign-in is enabled for your account in Firebase Authentication, you can send a password link to your verified inbox.
                  </p>
                  <div>
                    <button type="button" id="sp-reset-email-btn" class="btn btn--secondary">${icons.mail(15)}<span>Send Password Reset Email</span></button>
                  </div>
                </div>`
          }
        </section>
      </div>
    `
  );

  wireLogout(root, navigate);
  root.querySelector('#profile-logout-btn').addEventListener('click', async () => {
    stopStaffGeolocation();
    hydratedStaffId = null;
    await logoutStaffSession();
    navigate('#/staff/login');
  });

  root.querySelector('#staff-profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = root.querySelector('#sp-save-btn');
    setButtonLoading(btn, true, 'Saving...');
    try {
      await updateStaffProfile({
        name: form.name.value,
        phone: form.phone.value,
      });
      showToast({ title: 'Profile updated', message: 'Changes saved to Cloud Firestore.', type: 'success' });
    } catch (err) {
      showToast({ title: 'Update failed', message: err.message, type: 'danger' });
    } finally {
      setButtonLoading(btn, false);
    }
  });

  const pwdForm = root.querySelector('#staff-change-password-form');
  if (pwdForm) {
    pwdForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = root.querySelector('#sp-pwd-err');
      const btn = root.querySelector('#sp-pwd-btn');
      errEl.hidden = true;
      const currentPassword = pwdForm.currentPassword.value;
      const newPassword = pwdForm.newPassword.value;
      const confirmPassword = pwdForm.confirmPassword.value;

      if (newPassword !== confirmPassword) {
        errEl.textContent = 'New password and confirmation do not match.';
        errEl.hidden = false;
        return;
      }

      setButtonLoading(btn, true, 'Updating...');
      try {
        await changeStaffPassword({ currentPassword, newPassword });
        pwdForm.reset();
        showToast({ title: 'Password updated', message: 'Your account password has been changed.', type: 'success' });
      } catch (err) {
        errEl.textContent = err?.message || 'Unable to update password.';
        errEl.hidden = false;
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  const resetBtn = root.querySelector('#sp-reset-email-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      setButtonLoading(resetBtn, true, 'Sending...');
      try {
        const res = await requestStaffPasswordResetEmail();
        showToast({
          title: 'Reset email sent',
          message: `Password reset instructions sent to ${res.email}.`,
          type: 'success',
        });
      } catch (err) {
        showToast({ title: 'Failed to send reset link', message: err?.message || 'Try again later.', type: 'danger' });
      } finally {
        setButtonLoading(resetBtn, false);
      }
    });
  }
}

/* ---------- 7.7 Passenger Verification (Private List + Government Ticket Machine Feed) ---------- */
function renderVerificationSection(root, session, navigate) {
  const assignedBusNumber = normalizeBusNumber(session.assignedBusNumber);
  const assignedBus = assignedBusNumber ? getBusDetailsSync(assignedBusNumber) : null;
  let activeMode = assignedBus?.type === 'Private' ? 'private' : 'govt';

  const draw = () => {
    const s = getState();
    const matchesAssignedBus = (busNum) =>
      Boolean(assignedBusNumber) && normalizeBusNumber(busNum) === assignedBusNumber;

    const govtBuses = s.buses.filter(
      (b) => b.type === 'Government' && matchesAssignedBus(b.busNumber)
    );
    const privateBuses = s.buses.filter(
      (b) => b.type === 'Private' && matchesAssignedBus(b.busNumber)
    );
    const tickets = (s.govtTicketFeed || []).filter((t) => matchesAssignedBus(t.busNumber));
    const bookings = (s.privateBookings || []).filter((b) => matchesAssignedBus(b.busNumber));
    const onlineBookings = (s.ticketBookings || []).filter((bk) => matchesAssignedBus(bk.busNumber));

    const busLabel = assignedBus ? `${assignedBus.displayCode || assignedBus.busNumber}` : 'Unassigned';

    const matchingRequestStatus = (busNum, refId) => {
      const match = (s.extraTimeRequests || []).find(
        (r) =>
          normalizeBusNumber(r.busNumber) === normalizeBusNumber(busNum) &&
          String(r.passengerRef || '').trim().toUpperCase() === String(refId || '').trim().toUpperCase()
      );
      return match ? `${match.verificationStatus} (${match.status})` : 'No request yet';
    };

    root.innerHTML = renderStaffShell(
      'verification',
      session,
      `
        <div class="s-page-head">
          <div>
            <h1 class="s-page-title">Passenger Verification · <span class="mono">${escapeHtml(busLabel)}</span></h1>
            <p class="s-page-sub">
              ${
                assignedBusNumber
                  ? `Showing ticket-machine records and passenger verification lists for your assigned bus (${escapeHtml(busLabel)}) only.`
                  : 'No bus is currently assigned to your staff profile. Records appear here once an administrator assigns a bus.'
              }
            </p>
          </div>
          <div class="segmented" role="tablist" aria-label="Verification source">
            <button type="button" class="segmented__btn ${activeMode === 'govt' ? 'is-active' : ''}" data-ver-tab="govt">Government Ticket Feed</button>
            <button type="button" class="segmented__btn ${activeMode === 'private' ? 'is-active' : ''}" data-ver-tab="private">Private Passenger List</button>
            <button type="button" class="segmented__btn ${activeMode === 'online' ? 'is-active' : ''}" data-ver-tab="online">Online Seat Bookings</button>
          </div>
        </div>

        ${
          activeMode === 'govt'
            ? `<div class="s-inbox-grid">
                <section class="card stack-md">
                  <div class="card__header" style="margin-bottom:0;">
                    <h2 class="card__title">Ticket Machine Records (${escapeHtml(busLabel)})</h2>
                    <span class="badge badge--govt">${tickets.length} issued</span>
                  </div>
                  <div class="table-wrap">
                    <table class="table">
                      <thead>
                        <tr>
                          <th>Ticket ID</th>
                          <th>Passenger Name</th>
                          <th>Bus</th>
                          <th>Request Match</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${
                          tickets.length
                            ? tickets
                                .map(
                                  (t) => `
                                  <tr>
                                    <td class="mono font-semibold">${escapeHtml(t.ticketId)}</td>
                                    <td>${escapeHtml(t.passengerName)}</td>
                                    <td class="mono">${escapeHtml(t.busNumber)}</td>
                                    <td class="text-xs text-muted">${escapeHtml(matchingRequestStatus(t.busNumber, t.ticketId))}</td>
                                  </tr>`
                                )
                                .join('')
                            : `<tr><td colspan="4" style="text-align:center; padding:24px; color:var(--color-text-secondary);">${
                                assignedBusNumber
                                  ? `No ticket-machine records received yet for ${escapeHtml(busLabel)}.`
                                  : 'Assign a bus to view ticket-machine records.'
                              }</td></tr>`
                        }
                      </tbody>
                    </table>
                  </div>
                </section>

                <form id="issue-ticket-form" class="card stack-md" novalidate>
                  <div class="card__header" style="margin-bottom:0;">
                    <h2 class="card__title">Issue Ticket (Conductor Machine)</h2>
                  </div>
                  <p class="text-xs text-muted">
                    Records a ticket issued by the conductor's ticket machine for your assigned bus and automatically verifies matching passenger requests.
                  </p>
                  <div class="form-field">
                    <label for="tk-bus" class="form-label">Assigned Government Bus</label>
                    <select id="tk-bus" name="busNumber" class="select" required>
                      ${
                        govtBuses.length
                          ? govtBuses.map((b) => `<option value="${escapeHtml(b.busNumber)}" selected>${escapeHtml(b.displayCode || b.busNumber)} — ${escapeHtml(b.origin)}</option>`).join('')
                          : `<option value="">${assignedBusNumber ? 'Assigned bus is not a Government bus' : 'No bus assigned'}</option>`
                      }
                    </select>
                  </div>
                  <div class="form-field">
                    <label for="tk-id" class="form-label">Ticket ID</label>
                    <input id="tk-id" name="ticketId" class="input mono" required placeholder="e.g. TKT-4021-701" />
                  </div>
                  <div class="form-field">
                    <label for="tk-name" class="form-label">Passenger Name</label>
                    <input id="tk-name" name="passengerName" class="input" required placeholder="Passenger full name" />
                  </div>
                  <p id="tk-err" class="form-error" hidden></p>
                  <button type="submit" id="tk-submit-btn" class="btn btn--primary" ${govtBuses.length ? '' : 'disabled'}>Record Issued Ticket</button>
                </form>
              </div>`
            : activeMode === 'private'
              ? `<div class="s-inbox-grid">
                  <section class="card stack-md">
                    <div class="card__header" style="margin-bottom:0;">
                      <h2 class="card__title">Private Bus Passenger List (${escapeHtml(busLabel)})</h2>
                      <span class="badge badge--private">${bookings.length} booked</span>
                    </div>
                    <div class="table-wrap">
                      <table class="table">
                        <thead>
                          <tr>
                            <th>Booking Ref</th>
                            <th>Passenger Name</th>
                            <th>Bus</th>
                            <th>Request Match</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${
                            bookings.length
                              ? bookings
                                  .map(
                                    (b) => `
                                    <tr>
                                      <td class="mono font-semibold">${escapeHtml(b.referenceId)}</td>
                                      <td>${escapeHtml(b.passengerName)}</td>
                                      <td class="mono">${escapeHtml(b.busNumber)}</td>
                                      <td class="text-xs text-muted">${escapeHtml(matchingRequestStatus(b.busNumber, b.referenceId))}</td>
                                    </tr>`
                                  )
                                  .join('')
                              : `<tr><td colspan="4" style="text-align:center; padding:24px; color:var(--color-text-secondary);">${
                                  assignedBusNumber
                                    ? `No private passenger bookings listed yet for ${escapeHtml(busLabel)}.`
                                    : 'Assign a bus to view private passenger bookings.'
                                }</td></tr>`
                          }
                        </tbody>
                      </table>
                    </div>
                  </section>

                  <form id="add-booking-form" class="card stack-md" novalidate>
                    <div class="card__header" style="margin-bottom:0;">
                      <h2 class="card__title">Add Booking Record</h2>
                    </div>
                    <p class="text-xs text-muted">
                      Add a confirmed booking reference for your assigned private bus to verify passengers automatically when they submit requests.
                    </p>
                    <div class="form-field">
                      <label for="bk-bus" class="form-label">Assigned Private Bus</label>
                      <select id="bk-bus" name="busNumber" class="select" required>
                        ${
                          privateBuses.length
                            ? privateBuses.map((b) => `<option value="${escapeHtml(b.busNumber)}" selected>${escapeHtml(b.displayCode || b.busNumber)} — ${escapeHtml(b.origin)}</option>`).join('')
                            : `<option value="">${assignedBusNumber ? 'Assigned bus is not a Private bus' : 'No bus assigned'}</option>`
                        }
                      </select>
                    </div>
                    <div class="form-field">
                      <label for="bk-ref" class="form-label">Booking Reference ID</label>
                      <input id="bk-ref" name="referenceId" class="input mono" required placeholder="e.g. BKG-8842-310" />
                    </div>
                    <div class="form-field">
                      <label for="bk-name" class="form-label">Passenger Name</label>
                      <input id="bk-name" name="passengerName" class="input" required placeholder="Passenger full name" />
                    </div>
                    <p id="bk-err" class="form-error" hidden></p>
                    <button type="submit" id="bk-submit-btn" class="btn btn--primary" ${privateBuses.length ? '' : 'disabled'}>Add to Passenger List</button>
                  </form>
                </div>`
              : `<section class="card stack-md">
                  <div class="card__header" style="margin-bottom:0;">
                    <h2 class="card__title">Online Seat Bookings (${escapeHtml(busLabel)})</h2>
                    <span class="badge badge--success tabular">${onlineBookings.length} total</span>
                  </div>
                  <div class="table-wrap">
                    <table class="table">
                      <thead>
                        <tr>
                          <th>Booking Ref</th>
                          <th>Passenger</th>
                          <th>Bus &amp; Date</th>
                          <th>Locked Seat(s)</th>
                          <th>Status</th>
                          <th>Request Match</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${
                          onlineBookings.length
                            ? onlineBookings
                                .map(
                                  (bk) => `
                                  <tr>
                                    <td class="mono font-semibold">${escapeHtml(bk.bookingId)}</td>
                                    <td>
                                      <div class="font-medium">${escapeHtml(bk.passengerName)}</div>
                                      <div class="text-xs text-muted tabular">${escapeHtml(bk.passengerPhone || '')}</div>
                                    </td>
                                    <td>
                                      <div class="mono">${escapeHtml(bk.busNumber)}</div>
                                      <div class="text-xs text-muted tabular">${escapeHtml(bk.travelDate)}</div>
                                    </td>
                                    <td class="mono font-semibold">${escapeHtml((bk.seatNumbers || []).join(', '))}</td>
                                    <td>
                                      <span class="badge ${bk.status === 'Cancelled' ? 'badge--danger' : 'badge--success'}">${escapeHtml(bk.status || 'Confirmed')}</span>
                                      ${
                                        bk.paymentProvider
                                          ? `<div class="text-xs text-muted mt-1">${escapeHtml(String(bk.paymentProvider).toUpperCase())} · ${escapeHtml(bk.paymentStatus || 'Paid')}</div>`
                                          : ''
                                      }
                                    </td>
                                    <td class="text-xs text-muted">${escapeHtml(matchingRequestStatus(bk.busNumber, bk.bookingId))}</td>
                                  </tr>`
                                )
                                .join('')
                            : `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--color-text-secondary);">${
                                assignedBusNumber
                                  ? `No online seat bookings recorded yet for ${escapeHtml(busLabel)}.`
                                  : 'Assign a bus to view online seat bookings.'
                              }</td></tr>`
                        }
                      </tbody>
                    </table>
                  </div>
                </section>`
        }
      `
    );

    wireLogout(root, navigate);

    root.querySelectorAll('[data-ver-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeMode = btn.dataset.verTab;
        draw();
      });
    });

    const ticketForm = root.querySelector('#issue-ticket-form');
    if (ticketForm) {
      ticketForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = root.querySelector('#tk-err');
        const submitBtn = root.querySelector('#tk-submit-btn');
        errEl.hidden = true;
        setButtonLoading(submitBtn, true, 'Recording...');
        try {
          const res = await staffIssueGovtTicket({
            busNumber: ticketForm.busNumber.value,
            ticketId: ticketForm.ticketId.value,
            passengerName: ticketForm.passengerName.value,
          });
          showToast({
            title: 'Ticket synced to staff feed',
            message: res.verifiedCount
              ? `${res.ticketId} recorded and auto-verified ${res.verifiedCount} pending request(s).`
              : `${res.ticketId} is now visible on the staff verification page.`,
            type: 'success',
          });
          draw();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
          setButtonLoading(submitBtn, false);
        }
      });
    }

    const bookingForm = root.querySelector('#add-booking-form');
    if (bookingForm) {
      bookingForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = root.querySelector('#bk-err');
        const submitBtn = root.querySelector('#bk-submit-btn');
        errEl.hidden = true;
        setButtonLoading(submitBtn, true, 'Adding...');
        try {
          const res = await staffAddPrivateBooking({
            busNumber: bookingForm.busNumber.value,
            referenceId: bookingForm.referenceId.value,
            passengerName: bookingForm.passengerName.value,
          });
          showToast({
            title: 'Booking added',
            message: res.verifiedCount
              ? `${res.referenceId} added and auto-verified ${res.verifiedCount} request(s).`
              : `${res.referenceId} added to private passenger list.`,
            type: 'success',
          });
          draw();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
          setButtonLoading(submitBtn, false);
        }
      });
    }
  };

  draw();
}

