/**
 * Admin Conductor Management Page (Full CRUD)
 */
import { adminDeleteConductor, adminSaveConductor } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import {
  compressImageFileToDataUrl,
  escapeHtml,
  isSafeImageUrl,
  normalizeBusNumber,
  renderStaffAvatar,
} from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function openConductorModal(cond, refreshFn) {
  const s = getState();
  const isEdit = Boolean(cond);
  openModal({
    title: isEdit ? `Edit Conductor · ${cond.id}` : 'Add New Conductor',
    size: 'lg',
    bodyHtml: `
      <form id="cnd-form" class="form-grid">
        <div class="form-field form-field--full">
          <span class="form-label">Conductor Photo</span>
          <div class="photo-upload-box">
            <div id="cf-photo-preview">
              ${renderStaffAvatar({ photoUrl: cond?.photoUrl || '', fullName: cond?.fullName || 'Conductor', size: 64 })}
            </div>
            <div class="photo-upload-actions">
              <div class="row-wrap">
                <input type="file" id="cf-photo-file" accept="image/*" hidden />
                <button type="button" id="cf-photo-pick-btn" class="btn btn--secondary btn--sm">${icons.camera(14)}<span>Upload Photo</span></button>
                <button type="button" id="cf-photo-clear-btn" class="btn btn--ghost btn--sm">Clear</button>
              </div>
              <input id="cf-photo-url" name="photoUrl" class="input text-xs" value="${escapeHtml(cond?.photoUrl || '')}" placeholder="Or paste photo URL (https://...)" />
            </div>
          </div>
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-id">Conductor ID<span class="form-label__req">*</span></label>
          <input id="cf-id" name="id" class="input mono" ${isEdit ? 'readonly' : 'required'} value="${escapeHtml(cond?.id || '')}" placeholder="e.g. CND-205" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-name">Full Name<span class="form-label__req">*</span></label>
          <input id="cf-name" name="fullName" class="input" required value="${escapeHtml(cond?.fullName || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-phone">Contact Number<span class="form-label__req">*</span></label>
          <input id="cf-phone" name="phone" class="input" required value="${escapeHtml(cond?.phone || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-email">Email ID (Staff Login)<span class="form-label__req">*</span></label>
          <input id="cf-email" name="email" type="email" class="input" required value="${escapeHtml(cond?.email || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-bus">Assigned Bus</label>
          <select id="cf-bus" name="assignedBusNumber" class="select">
            <option value="">Unassigned</option>
            ${s.buses.map((b) => `<option value="${escapeHtml(b.busNumber)}" ${normalizeBusNumber(cond?.assignedBusNumber) === normalizeBusNumber(b.busNumber) ? 'selected' : ''}>${escapeHtml(b.displayCode || b.busNumber)} (${escapeHtml(b.type)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-status">Employment Status</label>
          <select id="cf-status" name="status" class="select">
            <option value="Active" ${cond?.status !== 'Inactive' ? 'selected' : ''}>Active</option>
            <option value="Inactive" ${cond?.status === 'Inactive' ? 'selected' : ''}>Inactive</option>
          </select>
        </div>
        <p id="cf-err" class="form-error form-field--full" hidden></p>
      </form>
    `,
    onMount: (backdrop) => {
      const preview = backdrop.querySelector('#cf-photo-preview');
      const fileInp = backdrop.querySelector('#cf-photo-file');
      const urlInp = backdrop.querySelector('#cf-photo-url');
      const nameInp = backdrop.querySelector('#cf-name');
      const errEl = backdrop.querySelector('#cf-err');
      const refreshPreview = () => {
        if (preview) {
          preview.innerHTML = renderStaffAvatar({
            photoUrl: urlInp?.value || '',
            fullName: nameInp?.value || 'Conductor',
            size: 64,
          });
        }
      };
      backdrop.querySelector('#cf-photo-pick-btn')?.addEventListener('click', () => fileInp?.click());
      backdrop.querySelector('#cf-photo-clear-btn')?.addEventListener('click', () => {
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
        label: isEdit ? 'Save Changes' : 'Add Conductor',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#cnd-form');
          const err = backdrop.querySelector('#cf-err');
          err.hidden = true;
          try {
            if (!form.id.value.trim() || !form.fullName.value.trim() || !form.phone.value.trim()) {
              throw new Error('Conductor ID, full name, and contact number are required.');
            }
            const photoUrl = String(form.photoUrl.value || '').trim();
            if (photoUrl && !isSafeImageUrl(photoUrl)) {
              throw new Error('Enter a valid https:// image link or upload a photo.');
            }
            if (photoUrl.length > 100000) {
              throw new Error('Staff photo exceeds size limit. Please upload a smaller image or link.');
            }
            await adminSaveConductor(
              {
                id: form.id.value,
                fullName: form.fullName.value,
                phone: form.phone.value,
                email: form.email.value,
                assignedBusNumber: form.assignedBusNumber.value,
                photoUrl,
                status: form.status.value,
                verificationStatus: cond?.verificationStatus || 'Verified',
              },
              cond?.id || null
            );
            showToast({ title: isEdit ? 'Conductor updated' : 'Conductor added', type: 'success' });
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

export function renderConductorsPage(root, navigate) {
  let query = '';
  const draw = () => {
    const s = getState();
    const list = s.conductors.filter((c) => {
      const q = query.trim().toLowerCase();
      return (
        !q ||
        c.id.toLowerCase().includes(q) ||
        c.fullName.toLowerCase().includes(q) ||
        (c.assignedBusNumber || '').toLowerCase().includes(q)
      );
    });

    root.innerHTML = renderAdminShell(
      'conductors',
      `
        <div class="a-toolbar">
          <div class="a-toolbar__filters">
            <div class="search-box">
              <span class="search-box__icon">${icons.search(15)}</span>
              <input id="cond-search" class="input" placeholder="Search conductor ID, name, bus..." value="${escapeHtml(query)}" />
            </div>
          </div>
          <button type="button" id="add-cond-btn" class="btn btn--primary">${icons.plus(16)}<span>Add Conductor</span></button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Conductor ID</th>
                <th>Full Name</th>
                <th>Contact</th>
                <th>Email</th>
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
                        (c) => `
                        <tr>
                          <td class="mono font-semibold">${escapeHtml(c.id)}</td>
                          <td>
                            <div class="staff-row__identity">
                              ${renderStaffAvatar({ photoUrl: c.photoUrl, fullName: c.fullName, size: 36 })}
                              <span>${escapeHtml(c.fullName)}</span>
                            </div>
                          </td>
                          <td class="tabular">${escapeHtml(c.phone)}</td>
                          <td>${escapeHtml(c.email)}</td>
                          <td class="mono">${escapeHtml(c.assignedBusNumber || 'Unassigned')}</td>
                          <td><span class="badge ${c.status === 'Active' ? 'badge--success' : 'badge--danger'}">${escapeHtml(c.status)}</span></td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-view-cnd="${escapeHtml(c.id)}" aria-label="View conductor">${icons.eye(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-edit-cnd="${escapeHtml(c.id)}" aria-label="Edit conductor">${icons.edit(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-toggle-cnd="${escapeHtml(c.id)}">${c.status === 'Active' ? 'Deactivate' : 'Activate'}</button>
                              <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-cnd="${escapeHtml(c.id)}" aria-label="Delete conductor">${icons.trash(15)}</button>
                            </div>
                          </td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No conductors found.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#cond-search').addEventListener('input', (e) => {
      query = e.target.value;
      draw();
      const inp = root.querySelector('#cond-search');
      inp.focus();
      inp.setSelectionRange(query.length, query.length);
    });

    root.querySelector('#add-cond-btn').addEventListener('click', () => openConductorModal(null, draw));
    root.querySelectorAll('[data-edit-cnd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = getState().conductors.find((x) => x.id === btn.dataset.editCnd);
        if (c) openConductorModal(c, draw);
      });
    });
    root.querySelectorAll('[data-view-cnd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = getState().conductors.find((x) => x.id === btn.dataset.viewCnd);
        if (!c) return;
        openModal({
          title: `Conductor Profile · ${c.id}`,
          bodyHtml: `
            <div class="stack-md">
              <div class="staff-row__identity">
                ${renderStaffAvatar({ photoUrl: c.photoUrl, fullName: c.fullName, size: 64 })}
                <div>
                  <strong style="font-size:var(--text-base);">${escapeHtml(c.fullName)}</strong>
                  <div class="text-xs text-muted mono mt-1">${escapeHtml(c.id)} · ${escapeHtml(c.status)}</div>
                </div>
              </div>
              <div class="kv-list">
                <div><div class="kv-item__label">Contact Number</div><div class="kv-item__value tabular">${escapeHtml(c.phone)}</div></div>
                <div><div class="kv-item__label">Email</div><div class="kv-item__value">${escapeHtml(c.email)}</div></div>
                <div><div class="kv-item__label">Assigned Bus</div><div class="kv-item__value mono">${escapeHtml(c.assignedBusNumber || 'Unassigned')}</div></div>
              </div>
            </div>`,
          footerButtons: [{ label: 'Close', variant: 'btn--secondary' }],
        });
      });
    });
    root.querySelectorAll('[data-toggle-cnd]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const c = getState().conductors.find((x) => x.id === btn.dataset.toggleCnd);
        if (!c) return;
        try {
          await adminSaveConductor({ ...c, status: c.status === 'Active' ? 'Inactive' : 'Active' }, c.id);
          showToast({ title: 'Conductor status updated', type: 'info' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });
    root.querySelectorAll('[data-del-cnd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = getState().conductors.find((x) => x.id === btn.dataset.delCnd);
        if (!c) return;
        showConfirmModal({
          title: 'Delete Conductor',
          message: `Permanently delete conductor ${c.fullName} (${c.id})?`,
          confirmLabel: 'Delete Conductor',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteConductor(c.id);
              showToast({ title: 'Conductor deleted', message: c.id, type: 'warning' });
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
