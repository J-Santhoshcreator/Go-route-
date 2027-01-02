/**
 * Shared Passenger Portal Layout, Map Lifecycle, Stop Arrival & Corridor Helpers
 */
import { icons } from '../../core/icons.js';
import {
  getOrCreateDeviceId,
  getSavedBookings,
  getState,
  getTrackedRequestIds,
} from '../../core/store.js';
import { renderBrand } from '../../core/ui.js';
import {
  escapeHtml,
  formatRelativeTime,
  normalizeBusNumber,
} from '../../core/utils.js';

let activeMapHandle = null;
let stopLocationListener = null;
let aiAutoLocateTimer = null;
let aiPageToken = 0;
let breakCountdownTimer = null;

export function getAiPageToken() {
  return aiPageToken;
}

export function getActiveMapHandle() {
  return activeMapHandle;
}

export function setActiveMapHandle(handle) {
  activeMapHandle = handle;
}

export function setStopLocationListener(fn) {
  stopLocationListener = fn;
}

export function setAiAutoLocateTimer(timer) {
  aiAutoLocateTimer = timer;
}

export function stopAiAutoLocate() {
  aiPageToken += 1;
  if (aiAutoLocateTimer !== null) {
    clearInterval(aiAutoLocateTimer);
    aiAutoLocateTimer = null;
  }
}

export function destroyMap() {
  stopAiAutoLocate();
  if (breakCountdownTimer !== null) {
    clearInterval(breakCountdownTimer);
    breakCountdownTimer = null;
  }
  if (typeof stopLocationListener === 'function') {
    stopLocationListener();
    stopLocationListener = null;
  }
  if (activeMapHandle && typeof activeMapHandle.destroy === 'function') {
    activeMapHandle.destroy();
  }
  activeMapHandle = null;
}

export function isBreakAlertFresh(loc) {
  if (!loc || loc.breakAlertActive !== true || !loc.breakAlertId) return false;
  const nowMs = Date.now();
  const leaveAtMs = Date.parse(loc.breakAlertLeaveAt || '');
  if (Number.isFinite(leaveAtMs)) return nowMs < leaveAtMs + 60_000;
  const sentAtMs = Date.parse(loc.breakAlertSentAt || '');
  return Number.isFinite(sentAtMs) && nowMs - sentAtMs < 3 * 60_000;
}

export function formatBreakCountdown(leaveAtIso) {
  const targetMs = Date.parse(leaveAtIso || '');
  if (!Number.isFinite(targetMs)) return 'Soon';
  const remSec = Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
  if (remSec <= 0) return 'Leaving now';
  const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
  const ss = String(remSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function renderBreakDepartureBannerHtml(bus, loc = bus?.location) {
  if (!isBreakAlertFresh(loc)) return '';
  const busLabel = bus?.displayCode || bus?.busNumber || 'Your bus';
  const stopLabel = loc.breakAlertStop || 'Break Stop';
  const message =
    loc.breakAlertMessage ||
    `Bus ${busLabel} is ready to leave ${stopLabel} in 2 minutes. Please board now.`;
  const byLine = loc.breakAlertBy ? ` · Sent by ${loc.breakAlertBy}` : '';
  return `
    <div id="break-departure-alert" class="alert alert--warning" role="alert" style="align-items:flex-start; justify-content:space-between; flex-wrap:wrap; gap:10px; border-width:1.5px;">
      <div style="display:flex; gap:10px; align-items:flex-start; flex:1; min-width:220px;">
        ${icons.alert(18)}
        <div class="stack-sm" style="gap:2px;">
          <strong>Leaving Break Stop Soon · ${escapeHtml(stopLabel)}</strong>
          <span class="text-sm">${escapeHtml(message)}</span>
          <span class="text-xs text-muted">Bus staff alert${escapeHtml(byLine)}</span>
        </div>
      </div>
      <span id="break-departure-countdown" class="badge badge--warning tabular mono" style="font-size:var(--text-sm); font-weight:700; flex-shrink:0;">
        ${escapeHtml(formatBreakCountdown(loc.breakAlertLeaveAt))}
      </span>
    </div>
  `;
}

export function syncBreakDepartureBanner(root, bus, loc = bus?.location) {
  const host = root.querySelector('#break-departure-banner-host');
  if (!host) return;
  if (breakCountdownTimer !== null) {
    clearInterval(breakCountdownTimer);
    breakCountdownTimer = null;
  }
  const html = renderBreakDepartureBannerHtml(bus, loc);
  host.innerHTML = html;
  host.hidden = !html;
  if (!html) return;

  breakCountdownTimer = setInterval(() => {
    if (!document.body.contains(host)) {
      clearInterval(breakCountdownTimer);
      breakCountdownTimer = null;
      return;
    }
    if (!isBreakAlertFresh(loc)) {
      host.innerHTML = '';
      host.hidden = true;
      clearInterval(breakCountdownTimer);
      breakCountdownTimer = null;
      return;
    }
    const cdEl = host.querySelector('#break-departure-countdown');
    if (cdEl) cdEl.textContent = formatBreakCountdown(loc.breakAlertLeaveAt);
  }, 1000);
}

export function getManualLookupIds() {
  try {
    const raw = sessionStorage.getItem('goroute_manual_refs_v1');
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function addManualLookupId(requestId) {
  try {
    const list = getManualLookupIds();
    if (!list.includes(requestId)) {
      list.unshift(requestId);
      sessionStorage.setItem('goroute_manual_refs_v1', JSON.stringify(list.slice(0, 20)));
    }
  } catch {
    // ignore
  }
}

export function isOwnedByCurrentDevice(req, deviceId, trackedIds) {
  if (req.deviceId) {
    return req.deviceId === deviceId;
  }
  return trackedIds.includes(req.requestId);
}

const PERSISTENT_NAV_ID = 'passenger-bnav-persistent';

export function removePersistentPassengerNav() {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(PERSISTENT_NAV_ID);
  if (existing) existing.remove();
}

function syncPersistentPassengerNav({ navSignature, navItems }) {
  if (typeof document === 'undefined') return;

  let nav = document.getElementById(PERSISTENT_NAV_ID);
  const needsRebuild = !nav || nav.dataset.navSig !== navSignature;

  if (needsRebuild) {
    if (!nav) {
      nav = document.createElement('nav');
      nav.id = PERSISTENT_NAV_ID;
      nav.className = 'p-bnav';
      document.body.appendChild(nav);
    }
    nav.dataset.navSig = navSignature;
    nav.setAttribute('aria-label', 'Bus navigation');
    nav.style.setProperty('--tab-count', String(navItems.length));
    nav.innerHTML = navItems
      .map(
        (item) => `
        <a class="p-bnav__item ${item.active ? 'is-active' : ''}" data-nav-key="${item.key}" href="${item.href}" ${item.active ? 'aria-current="page"' : ''}>
          <span class="p-bnav__icon">${item.icon}</span>
          <span class="p-bnav__label">${escapeHtml(item.label)}</span>
          <span class="p-bnav__badge" ${item.badge > 0 ? '' : 'hidden'}>${item.badge > 0 ? item.badge : ''}</span>
        </a>`
      )
      .join('');
    return;
  }

  nav.querySelectorAll('.p-bnav__item[data-nav-key]').forEach((el) => {
    const item = navItems.find((n) => n.key === el.dataset.navKey);
    if (!item) return;
    el.classList.toggle('is-active', item.active);
    if (item.active) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
    if (el.getAttribute('href') !== item.href) {
      el.setAttribute('href', item.href);
    }
    const badgeEl = el.querySelector('.p-bnav__badge');
    if (badgeEl) {
      if (item.badge > 0) {
        badgeEl.textContent = String(item.badge);
        badgeEl.hidden = false;
      } else {
        badgeEl.hidden = true;
      }
    }
  });
}

export function renderPassengerLayout({ activeTab = '', busNumber = '', showBottomNav = false, contentHtml = '' }) {
  const deviceId = getOrCreateDeviceId();
  const trackedIds = getTrackedRequestIds();
  const s = getState();
  const updatedCount = s.extraTimeRequests.filter(
    (r) =>
      isOwnedByCurrentDevice(r, deviceId, trackedIds) &&
      (!busNumber || normalizeBusNumber(r.busNumber) === normalizeBusNumber(busNumber)) &&
      ['Approved', 'Declined', 'Acknowledged', 'Handled'].includes(r.status)
  ).length;

  const encodedBus = busNumber ? encodeURIComponent(normalizeBusNumber(busNumber)) : '';
  const isLocationActive = ['location', 'route', 'map'].includes(activeTab);
  const showBusBottomNav = Boolean(showBottomNav && encodedBus);

  if (showBusBottomNav) {
    const navItems = [
      { key: 'home', label: 'Overview', href: `#/bus/${encodedBus}`, icon: icons.home(19), active: activeTab === 'home', badge: 0 },
      { key: 'location', label: 'Location', href: `#/bus/${encodedBus}/location`, icon: icons.mapPin(19), active: isLocationActive, badge: 0 },
      { key: 'extra-time', label: 'Extra Time', href: `#/bus/${encodedBus}/extra-time`, icon: icons.clock(19), active: activeTab === 'extra-time', badge: 0 },
      { key: 'requests', label: 'Status', href: `#/bus/${encodedBus}/requests`, icon: icons.bell(19), active: activeTab === 'requests', badge: updatedCount },
      { key: 'emergency', label: 'Emergency', href: `#/bus/${encodedBus}/emergency`, icon: icons.alert(19), active: activeTab === 'emergency', badge: 0 },
    ];
    syncPersistentPassengerNav({
      navSignature: `bus:${encodedBus}`,
      navItems,
    });
  } else {
    removePersistentPassengerNav();
  }

  return `
    <div class="p-shell">
      <header class="p-header">
        <div class="p-header__inner">
          ${renderBrand({ href: '#/' })}
          <nav class="p-header__nav" aria-label="Passenger navigation">
            <a href="#/" class="p-header__link ${activeTab === 'lookup' ? 'is-active' : ''}">Find Bus</a>
            <a href="#/corridor" class="p-header__link ${activeTab === 'corridor' ? 'is-active' : ''}">Live Buses</a>
            <a href="#/book" class="p-header__link ${activeTab === 'book' ? 'is-active' : ''}">Book Ticket</a>
            <a href="#/privacy" class="p-header__link hide-xs ${activeTab === 'privacy' ? 'is-active' : ''}">Privacy</a>
          </nav>
        </div>
      </header>

      <main id="app-main" class="p-main ${showBusBottomNav ? '' : 'p-main--no-bnav'}">
        ${contentHtml}
      </main>

      <footer class="p-footer ${showBusBottomNav ? 'p-footer--with-bnav' : ''}">
        <div class="p-footer__inner">
          <span class="p-footer__credit">Developed by <strong class="p-footer__developer">Santhosh J</strong></span>
          <nav class="p-footer__links" aria-label="Support navigation">
            <a href="#/feedback" class="p-header__link ${activeTab === 'feedback' ? 'is-active' : ''}">Feedback</a>
            <a href="#/contact" class="p-header__link ${activeTab === 'contact' ? 'is-active' : ''}">Contact</a>
          </nav>
        </div>
      </footer>
    </div>
  `;
}

export function renderBusNotFound(root, busNumber) {
  root.innerHTML = renderPassengerLayout({
    activeTab: 'lookup',
    showBottomNav: false,
    contentHtml: `
      <section class="card empty-state" style="max-width:540px; margin:var(--space-8) auto;">
        <span class="empty-state__icon">${icons.bus(22)}</span>
        <h1 class="empty-state__title">Bus not found</h1>
        <p class="empty-state__desc">
          We could not find an active record matching <strong class="mono">${escapeHtml(busNumber)}</strong>. Please check the bus number and search again.
        </p>
        <a href="#/" class="btn btn--primary">Return to Bus Lookup</a>
      </section>
    `,
  });
}

export function parseTimeToMinutes(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const match24 = s.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
  if (!match24) return null;
  let hh = Number(match24[1]);
  const mm = Number(match24[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || mm < 0 || mm > 59) return null;
  const meridiem = (match24[3] || '').toUpperCase();
  if (meridiem) {
    if (hh < 1 || hh > 12) return null;
    if (meridiem === 'PM' && hh !== 12) hh += 12;
    if (meridiem === 'AM' && hh === 12) hh = 0;
  } else if (hh < 0 || hh > 23) {
    return null;
  }
  return hh * 60 + mm;
}

export function buildPrivateBreakCorridorStops(bus, route, progress, pct) {
  const rawStops = Array.isArray(route?.stops) ? route.stops : [];
  const originCoord = rawStops[0] || {};
  const destCoord = rawStops[rawStops.length - 1] || {};
  const markedBreaks = rawStops.filter((s, idx) => idx > 0 && idx < rawStops.length - 1 && s?.isBreakStop);

  if (markedBreaks.length > 0) {
    return [
      {
        id: 'pvt-origin',
        name: bus.origin,
        state: pct >= 15 ? 'completed' : 'current',
        distanceKm: 0,
        eta: bus.departureTime || 'Scheduled',
        lat: originCoord.lat,
        lng: originCoord.lng,
        subLabel: 'Departure terminal',
      },
      ...markedBreaks.map((br, idx) => {
        const stayMin = Math.max(1, Math.min(180, Math.round(Number(br.breakDurationMin) || 15)));
        return {
          ...br,
          id: br.id || `pvt-break-${idx + 1}`,
          name: br.name || 'Break / Restroom Stop',
          state: br.state || (pct >= 75 ? 'completed' : pct >= 15 ? 'current' : 'upcoming'),
          distanceKm: br.distanceKm ?? null,
          eta: br.eta || progress?.breakTime || 'Scheduled',
          isBreakStop: true,
          breakDurationMin: stayMin,
          subLabel: `Break / Restroom stop · ${stayMin} min stay`,
        };
      }),
      {
        id: 'pvt-dest',
        name: bus.destination,
        state: pct >= 100 ? 'completed' : 'upcoming',
        distanceKm: progress?.totalDistanceKm || route?.distanceKm || null,
        eta: progress?.eta || 'Scheduled',
        lat: destCoord.lat,
        lng: destCoord.lng,
        subLabel: 'Final destination',
      },
    ];
  }

  const breakName = progress?.breakLocation || 'Highway Rest Stop';
  const breakMatch =
    rawStops.find((s) => s.name.toLowerCase().includes(breakName.toLowerCase().split(' ')[0])) ||
    (rawStops.length > 2 ? rawStops[Math.floor(rawStops.length / 2)] : null);
  const fallbackStay = Math.max(1, Math.min(180, Math.round(Number(progress?.breakDurationMin) || 20)));

  return [
    {
      id: 'pvt-origin',
      name: bus.origin,
      state: pct >= 15 ? 'completed' : 'current',
      distanceKm: 0,
      eta: bus.departureTime || 'Scheduled',
      lat: originCoord.lat,
      lng: originCoord.lng,
      subLabel: 'Departure terminal',
    },
    {
      id: 'pvt-break',
      name: breakName,
      state: pct >= 75 ? 'completed' : pct >= 15 ? 'current' : 'upcoming',
      distanceKm:
        progress?.breakDistanceKm != null
          ? progress.breakDistanceKm
          : Math.round((progress?.totalDistanceKm || route?.distanceKm || 120) / 2),
      eta: progress?.breakTime || 'Scheduled',
      lat: breakMatch?.lat,
      lng: breakMatch?.lng,
      isBreakStop: true,
      breakDurationMin: fallbackStay,
      subLabel: `Break / Restroom stop · ${fallbackStay} min stay`,
    },
    {
      id: 'pvt-dest',
      name: bus.destination,
      state: pct >= 100 ? 'completed' : 'upcoming',
      distanceKm: progress?.totalDistanceKm || route?.distanceKm || null,
      eta: progress?.eta || 'Scheduled',
      lat: destCoord.lat,
      lng: destCoord.lng,
      subLabel: 'Final destination',
    },
  ];
}

export function formatFeedLabel(label) {
  const clean = String(label || '').trim();
  if (!clean) return 'Location feed unavailable';
  if (/^Live GPS\s*\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)$/i.test(clean)) {
    return 'Live GPS signal active';
  }
  return clean;
}

export function getCorridorRouteModel(currentBus) {
  const route = currentBus.route;
  const loc = currentBus.location || {};
  const isPrivate = currentBus.type === 'Private';
  const progress = currentBus.destinationProgress;
  let pct = 0;
  if (isPrivate && progress && progress.totalDistanceKm > 0) {
    pct = Math.max(
      0,
      Math.min(
        100,
        Math.round(((progress.totalDistanceKm - progress.remainingDistanceKm) / progress.totalDistanceKm) * 100)
      )
    );
  }
  const orderedStops = isPrivate
    ? buildPrivateBreakCorridorStops(currentBus, route, progress, pct)
    : route?.stops || [];
  const selectedInitial = orderedStops.find((s) => s.state === 'current')?.id || orderedStops[0]?.id || null;
  const isBusMoving = Boolean(currentBus.active && (loc.status === 'live' || loc.status === 'stale'));
  let busMarkerIdx = orderedStops.findIndex((s) => s.state === 'current');
  if (busMarkerIdx === -1) {
    let lastCompleted = -1;
    orderedStops.forEach((s, i) => {
      if (s.state === 'completed') lastCompleted = i;
    });
    busMarkerIdx = lastCompleted >= 0 ? lastCompleted : 0;
  }
  return { route, loc, isPrivate, progress, pct, orderedStops, selectedInitial, isBusMoving, busMarkerIdx };
}

const MY_STOP_STORAGE_KEY = 'goroute_my_stop_v1';

function readPreferredStopMap() {
  try {
    const raw = window.localStorage.getItem(MY_STOP_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function savePreferredPassengerStop(busNumber, stopId) {
  try {
    const map = readPreferredStopMap();
    map[normalizeBusNumber(busNumber)] = String(stopId || '');
    window.localStorage.setItem(MY_STOP_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage issues
  }
}

export function getDefaultPassengerStopId(busNumber, orderedStops, pSession = null) {
  if (!Array.isArray(orderedStops) || orderedStops.length === 0) return null;
  const code = normalizeBusNumber(busNumber);

  const prefId = readPreferredStopMap()[code];
  if (prefId && orderedStops.some((s) => s.id === prefId)) {
    return prefId;
  }

  const sessionBoarding =
    pSession && normalizeBusNumber(pSession.busNumber) === code ? pSession.boardingStop : '';
  const savedMatch = !sessionBoarding
    ? getSavedBookings().find((b) => normalizeBusNumber(b.busNumber) === code && b.boardingStop)
    : null;
  const targetBoarding = String(sessionBoarding || savedMatch?.boardingStop || '').trim().toLowerCase();
  if (targetBoarding) {
    const stopByName = orderedStops.find(
      (s) => String(s.name || '').trim().toLowerCase() === targetBoarding
    );
    if (stopByName) return stopByName.id;
  }

  const nextUpcoming = orderedStops.find((s) => s.state === 'upcoming');
  if (nextUpcoming) return nextUpcoming.id;
  const current = orderedStops.find((s) => s.state === 'current');
  return current?.id || orderedStops[0].id;
}

function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lng1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lng2)
  ) {
    return null;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatClock12hFromMinutes(totalMins) {
  const wrapped = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  const h24 = Math.floor(wrapped / 60);
  const mm = String(wrapped % 60).padStart(2, '0');
  const meridiem = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${mm} ${meridiem}`;
}

function formatClock12hFromDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatCountdownLabel(etaMin) {
  const m = Math.max(0, Math.round(etaMin));
  if (m <= 1) return 'Arriving now';
  if (m < 60) return `In ${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `In ${h}h` : `In ${h}h ${rem}m`;
}

export function computeStopArrivalEstimate(bus, stop, orderedStops, loc = bus?.location || {}) {
  if (!stop) return null;
  const stopIdx = orderedStops.findIndex((s) => s.id === stop.id);
  const currentIdx = orderedStops.findIndex((s) => s.state === 'current');
  const schedMin = parseTimeToMinutes(stop.eta);
  const scheduledClock = schedMin !== null ? formatClock12hFromMinutes(schedMin) : stop.eta || 'Scheduled';
  const isLive = loc?.status === 'live';
  const isAiEstimated = loc?.status === 'ai-estimated' || loc?.isAiEstimate === true;
  const isStale = loc?.status === 'stale';
  const isPrivate = bus?.type === 'Private';

  if (stop.state === 'completed') {
    return {
      stop,
      mode: 'passed',
      primaryTime: scheduledClock,
      countdown: 'Departed',
      scheduledClock,
      distanceKm: null,
      etaMin: null,
      badgeText: 'Passed',
      badgeClass: 'badge--neutral',
      sourceNote: 'The bus has already passed this stop.',
    };
  }

  if (isLive || isAiEstimated) {
    let distKm = null;
    let etaMin = null;
    const isNextStop =
      stop.state === 'upcoming' &&
      ((currentIdx !== -1 && stopIdx === currentIdx + 1) || (currentIdx === -1 && stopIdx === 0));

    if (
      stop.state === 'current' &&
      typeof loc.lat === 'number' &&
      typeof loc.lng === 'number' &&
      typeof stop.lat === 'number' &&
      typeof stop.lng === 'number'
    ) {
      const straight = haversineDistanceKm(loc.lat, loc.lng, stop.lat, stop.lng);
      if (straight !== null) {
        distKm = Math.round(straight * 10) / 10;
        if (straight <= 0.35) {
          return {
            stop,
            mode: 'arrived',
            primaryTime: 'At stop now',
            countdown: formatClock12hFromDate(new Date()),
            scheduledClock,
            distanceKm: distKm,
            etaMin: 0,
            badgeText: isAiEstimated ? 'AI Est. · At Stop' : 'Live · At Stop',
            badgeClass: isAiEstimated ? 'badge--ai' : 'badge--success',
            sourceNote: isAiEstimated
              ? `AI estimated near ${stop.name} (staff GPS is off).`
              : `Live GPS confirms bus is at ${stop.name}.`,
          };
        }
        const roadKm = straight * 1.25;
        const speedKmh = isPrivate ? 50 : 28;
        etaMin = Math.max(1, Math.round((roadKm / speedKmh) * 60));
      }
    } else if (isNextStop && loc.nextStopEtaMin != null && Number.isFinite(Number(loc.nextStopEtaMin))) {
      etaMin = Math.max(1, Math.round(Number(loc.nextStopEtaMin)));
      if (loc.nextStopDistanceKm != null && Number.isFinite(Number(loc.nextStopDistanceKm))) {
        distKm = Math.round(Number(loc.nextStopDistanceKm) * 10) / 10;
      }
    } else if (
      typeof loc.lat === 'number' &&
      typeof loc.lng === 'number' &&
      typeof stop.lat === 'number' &&
      typeof stop.lng === 'number'
    ) {
      const straight = haversineDistanceKm(loc.lat, loc.lng, stop.lat, stop.lng);
      if (straight !== null) {
        const roadKm = straight * 1.25;
        distKm = Math.round(roadKm * 10) / 10;
        const speedKmh = isPrivate ? 50 : 28;
        const startIdx = currentIdx !== -1 ? currentIdx + 1 : 0;
        let extraBreakMin = 0;
        for (let i = startIdx; i < stopIdx; i += 1) {
          const midStop = orderedStops[i];
          if (midStop?.isBreakStop) {
            extraBreakMin += Math.max(1, Math.min(180, Math.round(Number(midStop.breakDurationMin) || 15)));
          }
        }
        const stopsBetween =
          currentIdx !== -1 && stopIdx > currentIdx ? Math.max(0, stopIdx - currentIdx - 1) : 0;
        const dwellMin = (isPrivate ? 0 : stopsBetween * 2) + extraBreakMin;
        etaMin = Math.max(1, Math.round((roadKm / speedKmh) * 60 + dwellMin));
      }
    }

    if (etaMin !== null) {
      const arrivalDate = new Date(Date.now() + etaMin * 60_000);
      const arrivalClock = formatClock12hFromDate(arrivalDate);
      const arrivalMinOfDay = arrivalDate.getHours() * 60 + arrivalDate.getMinutes();

      let badgeText = isAiEstimated ? 'AI Auto-Estimate' : 'Live ETA';
      let badgeClass = isAiEstimated ? 'badge--ai' : 'badge--success';
      if (schedMin !== null) {
        let diff = arrivalMinOfDay - schedMin;
        if (diff > 720) diff -= 1440;
        if (diff < -720) diff += 1440;
        if (Math.abs(diff) <= 3) {
          badgeText = isAiEstimated ? 'AI Est. · On time' : 'Live · On time';
          badgeClass = isAiEstimated ? 'badge--ai' : 'badge--success';
        } else if (diff > 3 && diff <= 180) {
          badgeText = isAiEstimated ? `AI Est. · ~${diff} min late` : `Live · ~${diff} min late`;
          badgeClass = isAiEstimated ? 'badge--ai' : 'badge--warning';
        } else if (diff < -3 && diff >= -180) {
          badgeText = isAiEstimated ? `AI Est. · ~${Math.abs(diff)} min early` : `Live · ~${Math.abs(diff)} min early`;
          badgeClass = isAiEstimated ? 'badge--ai' : 'badge--success';
        }
      }

      return {
        stop,
        mode: isAiEstimated ? 'ai' : 'live',
        primaryTime: arrivalClock,
        countdown: formatCountdownLabel(etaMin),
        scheduledClock,
        distanceKm: distKm,
        etaMin,
        badgeText,
        badgeClass,
        sourceNote: isAiEstimated
          ? `Estimated automatically by AI (staff GPS is off) · Updated ${formatRelativeTime(loc.lastUpdated)}`
          : `Estimated from live GPS · Updated ${formatRelativeTime(loc.lastUpdated)}`,
      };
    }

    if (stop.state === 'current') {
      return {
        stop,
        mode: isAiEstimated ? 'ai' : 'arrived',
        primaryTime: isAiEstimated ? 'Near stop (AI)' : 'Current stop',
        countdown: scheduledClock,
        scheduledClock,
        distanceKm: null,
        etaMin: 0,
        badgeText: isAiEstimated ? 'AI Est. · Current' : 'Live · Current',
        badgeClass: isAiEstimated ? 'badge--ai' : 'badge--success',
        sourceNote: isAiEstimated
          ? `AI estimate (staff GPS is off) · Updated ${formatRelativeTime(loc.lastUpdated)}`
          : `Updated ${formatRelativeTime(loc.lastUpdated)}`,
      };
    }
  }

  const fallbackNote = isStale
    ? `Timetable arrival shown — last GPS update was ${formatRelativeTime(loc.lastUpdated)}.`
    : 'Scheduled timetable arrival — live GPS signal is currently unavailable.';
  return {
    stop,
    mode: 'scheduled',
    primaryTime: scheduledClock,
    countdown: stop.state === 'current' ? 'Current stop' : 'Scheduled arrival',
    scheduledClock,
    distanceKm: null,
    etaMin: null,
    badgeText: isStale ? 'Stale GPS · Schedule' : 'Scheduled Time',
    badgeClass: isStale ? 'badge--warning' : 'badge--neutral',
    sourceNote: fallbackNote,
  };
}

export function renderMyStopArrivalCard({
  bus,
  orderedStops,
  selectedStopId,
  loc,
  compact = false,
  selectId = 'my-stop-select',
  containerId = 'my-stop-arrival-card',
}) {
  if (!orderedStops.length) return '';
  const selectedStop =
    orderedStops.find((s) => s.id === selectedStopId) || orderedStops[0];
  const estimate = computeStopArrivalEstimate(bus, selectedStop, orderedStops, loc);
  if (!estimate) return '';

  const showScheduledRef =
    (estimate.mode === 'live' || estimate.mode === 'ai') &&
    estimate.scheduledClock &&
    estimate.scheduledClock !== 'Scheduled';

  return `
    <section
      id="${escapeHtml(containerId)}"
      class="my-stop-card ${compact ? 'my-stop-card--compact' : ''} ${estimate.mode === 'live' || estimate.mode === 'arrived' ? 'is-live' : estimate.mode === 'ai' ? 'is-ai' : ''}"
      aria-label="Bus arrival time at your stop"
    >
      <div class="my-stop-card__top">
        <div class="my-stop-card__label-row">
          <span class="my-stop-card__eyebrow">
            ${icons.clock(14)}
            <span>Arrives at Your Stop</span>
          </span>
          <span class="badge ${escapeHtml(estimate.badgeClass)}">${escapeHtml(estimate.badgeText)}</span>
        </div>
        <div class="my-stop-card__picker">
          <label class="sr-only" for="${escapeHtml(selectId)}">Choose your stop</label>
          <select id="${escapeHtml(selectId)}" class="select my-stop-card__select">
            ${orderedStops
              .map(
                (st) =>
                  `<option value="${escapeHtml(st.id)}" ${st.id === selectedStop.id ? 'selected' : ''}>${escapeHtml(st.name)}${st.state === 'completed' ? ' (Passed)' : st.state === 'current' ? ' (Current)' : ''}</option>`
              )
              .join('')}
          </select>
        </div>
      </div>

      <div class="my-stop-card__body">
        <div class="my-stop-card__time-block">
          <div class="my-stop-card__time tabular">${escapeHtml(estimate.primaryTime)}</div>
          <div class="my-stop-card__countdown">${escapeHtml(estimate.countdown)}${estimate.distanceKm != null ? ` · ~${escapeHtml(estimate.distanceKm)} km away` : ''}</div>
        </div>
        <div class="my-stop-card__meta">
          <div class="my-stop-card__stop-name">${escapeHtml(selectedStop.name)}</div>
          ${showScheduledRef ? `<div class="text-xs text-muted tabular">Scheduled: ${escapeHtml(estimate.scheduledClock)}</div>` : ''}
          <div class="text-xs text-muted">${escapeHtml(estimate.sourceNote)}</div>
        </div>
      </div>
    </section>
  `;
}
