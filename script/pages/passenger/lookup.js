/**
 * Passenger Home / Unified Role-Based Login & Bus Lookup Page
 */
import { getBusDetailsSync, lookupBus } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { openModal, showToast } from '../../core/ui.js';
import { normalizeBusNumber } from '../../core/utils.js';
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
