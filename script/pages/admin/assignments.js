/**
 * Admin Staff Assignments Page (Conflict Prevention for Govt & Private)
 */
import { adminDeleteAssignment, adminSaveAssignment } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml, normalizeBusNumber, todayISO } from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function openAssignmentModal(assignment, refreshFn) {
  const s = getState();
  const isEdit = Boolean(assignment);
  openModal({
    title: isEdit ? `Edit Assignment · ${assignment.id}` : 'Create Staff Assignment',
    bodyHtml: `
      <form id="asn-form" class="form-grid">
        <div class="form-field form-field--full">
          <label class="form-label" for="af-bus">Bus (Government or Private)<span class="form-label__req">*</span></label>
          <select id="af-bus" name="busNumber" class="select" required>
            ${s.buses.map((b) => `<option value="${escapeHtml(b.busNumber)}" ${normalizeBusNumber(assignment?.busNumber) === normalizeBusNumber(b.busNumber) ? 'selected' : ''}>${escapeHtml(b.displayCode || b.busNumber)} · ${escapeHtml(b.type)}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="af-drv">Driver<span class="form-label__req">*</span></label>
          <select id="af-drv" name="driverId" class="select" required>
            ${s.drivers.map((d) => `<option value="${escapeHtml(d.id)}" ${assignment?.driverId === d.id ? 'selected' : ''}>${escapeHtml(d.fullName)} (${escapeHtml(d.id)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="af-cnd">Conductor<span class="form-label__req">*</span></label>
          <select id="af-cnd" name="conductorId" class="select" required>
            ${s.conductors.map((c) => `<option value="${escapeHtml(c.id)}" ${assignment?.conductorId === c.id ? 'selected' : ''}>${escapeHtml(c.fullName)} (${escapeHtml(c.id)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="af-start">Start Date</label>
          <input id="af-start" name="startDate" type="date" class="input" value="${escapeHtml(assignment?.startDate || todayISO())}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="af-end">End Date</label>
          <input id="af-end" name="endDate" type="date" class="input" value="${escapeHtml(assignment?.endDate || todayISO())}" />
        </div>
        <div class="form-field form-field--full">
          <label class="form-label" for="af-notes">Notes</label>
          <input id="af-notes" name="notes" class="input" value="${escapeHtml(assignment?.notes || '')}" placeholder="Optional shift details..." />
        </div>
        <div id="af-err" class="alert alert--danger form-field--full" hidden></div>
      </form>
    `,
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: isEdit ? 'Update Assignment' : 'Assign Crew',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#asn-form');
          const err = backdrop.querySelector('#af-err');
          err.hidden = true;
          try {
            await adminSaveAssignment(
              {
                busNumber: form.busNumber.value,
                driverId: form.driverId.value,
                conductorId: form.conductorId.value,
                startDate: form.startDate.value,
                endDate: form.endDate.value,
                notes: form.notes.value,
              },
              assignment?.id || null
            );
            showToast({ title: isEdit ? 'Assignment updated' : 'Crew assigned', type: 'success' });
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

export function renderAssignmentsPage(root, navigate) {
  const draw = () => {
    const s = getState();
    const busObj = (num) => s.buses.find((b) => normalizeBusNumber(b.busNumber) === normalizeBusNumber(num));
    const driverName = (id) => s.drivers.find((d) => d.id === id)?.fullName || id || 'Unassigned';
    const condName = (id) => s.conductors.find((c) => c.id === id)?.fullName || id || 'Unassigned';

    root.innerHTML = renderAdminShell(
      'assignments',
      `
        <div class="a-toolbar">
          <p class="text-sm text-muted">Assign both drivers and conductors to government and private buses with automatic date-conflict prevention.</p>
          <button type="button" id="add-asn-btn" class="btn btn--primary">${icons.plus(16)}<span>New Assignment</span></button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Bus</th>
                <th>Type</th>
                <th>Driver</th>
                <th>Conductor</th>
                <th>Dates</th>
                <th>Notes</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                s.assignments.length
                  ? s.assignments
                      .map((a) => {
                        const b = busObj(a.busNumber);
                        return `
                        <tr>
                          <td class="mono text-xs">${escapeHtml(a.id)}</td>
                          <td class="mono font-semibold">${escapeHtml(b?.displayCode || a.busNumber)}</td>
                          <td><span class="badge ${b?.type === 'Private' ? 'badge--private' : 'badge--govt'}">${escapeHtml(b?.type || 'Scheduled')}</span></td>
                          <td>${escapeHtml(driverName(a.driverId))}</td>
                          <td>${escapeHtml(condName(a.conductorId))}</td>
                          <td class="tabular text-xs">${escapeHtml(a.startDate)} → ${escapeHtml(a.endDate)}</td>
                          <td class="text-xs text-muted">${escapeHtml(a.notes || '—')}</td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-edit-asn="${escapeHtml(a.id)}">${icons.edit(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-asn="${escapeHtml(a.id)}">${icons.trash(15)}</button>
                            </div>
                          </td>
                        </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="8" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No staff assignments yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#add-asn-btn').addEventListener('click', () => openAssignmentModal(null, draw));
    root.querySelectorAll('[data-edit-asn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = getState().assignments.find((x) => x.id === btn.dataset.editAsn);
        if (a) openAssignmentModal(a, draw);
      });
    });
    root.querySelectorAll('[data-del-asn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        showConfirmModal({
          title: 'Remove Assignment',
          message: `Delete staff assignment ${btn.dataset.delAsn}?`,
          confirmLabel: 'Remove',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteAssignment(btn.dataset.delAsn);
              showToast({ title: 'Assignment removed', type: 'warning' });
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
