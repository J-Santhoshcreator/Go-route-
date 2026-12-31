/**
 * Admin Driver Management Page (Full CRUD)
 */
import { adminDeleteDriver, adminSaveDriver } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import {
  compressImageFileToDataUrl,
  escapeHtml,
  isSafeImageUrl,
  normalizeBusNumber,
  renderStaffAvatar,
  statusBadgeClass,
} from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function openDriverModal(driver, refreshFn) {
  const s = getState();
  const isEdit = Boolean(driver);
  openModal({
    title: isEdit ? `Edit Driver · ${driver.id}` : 'Add New Driver',
    size: 'lg',
    bodyHtml: `
      <form id="drv-form" class="form-grid">
        <div class="form-field form-field--full">
          <span class="form-label">Driver Photo</span>
          <div class="photo-upload-box">
            <div id="df-photo-preview">
              ${renderStaffAvatar({ photoUrl: driver?.photoUrl || '', fullName: driver?.fullName || 'Driver', size: 64 })}
            </div>
            <div class="photo-upload-actions">
              <div class="row-wrap">
                <input type="file" id="df-photo-file" accept="image/*" hidden />
                <button type="button" id="df-photo-pick-btn" class="btn btn--secondary btn--sm">${icons.camera(14)}<span>Upload Photo</span></button>
                <button type="button" id="df-photo-clear-btn" class="btn btn--ghost btn--sm">Clear</button>
              </div>
              <input id="df-photo-url" name="photoUrl" class="input text-xs" value="${escapeHtml(driver?.photoUrl || '')}" placeholder="Or paste photo URL (https://...)" />
            </div>
          </div>
        </div>
        <div class="form-field">
          <label class="form-label" for="df-id">Driver ID<span class="form-label__req">*</span></label>
          <input id="df-id" name="id" class="input mono" ${isEdit ? 'readonly' : 'required'} value="${escapeHtml(driver?.id || '')}" placeholder="e.g. DRV-105" />
        </div>
        <div class="form-field">
          <label class="form-label" for="df-name">Full Name<span class="form-label__req">*</span></label>
          <input id="df-name" name="fullName" class="input" required value="${escapeHtml(driver?.fullName || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="df-phone">Contact Number<span class="form-label__req">*</span></label>
          <input id="df-phone" name="phone" class="input" required value="${escapeHtml(driver?.phone || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="df-email">Email ID (Staff Login)<span class="form-label__req">*</span></label>
          <input id="df-email" name="email" type="email" class="input" required value="${escapeHtml(driver?.email || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="df-lic">Licence Verification Status</label>
          <select id="df-lic" name="licenceStatus" class="select">
            ${['Verified', 'Pending', 'Not Verified'].map((st) => `<option value="${st}" ${driver?.licenceStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="df-bus">Assigned Bus</label>
          <select id="df-bus" name="assignedBusNumber" class="select">
            <option value="">Unassigned</option>
            ${s.buses.map((b) => `<option value="${escapeHtml(b.busNumber)}" ${normalizeBusNumber(driver?.assignedBusNumber) === normalizeBusNumber(b.busNumber) ? 'selected' : ''}>${escapeHtml(b.displayCode || b.busNumber)} (${escapeHtml(b.type)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="df-status">Employment Status</label>
          <select id="df-status" name="status" class="select">
            <option value="Active" ${driver?.status !== 'Inactive' ? 'selected' : ''}>Active</option>
            <option value="Inactive" ${driver?.status === 'Inactive' ? 'selected' : ''}>Inactive</option>
          </select>
        </div>
        <p id="df-err" class="form-error form-field--full" hidden></p>
      </form>
    `,
    onMount: (backdrop) => {
      const preview = backdrop.querySelector('#df-photo-preview');
      const fileInp = backdrop.querySelector('#df-photo-file');
      const urlInp = backdrop.querySelector('#df-photo-url');
      const nameInp = backdrop.querySelector('#df-name');
      const errEl = backdrop.querySelector('#df-err');
      const refreshPreview = () => {
        if (preview) {
          preview.innerHTML = renderStaffAvatar({
            photoUrl: urlInp?.value || '',
            fullName: nameInp?.value || 'Driver',
            size: 64,
          });
        }
      };
      backdrop.querySelector('#df-photo-pick-btn')?.addEventListener('click', () => fileInp?.click());
      backdrop.querySelector('#df-photo-clear-btn')?.addEventListener('click', () => {
        if (urlInp) urlInp.value = '';
        if (fileInp) fileInp.value = '';
        refreshPreview();
      });
      urlInp?.addEventListener('input', refreshPreview);
      nameInp?.addEventListener('input', refreshPreview);
      fileInp?.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        errEl.hidden = true;
        try {
          const dataUrl = await compressImageFileToDataUrl(file, { maxSize: 200, maxChars: 90000 });
          if (urlInp) urlInp.value = dataUrl;
          refreshPreview();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      });
    },
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: isEdit ? 'Save Changes' : 'Add Driver',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#drv-form');
          const err = backdrop.querySelector('#df-err');
          err.hidden = true;
          try {
            if (!form.id.value.trim() || !form.fullName.value.trim() || !form.phone.value.trim()) {
              throw new Error('Driver ID, full name, and contact number are required.');
            }
            const photoUrl = String(form.photoUrl.value || '').trim();
            if (photoUrl && !isSafeImageUrl(photoUrl)) {
              throw new Error('Enter a valid https:// image link or upload a photo.');
            }
            if (photoUrl.length > 100000) {
              throw new Error('Staff photo exceeds size limit. Please upload a smaller image or link.');
            }
            await adminSaveDriver(
              {
                id: form.id.value,
                fullName: form.fullName.value,
                phone: form.phone.value,
                email: form.email.value,
                licenceStatus: form.licenceStatus.value,
                assignedBusNumber: form.assignedBusNumber.value,
                photoUrl,
                status: form.status.value,
              },
              driver?.id || null
            );
            showToast({ title: isEdit ? 'Driver updated' : 'Driver added', type: 'success' });
            refreshFn();
          } catch (e) {
            err.textContent = e.message;
            err.hidden = false;
            return false;
          }
        },
      },
    ],
  });
}

export function renderDriversPage(root, navigate) {
  let query = '';
  const draw = () => {
    const s = getState();
    const list = s.drivers.filter((d) => {
      const q = query.trim().toLowerCase();
      return (
        !q ||
        d.id.toLowerCase().includes(q) ||
        d.fullName.toLowerCase().includes(q) ||
        (d.assignedBusNumber || '').toLowerCase().includes(q)
      );
    });

    root.innerHTML = renderAdminShell(
      'drivers',
      `
        <div class="a-toolbar">
          <div class="a-toolbar__filters">
            <div class="search-box">
              <span class="search-box__icon">${icons.search(15)}</span>
              <input id="driver-search" class="input" placeholder="Search driver ID, name, bus..." value="${escapeHtml(query)}" />
            </div>
          </div>
          <button type="button" id="add-driver-btn" class="btn btn--primary">${icons.plus(16)}<span>Add Driver</span></button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Driver ID</th>
                <th>Full Name</th>
                <th>Contact</th>
                <th>Email</th>
                <th>Licence Verification</th>
                <th>Assigned Bus</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                list.length
                  ? list
                      .map(
                        (d) => `
                        <tr>
                          <td class="mono font-semibold">${escapeHtml(d.id)}</td>
                          <td>
                            <div class="staff-row__identity">
                              ${renderStaffAvatar({ photoUrl: d.photoUrl, fullName: d.fullName, size: 36 })}
                              <span>${escapeHtml(d.fullName)}</span>
                            </div>
                          </td>
                          <td class="tabular">${escapeHtml(d.phone)}</td>
                          <td>${escapeHtml(d.email)}</td>
                          <td><span class="badge ${statusBadgeClass(d.licenceStatus)}">${escapeHtml(d.licenceStatus)}</span></td>
                          <td class="mono">${escapeHtml(d.assignedBusNumber || 'Unassigned')}</td>
                          <td><span class="badge ${d.status === 'Active' ? 'badge--success' : 'badge--danger'}">${escapeHtml(d.status)}</span></td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-view-drv="${escapeHtml(d.id)}" aria-label="View driver">${icons.eye(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-edit-drv="${escapeHtml(d.id)}" aria-label="Edit driver">${icons.edit(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-toggle-drv="${escapeHtml(d.id)}">${d.status === 'Active' ? 'Deactivate' : 'Activate'}</button>
                              <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-drv="${escapeHtml(d.id)}" aria-label="Delete driver">${icons.trash(15)}</button>
                            </div>
                          </td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="8" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No drivers found.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#driver-search').addEventListener('input', (e) => {
      query = e.target.value;
      draw();
      const inp = root.querySelector('#driver-search');
      inp.focus();
      inp.setSelectionRange(query.length, query.length);
    });

    root.querySelector('#add-driver-btn').addEventListener('click', () => openDriverModal(null, draw));
    root.querySelectorAll('[data-edit-drv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = getState().drivers.find((x) => x.id === btn.dataset.editDrv);
        if (d) openDriverModal(d, draw);
      });
    });
    root.querySelectorAll('[data-view-drv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = getState().drivers.find((x) => x.id === btn.dataset.viewDrv);
        if (!d) return;
        openModal({
          title: `Driver Profile · ${d.id}`,
          bodyHtml: `
            <div class="stack-md">
              <div class="staff-row__identity">
                ${renderStaffAvatar({ photoUrl: d.photoUrl, fullName: d.fullName, size: 64 })}
                <div>
                  <strong style="font-size:var(--text-base);">${escapeHtml(d.fullName)}</strong>
                  <div class="text-xs text-muted mono mt-1">${escapeHtml(d.id)} · ${escapeHtml(d.status)}</div>
                </div>
              </div>
              <div class="kv-list">
                <div><div class="kv-item__label">Contact Number</div><div class="kv-item__value tabular">${escapeHtml(d.phone)}</div></div>
                <div><div class="kv-item__label">Email</div><div class="kv-item__value">${escapeHtml(d.email)}</div></div>
                <div><div class="kv-item__label">Licence Status</div><div class="kv-item__value">${escapeHtml(d.licenceStatus)}</div></div>
                <div><div class="kv-item__label">Assigned Bus</div><div class="kv-item__value mono">${escapeHtml(d.assignedBusNumber || 'Unassigned')}</div></div>
              </div>
            </div>`,
          footerButtons: [{ label: 'Close', variant: 'btn--secondary' }],
        });
      });
    });
    root.querySelectorAll('[data-toggle-drv]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const d = getState().drivers.find((x) => x.id === btn.dataset.toggleDrv);
        if (!d) return;
        try {
          await adminSaveDriver({ ...d, status: d.status === 'Active' ? 'Inactive' : 'Active' }, d.id);
          showToast({ title: 'Driver status updated', type: 'info' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });
    root.querySelectorAll('[data-del-drv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = getState().drivers.find((x) => x.id === btn.dataset.delDrv);
        if (!d) return;
        showConfirmModal({
          title: 'Delete Driver',
          message: `Permanently delete driver ${d.fullName} (${d.id})? Any assigned bus will be marked unassigned.`,
          confirmLabel: 'Delete Driver',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteDriver(d.id);
              showToast({ title: 'Driver deleted', message: d.id, type: 'warning' });
              draw();
            } catch (err) {
              showToast({ title: 'Delete failed', message: err.message, type: 'danger' });
            }
          },
        });
      });
    });
  };

  draw();
}
