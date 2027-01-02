/**
 * Passenger Live Location & Interactive Route Map Page
 */
import { requestAiAutoLocation, shouldUseAiAutoLocate } from '../../core/ai-auto-locate.js';
import { getBusDetailsSync, lookupBus, refreshLiveLocation } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { onLocationUpdate } from '../../core/realtime.js';
import { getPassengerSession } from '../../core/store.js';
import {
  hideFullscreenLoader,
  mountRouteMap,
  renderBusSkeleton,
  setButtonLoading,
  showFullscreenLoader,
  showToast,
} from '../../core/ui.js';
import {
  escapeHtml,
  formatLocationStatus,
  formatRelativeTime,
  normalizeBusNumber,
  statusBadgeClass,
} from '../../core/utils.js';
import {
  destroyMap,
  formatFeedLabel,
  getActiveMapHandle,
  getAiPageToken,
  getCorridorRouteModel,
  getDefaultPassengerStopId,
  renderBusNotFound,
  renderBreakDepartureBannerHtml,
  renderMyStopArrivalCard,
  renderPassengerLayout,
  savePreferredPassengerStop,
  setActiveMapHandle,
  setAiAutoLocateTimer,
  setStopLocationListener,
  stopAiAutoLocate,
  syncBreakDepartureBanner,
} from './shared.js';

export async function renderRoutePage(root, busNumber) {
  destroyMap();
  let bus = getBusDetailsSync(busNumber);
  if (!bus) {
    root.innerHTML = renderPassengerLayout({
      activeTab: 'location',
      busNumber,
      showBottomNav: true,
      contentHtml: renderBusSkeleton(),
    });
    try {
      bus = await lookupBus(busNumber);
    } catch {
      renderBusNotFound(root, busNumber);
      return;
    }
  }

  const { route, loc, isPrivate, progress, pct, orderedStops, selectedInitial } = getCorridorRouteModel(bus);
  const pSession = getPassengerSession();
  let myStopId = getDefaultPassengerStopId(bus.busNumber, orderedStops, pSession);
  const mapRoute = isPrivate
    ? { ...(route || {}), stops: orderedStops }
    : route;

  root.innerHTML = renderPassengerLayout({
    activeTab: 'location',
    busNumber: bus.busNumber,
    showBottomNav: true,
    contentHtml: `
      <div class="row-between mb-4" style="flex-wrap:wrap;">
        <div>
          <h1 style="font-size:var(--text-xl); color:var(--color-navy);">
            Live Bus Location
          </h1>
          <div class="meta-line mt-1">
            <span class="mono font-semibold">${escapeHtml(bus.displayCode || bus.busNumber)}</span>
            <span aria-hidden="true">·</span>
            <span>${escapeHtml(bus.type)}</span>
            <span aria-hidden="true">·</span>
            <span>${escapeHtml(route?.name || `${bus.origin} – ${bus.destination}`)}</span>
          </div>
        </div>
        <div class="row-wrap">
          <a href="#/bus/${encodeURIComponent(bus.busNumber)}" class="btn btn--secondary btn--sm">
            ${icons.route(15)}
            <span>Route Overview</span>
          </a>
          <button type="button" id="route-ai-refresh-btn" class="btn btn--secondary btn--sm" ${shouldUseAiAutoLocate(loc) ? '' : 'hidden'}>
            ${icons.sparkles(15)}
            <span>Refresh AI Position</span>
          </button>
          <button type="button" id="route-refresh-btn" class="btn btn--primary btn--sm">
            ${icons.refresh(15)}
            <span>Refresh Location</span>
          </button>
        </div>
      </div>

      <div id="break-departure-banner-host" class="mb-4" ${renderBreakDepartureBannerHtml(bus, loc) ? '' : 'hidden'}>
        ${renderBreakDepartureBannerHtml(bus, loc)}
      </div>

      <div id="route-ai-status-banner" class="ai-loc-banner mb-4" role="status" aria-live="polite" ${shouldUseAiAutoLocate(loc) ? '' : 'hidden'}>
        ${icons.sparkles(18)}
        <div id="route-ai-status-text">
          <strong>AI Auto-Locate Agent active:</strong> Staff GPS is ${escapeHtml(formatLocationStatus(loc.status).toLowerCase())}. Estimating this bus's live corridor position automatically...
        </div>
      </div>

      ${
        loc.status === 'unavailable' || loc.status === 'disconnected'
          ? `<div id="route-staff-alert" class="alert alert--warning mb-4">
              ${icons.alert(18)}
              <div>
                <strong>Staff GPS ${escapeHtml(formatLocationStatus(loc.status))}:</strong>
                ${escapeHtml(loc.currentLabel || 'No onboard GPS signal is currently connected. Showing AI auto-estimate when available.')}
              </div>
            </div>`
          : loc.status === 'stale'
            ? `<div id="route-staff-alert" class="alert alert--info mb-4">
                ${icons.info(18)}
                <div>
                  <strong>Staff GPS Stale:</strong> Last hardware update received ${escapeHtml(formatRelativeTime(loc.lastUpdated))}. AI Auto-Locate is refining the current position.
                </div>
              </div>`
            : ''
      }

      <div class="route-layout">
        <section class="card stack-md" aria-label="Live location status and details">
          <div class="card__header" style="margin-bottom:0;">
            <h2 class="card__title">Live GPS Feed</h2>
            <span class="badge ${statusBadgeClass(loc.status)}" id="loc-page-badge">${escapeHtml(formatLocationStatus(loc.status))}</span>
          </div>

          <div class="kv-list">
            <div style="grid-column: 1 / -1;">
              <div class="kv-item__label">Current Location Feed</div>
              <div class="kv-item__value" id="loc-page-feed">${escapeHtml(formatFeedLabel(loc.currentLabel))}</div>
            </div>
            <div>
              <div class="kv-item__label">Last Updated</div>
              <div class="kv-item__value tabular" id="loc-page-updated">${escapeHtml(formatRelativeTime(loc.lastUpdated))}</div>
            </div>
            <div>
              <div class="kv-item__label">Trip Status</div>
              <div class="kv-item__value">${escapeHtml(bus.tripStatus)} · Dep ${escapeHtml(bus.departureTime)}</div>
            </div>
          </div>

          <div id="route-my-stop-host">
            ${renderMyStopArrivalCard({
              bus,
              orderedStops,
              selectedStopId: myStopId,
              loc,
              compact: true,
              selectId: 'route-my-stop-select',
              containerId: 'route-my-stop-card',
            })}
          </div>

          ${
            !isPrivate && loc.nextStopDistanceKm != null && loc.status === 'live'
              ? `<div class="alert alert--info">
                  ${icons.info(17)}
                  <span class="tabular">Next stop approx. <strong>${loc.nextStopDistanceKm} km</strong> away (estimated <strong>${loc.nextStopEtaMin} min</strong>).</span>
                </div>`
              : ''
          }

          ${
            isPrivate
              ? (() => {
                  const breakList = orderedStops.filter((st) => st.isBreakStop);
                  const breakSummaryText = breakList.length
                    ? breakList.map((st) => `${st.name} (${st.breakDurationMin || 20} min)`).join(', ')
                    : `${progress?.breakLocation || 'Not scheduled'} (${progress?.breakDurationMin || 20} min)`;
                  const breakBadge =
                    breakList.length === 1
                      ? breakList[0].eta || progress?.breakTime || 'Scheduled'
                      : progress?.breakTime || 'Scheduled';
                  return `<div class="private-break-card">
                    <div class="private-break-card__title">
                      <span>Break / Restroom Stop${breakList.length > 1 ? 's' : ''}</span>
                      <span class="badge badge--private">${escapeHtml(breakBadge)}</span>
                    </div>
                    <div class="kv-list">
                      <div>
                        <div class="kv-item__label">Location &amp; Stay Time</div>
                        <div class="kv-item__value">${escapeHtml(breakSummaryText)}</div>
                      </div>
                      <div>
                        <div class="kv-item__label">Destination ETA</div>
                        <div class="kv-item__value tabular">${escapeHtml(progress?.eta || 'Unavailable')}</div>
                      </div>
                    </div>
                    <div class="progress-track mt-1" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
                      <div class="progress-track__fill" style="width:${pct}%"></div>
                    </div>
                  </div>`;
                })()
              : ''
          }

          ${
            orderedStops.length
              ? `<div>
                  <div class="kv-item__label">Focus Stop on Map</div>
                  <div class="p-quick-list">
                    ${orderedStops
                      .map(
                        (st) => `
                        <button
                          type="button"
                          class="p-quick-btn ${st.id === selectedInitial ? 'is-active' : ''}"
                          data-stop-btn="${escapeHtml(st.id)}"
                          style="${st.id === selectedInitial ? 'background:var(--color-primary-soft); border-color:var(--color-primary);' : ''}"
                        >
                          ${escapeHtml(st.name)}${st.isBreakStop ? ` · Break ${escapeHtml(st.breakDurationMin || 15)}m` : ''}
                        </button>`
                      )
                      .join('')}
                  </div>
                </div>`
              : ''
          }
        </section>

        <section class="stack-sm" aria-label="Live bus map">
          <div class="map-frame">
            <div id="route-map-canvas" class="map-frame__canvas"></div>
            <div class="map-overlay-controls">
              <button type="button" id="map-zoom-in" class="glass-icon-btn" aria-label="Zoom in">${icons.plus(16)}</button>
              <button type="button" id="map-recenter" class="glass-icon-btn" aria-label="Center on bus">${icons.locate(16)}</button>
            </div>
            <div id="map-status-overlay" class="map-status-overlay">
              <strong>${escapeHtml(formatLocationStatus(loc.status))}</strong>
              <span aria-hidden="true"> · </span>
              <span>Updated ${escapeHtml(formatRelativeTime(loc.lastUpdated))}</span>
            </div>
          </div>
          <p class="text-xs text-muted">
            ${
              isPrivate
                ? 'Private coaches display origin, scheduled Break-Time Stop, and destination on the live map.'
                : 'Map markers reflect scheduled stops and live GPS updates when staff share location.'
            }
          </p>
        </section>
      </div>
    `,
  });

  const canvas = root.querySelector('#route-map-canvas');
  const setSelectedStopUI = (stopId) => {
    root.querySelectorAll('[data-stop-btn]').forEach((b) => {
      const active = b.dataset.stopBtn === stopId;
      b.classList.toggle('is-selected', active);
      b.style.background = active ? 'var(--color-primary-soft)' : '';
      b.style.borderColor = active ? 'var(--color-primary)' : '';
    });
  };

  const syncRouteMyStop = (nextStopId, latestLoc = loc) => {
    myStopId = nextStopId;
    savePreferredPassengerStop(bus.busNumber, myStopId);
    const host = root.querySelector('#route-my-stop-host');
    if (host) {
      host.innerHTML = renderMyStopArrivalCard({
        bus,
        orderedStops,
        selectedStopId: myStopId,
        loc: latestLoc,
        compact: true,
        selectId: 'route-my-stop-select',
        containerId: 'route-my-stop-card',
      });
      host.querySelector('#route-my-stop-select')?.addEventListener('change', (ev) => {
        const picked = ev.target.value;
        setSelectedStopUI(picked);
        const h = getActiveMapHandle();
        if (h) h.highlightStop(picked);
        syncRouteMyStop(picked, getBusDetailsSync(bus.busNumber)?.location || latestLoc);
      });
    }
  };

  root.querySelector('#route-my-stop-select')?.addEventListener('change', (ev) => {
    const picked = ev.target.value;
    setSelectedStopUI(picked);
    const h = getActiveMapHandle();
    if (h) h.highlightStop(picked);
    syncRouteMyStop(picked, getBusDetailsSync(bus.busNumber)?.location || loc);
  });

  setActiveMapHandle(
    mountRouteMap(canvas, {
      bus,
      route: mapRoute,
      selectedStopId: myStopId || selectedInitial,
      onSelectStop: (id) => {
        setSelectedStopUI(id);
        syncRouteMyStop(id, getBusDetailsSync(bus.busNumber)?.location || loc);
      },
    })
  );

  let activeRouteAiLoc = null;
  const currentRouteToken = getAiPageToken();

  const getEffectiveRouteLoc = () => {
    const realLoc = getBusDetailsSync(bus.busNumber)?.location || loc;
    if (!shouldUseAiAutoLocate(realLoc)) return realLoc;
    return activeRouteAiLoc || realLoc;
  };

  const applyRouteAiEstimate = (aiLoc) => {
    if (!aiLoc || currentRouteToken !== getAiPageToken()) return;
    activeRouteAiLoc = aiLoc;

    const handle = getActiveMapHandle();
    if (handle && typeof handle.updateBusLocation === 'function') {
      handle.updateBusLocation(aiLoc, bus);
    }

    const overlay = root.querySelector('#map-status-overlay');
    const badgeEl = root.querySelector('#loc-page-badge');
    const feedEl = root.querySelector('#loc-page-feed');
    const updatedEl = root.querySelector('#loc-page-updated');
    const aiBanner = root.querySelector('#route-ai-status-banner');
    const aiBannerText = root.querySelector('#route-ai-status-text');
    const aiRefreshBtn = root.querySelector('#route-ai-refresh-btn');

    if (overlay) {
      overlay.innerHTML = `<strong>AI Auto-Estimate</strong><span aria-hidden="true"> · </span><span>Updated ${escapeHtml(formatRelativeTime(aiLoc.lastUpdated))}</span>`;
    }
    if (badgeEl) {
      badgeEl.textContent = 'AI Auto-Estimate';
      badgeEl.className = 'badge badge--ai';
    }
    if (feedEl) {
      feedEl.textContent = aiLoc.currentLabel || 'AI estimated route position';
    }
    if (updatedEl) {
      updatedEl.textContent = formatRelativeTime(aiLoc.lastUpdated);
    }
    if (aiBanner) {
      aiBanner.className = 'ai-loc-banner is-active mb-4';
      aiBanner.hidden = false;
    }
    if (aiBannerText) {
      const nextPart = aiLoc.nextStopName
        ? ` Next stop: <strong>${escapeHtml(aiLoc.nextStopName)}</strong>${aiLoc.nextStopDistanceKm != null ? ` (~${escapeHtml(aiLoc.nextStopDistanceKm)} km` : ''}${aiLoc.nextStopEtaMin != null ? `${aiLoc.nextStopDistanceKm != null ? ', ' : ' ('}${escapeHtml(aiLoc.nextStopEtaMin)} min)` : aiLoc.nextStopDistanceKm != null ? ')' : ''}.`
        : '';
      aiBannerText.innerHTML = `<div><strong>AI Auto-Estimate (${escapeHtml(aiLoc.confidence)} confidence):</strong> ${escapeHtml(aiLoc.currentLabel)}.${nextPart}</div>${aiLoc.reasoning ? `<div class="text-xs mt-1">${escapeHtml(aiLoc.reasoning)}</div>` : ''}`;
    }
    if (aiRefreshBtn) aiRefreshBtn.hidden = false;
    if (myStopId) syncRouteMyStop(myStopId, aiLoc);
  };

  const runRouteAiAutoLocate = async ({ forceRefresh = false } = {}) => {
    const latestBus = getBusDetailsSync(bus.busNumber) || bus;
    if (!shouldUseAiAutoLocate(latestBus.location) || !latestBus.route?.stops?.length) return;
    if (currentRouteToken !== getAiPageToken()) return;
    const aiBtn = root.querySelector('#route-ai-refresh-btn');
    if (forceRefresh && aiBtn) setButtonLoading(aiBtn, true, 'Estimating...');
    try {
      const aiLoc = await requestAiAutoLocation(latestBus, { forceRefresh });
      const stillNeedsAi = shouldUseAiAutoLocate((getBusDetailsSync(bus.busNumber) || latestBus).location);
      if (stillNeedsAi && currentRouteToken === getAiPageToken()) {
        applyRouteAiEstimate(aiLoc);
      }
    } catch (err) {
      if (currentRouteToken !== getAiPageToken()) return;
      const aiBanner = root.querySelector('#route-ai-status-banner');
      const aiBannerText = root.querySelector('#route-ai-status-text');
      if (aiBanner && aiBannerText) {
        aiBanner.className = 'ai-loc-banner is-error mb-4';
        aiBanner.hidden = false;
        aiBannerText.innerHTML = `<strong>AI Auto-Locate unavailable:</strong> ${escapeHtml(err?.message || 'Showing scheduled route timing.')}`;
      }
    } finally {
      if (forceRefresh && aiBtn) setButtonLoading(aiBtn, false);
    }
  };

  root.querySelector('#route-ai-refresh-btn')?.addEventListener('click', () => {
    runRouteAiAutoLocate({ forceRefresh: true });
  });

  if (shouldUseAiAutoLocate(loc) && orderedStops.length) {
    runRouteAiAutoLocate({ forceRefresh: false });
    setAiAutoLocateTimer(
      setInterval(() => {
        const latestBus = getBusDetailsSync(bus.busNumber) || bus;
        if (shouldUseAiAutoLocate(latestBus.location)) {
          runRouteAiAutoLocate({ forceRefresh: false });
        } else {
          stopAiAutoLocate();
        }
      }, 60_000)
    );
  }

  syncBreakDepartureBanner(root, bus, loc);

  setStopLocationListener(
    onLocationUpdate((payload) => {
      if (normalizeBusNumber(payload?.busNumber) !== normalizeBusNumber(bus.busNumber)) return;
      const nextLoc = payload.location;
      if (!nextLoc) return;
      syncBreakDepartureBanner(root, getBusDetailsSync(bus.busNumber) || bus, nextLoc);

      const realLive = !shouldUseAiAutoLocate(nextLoc);
      if (realLive) {
        activeRouteAiLoc = null;
        stopAiAutoLocate();
        const aiBanner = root.querySelector('#route-ai-status-banner');
        const aiRefreshBtn = root.querySelector('#route-ai-refresh-btn');
        const staffAlert = root.querySelector('#route-staff-alert');
        if (aiBanner) aiBanner.hidden = true;
        if (aiRefreshBtn) aiRefreshBtn.hidden = true;
        if (staffAlert) staffAlert.hidden = true;
      }

      const displayLoc = realLive ? nextLoc : activeRouteAiLoc || nextLoc;
      const handle = getActiveMapHandle();
      if (handle && typeof handle.updateBusLocation === 'function') {
        handle.updateBusLocation(displayLoc, bus);
      }
      const overlay = root.querySelector('#map-status-overlay');
      const badgeEl = root.querySelector('#loc-page-badge');
      const feedEl = root.querySelector('#loc-page-feed');
      const updatedEl = root.querySelector('#loc-page-updated');
      const stText = displayLoc.status === 'ai-estimated' ? 'AI Auto-Estimate' : formatLocationStatus(displayLoc.status);
      if (overlay) {
        overlay.innerHTML = `<strong>${escapeHtml(stText)}</strong><span aria-hidden="true"> · </span><span>Updated ${escapeHtml(formatRelativeTime(displayLoc.lastUpdated))}</span>`;
      }
      if (badgeEl) {
        badgeEl.textContent = stText;
        badgeEl.className = displayLoc.status === 'ai-estimated' ? 'badge badge--ai' : `badge ${statusBadgeClass(displayLoc.status)}`;
      }
      if (feedEl) feedEl.textContent = formatFeedLabel(displayLoc.currentLabel || 'Location feed active');
      if (updatedEl) updatedEl.textContent = formatRelativeTime(displayLoc.lastUpdated);
      if (myStopId) syncRouteMyStop(myStopId, getEffectiveRouteLoc());
    })
  );

  root.querySelectorAll('[data-stop-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.stopBtn;
      setSelectedStopUI(id);
      syncRouteMyStop(id, getBusDetailsSync(bus.busNumber)?.location || loc);
      const h = getActiveMapHandle();
      if (h) h.highlightStop(id);
    });
  });

  root.querySelector('#map-zoom-in')?.addEventListener('click', () => getActiveMapHandle()?.zoomIn?.());
  root.querySelector('#map-recenter')?.addEventListener('click', () => getActiveMapHandle()?.recenter?.());

  root.querySelector('#route-refresh-btn').addEventListener('click', async () => {
    showFullscreenLoader('Refreshing bus location...');
    try {
      await refreshLiveLocation(bus.busNumber);
      showToast({ title: 'Location check complete', message: 'Showing the latest available feed status.', type: 'info' });
      renderRoutePage(root, bus.busNumber);
    } finally {
      hideFullscreenLoader();
    }
  });
}
