/**
 * GoRoute Passenger Portal
 * Mobile-first with selective liquid-glass navigation/overlays.
 * Includes: Lookup + QR Scanner, Focused Bus Home, Govt Route Timeline,
 * Private Destination Progress, Request Extra Time, Status & Notifications,
 * Emergency Report, Contact, and Privacy Policy.
 */
import { APP_CONFIG } from '../config.js';
import {
  bookTicketAtomic,
  computeSeatFare,
  fetchBusSeatLocks,
  fetchRequestStatus,
  fetchSeatLocksByDate,
  getBusDetailsSync,
  hydratePublicState,
  logoutPassengerSession,
  lookupBus,
  refreshLiveLocation,
  submitContactMessage,
  submitEmergencyReport,
  submitExtraTimeRequest,
} from '../api.js';
import { icons } from '../icons.js';
import {
  requestAiAutoLocation,
  shouldUseAiAutoLocate,
} from '../ai-auto-locate.js';
import {
  sendBookingCancellationEmail,
  sendBookingConfirmationEmail,
  sendContactConfirmationEmail,
  sendEmergencyAlertEmail,
  sendThankYouEmail,
  sendWelcomeEmail,
} from '../email.js';
import {
  fetchPaymentGatewayConfig,
  processRazorpayPayment,
  refundVerifiedPayment,
} from '../payments.js';
import {
  onLocationUpdate,
  subscribeBusSeatLocks,
  unsubscribeBusSeatLocks,
} from '../realtime.js';
import {
  addTrackedRequestId,
  getOrCreateDeviceId,
  getPassengerSession,
  getSavedBookings,
  getState,
  getTrackedRequestIds,
} from '../store.js';
import { renderUnifiedLoginCard } from './login.js';
import {
  hideFullscreenLoader,
  hidePaymentBusLoader,
  mountRouteMap,
  openModal,
  renderBrand,
  renderBusAnimation,
  renderBusSkeleton,
  setButtonLoading,
  setButtonSuccess,
  showAlertModal,
  showFullscreenLoader,
  showPaymentBusCrash,
  showPaymentBusLoader,
  showToast,
  triggerButtonShake,
  updatePaymentBusLoader,
} from '../ui.js';
import {
  escapeHtml,
  formatDateTime,
  formatLocationStatus,
  formatRelativeTime,
  isValidEmail,
  maskContact,
  normalizeBusNumber,
  renderStaffAvatar,
  statusBadgeClass,
  todayISO,
} from '../utils.js';

let activeMapHandle = null;
let stopLocationListener = null;
let aiAutoLocateTimer = null;
let aiPageToken = 0;

function stopAiAutoLocate() {
  aiPageToken += 1;
  if (aiAutoLocateTimer !== null) {
    clearInterval(aiAutoLocateTimer);
    aiAutoLocateTimer = null;
  }
}

function destroyMap() {
  stopAiAutoLocate();
  if (typeof stopLocationListener === 'function') {
    stopLocationListener();
    stopLocationListener = null;
  }
  if (activeMapHandle && typeof activeMapHandle.destroy === 'function') {
    activeMapHandle.destroy();
  }
  activeMapHandle = null;
}

function getManualLookupIds() {
  try {
    const raw = sessionStorage.getItem('goroute_manual_refs_v1');
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function addManualLookupId(requestId) {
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

function isOwnedByCurrentDevice(req, deviceId, trackedIds) {
  if (req.deviceId) {
    return req.deviceId === deviceId;
  }
  return trackedIds.includes(req.requestId);
}

const PERSISTENT_NAV_ID = 'passenger-bnav-persistent';
let liquidNavListenerReady = false;

function ensureLiquidNavClickGlide() {
  if (liquidNavListenerReady || typeof document === 'undefined') return;
  liquidNavListenerReady = true;
  document.addEventListener('click', (ev) => {
    const item = ev.target?.closest?.(`#${PERSISTENT_NAV_ID} .p-bnav__item[data-nav-idx]`);
    if (!item) return;
    const nav = item.closest('.p-bnav');
    if (!nav) return;
    const idx = Number(item.dataset.navIdx);
    if (!Number.isFinite(idx)) return;
    nav.classList.remove('is-no-active');
    nav.style.setProperty('--active-idx', String(idx));
    nav.querySelectorAll('.p-bnav__item').forEach((el) => {
      const active = el === item;
      el.classList.toggle('is-active', active);
      if (active) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
  });
}

export function removePersistentPassengerNav() {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(PERSISTENT_NAV_ID);
  if (existing) existing.remove();
}

function syncPersistentPassengerNav({ navMode, navSignature, navItems, activeIdx, hasMatch }) {
  if (typeof document === 'undefined') return;
  ensureLiquidNavClickGlide();

  let nav = document.getElementById(PERSISTENT_NAV_ID);
  const needsRebuild = !nav || nav.dataset.navSig !== navSignature;

  if (needsRebuild) {
    if (!nav) {
      nav = document.createElement('nav');
      nav.id = PERSISTENT_NAV_ID;
      nav.className = 'p-bnav';
      document.body.appendChild(nav);
    }
    nav.dataset.navMode = navMode;
    nav.dataset.navSig = navSignature;
    nav.setAttribute('aria-label', navMode === 'bus' ? 'Bus quick navigation' : 'Passenger quick navigation');
    nav.style.setProperty('--tab-count', String(navItems.length));
    nav.style.setProperty('--active-idx', String(activeIdx));
    nav.classList.toggle('is-no-active', !hasMatch);
    nav.innerHTML = `
      <span class="p-bnav__indicator" aria-hidden="true"></span>
      ${navItems
        .map(
          (item, idx) => `
        <a class="p-bnav__item ${item.active ? 'is-active' : ''}" data-nav-idx="${idx}" data-nav-key="${item.key}" href="${item.href}" ${item.active ? 'aria-current="page"' : ''}>
          <span class="p-bnav__icon">${item.icon}</span>
          <span class="p-bnav__label">${escapeHtml(item.label)}</span>
          <span class="p-bnav__badge" ${item.badge > 0 ? '' : 'hidden'}>${item.badge > 0 ? item.badge : ''}</span>
        </a>`
        )
        .join('')}
    `;
    return;
  }

  nav.classList.toggle('is-no-active', !hasMatch);
  nav.style.setProperty('--active-idx', String(activeIdx));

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

function renderPassengerLayout({ activeTab = '', busNumber = '', showBottomNav = false, contentHtml = '' }) {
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

  const showBusLiquidNav = Boolean(showBottomNav && encodedBus);

  if (showBusLiquidNav) {
    const navItems = [
      { key: 'home', label: 'Overview', href: `#/bus/${encodedBus}`, icon: icons.home(19), active: activeTab === 'home', badge: 0 },
      { key: 'location', label: 'Location', href: `#/bus/${encodedBus}/location`, icon: icons.mapPin(19), active: isLocationActive, badge: 0 },
      { key: 'extra-time', label: 'Extra Time', href: `#/bus/${encodedBus}/extra-time`, icon: icons.clock(19), active: activeTab === 'extra-time', badge: 0 },
      { key: 'requests', label: 'Status', href: `#/bus/${encodedBus}/requests`, icon: icons.bell(19), active: activeTab === 'requests', badge: updatedCount },
      { key: 'emergency', label: 'Emergency', href: `#/bus/${encodedBus}/emergency`, icon: icons.alert(19), active: activeTab === 'emergency', badge: 0 },
    ];
    const activeIdx = Math.max(
      0,
      navItems.findIndex((item) => item.active)
    );
    const hasMatch = navItems.some((item) => item.active);
    syncPersistentPassengerNav({
      navMode: 'bus',
      navSignature: `bus:${encodedBus}`,
      navItems,
      activeIdx,
      hasMatch,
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
            <a href="#/book" class="p-header__link ${activeTab === 'book' ? 'is-active' : ''}">Book Ticket</a>
            <a href="#/feedback" class="p-header__link ${activeTab === 'feedback' ? 'is-active' : ''}">Feedback</a>
            <a href="#/contact" class="p-header__link ${activeTab === 'contact' ? 'is-active' : ''}">Contact</a>
            <a href="#/privacy" class="p-header__link hide-xs ${activeTab === 'privacy' ? 'is-active' : ''}">Privacy</a>
          </nav>
        </div>
      </header>

      <main id="app-main" class="p-main ${showBusLiquidNav ? '' : 'p-main--no-bnav'}">
        ${contentHtml}
      </main>

      <footer class="p-footer ${showBusLiquidNav ? 'p-footer--with-bnav' : ''}">
        <div class="p-footer__inner p-footer__inner--credit">
          <span class="p-footer__credit">Developed by <strong class="p-footer__developer">Santhosh J</strong></span>
        </div>
      </footer>
    </div>
  `;
}

/* ---------- 4.1 Home / Unified Role-Based Login & Bus Lookup ---------- */
export function renderLookupPage(root, navigate) {
  destroyMap();

  root.innerHTML = renderPassengerLayout({
    activeTab: 'lookup',
    showBottomNav: false,
    contentHtml: `
      <section class="p-lookup-wrap" aria-label="Sign in or find your bus">
        <div class="p-lookup-hero">
          <div id="unified-passenger-login"></div>
        </div>

        <aside class="p-guide-card" aria-label="How to use Go Route">
          <h2 class="card__title">How it works</h2>
          <ol class="p-steps-list">
            <li>
              <span class="p-step-num">1</span>
              <span>Passengers sign in with their Ticket or Booking Number (or scan the onboard QR). Staff &amp; Admins select their role tab to sign in with Email &amp; Password or Google Sign-In.</span>
            </li>
            <li>
              <span class="p-step-num">2</span>
              <span>View assigned driver and conductor photos with verification status, live animated vertical route ordering on the Overview page, and live GPS location on the Location page.</span>
            </li>
            <li>
              <span class="p-step-num">3</span>
              <span>Submit an extra-time request or emergency report directly to the onboard bus crew when needed.</span>
            </li>
          </ol>

          <hr class="divider" />
          <div class="stack-sm text-sm">
            <div class="meta-line">
              <a href="#/contact">Contact Support</a>
              <span aria-hidden="true">·</span>
              <a href="#/privacy">Privacy Policy</a>
            </div>
          </div>
        </aside>
      </section>
    `,
  });

  renderUnifiedLoginCard({
    container: root.querySelector('#unified-passenger-login'),
    defaultRole: 'passenger',
    navigate,
    onOpenQrScanner: () => openQrScannerModal(navigate),
    onFindByBusNumber: async (raw) => {
      const bus = await lookupBus(raw);
      navigate(`#/bus/${encodeURIComponent(bus.busNumber)}`);
    },
  });
}

function openQrScannerModal(navigate) {
  let mediaStream = null;
  let scanTimer = null;

  const stopCamera = () => {
    if (scanTimer) clearInterval(scanTimer);
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
  };

  openModal({
    title: 'Scan Bus QR Code',
    bodyHtml: `
      <div class="stack-md">
        <div id="qr-viewport" class="qr-scanner-box">
          <div class="stack-sm" style="align-items:center; padding:16px; text-align:center;">
            ${icons.camera(28)}
            <p class="text-sm">Requesting camera access...</p>
          </div>
          <div class="qr-frame-guide" hidden></div>
        </div>
        <p id="qr-status-text" class="text-xs text-muted">
          Point your camera at the Go Route QR code inside the bus or at the boarding bay.
        </p>
        <div class="form-field">
          <label for="qr-manual-input" class="form-label">Or enter bus number manually</label>
          <div class="p-lookup-input-row">
            <input id="qr-manual-input" class="input mono" placeholder="e.g. TN07P8842" />
            <button type="button" id="qr-manual-go" class="btn btn--primary">Open Bus</button>
          </div>
        </div>
      </div>
    `,
    footerButtons: [
      {
        label: 'Close',
        variant: 'btn--secondary',
        onClick: () => stopCamera(),
      },
    ],
    onMount: async (backdrop, cleanup) => {
      const viewport = backdrop.querySelector('#qr-viewport');
      const statusText = backdrop.querySelector('#qr-status-text');
      const manualInput = backdrop.querySelector('#qr-manual-input');
      const manualBtn = backdrop.querySelector('#qr-manual-go');

      const observer = new MutationObserver(() => {
        if (!document.body.contains(backdrop)) {
          stopCamera();
          observer.disconnect();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });

      const goToBus = async (raw) => {
        const cleaned = normalizeBusNumber(raw.replace(/^GOROUTE:/i, ''));
        if (!cleaned) {
          showToast({ title: 'Enter a bus number', message: 'Please enter a valid bus number.', type: 'warning' });
          return;
        }
        try {
          const exists = getBusDetailsSync(cleaned) || (await lookupBus(cleaned));
          if (!exists.qrActive) {
            statusText.textContent = `QR code for ${exists.displayCode} is currently deactivated by administration.`;
            statusText.style.color = 'var(--color-danger)';
            return;
          }
          stopCamera();
          cleanup();
          navigate(`#/bus/${encodeURIComponent(exists.busNumber)}`);
        } catch {
          statusText.textContent = `No bus found matching "${cleaned}". Check the number and try again.`;
          statusText.style.color = 'var(--color-danger)';
        }
      };

      manualBtn.addEventListener('click', () => goToBus(manualInput.value));
      manualInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          goToBus(manualInput.value);
        }
      });

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        viewport.innerHTML = `<div class="stack-sm" style="padding:18px; text-align:center;">
          ${icons.camera(26)}
          <p class="text-sm font-semibold">Camera unavailable in this browser</p>
          <p class="text-xs" style="color:rgba(255,255,255,0.78);">Use manual bus-number entry below to continue.</p>
        </div>`;
        statusText.textContent = 'Camera scanning is not supported here. Enter the bus number manually below.';
        return;
      }

      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        const video = document.createElement('video');
        video.setAttribute('playsinline', 'true');
        video.muted = true;
        video.srcObject = mediaStream;
        await video.play();

        viewport.innerHTML = '';
        viewport.appendChild(video);
        const guide = document.createElement('div');
        guide.className = 'qr-frame-guide';
        viewport.appendChild(guide);

        if ('BarcodeDetector' in window) {
          const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          scanTimer = setInterval(async () => {
            try {
              const codes = await detector.detect(video);
              if (codes.length && codes[0].rawValue) {
                goToBus(codes[0].rawValue);
              }
            } catch {
              // ignore frame read errors
            }
          }, 450);
          statusText.textContent = 'Camera active. Align the Go Route QR code inside the frame.';
        } else {
          statusText.textContent =
            'Camera active. Automatic QR decoding is unavailable in this browser; please enter the printed bus number below.';
        }
      } catch {
        viewport.innerHTML = `<div class="stack-sm" style="padding:18px; text-align:center;">
          ${icons.shield(26)}
          <p class="text-sm font-semibold">Camera permission denied</p>
          <p class="text-xs" style="color:rgba(255,255,255,0.78);">No problem — type the bus number manually below.</p>
        </div>`;
        statusText.textContent = 'Camera access was declined. Use manual bus-number entry below.';
      }
    },
  });
}

/* ---------- 4.2 Focused Passenger Bus Overview Page (Crew + Vertical Route) ---------- */
function getCorridorRouteModel(currentBus) {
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

function savePreferredPassengerStop(busNumber, stopId) {
  try {
    const map = readPreferredStopMap();
    map[normalizeBusNumber(busNumber)] = String(stopId || '');
    window.localStorage.setItem(MY_STOP_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage issues
  }
}

function getDefaultPassengerStopId(busNumber, orderedStops, pSession = null) {
  if (!Array.isArray(orderedStops) || orderedStops.length === 0) return null;
  const code = normalizeBusNumber(busNumber);

  // 1. Saved manual stop preference for this bus
  const prefId = readPreferredStopMap()[code];
  if (prefId && orderedStops.some((s) => s.id === prefId)) {
    return prefId;
  }

  // 2. Booked ticket boarding stop (session or saved bookings)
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

  // 3. First upcoming stop, else current stop, else first stop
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

function computeStopArrivalEstimate(bus, stop, orderedStops, loc = bus?.location || {}) {
  if (!stop) return null;
  const stopIdx = orderedStops.findIndex((s) => s.id === stop.id);
  const currentIdx = orderedStops.findIndex((s) => s.state === 'current');
  const schedMin = parseTimeToMinutes(stop.eta);
  const scheduledClock = schedMin !== null ? formatClock12hFromMinutes(schedMin) : stop.eta || 'Scheduled';
  const isLive = loc?.status === 'live';
  const isAiEstimated = loc?.status === 'ai-estimated' || loc?.isAiEstimate === true;
  const isStale = loc?.status === 'stale';
  const isPrivate = bus?.type === 'Private';

  // Already passed stop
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

  // Live GPS or AI Auto-Estimate ETA computation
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
        const stopsBetween =
          currentIdx !== -1 && stopIdx > currentIdx ? Math.max(0, stopIdx - currentIdx - 1) : 0;
        const dwellMin = isPrivate ? 0 : stopsBetween * 2;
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

  // Fallback to honest scheduled time when GPS is unavailable/stale/disconnected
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

function renderMyStopArrivalCard({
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

export async function renderBusHomePage(root, busNumber, _navigate) {
  destroyMap();
  let bus = getBusDetailsSync(busNumber);
  if (!bus) {
    root.innerHTML = renderPassengerLayout({
      activeTab: 'home',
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

  const drawHome = (currentBus) => {
    const {
      route,
      loc,
      isPrivate,
      progress,
      pct,
      orderedStops,
      selectedInitial,
      isBusMoving,
      busMarkerIdx,
    } = getCorridorRouteModel(currentBus);

    const pSession = getPassengerSession();
    const activeTicket =
      pSession && normalizeBusNumber(pSession.busNumber) === normalizeBusNumber(currentBus.busNumber)
        ? pSession.ticketNumber
        : '';
    let myStopId = getDefaultPassengerStopId(currentBus.busNumber, orderedStops, pSession);

    const busMarkerHtml = `
      <div id="timeline-active-bus" class="timeline-bus-marker ${isBusMoving ? 'is-moving' : ''}" role="status">
        <span class="timeline-bus-marker__badge" aria-hidden="true">
          <span class="timeline-bus-marker__icon">${icons.bus(15)}</span>
        </span>
        <span style="flex:1; min-width:0;">
          <span style="display:block;">${escapeHtml(currentBus.displayCode || currentBus.busNumber)} · ${isBusMoving ? 'Moving along route' : escapeHtml(formatLocationStatus(loc.status))}</span>
          <span style="display:block; font-weight:400; opacity:0.82;">${escapeHtml(loc.currentLabel || 'Scheduled position')}</span>
        </span>
        <span class="timeline-bus-marker__pulse" aria-hidden="true"></span>
      </div>
    `;

    root.innerHTML = renderPassengerLayout({
      activeTab: 'home',
      busNumber: currentBus.busNumber,
      showBottomNav: true,
      contentHtml: `
        <section class="p-bus-header" aria-label="Selected bus overview">
          <div class="p-bus-header__top">
            <div>
              <div class="row-wrap">
                <span class="p-bus-number">${escapeHtml(currentBus.displayCode || currentBus.busNumber)}</span>
                <span class="badge p-badge-light">${escapeHtml(currentBus.type)}</span>
                <span class="badge p-badge-light">${escapeHtml(currentBus.tripStatus)}</span>
                ${activeTicket ? `<span class="badge p-badge-light mono">Ticket: ${escapeHtml(activeTicket)}</span>` : ''}
              </div>
              <div class="p-bus-route-headline mt-2">
                <span>${escapeHtml(currentBus.origin)}</span>
                ${icons.arrowRight(16)}
                <span>${escapeHtml(currentBus.destination)}</span>
              </div>
            </div>
            <div class="row-wrap">
              <a href="#/book/${encodeURIComponent(currentBus.busNumber)}" class="btn btn--primary btn--sm">
                ${icons.ticket(15)}
                <span>Book Seat</span>
              </a>
              <a href="#/" id="change-bus-btn" class="btn btn--secondary btn--sm">Switch Ticket / Bus</a>
            </div>
          </div>

          <div class="p-bus-header__meta">
            <div>
              <div class="p-bus-stat-label">Departure</div>
              <div class="p-bus-stat-value tabular">${escapeHtml(currentBus.departureTime)}</div>
            </div>
            <div>
              <div class="p-bus-stat-label">Route</div>
              <div class="p-bus-stat-value truncate">${escapeHtml(route?.name || `${currentBus.origin} – ${currentBus.destination}`)}</div>
            </div>
            <div>
              <div class="p-bus-stat-label">${isPrivate ? 'Stop Policy' : 'Stops'}</div>
              <div class="p-bus-stat-value tabular">${isPrivate ? 'Break Stop Only' : `${orderedStops.length} stops`}</div>
            </div>
          </div>
        </section>

        <div id="my-stop-arrival-host">
          ${renderMyStopArrivalCard({
            bus: currentBus,
            orderedStops,
            selectedStopId: myStopId,
            loc,
            selectId: 'home-my-stop-select',
            containerId: 'home-my-stop-card',
          })}
        </div>

        ${renderBusAnimation(currentBus)}

        <div class="p-bus-grid">
          <section class="card" aria-label="Assigned bus staff">
            <div class="card__header">
              <h2 class="card__title">Assigned Crew</h2>
              <span class="text-xs text-muted">${escapeHtml(currentBus.type)} service</span>
            </div>
            <div>
              <div class="staff-row">
                <div class="staff-row__identity">
                  ${renderStaffAvatar({
                    photoUrl: currentBus.driver?.photoUrl,
                    fullName: currentBus.driver?.fullName || 'Driver',
                    size: 48,
                  })}
                  <div>
                    <div class="staff-row__role">Driver</div>
                    <div class="staff-row__name">${escapeHtml(currentBus.driver?.fullName || 'Not assigned')}</div>
                    <div class="text-xs text-muted mt-1">
                      ${escapeHtml(maskContact(currentBus.driver?.phone))}
                    </div>
                  </div>
                </div>
                <span class="badge ${statusBadgeClass(currentBus.driver?.licenceStatus || 'Pending')}">
                  ${escapeHtml(currentBus.driver?.licenceStatus || 'Pending')}
                </span>
              </div>

              <div class="staff-row">
                <div class="staff-row__identity">
                  ${renderStaffAvatar({
                    photoUrl: currentBus.conductor?.photoUrl,
                    fullName: currentBus.conductor?.fullName || 'Conductor',
                    size: 48,
                  })}
                  <div>
                    <div class="staff-row__role">Conductor</div>
                    <div class="staff-row__name">${escapeHtml(currentBus.conductor?.fullName || 'Not assigned')}</div>
                    <div class="text-xs text-muted mt-1">
                      ${escapeHtml(maskContact(currentBus.conductor?.phone))}
                    </div>
                  </div>
                </div>
                <span class="badge ${statusBadgeClass(currentBus.conductor?.verificationStatus || 'Pending')}">
                  ${escapeHtml(currentBus.conductor?.verificationStatus || 'Pending')}
                </span>
              </div>
            </div>
            <p class="text-xs text-muted mt-4">
              Personal contact numbers and full licence identifiers are protected and not displayed publicly.
            </p>
          </section>

          <section class="card stack-md" aria-label="${isPrivate ? 'Private bus break stop and route' : 'Vertical ordered bus route'}">
            <div class="card__header" style="margin-bottom:0;">
              <div>
                <h2 class="card__title">${isPrivate ? 'Break-Time Stop & Route' : 'Vertical Route Order'}</h2>
                <span class="text-xs text-muted">${orderedStops.length} ${isPrivate ? 'corridor points (break stop only)' : 'ordered stops'}</span>
              </div>
              <a href="#/bus/${encodeURIComponent(currentBus.busNumber)}/location" class="btn btn--primary btn--sm">
                ${icons.mapPin(15)}
                <span>Live Location</span>
              </a>
            </div>

            ${
              isPrivate
                ? `<div class="private-break-card">
                    <div class="private-break-card__title">
                      <span>Break-Time Stop Only</span>
                      <span class="badge badge--private">${escapeHtml(progress?.breakTime || 'Scheduled')}</span>
                    </div>
                    <div class="text-sm font-semibold">${escapeHtml(progress?.breakLocation || 'Highway Rest Stop')}</div>
                    <div class="text-xs text-muted">
                      Scheduled ${escapeHtml(progress?.breakDurationMin || 20)} min break · Direct corridor without intermediate stops
                    </div>
                    <div class="progress-track mt-1" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
                      <div class="progress-track__fill" style="width:${pct}%"></div>
                    </div>
                  </div>`
                : ''
            }

            <div class="timeline-toolbar" style="margin-bottom:0;">
              <span class="text-xs text-muted">Click a stop to focus or scroll the route</span>
              <div class="timeline-scroll-controls">
                <button type="button" id="timeline-scroll-up" class="btn btn--secondary btn--sm" aria-label="Scroll route up">${icons.arrowUp(14)}</button>
                <button type="button" id="timeline-scroll-down" class="btn btn--primary btn--sm">${icons.arrowDown(14)}<span>Scroll Down</span></button>
                <button type="button" id="timeline-scroll-bus" class="btn btn--ghost btn--sm">${icons.locate(14)}<span>Bus</span></button>
              </div>
            </div>

            <div class="timeline-scroll" id="route-timeline-scroll">
              <div class="timeline timeline--vertical" id="stop-timeline">
                ${
                  orderedStops.length
                    ? orderedStops
                        .map((stop, idx) => {
                          const stopEst = computeStopArrivalEstimate(currentBus, stop, orderedStops, loc);
                          const isMyStop = stop.id === myStopId;
                          const etaLabel = stopEst
                            ? stopEst.mode === 'live'
                              ? `${stopEst.primaryTime} · ${stopEst.countdown}`
                              : stopEst.mode === 'arrived'
                                ? 'At stop'
                                : stopEst.scheduledClock
                            : stop.eta || 'Scheduled';
                          const itemHtml = `
                            <button
                              type="button"
                              class="timeline-item ${stop.state === 'completed' ? 'is-completed' : ''} ${stop.state === 'current' ? 'is-current' : ''} ${stop.id === selectedInitial ? 'is-selected' : ''} ${isMyStop ? 'is-my-stop' : ''}"
                              data-stop-btn="${escapeHtml(stop.id)}"
                            >
                              <span class="timeline-item__rail" aria-hidden="true">
                                <span class="timeline-item__node"></span>
                              </span>
                              <span>
                                <span class="timeline-item__name">
                                  ${escapeHtml(stop.name)}
                                  ${isMyStop ? '<span class="timeline-my-stop-tag">Your Stop</span>' : ''}
                                </span>
                                <span class="timeline-item__sub">
                                  ${escapeHtml(
                                    stop.subLabel ||
                                      (stop.state === 'completed'
                                        ? 'Completed'
                                        : stop.state === 'current'
                                          ? 'Current stop'
                                          : 'Upcoming')
                                  )}
                                  ${stop.distanceKm != null ? ` · ${stop.distanceKm} km` : ''}
                                </span>
                              </span>
                              <span class="timeline-item__eta tabular">
                                ${escapeHtml(etaLabel)}
                              </span>
                            </button>`;
                          return idx === busMarkerIdx ? `${itemHtml}${busMarkerHtml}` : itemHtml;
                        })
                        .join('')
                    : `<div class="empty-state"><p class="empty-state__desc">No stops have been configured for this route yet.</p></div>`
                }
              </div>
            </div>
          </section>
        </div>
      `,
    });

    root.querySelector('#change-bus-btn')?.addEventListener('click', () => {
      logoutPassengerSession();
    });

    const scrollBox = root.querySelector('#route-timeline-scroll');
    const setSelectedStopUI = (stopId) => {
      root.querySelectorAll('[data-stop-btn]').forEach((b) => {
        b.classList.toggle('is-selected', b.dataset.stopBtn === stopId);
      });
    };

    const stepStopSelection = (direction) => {
      const btns = Array.from(root.querySelectorAll('[data-stop-btn]'));
      if (!btns.length) return;
      const currentIdx = btns.findIndex((b) => b.classList.contains('is-selected'));
      const nextIdx =
        currentIdx === -1
          ? direction > 0
            ? 0
            : btns.length - 1
          : (currentIdx + direction + btns.length) % btns.length;
      const targetBtn = btns[nextIdx];
      const id = targetBtn?.dataset?.stopBtn;
      if (!id) return;
      setSelectedStopUI(id);
      targetBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };

    root.querySelector('#timeline-scroll-down')?.addEventListener('click', () => {
      if (scrollBox && scrollBox.scrollHeight > scrollBox.clientHeight + 8) {
        const atBottom = scrollBox.scrollTop + scrollBox.clientHeight >= scrollBox.scrollHeight - 8;
        if (atBottom) {
          scrollBox.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          scrollBox.scrollBy({ top: 180, behavior: 'smooth' });
        }
      } else {
        stepStopSelection(1);
      }
    });

    root.querySelector('#timeline-scroll-up')?.addEventListener('click', () => {
      if (scrollBox && scrollBox.scrollHeight > scrollBox.clientHeight + 8) {
        if (scrollBox.scrollTop <= 8) {
          scrollBox.scrollTo({ top: scrollBox.scrollHeight, behavior: 'smooth' });
        } else {
          scrollBox.scrollBy({ top: -180, behavior: 'smooth' });
        }
      } else {
        stepStopSelection(-1);
      }
    });

    root.querySelector('#timeline-scroll-bus')?.addEventListener('click', () => {
      root.querySelector('#timeline-active-bus')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    const syncMyStopUI = (nextStopId, latestLoc = loc) => {
      myStopId = nextStopId;
      savePreferredPassengerStop(currentBus.busNumber, myStopId);
      const host = root.querySelector('#my-stop-arrival-host');
      if (host) {
        host.innerHTML = renderMyStopArrivalCard({
          bus: currentBus,
          orderedStops,
          selectedStopId: myStopId,
          loc: latestLoc,
          selectId: 'home-my-stop-select',
          containerId: 'home-my-stop-card',
        });
        host.querySelector('#home-my-stop-select')?.addEventListener('change', (ev) => {
          syncMyStopUI(ev.target.value, getBusDetailsSync(currentBus.busNumber)?.location || latestLoc);
        });
      }
      root.querySelectorAll('[data-stop-btn]').forEach((b) => {
        const isMine = b.dataset.stopBtn === myStopId;
        b.classList.toggle('is-my-stop', isMine);
        const nameEl = b.querySelector('.timeline-item__name');
        if (nameEl) {
          const existingTag = nameEl.querySelector('.timeline-my-stop-tag');
          if (isMine && !existingTag) {
            const tag = document.createElement('span');
            tag.className = 'timeline-my-stop-tag';
            tag.textContent = 'Your Stop';
            nameEl.appendChild(tag);
          } else if (!isMine && existingTag) {
            existingTag.remove();
          }
        }
      });
    };

    root.querySelector('#home-my-stop-select')?.addEventListener('change', (ev) => {
      syncMyStopUI(ev.target.value, getBusDetailsSync(currentBus.busNumber)?.location || loc);
    });

    root.querySelectorAll('[data-stop-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setSelectedStopUI(btn.dataset.stopBtn);
        syncMyStopUI(btn.dataset.stopBtn, getBusDetailsSync(currentBus.busNumber)?.location || loc);
      });
    });

    return { syncMyStopUI };
  };

  const homeHandles = drawHome(bus);
  let activeHomeAiLoc = null;
  const currentHomeToken = aiPageToken;

  const applyHomeAiEstimate = (aiLoc) => {
    if (!aiLoc || currentHomeToken !== aiPageToken) return;
    activeHomeAiLoc = aiLoc;
    const busMarker = root.querySelector('#timeline-active-bus');
    if (busMarker) {
      busMarker.classList.add('is-moving', 'is-ai');
      const spans = busMarker.querySelectorAll('span > span');
      if (spans.length >= 2) {
        spans[0].textContent = `${bus.displayCode || bus.busNumber} · AI Auto-Estimate`;
        spans[1].textContent = aiLoc.currentLabel || 'Estimated position (staff GPS off)';
      }
    }
    const currentStopSel = root.querySelector('#home-my-stop-select')?.value;
    if (currentStopSel && homeHandles?.syncMyStopUI) {
      homeHandles.syncMyStopUI(currentStopSel, aiLoc);
    }
  };

  if (shouldUseAiAutoLocate(bus.location) && bus.route?.stops?.length) {
    requestAiAutoLocation(bus)
      .then((aiLoc) => {
        const latest = getBusDetailsSync(bus.busNumber);
        if (latest && !shouldUseAiAutoLocate(latest.location)) return;
        applyHomeAiEstimate(aiLoc);
      })
      .catch(() => {
        // Keep honest scheduled timetable when AI agent is unconfigured or offline
      });
  }

  stopLocationListener = onLocationUpdate((payload) => {
    if (normalizeBusNumber(payload?.busNumber) !== normalizeBusNumber(bus.busNumber)) return;
    const latest = getBusDetailsSync(bus.busNumber);
    if (!latest) return;
    const realLive = payload.location && !shouldUseAiAutoLocate(payload.location);
    const busMarker = root.querySelector('#timeline-active-bus');
    if (busMarker && payload.location) {
      const moving = Boolean(latest.active && (payload.location.status === 'live' || payload.location.status === 'stale'));
      busMarker.classList.toggle('is-moving', moving);
      if (realLive) busMarker.classList.remove('is-ai');
    }
    if (realLive) {
      activeHomeAiLoc = null;
    }
    if (payload.location && homeHandles?.syncMyStopUI) {
      const currentStopSel = root.querySelector('#home-my-stop-select')?.value;
      if (currentStopSel) {
        homeHandles.syncMyStopUI(currentStopSel, realLive ? payload.location : activeHomeAiLoc || payload.location);
      }
    }
  });
}

/* ---------- 4.4 Live Location & Interactive Map Page (Private = Break-Time Stop Only) ---------- */
function buildPrivateBreakCorridorStops(bus, route, progress, pct) {
  const rawStops = route?.stops || [];
  const originCoord = rawStops[0] || {};
  const destCoord = rawStops[rawStops.length - 1] || {};
  const breakName = progress?.breakLocation || 'Highway Rest Stop';
  const breakMatch =
    rawStops.find((s) => s.name.toLowerCase().includes(breakName.toLowerCase().split(' ')[0])) ||
    (rawStops.length > 2 ? rawStops[Math.floor(rawStops.length / 2)] : null);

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
      subLabel: `Break Time Stop Only · ${progress?.breakDurationMin || 20} min break`,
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

function formatFeedLabel(label) {
  const clean = String(label || '').trim();
  if (!clean) return 'Location feed unavailable';
  if (/^Live GPS\s*\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)$/i.test(clean)) {
    return 'Live GPS signal active';
  }
  return clean;
}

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
              ? `<div class="private-break-card">
                  <div class="private-break-card__title">
                    <span>Break-Time Stop Only</span>
                    <span class="badge badge--private">${escapeHtml(progress?.breakTime || 'Scheduled')}</span>
                  </div>
                  <div class="kv-list">
                    <div>
                      <div class="kv-item__label">Break Location</div>
                      <div class="kv-item__value">${escapeHtml(progress?.breakLocation || 'Not scheduled')}</div>
                    </div>
                    <div>
                      <div class="kv-item__label">Destination ETA</div>
                      <div class="kv-item__value tabular">${escapeHtml(progress?.eta || 'Unavailable')}</div>
                    </div>
                  </div>
                  <div class="progress-track mt-1" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
                    <div class="progress-track__fill" style="width:${pct}%"></div>
                  </div>
                </div>`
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
                          ${escapeHtml(st.name)}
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
        if (activeMapHandle) activeMapHandle.highlightStop(picked);
        syncRouteMyStop(picked, getBusDetailsSync(bus.busNumber)?.location || latestLoc);
      });
    }
  };

  root.querySelector('#route-my-stop-select')?.addEventListener('change', (ev) => {
    const picked = ev.target.value;
    setSelectedStopUI(picked);
    if (activeMapHandle) activeMapHandle.highlightStop(picked);
    syncRouteMyStop(picked, getBusDetailsSync(bus.busNumber)?.location || loc);
  });

  activeMapHandle = mountRouteMap(canvas, {
    bus,
    route: mapRoute,
    selectedStopId: myStopId || selectedInitial,
    onSelectStop: (id) => {
      setSelectedStopUI(id);
      syncRouteMyStop(id, getBusDetailsSync(bus.busNumber)?.location || loc);
    },
  });

  let activeRouteAiLoc = null;
  const currentRouteToken = aiPageToken;

  const getEffectiveRouteLoc = () => {
    const realLoc = getBusDetailsSync(bus.busNumber)?.location || loc;
    if (!shouldUseAiAutoLocate(realLoc)) return realLoc;
    return activeRouteAiLoc || realLoc;
  };

  const applyRouteAiEstimate = (aiLoc) => {
    if (!aiLoc || currentRouteToken !== aiPageToken) return;
    activeRouteAiLoc = aiLoc;

    if (activeMapHandle && typeof activeMapHandle.updateBusLocation === 'function') {
      activeMapHandle.updateBusLocation(aiLoc, bus);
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
    if (currentRouteToken !== aiPageToken) return;
    const aiBtn = root.querySelector('#route-ai-refresh-btn');
    if (forceRefresh && aiBtn) setButtonLoading(aiBtn, true, 'Estimating...');
    try {
      const aiLoc = await requestAiAutoLocation(latestBus, { forceRefresh });
      const stillNeedsAi = shouldUseAiAutoLocate((getBusDetailsSync(bus.busNumber) || latestBus).location);
      if (stillNeedsAi && currentRouteToken === aiPageToken) {
        applyRouteAiEstimate(aiLoc);
      }
    } catch (err) {
      if (currentRouteToken !== aiPageToken) return;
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
    aiAutoLocateTimer = setInterval(() => {
      const latestBus = getBusDetailsSync(bus.busNumber) || bus;
      if (shouldUseAiAutoLocate(latestBus.location)) {
        runRouteAiAutoLocate({ forceRefresh: false });
      } else {
        stopAiAutoLocate();
      }
    }, 60_000);
  }

  stopLocationListener = onLocationUpdate((payload) => {
    if (normalizeBusNumber(payload?.busNumber) !== normalizeBusNumber(bus.busNumber)) return;
    const nextLoc = payload.location;
    if (!nextLoc) return;

    const realLive = !shouldUseAiAutoLocate(nextLoc);
    if (realLive) {
      // Real staff GPS came online — yield cleanly to hardware GPS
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
    if (activeMapHandle && typeof activeMapHandle.updateBusLocation === 'function') {
      activeMapHandle.updateBusLocation(displayLoc, bus);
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
  });

  root.querySelectorAll('[data-stop-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.stopBtn;
      setSelectedStopUI(id);
      syncRouteMyStop(id, getBusDetailsSync(bus.busNumber)?.location || loc);
      if (activeMapHandle) activeMapHandle.highlightStop(id);
    });
  });

  root.querySelector('#map-zoom-in')?.addEventListener('click', () => activeMapHandle?.zoomIn?.());
  root.querySelector('#map-recenter')?.addEventListener('click', () => activeMapHandle?.recenter?.());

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

/* ---------- 4.6 Request Extra Time ---------- */
export function renderExtraTimePage(root, busNumber) {
  destroyMap();
  const bus = getBusDetailsSync(busNumber);
  if (!bus) {
    renderBusNotFound(root, busNumber);
    return;
  }

  let submittedResult = null;
  let isSubmitting = false;

  const getLockedTicketRef = () => {
    const pSession = getPassengerSession();
    return pSession?.busNumber &&
      normalizeBusNumber(pSession.busNumber) === normalizeBusNumber(bus.busNumber)
      ? String(pSession.ticketNumber || '').trim()
      : '';
  };

  const draw = () => {
    const lockedTicketRef = getLockedTicketRef();
    root.innerHTML = renderPassengerLayout({
      activeTab: 'extra-time',
      busNumber: bus.busNumber,
      showBottomNav: true,
      contentHtml: `
        <div class="stack-md" style="max-width:720px; margin:0 auto;">
          <div>
            <h1 style="font-size:var(--text-xl); color:var(--color-navy);">Need a little more time?</h1>
            <p class="text-sm text-muted mt-1">
              Submit a short notice to the assigned bus staff. All requests are reviewed by the crew; boarding times are never guaranteed to be extended.
            </p>
          </div>

          <section class="card card--compact" aria-label="Active trip summary">
            <div class="kv-list">
              <div>
                <div class="kv-item__label">Selected Bus</div>
                <div class="kv-item__value mono">${escapeHtml(bus.displayCode || bus.busNumber)} (${escapeHtml(bus.type)})</div>
              </div>
              <div>
                <div class="kv-item__label">Active Trip</div>
                <div class="kv-item__value">${escapeHtml(bus.origin)} to ${escapeHtml(bus.destination)} · Dep ${escapeHtml(bus.departureTime)}</div>
              </div>
            </div>
          </section>

          ${
            submittedResult
              ? `<section class="card stack-md" aria-live="polite">
                  <div class="alert alert--info">
                    ${icons.info(18)}
                    <span>Your request has been sent to the bus staff. Please follow the staff's instructions and the scheduled departure time.</span>
                  </div>

                  <div class="ref-pair">
                    <div>
                      <div class="ref-pair__label">Request Reference ID</div>
                      <div class="ref-pair__val">${escapeHtml(submittedResult.requestId)}</div>
                    </div>
                    <div>
                      <div class="ref-pair__label">Passenger / Ticket Reference ID</div>
                      <div class="ref-pair__val">${escapeHtml(submittedResult.passengerRef)}</div>
                    </div>
                  </div>

                  <div class="row-between">
                    <span class="text-sm text-muted">Current Status</span>
                    <span class="badge ${statusBadgeClass(submittedResult.status)}">${escapeHtml(submittedResult.status)}</span>
                  </div>

                  <div class="row-wrap">
                    <a href="#/bus/${encodeURIComponent(bus.busNumber)}/requests" class="btn btn--primary">Track Request Status</a>
                    <button type="button" id="new-request-btn" class="btn btn--secondary">Submit Another Request</button>
                  </div>
                </section>`
              : `<form id="extra-time-form" class="card stack-md" novalidate>
                  <div class="form-grid">
                    <div class="form-field">
                      <label for="et-name" class="form-label">Passenger name<span class="form-label__req">*</span></label>
                      <input id="et-name" name="passengerName" class="input" required placeholder="Enter full name" />
                      <span class="form-error" data-err="passengerName" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="et-ref" class="form-label">Ticket / reference number<span class="form-label__req">*</span></label>
                      <input id="et-ref" name="passengerRef" class="input mono" required readonly aria-readonly="true" value="${escapeHtml(lockedTicketRef)}" placeholder="Sign in with your ticket number" />
                      <span class="form-hint">${
                        lockedTicketRef
                          ? 'Locked from your signed-in ticket session (same as bus number).'
                          : 'Required and locked from your ticket session. <a href="#/">Sign in with your ticket number</a> to continue.'
                      }</span>
                      <span class="form-error" data-err="passengerRef" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="et-bus" class="form-label">Bus number<span class="form-label__req">*</span></label>
                      <input id="et-bus" name="busNumber" class="input mono" value="${escapeHtml(bus.busNumber)}" readonly aria-readonly="true" required />
                    </div>

                    <div class="form-field">
                      <label for="et-minutes" class="form-label">Additional minutes requested<span class="form-label__req">*</span></label>
                      <select id="et-minutes" name="minutesRequested" class="select">
                        <option value="2">2 minutes</option>
                        <option value="3">3 minutes</option>
                        <option value="5" selected>5 minutes</option>
                        <option value="8">8 minutes</option>
                        <option value="10">10 minutes</option>
                      </select>
                    </div>

                    <div class="form-field form-field--full">
                      <label for="et-reason" class="form-label">Reason for requesting additional time<span class="form-label__req">*</span></label>
                      <textarea id="et-reason" name="reason" class="textarea" required placeholder="Briefly explain why you need extra time to reach the bus..."></textarea>
                      <span class="form-error" data-err="reason" hidden></span>
                    </div>
                  </div>

                  <label class="checkbox-row" for="et-confirm">
                    <input id="et-confirm" type="checkbox" />
                    <span>I confirm that the information provided is correct and understand that my request must be reviewed by the bus staff.</span>
                  </label>

                  <div class="row-between" style="flex-wrap:wrap;">
                    <span class="text-xs text-muted">Submission does not guarantee the bus will wait.</span>
                    <button type="submit" id="et-submit-btn" class="btn btn--primary btn--lg btn--load-check">Send Request</button>
                  </div>
                </form>`
          }
        </div>
      `,
    });

    if (submittedResult) {
      root.querySelector('#new-request-btn').addEventListener('click', () => {
        submittedResult = null;
        draw();
      });
      return;
    }

    const form = root.querySelector('#extra-time-form');
    const confirmBox = root.querySelector('#et-confirm');
    const submitBtn = root.querySelector('#et-submit-btn');

    const setFieldError = (name, msg) => {
      const err = form.querySelector(`[data-err="${name}"]`);
      const field = form.querySelector(`[name="${name}"]`);
      if (err) {
        err.textContent = msg;
        err.hidden = !msg;
      }
      if (field) field.classList.toggle('is-invalid', Boolean(msg));
    };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isSubmitting) return;

      // Mandatory confirmation checkbox check — preserves entered values!
      if (!confirmBox.checked) {
        showAlertModal({
          title: 'Confirmation Required',
          message:
            'Please check the confirmation box stating that your information is correct and that your request must be reviewed by the bus staff before submitting.',
          buttonLabel: 'Review Form',
        });
        return;
      }

      const lockedTicketRef = getLockedTicketRef();
      const data = {
        passengerName: form.passengerName.value.trim(),
        passengerRef: lockedTicketRef,
        busNumber: bus.busNumber,
        tripCode: bus.activeTripCode,
        minutesRequested: form.minutesRequested.value,
        reason: form.reason.value.trim(),
      };

      let valid = true;
      setFieldError('passengerName', '');
      setFieldError('passengerRef', '');
      setFieldError('reason', '');

      if (data.passengerName.length < 2) {
        setFieldError('passengerName', 'Please enter your name.');
        valid = false;
      }
      if (data.passengerRef.length < 4) {
        setFieldError('passengerRef', 'A locked ticket / booking reference is required. Sign in with your ticket number first.');
        valid = false;
      }
      if (data.reason.length < 8) {
        setFieldError('reason', 'Please provide a brief reason (at least 8 characters).');
        valid = false;
      }
      if (!valid) return;

      isSubmitting = true;
      setButtonLoading(submitBtn, true, 'Sending request...');
      try {
        submittedResult = await submitExtraTimeRequest(data);
        setButtonSuccess(submitBtn, 'Request Sent');
        showToast({
          title: 'Request sent',
          message: `Request Reference: ${submittedResult.requestId}`,
          type: 'success',
        });
        await new Promise((resolve) => window.setTimeout(resolve, 900));
        draw();
      } catch (err) {
        showToast({ title: 'Submission failed', message: err.message, type: 'danger' });
        setButtonLoading(submitBtn, false);
      } finally {
        isSubmitting = false;
      }
    });
  };

  draw();
}

/* ---------- 4.7 Request Status & Notifications (Current Passenger Only) ---------- */
export function renderRequestStatusPage(root, busNumber) {
  destroyMap();
  const bus = getBusDetailsSync(busNumber);
  if (!bus) {
    renderBusNotFound(root, busNumber);
    return;
  }

  let lookupError = '';

  const draw = () => {
    const s = getState();
    const deviceId = getOrCreateDeviceId();
    const trackedIds = getTrackedRequestIds();
    const manualIds = getManualLookupIds();
    // Isolate requests per device so different devices on the same bus number are separate users
    const requests = s.extraTimeRequests.filter(
      (r) =>
        (isOwnedByCurrentDevice(r, deviceId, trackedIds) || manualIds.includes(r.requestId)) &&
        normalizeBusNumber(r.busNumber) === normalizeBusNumber(bus.busNumber)
    );

    root.innerHTML = renderPassengerLayout({
      activeTab: 'requests',
      busNumber: bus.busNumber,
      showBottomNav: true,
      contentHtml: `
        <div class="stack-md" style="max-width:780px; margin:0 auto;">
          <div class="row-between" style="flex-wrap:wrap;">
            <div>
              <h1 style="font-size:var(--text-xl); color:var(--color-navy);">Your Request Status &amp; Updates</h1>
              <p class="text-sm text-muted mt-1">
                Only your own requests for ${escapeHtml(bus.displayCode || bus.busNumber)} are shown here for passenger privacy.
              </p>
            </div>
            <a href="#/bus/${encodeURIComponent(bus.busNumber)}/extra-time" class="btn btn--primary btn--sm">
              ${icons.plus(15)}
              <span>New Request</span>
            </a>
          </div>

          <form id="req-ref-lookup-form" class="card card--compact stack-sm" novalidate>
            <label for="req-ref-lookup-input" class="form-label">Check a specific request by Request Reference ID</label>
            <div class="p-lookup-input-row">
              <input id="req-ref-lookup-input" name="requestId" class="input mono" placeholder="e.g. REQ-261224-A14B" autocomplete="off" />
              <button type="submit" class="btn btn--secondary">Track Request</button>
            </div>
            ${lookupError ? `<p class="form-error" role="alert">${escapeHtml(lookupError)}</p>` : ''}
          </form>

          ${
            requests.length
              ? requests
                  .map((req) => {
                    const decisionBanner =
                      req.status === 'Approved'
                        ? `<div class="alert alert--success">${icons.checkCircle(17)}<span>Your extra-time request has been approved by the bus staff.</span></div>`
                        : req.status === 'Declined'
                          ? `<div class="alert alert--danger">${icons.xCircle(17)}<span>Your extra-time request has been declined. Please follow the bus staff's instructions.</span></div>`
                          : '';
                    return `
                      <article class="card stack-sm">
                        <div class="row-between" style="flex-wrap:wrap;">
                          <div>
                            <strong style="font-size:var(--text-base);">${escapeHtml(req.passengerName)}</strong>
                            <span class="text-xs text-muted"> · +${escapeHtml(req.minutesRequested)} min requested</span>
                          </div>
                          <span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span>
                        </div>

                        ${decisionBanner}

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

                        <div class="kv-list text-sm">
                          <div>
                            <div class="kv-item__label">Reason</div>
                            <div class="kv-item__value">${escapeHtml(req.reason)}</div>
                          </div>
                          <div>
                            <div class="kv-item__label">Verification Status</div>
                            <div class="kv-item__value">
                              <span class="badge ${statusBadgeClass(req.verificationStatus)}">${escapeHtml(req.verificationStatus || 'Pending')}</span>
                            </div>
                          </div>
                          <div>
                            <div class="kv-item__label">Decision Time</div>
                            <div class="kv-item__value tabular">${escapeHtml(req.decidedAt ? formatDateTime(req.decidedAt) : 'Awaiting staff review')}</div>
                          </div>
                          ${
                            req.staffNote
                              ? `<div>
                                  <div class="kv-item__label">Staff Response</div>
                                  <div class="kv-item__value">${escapeHtml(req.staffNote)}</div>
                                </div>`
                              : ''
                          }
                        </div>

                        <div class="status-timeline" aria-label="Request status history">
                          ${(req.history || [{ status: req.status, time: req.submittedAt, note: 'Request recorded.' }])
                            .map(
                              (h) => `
                              <div class="status-step ${h.status === 'Approved' || h.status === 'Handled' ? 'is-done' : h.status === 'Declined' ? 'is-declined' : 'is-active'}">
                                <span class="status-step__dot" aria-hidden="true"></span>
                                <div>
                                  <strong>${escapeHtml(h.status)}</strong>
                                  <span class="text-muted tabular"> · ${escapeHtml(formatDateTime(h.time))}</span>
                                  <div class="text-muted">${escapeHtml(h.note)}</div>
                                </div>
                              </div>`
                            )
                            .join('')}
                        </div>
                      </article>
                    `;
                  })
                  .join('')
              : `<div class="card empty-state">
                  <span class="empty-state__icon">${icons.clock(20)}</span>
                  <p class="empty-state__title">No requests from this device yet</p>
                  <p class="empty-state__desc">For privacy, only requests you submit on this device or look up using your Request Reference ID appear here.</p>
                  <a href="#/bus/${encodeURIComponent(bus.busNumber)}/extra-time" class="btn btn--primary">Request Extra Time</a>
                </div>`
          }
        </div>
      `,
    });

    root.querySelector('#req-ref-lookup-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      lookupError = '';
      const id = e.currentTarget.requestId.value.trim().toUpperCase();
      if (!id) {
        lookupError = 'Enter your Request Reference ID to track it.';
        draw();
        return;
      }
      let match = getState().extraTimeRequests.find(
        (r) =>
          String(r.requestId).toUpperCase() === id &&
          normalizeBusNumber(r.busNumber) === normalizeBusNumber(bus.busNumber)
      );
      if (!match) {
        try {
          const fetched = await fetchRequestStatus(id);
          if (fetched && normalizeBusNumber(fetched.busNumber) === normalizeBusNumber(bus.busNumber)) {
            match = fetched;
          }
        } catch {
          // ignore not-found lookup error and display inline message below
        }
      }
      if (!match) {
        lookupError = `No request found with ID "${id}" on bus ${bus.displayCode || bus.busNumber}.`;
        draw();
        return;
      }
      addManualLookupId(match.requestId);
      if (!match.deviceId || match.deviceId === getOrCreateDeviceId()) {
        addTrackedRequestId(match.requestId);
      }
      showToast({ title: 'Request added', message: `Now tracking ${match.requestId}.`, type: 'success' });
      draw();
    });
  };

  draw();
}

/* ---------- 5. Emergency Report ---------- */
export function renderEmergencyPage(root, busNumber) {
  destroyMap();
  const bus = getBusDetailsSync(busNumber);
  if (!bus) {
    renderBusNotFound(root, busNumber);
    return;
  }

  let submitted = null;

  const getLockedTicketRef = () => {
    const pSession = getPassengerSession();
    return pSession?.busNumber &&
      normalizeBusNumber(pSession.busNumber) === normalizeBusNumber(bus.busNumber)
      ? String(pSession.ticketNumber || '').trim()
      : '';
  };

  const draw = () => {
    const lockedTicketRef = getLockedTicketRef();
    root.innerHTML = renderPassengerLayout({
      activeTab: 'emergency',
      busNumber: bus.busNumber,
      showBottomNav: true,
      contentHtml: `
        <div class="stack-md" style="max-width:720px; margin:0 auto;">
          <section class="emergency-banner" role="region" aria-label="Emergency guidance">
            ${icons.alert(20)}
            <div>
              <h1 style="font-size:var(--text-lg); font-weight:700;">Emergency Report</h1>
              <p class="text-sm mt-1">
                Send an urgent issue report directly to the assigned bus staff. This portal does not automatically contact police, ambulance, or fire services.
              </p>
            </div>
          </section>

          ${
            submitted
              ? `<section class="card stack-md" aria-live="polite">
                  <div class="alert alert--danger">
                    ${icons.info(18)}
                    <span>Your report has been received by bus staff. If you are in immediate danger, use the appropriate local emergency service.</span>
                  </div>
                  <div class="ref-pair">
                    <div>
                      <div class="ref-pair__label">Report Reference ID</div>
                      <div class="ref-pair__val">${escapeHtml(submitted.requestId)}</div>
                    </div>
                    <div>
                      <div class="ref-pair__label">Bus Number</div>
                      <div class="ref-pair__val">${escapeHtml(submitted.busNumber)}</div>
                    </div>
                  </div>
                  <div class="row-wrap">
                    <a href="#/bus/${encodeURIComponent(bus.busNumber)}" class="btn btn--secondary">Back to Bus Overview</a>
                    <button type="button" id="emg-another-btn" class="btn btn--danger-outline">Submit Another Report</button>
                  </div>
                </section>`
              : `<form id="emergency-form" class="card stack-md" novalidate>
                  <div class="form-grid">
                    <div class="form-field">
                      <label for="emg-cat" class="form-label">Emergency category<span class="form-label__req">*</span></label>
                      <select id="emg-cat" name="category" class="select" required>
                        <option value="">Select category...</option>
                        <option value="Medical Assistance">Medical Assistance</option>
                        <option value="Safety Concern">Safety Concern</option>
                        <option value="Mechanical / Breakdown">Mechanical / Breakdown</option>
                        <option value="Lost Vulnerable Passenger">Lost Vulnerable Passenger</option>
                        <option value="Other Urgent Issue">Other Urgent Issue</option>
                      </select>
                      <span class="form-error" data-err="category" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="emg-bus" class="form-label">Bus number<span class="form-label__req">*</span></label>
                      <input id="emg-bus" class="input mono" value="${escapeHtml(bus.busNumber)}" readonly aria-readonly="true" required />
                    </div>

                    <div class="form-field">
                      <label for="emg-name" class="form-label">Passenger name<span class="form-label__req">*</span></label>
                      <input id="emg-name" name="passengerName" class="input" required placeholder="Enter your full name" />
                      <span class="form-error" data-err="passengerName" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="emg-ref" class="form-label">Ticket / reference number<span class="form-label__req">*</span></label>
                      <input id="emg-ref" name="passengerRef" class="input mono" required readonly aria-readonly="true" value="${escapeHtml(lockedTicketRef)}" placeholder="Sign in with your ticket number" />
                      <span class="form-hint">${
                        lockedTicketRef
                          ? 'Locked from your signed-in ticket session (same as bus number).'
                          : 'Required and locked from your ticket session. <a href="#/">Sign in with your ticket number</a> to continue.'
                      }</span>
                      <span class="form-error" data-err="passengerRef" hidden></span>
                    </div>

                    <div class="form-field form-field--full">
                      <label for="emg-desc" class="form-label">Short description<span class="form-label__req">*</span></label>
                      <textarea id="emg-desc" name="description" class="textarea" required placeholder="Describe what happened and where on the bus assistance is needed..."></textarea>
                      <span class="form-error" data-err="description" hidden></span>
                    </div>
                  </div>

                  <label class="checkbox-row" for="emg-confirm">
                    <input id="emg-confirm" type="checkbox" />
                    <span>I confirm this report is for bus <strong>${escapeHtml(bus.displayCode || bus.busNumber)}</strong> (${escapeHtml(bus.origin)} to ${escapeHtml(bus.destination)}).</span>
                  </label>

                  <div class="row-between" style="flex-wrap:wrap;">
                    <a href="#/bus/${encodeURIComponent(bus.busNumber)}" class="btn btn--secondary">Cancel</a>
                    <button type="submit" id="emg-submit-btn" class="btn btn--danger btn--lg btn--load-check">Submit Emergency Report</button>
                  </div>
                </form>`
          }
        </div>
      `,
    });

    if (submitted) {
      root.querySelector('#emg-another-btn').addEventListener('click', () => {
        submitted = null;
        draw();
      });
      return;
    }

    const form = root.querySelector('#emergency-form');
    const confirmBox = root.querySelector('#emg-confirm');
    const submitBtn = root.querySelector('#emg-submit-btn');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!confirmBox.checked) {
        showAlertModal({
          title: 'Confirm Bus Information',
          message: `Please confirm that this emergency report applies to bus ${bus.displayCode || bus.busNumber} before submitting.`,
        });
        return;
      }

      const category = form.category.value;
      const passengerName = form.passengerName.value.trim();
      const description = form.description.value.trim();
      const passengerRef = getLockedTicketRef();

      let valid = true;
      ['category', 'passengerName', 'passengerRef', 'description'].forEach((k) => {
        const el = form.querySelector(`[data-err="${k}"]`);
        if (el) el.hidden = true;
      });

      if (!category) {
        const el = form.querySelector('[data-err="category"]');
        el.textContent = 'Please select an emergency category.';
        el.hidden = false;
        valid = false;
      }
      if (!passengerName) {
        const el = form.querySelector('[data-err="passengerName"]');
        el.textContent = 'Enter your full name.';
        el.hidden = false;
        valid = false;
      }
      if (passengerRef.length < 4) {
        const el = form.querySelector('[data-err="passengerRef"]');
        el.textContent = 'A locked ticket / booking reference is required. Sign in with your ticket number first.';
        el.hidden = false;
        valid = false;
      }
      if (description.length < 10) {
        const el = form.querySelector('[data-err="description"]');
        el.textContent = 'Please describe the issue (at least 10 characters).';
        el.hidden = false;
        valid = false;
      }
      if (!valid) return;

      setButtonLoading(submitBtn, true, 'Submitting...');
      try {
        submitted = await submitEmergencyReport({
          busNumber: bus.busNumber,
          category,
          passengerName,
          passengerRef,
          description,
        });
        void sendEmergencyAlertEmail(submitted);
        setButtonSuccess(submitBtn, 'Report Sent');
        showToast({
          title: 'Emergency report recorded',
          message: `Reference: ${submitted.requestId}`,
          type: 'warning',
        });
        await new Promise((resolve) => window.setTimeout(resolve, 900));
        draw();
      } catch (err) {
        showToast({ title: 'Could not submit report', message: err.message, type: 'danger' });
        setButtonLoading(submitBtn, false);
      }
    });
  };

  draw();
}

/* ---------- 6. Separate Contact Page ---------- */
export function renderContactPage(root) {
  destroyMap();
  root.innerHTML = renderPassengerLayout({
    activeTab: 'contact',
    showBottomNav: false,
    contentHtml: `
      <section class="stack-lg" style="max-width:900px; margin:0 auto;">
        <div>
          <h1 style="font-size:var(--text-2xl); color:var(--color-navy);">Contact Go Route Support</h1>
          <p class="text-sm text-muted mt-2">
            Reach our transit support desk for bus-lookup issues, accessibility feedback, or operator onboarding inquiries.
          </p>
        </div>

        <div class="p-bus-grid" style="margin-top:0;">
          <div class="card stack-md">
            <h2 class="card__title">Support Channels</h2>
            <div class="stack-md">
              <div class="row-wrap" style="align-items:flex-start; flex-wrap:nowrap;">
                <span class="empty-state__icon" style="width:36px; height:36px;">${icons.mail(17)}</span>
                <div>
                  <div class="kv-item__label">Email Support</div>
                  <a href="mailto:${escapeHtml(APP_CONFIG.SUPPORT_EMAIL)}" class="font-medium text-sm">${escapeHtml(APP_CONFIG.SUPPORT_EMAIL)}</a>
                </div>
              </div>
              <div class="row-wrap" style="align-items:flex-start; flex-wrap:nowrap;">
                <span class="empty-state__icon" style="width:36px; height:36px;">${icons.phone(17)}</span>
                <div>
                  <div class="kv-item__label">Support Telephone</div>
                  <div class="font-medium text-sm tabular">${escapeHtml(APP_CONFIG.SUPPORT_PHONE)}</div>
                </div>
              </div>
              <div class="row-wrap" style="align-items:flex-start; flex-wrap:nowrap;">
                <span class="empty-state__icon" style="width:36px; height:36px;">${icons.clock(17)}</span>
                <div>
                  <div class="kv-item__label">Desk Hours</div>
                  <div class="text-sm">${escapeHtml(APP_CONFIG.SUPPORT_HOURS)}</div>
                </div>
              </div>
            </div>
            <hr class="divider" />
            <p class="text-xs text-muted">
              For urgent onboard situations, use the Emergency Report option inside your active bus view or contact local emergency services directly.
            </p>
          </div>

          <form id="contact-form" class="card stack-md" novalidate>
            <h2 class="card__title">Send a Message</h2>
            <div class="form-field">
              <label for="ct-name" class="form-label">Full name<span class="form-label__req">*</span></label>
              <input id="ct-name" name="name" class="input" required />
            </div>
            <div class="form-field">
              <label for="ct-email" class="form-label">Email address<span class="form-label__req">*</span></label>
              <input id="ct-email" name="email" type="email" class="input" required />
            </div>
            <div class="form-field">
              <label for="ct-topic" class="form-label">Topic</label>
              <select id="ct-topic" name="topic" class="select">
                <option value="Bus Information">Bus Information</option>
                <option value="Extra-Time Request">Extra-Time Request</option>
                <option value="QR Code Issue">QR Code Issue</option>
                <option value="Operator Inquiry">Operator Inquiry</option>
                <option value="General Feedback">General Feedback</option>
              </select>
            </div>
            <div class="form-field">
              <label for="ct-msg" class="form-label">Message<span class="form-label__req">*</span></label>
              <textarea id="ct-msg" name="message" class="textarea" required placeholder="How can we assist you?"></textarea>
            </div>
            <p id="ct-err" class="form-error" hidden></p>
            <button type="submit" id="ct-submit" class="btn btn--primary">Send Message</button>
          </form>
        </div>
      </section>
    `,
  });

  const form = root.querySelector('#contact-form');
  const errEl = root.querySelector('#ct-err');
  const btn = root.querySelector('#ct-submit');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const name = form.name.value.trim();
    const email = form.email.value.trim();
    const topic = form.topic.value;
    const message = form.message.value.trim();

    if (!name || !isValidEmail(email) || message.length < 10) {
      errEl.textContent = 'Please provide your name, a valid email address, and a message of at least 10 characters.';
      errEl.hidden = false;
      return;
    }

    setButtonLoading(btn, true, 'Sending...');
    try {
      const saved = await submitContactMessage({ name, email, topic, message });
      form.reset();
      const emailRes = await sendContactConfirmationEmail({
        referenceId: saved.id,
        name,
        email,
        topic,
      });
      showToast({
        title: 'Message submitted',
        message: emailRes.sent
          ? `Reference ${saved.id} sent. Confirmation email dispatched.`
          : `Reference ${saved.id} sent to fleet administrators.`,
        type: 'success',
      });
    } catch (err) {
      errEl.textContent = err.message || 'Could not submit contact message.';
      errEl.hidden = false;
    } finally {
      setButtonLoading(btn, false);
    }
  });
}

/* ---------- 6.1 Passenger Feedback Page ---------- */
export function renderFeedbackPage(root) {
  destroyMap();
  const ratingLabels = {
    1: 'Needs work',
    2: 'Fair',
    3: 'Good',
    4: 'Very good',
    5: 'Excellent',
  };
  let selectedRating = 0;

  const renderView = (submitted = null) => {
    root.innerHTML = renderPassengerLayout({
      activeTab: 'feedback',
      showBottomNav: false,
      contentHtml: `
        <section class="stack-lg feedback-page">
          <div>
            <h1 style="font-size:var(--text-2xl); color:var(--color-navy);">Share Your Feedback</h1>
            <p class="text-sm text-muted mt-2">
              Tell us how your journey and Go Route experience went so we can improve live tracking, booking, and passenger assistance.
            </p>
          </div>

          <div class="p-bus-grid" style="margin-top:0;">
            <div class="card stack-md">
              <div class="row-wrap" style="flex-wrap:nowrap; align-items:flex-start;">
                <span class="empty-state__icon" style="width:38px; height:38px;">${icons.messageSquare(18)}</span>
                <div>
                  <h2 class="card__title">What helps most</h2>
                  <p class="text-xs text-muted mt-1">
                    Specific details make it easier for our transit team to act on your feedback quickly.
                  </p>
                </div>
              </div>
              <ul class="feedback-tips">
                <li>How accurate the live bus location and ETAs felt</li>
                <li>Ease of seat selection and ticket booking</li>
                <li>Response speed on extra-time requests</li>
                <li>Bus number or route name if reporting a trip issue</li>
              </ul>
              <hr class="divider" />
              <div class="stack-sm">
                <p class="text-xs text-muted">
                  Need direct support with a ticket or urgent issue?
                </p>
                <div class="row-wrap" style="gap:8px;">
                  <a href="#/contact" class="btn btn--secondary btn--sm">Contact Support</a>
                  <a href="#/" class="btn btn--ghost btn--sm">Find Bus</a>
                </div>
              </div>
            </div>

            ${
              submitted
                ? `
                  <div class="card feedback-success-card stack-md" role="status" aria-live="polite">
                    <span class="feedback-success-icon" aria-hidden="true">${icons.checkCircle(30)}</span>
                    <div>
                      <h2 class="card__title" style="color:var(--color-navy);">Thank you for your feedback!</h2>
                      <p class="text-sm text-muted mt-1">
                        Your rating and comments have been delivered to the Go Route team.
                      </p>
                    </div>
                    <div class="feedback-summary-box">
                      <div class="feedback-summary-row">
                        <span class="text-xs text-muted">Reference ID</span>
                        <strong class="text-sm tabular">${escapeHtml(submitted.id)}</strong>
                      </div>
                      <div class="feedback-summary-row">
                        <span class="text-xs text-muted">Rating</span>
                        <strong class="text-sm tabular">${submitted.rating}/5 · ${escapeHtml(ratingLabels[submitted.rating] || '')}</strong>
                      </div>
                      <div class="feedback-summary-row">
                        <span class="text-xs text-muted">Category</span>
                        <strong class="text-sm">${escapeHtml(submitted.category)}</strong>
                      </div>
                      ${
                        submitted.busNumber
                          ? `<div class="feedback-summary-row">
                              <span class="text-xs text-muted">Bus Number</span>
                              <strong class="text-sm tabular">${escapeHtml(submitted.busNumber)}</strong>
                            </div>`
                          : ''
                      }
                    </div>
                    <div class="row-wrap" style="justify-content:center; gap:10px;">
                      <button type="button" id="fb-another" class="btn btn--primary">Send More Feedback</button>
                      <a href="#/" class="btn btn--secondary">Back to Home</a>
                    </div>
                  </div>
                `
                : `
                  <form id="feedback-form" class="card stack-md" novalidate>
                    <h2 class="card__title">Rate Your Experience</h2>

                    <div class="form-field">
                      <span class="form-label" id="fb-rating-label">Overall rating<span class="form-label__req">*</span></span>
                      <div class="feedback-rating-row">
                        <div class="feedback-stars" role="radiogroup" aria-labelledby="fb-rating-label">
                          ${[1, 2, 3, 4, 5]
                            .map(
                              (star) => `
                                <button
                                  type="button"
                                  class="feedback-star ${star <= selectedRating ? 'is-active' : ''}"
                                  data-rating="${star}"
                                  role="radio"
                                  aria-checked="${star === selectedRating ? 'true' : 'false'}"
                                  aria-label="Rate ${star} out of 5 stars (${escapeHtml(ratingLabels[star])})"
                                >${icons.star(24)}</button>
                              `
                            )
                            .join('')}
                        </div>
                        <span id="fb-rating-text" class="text-xs text-muted">${selectedRating ? `${selectedRating}/5 · ${escapeHtml(ratingLabels[selectedRating])}` : 'Tap a star to rate'}</span>
                      </div>
                    </div>

                    <div class="feedback-meta-row">
                      <div class="form-field">
                        <label for="fb-category" class="form-label">Category</label>
                        <select id="fb-category" name="category" class="select">
                          <option value="Live Tracking">Live Tracking</option>
                          <option value="Ticket Booking">Ticket Booking</option>
                          <option value="Extra-Time Request">Extra-Time Request</option>
                          <option value="Bus Information">Bus Information</option>
                          <option value="App Design & Speed">App Design &amp; Speed</option>
                          <option value="Other">Other</option>
                        </select>
                      </div>
                      <div class="form-field">
                        <label for="fb-bus" class="form-label">Bus number (optional)</label>
                        <input id="fb-bus" name="busNumber" class="input" maxlength="24" placeholder="e.g. TN-01-N-1234" />
                      </div>
                    </div>

                    <div class="feedback-meta-row">
                      <div class="form-field">
                        <label for="fb-name" class="form-label">Your name<span class="form-label__req">*</span></label>
                        <input id="fb-name" name="name" class="input" maxlength="120" required />
                      </div>
                      <div class="form-field">
                        <label for="fb-email" class="form-label">Email address<span class="form-label__req">*</span></label>
                        <input id="fb-email" name="email" type="email" class="input" maxlength="200" required />
                      </div>
                    </div>

                    <div class="form-field">
                      <div class="feedback-label-row">
                        <label for="fb-comment" class="form-label">Your feedback<span class="form-label__req">*</span></label>
                        <span id="fb-char-count" class="text-xs text-muted tabular">0 / 1200</span>
                      </div>
                      <textarea
                        id="fb-comment"
                        name="comment"
                        class="textarea"
                        rows="4"
                        maxlength="1200"
                        required
                        placeholder="Share what worked well or what we should improve..."
                      ></textarea>
                    </div>

                    <p id="fb-err" class="form-error" hidden></p>
                    <button type="submit" id="fb-submit" class="btn btn--primary btn--load-check">Submit Feedback</button>
                  </form>
                `
            }
          </div>
        </section>
      `,
    });

    if (submitted) {
      root.querySelector('#fb-another')?.addEventListener('click', () => {
        selectedRating = 0;
        renderView(null);
      });
      return;
    }

    const form = root.querySelector('#feedback-form');
    const starButtons = Array.from(root.querySelectorAll('.feedback-star'));
    const ratingText = root.querySelector('#fb-rating-text');
    const commentEl = root.querySelector('#fb-comment');
    const charCountEl = root.querySelector('#fb-char-count');
    const errEl = root.querySelector('#fb-err');
    const btn = root.querySelector('#fb-submit');

    const paintStars = (previewVal = selectedRating) => {
      starButtons.forEach((starBtn) => {
        const val = Number(starBtn.dataset.rating);
        starBtn.classList.toggle('is-active', val <= previewVal);
        starBtn.setAttribute('aria-checked', val === selectedRating ? 'true' : 'false');
      });
      if (ratingText) {
        ratingText.textContent = previewVal
          ? `${previewVal}/5 · ${ratingLabels[previewVal]}`
          : 'Tap a star to rate';
      }
    };

    starButtons.forEach((starBtn, idx) => {
      const val = Number(starBtn.dataset.rating);
      starBtn.addEventListener('click', () => {
        selectedRating = val;
        paintStars(selectedRating);
        errEl.hidden = true;
      });
      starBtn.addEventListener('mouseenter', () => paintStars(val));
      starBtn.addEventListener('mouseleave', () => paintStars(selectedRating));
      starBtn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          const next = starButtons[Math.min(idx + 1, starButtons.length - 1)];
          selectedRating = Number(next.dataset.rating);
          paintStars(selectedRating);
          next.focus();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          const prev = starButtons[Math.max(idx - 1, 0)];
          selectedRating = Number(prev.dataset.rating);
          paintStars(selectedRating);
          prev.focus();
        }
      });
    });

    commentEl?.addEventListener('input', () => {
      if (charCountEl) {
        charCountEl.textContent = `${commentEl.value.length} / 1200`;
      }
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.hidden = true;

      const name = form.name.value.trim().slice(0, 120);
      const email = form.email.value.trim().slice(0, 200);
      const category = form.category.value || 'Other';
      const busNumber = form.busNumber.value
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9 -]/g, '')
        .slice(0, 24);
      const comment = form.comment.value.trim().slice(0, 1200);

      if (selectedRating < 1 || selectedRating > 5) {
        errEl.textContent = 'Please select a star rating from 1 to 5.';
        errEl.hidden = false;
        triggerButtonShake(btn);
        return;
      }
      if (!name) {
        errEl.textContent = 'Please enter your name.';
        errEl.hidden = false;
        triggerButtonShake(btn);
        return;
      }
      if (!isValidEmail(email)) {
        errEl.textContent = 'Please enter a valid email address.';
        errEl.hidden = false;
        triggerButtonShake(btn);
        return;
      }
      if (comment.length < 10) {
        errEl.textContent = 'Please write at least 10 characters of feedback.';
        errEl.hidden = false;
        triggerButtonShake(btn);
        return;
      }

      const topic = `Feedback: ${category}`.slice(0, 80);
      const headerParts = [`Rating: ${selectedRating}/5 (${ratingLabels[selectedRating]})`];
      if (busNumber) headerParts.push(`Bus: ${busNumber}`);
      const message = `${headerParts.join(' | ')}\n\n${comment}`.slice(0, 1480);

      setButtonLoading(btn, true, 'Submitting...');
      try {
        const saved = await submitContactMessage({ name, email, topic, message });
        setButtonSuccess(btn, 'Feedback Sent');
        sendThankYouEmail({
          referenceId: saved.id,
          name,
          email,
          reason: 'feedback',
          rating: selectedRating,
          category,
        }).then((emailRes) => {
          if (!emailRes.sent && emailRes.error) {
            showToast({
              title: 'Feedback saved (email not sent)',
              message: emailRes.error,
              type: 'warning',
              duration: 7000,
            });
          }
        }).catch(() => {});
        showToast({
          title: 'Feedback received',
          message: `Thank you! Reference ${saved.id} has been logged.`,
          type: 'success',
        });
        window.setTimeout(() => {
          renderView({
            id: saved.id,
            rating: selectedRating,
            category,
            busNumber,
          });
        }, 420);
      } catch (err) {
        setButtonLoading(btn, false);
        errEl.textContent = err?.message || 'Could not submit feedback right now. Please try again.';
        errEl.hidden = false;
        triggerButtonShake(btn);
      }
    });
  };

  renderView(null);
}

/* ---------- 6.2 Custom 404 Error Page ---------- */
export function renderNotFoundPage(root, attemptedPath = '', navigate) {
  destroyMap();
  const safePath = String(attemptedPath || '').replace(/^\/+/, '').slice(0, 120);

  root.innerHTML = renderPassengerLayout({
    activeTab: '',
    showBottomNav: false,
    contentHtml: `
      <section class="not-found-wrap" aria-labelledby="nf-heading">
        <div class="card not-found-card stack-md">
          <div class="not-found-graphic" aria-hidden="true">
            <span class="not-found-code tabular">4</span>
            <span class="not-found-badge">${icons.compass(32)}</span>
            <span class="not-found-code tabular">4</span>
          </div>
          <div>
            <h1 id="nf-heading" class="not-found-title">This stop isn't on our route</h1>
            <p class="text-sm text-muted not-found-desc">
              The page you're looking for doesn't exist or may have moved. Head back to live bus tracking or book your next seat below.
            </p>
          </div>
          ${
            safePath
              ? `<p class="not-found-path" aria-label="Requested route">Requested route: <code>#/${escapeHtml(safePath)}</code></p>`
              : ''
          }
          <div class="not-found-actions">
            <a href="#/" class="btn btn--primary">Find a Bus</a>
            <a href="#/book" class="btn btn--secondary">Book Ticket</a>
            <button type="button" id="nf-back-btn" class="btn btn--ghost">Go Back</button>
          </div>
          <p class="text-xs text-muted">
            Think this link should work? <a href="#/feedback" class="font-medium">Send us feedback</a> or <a href="#/contact" class="font-medium">contact support</a>.
          </p>
        </div>
      </section>
    `,
  });

  root.querySelector('#nf-back-btn')?.addEventListener('click', () => {
    if (window.history.length > 1) {
      window.history.back();
    } else if (typeof navigate === 'function') {
      navigate('#/');
    } else {
      window.location.hash = '#/';
    }
  });
}

/* ---------- 6. Separate Privacy Policy Page (Accordion) ---------- */
export function renderPrivacyPage(root) {
  destroyMap();
  const sections = [
    {
      title: '1. Information Collected',
      body: 'Go Route collects only the information needed to deliver bus lookup, route guidance, extra-time requests, and emergency reporting: bus numbers entered, passenger name and reference submitted on assistance forms, and operational staff records managed by authorized administrators.',
    },
    {
      title: '2. Camera Permission',
      body: 'Camera access is requested solely when a passenger taps Scan Bus QR Code. Go Route does not record, upload, or retain video frames. If permission is denied, manual bus-number entry remains fully available.',
    },
    {
      title: '3. Location Permission',
      body: 'Location data shown for buses originates from authorized transit staff devices using explicit Browser Geolocation permission. Passengers never need to share GPS coordinates unless optional map centering is requested.',
    },
    {
      title: '4. Passenger Information',
      body: 'Passengers do not need to register to view public bus schedules, staff verification badges, or route stops. Reference numbers entered for assistance requests are used strictly for staff verification and request status tracking.',
    },
    {
      title: '5. Staff Information',
      body: 'Public passenger views display only assigned driver and conductor names and verification status. Complete driving licence numbers, home addresses, and private telephone numbers are never exposed on passenger pages.',
    },
    {
      title: '6. Data Usage',
      body: 'Collected information is used strictly to operate transit tracking, coordinate passenger assistance requests between passengers and onboard staff, and maintain fleet assignment records.',
    },
    {
      title: '7. Data Security',
      body: 'Passwords and auth tokens are never stored in browser localStorage. Firebase Authentication (Email & Password or Google Sign-In) and Cloud Firestore Security Rules enforce verified identity and strict role-based access control.',
    },
    {
      title: '8. Contact Information',
      body: `For privacy questions or data removal requests, email ${APP_CONFIG.SUPPORT_EMAIL} or call ${APP_CONFIG.SUPPORT_PHONE} during ${APP_CONFIG.SUPPORT_HOURS}.`,
    },
  ];

  root.innerHTML = renderPassengerLayout({
    activeTab: 'privacy',
    showBottomNav: false,
    contentHtml: `
      <section class="stack-md" style="max-width:820px; margin:0 auto;">
        <div>
          <h1 style="font-size:var(--text-2xl); color:var(--color-navy);">Privacy Policy</h1>
          <p class="text-sm text-muted mt-2">
            Clear explanation of how Go Route handles passenger, camera, location, and staff data.
          </p>
        </div>

        <div class="accordion" id="privacy-accordion">
          ${sections
            .map(
              (sec, idx) => `
              <div class="accordion__item ${idx === 0 ? 'is-open' : ''}">
                <button
                  type="button"
                  class="accordion__trigger"
                  aria-expanded="${idx === 0 ? 'true' : 'false'}"
                  aria-controls="priv-panel-${idx}"
                >
                  <span>${escapeHtml(sec.title)}</span>
                  <span class="accordion__chevron">${icons.chevronDown(16)}</span>
                </button>
                <div id="priv-panel-${idx}" class="accordion__panel" ${idx === 0 ? '' : 'hidden'}>
                  <p>${escapeHtml(sec.body)}</p>
                </div>
              </div>`
            )
            .join('')}
        </div>

        <div class="row-wrap">
          <a href="#/contact" class="btn btn--secondary">Contact Support</a>
          <a href="#/" class="btn btn--ghost">Back to Bus Lookup</a>
        </div>
      </section>
    `,
  });

  root.querySelectorAll('.accordion__trigger').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const item = trigger.closest('.accordion__item');
      const panel = item.querySelector('.accordion__panel');
      const isOpen = item.classList.toggle('is-open');
      trigger.setAttribute('aria-expanded', String(isOpen));
      panel.hidden = !isOpen;
    });
  });
}

function renderBusNotFound(root, busNumber) {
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

/* ---------- 7. Concurrency-Safe Online Ticket Booking & Seat Selection ---------- */
const COACH_COLS_LEFT = ['A', 'B'];
const COACH_COLS_RIGHT = ['C', 'D'];
const TOTAL_COACH_SEATS = 32;

function parseTimeToMinutes(raw) {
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

function formatMinutesToTime(totalMins) {
  const wrapped = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatDurationMinutes(mins) {
  const safe = Math.max(0, Math.round(mins));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function getBusTimingInfo(bus) {
  const stops = Array.isArray(bus?.route?.stops) ? bus.route.stops : [];
  const defaultBoarding = stops.length >= 2 ? stops[0].name : bus?.origin || '';
  const defaultDrop = stops.length >= 2 ? stops[stops.length - 1].name : bus?.destination || '';

  const depRaw = String(bus?.departureTime || '08:00').trim();
  const depMin = parseTimeToMinutes(depRaw);
  const depLabel = depMin !== null ? formatMinutesToTime(depMin) : depRaw;

  const distKm = Number(bus?.route?.distanceKm || bus?.destinationProgress?.totalDistanceKm || 0);
  const dpEtaMin = parseTimeToMinutes(bus?.destinationProgress?.eta);
  const lastStopEtaMin = stops.length >= 2 ? parseTimeToMinutes(stops[stops.length - 1]?.eta) : null;

  let arrMin = null;
  let isEstimatedArr = false;
  if (dpEtaMin !== null) {
    arrMin = dpEtaMin;
  } else if (lastStopEtaMin !== null) {
    arrMin = lastStopEtaMin;
  } else if (depMin !== null && distKm > 0) {
    const avgSpeedKmh = bus?.type === 'Private' ? 50 : 40;
    const estDuration = Math.max(25, Math.round(((distKm / avgSpeedKmh) * 60) / 5) * 5);
    arrMin = (depMin + estDuration) % 1440;
    isEstimatedArr = true;
  }

  let isNextDay = false;
  let durationMin = null;
  if (depMin !== null && arrMin !== null) {
    isNextDay = arrMin <= depMin;
    durationMin = isNextDay ? arrMin + 1440 - depMin : arrMin - depMin;
  }

  const arrLabel = arrMin !== null ? formatMinutesToTime(arrMin) : '';
  const durationLabel = durationMin !== null ? formatDurationMinutes(durationMin) : '';

  let viaStop = '';
  if (bus?.type === 'Private' && bus?.destinationProgress?.breakLocation) {
    viaStop = String(bus.destinationProgress.breakLocation).trim();
  } else if (stops.length >= 3) {
    viaStop = String(stops[Math.floor(stops.length / 2)]?.name || '').trim();
  }

  const fareFrom = computeSeatFare(bus, defaultBoarding, defaultDrop);
  const tripStatus = String(bus?.tripStatus || 'On Time').trim();
  const statusTagMod =
    tripStatus === 'Delayed'
      ? 'bk-bus-card__status-tag--warn'
      : tripStatus === 'Cancelled'
      ? 'bk-bus-card__status-tag--danger'
      : tripStatus === 'Boarding' || tripStatus === 'Completed'
      ? 'bk-bus-card__status-tag--info'
      : '';

  return {
    depMin: depMin ?? 9999,
    depLabel,
    arrLabel,
    isEstimatedArr,
    isNextDay,
    durationMin: durationMin ?? 99999,
    durationLabel,
    viaStop,
    distKm,
    fareFrom,
    tripStatus,
    statusTagMod,
    routeName: String(bus?.route?.name || '').trim(),
    isLive: bus?.location?.status === 'live',
  };
}

export async function renderBookTicketPage(root, initialBusNumber = '', _navigate) {
  destroyMap();

  let activeBuses = (getState().buses || []).filter((b) => b.active !== false);
  if (!activeBuses.length) {
    root.innerHTML = renderPassengerLayout({
      activeTab: 'book',
      showBottomNav: false,
      contentHtml: renderBusSkeleton(),
    });
    try {
      await hydratePublicState();
      activeBuses = (getState().buses || []).filter((b) => b.active !== false);
    } catch {
      // fall through to empty state
    }
  }

  if (!activeBuses.length) {
    unsubscribeBusSeatLocks();
    root.innerHTML = renderPassengerLayout({
      activeTab: 'book',
      showBottomNav: false,
      contentHtml: `
        <section class="card empty-state" style="max-width:540px; margin:var(--space-8) auto;">
          <span class="empty-state__icon">${icons.ticket(22)}</span>
          <h1 class="empty-state__title">No active buses available</h1>
          <p class="empty-state__desc">Online ticket booking opens when at least one bus is marked active by fleet administration.</p>
          <a href="#/" class="btn btn--primary">Back to Bus Lookup</a>
        </section>
      `,
    });
    return;
  }

  const normalizedInitial = normalizeBusNumber(initialBusNumber);
  const initialBus =
    activeBuses.find((b) => normalizeBusNumber(b.busNumber) === normalizedInitial) || activeBuses[0];

  const paymentConfig = await fetchPaymentGatewayConfig();

  let selectedBusNumber = normalizeBusNumber(initialBus.busNumber);
  let travelDate = todayISO();
  let typeFilter = 'all';
  let sortBy = 'departure';
  let searchFrom = '';
  let searchTo = '';
  let searchApplied = false;
  let bookedCountByBus = new Map();

  const getBerthDisplayLabel = (seatCode) => {
    const code = String(seatCode || '').toUpperCase();
    const match = code.match(/^([1-8])([A-D])$/);
    if (!match) return code;
    const rowNum = Number(match[1]);
    return rowNum <= 4 ? `L${rowNum}${match[2]}` : `U${rowNum - 4}${match[2]}`;
  };
  let dateLocksLoading = true;
  let selectedSeats = [];
  let conflictSeats = [];
  let conflictAlert = '';
  let liveLocks = [];
  let locksLoading = true;
  let isSubmitting = false;
  let confirmedBooking = null;

  const getBusStopNames = (bus) => {
    const stops = Array.isArray(bus?.route?.stops) ? bus.route.stops : [];
    if (stops.length >= 2) {
      return stops.map((s) => String(s?.name || '').trim()).filter(Boolean);
    }
    return [String(bus?.origin || '').trim(), String(bus?.destination || '').trim()].filter(Boolean);
  };

  // Deduplicated directory of stops across all active buses for redBus autocomplete
  const stopDirectory = (() => {
    const counts = new Map();
    activeBuses.forEach((b) => {
      const seenInBus = new Set();
      getBusStopNames(b).forEach((name) => {
        const key = name.toLowerCase();
        if (seenInBus.has(key)) return;
        seenInBus.add(key);
        const cur = counts.get(key) || { name, busCount: 0 };
        cur.busCount += 1;
        counts.set(key, cur);
      });
    });
    return Array.from(counts.values()).sort((a, b) =>
      b.busCount !== a.busCount ? b.busCount - a.busCount : a.name.localeCompare(b.name)
    );
  })();

  const popularCorridors = (() => {
    const seen = new Set();
    const list = [];
    activeBuses.forEach((b) => {
      const from = String(b.origin || '').trim();
      const to = String(b.destination || '').trim();
      if (!from || !to) return;
      const key = `${from.toLowerCase()}__${to.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ from, to });
    });
    return list.slice(0, 4);
  })();

  const matchBusStopsForSearch = (bus, fromQ, toQ) => {
    const fromNorm = String(fromQ || '').trim().toLowerCase();
    const toNorm = String(toQ || '').trim().toLowerCase();
    if (!fromNorm && !toNorm) return { matched: true, boarding: null, drop: null };

    const names = getBusStopNames(bus);
    const findIdx = (query, startIdx = 0) => {
      for (let i = startIdx; i < names.length; i += 1) {
        if (names[i].toLowerCase().includes(query)) return i;
      }
      return -1;
    };

    if (fromNorm && toNorm) {
      const fromIdx = findIdx(fromNorm, 0);
      if (fromIdx === -1) return { matched: false, boarding: null, drop: null };
      const toIdx = findIdx(toNorm, fromIdx + 1);
      if (toIdx === -1) return { matched: false, boarding: null, drop: null };
      return { matched: true, boarding: names[fromIdx], drop: names[toIdx] };
    }
    if (fromNorm) {
      const fromIdx = findIdx(fromNorm, 0);
      if (fromIdx === -1 || fromIdx >= names.length - 1) return { matched: false, boarding: null, drop: null };
      return { matched: true, boarding: names[fromIdx], drop: null };
    }
    const toIdx = findIdx(toNorm, 1);
    if (toIdx === -1) return { matched: false, boarding: null, drop: null };
    return { matched: true, boarding: null, drop: names[toIdx] };
  };

  const getActiveBus = () =>
    activeBuses.find((b) => normalizeBusNumber(b.busNumber) === selectedBusNumber) || activeBuses[0];

  const getFilteredSortedBuses = () => {
    const filtered = activeBuses.filter((b) => {
      if (typeFilter !== 'all' && String(b.type || '') !== typeFilter) return false;
      if (searchApplied && (searchFrom.trim() || searchTo.trim())) {
        return matchBusStopsForSearch(b, searchFrom, searchTo).matched;
      }
      return true;
    });
    return filtered.slice().sort((a, b) => {
      const ta = getBusTimingInfo(a);
      const tb = getBusTimingInfo(b);
      if (sortBy === 'fare') {
        return ta.fareFrom !== tb.fareFrom ? ta.fareFrom - tb.fareFrom : ta.depMin - tb.depMin;
      }
      if (sortBy === 'duration') {
        return ta.durationMin !== tb.durationMin
          ? ta.durationMin - tb.durationMin
          : ta.depMin - tb.depMin;
      }
      return ta.depMin !== tb.depMin ? ta.depMin - tb.depMin : ta.fareFrom - tb.fareFrom;
    });
  };

  const getOpenSeatsLabel = (busCode) => {
    const code = normalizeBusNumber(busCode);
    if (dateLocksLoading && !bookedCountByBus.has(code)) {
      return 'Checking seats…';
    }
    const booked = bookedCountByBus.get(code) || 0;
    const open = Math.max(0, TOTAL_COACH_SEATS - booked);
    return `${open} ${open === 1 ? 'Seat' : 'Seats'} left`;
  };

  const buildBusCardHtml = (b) => {
    const code = normalizeBusNumber(b.busNumber);
    const isSelected = code === selectedBusNumber;
    const info = getBusTimingInfo(b);
    const title = b.displayCode || b.busNumber;
    const tc = b.ticketConfig || null;
    const subParts = [
      tc?.seatType || (b.type === 'Private' ? 'Private Coach' : 'Government Service'),
      info.routeName && info.routeName !== `${b.origin} - ${b.destination}` ? info.routeName : '',
    ].filter(Boolean);
    const metaParts = [
      `${b.origin || 'Origin'} → ${b.destination || 'Destination'}`,
      info.distKm > 0 ? `${info.distKm} km` : '',
      b.type === 'Private' && b.destinationProgress?.breakTime
        ? `Break ${b.destinationProgress.breakTime}${b.destinationProgress?.breakDurationMin ? ` (${b.destinationProgress.breakDurationMin}m)` : ''}`
        : '',
      info.isLive ? 'Live GPS' : '',
    ].filter(Boolean);

    return `
      <button
        type="button"
        class="bk-bus-card ${isSelected ? 'is-selected' : ''}"
        data-select-bus="${escapeHtml(b.busNumber)}"
        aria-pressed="${isSelected ? 'true' : 'false'}"
      >
        ${info.viaStop ? `<div class="bk-bus-card__via">Via ${escapeHtml(info.viaStop)}</div>` : ''}
        <div class="bk-bus-card__top">
          <div class="bk-bus-card__timing">
            <div class="bk-bus-card__times">
              <span class="bk-bus-card__dep">${escapeHtml(info.depLabel)}</span>
              ${
                info.arrLabel
                  ? `<span class="bk-bus-card__dash" aria-hidden="true">—</span>
                     <span class="bk-bus-card__arr">${info.isEstimatedArr ? '~' : ''}${escapeHtml(info.arrLabel)}</span>
                     ${info.isNextDay ? '<span class="bk-bus-card__nextday">+1d</span>' : ''}`
                  : ''
              }
            </div>
            <div class="bk-bus-card__duration">
              ${info.durationLabel ? `${escapeHtml(info.durationLabel)} · ` : ''}<span data-card-seats="${escapeHtml(code)}">${escapeHtml(getOpenSeatsLabel(code))}</span>
            </div>
          </div>
          <div class="bk-bus-card__price">
            <span class="bk-bus-card__fare">₹${escapeHtml(info.fareFrom)}</span>
            <span class="bk-bus-card__onwards">Onwards</span>
          </div>
        </div>
        <div class="bk-bus-card__mid">
          <div class="bk-bus-card__identity">
            <span class="bk-bus-card__name">${escapeHtml(title)}</span>
            <span class="bk-bus-card__sub">${escapeHtml(subParts.join(' · '))}</span>
          </div>
          <div class="bk-bus-card__status">
            <span class="bk-bus-card__status-tag ${info.statusTagMod}">${escapeHtml(info.tripStatus)}</span>
            <span class="bk-bus-card__code-sub">${escapeHtml(b.busNumber)}</span>
          </div>
        </div>
        <div class="bk-bus-card__meta">
          ${metaParts.map((part) => `<span>${escapeHtml(part)}</span>`).join('<span aria-hidden="true">·</span>')}
        </div>
      </button>
    `;
  };

  const buildBusCardsGridHtml = () => {
    const list = getFilteredSortedBuses();
    if (!list.length) {
      const hasRouteSearch = searchApplied && (searchFrom.trim() || searchTo.trim());
      return `
        <div class="card empty-state" style="grid-column: 1 / -1; padding: var(--space-6);">
          <p class="empty-state__title">${
            hasRouteSearch
              ? `No buses found for ${escapeHtml(searchFrom || 'Any stop')} → ${escapeHtml(searchTo || 'Any stop')}`
              : `No ${escapeHtml(typeFilter)} buses active`
          }</p>
          <p class="empty-state__desc">${
            hasRouteSearch
              ? 'Try clearing the stop filter or picking one of the popular corridors above.'
              : 'Switch filter to All to view available buses and departure timings.'
          }</p>
        </div>
      `;
    }
    return list.map(buildBusCardHtml).join('');
  };

  const updateBusCardsSeatCountsDom = () => {
    root.querySelectorAll('[data-card-seats]').forEach((el) => {
      const code = el.getAttribute('data-card-seats') || '';
      el.textContent = getOpenSeatsLabel(code);
    });
  };

  const loadDateSeatCounts = () => {
    const targetDate = travelDate;
    dateLocksLoading = true;
    updateBusCardsSeatCountsDom();
    fetchSeatLocksByDate(targetDate)
      .then((locks) => {
        if (travelDate !== targetDate) return;
        const perBusSeats = new Map();
        (locks || []).forEach((lock) => {
          if (lock.status !== 'Booked' || !lock.busNumber || !lock.seatNumber) return;
          const bCode = normalizeBusNumber(lock.busNumber);
          if (!perBusSeats.has(bCode)) perBusSeats.set(bCode, new Set());
          perBusSeats.get(bCode).add(String(lock.seatNumber).toUpperCase());
        });
        const nextCounts = new Map();
        perBusSeats.forEach((seatSet, bCode) => nextCounts.set(bCode, seatSet.size));
        bookedCountByBus = nextCounts;
        dateLocksLoading = false;
        updateBusCardsSeatCountsDom();
      })
      .catch(() => {
        if (travelDate !== targetDate) return;
        dateLocksLoading = false;
        updateBusCardsSeatCountsDom();
      });
  };

  const getStopPair = (bus) => {
    const stops = bus?.route?.stops || [];
    if (stops.length >= 2) {
      return {
        stops,
        defaultBoarding: stops[0].name,
        defaultDrop: stops[stops.length - 1].name,
      };
    }
    return {
      stops: [
        { id: 'orig', name: bus.origin },
        { id: 'dest', name: bus.destination },
      ],
      defaultBoarding: bus.origin,
      defaultDrop: bus.destination,
    };
  };

  let { defaultBoarding, defaultDrop } = getStopPair(getActiveBus());
  let boardingStop = defaultBoarding;
  let dropStop = defaultDrop;
  let passengerDraft = {
    passengerName: '',
    passengerPhone: '',
    passengerEmail: '',
    passengerGender: 'general',
  };

  const getBookedSeatsMap = () => {
    const map = new Map();
    liveLocks.forEach((lock) => {
      if (lock.status === 'Booked' && lock.seatNumber) {
        map.set(String(lock.seatNumber).toUpperCase(), lock);
      }
    });
    return map;
  };

  const buildSeatGridMarkup = () => {
    const bookedMap = getBookedSeatsMap();
    const bookedCount = bookedMap.size;
    const openCount = Math.max(0, 32 - bookedCount);

    const renderSeatBtn = (seatCode) => {
      const bookedLock = bookedMap.get(seatCode);
      const isBooked = Boolean(bookedLock);
      const isWomanBooked = isBooked && Boolean(bookedLock.seatAttributes?.isWomanSeat || bookedLock.seatAttributes?.gender === 'female');
      const isManBooked = isBooked && !isWomanBooked;
      const isSelected = !isBooked && selectedSeats.includes(seatCode);
      const isConflict = conflictSeats.includes(seatCode);
      const berthLabel = getBerthDisplayLabel(seatCode);
      const deckName = parseInt(seatCode, 10) <= 4 ? 'Lower Deck' : 'Upper Deck';
      const classes = [
        'seat-btn',
        'seat-btn--berth',
        isWomanBooked ? 'is-booked-woman' : '',
        isManBooked ? 'is-booked-man' : isBooked ? 'is-booked' : '',
        isSelected ? 'is-selected' : '',
        isConflict ? 'is-conflict' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const stateText = isWomanBooked ? 'Booked (Woman Seat)' : isManBooked ? 'Booked (Men/General)' : isSelected ? 'Selected' : 'Available';
      return `
        <button
          type="button"
          class="${classes}"
          data-seat-code="${seatCode}"
          ${isBooked ? 'disabled aria-disabled="true"' : ''}
          aria-pressed="${isSelected ? 'true' : 'false'}"
          aria-label="${deckName} Berth ${berthLabel} (${seatCode}), ${stateText}"
          title="${deckName} · ${berthLabel} (${seatCode}) — ${stateText}"
        >
          <span>${berthLabel}</span>
          <small class="seat-btn__sub">${seatCode}</small>
          ${isBooked ? icons.lock(10) : isSelected ? icons.check(11) : ''}
        </button>
      `;
    };

    const renderDeckBlock = (title, rowNums, note) => {
      const rows = rowNums
        .map((rowNum) => {
          const left = COACH_COLS_LEFT.map((col) => renderSeatBtn(`${rowNum}${col}`)).join('');
          const aisleNum = rowNum <= 4 ? rowNum : rowNum - 4;
          const aisle = `<div class="seat-aisle" aria-hidden="true">${aisleNum}</div>`;
          const right = COACH_COLS_RIGHT.map((col) => renderSeatBtn(`${rowNum}${col}`)).join('');
          return `${left}${aisle}${right}`;
        })
        .join('');
      return `
        <div class="bk-deck-block">
          <div class="bk-deck-header">
            <span>${title}</span>
            <span class="text-xs text-muted">${note}</span>
          </div>
          <div class="seat-grid" role="group" aria-label="${title} sleeper berths">${rows}</div>
        </div>
      `;
    };

    const gridHtml = `
      <div class="bk-decks-grid">
        ${renderDeckBlock('Lower Deck', [1, 2, 3, 4], '16 berths · 1A–4D')}
        ${renderDeckBlock('Upper Deck', [5, 6, 7, 8], '16 berths · 5A–8D')}
      </div>
    `;

    return {
      bookedCount,
      openCount,
      gridHtml,
    };
  };

  const toggleSeatSelection = (rawCode) => {
    const code = String(rawCode || '').toUpperCase();
    if (!code) return;
    const bookedMap = getBookedSeatsMap();
    if (bookedMap.has(code)) return;

    conflictAlert = '';
    conflictSeats = [];
    if (selectedSeats.includes(code)) {
      selectedSeats = selectedSeats.filter((s) => s !== code);
    } else {
      if (selectedSeats.length >= 4) {
        showToast({
          title: 'Seat limit reached',
          message: 'You can lock up to 4 sleeper berths per booking transaction.',
          type: 'warning',
        });
        return;
      }
      selectedSeats = [...selectedSeats, code].sort((a, b) => {
        const rA = parseInt(a, 10);
        const rB = parseInt(b, 10);
        return rA !== rB ? rA - rB : a.localeCompare(b);
      });
    }
    syncSeatDomOnly();
  };

  const buildFareSummaryHtml = () => {
    const bus = getActiveBus();
    const farePerSeat = computeSeatFare(bus, boardingStop, dropStop);
    const totalFare = farePerSeat * selectedSeats.length;
    const selectedDisplay = selectedSeats.length
      ? selectedSeats.map((s) => `${getBerthDisplayLabel(s)} (${s})`).join(', ')
      : 'None selected';
    return `
      <div class="booking-summary-row">
        <span class="text-muted">Fare per berth</span>
        <span class="font-semibold tabular">₹${farePerSeat}</span>
      </div>
      <div class="booking-summary-row">
        <span class="text-muted">Selected berths (${selectedSeats.length}/4 max)</span>
        <span class="mono font-semibold">${escapeHtml(selectedDisplay)}</span>
      </div>
      <div class="booking-summary-row booking-summary-row--total">
        <span>Total Payable</span>
        <span class="tabular">₹${totalFare}</span>
      </div>
    `;
  };

  const wireSeatButtons = () => {
    root.querySelectorAll('[data-seat-code]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        toggleSeatSelection(btn.dataset.seatCode);
      });
    });
  };

  const syncSeatDomOnly = () => {
    const host = root.querySelector('#seat-grid-host');
    const summaryHost = root.querySelector('#booking-fare-summary');
    const availBadge = root.querySelector('#seat-availability-badge');
    const conflictBox = root.querySelector('#booking-conflict-alert');
    const conflictText = root.querySelector('#booking-conflict-text');
    const submitBtn = root.querySelector('#bk-confirm-btn');

    const { openCount, gridHtml } = buildSeatGridMarkup();
    if (host) {
      host.innerHTML = gridHtml;
      wireSeatButtons();
    }
    if (summaryHost) {
      summaryHost.innerHTML = buildFareSummaryHtml();
    }
    if (availBadge) {
      availBadge.textContent = locksLoading ? 'Checking live berths...' : `${openCount} / 32 open`;
    }
    if (conflictBox && conflictText) {
      conflictText.textContent = conflictAlert || '';
      conflictBox.hidden = !conflictAlert;
    }
    if (submitBtn && !isSubmitting) {
      submitBtn.disabled = selectedSeats.length === 0;
      const farePerSeat = computeSeatFare(getActiveBus(), boardingStop, dropStop);
      const totalFare = farePerSeat * selectedSeats.length;
      const labelSpan = submitBtn.querySelector('span');
      if (labelSpan) {
        labelSpan.textContent =
          selectedSeats.length > 0
            ? `Pay ₹${totalFare} & Lock Berth(s)`
            : 'Pay & Lock Berth(s)';
      }
    }
  };

  const syncLocksForCurrentSelection = () => {
    locksLoading = true;
    syncSeatDomOnly();

    subscribeBusSeatLocks(selectedBusNumber, travelDate, (locks) => {
      locksLoading = false;
      liveLocks = locks || [];

      const bookedSet = new Set(
        liveLocks
          .filter((l) => l.status === 'Booked' && l.seatNumber)
          .map((l) => String(l.seatNumber || '').toUpperCase())
      );
      bookedCountByBus.set(selectedBusNumber, bookedSet.size);
      updateBusCardsSeatCountsDom();

      const newlyTaken = selectedSeats.filter((s) => bookedSet.has(s));
      if (newlyTaken.length > 0) {
        selectedSeats = selectedSeats.filter((s) => !bookedSet.has(s));
        conflictSeats = newlyTaken;
        conflictAlert = `Seat ${newlyTaken.join(', ')} ${newlyTaken.length === 1 ? 'was' : 'were'} just booked by another passenger. Please select another available seat.`;
        showToast({
          title: 'Seat no longer available',
          message: conflictAlert,
          type: 'warning',
          duration: 6000,
        });
      }
      syncSeatDomOnly();
    });

    fetchBusSeatLocks(selectedBusNumber, travelDate)
      .then((locks) => {
        locksLoading = false;
        liveLocks = locks || [];
        const bookedCount = new Set(
          liveLocks
            .filter((l) => l.status === 'Booked' && l.seatNumber)
            .map((l) => String(l.seatNumber || '').toUpperCase())
        ).size;
        bookedCountByBus.set(selectedBusNumber, bookedCount);
        updateBusCardsSeatCountsDom();
        syncSeatDomOnly();
      })
      .catch(() => {
        locksLoading = false;
        syncSeatDomOnly();
      });
  };

  const drawPage = () => {
    const bus = getActiveBus();
    const { stops } = getStopPair(bus);
    const { openCount, gridHtml } = buildSeatGridMarkup();
    const hasActiveRouteSearch = searchApplied && (searchFrom.trim() || searchTo.trim());

    root.innerHTML = renderPassengerLayout({
      activeTab: 'book',
      showBottomNav: false,
      contentHtml: `
        <section class="stack-lg" aria-label="Online bus ticket booking">
          <div class="row-between" style="flex-wrap:wrap;">
            <div>
              <h1 style="font-size:var(--text-2xl); color:var(--color-navy);">Book Bus Ticket</h1>
              <p class="text-sm text-muted mt-1">
                Search by boarding and drop stops, then pick your Lower or Upper Deck sleeper berth.
              </p>
            </div>
            <a href="#/bus/${encodeURIComponent(bus.busNumber)}" class="btn btn--secondary btn--sm">
              ${icons.bus(15)}
              <span>View Selected Bus</span>
            </a>
          </div>

          ${
            confirmedBooking
              ? `<article class="card stack-md" style="border-color:#bfe0cd; background:#f7fcf9;">
                  <div class="row-between" style="flex-wrap:wrap;">
                    <div class="row-wrap">
                      <span class="badge badge--success">Confirmed &amp; Seat Locked</span>
                      <span class="badge ${confirmedBooking.busType === 'Private' ? 'badge--private' : 'badge--govt'}">${escapeHtml(confirmedBooking.busType)}</span>
                    </div>
                    <span class="text-xs text-muted tabular">${escapeHtml(formatDateTime(confirmedBooking.bookedAt))}</span>
                  </div>

                  <div class="ref-pair">
                    <div>
                      <div class="ref-pair__label">Ticket / Booking Reference ID</div>
                      <div class="ref-pair__val">${escapeHtml(confirmedBooking.bookingId)}</div>
                    </div>
                    <div>
                      <div class="ref-pair__label">Bus &amp; Locked Seat(s)</div>
                      <div class="ref-pair__val">${escapeHtml(confirmedBooking.busNumber)} · ${escapeHtml(confirmedBooking.seatNumbers.join(', '))}</div>
                    </div>
                  </div>

                  <div class="kv-list">
                    <div><div class="kv-item__label">Passenger Name</div><div class="kv-item__value">${escapeHtml(confirmedBooking.passengerName)}</div></div>
                    <div><div class="kv-item__label">Travel Date &amp; Departure</div><div class="kv-item__value tabular">${escapeHtml(confirmedBooking.travelDate)} · ${escapeHtml(confirmedBooking.departureTime)}</div></div>
                    <div><div class="kv-item__label">Journey</div><div class="kv-item__value">${escapeHtml(confirmedBooking.boardingStop)} → ${escapeHtml(confirmedBooking.dropStop)}</div></div>
                    <div><div class="kv-item__label">Total Fare Paid</div><div class="kv-item__value tabular font-semibold">₹${escapeHtml(confirmedBooking.totalFare)} (${confirmedBooking.seatCount} seat${confirmedBooking.seatCount === 1 ? '' : 's'})</div></div>
                    ${
                      confirmedBooking.paymentProvider
                        ? `<div>
                            <div class="kv-item__label">Payment Gateway</div>
                            <div class="kv-item__value mono">${escapeHtml(String(confirmedBooking.paymentProvider).toUpperCase())} · ${escapeHtml(confirmedBooking.paymentId || '')} (${escapeHtml(confirmedBooking.paymentStatus || 'Paid')})</div>
                          </div>`
                        : ''
                    }
                  </div>

                  <div class="alert alert--info">
                    ${icons.shield(17)}
                    <span>Use Ticket ID <strong class="mono">${escapeHtml(confirmedBooking.bookingId)}</strong> on the passenger sign-in screen or staff verification feed.</span>
                  </div>

                  <div class="row-wrap">
                    <a href="#/bus/${encodeURIComponent(confirmedBooking.busNumber)}" class="btn btn--primary">
                      ${icons.mapPin(16)}
                      <span>Open Bus Overview &amp; Live Tracking</span>
                    </a>
                    <button type="button" id="book-another-btn" class="btn btn--secondary">Book Another Ticket</button>
                  </div>
                </article>`
              : `<form id="rb-ticket-search-form" class="rb-search-card" autocomplete="off" aria-label="Search buses between stops">
                  <div class="rb-search-grid">
                    <div class="rb-autocomplete">
                      <label for="rb-from-input" class="form-label">From Stop</label>
                      <div class="rb-input-icon-wrap">
                        <span class="rb-input-icon" aria-hidden="true">${icons.mapPin(16)}</span>
                        <input
                          id="rb-from-input"
                          type="text"
                          class="input"
                          placeholder="Enter boarding city or stop"
                          value="${escapeHtml(searchFrom)}"
                          aria-autocomplete="list"
                          aria-controls="rb-from-suggest"
                        />
                      </div>
                      <div id="rb-from-suggest" class="rb-suggest-list" role="listbox" hidden></div>
                    </div>

                    <div class="rb-swap-wrap">
                      <button type="button" id="rb-swap-btn" class="rb-swap-btn" title="Swap From and To stops" aria-label="Swap From and To stops">
                        ${icons.swap(17)}
                      </button>
                    </div>

                    <div class="rb-autocomplete">
                      <label for="rb-to-input" class="form-label">To Stop</label>
                      <div class="rb-input-icon-wrap">
                        <span class="rb-input-icon" aria-hidden="true">${icons.route(16)}</span>
                        <input
                          id="rb-to-input"
                          type="text"
                          class="input"
                          placeholder="Enter destination city or stop"
                          value="${escapeHtml(searchTo)}"
                          aria-autocomplete="list"
                          aria-controls="rb-to-suggest"
                        />
                      </div>
                      <div id="rb-to-suggest" class="rb-suggest-list" role="listbox" hidden></div>
                    </div>

                    <div>
                      <label for="rb-date-input" class="form-label">Travel Date</label>
                      <input
                        id="rb-date-input"
                        type="date"
                        class="input tabular"
                        min="${escapeHtml(todayISO())}"
                        value="${escapeHtml(travelDate)}"
                      />
                    </div>

                    <div style="display:flex; gap:6px;">
                      <button type="submit" class="btn btn--primary" style="min-height:44px; white-space:nowrap;">
                        ${icons.search(16)}
                        <span>Search Buses</span>
                      </button>
                    </div>
                  </div>

                  <div class="rb-popular-routes">
                    <span class="text-xs text-muted" style="font-weight:600;">Popular Routes:</span>
                    ${popularCorridors
                      .map(
                        (c) => `
                          <button
                            type="button"
                            class="rb-route-chip"
                            data-rb-corridor-from="${escapeHtml(c.from)}"
                            data-rb-corridor-to="${escapeHtml(c.to)}"
                          >
                            <span>${escapeHtml(c.from)}</span>
                            ${icons.arrowRight(13)}
                            <span>${escapeHtml(c.to)}</span>
                          </button>
                        `
                      )
                      .join('')}
                    ${
                      hasActiveRouteSearch
                        ? `<button type="button" id="rb-clear-search-btn" class="btn btn--ghost btn--sm" style="margin-left:auto;">
                            ${icons.x(14)}
                            <span>Clear Filter</span>
                          </button>`
                        : ''
                    }
                  </div>
                </form>

                <section class="bk-results-section" aria-label="Available buses and timings">
                  <div class="bk-results-toolbar">
                    <div class="bk-filter-bar" role="group" aria-label="Filter buses by type">
                      ${['all', 'Government', 'Private']
                        .map(
                          (f) => `
                            <button
                              type="button"
                              class="bk-filter-btn ${typeFilter === f ? 'is-active' : ''}"
                              data-bk-type-filter="${f}"
                              aria-pressed="${typeFilter === f ? 'true' : 'false'}"
                            >
                              ${f === 'all' ? 'All Buses' : f}
                            </button>
                          `
                        )
                        .join('')}
                      <span id="bk-bus-count" class="text-xs text-muted tabular" style="margin-left:6px;">
                        ${getFilteredSortedBuses().length} bus${getFilteredSortedBuses().length === 1 ? '' : 'es'}
                      </span>
                    </div>
                    <div class="bk-toolbar-right">
                      <label for="bk-sort-select" class="sr-only">Sort buses</label>
                      <select id="bk-sort-select" class="select" aria-label="Sort buses">
                        <option value="departure" ${sortBy === 'departure' ? 'selected' : ''}>Sort: Departure</option>
                        <option value="fare" ${sortBy === 'fare' ? 'selected' : ''}>Sort: Lowest Fare</option>
                        <option value="duration" ${sortBy === 'duration' ? 'selected' : ''}>Sort: Shortest Trip</option>
                      </select>
                    </div>
                  </div>

                  <div id="bk-bus-cards-grid" class="bk-bus-cards">
                    ${buildBusCardsGridHtml()}
                  </div>
                </section>

                <div class="booking-grid" id="booking-step-seat-panel">
                  <section class="card stack-md" aria-label="Trip and interactive seat selection">
                    <div class="card__header" style="margin-bottom:0;">
                      <div>
                        <h2 class="card__title">1. Select Stops &amp; Seats</h2>
                        <span class="text-xs text-muted">Tap up to 4 open seats</span>
                      </div>
                      <span id="seat-availability-badge" class="badge badge--govt tabular">
                        ${locksLoading ? 'Checking live seats...' : `${openCount} / ${TOTAL_COACH_SEATS} open`}
                      </span>
                    </div>

                    ${(() => {
                      const activeInfo = getBusTimingInfo(bus);
                      const tc = bus.ticketConfig || null;
                      const detailLines = [
                        tc?.womanSeatsNote ? `Reserved Seats: ${tc.womanSeatsNote}` : '',
                        tc?.boardingPoint ? `Boarding: ${tc.boardingPoint}` : '',
                        tc?.fareNotes ? `Note: ${tc.fareNotes}` : '',
                      ].filter(Boolean);
                      return `
                        <div class="bk-selected-timing-strip">
                          <div>
                            <strong>${escapeHtml(activeInfo.depLabel)}${activeInfo.arrLabel ? ` — ${activeInfo.isEstimatedArr ? '~' : ''}${escapeHtml(activeInfo.arrLabel)}` : ''}${activeInfo.isNextDay ? ' (+1d)' : ''}</strong>
                            <span style="margin-left:8px;">${escapeHtml(bus.origin)} → ${escapeHtml(bus.destination)}</span>
                          </div>
                          <span>${escapeHtml(bus.displayCode || bus.busNumber)}${activeInfo.durationLabel ? ` · ${escapeHtml(activeInfo.durationLabel)}` : ''}</span>
                        </div>
                        ${
                          detailLines.length
                            ? `<div class="alert alert--info" style="font-size:var(--text-xs);">
                                ${icons.info(15)}
                                <span>${detailLines.map((line) => escapeHtml(line)).join(' · ')}</span>
                              </div>`
                            : ''
                        }
                      `;
                    })()}

                    <div class="form-grid">
                      <div class="form-field">
                        <label for="bk-boarding" class="form-label">Boarding Stop</label>
                        <select id="bk-boarding" class="select">
                          ${stops
                            .slice(0, Math.max(1, stops.length - 1))
                            .map(
                              (st) =>
                                `<option value="${escapeHtml(st.name)}" ${st.name === boardingStop ? 'selected' : ''}>${escapeHtml(st.name)}</option>`
                            )
                            .join('')}
                        </select>
                      </div>

                      <div class="form-field">
                        <label for="bk-drop" class="form-label">Drop Stop</label>
                        <select id="bk-drop" class="select">
                          ${stops
                            .filter((st) => {
                              const bIdx = stops.findIndex((x) => x.name === boardingStop);
                              const sIdx = stops.findIndex((x) => x.name === st.name);
                              return bIdx === -1 ? true : sIdx > bIdx;
                            })
                            .map(
                              (st) =>
                                `<option value="${escapeHtml(st.name)}" ${st.name === dropStop ? 'selected' : ''}>${escapeHtml(st.name)}</option>`
                            )
                            .join('')}
                        </select>
                      </div>
                    </div>

                    <div id="booking-conflict-alert" class="alert alert--danger" role="alert" ${conflictAlert ? '' : 'hidden'}>
                      ${icons.alert(17)}
                      <span id="booking-conflict-text">${escapeHtml(conflictAlert)}</span>
                    </div>

                    <div class="seat-legend" role="list" aria-label="Seat color legend">
                      <span class="seat-legend__item" role="listitem">
                        <span class="seat-legend__swatch" aria-hidden="true"></span>
                        <span>Available</span>
                      </span>
                      <span class="seat-legend__item" role="listitem">
                        <span class="seat-legend__swatch seat-legend__swatch--selected" aria-hidden="true">${icons.check(11)}</span>
                        <span>Selected</span>
                      </span>
                      <span class="seat-legend__item" role="listitem">
                        <span class="seat-legend__swatch seat-legend__swatch--woman" aria-hidden="true">${icons.lock(10)}</span>
                        <span>Woman Booked</span>
                      </span>
                      <span class="seat-legend__item" role="listitem">
                        <span class="seat-legend__swatch seat-legend__swatch--man" aria-hidden="true">${icons.lock(10)}</span>
                        <span>Men/General Booked</span>
                      </span>
                    </div>

                    <div class="seat-coach" id="seat-2d-wrap">
                      <div class="seat-coach__front">
                        <span>Entry / Door</span>
                        <span>Driver Cabin</span>
                      </div>
                      <div id="seat-grid-host" role="group" aria-label="32-berth double deck sleeper layout">
                        ${gridHtml}
                      </div>
                    </div>
                  </section>

                  <form id="ticket-booking-form" class="card stack-md" novalidate>
                    <div class="card__header" style="margin-bottom:0;">
                      <h2 class="card__title">2. Passenger Details &amp; Confirm</h2>
                    </div>

                    <div class="form-field">
                      <label for="bk-pax-name" class="form-label">Passenger Full Name<span class="form-label__req">*</span></label>
                      <input id="bk-pax-name" name="passengerName" class="input" value="${escapeHtml(passengerDraft.passengerName)}" placeholder="Enter full name as on ID" required />
                    </div>

                    <div class="form-field">
                      <label for="bk-pax-phone" class="form-label">Mobile Number<span class="form-label__req">*</span></label>
                      <input id="bk-pax-phone" name="passengerPhone" type="tel" class="input tabular" value="${escapeHtml(passengerDraft.passengerPhone)}" placeholder="e.g. +91 98401 11201" required />
                    </div>

                    <div class="form-field">
                      <label for="bk-pax-email" class="form-label">Email Address (Optional)</label>
                      <input id="bk-pax-email" name="passengerEmail" type="email" class="input" value="${escapeHtml(passengerDraft.passengerEmail)}" placeholder="For ticket reference receipt" />
                    </div>

                    <div class="form-field">
                      <label for="bk-pax-gender" class="form-label">Passenger Category / Gender<span class="form-label__req">*</span></label>
                      <select id="bk-pax-gender" name="passengerGender" class="input" required>
                        <option value="general" ${passengerDraft.passengerGender !== 'female' ? 'selected' : ''}>General / Men Seat</option>
                        <option value="female" ${passengerDraft.passengerGender === 'female' ? 'selected' : ''}>Female (Woman / Reserved Seat)</option>
                      </select>
                    </div>

                    <div id="booking-fare-summary" class="booking-summary-box">
                      ${buildFareSummaryHtml()}
                    </div>

                    <div class="form-field">
                      <span class="form-label">Payment Gateway</span>
                      <div class="razorpay-status-box ${paymentConfig?.razorpay?.enabled ? 'is-ready' : ''}">
                        <div>
                          <div class="razorpay-status-box__title">Razorpay Checkout (UPI / Cards / NetBanking)</div>
                          <div class="razorpay-status-box__sub">
                            ${
                              paymentConfig?.razorpay?.enabled
                                ? `Connected in ${paymentConfig.razorpay.mode === 'live' ? 'Live' : 'Test'} Mode on localhost`
                                : 'Add RAZORPAY_KEY_ID &amp; RAZORPAY_KEY_SECRET in .env to enable checkout'
                            }
                          </div>
                        </div>
                        <span class="badge ${paymentConfig?.razorpay?.enabled ? 'badge--success' : 'badge--warning'}">
                          ${paymentConfig?.razorpay?.enabled ? 'Ready' : 'Setup Needed'}
                        </span>
                      </div>
                    </div>

                    <p id="bk-form-err" class="form-error" hidden></p>

                    <button type="submit" id="bk-confirm-btn" class="btn btn--primary btn--lg btn--block" ${selectedSeats.length === 0 ? 'disabled' : ''}>
                      ${icons.creditCard(17)}
                      <span>${selectedSeats.length ? `Pay ₹${computeSeatFare(bus, boardingStop, dropStop) * selectedSeats.length} &amp; Lock Seat(s)` : 'Pay &amp; Lock Seat(s)'}</span>
                    </button>
                  </form>
                </div>`
          }
        </section>
      `,
    });

    if (confirmedBooking) {
      root.querySelector('#book-another-btn')?.addEventListener('click', () => {
        confirmedBooking = null;
        selectedSeats = [];
        conflictAlert = '';
        conflictSeats = [];
        drawPage();
        syncLocksForCurrentSelection();
      });
      return;
    }

    wireSeatButtons();

    const wireBusCardButtons = () => {
      root.querySelectorAll('[data-select-bus]').forEach((cardBtn) => {
        cardBtn.addEventListener('click', () => {
          const nextCode = normalizeBusNumber(cardBtn.dataset.selectBus);
          if (!nextCode || nextCode === selectedBusNumber) {
            if (window.innerWidth < 860) {
              root.querySelector('#booking-step-seat-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            return;
          }
          selectedBusNumber = nextCode;
          selectedSeats = [];
          conflictSeats = [];
          conflictAlert = '';
          const activeNextBus = getActiveBus();
          const nextStops = getStopPair(activeNextBus);
          const matched = searchApplied ? matchBusStopsForSearch(activeNextBus, searchFrom, searchTo) : { boarding: null, drop: null };
          boardingStop = matched.boarding || nextStops.defaultBoarding;
          dropStop = matched.drop || nextStops.defaultDrop;
          if (boardingStop === dropStop) {
            boardingStop = nextStops.defaultBoarding;
            dropStop = nextStops.defaultDrop;
          }
          drawPage();
          syncLocksForCurrentSelection();
          if (window.innerWidth < 860) {
            root.querySelector('#booking-step-seat-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
      });
    };

    const refreshBusCardsGrid = () => {
      const gridEl = root.querySelector('#bk-bus-cards-grid');
      const countEl = root.querySelector('#bk-bus-count');
      const list = getFilteredSortedBuses();
      if (gridEl) {
        gridEl.innerHTML = buildBusCardsGridHtml();
        wireBusCardButtons();
      }
      if (countEl) {
        countEl.textContent = `${list.length} bus${list.length === 1 ? '' : 'es'}`;
      }
    };

    wireBusCardButtons();

    // RedBus-style Stop Autocomplete & Search Form Wiring
    const fromInput = root.querySelector('#rb-from-input');
    const toInput = root.querySelector('#rb-to-input');
    const fromSuggest = root.querySelector('#rb-from-suggest');
    const toSuggest = root.querySelector('#rb-to-suggest');

    const closeSuggest = (el) => {
      if (el) el.hidden = true;
    };

    const renderStopSuggest = (inputEl, listEl, isFrom) => {
      if (!inputEl || !listEl) return;
      const q = inputEl.value.trim().toLowerCase();
      const matches = stopDirectory
        .filter((s) => (!q ? true : s.name.toLowerCase().includes(q)))
        .slice(0, 8);
      if (!matches.length) {
        listEl.innerHTML = `<div class="text-xs text-muted" style="padding:10px 12px;">No matching stop found</div>`;
        listEl.hidden = false;
        return;
      }
      listEl.innerHTML = matches
        .map(
          (item) => `
            <button type="button" class="rb-suggest-item" role="option" data-pick-stop="${escapeHtml(item.name)}">
              <span>${escapeHtml(item.name)}</span>
              <span class="rb-suggest-item__sub">${item.busCount} ${item.busCount === 1 ? 'bus' : 'buses'}</span>
            </button>
          `
        )
        .join('');
      listEl.hidden = false;
      listEl.querySelectorAll('[data-pick-stop]').forEach((optBtn) => {
        optBtn.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          const picked = optBtn.getAttribute('data-pick-stop') || '';
          inputEl.value = picked;
          if (isFrom) searchFrom = picked;
          else searchTo = picked;
          closeSuggest(listEl);
        });
      });
    };

    fromInput?.addEventListener('focus', () => renderStopSuggest(fromInput, fromSuggest, true));
    fromInput?.addEventListener('input', () => {
      searchFrom = fromInput.value;
      renderStopSuggest(fromInput, fromSuggest, true);
    });
    fromInput?.addEventListener('blur', () => setTimeout(() => closeSuggest(fromSuggest), 120));

    toInput?.addEventListener('focus', () => renderStopSuggest(toInput, toSuggest, false));
    toInput?.addEventListener('input', () => {
      searchTo = toInput.value;
      renderStopSuggest(toInput, toSuggest, false);
    });
    toInput?.addEventListener('blur', () => setTimeout(() => closeSuggest(toSuggest), 120));

    const applySearchAndSelectMatch = () => {
      searchFrom = fromInput ? fromInput.value.trim() : searchFrom.trim();
      searchTo = toInput ? toInput.value.trim() : searchTo.trim();
      searchApplied = Boolean(searchFrom || searchTo);
      closeSuggest(fromSuggest);
      closeSuggest(toSuggest);

      const matches = getFilteredSortedBuses();
      if (matches.length > 0) {
        const currentStillMatches = matches.some(
          (b) => normalizeBusNumber(b.busNumber) === selectedBusNumber
        );
        const targetBus = currentStillMatches ? getActiveBus() : matches[0];
        selectedBusNumber = normalizeBusNumber(targetBus.busNumber);
        const stopHit = matchBusStopsForSearch(targetBus, searchFrom, searchTo);
        const stopPair = getStopPair(targetBus);
        boardingStop = stopHit.boarding || stopPair.defaultBoarding;
        dropStop = stopHit.drop || stopPair.defaultDrop;
        if (!currentStillMatches) {
          selectedSeats = [];
          conflictSeats = [];
          conflictAlert = '';
        }
      }
      drawPage();
      syncLocksForCurrentSelection();
    };

    root.querySelector('#rb-swap-btn')?.addEventListener('click', () => {
      const tmp = fromInput ? fromInput.value : searchFrom;
      searchFrom = toInput ? toInput.value : searchTo;
      searchTo = tmp;
      if (fromInput) fromInput.value = searchFrom;
      if (toInput) toInput.value = searchTo;
    });

    root.querySelector('#rb-ticket-search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      applySearchAndSelectMatch();
    });

    root.querySelectorAll('[data-rb-corridor-from]').forEach((chip) => {
      chip.addEventListener('click', () => {
        searchFrom = chip.getAttribute('data-rb-corridor-from') || '';
        searchTo = chip.getAttribute('data-rb-corridor-to') || '';
        if (fromInput) fromInput.value = searchFrom;
        if (toInput) toInput.value = searchTo;
        applySearchAndSelectMatch();
      });
    });

    root.querySelector('#rb-clear-search-btn')?.addEventListener('click', () => {
      searchFrom = '';
      searchTo = '';
      searchApplied = false;
      drawPage();
      syncLocksForCurrentSelection();
    });

    root.querySelectorAll('[data-bk-type-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextFilter = btn.dataset.bkTypeFilter || 'all';
        if (nextFilter === typeFilter) return;
        typeFilter = nextFilter;
        root.querySelectorAll('[data-bk-type-filter]').forEach((b) => {
          const active = b.dataset.bkTypeFilter === typeFilter;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        refreshBusCardsGrid();
      });
    });

    root.querySelector('#bk-sort-select')?.addEventListener('change', (e) => {
      sortBy = e.target.value || 'departure';
      refreshBusCardsGrid();
    });

    root.querySelector('#rb-date-input')?.addEventListener('change', (e) => {
      travelDate = e.target.value || todayISO();
      selectedSeats = [];
      conflictSeats = [];
      conflictAlert = '';
      bookedCountByBus = new Map();
      syncLocksForCurrentSelection();
      loadDateSeatCounts();
    });

    root.querySelector('#bk-boarding')?.addEventListener('change', (e) => {
      boardingStop = e.target.value;
      const nextStops = getStopPair(getActiveBus()).stops;
      const bIdx = nextStops.findIndex((x) => x.name === boardingStop);
      const dIdx = nextStops.findIndex((x) => x.name === dropStop);
      if (dIdx <= bIdx && bIdx + 1 < nextStops.length) {
        dropStop = nextStops[bIdx + 1].name;
      }
      const dropSel = root.querySelector('#bk-drop');
      if (dropSel) {
        dropSel.innerHTML = nextStops
          .filter((_, idx) => idx > bIdx)
          .map(
            (st) =>
              `<option value="${escapeHtml(st.name)}" ${st.name === dropStop ? 'selected' : ''}>${escapeHtml(st.name)}</option>`
          )
          .join('');
      }
      syncSeatDomOnly();
    });

    root.querySelector('#bk-drop')?.addEventListener('change', (e) => {
      dropStop = e.target.value;
      syncSeatDomOnly();
    });

    root.querySelector('#bk-pax-name')?.addEventListener('input', (e) => {
      passengerDraft.passengerName = e.target.value;
    });
    root.querySelector('#bk-pax-phone')?.addEventListener('input', (e) => {
      passengerDraft.passengerPhone = e.target.value;
    });
    root.querySelector('#bk-pax-email')?.addEventListener('input', (e) => {
      passengerDraft.passengerEmail = e.target.value;
    });
    root.querySelector('#bk-pax-gender')?.addEventListener('change', (e) => {
      passengerDraft.passengerGender = e.target.value;
    });

    const form = root.querySelector('#ticket-booking-form');
    const errEl = root.querySelector('#bk-form-err');
    const submitBtn = root.querySelector('#bk-confirm-btn');

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.hidden = true;
      conflictAlert = '';
      conflictSeats = [];

      const passengerName = form.passengerName.value.trim();
      const passengerPhone = form.passengerPhone.value.trim();
      const passengerEmail = form.passengerEmail.value.trim();
      const passengerGender = form.passengerGender?.value || 'general';
      passengerDraft = { passengerName, passengerPhone, passengerEmail, passengerGender };
      const isWomanSeat = passengerGender === 'female';
      const seatAttributes = {
        gender: passengerGender,
        isWomanSeat,
        category: isWomanSeat ? 'Woman Seat' : 'General',
      };

      if (!selectedSeats.length) {
        errEl.textContent = 'Select at least 1 available seat on the coach layout.';
        errEl.hidden = false;
        return;
      }
      if (passengerName.length < 2) {
        errEl.textContent = 'Enter passenger full name.';
        errEl.hidden = false;
        return;
      }
      if (passengerPhone.replace(/\D/g, '').length < 6) {
        errEl.textContent = 'Enter a valid mobile number.';
        errEl.hidden = false;
        return;
      }
      if (passengerEmail && !isValidEmail(passengerEmail)) {
        errEl.textContent = 'Enter a valid email address or leave it blank.';
        errEl.hidden = false;
        return;
      }

      isSubmitting = true;
      setButtonLoading(submitBtn, true, 'Checking seat availability...');
      showPaymentBusLoader('Checking seat availability...');
      let paymentReceipt = null;
      let amountInr = 0;
      try {
        // Pre-flight check ensures no payment is collected if a seat was locked moments earlier
        const latestLocks = await fetchBusSeatLocks(selectedBusNumber, travelDate).catch(() => liveLocks);
        liveLocks = latestLocks || [];
        const latestBookedSet = new Set(
          liveLocks
            .filter((l) => l.status === 'Booked')
            .map((l) => String(l.seatNumber || '').toUpperCase())
        );
        const preHit = selectedSeats.filter((s) => latestBookedSet.has(s));
        if (preHit.length > 0) {
          const preErr = new Error(
            `Seat ${preHit.join(', ')} ${preHit.length === 1 ? 'was' : 'were'} just booked by another passenger. Choose another open seat.`
          );
          preErr.code = 'SEAT_CONFLICT';
          preErr.conflictSeats = preHit;
          throw preErr;
        }

        const activeBus = getActiveBus();
        amountInr = computeSeatFare(activeBus, boardingStop, dropStop) * selectedSeats.length;

        setButtonLoading(submitBtn, true, 'Opening Razorpay...');
        paymentReceipt = await processRazorpayPayment(
          {
            amountInr,
            busNumber: selectedBusNumber,
            travelDate,
            seatNumbers: selectedSeats,
            passengerName,
            passengerPhone,
            passengerEmail,
          },
          paymentConfig,
          {
            onStatus: (stage, message) => {
              if (stage === 'creating_order') {
                showPaymentBusLoader(message || 'Preparing secure payment...');
              } else if (stage === 'checkout_open') {
                hidePaymentBusLoader();
              } else if (stage === 'verifying') {
                showPaymentBusLoader(message || 'Verifying payment with Razorpay...');
              } else {
                hidePaymentBusLoader();
              }
            },
          }
        );

        setButtonLoading(submitBtn, true, 'Locking seat(s)...');
        updatePaymentBusLoader('Confirming & locking your seat(s)...');
        const booking = await bookTicketAtomic({
          busNumber: selectedBusNumber,
          travelDate,
          boardingStop,
          dropStop,
          seatNumbers: selectedSeats,
          passengerName,
          passengerPhone,
          passengerEmail,
          seatAttributes,
          payment: paymentReceipt,
        });
        confirmedBooking = booking;
        selectedSeats = [];
        conflictSeats = [];
        conflictAlert = '';
        let receiptNote = '';
        if (booking.passengerEmail) {
          updatePaymentBusLoader('Sending confirmation email...');
          const emailRes = await sendBookingConfirmationEmail(booking);
          sendWelcomeEmail({
            name: booking.passengerName,
            email: booking.passengerEmail,
            referenceId: booking.bookingId,
          }).catch(() => {});
          if (emailRes.sent) {
            receiptNote = ` Receipt emailed to ${booking.passengerEmail}.`;
          } else if (emailRes.error) {
            showToast({
              title: 'Email not sent',
              message: emailRes.error,
              type: 'warning',
              duration: 8000,
            });
          }
        }
        hidePaymentBusLoader();
        showToast({
          title: 'Payment & Ticket confirmed',
          message: `${booking.bookingId} paid via Razorpay and locked seat(s) ${booking.seatNumbers.join(', ')}.${receiptNote}`,
          type: 'success',
          duration: 6000,
        });
        drawPage();
      } catch (err) {
        if (err?.code === 'SEAT_CONFLICT') {
          let refundSuffix = '';
          let refunded = null;
          if (paymentReceipt?.paymentId) {
            refunded = await refundVerifiedPayment(paymentReceipt);
            refundSuffix = refunded
              ? ` Payment ${paymentReceipt.paymentId} was automatically refunded.`
              : ` Contact support with payment ID ${paymentReceipt.paymentId} for refund.`;
            if (passengerEmail) {
              sendBookingCancellationEmail({
                bookingId: paymentReceipt.orderId || paymentReceipt.paymentId,
                passengerName,
                passengerEmail,
                busNumber: selectedBusNumber,
                travelDate,
                boardingStop,
                dropStop,
                seatNumbers: Array.isArray(err.conflictSeats) && err.conflictSeats.length ? err.conflictSeats : selectedSeats,
                totalFare: amountInr,
                paymentId: paymentReceipt.paymentId,
                refundStatus: refunded ? 'Refunded' : 'Pending',
                reason: 'seat_conflict',
              }).catch(() => {});
            }
          }
          const hit = Array.isArray(err.conflictSeats) ? err.conflictSeats : [];
          conflictSeats = hit;
          selectedSeats = selectedSeats.filter((s) => !hit.includes(s));
          conflictAlert = `${err.message || 'Selected seat was just booked by another passenger.'}${refundSuffix}`;
          showPaymentBusCrash(
            'Oops! Seat Already Taken',
            conflictAlert,
            'Pick Another Seat'
          );
          try {
            liveLocks = await fetchBusSeatLocks(selectedBusNumber, travelDate);
          } catch {
            // keep listener state
          }
          syncSeatDomOnly();
        } else {
          const failMsg = err?.message || 'Unable to complete payment right now.';
          errEl.textContent = failMsg;
          errEl.hidden = false;
          showPaymentBusCrash(
            'Payment Failed',
            failMsg,
            'Try Again'
          );
        }
      } finally {
        isSubmitting = false;
        if (!confirmedBooking) {
          setButtonLoading(submitBtn, false);
          submitBtn.disabled = selectedSeats.length === 0;
          syncSeatDomOnly();
        }
      }
    });
  };

  drawPage();
  syncLocksForCurrentSelection();
  loadDateSeatCounts();
}
