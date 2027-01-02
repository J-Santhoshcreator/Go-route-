/**
 * Admin Bus Management Page (Full CRUD, Private + Govt crew)
 */
import {
  adminCheckRouteWithAi,
  adminDeleteBus,
  adminRearrangeRouteWithAi,
  adminSaveBus,
  adminSaveRoute,
  adminToggleBusActive,
  getRouteAuditSync,
} from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, setButtonLoading, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml } from '../../core/utils.js';
import { getBusBookingMode, getBusServiceScope } from '../../core/transit.js';
import { openQrPreviewModal } from './qr-codes.js';
import {
  buildRouteStopsFromIntermediate,
  formatBreakSummary,
  mountIntermediateStopsEditor,
  openStopsModal,
  renderAiAuditBadge,
  renderAiAuditCard,
  renderAiRearrangeCard,
  sanitizeBreakDurationMin,
  splitRouteStops,
} from './routes.js';
import { renderAdminShell, wireShellControls } from './shared.js';

/* ---------------------------------------------------------------------------
 * 1. Small Readable Helpers
 * --------------------------------------------------------------------------- */

function getAuditToastType(verdict) {
  if (verdict === 'correct') return 'success';
  if (verdict === 'wrong') return 'danger';
  return 'warning';
}

function buildBusRouteMetaText(bus, routes) {
  const assignedRoute = routes.find((r) => r.id === bus.routeId);
  const parts = [];
  if (assignedRoute) {
    const stopsArr = Array.isArray(assignedRoute.stops) ? assignedRoute.stops : [];
    const stopCount = stopsArr.length;
    const midCount = Math.max(0, stopCount - 2);
    const stopLabel = midCount === 1 ? 'stop' : 'stops';
    parts.push(`${midCount} intermediate ${stopLabel}`);
    const breakCount = stopsArr.filter((st) => st?.isBreakStop).length;
    if (breakCount > 0) {
      parts.push(`${breakCount} break/restroom`);
    }
  }
  if (bus.platformBay) parts.push(bus.platformBay);
  if (bus.frequencyNote) parts.push(bus.frequencyNote);
  return parts.join(' · ');
}

/* ---------------------------------------------------------------------------
 * 2. Add / Edit Bus Form Modal
 * --------------------------------------------------------------------------- */

export function openBusFormModal(bus, refreshFn) {
  const s = getState();
  const isEdit = Boolean(bus);
  const dp = bus?.destinationProgress || {};
  const isPrivateInit = bus?.type === 'Private';
  const initialRoute = bus?.routeId ? s.routes.find((r) => r.id === bus.routeId) || null : null;
  let splitInit = splitRouteStops(initialRoute);
  let workingMiddleStops = splitInit.middleStops;
  let aiRouteDistanceKm = initialRoute ? Number(initialRoute.distanceKm) || 0 : null;
  let stopsDirty = false;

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
        <div class="form-field">
          <label class="form-label" for="bf-mode">Ticketing / Booking Mode</label>
          <select id="bf-mode" name="bookingMode" class="select">
            <option value="Booking" ${getBusBookingMode(bus) === 'Booking' ? 'selected' : ''}>Booking / Reservation</option>
            <option value="Walk-In" ${getBusBookingMode(bus) === 'Walk-In' ? 'selected' : ''}>Walk-In / Non-Booking (Paper Ticket)</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-scope">Service Scope</label>
          <select id="bf-scope" name="serviceScope" class="select">
            ${['District', 'Inter-District', 'Inter-State']
              .map(
                (sc) =>
                  `<option value="${sc}" ${getBusServiceScope(bus) === sc ? 'selected' : ''}>${sc}</option>`
              )
              .join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-platform">Platform / Bay (Optional)</label>
          <input id="bf-platform" name="platformBay" class="input" maxlength="40" value="${escapeHtml(bus?.platformBay || '')}" placeholder="e.g. Platform 4" />
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-freq">Frequency / Schedule Note (Optional)</label>
          <input id="bf-freq" name="frequencyNote" class="input" maxlength="80" value="${escapeHtml(bus?.frequencyNote || '')}" placeholder="e.g. Every 30 min · 05:30–22:00" />
        </div>

        <div id="bf-private-break-fields" class="form-field form-field--full card card--compact stack-sm" ${isPrivateInit ? '' : 'hidden'}>
          <div>
            <strong class="text-sm">Private Bus Break / Restroom Stop</strong>
            <p class="text-xs text-muted mt-1">Default break / restroom stop for private buses (if no specific route stops below are marked as Break / Restroom).</p>
          </div>
          <div class="form-grid">
            <div class="form-field">
              <label class="form-label" for="bf-break-loc">Break / Restroom Stop Location</label>
              <input id="bf-break-loc" name="breakLocation" class="input" value="${escapeHtml(dp.breakLocation || '')}" placeholder="e.g. Vikravandi Highway Plaza" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-break-time">Break Time</label>
              <input id="bf-break-time" name="breakTime" type="time" class="input" value="${escapeHtml(dp.breakTime || '10:30')}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-break-dur">Stay Time (min)</label>
              <input id="bf-break-dur" name="breakDurationMin" type="number" min="1" max="180" class="input tabular" value="${escapeHtml(dp.breakDurationMin ?? 20)}" />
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

        <div class="form-field form-field--full card card--compact stack-sm">
          <div class="row-between" style="flex-wrap:wrap; gap:8px;">
            <div>
              <strong class="text-sm">Stops Between Start &amp; Destination</strong>
              <p id="bf-stops-hint" class="text-xs text-muted mt-1">
                Add ordered stops between Starting Point and Destination. If no route is assigned, a route is created automatically when you add stops.
              </p>
            </div>
            <div class="row-wrap">
              <button type="button" id="bf-ai-rearrange-btn" class="btn btn--secondary btn--sm">
                ${icons.sparkles(14)}
                <span>AI Rearrange &amp; Distance</span>
              </button>
              <button type="button" id="bf-ai-check-btn" class="btn btn--secondary btn--sm">
                ${icons.shield(14)}
                <span>AI Check</span>
              </button>
            </div>
          </div>
          <div id="bf-mid-stops-editor" class="stack-sm"></div>
          <div id="bf-ai-audit-host">${bus?.routeId ? renderAiAuditCard(getRouteAuditSync(bus.routeId)) : ''}</div>
        </div>

        <p id="bf-err" class="form-error form-field--full" hidden></p>
      </form>
    `,
    onMount: (backdrop) => {
      const typeSel = backdrop.querySelector('#bf-type');
      const breakBox = backdrop.querySelector('#bf-private-break-fields');
      const routeSel = backdrop.querySelector('#bf-route');
      const originInp = backdrop.querySelector('#bf-origin');
      const destInp = backdrop.querySelector('#bf-dest');
      const stopsHint = backdrop.querySelector('#bf-stops-hint');
      const editorHost = backdrop.querySelector('#bf-mid-stops-editor');
      const aiHost = backdrop.querySelector('#bf-ai-audit-host');
      const aiBtn = backdrop.querySelector('#bf-ai-check-btn');
      const rearrangeBtn = backdrop.querySelector('#bf-ai-rearrange-btn');

      const updateHint = () => {
        if (!stopsHint) return;
        const rId = routeSel?.value || '';
        if (!rId) {
          stopsHint.textContent =
            'Add ordered stops between Starting Point and Destination. If no route is assigned, a route is created automatically when you save stops.';
          return;
        }
        const latestState = getState();
        const sharedCount = latestState.buses.filter(
          (b) => b.routeId === rId && b.id !== bus?.id
        ).length;
        stopsHint.textContent =
          sharedCount > 0
            ? `Linked to selected route (also used by ${sharedCount} other bus${sharedCount === 1 ? '' : 'es'}). Saving edits updates that route.`
            : 'Linked to the selected route. Saving edits updates the stops between Start and Destination.';
      };

      const editor = mountIntermediateStopsEditor({
        container: editorHost,
        getStops: () => workingMiddleStops,
        setStops: (next) => {
          workingMiddleStops = next;
        },
        getOrigin: () => originInp?.value,
        getDestination: () => destInp?.value,
        onChange: () => {
          stopsDirty = true;
        },
      });

      updateHint();

      typeSel?.addEventListener('change', () => {
        if (breakBox) breakBox.hidden = typeSel.value !== 'Private';
      });
      originInp?.addEventListener('input', () => editor.rerender());
      destInp?.addEventListener('input', () => editor.rerender());
      routeSel?.addEventListener('change', () => {
        const picked = routeSel.value
          ? getState().routes.find((r) => r.id === routeSel.value) || null
          : null;
        splitInit = splitRouteStops(picked);
        workingMiddleStops = splitInit.middleStops;
        aiRouteDistanceKm = picked ? Number(picked.distanceKm) || 0 : null;
        stopsDirty = false;
        updateHint();
        editor.rerender();
        if (aiHost) {
          aiHost.innerHTML = picked ? renderAiAuditCard(getRouteAuditSync(picked.id)) : '';
        }
      });

      rearrangeBtn?.addEventListener('click', async () => {
        const originVal = String(originInp?.value || '').trim();
        const destVal = String(destInp?.value || '').trim();
        if (!originVal || !destVal) {
          showToast({ title: 'Missing fields', message: 'Enter starting point and destination first.', type: 'warning' });
          return;
        }
        const linkedRoute = routeSel?.value
          ? getState().routes.find((r) => r.id === routeSel.value) || null
          : null;
        const privDistInp = backdrop.querySelector('#bf-total-dist');
        const totalDist =
          typeSel?.value === 'Private'
            ? Number(privDistInp?.value) || aiRouteDistanceKm || linkedRoute?.distanceKm || 120
            : aiRouteDistanceKm ?? linkedRoute?.distanceKm ?? 0;
        const pendingName = String(backdrop.querySelector('#mid-new-name')?.value || '').trim();
        const draftMiddle = [...workingMiddleStops];
        if (pendingName) {
          const rawDist = backdrop.querySelector('#mid-new-dist')?.value;
          const isPendingBreak = Boolean(backdrop.querySelector('#mid-new-break')?.checked);
          draftMiddle.push({
            id: `st-${Date.now()}-pending`,
            name: pendingName.slice(0, 160),
            distanceKm:
              rawDist !== '' && Number.isFinite(Number(rawDist)) && Number(rawDist) >= 0
                ? Number(rawDist)
                : null,
            eta: String(backdrop.querySelector('#mid-new-eta')?.value || '').trim() || 'TBD',
            state: 'upcoming',
            isBreakStop: isPendingBreak,
            breakDurationMin: isPendingBreak
              ? sanitizeBreakDurationMin(backdrop.querySelector('#mid-new-break-min')?.value, 15)
              : null,
          });
        }
        const stops = buildRouteStopsFromIntermediate({
          origin: originVal,
          destination: destVal,
          totalDistanceKm: totalDist,
          startStop: splitInit.startStop,
          middleStops: draftMiddle,
          endStop: splitInit.endStop,
        });
        setButtonLoading(rearrangeBtn, true, 'Rearranging...');
        try {
          const result = await adminRearrangeRouteWithAi({
            name: linkedRoute?.name || `${originVal} – ${destVal}`,
            origin: originVal,
            destination: destVal,
            distanceKm: totalDist,
            departureTime: backdrop.querySelector('#bf-dep')?.value || '08:00',
            stops,
          });
          splitInit = splitRouteStops({ stops: result.orderedStops });
          workingMiddleStops = splitInit.middleStops;
          aiRouteDistanceKm = result.totalDistanceKm;
          stopsDirty = true;
          if (typeSel?.value === 'Private' && privDistInp) {
            privDistInp.value = String(result.totalDistanceKm);
          }
          editor.rerender();
          if (aiHost) aiHost.innerHTML = renderAiRearrangeCard(result);
          showToast({
            title: 'Route rearranged with AI',
            message: `${result.orderedStops.length} stops ordered · ${result.totalDistanceKm} km total.`,
            type: 'success',
          });
        } catch (err) {
          showToast({ title: 'AI rearrange failed', message: err.message, type: 'danger' });
        } finally {
          rearrangeBtn.disabled = false;
          rearrangeBtn.classList.remove('is-loading');
          rearrangeBtn.innerHTML = `${icons.sparkles(14)}<span>AI Rearrange &amp; Distance</span>`;
        }
      });

      aiBtn?.addEventListener('click', async () => {
        const originVal = String(originInp?.value || '').trim();
        const destVal = String(destInp?.value || '').trim();
        if (!originVal || !destVal) {
          showToast({ title: 'Missing fields', message: 'Enter starting point and destination first.', type: 'warning' });
          return;
        }
        const linkedRoute = routeSel?.value
          ? getState().routes.find((r) => r.id === routeSel.value) || null
          : null;
        const totalDist =
          typeSel?.value === 'Private'
            ? Number(backdrop.querySelector('#bf-total-dist')?.value) || aiRouteDistanceKm || linkedRoute?.distanceKm || 120
            : aiRouteDistanceKm ?? linkedRoute?.distanceKm ?? 0;
        const stops = buildRouteStopsFromIntermediate({
          origin: originVal,
          destination: destVal,
          totalDistanceKm: totalDist,
          startStop: splitInit.startStop,
          middleStops: workingMiddleStops,
          endStop: splitInit.endStop,
        });
        setButtonLoading(aiBtn, true, 'Checking...');
        try {
          const audit = await adminCheckRouteWithAi(
            {
              name: linkedRoute?.name || `${originVal} – ${destVal}`,
              origin: originVal,
              destination: destVal,
              distanceKm: totalDist,
              stops,
            },
            { routeId: linkedRoute?.id || null, saveToFirestore: Boolean(linkedRoute?.id) }
          );
          if (aiHost) aiHost.innerHTML = renderAiAuditCard(audit);
          showToast({
            title: `AI Audit: ${audit.verdict.toUpperCase()}`,
            message: audit.summary,
            type: getAuditToastType(audit.verdict),
          });
        } catch (err) {
          showToast({ title: 'AI check failed', message: err.message, type: 'danger' });
        } finally {
          aiBtn.disabled = false;
          aiBtn.classList.remove('is-loading');
          aiBtn.innerHTML = `${icons.shield(14)}<span>AI Check</span>`;
        }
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
            const originVal = form.origin.value.trim();
            const destVal = form.destination.value.trim();
            const busNumVal = form.busNumber.value.trim();
            if (!busNumVal || !originVal || !destVal) {
              throw new Error('Bus number, starting point, and destination are required.');
            }
            const curState = getState();
            const normBus = busNumVal.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
            const conflictBus = curState.buses.find(
              (b) => String(b.busNumber || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase() === normBus && b.id !== bus?.id
            );
            if (conflictBus) {
              throw new Error(`Bus number ${normBus} already exists.`);
            }
            if (form.driverId.value) {
              const otherDriverBus = curState.buses.find(
                (b) => b.driverId === form.driverId.value && b.id !== bus?.id
              );
              if (otherDriverBus) {
                throw new Error(`Driver ${form.driverId.value} is already assigned to bus ${otherDriverBus.busNumber}.`);
              }
            }
            if (form.conductorId.value) {
              const otherCondBus = curState.buses.find(
                (b) => b.conductorId === form.conductorId.value && b.id !== bus?.id
              );
              if (otherCondBus) {
                throw new Error(`Conductor ${form.conductorId.value} is already assigned to bus ${otherCondBus.busNumber}.`);
              }
            }
            const isPrivate = form.type.value === 'Private';
            const pendingName = String(backdrop.querySelector('#mid-new-name')?.value || '').trim();
            const finalMiddle = [...workingMiddleStops];
            if (pendingName) {
              const rawDist = backdrop.querySelector('#mid-new-dist')?.value;
              const isPendingBreak = Boolean(backdrop.querySelector('#mid-new-break')?.checked);
              finalMiddle.push({
                id: `st-${Date.now()}-pending`,
                name: pendingName.slice(0, 160),
                distanceKm:
                  rawDist !== '' && Number.isFinite(Number(rawDist)) && Number(rawDist) >= 0
                    ? Number(rawDist)
                    : null,
                eta: String(backdrop.querySelector('#mid-new-eta')?.value || '').trim() || 'TBD',
                state: 'upcoming',
                isBreakStop: isPendingBreak,
                breakDurationMin: isPendingBreak
                  ? sanitizeBreakDurationMin(backdrop.querySelector('#mid-new-break-min')?.value, 15)
                  : null,
              });
              stopsDirty = true;
            }

            let resolvedRouteId = form.routeId.value || '';
            const selectedRoute = resolvedRouteId
              ? getState().routes.find((r) => r.id === resolvedRouteId) || null
              : null;

            if (stopsDirty) {
              const validMiddle = finalMiddle.filter((st) => String(st?.name || '').trim().length > 0);
              const totalDist =
                aiRouteDistanceKm != null
                  ? aiRouteDistanceKm
                  : isPrivate
                    ? Number(form.totalDistanceKm.value) || selectedRoute?.distanceKm || 120
                    : selectedRoute?.distanceKm || 0;
              if (selectedRoute) {
                const stops = buildRouteStopsFromIntermediate({
                  origin: selectedRoute.origin || originVal,
                  destination: selectedRoute.destination || destVal,
                  totalDistanceKm: totalDist,
                  startStop: splitInit.startStop,
                  middleStops: validMiddle,
                  endStop: splitInit.endStop,
                });
                await adminSaveRoute(
                  {
                    name: selectedRoute.name,
                    origin: selectedRoute.origin || originVal,
                    destination: selectedRoute.destination || destVal,
                    distanceKm: aiRouteDistanceKm != null ? aiRouteDistanceKm : Number(selectedRoute.distanceKm) || totalDist,
                    stops,
                  },
                  selectedRoute.id
                );
              } else if (validMiddle.length > 0) {
                const stops = buildRouteStopsFromIntermediate({
                  origin: originVal,
                  destination: destVal,
                  totalDistanceKm: totalDist,
                  startStop: null,
                  middleStops: validMiddle,
                  endStop: null,
                });
                const createdRoute = await adminSaveRoute({
                  name: `${originVal} – ${destVal}`.slice(0, 160),
                  origin: originVal,
                  destination: destVal,
                  distanceKm: totalDist,
                  stops,
                });
                resolvedRouteId = createdRoute.id;
              }
            }

            await adminSaveBus(
              {
                busNumber: form.busNumber.value,
                type: form.type.value,
                origin: originVal,
                destination: destVal,
                departureTime: form.departureTime.value,
                routeId: resolvedRouteId,
                driverId: form.driverId.value,
                conductorId: form.conductorId.value,
                tripStatus: form.tripStatus.value,
                active: form.active.value === 'true',
                bookingMode: form.bookingMode.value,
                serviceScope: form.serviceScope.value,
                platformBay: form.platformBay.value,
                frequencyNote: form.frequencyNote.value,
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

/* ---------------------------------------------------------------------------
 * 3. Bus Details Modal (Read-Only View)
 * --------------------------------------------------------------------------- */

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
        <div><div class="kv-item__label">Mode &amp; Scope</div><div class="kv-item__value">${escapeHtml(getBusBookingMode(bus))} · ${escapeHtml(getBusServiceScope(bus))}</div></div>
        <div><div class="kv-item__label">Status</div><div class="kv-item__value">${bus.active ? 'Active' : 'Inactive'} · ${escapeHtml(bus.tripStatus)}</div></div>
        <div><div class="kv-item__label">Origin</div><div class="kv-item__value">${escapeHtml(bus.origin)}</div></div>
        <div><div class="kv-item__label">Destination</div><div class="kv-item__value">${escapeHtml(bus.destination)}</div></div>
        <div><div class="kv-item__label">Route</div><div class="kv-item__value">${escapeHtml(route?.name || 'Not assigned')}</div></div>
        <div><div class="kv-item__label">Departure</div><div class="kv-item__value tabular">${escapeHtml(bus.departureTime)}${bus.platformBay ? ` · ${escapeHtml(bus.platformBay)}` : ''}</div></div>
        ${bus.frequencyNote ? `<div><div class="kv-item__label">Schedule / Frequency</div><div class="kv-item__value">${escapeHtml(bus.frequencyNote)}</div></div>` : ''}
        <div><div class="kv-item__label">Driver</div><div class="kv-item__value">${escapeHtml(driver ? `${driver.fullName} (${driver.id})` : 'Unassigned')}</div></div>
        <div><div class="kv-item__label">Conductor</div><div class="kv-item__value">${escapeHtml(cond ? `${cond.fullName} (${cond.id})` : 'Unassigned')}</div></div>
        ${
          route?.stops?.length
            ? `<div style="grid-column: 1 / -1;">
                <div class="kv-item__label">Ordered Stops (${route.stops.length} total)</div>
                <div class="stops-preview text-xs mt-1">
                  ${route.stops
                    .map((st, idx) => {
                      const breakBadge = st.isBreakStop
                        ? ` <span class="badge badge--warning" style="padding:1px 6px; font-size:10px;">Break · ${escapeHtml(sanitizeBreakDurationMin(st.breakDurationMin, 15))}m</span>`
                        : '';
                      return `<span>${escapeHtml(st.name)}${breakBadge}</span>${idx < route.stops.length - 1 ? '<span class="stops-preview__sep">→</span>' : ''}`;
                    })
                    .join('')}
                </div>
              </div>`
            : ''
        }
        ${
          formatBreakSummary(route?.stops)
            ? `<div style="grid-column: 1 / -1;"><div class="kv-item__label">Break / Restroom Stops</div><div class="kv-item__value">${escapeHtml(formatBreakSummary(route.stops))}</div></div>`
            : bus.type === 'Private' && dp
              ? `<div style="grid-column: 1 / -1;"><div class="kv-item__label">Break / Restroom Stop</div><div class="kv-item__value">${escapeHtml(dp.breakLocation || 'Scheduled')} · ${escapeHtml(dp.breakTime || '10:30')} (${escapeHtml(dp.breakDurationMin || 20)} min stay)</div></div>`
              : ''
        }
      </div>
    `,
    footerButtons: [{ label: 'Close', variant: 'btn--secondary' }],
  });
}

/* ---------------------------------------------------------------------------
 * 4. Main Buses List Page
 * --------------------------------------------------------------------------- */

export function renderBusesPage(root, navigate) {
  let query = '';
  let typeFilter = 'all';
  let modeFilter = 'all';

  const draw = () => {
    const s = getState();
    const filtered = s.buses.filter((b) => {
      const matchType = typeFilter === 'all' ? true : b.type === typeFilter;
      const matchMode = modeFilter === 'all' ? true : getBusBookingMode(b) === modeFilter;
      const q = query.trim().toLowerCase();
      const matchQ =
        !q ||
        b.busNumber.toLowerCase().includes(q) ||
        b.origin.toLowerCase().includes(q) ||
        b.destination.toLowerCase().includes(q) ||
        getBusServiceScope(b).toLowerCase().includes(q);
      return matchType && matchMode && matchQ;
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
            <div class="segmented">
              ${['all', 'Booking', 'Walk-In']
                .map(
                  (m) =>
                    `<button type="button" class="segmented__btn ${modeFilter === m ? 'is-active' : ''}" data-mode-filter="${m}">
                      ${m === 'all' ? 'All Modes' : m}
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
                          <td>
                            <div class="stack-xs" style="gap:4px;">
                              <span class="badge ${b.type === 'Government' ? 'badge--govt' : 'badge--private'}">${escapeHtml(b.type)}</span>
                              <span class="badge ${getBusBookingMode(b) === 'Walk-In' ? 'badge--warning' : 'badge--neutral'}">${escapeHtml(getBusBookingMode(b))} · ${escapeHtml(getBusServiceScope(b))}</span>
                            </div>
                          </td>
                          <td>
                            <div class="row-wrap" style="gap:6px;">
                              <span>${escapeHtml(b.origin)} → ${escapeHtml(b.destination)}</span>
                              ${b.routeId ? renderAiAuditBadge(getRouteAuditSync(b.routeId)) : ''}
                            </div>
                            ${
                              buildBusRouteMetaText(b, s.routes)
                                ? `<div class="text-xs text-muted">${escapeHtml(buildBusRouteMetaText(b, s.routes))}</div>`
                                : ''
                            }
                          </td>
                          <td class="tabular">${escapeHtml(b.departureTime)}</td>
                          <td>${escapeHtml(driverName(b.driverId))}</td>
                          <td>${escapeHtml(condName(b.conductorId))}</td>
                          <td><span class="badge ${b.active ? 'badge--success' : 'badge--danger'}">${b.active ? 'Active' : 'Inactive'}</span></td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-view-bus="${escapeHtml(b.id)}" aria-label="View bus">${icons.eye(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-stops-bus="${escapeHtml(b.id)}" title="Add or manage stops" aria-label="Manage stops">${icons.mapPin(15)}</button>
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

    root.querySelectorAll('[data-mode-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        modeFilter = btn.dataset.modeFilter;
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
    root.querySelectorAll('[data-stops-bus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const latest = getState();
        const bus = latest.buses.find((b) => b.id === btn.dataset.stopsBus);
        if (!bus) return;
        const linkedRoute = bus.routeId ? latest.routes.find((r) => r.id === bus.routeId) : null;
        if (linkedRoute) {
          openStopsModal(linkedRoute, draw);
        } else {
          openBusFormModal(bus, draw);
        }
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
