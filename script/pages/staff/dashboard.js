/**
 * Staff Operations Dashboard & Browser Geolocation API GPS Broadcaster
 */
import { APP_CONFIG } from '../../core/config.js';
import {
  clearStaffBreakDepartureAlert,
  getBusDetailsSync,
  pushStaffBreakDepartureAlert,
  pushStaffLiveLocation,
  pushStaffOccupancyStatus,
} from '../../core/api.js';
import { OCCUPANCY_LEVELS, getOccupancyMeta, isWalkInBus } from '../../core/transit.js';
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
  const assignedBusNumber = normalizeBusNumber(session.assignedBusNumber);
  const targetBusNum = assignedBusNumber;
  const bus = targetBusNum ? getBusDetailsSync(targetBusNum) : null;
  const assignedBuses = bus ? [bus] : [];
  const showOccupancySection = Boolean(bus && isWalkInBus(bus));
  const matchesAssignedBus = (busNum) =>
    Boolean(assignedBusNumber) && normalizeBusNumber(busNum) === assignedBusNumber;
  const connStatus = navigator.onLine
    ? ['api', 'firebase'].includes(APP_CONFIG.MODE)
      ? 'Connected · Live'
      : 'Online'
    : 'Offline';

  const scopedEt = s.extraTimeRequests.filter((r) => matchesAssignedBus(r.busNumber));
  const scopedEmg = s.emergencyReports.filter((r) => matchesAssignedBus(r.busNumber));
  const pendingEt = scopedEt.filter((r) => r.status === 'Pending');
  const pendingEmg = scopedEmg.filter((r) => r.status === 'Pending');
  const curOccupancy = getOccupancyMeta(bus?.location?.occupancyStatus);
  const curOccupancyTime = bus?.location?.occupancyUpdatedAt || '';
  const breakStopChoices = (() => {
    const options = [];
    const seen = new Set();
    const pushChoice = (name, tag = '') => {
      const clean = String(name || '').trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      options.push({ name: clean, tag });
    };
    const routeStops = Array.isArray(bus?.route?.stops) ? bus.route.stops : [];
    routeStops
      .filter((st) => st?.isBreakStop)
      .forEach((st) =>
        pushChoice(
          st.name,
          st.breakDurationMin ? `Break (${st.breakDurationMin} min)` : 'Break / Restroom'
        )
      );
    if (bus?.destinationProgress?.breakStop) {
      pushChoice(
        bus.destinationProgress.breakStop,
        bus.destinationProgress.breakDurationMin
          ? `Break (${bus.destinationProgress.breakDurationMin} min)`
          : 'Break Stop'
      );
    }
    routeStops.forEach((st) => pushChoice(st?.name, ''));
    return options;
  })();
  const curBreakLoc = bus?.location || {};
  const isBreakActive = (() => {
    if (curBreakLoc.breakAlertActive !== true || !curBreakLoc.breakAlertId) return false;
    const leaveAtMs = Date.parse(curBreakLoc.breakAlertLeaveAt || '');
    return Number.isFinite(leaveAtMs) ? Date.now() < leaveAtMs + 60_000 : false;
  })();
  const formatBreakRem = (iso) => {
    const targetMs = Date.parse(iso || '');
    if (!Number.isFinite(targetMs)) return 'Soon';
    const remSec = Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
    if (remSec <= 0) return 'Leaving now';
    return `${String(Math.floor(remSec / 60)).padStart(2, '0')}:${String(remSec % 60).padStart(2, '0')}`;
  };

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
          <div class="s-kpi__sub">${scopedEt.length} total for your bus</div>
        </div>
        <div class="s-kpi">
          <div class="s-kpi__label">Pending Emergencies</div>
          <div class="s-kpi__value" style="color:${pendingEmg.length ? 'var(--color-danger)' : 'var(--color-navy)'};">${pendingEmg.length}</div>
          <div class="s-kpi__sub">${scopedEmg.length} total for your bus</div>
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
                assignedBuses.length
                  ? assignedBuses
                      .map(
                        (b) =>
                          `<option value="${escapeHtml(b.busNumber)}" selected>${escapeHtml(b.displayCode || b.busNumber)} — ${escapeHtml(b.origin)} to ${escapeHtml(b.destination)}</option>`
                      )
                      .join('')
                  : '<option value="">No bus assigned</option>'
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
          <button type="button" id="geo-toggle-btn" class="btn ${geoState.active ? 'btn--danger-outline' : 'btn--primary'}" ${assignedBuses.length ? '' : 'disabled'}>
            ${icons.locate(16)}
            <span>${geoState.active ? 'Stop Sharing Live GPS' : 'Start Sharing Live GPS'}</span>
          </button>
          <button type="button" id="geo-once-btn" class="btn btn--secondary" ${assignedBuses.length ? '' : 'disabled'}>
            ${icons.refresh(16)}
            <span>Send Single GPS Ping</span>
          </button>
        </div>
      </section>

      <section id="break-alert-section" class="card stack-md mt-6" aria-label="Break departure notification to passengers">
        <div class="card__header" style="margin-bottom:0;">
          <div>
            <h2 class="card__title">Break Departure Alert (2 Min Before Leaving)</h2>
            <p class="text-xs text-muted mt-1">
              Staff-only alert: notify all passengers on your bus 2 minutes before leaving a break or restroom stop. Administrators cannot send this alert.
            </p>
          </div>
          <span id="break-alert-badge" class="badge ${isBreakActive ? 'badge--warning tabular mono' : 'badge--neutral'}">
            ${isBreakActive ? `Active · ${escapeHtml(formatBreakRem(curBreakLoc.breakAlertLeaveAt))}` : 'No Active Alert'}
          </span>
        </div>

        <div class="form-grid">
          <div class="form-field">
            <label for="break-stop-select" class="form-label">Break / Restroom Stop</label>
            <select id="break-stop-select" class="select" ${assignedBuses.length ? '' : 'disabled'}>
              ${
                breakStopChoices.length
                  ? breakStopChoices
                      .map(
                        (opt) =>
                          `<option value="${escapeHtml(opt.name)}">${escapeHtml(opt.name)}${opt.tag ? ` — ${escapeHtml(opt.tag)}` : ''}</option>`
                      )
                      .join('')
                  : '<option value="Break Stop">Break Stop</option>'
              }
              <option value="__custom__">Other break location (type below)…</option>
            </select>
          </div>

          <div class="form-field">
            <label for="break-custom-stop" class="form-label">Custom Location (optional)</label>
            <input id="break-custom-stop" class="input" maxlength="160" placeholder="Enter stop or plaza name" ${assignedBuses.length ? '' : 'disabled'} />
          </div>

          <div class="form-field" style="grid-column: 1 / -1;">
            <label for="break-alert-note" class="form-label">Extra Note for Passengers (optional)</label>
            <input id="break-alert-note" class="input" maxlength="120" placeholder="e.g. Parked at Bay 3 near the restroom" ${assignedBuses.length ? '' : 'disabled'} />
          </div>
        </div>

        <div id="break-alert-active-box" class="alert alert--warning" ${isBreakActive ? '' : 'hidden'}>
          ${icons.alert(16)}
          <span id="break-alert-active-text">${escapeHtml(curBreakLoc.breakAlertMessage || '')}</span>
        </div>

        <div class="row-wrap">
          <button type="button" id="break-alert-send-btn" class="btn btn--primary" ${assignedBuses.length ? '' : 'disabled'}>
            ${icons.bell(16)}
            <span>Notify Passengers (Leaving in 2 Min)</span>
          </button>
          <button type="button" id="break-alert-clear-btn" class="btn btn--secondary" ${isBreakActive ? '' : 'hidden'}>
            <span>Clear Alert</span>
          </button>
        </div>
      </section>

      ${
        showOccupancySection
          ? `<section id="occupancy-section" class="card stack-md mt-6" aria-label="Live Crowd and Seat Occupancy">
              <div class="card__header" style="margin-bottom:0;">
                <div>
                  <h2 class="card__title">Live Crowd &amp; Seat Availability</h2>
                  <p class="text-xs text-muted mt-1">
                    Tap one option so waiting passengers on walk-in district &amp; state routes know whether seats are available before boarding.
                  </p>
                </div>
                <span id="occupancy-badge" class="badge ${curOccupancy ? curOccupancy.badgeClass : 'badge--neutral'}">
                  ${escapeHtml(curOccupancy ? curOccupancy.label : 'Not Set')}
                </span>
              </div>
              <div class="row-wrap" id="occupancy-btn-group">
                ${OCCUPANCY_LEVELS.map(
                  (lvl) => `
                    <button
                      type="button"
                      class="btn btn--sm ${curOccupancy?.id === lvl.id ? 'btn--primary' : 'btn--secondary'}"
                      data-set-occupancy="${escapeHtml(lvl.id)}"
                    >
                      ${escapeHtml(lvl.label)}
                    </button>
                  `
                ).join('')}
              </div>
              <p id="occupancy-meta" class="text-xs text-muted">
                ${
                  curOccupancyTime
                    ? `Last updated ${escapeHtml(formatDateTime(curOccupancyTime))} for ${escapeHtml(bus?.displayCode || targetBusNum)}`
                    : `Tap any button above to publish crowd status for ${escapeHtml(bus?.displayCode || targetBusNum || 'your bus')}.`
                }
              </p>
            </section>`
          : ''
      }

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
      const speedPart =
        typeof cur.speedKmh === 'number' && Number.isFinite(cur.speedKmh)
          ? ` · ${Math.round(cur.speedKmh)} km/h`
          : '';
      metaEl.textContent = `±${Math.round(cur.accuracy || 0)} m${speedPart} · ${formatDateTime(cur.timestamp)}`;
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
    const rawSpeedMs = position.coords.speed;
    const speedKmh =
      typeof rawSpeedMs === 'number' && Number.isFinite(rawSpeedMs) && rawSpeedMs >= 0
        ? Math.round(rawSpeedMs * 3.6 * 10) / 10
        : null;
    const ts = new Date(position.timestamp || Date.now()).toISOString();

    setGeoState({
      ...getGeoState(),
      busNumber: selectedBus,
      lat,
      lng,
      accuracy,
      speedKmh,
      timestamp: ts,
      error: '',
    });
    syncGeoDom();

    try {
      const savedLoc = await pushStaffLiveLocation(selectedBus, { lat, lng, accuracy, speedKmh });
      if (typeof savedLoc?.speedKmh === 'number' && Number.isFinite(savedLoc.speedKmh)) {
        setGeoState({ ...getGeoState(), speedKmh: savedLoc.speedKmh });
        syncGeoDom();
      }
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

  const syncOccupancyDom = (busNum, statusId, updatedIso = '') => {
    const meta = getOccupancyMeta(statusId);
    const badge = root.querySelector('#occupancy-badge');
    const metaEl = root.querySelector('#occupancy-meta');
    if (badge) {
      badge.textContent = meta ? meta.label : 'Not Set';
      badge.className = `badge ${meta ? meta.badgeClass : 'badge--neutral'}`;
    }
    root.querySelectorAll('[data-set-occupancy]').forEach((b) => {
      const isActive = b.dataset.setOccupancy === statusId;
      b.className = `btn btn--sm ${isActive ? 'btn--primary' : 'btn--secondary'}`;
    });
    if (metaEl) {
      metaEl.textContent = updatedIso
        ? `Last updated ${formatDateTime(updatedIso)} for ${busNum}`
        : `Tap any button above to publish crowd status for ${busNum || 'your bus'}.`;
    }
  };

  busSelect?.addEventListener('change', () => {
    const selectedBus = busSelect.value;
    const bObj = getBusDetailsSync(selectedBus);
    const occSection = root.querySelector('#occupancy-section');
    if (occSection) {
      occSection.hidden = !(bObj && isWalkInBus(bObj));
    }
    syncOccupancyDom(
      bObj?.displayCode || selectedBus,
      bObj?.location?.occupancyStatus || '',
      bObj?.location?.occupancyUpdatedAt || ''
    );
  });

  root.querySelectorAll('[data-set-occupancy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const selectedBus = busSelect?.value || targetBusNum;
      const nextStatus = btn.dataset.setOccupancy;
      if (!selectedBus || !nextStatus) return;
      setButtonLoading(btn, true, 'Saving...');
      try {
        const loc = await pushStaffOccupancyStatus(selectedBus, nextStatus);
        const bObj = getBusDetailsSync(selectedBus);
        syncOccupancyDom(
          bObj?.displayCode || selectedBus,
          loc.occupancyStatus,
          loc.occupancyUpdatedAt
        );
        showToast({
          title: 'Crowd status updated',
          message: `${bObj?.displayCode || selectedBus} is now marked "${getOccupancyMeta(nextStatus)?.label || nextStatus}".`,
          type: 'success',
        });
      } catch (err) {
        showToast({
          title: 'Update failed',
          message: err?.message || 'Unable to update crowd status.',
          type: 'danger',
        });
      } finally {
        btn.disabled = false;
        btn.classList.remove('is-loading');
        const label = getOccupancyMeta(nextStatus)?.label || nextStatus;
        btn.textContent = label;
        const bObj = getBusDetailsSync(selectedBus);
        btn.className = `btn btn--sm ${bObj?.location?.occupancyStatus === nextStatus ? 'btn--primary' : 'btn--secondary'}`;
      }
    });
  });

  // Staff-only Break Departure Alert (2 min before leaving)
  const breakSelect = root.querySelector('#break-stop-select');
  const breakCustom = root.querySelector('#break-custom-stop');
  const breakNote = root.querySelector('#break-alert-note');
  const breakSendBtn = root.querySelector('#break-alert-send-btn');
  const breakClearBtn = root.querySelector('#break-alert-clear-btn');
  const breakBadge = root.querySelector('#break-alert-badge');
  const breakActiveBox = root.querySelector('#break-alert-active-box');
  const breakActiveText = root.querySelector('#break-alert-active-text');
  let staffBreakTimer = null;

  const stopStaffBreakTimer = () => {
    if (staffBreakTimer !== null) {
      clearInterval(staffBreakTimer);
      staffBreakTimer = null;
    }
  };

  const syncBreakAlertDom = (locData) => {
    stopStaffBreakTimer();
    const leaveAtMs = Date.parse(locData?.breakAlertLeaveAt || '');
    const active = Boolean(
      locData?.breakAlertActive === true &&
        locData?.breakAlertId &&
        Number.isFinite(leaveAtMs) &&
        Date.now() < leaveAtMs + 60_000
    );

    if (breakBadge) {
      breakBadge.textContent = active ? `Active · ${formatBreakRem(locData.breakAlertLeaveAt)}` : 'No Active Alert';
      breakBadge.className = `badge ${active ? 'badge--warning tabular mono' : 'badge--neutral'}`;
    }
    if (breakActiveBox) breakActiveBox.hidden = !active;
    if (breakActiveText && active) breakActiveText.textContent = locData.breakAlertMessage || '';
    if (breakClearBtn) breakClearBtn.hidden = !active;

    if (active) {
      staffBreakTimer = setInterval(() => {
        if (!document.body.contains(breakBadge)) {
          stopStaffBreakTimer();
          return;
        }
        if (Date.now() >= leaveAtMs + 60_000) {
          syncBreakAlertDom({ ...locData, breakAlertActive: false });
          return;
        }
        if (breakBadge) {
          breakBadge.textContent = `Active · ${formatBreakRem(locData.breakAlertLeaveAt)}`;
        }
      }, 1000);
    }
  };

  syncBreakAlertDom(curBreakLoc);

  breakSelect?.addEventListener('change', () => {
    if (breakSelect.value === '__custom__' && breakCustom) {
      breakCustom.focus();
    }
  });

  breakSendBtn?.addEventListener('click', async () => {
    const selectedBus = busSelect?.value || targetBusNum;
    const customName = breakCustom?.value?.trim() || '';
    const picked = breakSelect?.value || '';
    const stopName = picked === '__custom__' || customName ? customName : picked;
    if (!selectedBus) return;
    if (!stopName) {
      showToast({
        title: 'Enter break stop name',
        message: 'Select a break / restroom stop or enter a custom location.',
        type: 'warning',
      });
      return;
    }

    setButtonLoading(breakSendBtn, true, 'Sending alert...');
    try {
      const loc = await pushStaffBreakDepartureAlert(selectedBus, {
        stopName,
        leaveInMinutes: 2,
        customNote: breakNote?.value || '',
        staffName: session.name || session.role || 'Bus Staff',
      });
      syncBreakAlertDom(loc);
      if (breakNote) breakNote.value = '';
      showToast({
        title: 'Passengers Notified',
        message: `2-minute break departure alert sent for ${stopName}.`,
        type: 'success',
        duration: 6000,
      });
    } catch (err) {
      showToast({
        title: 'Alert Failed',
        message: err?.message || 'Unable to send break departure notification.',
        type: 'danger',
      });
    } finally {
      setButtonLoading(breakSendBtn, false);
    }
  });

  breakClearBtn?.addEventListener('click', async () => {
    const selectedBus = busSelect?.value || targetBusNum;
    if (!selectedBus) return;
    setButtonLoading(breakClearBtn, true, 'Clearing...');
    try {
      const loc = await clearStaffBreakDepartureAlert(selectedBus);
      syncBreakAlertDom(loc);
      showToast({
        title: 'Break alert cleared',
        message: 'Passengers will no longer see the departure alert banner.',
        type: 'info',
      });
    } catch (err) {
      showToast({
        title: 'Clear Failed',
        message: err?.message || 'Unable to clear break departure alert.',
        type: 'danger',
      });
    } finally {
      setButtonLoading(breakClearBtn, false);
    }
  });
}
