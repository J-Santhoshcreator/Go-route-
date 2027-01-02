/**
 * Passenger Home / Unified Role-Based Login & Bus Lookup Page
 */
import { computeSeatFare, getBusDetailsSync, lookupBus } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { isWalkInBus } from '../../core/transit.js';
import { openModal, showToast } from '../../core/ui.js';
import { escapeHtml, normalizeBusNumber } from '../../core/utils.js';
import { renderUnifiedLoginCard } from '../login.js';
import { destroyMap, renderPassengerLayout } from './shared.js';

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
              <span>Passengers sign in with their Ticket or Booking Number. On <strong>Walk-In buses</strong>, scan the onboard QR code to enter your stops and book a QR ticket right here. Staff &amp; Admins select their role tab to sign in.</span>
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

function extractBusInfoFromQr(raw) {
  const text = String(raw || '').trim();
  if (!text) return { busNumber: '', fromStop: '', toStop: '' };

  let busPart = text.replace(/^GOROUTE:/i, '');
  let fromStop = '';
  let toStop = '';

  const hashRouteMatch = text.match(/#\/(?:bus|book)\/([^/?#]+)(?:\?([^#]*))?/i);
  if (hashRouteMatch) {
    busPart = decodeURIComponent(hashRouteMatch[1] || '');
    const params = new URLSearchParams(hashRouteMatch[2] || '');
    fromStop = params.get('from') || '';
    toStop = params.get('to') || '';
  } else if (/^https?:\/\//i.test(text) || text.includes('?')) {
    try {
      const parsedUrl = new URL(text, window.location.origin);
      const qBus = parsedUrl.searchParams.get('bus');
      if (qBus) busPart = qBus;
      fromStop = parsedUrl.searchParams.get('from') || '';
      toStop = parsedUrl.searchParams.get('to') || '';
    } catch {
      // fall back to normalized raw string
    }
  }

  return {
    busNumber: normalizeBusNumber(busPart),
    fromStop: fromStop.trim(),
    toStop: toStop.trim(),
  };
}

function getOrderedStopNames(bus) {
  const stops = Array.isArray(bus?.route?.stops) ? bus.route.stops : [];
  const names = stops.map((s) => String(s?.name || '').trim()).filter(Boolean);
  if (names.length >= 2) return names;
  const fallback = [String(bus?.origin || '').trim(), String(bus?.destination || '').trim()].filter(Boolean);
  return Array.from(new Set(fallback));
}

function matchStopIndex(names, target, startIdx = 0) {
  const q = String(target || '').trim().toLowerCase();
  if (!q) return -1;
  for (let i = startIdx; i < names.length; i += 1) {
    if (names[i].toLowerCase() === q) return i;
  }
  for (let i = startIdx; i < names.length; i += 1) {
    if (names[i].toLowerCase().includes(q)) return i;
  }
  return -1;
}

function openQrScannerModal(navigate) {
  let mediaStream = null;
  let scanTimer = null;
  let isResolving = false;

  const stopCamera = () => {
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
  };

  openModal({
    title: 'Scan Bus QR Code',
    bodyHtml: `
      <div id="qr-modal-content">
        <div id="qr-scan-step" class="stack-md">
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
              <button type="button" id="qr-manual-go" class="btn btn--primary">Continue</button>
            </div>
          </div>
        </div>
        <div id="qr-stops-step" class="stack-md" hidden></div>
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
      const scanStep = backdrop.querySelector('#qr-scan-step');
      const stopsStep = backdrop.querySelector('#qr-stops-step');
      const viewport = backdrop.querySelector('#qr-viewport');
      const statusText = backdrop.querySelector('#qr-status-text');
      const manualInput = backdrop.querySelector('#qr-manual-input');
      const manualBtn = backdrop.querySelector('#qr-manual-go');
      const titleEl = backdrop.querySelector('#gr-modal-title');

      const observer = new MutationObserver(() => {
        if (!document.body.contains(backdrop)) {
          stopCamera();
          observer.disconnect();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });

      const startCamera = async () => {
        stopCamera();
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
          if (!document.body.contains(backdrop) || scanStep.hidden) {
            stopCamera();
            return;
          }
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
              if (isResolving || scanStep.hidden) return;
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
            statusText.style.color = '';
          } else {
            statusText.textContent =
              'Camera active. Automatic QR decoding is unavailable in this browser; please enter the printed bus number below.';
            statusText.style.color = '';
          }
        } catch {
          viewport.innerHTML = `<div class="stack-sm" style="padding:18px; text-align:center;">
            ${icons.shield(26)}
            <p class="text-sm font-semibold">Camera permission denied</p>
            <p class="text-xs" style="color:rgba(255,255,255,0.78);">No problem — type the bus number manually below.</p>
          </div>`;
          statusText.textContent = 'Camera access was declined. Use manual bus-number entry below.';
        }
      };

      const showStopSelectionStep = (bus, preFrom = '', preTo = '') => {
        stopCamera();
        const walkIn = isWalkInBus(bus);

        if (!walkIn) {
          if (titleEl) titleEl.textContent = bus.displayCode || bus.busNumber;
          scanStep.hidden = true;
          stopsStep.hidden = false;
          stopsStep.innerHTML = `
            <div class="alert alert--info" style="align-items:flex-start;">
              ${icons.bus(17)}
              <div class="stack-sm" style="gap:2px;">
                <div class="font-semibold">${escapeHtml(bus.displayCode || bus.busNumber)} found</div>
                <div class="text-xs">
                  ${escapeHtml(bus.type || 'Bus')} · ${escapeHtml(bus.origin || 'Origin')} → ${escapeHtml(bus.destination || 'Destination')} · Reserved Booking Bus
                </div>
              </div>
            </div>

            <div class="alert alert--warning" style="align-items:flex-start;">
              ${icons.info(16)}
              <span class="text-xs">QR ticket booking is only available for <strong>Walk-In</strong> buses. For this reserved Booking bus, track it live or pick a seat on the Book Ticket page.</span>
            </div>

            <div class="row-wrap" style="gap:8px;">
              <button type="button" id="qr-view-bus-btn" class="btn btn--primary" style="flex:1;">
                ${icons.mapPin(16)}
                <span>View Live Bus</span>
              </button>
              <button type="button" id="qr-reserved-book-btn" class="btn btn--secondary">
                ${icons.ticket(15)}
                <span>Book Reserved Seat</span>
              </button>
            </div>

            <div style="text-align:center;">
              <button type="button" id="qr-scan-again-btn" class="btn btn--ghost btn--sm">
                ${icons.camera(14)}
                <span>Scan another QR code</span>
              </button>
            </div>
          `;

          stopsStep.querySelector('#qr-view-bus-btn')?.addEventListener('click', () => {
            stopCamera();
            cleanup();
            navigate(`#/bus/${encodeURIComponent(bus.busNumber)}`);
          });

          stopsStep.querySelector('#qr-reserved-book-btn')?.addEventListener('click', () => {
            stopCamera();
            cleanup();
            navigate(`#/book/${encodeURIComponent(bus.busNumber)}`);
          });

          stopsStep.querySelector('#qr-scan-again-btn')?.addEventListener('click', () => {
            if (titleEl) titleEl.textContent = 'Scan Bus QR Code';
            stopsStep.hidden = true;
            stopsStep.innerHTML = '';
            scanStep.hidden = false;
            startCamera();
          });
          return;
        }

        const stopNames = getOrderedStopNames(bus);
        const hasStops = stopNames.length >= 2;

        let boardingIdx = matchStopIndex(stopNames, preFrom, 0);
        if (boardingIdx < 0 || boardingIdx >= stopNames.length - 1) boardingIdx = 0;

        let dropIdx = matchStopIndex(stopNames, preTo, boardingIdx + 1);
        if (dropIdx <= boardingIdx) dropIdx = Math.max(boardingIdx + 1, stopNames.length - 1);

        let selectedBoarding = hasStops ? stopNames[boardingIdx] : (bus.origin || 'Origin');
        let selectedDrop = hasStops ? stopNames[dropIdx] : (bus.destination || 'Destination');
        let selectedPax = 1;

        const buildDropOptions = (fromIdx) =>
          stopNames
            .slice(fromIdx + 1)
            .map(
              (name) =>
                `<option value="${escapeHtml(name)}" ${name === selectedDrop ? 'selected' : ''}>${escapeHtml(name)}</option>`
            )
            .join('');

        const initialUnitFare = computeSeatFare(bus, selectedBoarding, selectedDrop);

        if (titleEl) titleEl.textContent = 'Walk-In QR Ticket · Enter Stops';
        scanStep.hidden = true;
        stopsStep.hidden = false;
        stopsStep.innerHTML = `
          <div class="alert alert--success" style="align-items:flex-start;">
            ${icons.checkCircle(17)}
            <div class="stack-sm" style="gap:2px;">
              <div class="font-semibold">${escapeHtml(bus.displayCode || bus.busNumber)} · Walk-In Bus</div>
              <div class="text-xs">
                ${escapeHtml(bus.type || 'Bus')} · ${escapeHtml(bus.origin || 'Origin')} → ${escapeHtml(bus.destination || 'Destination')} · QR Ticket Booking Open
              </div>
            </div>
          </div>

          <p class="text-sm text-muted">Enter your boarding stop, drop stop, and number of passengers to book your Walk-In QR ticket on this website.</p>

          <div class="form-grid">
            <div class="form-field">
              <label for="qr-boarding-stop" class="form-label">Boarding Stop</label>
              <select id="qr-boarding-stop" class="select">
                ${
                  hasStops
                    ? stopNames
                        .slice(0, stopNames.length - 1)
                        .map(
                          (name) =>
                            `<option value="${escapeHtml(name)}" ${name === selectedBoarding ? 'selected' : ''}>${escapeHtml(name)}</option>`
                        )
                        .join('')
                    : `<option value="${escapeHtml(selectedBoarding)}" selected>${escapeHtml(selectedBoarding)}</option>`
                }
              </select>
            </div>
            <div class="form-field">
              <label for="qr-drop-stop" class="form-label">Drop Stop</label>
              <select id="qr-drop-stop" class="select">
                ${
                  hasStops
                    ? buildDropOptions(boardingIdx)
                    : `<option value="${escapeHtml(selectedDrop)}" selected>${escapeHtml(selectedDrop)}</option>`
                }
              </select>
            </div>
            <div class="form-field">
              <label for="qr-pax-count" class="form-label">Passengers</label>
              <select id="qr-pax-count" class="select">
                <option value="1" selected>1 Passenger</option>
                <option value="2">2 Passengers</option>
                <option value="3">3 Passengers</option>
                <option value="4">4 Passengers</option>
              </select>
            </div>
          </div>

          <div class="bk-selected-timing-strip" style="margin:0;">
            <span id="qr-fare-label">Total Fare (₹${escapeHtml(initialUnitFare)} × 1)</span>
            <strong id="qr-fare-estimate" class="tabular">₹${escapeHtml(initialUnitFare)}</strong>
          </div>

          <div class="row-wrap" style="gap:8px;">
            <button type="button" id="qr-book-ticket-btn" class="btn btn--primary" style="flex:1;">
              ${icons.ticket(16)}
              <span>Book QR Ticket</span>
            </button>
            <button type="button" id="qr-view-bus-btn" class="btn btn--secondary">
              ${icons.mapPin(15)}
              <span>View Live Bus</span>
            </button>
          </div>

          <div style="text-align:center;">
            <button type="button" id="qr-scan-again-btn" class="btn btn--ghost btn--sm">
              ${icons.camera(14)}
              <span>Scan another QR code</span>
            </button>
          </div>
        `;

        const boardingSel = stopsStep.querySelector('#qr-boarding-stop');
        const dropSel = stopsStep.querySelector('#qr-drop-stop');
        const paxSel = stopsStep.querySelector('#qr-pax-count');
        const fareLabelEl = stopsStep.querySelector('#qr-fare-label');
        const fareEl = stopsStep.querySelector('#qr-fare-estimate');

        const refreshFare = () => {
          const unit = computeSeatFare(bus, selectedBoarding, selectedDrop);
          if (fareLabelEl) fareLabelEl.textContent = `Total Fare (₹${unit} × ${selectedPax})`;
          if (fareEl) fareEl.textContent = `₹${unit * selectedPax}`;
        };

        boardingSel?.addEventListener('change', () => {
          selectedBoarding = boardingSel.value;
          if (hasStops && dropSel) {
            const bIdx = Math.max(0, stopNames.indexOf(selectedBoarding));
            const dIdx = stopNames.indexOf(selectedDrop);
            if (dIdx <= bIdx) {
              selectedDrop = stopNames[Math.min(bIdx + 1, stopNames.length - 1)];
            }
            dropSel.innerHTML = buildDropOptions(bIdx);
          }
          refreshFare();
        });

        dropSel?.addEventListener('change', () => {
          selectedDrop = dropSel.value;
          refreshFare();
        });

        paxSel?.addEventListener('change', () => {
          selectedPax = Math.max(1, Math.min(4, Number(paxSel.value) || 1));
          refreshFare();
        });

        stopsStep.querySelector('#qr-book-ticket-btn')?.addEventListener('click', () => {
          if (!selectedBoarding || !selectedDrop || selectedBoarding === selectedDrop) {
            showToast({
              title: 'Select valid stops',
              message: 'Please choose a boarding stop and a later drop stop.',
              type: 'warning',
            });
            return;
          }
          stopCamera();
          cleanup();
          const qs = new URLSearchParams({
            from: selectedBoarding,
            to: selectedDrop,
            qr: '1',
            pax: String(selectedPax),
          }).toString();
          navigate(`#/book/${encodeURIComponent(bus.busNumber)}?${qs}`);
        });

        stopsStep.querySelector('#qr-view-bus-btn')?.addEventListener('click', () => {
          stopCamera();
          cleanup();
          navigate(`#/bus/${encodeURIComponent(bus.busNumber)}`);
        });

        stopsStep.querySelector('#qr-scan-again-btn')?.addEventListener('click', () => {
          if (titleEl) titleEl.textContent = 'Scan Bus QR Code';
          stopsStep.hidden = true;
          stopsStep.innerHTML = '';
          scanStep.hidden = false;
          startCamera();
        });
      };

      const goToBus = async (raw) => {
        if (isResolving) return;
        const { busNumber: cleaned, fromStop, toStop } = extractBusInfoFromQr(raw);
        if (!cleaned) {
          showToast({ title: 'Enter a bus number', message: 'Please enter a valid bus number.', type: 'warning' });
          return;
        }
        isResolving = true;
        try {
          const exists = getBusDetailsSync(cleaned) || (await lookupBus(cleaned));
          if (!exists.qrActive) {
            statusText.textContent = `QR code for ${exists.displayCode} is currently deactivated by administration.`;
            statusText.style.color = 'var(--color-danger)';
            return;
          }
          showStopSelectionStep(exists, fromStop, toStop);
        } catch {
          statusText.textContent = `No bus found matching "${cleaned}". Check the number and try again.`;
          statusText.style.color = 'var(--color-danger)';
        } finally {
          isResolving = false;
        }
      };

      manualBtn.addEventListener('click', () => goToBus(manualInput.value));
      manualInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          goToBus(manualInput.value);
        }
      });

      startCamera();
    },
  });
}
