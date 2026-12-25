/**
 * GoRoute Passenger Portal
 * Mobile-first with selective liquid-glass navigation/overlays.
 * Includes: Lookup + QR Scanner, Focused Bus Home, Govt Route Timeline,
 * Private Destination Progress, Request Extra Time, Status & Notifications,
 * Emergency Report, Contact, and Privacy Policy.
 */
import { APP_CONFIG } from '../config.js';
import {
  fetchRequestStatus,
  getBusDetailsSync,
  lookupBus,
  refreshLiveLocation,
  submitContactMessage,
  submitEmergencyReport,
  submitExtraTimeRequest,
} from '../api.js';
import { icons } from '../icons.js';
import { onLocationUpdate } from '../realtime.js';
import { addTrackedRequestId, getOrCreateDeviceId, getState, getTrackedRequestIds } from '../store.js';
import {
  hideFullscreenLoader,
  mountRouteMap,
  openModal,
  renderBrand,
  renderBusAnimation,
  renderBusSkeleton,
  setButtonLoading,
  showAlertModal,
  showFullscreenLoader,
  showToast,
} from '../ui.js';
import {
  escapeHtml,
  formatDateTime,
  formatLocationStatus,
  formatRelativeTime,
  isValidEmail,
  maskContact,
  normalizeBusNumber,
  statusBadgeClass,
} from '../utils.js';

let activeMapHandle = null;
let stopLocationListener = null;

function destroyMap() {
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
  const isRouteActive = ['route', 'map'].includes(activeTab);

  return `
    <div class="p-shell">
      <header class="p-header">
        <div class="p-header__inner">
          ${renderBrand({ href: '#/' })}
          <nav class="p-header__nav" aria-label="Passenger navigation">
            <a href="#/" class="p-header__link ${activeTab === 'lookup' ? 'is-active' : ''}">Find Bus</a>
            <a href="#/contact" class="p-header__link ${activeTab === 'contact' ? 'is-active' : ''}">Contact</a>
            <a href="#/privacy" class="p-header__link hide-xs ${activeTab === 'privacy' ? 'is-active' : ''}">Privacy</a>
            <a href="#/staff" class="p-header__link hide-xs">Staff</a>
            <a href="#/admin" class="p-header__link hide-xs">Admin</a>
          </nav>
        </div>
      </header>

      <main id="app-main" class="p-main ${showBottomNav ? '' : 'p-main--no-bnav'}">
        ${contentHtml}
      </main>

      <footer class="p-footer ${showBottomNav ? 'p-footer--with-bnav' : ''}">
        <div class="p-footer__inner">
          <span>GoRoute · Smart Bus Tracking &amp; Passenger Assistance</span>
          <div class="p-footer__links">
            <a href="#/contact">Contact</a>
            <a href="#/privacy">Privacy Policy</a>
            <a href="#/staff">Staff Portal</a>
            <a href="#/admin">Admin Portal</a>
          </div>
        </div>
      </footer>

      ${
        showBottomNav && encodedBus
          ? `<nav class="p-bnav" aria-label="Bus quick navigation">
              <a class="p-bnav__item ${activeTab === 'home' ? 'is-active' : ''}" href="#/bus/${encodedBus}">
                ${icons.home(19)}
                <span class="p-bnav__label">Overview</span>
              </a>
              <a class="p-bnav__item ${isRouteActive ? 'is-active' : ''}" href="#/bus/${encodedBus}/route">
                ${icons.route(19)}
                <span class="p-bnav__label">Route</span>
              </a>
              <a class="p-bnav__item ${activeTab === 'extra-time' ? 'is-active' : ''}" href="#/bus/${encodedBus}/extra-time">
                ${icons.clock(19)}
                <span class="p-bnav__label">Extra Time</span>
              </a>
              <a class="p-bnav__item ${activeTab === 'requests' ? 'is-active' : ''}" href="#/bus/${encodedBus}/requests">
                ${icons.bell(19)}
                <span class="p-bnav__label">Status</span>
                ${updatedCount > 0 ? `<span class="p-bnav__badge">${updatedCount}</span>` : ''}
              </a>
              <a class="p-bnav__item ${activeTab === 'emergency' ? 'is-active' : ''}" href="#/bus/${encodedBus}/emergency">
                ${icons.alert(19)}
                <span class="p-bnav__label">Emergency</span>
              </a>
            </nav>`
          : ''
      }
    </div>
  `;
}

/* ---------- 4.1 Home / Bus Lookup + QR Scanner ---------- */
export function renderLookupPage(root, navigate) {
  destroyMap();
  const s = getState();
  const sampleBuses = s.buses.slice(0, 3);

  root.innerHTML = renderPassengerLayout({
    activeTab: 'lookup',
    showBottomNav: false,
    contentHtml: `
      <section class="p-lookup-wrap" aria-label="Find your bus">
        <div class="p-lookup-hero">
          <p class="text-xs font-semibold text-muted">Passenger Portal · No registration required</p>
          <h1 class="p-lookup-hero__title">Track your bus and request boarding assistance</h1>
          <p class="p-lookup-hero__desc">
            Enter your bus number or scan the GoRoute QR code posted on board to view staff details, route stops, and trip status.
          </p>

          <form id="bus-lookup-form" class="p-lookup-form" novalidate>
            <label for="bus-number-input" class="form-label">Bus Number</label>
            <div class="p-lookup-input-row">
              <input
                id="bus-number-input"
                name="busNumber"
                type="text"
                class="input"
                placeholder="e.g. TN01N4021"
                autocomplete="off"
                required
              />
              <button type="submit" id="find-bus-btn" class="btn btn--navy btn--lg">
                ${icons.search(16)}
                <span>Find Bus</span>
              </button>
            </div>
            <p id="lookup-error" class="form-error" role="alert" hidden></p>

            <div class="row-wrap mt-1">
              <button type="button" id="scan-qr-btn" class="btn btn--secondary">
                ${icons.qr(16)}
                <span>Scan Bus QR Code</span>
              </button>
              <span class="text-xs text-muted">Camera permission requested only when you choose to scan.</span>
            </div>
          </form>

          <hr class="divider" />
          <div>
            <p class="text-xs text-muted">Available buses:</p>
            <div class="p-quick-list">
              ${sampleBuses
                .map(
                  (b) =>
                    `<button type="button" class="p-quick-btn" data-quick-bus="${escapeHtml(b.busNumber)}">
                      ${escapeHtml(b.displayCode || b.busNumber)}
                      <span class="text-muted">· ${escapeHtml(b.type)}</span>
                    </button>`
                )
                .join('')}
            </div>
          </div>
        </div>

        <aside class="p-guide-card" aria-label="How to use GoRoute">
          <h2 class="card__title">How it works</h2>
          <ol class="p-steps-list">
            <li>
              <span class="p-step-num">1</span>
              <span>Type the bus number from your ticket or boarding bay, or scan the onboard GoRoute QR sticker.</span>
            </li>
            <li>
              <span class="p-step-num">2</span>
              <span>Review assigned driver and conductor verification, trip status, and ordered route stops or destination progress.</span>
            </li>
            <li>
              <span class="p-step-num">3</span>
              <span>Submit an extra-time request or emergency report directly to the bus crew when needed.</span>
            </li>
          </ol>

          <hr class="divider" />
          <div class="stack-sm text-sm">
            <div class="meta-line">
              <a href="#/contact">Contact Support</a>
              <span aria-hidden="true">·</span>
              <a href="#/privacy">Privacy Policy</a>
            </div>
            <p class="text-xs text-muted">
              Connected to the live GoRoute backend with real-time Socket.IO updates, Firebase verification, and OpenStreetMap route mapping.
            </p>
          </div>
        </aside>
      </section>
    `,
  });

  const form = root.querySelector('#bus-lookup-form');
  const input = root.querySelector('#bus-number-input');
  const btn = root.querySelector('#find-bus-btn');
  const errEl = root.querySelector('#lookup-error');

  const showErr = (msg) => {
    errEl.textContent = msg;
    errEl.hidden = false;
    input.classList.add('is-invalid');
  };
  const clearErr = () => {
    errEl.hidden = true;
    input.classList.remove('is-invalid');
  };

  input.addEventListener('input', clearErr);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErr();
    const raw = input.value.trim();
    if (!raw) {
      showErr('Please enter a bus number to continue.');
      input.focus();
      return;
    }
    setButtonLoading(btn, true, 'Searching...');
    try {
      const bus = await lookupBus(raw);
      navigate(`#/bus/${encodeURIComponent(bus.busNumber)}`);
    } catch (err) {
      showErr(err.message || 'Unable to find that bus number.');
    } finally {
      setButtonLoading(btn, false);
    }
  });

  root.querySelectorAll('[data-quick-bus]').forEach((chip) => {
    chip.addEventListener('click', () => {
      input.value = chip.dataset.quickBus;
      clearErr();
      form.requestSubmit();
    });
  });

  root.querySelector('#scan-qr-btn').addEventListener('click', () => openQrScannerModal(navigate));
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
          Point your camera at the GoRoute QR code inside the bus or at the boarding bay.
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
          statusText.textContent = 'Camera active. Align the GoRoute QR code inside the frame.';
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

/* ---------- 4.2 Focused Passenger Bus Home Page ---------- */
export async function renderBusHomePage(root, busNumber, navigate) {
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
    const loc = currentBus.location || {};
    const locStatusText = formatLocationStatus(loc.status);
    const stops = currentBus.route?.stops || [];
    const keyStops = stops.length > 3 ? [stops[0], stops[Math.floor(stops.length / 2)], stops[stops.length - 1]] : stops;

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
              </div>
              <div class="p-bus-route-headline mt-2">
                <span>${escapeHtml(currentBus.origin)}</span>
                ${icons.arrowRight(16)}
                <span>${escapeHtml(currentBus.destination)}</span>
              </div>
            </div>
            <a href="#/" class="btn btn--secondary btn--sm">Change Bus</a>
          </div>

          <div class="p-bus-header__meta">
            <div>
              <div class="p-bus-stat-label">Departure</div>
              <div class="p-bus-stat-value tabular">${escapeHtml(currentBus.departureTime)}</div>
            </div>
            <div>
              <div class="p-bus-stat-label">Location Status</div>
              <div class="p-bus-stat-value" id="home-loc-status">${escapeHtml(locStatusText)}</div>
            </div>
            <div>
              <div class="p-bus-stat-label">Last Updated</div>
              <div class="p-bus-stat-value tabular" id="home-loc-updated">${escapeHtml(formatRelativeTime(loc.lastUpdated))}</div>
            </div>
          </div>
        </section>

        ${renderBusAnimation(currentBus)}

        <div class="p-bus-grid">
          <section class="card" aria-label="Assigned bus staff">
            <div class="card__header">
              <h2 class="card__title">Assigned Crew</h2>
              <span class="text-xs text-muted">${escapeHtml(currentBus.type)} service</span>
            </div>
            <div>
              <div class="staff-row">
                <div>
                  <div class="staff-row__role">Driver</div>
                  <div class="staff-row__name">${escapeHtml(currentBus.driver?.fullName || 'Not assigned')}</div>
                  <div class="text-xs text-muted mt-1">
                    ${escapeHtml(maskContact(currentBus.driver?.phone))}
                  </div>
                </div>
                <span class="badge ${statusBadgeClass(currentBus.driver?.licenceStatus || 'Pending')}">
                  ${escapeHtml(currentBus.driver?.licenceStatus || 'Pending')}
                </span>
              </div>

              <div class="staff-row">
                <div>
                  <div class="staff-row__role">Conductor</div>
                  <div class="staff-row__name">${escapeHtml(currentBus.conductor?.fullName || 'Not assigned')}</div>
                  <div class="text-xs text-muted mt-1">
                    ${escapeHtml(maskContact(currentBus.conductor?.phone))}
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

          <section class="card" aria-label="Route and location details">
            <div class="card__header">
              <h2 class="card__title">Route &amp; Location</h2>
              <span class="badge ${statusBadgeClass(loc.status)}" id="home-loc-badge">${escapeHtml(locStatusText)}</span>
            </div>

            <div class="stack-md">
              <div>
                <div class="kv-item__label">Route Name</div>
                <div class="kv-item__value">${escapeHtml(currentBus.route?.name || `${currentBus.origin} to ${currentBus.destination}`)}</div>
              </div>

              <div>
                <div class="kv-item__label">Important Stops</div>
                <div class="stops-preview mt-1">
                  ${keyStops
                    .map(
                      (st, i) =>
                        `<span>${escapeHtml(st.name)}</span>${i < keyStops.length - 1 ? '<span class="stops-preview__sep" aria-hidden="true">·</span>' : ''}`
                    )
                    .join('')}
                </div>
              </div>

              <div>
                <div class="kv-item__label">Current Feed</div>
                <div class="kv-item__value" id="home-loc-feed">${escapeHtml(loc.currentLabel || 'Location feed unavailable')}</div>
              </div>

              <div class="row-wrap">
                <a href="#/bus/${encodeURIComponent(currentBus.busNumber)}/route" class="btn btn--primary">
                  ${icons.mapPin(16)}
                  <span>View Live Location</span>
                </a>
                <button type="button" id="refresh-loc-btn" class="btn btn--secondary">
                  ${icons.refresh(16)}
                  <span>Refresh</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      `,
    });

    const refreshBtn = root.querySelector('#refresh-loc-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async () => {
        showFullscreenLoader('Refreshing bus location...');
        try {
          const updated = await refreshLiveLocation(currentBus.busNumber);
          showToast({
            title: updated?.status === 'live' ? 'Location refreshed' : `Status: ${formatLocationStatus(updated?.status)}`,
            message: updated?.currentLabel || 'Latest available location status displayed.',
            type: updated?.status === 'live' ? 'success' : 'warning',
          });
          const latest = getBusDetailsSync(currentBus.busNumber) || currentBus;
          drawHome(latest);
        } finally {
          hideFullscreenLoader();
        }
      });
    }
  };

  drawHome(bus);
  stopLocationListener = onLocationUpdate((payload) => {
    if (normalizeBusNumber(payload?.busNumber) !== normalizeBusNumber(bus.busNumber)) return;
    const latest = getBusDetailsSync(bus.busNumber);
    if (!latest) return;
    const statusEl = root.querySelector('#home-loc-status');
    const updatedEl = root.querySelector('#home-loc-updated');
    const badgeEl = root.querySelector('#home-loc-badge');
    const feedEl = root.querySelector('#home-loc-feed');
    const stText = formatLocationStatus(payload.location?.status);
    if (statusEl) statusEl.textContent = stText;
    if (updatedEl) updatedEl.textContent = formatRelativeTime(payload.location?.lastUpdated);
    if (badgeEl) {
      badgeEl.textContent = stText;
      badgeEl.className = `badge ${statusBadgeClass(payload.location?.status)}`;
    }
    if (feedEl) feedEl.textContent = payload.location?.currentLabel || 'Location feed active';
  });
}

/* ---------- 4.4 Government Route Timeline / 4.5 Private Destination + Live Map ---------- */
export async function renderRoutePage(root, busNumber) {
  destroyMap();
  let bus = getBusDetailsSync(busNumber);
  if (!bus) {
    root.innerHTML = renderPassengerLayout({
      activeTab: 'route',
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

  const route = bus.route;
  const stops = route?.stops || [];
  const loc = bus.location || {};
  const isPrivate = bus.type === 'Private';
  const progress = bus.destinationProgress;
  let pct = 0;
  if (isPrivate && progress && progress.totalDistanceKm > 0) {
    pct = Math.max(0, Math.min(100, Math.round(((progress.totalDistanceKm - progress.remainingDistanceKm) / progress.totalDistanceKm) * 100)));
  }

  const selectedInitial = stops.find((s) => s.state === 'current')?.id || stops[0]?.id || null;

  root.innerHTML = renderPassengerLayout({
    activeTab: 'route',
    busNumber: bus.busNumber,
    showBottomNav: true,
    contentHtml: `
      <div class="row-between mb-4" style="flex-wrap:wrap;">
        <div>
          <h1 style="font-size:var(--text-xl); color:var(--color-navy);">
            ${isPrivate ? 'Destination & Progress' : 'Route Stops & Timeline'}
          </h1>
          <div class="meta-line mt-1">
            <span class="mono font-semibold">${escapeHtml(bus.displayCode || bus.busNumber)}</span>
            <span aria-hidden="true">·</span>
            <span>${escapeHtml(bus.type)}</span>
            <span aria-hidden="true">·</span>
            <span>${escapeHtml(route?.name || `${bus.origin} – ${bus.destination}`)}</span>
          </div>
        </div>
        <button type="button" id="route-refresh-btn" class="btn btn--secondary btn--sm">
          ${icons.refresh(15)}
          <span>Refresh Location</span>
        </button>
      </div>

      ${
        loc.status === 'unavailable' || loc.status === 'disconnected'
          ? `<div class="alert alert--warning mb-4">
              ${icons.alert(18)}
              <div>
                <strong>Location ${escapeHtml(formatLocationStatus(loc.status))}:</strong>
                ${escapeHtml(loc.currentLabel || 'No live GPS signal is currently connected. Showing scheduled route information only.')}
              </div>
            </div>`
          : loc.status === 'stale'
            ? `<div class="alert alert--info mb-4">
                ${icons.info(18)}
                <div>
                  <strong>Location Stale:</strong> Last position update received ${escapeHtml(formatRelativeTime(loc.lastUpdated))}. Do not rely on stale data as live position.
                </div>
              </div>`
            : ''
      }

      <div class="route-layout">
        <section class="card" aria-label="${isPrivate ? 'Destination progress details' : 'Ordered bus stops'}">
          ${
            isPrivate
              ? `<div class="card__header">
                  <h2 class="card__title">Journey Progress</h2>
                  <span class="badge ${statusBadgeClass(loc.status)}">${escapeHtml(formatLocationStatus(loc.status))}</span>
                </div>
                <div class="stack-md">
                  <div>
                    <div class="row-between text-xs text-muted mb-2">
                      <span>Completed: ${progress ? `${pct}%` : 'Pending GPS'}</span>
                      <span class="tabular">${progress?.remainingDistanceKm != null ? `${progress.remainingDistanceKm} km remaining` : 'Distance unavailable'}</span>
                    </div>
                    <div class="progress-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
                      <div class="progress-track__fill" style="width:${pct}%"></div>
                    </div>
                    <div class="route-endpoints">
                      <span>${escapeHtml(bus.origin)}</span>
                      <span>${escapeHtml(bus.destination)}</span>
                    </div>
                  </div>

                  <div class="kv-list">
                    <div>
                      <div class="kv-item__label">Current Location</div>
                      <div class="kv-item__value">${escapeHtml(loc.currentLabel || 'Unavailable')}</div>
                    </div>
                    <div>
                      <div class="kv-item__label">Estimated Arrival</div>
                      <div class="kv-item__value tabular">${escapeHtml(loc.status === 'unavailable' || loc.status === 'disconnected' ? 'Unavailable' : progress?.eta || 'Unavailable')}</div>
                    </div>
                    <div>
                      <div class="kv-item__label">Break Location</div>
                      <div class="kv-item__value">${escapeHtml(progress?.breakLocation || 'Not scheduled')}</div>
                    </div>
                    <div>
                      <div class="kv-item__label">Distance / ETA to Break</div>
                      <div class="kv-item__value tabular">
                        ${
                          progress?.breakDistanceKm != null && loc.status !== 'unavailable' && loc.status !== 'disconnected'
                            ? `${progress.breakDistanceKm} km · ~${progress.breakEtaMin} min`
                            : 'Unavailable'
                        }
                      </div>
                    </div>
                  </div>
                </div>`
              : `<div class="card__header">
                  <h2 class="card__title">Ordered Bus Stops</h2>
                  <span class="text-xs text-muted">${stops.length} stops · click to highlight</span>
                </div>
                <div class="timeline" id="stop-timeline">
                  ${
                    stops.length
                      ? stops
                          .map(
                            (stop) => `
                            <button
                              type="button"
                              class="timeline-item ${stop.state === 'completed' ? 'is-completed' : ''} ${stop.state === 'current' ? 'is-current' : ''} ${stop.id === selectedInitial ? 'is-selected' : ''}"
                              data-stop-btn="${escapeHtml(stop.id)}"
                            >
                              <span class="timeline-item__rail" aria-hidden="true">
                                <span class="timeline-item__node"></span>
                              </span>
                              <span>
                                <span class="timeline-item__name">${escapeHtml(stop.name)}</span>
                                <span class="timeline-item__sub">
                                  ${escapeHtml(
                                    stop.state === 'completed'
                                      ? 'Completed'
                                      : stop.state === 'current'
                                        ? 'Current stop'
                                        : 'Upcoming'
                                  )}
                                  ${stop.distanceKm != null ? ` · ${stop.distanceKm} km from origin` : ''}
                                </span>
                              </span>
                              <span class="timeline-item__eta tabular">
                                ${escapeHtml(stop.eta || 'Scheduled')}
                              </span>
                            </button>`
                          )
                          .join('')
                      : `<div class="empty-state"><p class="empty-state__desc">No stops have been configured for this route yet.</p></div>`
                  }
                </div>
                ${
                  loc.nextStopDistanceKm != null && loc.status === 'live'
                    ? `<div class="alert alert--info mt-4">
                        ${icons.info(17)}
                        <span class="tabular">Next stop approx. <strong>${loc.nextStopDistanceKm} km</strong> away (estimated <strong>${loc.nextStopEtaMin} min</strong>).</span>
                      </div>`
                    : ''
                }`
          }
        </section>

        <section class="stack-sm" aria-label="Route map">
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
            Map markers reflect scheduled stops and connected location sources only. Select any stop to highlight it on the map.
          </p>
        </section>
      </div>
    `,
  });

  const canvas = root.querySelector('#route-map-canvas');
  const setSelectedStopUI = (stopId) => {
    root.querySelectorAll('[data-stop-btn]').forEach((b) => {
      b.classList.toggle('is-selected', b.dataset.stopBtn === stopId);
    });
  };

  activeMapHandle = mountRouteMap(canvas, {
    bus,
    route,
    selectedStopId: selectedInitial,
    onSelectStop: (id) => setSelectedStopUI(id),
  });

  stopLocationListener = onLocationUpdate((payload) => {
    if (normalizeBusNumber(payload?.busNumber) !== normalizeBusNumber(bus.busNumber)) return;
    if (activeMapHandle && typeof activeMapHandle.updateBusLocation === 'function') {
      activeMapHandle.updateBusLocation(payload.location, bus);
    }
    const overlay = root.querySelector('#map-status-overlay');
    if (overlay && payload.location) {
      overlay.innerHTML = `<strong>${escapeHtml(formatLocationStatus(payload.location.status))}</strong><span aria-hidden="true"> · </span><span>Updated ${escapeHtml(formatRelativeTime(payload.location.lastUpdated))}</span>`;
    }
  });

  root.querySelectorAll('[data-stop-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.stopBtn;
      setSelectedStopUI(id);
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

  const draw = () => {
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
                      <label for="et-ref" class="form-label">Passenger reference / ticket reference<span class="form-label__req">*</span></label>
                      <input id="et-ref" name="passengerRef" class="input mono" required placeholder="${bus.type === 'Private' ? 'e.g. BKG-8842-104' : 'e.g. TKT-4021-552'}" />
                      <span class="form-hint">Kept separate from the generated Request Reference ID.</span>
                      <span class="form-error" data-err="passengerRef" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="et-bus" class="form-label">Bus number</label>
                      <input id="et-bus" name="busNumber" class="input mono" value="${escapeHtml(bus.busNumber)}" readonly />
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
                    <button type="submit" id="et-submit-btn" class="btn btn--primary btn--lg">Send Request</button>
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

      const data = {
        passengerName: form.passengerName.value.trim(),
        passengerRef: form.passengerRef.value.trim(),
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
        setFieldError('passengerRef', 'Enter a valid ticket or booking reference.');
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
        showToast({
          title: 'Request sent',
          message: `Request Reference: ${submittedResult.requestId}`,
          type: 'success',
        });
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

  const draw = () => {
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
                      <label for="emg-bus" class="form-label">Bus number</label>
                      <input id="emg-bus" class="input mono" value="${escapeHtml(bus.busNumber)}" readonly />
                    </div>

                    <div class="form-field">
                      <label for="emg-name" class="form-label">Passenger name or reference<span class="form-label__req">*</span></label>
                      <input id="emg-name" name="passengerName" class="input" required placeholder="Name or ticket / booking ID" />
                      <span class="form-error" data-err="passengerName" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="emg-ref" class="form-label">Ticket / Booking Reference (optional)</label>
                      <input id="emg-ref" name="passengerRef" class="input mono" placeholder="e.g. TKT-4021-552" />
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
                    <button type="submit" id="emg-submit-btn" class="btn btn--danger btn--lg">Submit Emergency Report</button>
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
      const passengerRef = form.passengerRef.value.trim();

      let valid = true;
      ['category', 'passengerName', 'description'].forEach((k) => {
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
        el.textContent = 'Enter your name or ticket reference.';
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
        showToast({
          title: 'Emergency report recorded',
          message: `Reference: ${submitted.requestId}`,
          type: 'warning',
        });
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
          <h1 style="font-size:var(--text-2xl); color:var(--color-navy);">Contact GoRoute Support</h1>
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
      showToast({
        title: 'Message submitted',
        message: `Reference ${saved.id} sent to fleet administrators.`,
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

/* ---------- 6. Separate Privacy Policy Page (Accordion) ---------- */
export function renderPrivacyPage(root) {
  destroyMap();
  const sections = [
    {
      title: '1. Information Collected',
      body: 'GoRoute collects only the information needed to deliver bus lookup, route guidance, extra-time requests, and emergency reporting: bus numbers entered, passenger name and reference submitted on assistance forms, and operational staff records managed by authorized administrators.',
    },
    {
      title: '2. Camera Permission',
      body: 'Camera access is requested solely when a passenger taps Scan Bus QR Code. GoRoute does not record, upload, or retain video frames. If permission is denied, manual bus-number entry remains fully available.',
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
      body: 'Passwords and auth tokens are never stored in browser localStorage. Server endpoints and Firebase Authentication enforce hashed credentials, signed session verification, and role-based access control.',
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
            Clear explanation of how GoRoute handles passenger, camera, location, and staff data.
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
