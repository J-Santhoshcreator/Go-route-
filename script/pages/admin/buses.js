/**
 * Admin Bus Management Page (Full CRUD, Private + Govt crew)
 */
import { adminDeleteBus, adminSaveBus, adminToggleBusActive } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml } from '../../core/utils.js';
import { openQrPreviewModal } from './qr-codes.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function openBusFormModal(bus, refreshFn) {
  const s = getState();
  const isEdit = Boolean(bus);
  const dp = bus?.destinationProgress || {};
  const isPrivateInit = bus?.type === 'Private';

  openModal({
    title: isEdit ? `Edit Bus · ${bus.busNumber}` : 'Add New Bus',
    size: 'lg',
    bodyHtml: `
      <form id="bus-modal-form" class="form-grid">
        <div class="form-field">
          <label class="form-label" for="bf-num">Bus Number<span class="form-label__req">*</span></label>
          <input id="bf-num" name="busNumber" class="input mono" ${isEdit ? 'readonly' : 'required'} value="${escapeHtml(bus?.busNumber || '')}" placeholder="e.g. TN09G3310" />
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-type">Operator Type</label>
          <select id="bf-type" name="type" class="select">
            <option value="Government" ${bus?.type === 'Government' ? 'selected' : ''}>Government</option>
            <option value="Private" ${bus?.type === 'Private' ? 'selected' : ''}>Private</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-origin">Starting Point<span class="form-label__req">*</span></label>
          <input id="bf-origin" name="origin" class="input" required value="${escapeHtml(bus?.origin || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-dest">Destination<span class="form-label__req">*</span></label>
          <input id="bf-dest" name="destination" class="input" required value="${escapeHtml(bus?.destination || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-dep">Departure Time</label>
          <input id="bf-dep" name="departureTime" type="time" class="input" value="${escapeHtml(bus?.departureTime || '08:00')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-route">Assigned Route</label>
          <select id="bf-route" name="routeId" class="select">
            <option value="">None</option>
            ${s.routes.map((r) => `<option value="${escapeHtml(r.id)}" ${bus?.routeId === r.id ? 'selected' : ''}>${escapeHtml(r.name)}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-driver">Assigned Driver (Govt &amp; Private)</label>
          <select id="bf-driver" name="driverId" class="select">
            <option value="">Unassigned</option>
            ${s.drivers.map((d) => `<option value="${escapeHtml(d.id)}" ${bus?.driverId === d.id ? 'selected' : ''}>${escapeHtml(d.fullName)} (${escapeHtml(d.id)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-cond">Assigned Conductor (Govt &amp; Private)</label>
          <select id="bf-cond" name="conductorId" class="select">
            <option value="">Unassigned</option>
            ${s.conductors.map((c) => `<option value="${escapeHtml(c.id)}" ${bus?.conductorId === c.id ? 'selected' : ''}>${escapeHtml(c.fullName)} (${escapeHtml(c.id)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-trip">Trip Status</label>
          <select id="bf-trip" name="tripStatus" class="select">
            ${['On Time', 'Boarding', 'Delayed', 'Completed'].map((st) => `<option value="${st}" ${bus?.tripStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-active">Active Status</label>
          <select id="bf-active" name="active" class="select">
            <option value="true" ${bus?.active !== false ? 'selected' : ''}>Active</option>
            <option value="false" ${bus?.active === false ? 'selected' : ''}>Inactive</option>
          </select>
        </div>

        <div id="bf-private-break-fields" class="form-field form-field--full card card--compact stack-sm" ${isPrivateInit ? '' : 'hidden'}>
          <div>
            <strong class="text-sm">Private Bus Break-Time Stop</strong>
            <p class="text-xs text-muted mt-1">Private buses only display the scheduled Break-Time Stop between origin and destination.</p>
          </div>
          <div class="form-grid">
            <div class="form-field">
              <label class="form-label" for="bf-break-loc">Break Stop Location</label>
              <input id="bf-break-loc" name="breakLocation" class="input" value="${escapeHtml(dp.breakLocation || '')}" placeholder="e.g. Vikravandi Highway Plaza" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-break-time">Break Time</label>
              <input id="bf-break-time" name="breakTime" type="time" class="input" value="${escapeHtml(dp.breakTime || '10:30')}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-break-dur">Break Duration (min)</label>
              <input id="bf-break-dur" name="breakDurationMin" type="number" min="5" max="120" class="input tabular" value="${escapeHtml(dp.breakDurationMin ?? 20)}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-total-dist">Total Distance (km)</label>
              <input id="bf-total-dist" name="totalDistanceKm" type="number" min="1" class="input tabular" value="${escapeHtml(dp.totalDistanceKm ?? 120)}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-eta">Destination ETA</label>
              <input id="bf-eta" name="eta" class="input tabular" value="${escapeHtml(dp.eta || '')}" placeholder="e.g. 15:40" />
            </div>
          </div>
        </div>

        <p id="bf-err" class="form-error form-field--full" hidden></p>
      </form>
    `,
    onMount: (backdrop) => {
      const typeSel = backdrop.querySelector('#bf-type');
      const breakBox = backdrop.querySelector('#bf-private-break-fields');
      typeSel?.addEventListener('change', () => {
        if (breakBox) breakBox.hidden = typeSel.value !== 'Private';
      });
    },
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: isEdit ? 'Save Changes' : 'Add Bus',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#bus-modal-form');
          const err = backdrop.querySelector('#bf-err');
          err.hidden = true;
          try {
            if (!form.busNumber.value.trim() || !form.origin.value.trim() || !form.destination.value.trim()) {
              throw new Error('Bus number, starting point, and destination are required.');
            }
            const isPrivate = form.type.value === 'Private';
            await adminSaveBus(
              {
                busNumber: form.busNumber.value,
                type: form.type.value,
                origin: form.origin.value,
                destination: form.destination.value,
                departureTime: form.departureTime.value,
                routeId: form.routeId.value,
                driverId: form.driverId.value,
                conductorId: form.conductorId.value,
                tripStatus: form.tripStatus.value,
                active: form.active.value === 'true',
                ...(isPrivate
                  ? {
                      breakLocation: form.breakLocation.value,
                      breakTime: form.breakTime.value,
                      breakDurationMin: Number(form.breakDurationMin.value) || 20,
                      totalDistanceKm: Number(form.totalDistanceKm.value) || 120,
                      eta: form.eta.value,
                    }
                  : {}),
              },
              bus?.id || null
            );
            showToast({ title: isEdit ? 'Bus updated' : 'Bus added', type: 'success' });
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

export function openBusViewModal(bus) {
  const s = getState();
  const route = s.routes.find((r) => r.id === bus.routeId);
  const driver = s.drivers.find((d) => d.id === bus.driverId);
  const cond = s.conductors.find((c) => c.id === bus.conductorId);
  const dp = bus.destinationProgress;
  openModal({
    title: `Bus Details · ${bus.displayCode || bus.busNumber}`,
    bodyHtml: `
      <div class="kv-list">
        <div><div class="kv-item__label">Operator Type</div><div class="kv-item__value">${escapeHtml(bus.type)}</div></div>
        <div><div class="kv-item__label">Status</div><div class="kv-item__value">${bus.active ? 'Active' : 'Inactive'} · ${escapeHtml(bus.tripStatus)}</div></div>
        <div><div class="kv-item__label">Origin</div><div class="kv-item__value">${escapeHtml(bus.origin)}</div></div>
        <div><div class="kv-item__label">Destination</div><div class="kv-item__value">${escapeHtml(bus.destination)}</div></div>
        <div><div class="kv-item__label">Route</div><div class="kv-item__value">${escapeHtml(route?.name || 'Not assigned')}</div></div>
        <div><div class="kv-item__label">Departure</div><div class="kv-item__value tabular">${escapeHtml(bus.departureTime)}</div></div>
        <div><div class="kv-item__label">Driver</div><div class="kv-item__value">${escapeHtml(driver ? `${driver.fullName} (${driver.id})` : 'Unassigned')}</div></div>
        <div><div class="kv-item__label">Conductor</div><div class="kv-item__value">${escapeHtml(cond ? `${cond.fullName} (${cond.id})` : 'Unassigned')}</div></div>
        ${
          bus.type === 'Private' && dp
            ? `<div style="grid-column: 1 / -1;"><div class="kv-item__label">Break-Time Stop Only</div><div class="kv-item__value">${escapeHtml(dp.breakLocation || 'Scheduled')} · ${escapeHtml(dp.breakTime || '10:30')} (${escapeHtml(dp.breakDurationMin || 20)} min break)</div></div>`
            : ''
        }
      </div>
    `,
    footerButtons: [{ label: 'Close', variant: 'btn--secondary' }],
  });
}

export function renderBusesPage(root, navigate) {
  let query = '';
  let typeFilter = 'all';

  const draw = () => {
    const s = getState();
    const filtered = s.buses.filter((b) => {
      const matchType = typeFilter === 'all' ? true : b.type === typeFilter;
      const q = query.trim().toLowerCase();
      const matchQ =
        !q ||
        b.busNumber.toLowerCase().includes(q) ||
        b.origin.toLowerCase().includes(q) ||
        b.destination.toLowerCase().includes(q);
      return matchType && matchQ;
    });

    const driverName = (id) => s.drivers.find((d) => d.id === id)?.fullName || 'Unassigned';
    const condName = (id) => s.conductors.find((c) => c.id === id)?.fullName || 'Unassigned';

    root.innerHTML = renderAdminShell(
      'buses',
      `
        <div class="a-toolbar">
          <div class="a-toolbar__filters">
            <div class="search-box">
              <span class="search-box__icon">${icons.search(15)}</span>
              <input id="bus-search" class="input" placeholder="Search bus, origin, destination..." value="${escapeHtml(query)}" />
            </div>
            <div class="segmented">
              ${['all', 'Government', 'Private']
                .map(
                  (t) =>
                    `<button type="button" class="segmented__btn ${typeFilter === t ? 'is-active' : ''}" data-bus-filter="${t}">
                      ${t === 'all' ? 'All Types' : t}
                    </button>`
                )
                .join('')}
            </div>
          </div>
          <button type="button" id="add-bus-btn" class="btn btn--primary">${icons.plus(16)}<span>Add Bus</span></button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Bus Number</th>
                <th>Type</th>
                <th>Route / Corridor</th>
                <th>Departure</th>
                <th>Driver</th>
                <th>Conductor</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                filtered.length
                  ? filtered
                      .map(
                        (b) => `
                        <tr>
                          <td class="mono font-semibold">${escapeHtml(b.displayCode || b.busNumber)}</td>
                          <td><span class="badge ${b.type === 'Government' ? 'badge--govt' : 'badge--private'}">${escapeHtml(b.type)}</span></td>
                          <td>${escapeHtml(b.origin)} → ${escapeHtml(b.destination)}</td>
                          <td class="tabular">${escapeHtml(b.departureTime)}</td>
                          <td>${escapeHtml(driverName(b.driverId))}</td>
                          <td>${escapeHtml(condName(b.conductorId))}</td>
                          <td><span class="badge ${b.active ? 'badge--success' : 'badge--danger'}">${b.active ? 'Active' : 'Inactive'}</span></td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-view-bus="${escapeHtml(b.id)}" aria-label="View bus">${icons.eye(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-edit-bus="${escapeHtml(b.id)}" aria-label="Edit bus">${icons.edit(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-qr-bus="${escapeHtml(b.id)}" aria-label="View QR">${icons.qr(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-toggle-bus="${escapeHtml(b.id)}">${b.active ? 'Deactivate' : 'Activate'}</button>
                              <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-bus="${escapeHtml(b.id)}" aria-label="Delete bus">${icons.trash(15)}</button>
                            </div>
                          </td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="8" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No buses found matching your search.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#bus-search').addEventListener('input', (e) => {
      query = e.target.value;
      draw();
      const input = root.querySelector('#bus-search');
      input.focus();
      input.setSelectionRange(query.length, query.length);
    });

    root.querySelectorAll('[data-bus-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        typeFilter = btn.dataset.busFilter;
        draw();
      });
    });

    root.querySelector('#add-bus-btn').addEventListener('click', () => openBusFormModal(null, draw));
    root.querySelectorAll('[data-edit-bus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.editBus);
        if (bus) openBusFormModal(bus, draw);
      });
    });
    root.querySelectorAll('[data-view-bus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.viewBus);
        if (bus) openBusViewModal(bus);
      });
    });
    root.querySelectorAll('[data-qr-bus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.qrBus);
        if (bus) openQrPreviewModal(bus, draw);
      });
    });
    root.querySelectorAll('[data-toggle-bus]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await adminToggleBusActive(btn.dataset.toggleBus);
          showToast({ title: 'Bus status updated', type: 'info' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });
    root.querySelectorAll('[data-del-bus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.delBus);
        if (!bus) return;
        showConfirmModal({
          title: 'Delete Bus',
          message: `Remove bus ${bus.displayCode || bus.busNumber} from the fleet? This cannot be undone.`,
          confirmLabel: 'Delete Bus',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteBus(bus.id);
              showToast({ title: 'Bus deleted', message: bus.busNumber, type: 'warning' });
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
