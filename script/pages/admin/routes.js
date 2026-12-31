/**
 * Admin Route Management Page (CRUD + Stop Add/Edit/Delete/Reorder)
 */
import { adminDeleteRoute, adminSaveRoute } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml } from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function openRouteFormModal(route, refreshFn) {
  const isEdit = Boolean(route);
  openModal({
    title: isEdit ? 'Edit Route' : 'Add New Route',
    bodyHtml: `
      <form id="route-form" class="form-grid">
        <div class="form-field form-field--full">
          <label class="form-label" for="rf-name">Route Name<span class="form-label__req">*</span></label>
          <input id="rf-name" name="name" class="input" required value="${escapeHtml(route?.name || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rf-origin">Origin<span class="form-label__req">*</span></label>
          <input id="rf-origin" name="origin" class="input" required value="${escapeHtml(route?.origin || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rf-dest">Destination<span class="form-label__req">*</span></label>
          <input id="rf-dest" name="destination" class="input" required value="${escapeHtml(route?.destination || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rf-dist">Total Distance (km)</label>
          <input id="rf-dist" name="distanceKm" type="number" min="1" class="input tabular" value="${escapeHtml(route?.distanceKm || 25)}" />
        </div>
      </form>
    `,
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: isEdit ? 'Save Route' : 'Create Route',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#route-form');
          if (!form.name.value.trim() || !form.origin.value.trim() || !form.destination.value.trim()) {
            showToast({ title: 'Missing fields', message: 'Complete route name, origin, and destination.', type: 'warning' });
            return false;
          }
          const stops = route?.stops || [
            { id: `st-${Date.now()}-1`, name: form.origin.value.trim(), state: 'current', distanceKm: 0, eta: '08:00' },
            { id: `st-${Date.now()}-2`, name: form.destination.value.trim(), state: 'upcoming', distanceKm: Number(form.distanceKm.value) || 0, eta: '09:00' },
          ];
          try {
            await adminSaveRoute(
              {
                name: form.name.value,
                origin: form.origin.value,
                destination: form.destination.value,
                distanceKm: Number(form.distanceKm.value) || 0,
                stops,
              },
              route?.id || null
            );
            showToast({ title: isEdit ? 'Route updated' : 'Route created', type: 'success' });
            refreshFn();
          } catch (err) {
            showToast({ title: 'Save failed', message: err.message, type: 'danger' });
            return false;
          }
        },
      },
    ],
  });
}

export function openStopsModal(route, refreshFn) {
  let workingStops = structuredClone(route.stops || []);

  openModal({
    title: `Manage Stops · ${route.name}`,
    size: 'lg',
    bodyHtml: `<div id="stops-modal-body" class="stack-md"></div>`,
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: 'Save Stop Order',
        variant: 'btn--primary',
        onClick: async () => {
          try {
            await adminSaveRoute({ ...route, stops: workingStops }, route.id);
            showToast({ title: 'Stops saved', message: `${workingStops.length} stops updated.`, type: 'success' });
            refreshFn();
          } catch (err) {
            showToast({ title: 'Save failed', message: err.message, type: 'danger' });
            return false;
          }
        },
      },
    ],
    onMount: (backdrop) => {
      const container = backdrop.querySelector('#stops-modal-body');
      const renderEditor = () => {
        container.innerHTML = `
          <div class="stack-sm">
            ${workingStops
              .map(
                (st, idx) => `
                <div class="stop-editor-row">
                  <span class="stop-editor-row__order">${idx + 1}</span>
                  <input class="input" data-stop-name="${idx}" value="${escapeHtml(st.name)}" aria-label="Stop name ${idx + 1}" />
                  <input class="input tabular" data-stop-eta="${idx}" value="${escapeHtml(st.eta || '')}" placeholder="ETA" aria-label="Stop ETA ${idx + 1}" />
                  <div class="table__actions">
                    <button type="button" class="btn btn--ghost btn--sm" data-move-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="Move stop up">${icons.arrowUp(14)}</button>
                    <button type="button" class="btn btn--ghost btn--sm" data-move-down="${idx}" ${idx === workingStops.length - 1 ? 'disabled' : ''} aria-label="Move stop down">${icons.arrowDown(14)}</button>
                    <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-remove-stop="${idx}" aria-label="Delete stop">${icons.trash(14)}</button>
                  </div>
                </div>`
              )
              .join('')}
          </div>
          <div class="row-wrap" style="padding-top:8px; border-top:1px solid var(--color-border);">
            <input id="new-stop-name" class="input" style="flex:1; min-width:180px;" placeholder="Add new stop name..." />
            <input id="new-stop-eta" class="input tabular" style="width:110px;" placeholder="ETA e.g. 09:15" />
            <button type="button" id="add-stop-btn" class="btn btn--secondary">${icons.plus(15)}<span>Add Stop</span></button>
          </div>
        `;

        container.querySelectorAll('[data-stop-name]').forEach((inp) => {
          inp.addEventListener('input', () => {
            workingStops[Number(inp.dataset.stopName)].name = inp.value;
          });
        });
        container.querySelectorAll('[data-stop-eta]').forEach((inp) => {
          inp.addEventListener('input', () => {
            workingStops[Number(inp.dataset.stopEta)].eta = inp.value;
          });
        });
        container.querySelectorAll('[data-move-up]').forEach((b) => {
          b.addEventListener('click', () => {
            const i = Number(b.dataset.moveUp);
            [workingStops[i - 1], workingStops[i]] = [workingStops[i], workingStops[i - 1]];
            renderEditor();
          });
        });
        container.querySelectorAll('[data-move-down]').forEach((b) => {
          b.addEventListener('click', () => {
            const i = Number(b.dataset.moveDown);
            [workingStops[i + 1], workingStops[i]] = [workingStops[i], workingStops[i + 1]];
            renderEditor();
          });
        });
        container.querySelectorAll('[data-remove-stop]').forEach((b) => {
          b.addEventListener('click', () => {
            workingStops.splice(Number(b.dataset.removeStop), 1);
            renderEditor();
          });
        });
        container.querySelector('#add-stop-btn').addEventListener('click', () => {
          const name = container.querySelector('#new-stop-name').value.trim();
          const eta = container.querySelector('#new-stop-eta').value.trim();
          if (!name) return;
          workingStops.push({
            id: `st-${Date.now()}`,
            name,
            eta: eta || 'TBD',
            state: 'upcoming',
            distanceKm: null,
          });
          renderEditor();
        });
      };

      renderEditor();
    },
  });
}

export function renderRoutesPage(root, navigate) {
  const draw = () => {
    const routes = getState().routes;
    root.innerHTML = renderAdminShell(
      'routes',
      `
        <div class="a-toolbar">
          <p class="text-sm text-muted">Manage routes and reorder ordered stops for passenger timelines.</p>
          <button type="button" id="add-route-btn" class="btn btn--primary">${icons.plus(16)}<span>Add Route</span></button>
        </div>

        <div class="stack-md">
          ${routes
            .map(
              (route) => `
              <section class="card stack-sm">
                <div class="row-between" style="flex-wrap:wrap;">
                  <div>
                    <h2 class="card__title">${escapeHtml(route.name)}</h2>
                    <div class="meta-line mt-1">
                      <span>${escapeHtml(route.origin)} → ${escapeHtml(route.destination)}</span>
                      <span aria-hidden="true">·</span>
                      <span class="tabular">${escapeHtml(route.distanceKm)} km</span>
                      <span aria-hidden="true">·</span>
                      <span class="tabular">${route.stops.length} stops</span>
                    </div>
                  </div>
                  <div class="row-wrap">
                    <button type="button" class="btn btn--secondary btn--sm" data-manage-stops="${escapeHtml(route.id)}">Manage Stops</button>
                    <button type="button" class="btn btn--ghost btn--sm" data-edit-route="${escapeHtml(route.id)}">${icons.edit(15)}</button>
                    <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-route="${escapeHtml(route.id)}">${icons.trash(15)}</button>
                  </div>
                </div>
                <div class="stops-preview text-xs">
                  ${route.stops.map((st, idx) => `<span>${escapeHtml(st.name)}</span>${idx < route.stops.length - 1 ? '<span class="stops-preview__sep">→</span>' : ''}`).join('')}
                </div>
              </section>`
            )
            .join('')}
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#add-route-btn').addEventListener('click', () => openRouteFormModal(null, draw));
    root.querySelectorAll('[data-edit-route]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = getState().routes.find((x) => x.id === btn.dataset.editRoute);
        if (r) openRouteFormModal(r, draw);
      });
    });
    root.querySelectorAll('[data-manage-stops]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = getState().routes.find((x) => x.id === btn.dataset.manageStops);
        if (r) openStopsModal(r, draw);
      });
    });
    root.querySelectorAll('[data-del-route]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = getState().routes.find((x) => x.id === btn.dataset.delRoute);
        if (!r) return;
        showConfirmModal({
          title: 'Delete Route',
          message: `Delete route "${r.name}"?`,
          confirmLabel: 'Delete Route',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteRoute(r.id);
              showToast({ title: 'Route deleted', type: 'warning' });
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
