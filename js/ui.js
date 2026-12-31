/**
 * GoRoute Reusable UI Components
 * Toasts, Modals, Confirmation Dialogs, Loaders, Bus Animation, QR SVG, and Leaflet/SVG Map.
 */
import { icons } from './icons.js';
import { escapeHtml } from './utils.js';

/* ---------- Toast Manager ---------- */
export function showToast({ title, message = '', type = 'info', duration = 4500 } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;

  const iconMap = {
    success: icons.checkCircle(18),
    warning: icons.alert(18),
    danger: icons.xCircle(18),
    info: icons.info(18),
  };

  const el = document.createElement('div');
  el.className = `toast show toast--${type}`;
  el.setAttribute('role', type === 'danger' ? 'alert' : 'status');
  el.innerHTML = `
    <span class="toast__icon">${iconMap[type] || iconMap.info}</span>
    <div class="toast__content">
      <div class="toast__title">${escapeHtml(title)}</div>
      ${message ? `<div class="toast__msg">${escapeHtml(message)}</div>` : ''}
    </div>
    <button type="button" class="toast__close" aria-label="Dismiss notification">${icons.x(15)}</button>
  `;

  const remove = () => {
    if (!el.parentNode) return;
    el.style.opacity = '0';
    el.style.transform = 'translateX(10px)';
    setTimeout(() => el.remove(), 160);
  };

  el.querySelector('.toast__close').addEventListener('click', remove);
  root.appendChild(el);
  if (duration > 0) setTimeout(remove, duration);
}

/* ---------- Modal Manager ---------- */
let activeModalClose = null;

export function closeModal() {
  if (activeModalClose) {
    activeModalClose();
  }
}

export function openModal({
  title,
  bodyHtml,
  size = 'md',
  footerButtons = [],
  onMount = null,
}) {
  closeModal();
  const root = document.getElementById('modal-root');
  if (!root) return () => {};

  const prevFocus = document.activeElement;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal ${size === 'lg' ? 'modal--lg' : ''}" role="dialog" aria-modal="true" aria-labelledby="gr-modal-title">
      <div class="modal__header">
        <h2 id="gr-modal-title" class="modal__title">${escapeHtml(title)}</h2>
        <button type="button" class="btn btn--ghost btn--icon btn--sm" data-modal-close aria-label="Close dialog">${icons.x(16)}</button>
      </div>
      <div class="modal__body">${bodyHtml}</div>
      ${
        footerButtons.length
          ? `<div class="modal__footer">
              ${footerButtons
                .map(
                  (btn, idx) =>
                    `<button type="button" class="btn ${btn.variant || 'btn--secondary'}" data-modal-btn="${idx}">${escapeHtml(btn.label)}</button>`
                )
                .join('')}
            </div>`
          : ''
      }
    </div>
  `;

  const handleKey = (e) => {
    if (e.key === 'Escape') cleanup();
  };

  const cleanup = () => {
    document.removeEventListener('keydown', handleKey);
    backdrop.remove();
    activeModalClose = null;
    if (prevFocus && typeof prevFocus.focus === 'function') {
      prevFocus.focus();
    }
  };

  activeModalClose = cleanup;

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) cleanup();
  });

  backdrop.querySelector('[data-modal-close]').addEventListener('click', cleanup);

  footerButtons.forEach((btn, idx) => {
    const el = backdrop.querySelector(`[data-modal-btn="${idx}"]`);
    if (!el) return;
    el.addEventListener('click', async () => {
      if (typeof btn.onClick === 'function') {
        const result = await btn.onClick(backdrop, cleanup);
        if (result !== false && !btn.keepOpen) cleanup();
      } else {
        cleanup();
      }
    });
  });

  root.appendChild(backdrop);
  document.addEventListener('keydown', handleKey);

  if (typeof onMount === 'function') {
    onMount(backdrop, cleanup);
  }

  const firstFocusable = backdrop.querySelector('input, select, textarea, button[data-modal-btn]');
  if (firstFocusable) firstFocusable.focus();

  return cleanup;
}

export function showAlertModal({ title, message, buttonLabel = 'Understood' }) {
  return openModal({
    title,
    bodyHtml: `<p>${escapeHtml(message)}</p>`,
    footerButtons: [{ label: buttonLabel, variant: 'btn--primary' }],
  });
}

export function showConfirmModal({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'btn--primary',
  onConfirm,
}) {
  return openModal({
    title,
    bodyHtml: `<p>${escapeHtml(message)}</p>`,
    footerButtons: [
      { label: cancelLabel, variant: 'btn--secondary' },
      {
        label: confirmLabel,
        variant,
        onClick: async () => {
          if (onConfirm) await onConfirm();
        },
      },
    ],
  });
}

/* ---------- Loaders ---------- */
export function setButtonLoading(button, isLoading, loadingText = 'Processing...') {
  if (!button) return;
  if (isLoading) {
    if (!button.dataset.origHtml) button.dataset.origHtml = button.innerHTML;
    button.disabled = true;
    button.classList.remove('is-success', 'is-error-shake');
    button.classList.add('is-loading');
    button.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${escapeHtml(loadingText)}</span>`;
  } else {
    button.disabled = false;
    button.classList.remove('is-loading', 'is-success');
    if (button.dataset.origHtml) {
      button.innerHTML = button.dataset.origHtml;
      delete button.dataset.origHtml;
    }
  }
}

export function setButtonSuccess(button, successText = 'Sent') {
  if (!button) return;
  if (!button.dataset.origHtml) button.dataset.origHtml = button.innerHTML;
  button.disabled = true;
  button.classList.remove('is-loading', 'is-error-shake');
  button.classList.add('btn--load-check', 'is-success');
  button.innerHTML = `
    <svg class="btn-check-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path class="btn-check-svg__path" d="M20 6L9 17l-5-5"/>
    </svg>
    <span>${escapeHtml(successText)}</span>
  `;
}

export function triggerButtonShake(button, durationMs = 680) {
  if (!button) return;
  button.classList.remove('is-loading', 'is-success', 'is-error-shake');
  // Force reflow so rapid repeated errors replay the shake animation.
  void button.offsetWidth;
  button.classList.add('is-error-shake');
  const clear = () => {
    button.classList.remove('is-error-shake');
  };
  button.addEventListener('animationend', () => {
    window.setTimeout(clear, 180);
  }, { once: true });
  window.setTimeout(clear, durationMs);
}

export function showFullscreenLoader(text = 'Refreshing location data...') {
  const el = document.getElementById('fullscreen-loader');
  const label = document.getElementById('fullscreen-loader-text');
  if (label) label.textContent = text;
  if (el) el.hidden = false;
}

export function hideFullscreenLoader() {
  const el = document.getElementById('fullscreen-loader');
  if (el) el.hidden = true;
}

export function showPaymentBusLoader(text = 'Verifying payment...') {
  let el = document.getElementById('payment-bus-loader');
  if (!el) {
    el = document.createElement('div');
    el.id = 'payment-bus-loader';
    el.className = 'payment-bus-loader';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.innerHTML = `
      <div class="payment-bus-loader__card">
        <div class="payment-bus-loader__brand">Go Route</div>
        <div class="payment-bus-loader__stage" aria-hidden="true">
          <div class="payment-bus-loader__clouds">
            <span class="payment-bus-loader__cloud payment-bus-loader__cloud--1"></span>
            <span class="payment-bus-loader__cloud payment-bus-loader__cloud--2"></span>
          </div>
          <div class="payment-bus-loader__bus-wrap">
            <svg class="payment-bus-loader__bus" viewBox="0 0 112 52" width="112" height="52" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="gr-pay-beam" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.55"/>
                  <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
                </linearGradient>
              </defs>
              <polygon class="payment-bus-loader__beam" points="94,30 112,24 112,41 94,37" fill="url(#gr-pay-beam)"/>
              <rect x="6" y="10" width="84" height="29" rx="6" fill="#17365D"/>
              <path d="M78 10h6a6 6 0 0 1 6 6v17a6 6 0 0 1-6 6h-6z" fill="#245B8F"/>
              <rect x="13" y="15" width="14" height="10" rx="2" fill="#DCE8F3"/>
              <rect x="30" y="15" width="14" height="10" rx="2" fill="#DCE8F3"/>
              <rect x="47" y="15" width="14" height="10" rx="2" fill="#DCE8F3"/>
              <rect x="64" y="15" width="12" height="10" rx="2" fill="#DCE8F3"/>
              <rect x="79" y="15" width="8" height="12" rx="1.5" fill="#EAF1F7"/>
              <rect x="6" y="29.5" width="84" height="2.6" fill="#3B82C4"/>
              <rect class="payment-bus-loader__headlight" x="86" y="31.5" width="4" height="3.5" rx="1" fill="#FBBF24"/>
              <rect class="payment-bus-loader__hazard" x="6" y="31.5" width="3.5" height="3.5" rx="1" fill="#EF4444"/>
              <g class="payment-bus-loader__wheel">
                <circle cx="25" cy="40" r="6.2" fill="#1E293B"/>
                <circle cx="25" cy="40" r="2.7" fill="#E2E8F0"/>
                <line x1="25" y1="35.2" x2="25" y2="44.8" stroke="#64748B" stroke-width="1"/>
              </g>
              <g class="payment-bus-loader__wheel">
                <circle cx="71" cy="40" r="6.2" fill="#1E293B"/>
                <circle cx="71" cy="40" r="2.7" fill="#E2E8F0"/>
                <line x1="71" y1="35.2" x2="71" y2="44.8" stroke="#64748B" stroke-width="1"/>
              </g>
            </svg>
          </div>
          <div class="payment-bus-loader__barrier">
            <svg viewBox="0 0 38 42" width="38" height="42" xmlns="http://www.w3.org/2000/svg">
              <rect x="4" y="12" width="30" height="11" rx="2" fill="#DC2626"/>
              <polygon points="10,12 16,12 12,23 6,23" fill="#FFFFFF"/>
              <polygon points="22,12 28,12 24,23 18,23" fill="#FFFFFF"/>
              <rect x="8" y="23" width="3.5" height="17" fill="#475569"/>
              <rect x="26.5" y="23" width="3.5" height="17" fill="#475569"/>
              <circle class="payment-bus-loader__beacon" cx="19" cy="9" r="3.5" fill="#F59E0B"/>
            </svg>
          </div>
          <div class="payment-bus-loader__impact">
            <span class="payment-bus-loader__smoke payment-bus-loader__smoke--1"></span>
            <span class="payment-bus-loader__smoke payment-bus-loader__smoke--2"></span>
            <span class="payment-bus-loader__smoke payment-bus-loader__smoke--3"></span>
            <span class="payment-bus-loader__spark payment-bus-loader__spark--1"></span>
            <span class="payment-bus-loader__spark payment-bus-loader__spark--2"></span>
            <span class="payment-bus-loader__spark payment-bus-loader__spark--3"></span>
          </div>
          <div class="payment-bus-loader__road"></div>
        </div>
        <p id="payment-bus-loader-text" class="payment-bus-loader__text"></p>
        <p id="payment-bus-loader-sub" class="payment-bus-loader__sub">Please keep this window open while we confirm your seat.</p>
        <div id="payment-bus-loader-actions" class="payment-bus-loader__actions" hidden>
          <button type="button" id="payment-bus-loader-close" class="btn btn--primary btn--sm">Try Again</button>
        </div>
      </div>
    `;
    document.body.appendChild(el);
  }
  el.classList.remove('is-crashed');
  el.setAttribute('aria-busy', 'true');
  const label = el.querySelector('#payment-bus-loader-text');
  const sub = el.querySelector('#payment-bus-loader-sub');
  const actions = el.querySelector('#payment-bus-loader-actions');
  if (label) label.textContent = text;
  if (sub) sub.textContent = 'Please keep this window open while we confirm your seat.';
  if (actions) actions.hidden = true;
  el.hidden = false;
}

export function updatePaymentBusLoader(text) {
  const el = document.getElementById('payment-bus-loader');
  if (!el || el.hidden) {
    showPaymentBusLoader(text);
    return;
  }
  el.classList.remove('is-crashed');
  const label = el.querySelector('#payment-bus-loader-text');
  if (label) label.textContent = text;
}

export function showPaymentBusCrash(title = 'Payment Failed', detail = 'Your payment could not be completed. No seat was booked.', buttonLabel = 'Try Again') {
  showPaymentBusLoader(title);
  const el = document.getElementById('payment-bus-loader');
  if (!el) return;
  el.classList.remove('is-crashed');
  // Trigger reflow so the crash animation replays cleanly on repeated failures.
  void el.offsetWidth;
  el.classList.add('is-crashed');
  el.setAttribute('aria-busy', 'false');

  const label = el.querySelector('#payment-bus-loader-text');
  const sub = el.querySelector('#payment-bus-loader-sub');
  const actions = el.querySelector('#payment-bus-loader-actions');
  const closeBtn = el.querySelector('#payment-bus-loader-close');
  if (label) label.textContent = title;
  if (sub) sub.textContent = detail;
  if (closeBtn) {
    closeBtn.textContent = buttonLabel;
    closeBtn.onclick = () => hidePaymentBusLoader();
  }
  if (actions) actions.hidden = false;
}

export function hidePaymentBusLoader() {
  const el = document.getElementById('payment-bus-loader');
  if (!el) return;
  el.classList.remove('is-crashed');
  el.hidden = true;
}

export function renderBusSkeleton() {
  return `
    <div class="card stack-md" aria-busy="true" aria-label="Loading bus information">
      <div class="skeleton skeleton--title"></div>
      <div class="skeleton skeleton--line-sm"></div>
      <div class="form-grid">
        <div class="skeleton skeleton--block"></div>
        <div class="skeleton skeleton--block"></div>
      </div>
      <div class="skeleton skeleton--line"></div>
      <div class="skeleton skeleton--line-sm"></div>
    </div>
  `;
}

/* ---------- Brand Mark ---------- */
export function renderBrand({ light = false, href = '#/' } = {}) {
  return `
    <a class="brand ${light ? 'brand--light' : ''}" href="${escapeHtml(href)}">
      <span class="brand__mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="4" y="4" width="16" height="13" rx="2"/>
          <path d="M4 11h16"/>
          <path d="M8 17v2.5"/>
          <path d="M16 17v2.5"/>
        </svg>
      </span>
      <span>Go Route</span>
    </a>
  `;
}

/* ---------- Professional Smooth Bus Movement Animation ---------- */
export function renderBusAnimation(bus) {
  const isMoving = bus.active && bus.location?.status === 'live';
  const label =
    bus.location?.status === 'live'
      ? 'Vehicle in motion along route'
      : bus.location?.status === 'stale'
        ? 'Showing last known corridor position'
        : 'Live movement paused — no active GPS signal';

  return `
    <section class="bus-track-card" aria-label="Route movement indicator">
      <div class="bus-track__meta">
        <span>${escapeHtml(bus.origin)}</span>
        <span class="text-xs">${escapeHtml(label)}</span>
        <span>${escapeHtml(bus.destination)}</span>
      </div>
      <div class="bus-track">
        <div class="bus-track__lane ${isMoving ? '' : 'is-stationary'}" aria-hidden="true">
          <div class="bus-track__vehicle">
            <svg viewBox="0 0 92 42" width="74" height="34" xmlns="http://www.w3.org/2000/svg">
              <rect x="4" y="7" width="80" height="26" rx="4" fill="#17365D"/>
              <path d="M74 7h6a4 4 0 0 1 4 4v18a4 4 0 0 1-4 4h-6z" fill="#245B8F"/>
              <rect x="10" y="12" width="13" height="9" rx="1.5" fill="#DCE8F3"/>
              <rect x="26" y="12" width="13" height="9" rx="1.5" fill="#DCE8F3"/>
              <rect x="42" y="12" width="13" height="9" rx="1.5" fill="#DCE8F3"/>
              <rect x="58" y="12" width="13" height="9" rx="1.5" fill="#DCE8F3"/>
              <rect x="74" y="12" width="7" height="11" rx="1.2" fill="#EAF1F7"/>
              <rect x="4" y="25" width="80" height="2.2" fill="#245B8F"/>
              <rect x="81" y="27" width="3" height="3" rx="0.5" fill="#D99424"/>
              <g class="bus-track__wheel">
                <circle cx="22" cy="34" r="5.5" fill="#202B36"/>
                <circle cx="22" cy="34" r="2.2" fill="#DCE2E8"/>
              </g>
              <g class="bus-track__wheel">
                <circle cx="67" cy="34" r="5.5" fill="#202B36"/>
                <circle cx="67" cy="34" r="2.2" fill="#DCE2E8"/>
              </g>
            </svg>
          </div>
        </div>
        <div class="bus-track__road"></div>
        <div class="bus-track__stops" aria-hidden="true">
          <span class="bus-track__stop-dot"></span>
          <span class="bus-track__stop-dot"></span>
          <span class="bus-track__stop-dot"></span>
        </div>
      </div>
    </section>
  `;
}

/* ---------- Deterministic SVG QR Generator (for Admin & Download) ---------- */
export function generateBusQrSvg(busNumber, busType = 'Bus') {
  const payload = `GOROUTE:${busNumber}`;
  const size = 21;
  const cell = 8;
  const margin = 16;
  const total = size * cell + margin * 2;

  // Hash helper for deterministic module pattern
  let seed = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    seed ^= payload.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const nextBit = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % 2 === 0;
  };

  const isFinder = (r, c) =>
    (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);

  let rects = '';
  const drawFinder = (r0, c0) => {
    const x = margin + c0 * cell;
    const y = margin + r0 * cell;
    rects += `<rect x="${x}" y="${y}" width="${7 * cell}" height="${7 * cell}" fill="#17365D"/>`;
    rects += `<rect x="${x + cell}" y="${y + cell}" width="${5 * cell}" height="${5 * cell}" fill="#FFFFFF"/>`;
    rects += `<rect x="${x + 2 * cell}" y="${y + 2 * cell}" width="${3 * cell}" height="${3 * cell}" fill="#17365D"/>`;
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (isFinder(r, c)) continue;
      if (r === 6 || c === 6) {
        if ((r + c) % 2 === 0) {
          rects += `<rect x="${margin + c * cell}" y="${margin + r * cell}" width="${cell}" height="${cell}" fill="#17365D"/>`;
        }
        continue;
      }
      if (nextBit()) {
        rects += `<rect x="${margin + c * cell}" y="${margin + r * cell}" width="${cell}" height="${cell}" fill="#17365D"/>`;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total + 22}" width="${total}" height="${total + 22}" role="img" aria-label="QR Code for bus ${escapeHtml(busNumber)}">
    <rect width="100%" height="100%" fill="#FFFFFF"/>
    ${rects}
    <text x="${total / 2}" y="${total + 12}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" font-weight="600" fill="#17365D">${escapeHtml(busNumber)} · ${escapeHtml(busType)}</text>
  </svg>`;
}

/* ---------- Interactive Route Map (Leaflet + OpenStreetMap with crisp SVG fallback) ---------- */
export function mountRouteMap(container, { bus, route, selectedStopId = null, onSelectStop = null }) {
  if (!container) return { highlightStop() {}, updateBusLocation() {}, recenter() {}, zoomIn() {}, zoomOut() {}, destroy() {} };

  const stops = route?.stops || [];
  const hasCoords = stops.some((s) => typeof s.lat === 'number' && typeof s.lng === 'number');
  const loc = bus.location || {};
  const hasBusCoord =
    (loc.status === 'live' || loc.status === 'stale') &&
    typeof loc.lat === 'number' &&
    typeof loc.lng === 'number';

  // Prefer Leaflet when available and online
  if (typeof window.L !== 'undefined' && hasCoords && navigator.onLine) {
    try {
      container.innerHTML = '';
      const mapEl = document.createElement('div');
      mapEl.style.width = '100%';
      mapEl.style.height = '100%';
      container.appendChild(mapEl);

      const L = window.L;
      const validStops = stops.filter((s) => typeof s.lat === 'number' && typeof s.lng === 'number');
      const latlngs = validStops.map((s) => [s.lat, s.lng]);

      const map = L.map(mapEl, { zoomControl: false, attributionControl: true });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18,
        attribution: '&copy; OpenStreetMap',
      }).addTo(map);

      if (latlngs.length >= 2) {
        L.polyline(latlngs, { color: '#245B8F', weight: 4, opacity: 0.85 }).addTo(map);
        map.fitBounds(latlngs, { padding: [36, 36] });
      } else if (latlngs.length === 1) {
        map.setView(latlngs[0], 13);
      }

      const stopMarkers = new Map();
      validStops.forEach((stop, idx) => {
        const isEnd = idx === 0 || idx === validStops.length - 1;
        const color =
          stop.id === selectedStopId
            ? '#D99424'
            : stop.state === 'completed'
              ? '#248653'
              : stop.state === 'current'
                ? '#245B8F'
                : isEnd
                  ? '#17365D'
                  : '#687586';
        const marker = L.circleMarker([stop.lat, stop.lng], {
          radius: stop.id === selectedStopId ? 9 : isEnd ? 8 : 6,
          fillColor: color,
          color: '#FFFFFF',
          weight: 2,
          fillOpacity: 1,
        })
          .addTo(map)
          .bindPopup(`<strong>${escapeHtml(stop.name)}</strong><br/>ETA: ${escapeHtml(stop.eta || 'N/A')}`);

        marker.on('click', () => {
          if (onSelectStop) onSelectStop(stop.id);
        });
        stopMarkers.set(stop.id, marker);
      });

      let busMarker = null;
      if (hasBusCoord) {
        busMarker = L.circleMarker([loc.lat, loc.lng], {
          radius: 10,
          fillColor: '#17365D',
          color: '#FFFFFF',
          weight: 3,
          fillOpacity: 1,
        })
          .addTo(map)
          .bindPopup(`<strong>${escapeHtml(bus.displayCode || bus.busNumber)}</strong><br/>Status: ${escapeHtml(loc.status)}`);
      }

      let destroyed = false;
      const isMapAlive = () => !destroyed && Boolean(map._mapPane) && Boolean(mapEl.isConnected);

      const resizeTimer = setTimeout(() => {
        if (!isMapAlive()) return;
        try {
          map.invalidateSize();
        } catch {
          // Map was torn down during resize check
        }
      }, 120);

      return {
        highlightStop(stopId) {
          if (!isMapAlive()) return;
          stopMarkers.forEach((marker, id) => {
            const st = validStops.find((s) => s.id === id);
            const active = id === stopId;
            marker.setStyle({
              radius: active ? 10 : 6,
              fillColor: active ? '#D99424' : st?.state === 'completed' ? '#248653' : '#245B8F',
            });
            if (active) {
              marker.openPopup();
              map.panTo(marker.getLatLng(), { animate: true });
            }
          });
        },
        updateBusLocation(nextLoc, nextBus = bus) {
          if (!isMapAlive() || !nextLoc || typeof nextLoc.lat !== 'number' || typeof nextLoc.lng !== 'number') return;
          const isAi = nextLoc.status === 'ai-estimated' || nextLoc.isAiEstimate === true;
          const rawLabel = String(nextLoc.currentLabel || '').trim();
          const safeLabel = /^Live GPS\s*\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)$/i.test(rawLabel)
            ? 'Live GPS signal active'
            : rawLabel;
          const statusTitle = isAi ? 'AI Auto-Estimate (Staff GPS Off)' : String(nextLoc.status || 'live');
          const markerColor = isAi ? '#4F46E5' : '#17365D';
          const label = `<strong>${escapeHtml(nextBus?.displayCode || nextBus?.busNumber || bus.busNumber)}</strong><br/>Status: ${escapeHtml(statusTitle)}${safeLabel ? `<br/>${escapeHtml(safeLabel)}` : ''}`;
          if (busMarker) {
            busMarker.setLatLng([nextLoc.lat, nextLoc.lng]);
            busMarker.setStyle({
              fillColor: markerColor,
              color: '#FFFFFF',
              weight: 3,
              dashArray: isAi ? '3 3' : null,
            });
            busMarker.setPopupContent(label);
          } else {
            busMarker = L.circleMarker([nextLoc.lat, nextLoc.lng], {
              radius: 10,
              fillColor: markerColor,
              color: '#FFFFFF',
              weight: 3,
              fillOpacity: 1,
              dashArray: isAi ? '3 3' : null,
            })
              .addTo(map)
              .bindPopup(label);
          }
        },
        recenter() {
          if (!isMapAlive()) return;
          if (busMarker) map.setView(busMarker.getLatLng(), 13, { animate: true });
          else if (latlngs.length >= 2) map.fitBounds(latlngs, { padding: [36, 36] });
        },
        zoomIn() {
          if (!isMapAlive()) return;
          map.zoomIn();
        },
        zoomOut() {
          if (!isMapAlive()) return;
          map.zoomOut();
        },
        destroy() {
          if (destroyed) return;
          destroyed = true;
          clearTimeout(resizeTimer);
          try {
            if (map._container) map.remove();
          } catch {
            // ignore already-removed map container
          }
        },
      };
    } catch {
      // fall through to built-in SVG route schematic
    }
  }

  // Graceful schematic SVG fallback (never fakes live GPS coordinates)
  let currentSelected = selectedStopId;
  const renderSvgFallback = () => {
    const w = 640;
    const h = 360;
    const padX = 64;
    const pts = stops.map((s, idx) => {
      const t = stops.length > 1 ? idx / (stops.length - 1) : 0.5;
      const x = padX + t * (w - padX * 2);
      const y = h * 0.56 - Math.sin(t * Math.PI) * 58 + (idx % 2 === 0 ? 12 : -8);
      return { ...s, x, y };
    });

    const pathD = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');

    const busPt = hasBusCoord
      ? pts.find((p) => p.state === 'current') || pts[Math.floor(pts.length / 2)]
      : null;

    container.innerHTML = `
      <svg class="svg-map" viewBox="0 0 ${w} ${h}" role="img" aria-label="Schematic route map for ${escapeHtml(bus.displayCode || bus.busNumber)}">
        <rect width="${w}" height="${h}" fill="#EEF2F6"/>
        <g stroke="#DCE2E8" stroke-width="1">
          ${[60, 120, 180, 240, 300].map((y) => `<line x1="0" y1="${y}" x2="${w}" y2="${y}"/>`).join('')}
          ${[80, 160, 240, 320, 400, 480, 560].map((x) => `<line x1="${x}" y1="0" x2="${x}" y2="${h}"/>`).join('')}
        </g>
        <path d="${pathD}" fill="none" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="${pathD}" fill="none" stroke="#245B8F" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
        ${pts
          .map((p, idx) => {
            const active = p.id === currentSelected;
            const fill = active
              ? '#D99424'
              : p.state === 'completed'
                ? '#248653'
                : p.state === 'current'
                  ? '#245B8F'
                  : '#FFFFFF';
            const stroke = active ? '#17365D' : p.state === 'completed' ? '#248653' : '#17365D';
            const labelY = idx % 2 === 0 ? p.y + 24 : p.y - 16;
            return `
              <g data-stop-id="${escapeHtml(p.id)}" style="cursor:pointer;">
                <circle cx="${p.x}" cy="${p.y}" r="${active ? 10 : 7}" fill="${fill}" stroke="${stroke}" stroke-width="2.5"/>
                <text x="${p.x}" y="${labelY}" text-anchor="middle" font-family="Inter, sans-serif" font-size="11" font-weight="${active ? '700' : '500'}" fill="#202B36">${escapeHtml(p.name.length > 18 ? `${p.name.slice(0, 16)}…` : p.name)}</text>
              </g>
            `;
          })
          .join('')}
        ${
          busPt
            ? `<g transform="translate(${busPt.x - 14}, ${busPt.y - 36})">
                 <rect width="28" height="20" rx="4" fill="${loc.status === 'ai-estimated' ? '#4F46E5' : '#17365D'}"/>
                 <rect x="4" y="4" width="20" height="7" rx="1" fill="#DCE8F3"/>
                 <circle cx="8" cy="20" r="2.5" fill="#202B36"/>
                 <circle cx="20" cy="20" r="2.5" fill="#202B36"/>
               </g>`
            : ''
        }
        <text x="16" y="24" font-family="Inter, sans-serif" font-size="11" fill="#687586">Schematic corridor view (OpenStreetMap tiles unavailable offline)</text>
      </svg>
    `;

    container.querySelectorAll('[data-stop-id]').forEach((node) => {
      node.addEventListener('click', () => {
        currentSelected = node.dataset.stopId;
        renderSvgFallback();
        if (onSelectStop) onSelectStop(currentSelected);
      });
    });
  };

  renderSvgFallback();
  return {
    highlightStop(stopId) {
      currentSelected = stopId;
      renderSvgFallback();
    },
    updateBusLocation(nextLoc) {
      if (nextLoc) {
        loc.status = nextLoc.status || 'live';
        loc.lat = nextLoc.lat;
        loc.lng = nextLoc.lng;
        renderSvgFallback();
      }
    },
    recenter() {},
    zoomIn() {},
    zoomOut() {},
    destroy() {},
  };
}
