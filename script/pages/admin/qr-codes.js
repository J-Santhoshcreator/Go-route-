/**
 * Admin QR Code Management Page (Generated SVG + Custom QR Photos)
 */
import { adminSaveBusQrPhoto, adminToggleQr } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { generateBusQrSvg, openModal, showToast } from '../../core/ui.js';
import {
  compressImageFileToDataUrl,
  downloadDataUrlFile,
  downloadTextFile,
  escapeHtml,
  isSafeImageUrl,
} from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function renderQrVisualHtml(bus) {
  const customUrl = String(bus?.qrPhotoUrl || '').trim();
  if (customUrl && isSafeImageUrl(customUrl)) {
    return `<img class="qr-photo-img" src="${escapeHtml(customUrl)}" alt="QR Code photo for ${escapeHtml(bus.displayCode || bus.busNumber)}" />`;
  }
  return generateBusQrSvg(bus.busNumber, bus.type);
}

export function downloadBusQrAsset(bus) {
  const customUrl = String(bus?.qrPhotoUrl || '').trim();
  const safeCustomUrl = customUrl && isSafeImageUrl(customUrl) ? customUrl : '';
  if (safeCustomUrl && safeCustomUrl.startsWith('data:')) {
    const ext = safeCustomUrl.includes('image/png') ? 'png' : 'jpg';
    downloadDataUrlFile(`goroute-qr-${bus.busNumber}.${ext}`, safeCustomUrl);
    showToast({ title: 'QR photo downloaded', message: `goroute-qr-${bus.busNumber}.${ext}`, type: 'success' });
    return;
  }
  if (safeCustomUrl) {
    downloadDataUrlFile(`goroute-qr-${bus.busNumber}`, safeCustomUrl);
    showToast({ title: 'QR photo download started', message: bus.displayCode || bus.busNumber, type: 'success' });
    return;
  }
  downloadTextFile(`goroute-qr-${bus.busNumber}.svg`, generateBusQrSvg(bus.busNumber, bus.type), 'image/svg+xml');
  showToast({ title: 'QR downloaded', message: `goroute-qr-${bus.busNumber}.svg`, type: 'success' });
}

export function openQrPreviewModal(bus, refreshFn) {
  let workingPhotoUrl = String(bus.qrPhotoUrl || '').trim();

  openModal({
    title: `QR Code · ${bus.displayCode || bus.busNumber}`,
    bodyHtml: `
      <div class="stack-md">
        <div class="stack-sm" style="align-items:center; text-align:center;">
          <div id="qr-modal-preview" class="qr-preview" style="width:240px;">${renderQrVisualHtml(bus)}</div>
          <p class="text-sm text-muted">Encodes payload <code class="mono">GOROUTE:${escapeHtml(bus.busNumber)}</code></p>
          <span class="badge ${bus.qrActive ? 'badge--success' : 'badge--danger'}">${bus.qrActive ? 'QR Active' : 'QR Inactive'}</span>
        </div>

        <div class="photo-upload-box">
          <div class="photo-upload-actions">
            <span class="form-label text-xs">QR Photo Option</span>
            <div class="row-wrap">
              <input type="file" id="qr-photo-file" accept="image/*" hidden />
              <button type="button" id="qr-photo-pick-btn" class="btn btn--secondary btn--sm">${icons.camera(14)}<span>Upload QR Photo</span></button>
              <button type="button" id="qr-photo-reset-btn" class="btn btn--ghost btn--sm">Reset to Auto QR</button>
            </div>
            <input id="qr-photo-url" class="input text-xs" value="${escapeHtml(workingPhotoUrl)}" placeholder="Or paste QR image URL (https://...)" />
            <p id="qr-photo-err" class="form-error" hidden></p>
          </div>
        </div>
      </div>
    `,
    onMount: (backdrop) => {
      const previewBox = backdrop.querySelector('#qr-modal-preview');
      const fileInp = backdrop.querySelector('#qr-photo-file');
      const urlInp = backdrop.querySelector('#qr-photo-url');
      const errEl = backdrop.querySelector('#qr-photo-err');

      const updatePreview = (url) => {
        const candidate = String(url || '').trim();
        workingPhotoUrl = candidate && isSafeImageUrl(candidate) ? candidate : '';
        if (previewBox) {
          previewBox.innerHTML = workingPhotoUrl
            ? `<img class="qr-photo-img" src="${escapeHtml(workingPhotoUrl)}" alt="QR Code photo for ${escapeHtml(bus.displayCode || bus.busNumber)}" />`
            : generateBusQrSvg(bus.busNumber, bus.type);
        }
      };

      backdrop.querySelector('#qr-photo-pick-btn')?.addEventListener('click', () => fileInp?.click());
      backdrop.querySelector('#qr-photo-reset-btn')?.addEventListener('click', () => {
        if (urlInp) urlInp.value = '';
        if (fileInp) fileInp.value = '';
        updatePreview('');
      });
      urlInp?.addEventListener('input', () => updatePreview(urlInp.value));
      fileInp?.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        errEl.hidden = true;
        try {
          const dataUrl = await compressImageFileToDataUrl(file, { maxSize: 320, maxChars: 90000 });
          if (urlInp) urlInp.value = dataUrl;
          updatePreview(dataUrl);
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      });
    },
    footerButtons: [
      { label: 'Close', variant: 'btn--secondary' },
      {
        label: bus.qrActive ? 'Deactivate' : 'Activate',
        variant: 'btn--secondary',
        onClick: async () => {
          try {
            await adminToggleQr(bus.id);
            showToast({ title: 'QR status updated', type: 'info' });
            refreshFn?.();
          } catch (err) {
            showToast({ title: 'Update failed', message: err.message, type: 'danger' });
            return false;
          }
        },
      },
      {
        label: 'Download',
        variant: 'btn--secondary',
        onClick: () => {
          downloadBusQrAsset({ ...bus, qrPhotoUrl: workingPhotoUrl });
          return false;
        },
      },
      {
        label: 'Save QR Photo',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const errEl = backdrop.querySelector('#qr-photo-err');
          errEl.hidden = true;
          try {
            const val = String(backdrop.querySelector('#qr-photo-url')?.value || '').trim();
            if (val && !isSafeImageUrl(val)) {
              throw new Error('Enter a valid https:// image link or upload an image file.');
            }
            if (val.length > 100000) {
              throw new Error('QR photo exceeds size limit. Choose a smaller image.');
            }
            await adminSaveBusQrPhoto(bus.id, val);
            showToast({
              title: val ? 'QR photo saved' : 'Reset to auto-generated QR',
              message: bus.displayCode || bus.busNumber,
              type: 'success',
            });
            refreshFn?.();
          } catch (err) {
            errEl.textContent = err.message;
            errEl.hidden = false;
            return false;
          }
        },
      },
    ],
  });
}

export function renderQrCodesPage(root, navigate) {
  const draw = () => {
    const buses = getState().buses;
    root.innerHTML = renderAdminShell(
      'qr-codes',
      `
        <div class="a-toolbar">
          <p class="text-sm text-muted">Each QR code uniquely identifies its assigned bus. <strong>QR ticket booking is only for Walk-In buses</strong> (passengers scan, enter their stops, and pay online). Reserved Booking buses use QR codes for live bus tracking.</p>
        </div>

        <div class="qr-grid">
          ${buses
            .map(
              (b) => `
              <article class="qr-card">
                <div class="row-between">
                  <div>
                    <div class="mono font-semibold">${escapeHtml(b.displayCode || b.busNumber)}</div>
                    <div class="text-xs text-muted">${escapeHtml(b.type)} · ${escapeHtml(b.origin)}</div>
                  </div>
                  <div class="row-wrap" style="gap:4px;">
                    ${b.qrPhotoUrl ? `<span class="badge badge--neutral">Custom QR Photo</span>` : ''}
                    <span class="badge ${b.qrActive ? 'badge--success' : 'badge--danger'}">${b.qrActive ? 'Active' : 'Inactive'}</span>
                  </div>
                </div>
                <div class="qr-preview">
                  ${renderQrVisualHtml(b)}
                </div>
                <div class="row-wrap">
                  <button type="button" class="btn btn--secondary btn--sm" data-view-qr="${escapeHtml(b.id)}">View</button>
                  <button type="button" class="btn btn--secondary btn--sm" data-upload-qr="${escapeHtml(b.id)}">${icons.camera(14)}<span>QR Photo</span></button>
                  <button type="button" class="btn btn--primary btn--sm" data-dl-qr="${escapeHtml(b.id)}">${icons.download(14)}<span>Download</span></button>
                  <button type="button" class="btn btn--ghost btn--sm" data-toggle-qr="${escapeHtml(b.id)}">${b.qrActive ? 'Deactivate' : 'Activate'}</button>
                </div>
              </article>`
            )
            .join('')}
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelectorAll('[data-view-qr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.viewQr);
        if (bus) openQrPreviewModal(bus, draw);
      });
    });

    root.querySelectorAll('[data-upload-qr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.uploadQr);
        if (bus) openQrPreviewModal(bus, draw);
      });
    });

    root.querySelectorAll('[data-dl-qr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.dlQr);
        if (bus) downloadBusQrAsset(bus);
      });
    });

    root.querySelectorAll('[data-toggle-qr]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await adminToggleQr(btn.dataset.toggleQr);
          showToast({ title: 'QR status updated', type: 'info' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });
  };

  draw();
}
