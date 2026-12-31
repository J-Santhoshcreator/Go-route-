/**
 * Staff Operations Dashboard & Browser Geolocation API GPS Broadcaster
 */
import { APP_CONFIG } from '../../core/config.js';
import { getBusDetailsSync, pushStaffLiveLocation } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { setButtonLoading, showToast } from '../../core/ui.js';
import { escapeHtml, formatDateTime, normalizeBusNumber, statusBadgeClass } from '../../core/utils.js';
import {
  getGeoState,
  getLastGeoPushMs,
  renderStaffShell,
  setGeoState,
  setGeoWatchId,
  setLastGeoPushMs,
  stopStaffGeolocation,
  wireLogout,
} from './shared.js';

export function renderStaffDashboard(root, session, navigate) {
  const s = getState();
  const geoState = getGeoState();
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
    const cur = getGeoState();
    const badge = root.querySelector('#geo-badge');
    const coordsEl = root.querySelector('#geo-coords-val');
    const metaEl = root.querySelector('#geo-meta-val');
    const errBox = root.querySelector('#geo-error-box');
    const errText = root.querySelector('#geo-error-text');

    if (badge) {
      badge.textContent = cur.active ? 'Live Transmitting' : 'Inactive';
      badge.className = `badge ${cur.active ? 'badge--success' : 'badge--neutral'}`;
    }
    if (coordsEl && cur.lat != null) {
      coordsEl.textContent = `${cur.lat.toFixed(5)}, ${cur.lng.toFixed(5)}`;
    }
    if (metaEl && cur.timestamp) {
      metaEl.textContent = `±${Math.round(cur.accuracy || 0)} m · ${formatDateTime(cur.timestamp)}`;
    }
    if (errBox && errText) {
      errText.textContent = cur.error || '';
      errBox.hidden = !cur.error;
    }
    if (toggleBtn) {
      toggleBtn.className = `btn ${cur.active ? 'btn--danger-outline' : 'btn--primary'}`;
      toggleBtn.innerHTML = `${icons.locate(16)}<span>${cur.active ? 'Stop Sharing Live GPS' : 'Start Sharing Live GPS'}</span>`;
    }
  };

  const transmitFix = async (position) => {
    const selectedBus = busSelect?.value || targetBusNum;
    const lat = position.coords.latitude;
    const lng = position.coords.longitude;
    const accuracy = position.coords.accuracy;
    const ts = new Date(position.timestamp || Date.now()).toISOString();

    setGeoState({
      ...getGeoState(),
      busNumber: selectedBus,
      lat,
      lng,
      accuracy,
      timestamp: ts,
      error: '',
    });
    syncGeoDom();

    try {
      await pushStaffLiveLocation(selectedBus, { lat, lng, accuracy });
    } catch (err) {
      setGeoState({
        ...getGeoState(),
        error: err.message || 'Failed to push GPS update to server.',
      });
      syncGeoDom();
    }
  };

  toggleBtn?.addEventListener('click', () => {
    const cur = getGeoState();
    if (cur.active) {
      stopStaffGeolocation();
      syncGeoDom();
      showToast({ title: 'GPS sharing paused', type: 'info' });
      return;
    }
    if (!navigator.geolocation) {
      setGeoState({ ...cur, error: 'Browser Geolocation API is not supported on this device.' });
      syncGeoDom();
      return;
    }
    const selectedBus = busSelect?.value || targetBusNum;
    if (!selectedBus) return;
    setGeoState({ ...cur, active: true, busNumber: selectedBus, error: '' });
    syncGeoDom();

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        if (now - getLastGeoPushMs() < 4000) return;
        setLastGeoPushMs(now);
        transmitFix(pos);
      },
      (geoErr) => {
        setGeoState({ ...getGeoState(), error: geoErr.message || 'Unable to acquire GPS coordinates.' });
        stopStaffGeolocation();
        syncGeoDom();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );
    setGeoWatchId(watchId);
  });

  onceBtn?.addEventListener('click', () => {
    if (!navigator.geolocation) {
      setGeoState({ ...getGeoState(), error: 'Browser Geolocation API is not supported on this device.' });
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
        setGeoState({ ...getGeoState(), error: geoErr.message || 'Unable to acquire GPS coordinates.' });
        setButtonLoading(onceBtn, false);
        syncGeoDom();
      },
      { enableHighAccuracy: true, timeout: 15000 }
    );
  });
}
