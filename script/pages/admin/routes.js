/**
 * Admin Route Management Page (CRUD + Stop Add/Edit/Delete/Reorder)
 */
import {
  adminApplyRearrangedRoute,
  adminCheckRouteWithAi,
  adminDeleteRoute,
  adminRearrangeRouteWithAi,
  adminSaveRoute,
  getRouteAuditSync,
} from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, setButtonLoading, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml, formatDateTime } from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

/* ---------------------------------------------------------------------------
 * 1. AI Audit & Rearrange Display Helpers
 * --------------------------------------------------------------------------- */

function auditBadgeMeta(verdict) {
  if (verdict === 'correct') {
    return { label: 'AI: Correct', cls: 'badge--success' };
  }
  if (verdict === 'wrong') {
    return { label: 'AI: Wrong', cls: 'badge--danger' };
  }
  return { label: 'AI: Review', cls: 'badge--warning' };
}

function getAuditToastType(verdict) {
  if (verdict === 'correct') return 'success';
  if (verdict === 'wrong') return 'danger';
  return 'warning';
}

function getAuditCardColors(verdict) {
  if (verdict === 'wrong') {
    return { border: '#e6b7b7', background: '#fdf6f6' };
  }
  if (verdict === 'warning') {
    return { border: '#ebd29b', background: '#fffbf0' };
  }
  return { border: '#b7dec7', background: '#f4fbf7' };
}

export function renderAiAuditBadge(audit) {
  if (!audit) return '';
  const meta = auditBadgeMeta(audit.verdict);
  return `<span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>`;
}

export function renderAiAuditCard(audit) {
  if (!audit) return '';
  const meta = auditBadgeMeta(audit.verdict);
  const colors = getAuditCardColors(audit.verdict);
  const diffText =
    audit.differenceKm != null
      ? `${audit.differenceKm > 0 ? '+' : ''}${audit.differenceKm} km`
      : '—';
  const checkedWhen = audit.checkedAt ? formatDateTime(audit.checkedAt) : '';

  return `
    <div class="card card--compact stack-sm" style="border-color:${colors.border}; background:${colors.background};">
      <div class="row-between" style="flex-wrap:wrap; gap:8px;">
        <div class="row-wrap">
          <span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>
          <span class="badge badge--neutral">Admin Only · Hidden from Passengers</span>
        </div>
        <span class="text-xs text-muted tabular">
          ${escapeHtml(checkedWhen)}
        </span>
      </div>
      <p class="text-sm">${escapeHtml(audit.summary || '')}</p>
      <div class="kv-list">
        <div>
          <div class="kv-item__label">Route Order</div>
          <div class="kv-item__value">${audit.routeCorrect ? 'Valid' : 'Issue Detected'}</div>
        </div>
        <div>
          <div class="kv-item__label">Entered Distance</div>
          <div class="kv-item__value tabular">${escapeHtml(audit.enteredDistanceKm)} km</div>
        </div>
        <div>
          <div class="kv-item__label">AI Est. Road Distance</div>
          <div class="kv-item__value tabular">${audit.estimatedDistanceKm != null ? `~${escapeHtml(audit.estimatedDistanceKm)} km` : 'Unavailable'}</div>
        </div>
        <div>
          <div class="kv-item__label">Difference</div>
          <div class="kv-item__value tabular">${escapeHtml(diffText)} (${escapeHtml(audit.confidence || 'medium')} conf.)</div>
        </div>
      </div>
      ${
        Array.isArray(audit.issues) && audit.issues.length
          ? `<div class="stack-xs">
              <div class="kv-item__label">Issues Found</div>
              <ul class="text-xs" style="margin:0; padding-left:18px; display:grid; gap:4px;">
                ${audit.issues.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
              </ul>
            </div>`
          : ''
      }
      ${
        Array.isArray(audit.suggestedStopsOrder) && audit.suggestedStopsOrder.length
          ? `<div class="stack-xs">
              <div class="kv-item__label">Suggested Order</div>
              <div class="stops-preview text-xs">
                ${audit.suggestedStopsOrder.map((st, idx) => `<span>${escapeHtml(st)}</span>${idx < audit.suggestedStopsOrder.length - 1 ? '<span class="stops-preview__sep">→</span>' : ''}`).join('')}
              </div>
            </div>`
          : ''
      }
    </div>
  `;
}

export function renderAiRearrangeCard(result) {
  if (!result) return '';
  const stops = Array.isArray(result.orderedStops) ? result.orderedStops : [];
  const distChanged = Math.abs((result.totalDistanceKm || 0) - (result.previousDistanceKm || 0)) >= 0.5;
  return `
    <div class="card card--compact stack-sm" style="border-color:#b7dec7; background:#f4fbf7;">
      <div class="row-between" style="flex-wrap:wrap; gap:8px;">
        <div class="row-wrap">
          <span class="badge badge--success">AI Rearranged</span>
          ${result.changedOrder ? '<span class="badge badge--govt">Order Updated</span>' : '<span class="badge badge--neutral">Order Confirmed</span>'}
          ${distChanged ? '<span class="badge badge--warning">Distance Updated</span>' : ''}
        </div>
        <span class="text-xs text-muted tabular">${escapeHtml(result.confidence || 'medium')} confidence</span>
      </div>
      <p class="text-sm">${escapeHtml(result.summary || '')}</p>
      <div class="kv-list">
        <div>
          <div class="kv-item__label">Previous Distance</div>
          <div class="kv-item__value tabular">${escapeHtml(result.previousDistanceKm ?? 0)} km</div>
        </div>
        <div>
          <div class="kv-item__label">AI Corrected Distance</div>
          <div class="kv-item__value tabular">${escapeHtml(result.totalDistanceKm ?? 0)} km</div>
        </div>
        <div>
          <div class="kv-item__label">Stops Ordered</div>
          <div class="kv-item__value tabular">${stops.length} stops</div>
        </div>
      </div>
      <p class="text-xs text-muted">Review the updated order and distances above, then click Save to apply them to Firebase.</p>
    </div>
  `;
}

export function openAiRearrangePreviewModal({ route, result, onApply }) {
  if (!route || !result) return;
  const currentStops = Array.isArray(route.stops) ? route.stops : [];
  const nextStops = Array.isArray(result.orderedStops) ? result.orderedStops : [];
  const renderStopList = (list) =>
    list.length
      ? list
          .map(
            (st, idx) => `
            <div class="row-between" style="padding:6px 8px; border-bottom:1px solid var(--color-border); gap:8px;">
              <span class="text-xs">
                <strong>${idx + 1}.</strong> ${escapeHtml(st.name || '')}
                ${st.isBreakStop ? `<span class="badge badge--warning" style="margin-left:6px;">Break / Restroom · ${escapeHtml(sanitizeBreakDurationMin(st.breakDurationMin, 15))} min</span>` : ''}
              </span>
              <span class="text-xs text-muted tabular">${st.distanceKm != null ? `${escapeHtml(st.distanceKm)} km` : '—'}${st.eta ? ` · ${escapeHtml(st.eta)}` : ''}</span>
            </div>`
          )
          .join('')
      : `<p class="text-xs text-muted" style="padding:8px;">No stops listed.</p>`;

  openModal({
    title: `AI Rearrange · ${route.name}`,
    size: 'lg',
    bodyHtml: `
      <div class="stack-md">
        <div class="card card--compact stack-sm" style="border-color:#b7dec7; background:#f4fbf7;">
          <div class="row-between" style="flex-wrap:wrap; gap:8px;">
            <div class="row-wrap">
              <span class="badge badge--success">Proposed Order &amp; Distance</span>
              <span class="badge badge--neutral">${escapeHtml(result.confidence || 'medium')} confidence</span>
            </div>
            <span class="text-xs tabular">
              <strong>${escapeHtml(result.previousDistanceKm ?? route.distanceKm ?? 0)} km</strong>
              →
              <strong>${escapeHtml(result.totalDistanceKm)} km</strong>
            </span>
          </div>
          <p class="text-sm">${escapeHtml(result.summary || '')}</p>
        </div>

        <div class="form-grid">
          <div class="card card--compact stack-xs">
            <div class="kv-item__label">Current Order (${escapeHtml(route.distanceKm ?? 0)} km)</div>
            <div>${renderStopList(currentStops)}</div>
          </div>
          <div class="card card--compact stack-xs" style="border-color:#b7dec7;">
            <div class="kv-item__label">AI Rearranged Order (${escapeHtml(result.totalDistanceKm)} km)</div>
            <div>${renderStopList(nextStops)}</div>
          </div>
        </div>
      </div>
    `,
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: 'Apply Order & Distance',
        variant: 'btn--primary',
        onClick: async () => {
          try {
            await adminApplyRearrangedRoute(route, result);
            showToast({
              title: 'Route rearranged & saved',
              message: `${nextStops.length} stops ordered · ${result.totalDistanceKm} km total.`,
              type: 'success',
            });
            if (typeof onApply === 'function') onApply();
          } catch (err) {
            showToast({ title: 'Apply failed', message: err.message, type: 'danger' });
            return false;
          }
        },
      },
    ],
  });
}

export function openAiAuditReportModal(audit, refreshFn = null) {
  if (!audit) return;
  const linkedRoute =
    audit.routeId && audit.routeId !== 'UNSAVED'
      ? (getState().routes || []).find((r) => r.id === audit.routeId) || null
      : null;
  const footerButtons = [{ label: 'Close', variant: 'btn--secondary' }];
  if (linkedRoute && audit.verdict !== 'correct') {
    footerButtons.push({
      label: 'AI Rearrange & Fix',
      variant: 'btn--primary',
      onClick: async () => {
        try {
          const rearranged = await adminRearrangeRouteWithAi(linkedRoute);
          setTimeout(() => {
            openAiRearrangePreviewModal({ route: linkedRoute, result: rearranged, onApply: refreshFn });
          }, 0);
        } catch (err) {
          showToast({ title: 'AI rearrange failed', message: err.message, type: 'danger' });
          return false;
        }
      },
    });
  }
  openModal({
    title: `AI Route Audit · ${audit.routeName}`,
    size: 'lg',
    bodyHtml: renderAiAuditCard(audit),
    footerButtons,
  });
}

/* ---------------------------------------------------------------------------
 * 2. Stop Splitting & Reusable Intermediate Stops Editor
 * --------------------------------------------------------------------------- */

export const MAX_ROUTE_STOPS = 50;
const MAX_INTERMEDIATE_STOPS = MAX_ROUTE_STOPS - 2;

function sanitizeDistanceKm(raw) {
  if (raw === '' || raw === null || raw === undefined) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.min(20000, Math.round(num * 10) / 10);
}

export function sanitizeBreakDurationMin(raw, fallback = 15) {
  if (raw === '' || raw === null || raw === undefined) return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.min(180, Math.round(num));
}

export function formatBreakSummary(stops) {
  const breaks = (Array.isArray(stops) ? stops : []).filter((st) => st?.isBreakStop);
  if (!breaks.length) return '';
  return breaks
    .map((st) => `${st.name} (${sanitizeBreakDurationMin(st.breakDurationMin, 15)} min)`)
    .join(', ');
}

export function splitRouteStops(route) {
  const stops = Array.isArray(route?.stops) ? structuredClone(route.stops) : [];
  if (stops.length === 0) {
    return { startStop: null, middleStops: [], endStop: null };
  }
  if (stops.length === 1) {
    return { startStop: stops[0], middleStops: [], endStop: null };
  }
  return {
    startStop: stops[0],
    middleStops: stops.slice(1, -1),
    endStop: stops[stops.length - 1],
  };
}

export function buildRouteStopsFromIntermediate({
  origin,
  destination,
  totalDistanceKm = 0,
  startStop = null,
  middleStops = [],
  endStop = null,
}) {
  const cleanOrigin = String(origin || '').trim().slice(0, 160);
  const cleanDest = String(destination || '').trim().slice(0, 160);
  const cleanTotalDist = sanitizeDistanceKm(totalDistanceKm) ?? 0;

  const first = {
    ...(startStop || {}),
    id: startStop?.id || `st-${Date.now()}-start`,
    name: cleanOrigin || startStop?.name || 'Origin',
    state: startStop?.state || 'current',
    distanceKm: startStop?.distanceKm != null ? sanitizeDistanceKm(startStop.distanceKm) ?? 0 : 0,
    eta: String(startStop?.eta || '08:00').trim() || '08:00',
  };

  const cleanedMiddle = (middleStops || [])
    .filter((st) => String(st?.name || '').trim().length > 0)
    .slice(0, MAX_INTERMEDIATE_STOPS)
    .map((st, idx) => {
      const isBreak = Boolean(st.isBreakStop);
      return {
        ...st,
        id: st.id || `st-${Date.now()}-${idx + 1}`,
        name: String(st.name).trim().slice(0, 160),
        eta: String(st.eta || '').trim() || 'TBD',
        state: st.state || 'upcoming',
        distanceKm: sanitizeDistanceKm(st.distanceKm),
        isBreakStop: isBreak,
        breakDurationMin: isBreak ? sanitizeBreakDurationMin(st.breakDurationMin, 15) : null,
      };
    });

  const last = {
    ...(endStop || {}),
    id: endStop?.id || `st-${Date.now()}-end`,
    name: cleanDest || endStop?.name || 'Destination',
    state: endStop?.state || 'upcoming',
    distanceKm: cleanTotalDist > 0 ? cleanTotalDist : sanitizeDistanceKm(endStop?.distanceKm) ?? 0,
    eta: String(endStop?.eta || '09:00').trim() || '09:00',
  };

  return [first, ...cleanedMiddle, last];
}

export function mountIntermediateStopsEditor({
  container,
  getStops,
  setStops,
  getOrigin,
  getDestination,
  onChange = () => {},
}) {
  const render = () => {
    const stops = getStops();
    const originLabel = String(getOrigin?.() || '').trim() || 'Starting Point';
    const destLabel = String(getDestination?.() || '').trim() || 'Destination';
    const atLimit = stops.length >= MAX_INTERMEDIATE_STOPS;

    container.innerHTML = `
      <div class="stack-sm">
        <div class="stop-editor-row stop-editor-row--endpoint">
          <span class="stop-editor-row__order">1</span>
          <div class="stop-editor-meta">
            <span class="badge badge--govt">Start</span>
            <strong class="text-sm truncate">${escapeHtml(originLabel)}</strong>
          </div>
          <span class="text-xs text-muted">0 km</span>
          <span class="text-xs text-muted">Origin</span>
        </div>

        ${
          stops.length
            ? stops
                .map((st, idx) => {
                  const isBreak = Boolean(st.isBreakStop);
                  const stayMin = isBreak ? sanitizeBreakDurationMin(st.breakDurationMin, 15) : 15;
                  return `
                  <div class="stop-editor-item ${isBreak ? 'is-break-stop' : ''}">
                    <div class="stop-editor-row stop-editor-row--detailed">
                      <span class="stop-editor-row__order">${idx + 2}</span>
                      <input class="input" data-mid-name="${idx}" maxlength="160" value="${escapeHtml(st.name || '')}" placeholder="Stop name" aria-label="Intermediate stop name ${idx + 1}" />
                      <input class="input tabular" type="number" min="0" max="20000" step="0.1" data-mid-dist="${idx}" value="${escapeHtml(st.distanceKm ?? '')}" placeholder="km" aria-label="Stop distance km ${idx + 1}" />
                      <input class="input tabular" data-mid-eta="${idx}" value="${escapeHtml(st.eta || '')}" placeholder="ETA" aria-label="Stop ETA ${idx + 1}" />
                      <div class="table__actions">
                        <button type="button" class="btn btn--ghost btn--sm" data-mid-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="Move stop up">${icons.arrowUp(14)}</button>
                        <button type="button" class="btn btn--ghost btn--sm" data-mid-down="${idx}" ${idx === stops.length - 1 ? 'disabled' : ''} aria-label="Move stop down">${icons.arrowDown(14)}</button>
                        <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-mid-del="${idx}" aria-label="Remove stop">${icons.trash(14)}</button>
                      </div>
                    </div>
                    <div class="stop-editor-break">
                      <label class="stop-break-toggle">
                        <input type="checkbox" data-mid-break="${idx}" ${isBreak ? 'checked' : ''} />
                        <span>Break / Restroom stop</span>
                      </label>
                      <div class="stop-break-duration" data-mid-break-wrap="${idx}" ${isBreak ? '' : 'hidden'}>
                        <label class="text-xs text-muted" for="mid-break-min-${idx}">Stay time:</label>
                        <input id="mid-break-min-${idx}" class="input input--sm tabular stop-break-input" type="number" min="1" max="180" step="1" data-mid-break-min="${idx}" value="${escapeHtml(stayMin)}" aria-label="Break stay time in minutes for stop ${idx + 1}" />
                        <span class="text-xs text-muted">min</span>
                      </div>
                    </div>
                  </div>`;
                })
                .join('')
            : `<p class="text-xs text-muted" style="padding:4px 8px;">No intermediate stops added yet. Add stops below to appear between Start and Destination.</p>`
        }

        <div class="stop-editor-row stop-editor-row--endpoint">
          <span class="stop-editor-row__order">${stops.length + 2}</span>
          <div class="stop-editor-meta">
            <span class="badge badge--success">End</span>
            <strong class="text-sm truncate">${escapeHtml(destLabel)}</strong>
          </div>
          <span class="text-xs text-muted">Final</span>
          <span class="text-xs text-muted">Destination</span>
        </div>
      </div>

      <div class="stack-xs" style="padding-top:8px; border-top:1px solid var(--color-border);">
        <div class="row-wrap">
          <input id="mid-new-name" class="input" style="flex:1; min-width:160px;" maxlength="160" placeholder="Add stop between start & destination..." ${atLimit ? 'disabled' : ''} />
          <input id="mid-new-dist" class="input tabular" type="number" min="0" max="20000" step="0.1" style="width:92px;" placeholder="km" ${atLimit ? 'disabled' : ''} />
          <input id="mid-new-eta" class="input tabular" style="width:96px;" placeholder="ETA 09:15" ${atLimit ? 'disabled' : ''} />
          <button type="button" id="mid-add-btn" class="btn btn--secondary btn--sm" ${atLimit ? 'disabled' : ''}>${icons.plus(14)}<span>Add Stop</span></button>
        </div>
        <div class="stop-editor-break stop-editor-break--new">
          <label class="stop-break-toggle">
            <input type="checkbox" id="mid-new-break" ${atLimit ? 'disabled' : ''} />
            <span>Mark as Break / Restroom stop</span>
          </label>
          <div class="stop-break-duration" id="mid-new-break-wrap" hidden>
            <label class="text-xs text-muted" for="mid-new-break-min">Stay time:</label>
            <input id="mid-new-break-min" class="input input--sm tabular stop-break-input" type="number" min="1" max="180" step="1" value="15" ${atLimit ? 'disabled' : ''} />
            <span class="text-xs text-muted">min</span>
          </div>
        </div>
      </div>
      ${atLimit ? `<p class="text-xs text-muted">Maximum of ${MAX_INTERMEDIATE_STOPS} intermediate stops reached (${MAX_ROUTE_STOPS} total including start & destination).</p>` : ''}
    `;

    container.querySelectorAll('[data-mid-name]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const next = getStops();
        next[Number(inp.dataset.midName)].name = inp.value;
        setStops(next);
        onChange(next);
      });
    });
    container.querySelectorAll('[data-mid-dist]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const next = getStops();
        next[Number(inp.dataset.midDist)].distanceKm = sanitizeDistanceKm(inp.value);
        setStops(next);
        onChange(next);
      });
    });
    container.querySelectorAll('[data-mid-eta]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const next = getStops();
        next[Number(inp.dataset.midEta)].eta = inp.value;
        setStops(next);
        onChange(next);
      });
    });
    container.querySelectorAll('[data-mid-break]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const idx = Number(chk.dataset.midBreak);
        const next = getStops();
        const isBreak = Boolean(chk.checked);
        next[idx].isBreakStop = isBreak;
        next[idx].breakDurationMin = isBreak
          ? sanitizeBreakDurationMin(next[idx].breakDurationMin, 15)
          : null;
        setStops(next);
        onChange(next);
        const wrap = container.querySelector(`[data-mid-break-wrap="${idx}"]`);
        if (wrap) wrap.hidden = !isBreak;
        chk.closest('.stop-editor-item')?.classList.toggle('is-break-stop', isBreak);
      });
    });
    container.querySelectorAll('[data-mid-break-min]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const idx = Number(inp.dataset.midBreakMin);
        const next = getStops();
        next[idx].breakDurationMin = sanitizeBreakDurationMin(inp.value, 15);
        setStops(next);
        onChange(next);
      });
    });
    container.querySelectorAll('[data-mid-up]').forEach((b) => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.midUp);
        const next = getStops();
        [next[i - 1], next[i]] = [next[i], next[i - 1]];
        setStops(next);
        onChange(next);
        render();
      });
    });
    container.querySelectorAll('[data-mid-down]').forEach((b) => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.midDown);
        const next = getStops();
        [next[i + 1], next[i]] = [next[i], next[i + 1]];
        setStops(next);
        onChange(next);
        render();
      });
    });
    container.querySelectorAll('[data-mid-del]').forEach((b) => {
      b.addEventListener('click', () => {
        const next = getStops();
        next.splice(Number(b.dataset.midDel), 1);
        setStops(next);
        onChange(next);
        render();
      });
    });

    const newBreakChk = container.querySelector('#mid-new-break');
    const newBreakWrap = container.querySelector('#mid-new-break-wrap');
    newBreakChk?.addEventListener('change', () => {
      if (newBreakWrap) newBreakWrap.hidden = !newBreakChk.checked;
    });

    const addStopAction = () => {
      const nameInp = container.querySelector('#mid-new-name');
      const distInp = container.querySelector('#mid-new-dist');
      const etaInp = container.querySelector('#mid-new-eta');
      const breakChk = container.querySelector('#mid-new-break');
      const breakMinInp = container.querySelector('#mid-new-break-min');
      const name = String(nameInp?.value || '').trim().slice(0, 160);
      if (!name) return;
      const current = getStops();
      if (current.length >= MAX_INTERMEDIATE_STOPS) {
        showToast({ title: 'Stop limit reached', message: `Up to ${MAX_ROUTE_STOPS} total stops allowed per route.`, type: 'warning' });
        return;
      }
      const isBreak = Boolean(breakChk?.checked);
      const next = [
        ...current,
        {
          id: `st-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          name,
          distanceKm: sanitizeDistanceKm(distInp?.value),
          eta: String(etaInp?.value || '').trim() || 'TBD',
          state: 'upcoming',
          isBreakStop: isBreak,
          breakDurationMin: isBreak ? sanitizeBreakDurationMin(breakMinInp?.value, 15) : null,
        },
      ];
      setStops(next);
      onChange(next);
      render();
      container.querySelector('#mid-new-name')?.focus();
    };

    container.querySelector('#mid-add-btn')?.addEventListener('click', addStopAction);
    container.querySelector('#mid-new-name')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addStopAction();
      }
    });
  };

  render();
  return { rerender: render };
}

/* ---------------------------------------------------------------------------
 * 3. Add / Edit Route Form Modal
 * --------------------------------------------------------------------------- */

export function openRouteFormModal(route, refreshFn) {
  const isEdit = Boolean(route);
  const { startStop: initStart, middleStops: initialMid, endStop: initEnd } = splitRouteStops(route);
  let startStop = initStart;
  let workingMiddleStops = initialMid;
  let endStop = initEnd;

  openModal({
    title: isEdit ? 'Edit Route' : 'Add New Route',
    size: 'lg',
    bodyHtml: `
      <form id="route-form" class="form-grid">
        <div class="form-field form-field--full">
          <label class="form-label" for="rf-name">Route Name<span class="form-label__req">*</span></label>
          <input id="rf-name" name="name" class="input" maxlength="160" required value="${escapeHtml(route?.name || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rf-origin">Starting Point (Origin)<span class="form-label__req">*</span></label>
          <input id="rf-origin" name="origin" class="input" maxlength="160" required value="${escapeHtml(route?.origin || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rf-dest">Destination<span class="form-label__req">*</span></label>
          <input id="rf-dest" name="destination" class="input" maxlength="160" required value="${escapeHtml(route?.destination || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rf-dist">Total Distance (km)</label>
          <input id="rf-dist" name="distanceKm" type="number" min="0" max="20000" step="0.1" class="input tabular" value="${escapeHtml(route?.distanceKm ?? 25)}" />
        </div>
        <div class="form-field form-field--full card card--compact stack-sm">
          <div class="row-between" style="flex-wrap:wrap; gap:8px;">
            <div>
              <strong class="text-sm">Stops Between Start &amp; Destination</strong>
              <p class="text-xs text-muted mt-1">Add intermediate stops in order. Starting point and destination are kept automatically at the beginning and end.</p>
            </div>
            <div class="row-wrap">
              <button type="button" id="rf-ai-rearrange-btn" class="btn btn--secondary btn--sm">
                ${icons.sparkles(14)}
                <span>AI Rearrange &amp; Distance</span>
              </button>
              <button type="button" id="rf-ai-check-btn" class="btn btn--secondary btn--sm">
                ${icons.shield(14)}
                <span>AI Check</span>
              </button>
            </div>
          </div>
          <div id="rf-mid-stops-editor" class="stack-sm"></div>
          <div id="rf-ai-audit-host">${route?.id ? renderAiAuditCard(getRouteAuditSync(route.id)) : ''}</div>
        </div>
      </form>
    `,
    onMount: (backdrop) => {
      const originInp = backdrop.querySelector('#rf-origin');
      const destInp = backdrop.querySelector('#rf-dest');
      const distInp = backdrop.querySelector('#rf-dist');
      const nameInp = backdrop.querySelector('#rf-name');
      const editorHost = backdrop.querySelector('#rf-mid-stops-editor');
      const aiHost = backdrop.querySelector('#rf-ai-audit-host');
      const aiBtn = backdrop.querySelector('#rf-ai-check-btn');
      const rearrangeBtn = backdrop.querySelector('#rf-ai-rearrange-btn');
      const editor = mountIntermediateStopsEditor({
        container: editorHost,
        getStops: () => workingMiddleStops,
        setStops: (next) => {
          workingMiddleStops = next;
        },
        getOrigin: () => originInp?.value,
        getDestination: () => destInp?.value,
      });
      originInp?.addEventListener('input', () => editor.rerender());
      destInp?.addEventListener('input', () => editor.rerender());

      rearrangeBtn?.addEventListener('click', async () => {
        const originVal = String(originInp?.value || '').trim();
        const destVal = String(destInp?.value || '').trim();
        if (!originVal || !destVal) {
          showToast({ title: 'Missing fields', message: 'Enter starting point and destination first.', type: 'warning' });
          return;
        }
        const pendingName = String(backdrop.querySelector('#mid-new-name')?.value || '').trim();
        const draftMiddle = [...workingMiddleStops];
        if (pendingName && draftMiddle.length < MAX_INTERMEDIATE_STOPS) {
          const isPendingBreak = Boolean(backdrop.querySelector('#mid-new-break')?.checked);
          draftMiddle.push({
            id: `st-${Date.now()}-pending`,
            name: pendingName,
            distanceKm: sanitizeDistanceKm(backdrop.querySelector('#mid-new-dist')?.value),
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
          totalDistanceKm: distInp?.value,
          startStop,
          middleStops: draftMiddle,
          endStop,
        });
        setButtonLoading(rearrangeBtn, true, 'Rearranging...');
        try {
          const result = await adminRearrangeRouteWithAi({
            name: nameInp?.value || `${originVal} – ${destVal}`,
            origin: originVal,
            destination: destVal,
            distanceKm: sanitizeDistanceKm(distInp?.value) ?? 0,
            stops,
          });
          const nextSplit = splitRouteStops({ stops: result.orderedStops });
          startStop = nextSplit.startStop;
          workingMiddleStops = nextSplit.middleStops;
          endStop = nextSplit.endStop;
          if (distInp) distInp.value = String(result.totalDistanceKm);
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
        const stops = buildRouteStopsFromIntermediate({
          origin: originVal,
          destination: destVal,
          totalDistanceKm: distInp?.value,
          startStop,
          middleStops: workingMiddleStops,
          endStop,
        });
        setButtonLoading(aiBtn, true, 'Checking...');
        try {
          const audit = await adminCheckRouteWithAi(
            {
              name: nameInp?.value || `${originVal} – ${destVal}`,
              origin: originVal,
              destination: destVal,
              distanceKm: sanitizeDistanceKm(distInp?.value) ?? 0,
              stops,
            },
            { routeId: route?.id || null, saveToFirestore: Boolean(route?.id) }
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
        label: isEdit ? 'Save Route' : 'Create Route',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#route-form');
          if (!form.name.value.trim() || !form.origin.value.trim() || !form.destination.value.trim()) {
            showToast({ title: 'Missing fields', message: 'Complete route name, origin, and destination.', type: 'warning' });
            return false;
          }
          const pendingName = String(backdrop.querySelector('#mid-new-name')?.value || '').trim();
          const finalMiddle = [...workingMiddleStops];
          if (pendingName && finalMiddle.length < MAX_INTERMEDIATE_STOPS) {
            const isPendingBreak = Boolean(backdrop.querySelector('#mid-new-break')?.checked);
            finalMiddle.push({
              id: `st-${Date.now()}-pending`,
              name: pendingName,
              distanceKm: sanitizeDistanceKm(backdrop.querySelector('#mid-new-dist')?.value),
              eta: String(backdrop.querySelector('#mid-new-eta')?.value || '').trim() || 'TBD',
              state: 'upcoming',
              isBreakStop: isPendingBreak,
              breakDurationMin: isPendingBreak
                ? sanitizeBreakDurationMin(backdrop.querySelector('#mid-new-break-min')?.value, 15)
                : null,
            });
          }
          const stops = buildRouteStopsFromIntermediate({
            origin: form.origin.value,
            destination: form.destination.value,
            totalDistanceKm: form.distanceKm.value,
            startStop,
            middleStops: finalMiddle,
            endStop,
          });
          try {
            await adminSaveRoute(
              {
                name: form.name.value,
                origin: form.origin.value,
                destination: form.destination.value,
                distanceKm: sanitizeDistanceKm(form.distanceKm.value) ?? 0,
                stops,
              },
              route?.id || null
            );
            showToast({
              title: isEdit ? 'Route updated' : 'Route created',
              message: `${stops.length} total stops saved.`,
              type: 'success',
            });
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
  let workingDistanceKm = sanitizeDistanceKm(route.distanceKm) ?? 0;
  let lastRearrangeResult = null;
  let workingStops = Array.isArray(route.stops) ? structuredClone(route.stops) : [];
  if (workingStops.length < 2) {
    workingStops = buildRouteStopsFromIntermediate({
      origin: route.origin,
      destination: route.destination,
      totalDistanceKm: workingDistanceKm,
      startStop: workingStops[0] || null,
      middleStops: [],
      endStop: null,
    });
  }

  openModal({
    title: `Manage Stops · ${route.name}`,
    size: 'lg',
    bodyHtml: `<div id="stops-modal-body" class="stack-md"></div>`,
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: 'Save Stop Order',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const pendingName = String(backdrop.querySelector('#new-stop-name')?.value || '').trim();
          const cleaned = workingStops
            .filter((st) => String(st?.name || '').trim().length > 0)
            .slice(0, MAX_ROUTE_STOPS)
            .map((st, idx) => {
              const isBreak = Boolean(st.isBreakStop);
              return {
                ...st,
                id: st.id || `st-${Date.now()}-${idx}`,
                name: String(st.name).trim().slice(0, 160),
                eta: String(st.eta || '').trim() || 'TBD',
                distanceKm: sanitizeDistanceKm(st.distanceKm),
                isBreakStop: isBreak,
                breakDurationMin: isBreak ? sanitizeBreakDurationMin(st.breakDurationMin, 15) : null,
              };
            });
          if (pendingName && cleaned.length < MAX_ROUTE_STOPS) {
            const isPendingBreak = Boolean(backdrop.querySelector('#new-stop-break')?.checked);
            const insertAt = cleaned.length >= 2 ? cleaned.length - 1 : cleaned.length;
            cleaned.splice(insertAt, 0, {
              id: `st-${Date.now()}-pending`,
              name: pendingName.slice(0, 160),
              eta: String(backdrop.querySelector('#new-stop-eta')?.value || '').trim() || 'TBD',
              distanceKm: sanitizeDistanceKm(backdrop.querySelector('#new-stop-dist')?.value),
              state: 'upcoming',
              isBreakStop: isPendingBreak,
              breakDurationMin: isPendingBreak
                ? sanitizeBreakDurationMin(backdrop.querySelector('#new-stop-break-min')?.value, 15)
                : null,
            });
          }
          try {
            await adminSaveRoute({ ...route, distanceKm: workingDistanceKm, stops: cleaned }, route.id);
            showToast({
              title: 'Stops saved',
              message: `${cleaned.length} stops · ${workingDistanceKm} km total.`,
              type: 'success',
            });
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
        const atLimit = workingStops.length >= MAX_ROUTE_STOPS;
        const intermediateCount = Math.max(0, workingStops.length - 2);
        const aiPanelHtml = lastRearrangeResult
          ? renderAiRearrangeCard(lastRearrangeResult)
          : renderAiAuditCard(getRouteAuditSync(route.id));
        container.innerHTML = `
          <div class="row-between" style="flex-wrap:wrap; gap:8px;">
            <p class="text-xs text-muted">
              New stops are inserted <strong>between Start and Destination</strong> (${intermediateCount} in between · Total distance: <strong class="tabular">${escapeHtml(workingDistanceKm)} km</strong>).
            </p>
            <div class="row-wrap">
              <button type="button" id="stops-ai-rearrange-btn" class="btn btn--secondary btn--sm">
                ${icons.sparkles(14)}
                <span>AI Rearrange &amp; Distance</span>
              </button>
              <button type="button" id="stops-ai-check-btn" class="btn btn--secondary btn--sm">
                ${icons.shield(14)}
                <span>AI Check</span>
              </button>
            </div>
          </div>
          <div id="stops-ai-audit-host">${aiPanelHtml}</div>
          <div class="stack-sm">
            ${workingStops
              .map((st, idx) => {
                const isStart = idx === 0;
                const isEnd = idx === workingStops.length - 1 && workingStops.length > 1;
                const isBreak = !isStart && !isEnd && Boolean(st.isBreakStop);
                const stayMin = isBreak ? sanitizeBreakDurationMin(st.breakDurationMin, 15) : 15;
                const endpointTag = isStart
                  ? '<span class="badge badge--govt">Start</span>'
                  : isEnd
                    ? '<span class="badge badge--success">End</span>'
                    : '';
                return `
                  <div class="stop-editor-item ${isBreak ? 'is-break-stop' : ''} ${isStart || isEnd ? 'is-endpoint-item' : ''}">
                    <div class="stop-editor-row stop-editor-row--detailed ${isStart || isEnd ? 'stop-editor-row--endpoint' : ''}">
                      <span class="stop-editor-row__order">${idx + 1}</span>
                      <div class="stop-editor-meta">
                        ${endpointTag}
                        <input class="input" data-stop-name="${idx}" maxlength="160" value="${escapeHtml(st.name || '')}" aria-label="Stop name ${idx + 1}" />
                      </div>
                      <input class="input tabular" type="number" min="0" max="20000" step="0.1" data-stop-dist="${idx}" value="${escapeHtml(st.distanceKm ?? '')}" placeholder="km" aria-label="Stop distance km ${idx + 1}" />
                      <input class="input tabular" data-stop-eta="${idx}" value="${escapeHtml(st.eta || '')}" placeholder="ETA" aria-label="Stop ETA ${idx + 1}" />
                      <div class="table__actions">
                        <button type="button" class="btn btn--ghost btn--sm" data-move-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="Move stop up">${icons.arrowUp(14)}</button>
                        <button type="button" class="btn btn--ghost btn--sm" data-move-down="${idx}" ${idx === workingStops.length - 1 ? 'disabled' : ''} aria-label="Move stop down">${icons.arrowDown(14)}</button>
                        <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-remove-stop="${idx}" ${workingStops.length <= 2 ? 'disabled' : ''} aria-label="Delete stop">${icons.trash(14)}</button>
                      </div>
                    </div>
                    ${
                      !isStart && !isEnd
                        ? `<div class="stop-editor-break">
                            <label class="stop-break-toggle">
                              <input type="checkbox" data-stop-break="${idx}" ${isBreak ? 'checked' : ''} />
                              <span>Break / Restroom stop</span>
                            </label>
                            <div class="stop-break-duration" data-stop-break-wrap="${idx}" ${isBreak ? '' : 'hidden'}>
                              <label class="text-xs text-muted" for="stop-break-min-${idx}">Stay time:</label>
                              <input id="stop-break-min-${idx}" class="input input--sm tabular stop-break-input" type="number" min="1" max="180" step="1" data-stop-break-min="${idx}" value="${escapeHtml(stayMin)}" aria-label="Break stay time in minutes for stop ${idx + 1}" />
                              <span class="text-xs text-muted">min</span>
                            </div>
                          </div>`
                        : ''
                    }
                  </div>`;
              })
              .join('')}
          </div>
          <div class="stack-xs" style="padding-top:8px; border-top:1px solid var(--color-border);">
            <div class="row-wrap">
              <input id="new-stop-name" class="input" style="flex:1; min-width:170px;" maxlength="160" placeholder="Add stop between start & destination..." ${atLimit ? 'disabled' : ''} />
              <input id="new-stop-dist" class="input tabular" type="number" min="0" max="20000" step="0.1" style="width:92px;" placeholder="km" ${atLimit ? 'disabled' : ''} />
              <input id="new-stop-eta" class="input tabular" style="width:100px;" placeholder="ETA e.g. 09:15" ${atLimit ? 'disabled' : ''} />
              <button type="button" id="add-stop-btn" class="btn btn--secondary" ${atLimit ? 'disabled' : ''}>${icons.plus(15)}<span>Insert Stop</span></button>
            </div>
            <div class="stop-editor-break stop-editor-break--new">
              <label class="stop-break-toggle">
                <input type="checkbox" id="new-stop-break" ${atLimit ? 'disabled' : ''} />
                <span>Mark as Break / Restroom stop</span>
              </label>
              <div class="stop-break-duration" id="new-stop-break-wrap" hidden>
                <label class="text-xs text-muted" for="new-stop-break-min">Stay time:</label>
                <input id="new-stop-break-min" class="input input--sm tabular stop-break-input" type="number" min="1" max="180" step="1" value="15" ${atLimit ? 'disabled' : ''} />
                <span class="text-xs text-muted">min</span>
              </div>
            </div>
          </div>
        `;

        container.querySelectorAll('[data-stop-name]').forEach((inp) => {
          inp.addEventListener('input', () => {
            workingStops[Number(inp.dataset.stopName)].name = inp.value;
          });
        });
        container.querySelectorAll('[data-stop-dist]').forEach((inp) => {
          inp.addEventListener('input', () => {
            workingStops[Number(inp.dataset.stopDist)].distanceKm = sanitizeDistanceKm(inp.value);
          });
        });
        container.querySelectorAll('[data-stop-eta]').forEach((inp) => {
          inp.addEventListener('input', () => {
            workingStops[Number(inp.dataset.stopEta)].eta = inp.value;
          });
        });
        container.querySelectorAll('[data-stop-break]').forEach((chk) => {
          chk.addEventListener('change', () => {
            const idx = Number(chk.dataset.stopBreak);
            const isBreak = Boolean(chk.checked);
            workingStops[idx].isBreakStop = isBreak;
            workingStops[idx].breakDurationMin = isBreak
              ? sanitizeBreakDurationMin(workingStops[idx].breakDurationMin, 15)
              : null;
            const wrap = container.querySelector(`[data-stop-break-wrap="${idx}"]`);
            if (wrap) wrap.hidden = !isBreak;
            chk.closest('.stop-editor-item')?.classList.toggle('is-break-stop', isBreak);
          });
        });
        container.querySelectorAll('[data-stop-break-min]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.dataset.stopBreakMin);
            workingStops[idx].breakDurationMin = sanitizeBreakDurationMin(inp.value, 15);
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
            if (workingStops.length <= 2) return;
            workingStops.splice(Number(b.dataset.removeStop), 1);
            renderEditor();
          });
        });

        const newStopBreakChk = container.querySelector('#new-stop-break');
        const newStopBreakWrap = container.querySelector('#new-stop-break-wrap');
        newStopBreakChk?.addEventListener('change', () => {
          if (newStopBreakWrap) newStopBreakWrap.hidden = !newStopBreakChk.checked;
        });

        const addStop = () => {
          const name = container.querySelector('#new-stop-name').value.trim().slice(0, 160);
          const dist = sanitizeDistanceKm(container.querySelector('#new-stop-dist').value);
          const eta = container.querySelector('#new-stop-eta').value.trim();
          const isBreak = Boolean(container.querySelector('#new-stop-break')?.checked);
          const stayMin = sanitizeBreakDurationMin(
            container.querySelector('#new-stop-break-min')?.value,
            15
          );
          if (!name) return;
          if (workingStops.length >= MAX_ROUTE_STOPS) {
            showToast({ title: 'Stop limit reached', message: `Up to ${MAX_ROUTE_STOPS} total stops allowed per route.`, type: 'warning' });
            return;
          }
          const insertIdx = workingStops.length >= 2 ? workingStops.length - 1 : workingStops.length;
          workingStops.splice(insertIdx, 0, {
            id: `st-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            name,
            eta: eta || 'TBD',
            state: 'upcoming',
            distanceKm: dist,
            isBreakStop: isBreak,
            breakDurationMin: isBreak ? stayMin : null,
          });
          renderEditor();
          container.querySelector('#new-stop-name')?.focus();
        };

        container.querySelector('#add-stop-btn').addEventListener('click', addStop);
        container.querySelector('#new-stop-name')?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            addStop();
          }
        });

        const stopsRearrangeBtn = container.querySelector('#stops-ai-rearrange-btn');
        stopsRearrangeBtn?.addEventListener('click', async () => {
          const pendingName = String(container.querySelector('#new-stop-name')?.value || '').trim();
          const draftStops = structuredClone(workingStops);
          if (pendingName && draftStops.length < MAX_ROUTE_STOPS) {
            const isPendingBreak = Boolean(container.querySelector('#new-stop-break')?.checked);
            const insertIdx = draftStops.length >= 2 ? draftStops.length - 1 : draftStops.length;
            draftStops.splice(insertIdx, 0, {
              id: `st-${Date.now()}-pending`,
              name: pendingName.slice(0, 160),
              eta: String(container.querySelector('#new-stop-eta')?.value || '').trim() || 'TBD',
              state: 'upcoming',
              distanceKm: sanitizeDistanceKm(container.querySelector('#new-stop-dist')?.value),
              isBreakStop: isPendingBreak,
              breakDurationMin: isPendingBreak
                ? sanitizeBreakDurationMin(container.querySelector('#new-stop-break-min')?.value, 15)
                : null,
            });
          }
          setButtonLoading(stopsRearrangeBtn, true, 'Rearranging...');
          try {
            const result = await adminRearrangeRouteWithAi({
              name: route.name,
              origin: route.origin,
              destination: route.destination,
              distanceKm: workingDistanceKm,
              stops: draftStops,
            });
            workingStops = result.orderedStops;
            workingDistanceKm = result.totalDistanceKm;
            lastRearrangeResult = result;
            showToast({
              title: 'Stops rearranged with AI',
              message: `${workingStops.length} stops ordered · ${workingDistanceKm} km total.`,
              type: 'success',
            });
            renderEditor();
          } catch (err) {
            showToast({ title: 'AI rearrange failed', message: err.message, type: 'danger' });
            stopsRearrangeBtn.disabled = false;
            stopsRearrangeBtn.classList.remove('is-loading');
            stopsRearrangeBtn.innerHTML = `${icons.sparkles(14)}<span>AI Rearrange &amp; Distance</span>`;
          }
        });

        const stopsAiBtn = container.querySelector('#stops-ai-check-btn');
        stopsAiBtn?.addEventListener('click', async () => {
          const aiHost = container.querySelector('#stops-ai-audit-host');
          setButtonLoading(stopsAiBtn, true, 'Checking...');
          try {
            const audit = await adminCheckRouteWithAi(
              {
                name: route.name,
                origin: route.origin,
                destination: route.destination,
                distanceKm: workingDistanceKm,
                stops: workingStops,
              },
              { routeId: route.id, saveToFirestore: true }
            );
            lastRearrangeResult = null;
            if (aiHost) aiHost.innerHTML = renderAiAuditCard(audit);
            showToast({
              title: `AI Audit: ${audit.verdict.toUpperCase()}`,
              message: audit.summary,
              type: getAuditToastType(audit.verdict),
            });
          } catch (err) {
            showToast({ title: 'AI check failed', message: err.message, type: 'danger' });
          } finally {
            stopsAiBtn.disabled = false;
            stopsAiBtn.classList.remove('is-loading');
            stopsAiBtn.innerHTML = `${icons.shield(14)}<span>AI Check</span>`;
          }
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
          <p class="text-sm text-muted">Manage routes and ordered stops. AI route checks are stored in Firebase strictly for admins (never shown to passengers).</p>
          <div class="row-wrap">
            <button type="button" id="ai-rearrange-all-routes-btn" class="btn btn--secondary" ${routes.length ? '' : 'disabled'}>${icons.sparkles(15)}<span>AI Rearrange All</span></button>
            <button type="button" id="ai-check-all-routes-btn" class="btn btn--secondary" ${routes.length ? '' : 'disabled'}>${icons.shield(15)}<span>AI Check All Routes</span></button>
            <button type="button" id="add-route-btn" class="btn btn--primary">${icons.plus(16)}<span>Add Route</span></button>
          </div>
        </div>

        <div class="stack-md">
          ${routes
            .map((route) => {
              const stops = Array.isArray(route.stops) ? route.stops : [];
              const midCount = Math.max(0, stops.length - 2);
              const breakStops = stops.filter((st) => st?.isBreakStop);
              const breakSummary = formatBreakSummary(stops);
              const audit = getRouteAuditSync(route.id);
              return `
              <section class="card stack-sm">
                <div class="row-between" style="flex-wrap:wrap; gap:8px;">
                  <div>
                    <div class="row-wrap">
                      <h2 class="card__title">${escapeHtml(route.name)}</h2>
                      ${audit ? renderAiAuditBadge(audit) : ''}
                    </div>
                    <div class="meta-line mt-1">
                      <span>${escapeHtml(route.origin)} → ${escapeHtml(route.destination)}</span>
                      <span aria-hidden="true">·</span>
                      <span class="tabular">${escapeHtml(route.distanceKm)} km</span>
                      <span aria-hidden="true">·</span>
                      <span class="tabular">${stops.length} stops (${midCount} in between)</span>
                      ${
                        breakStops.length
                          ? `<span aria-hidden="true">·</span>
                             <span class="tabular">${breakStops.length} break/restroom stop${breakStops.length === 1 ? '' : 's'}</span>`
                          : ''
                      }
                    </div>
                  </div>
                  <div class="row-wrap">
                    <button type="button" class="btn btn--secondary btn--sm" data-ai-rearrange-route="${escapeHtml(route.id)}">${icons.sparkles(14)}<span>AI Rearrange</span></button>
                    <button type="button" class="btn btn--secondary btn--sm" data-ai-check-route="${escapeHtml(route.id)}">${icons.shield(14)}<span>AI Check</span></button>
                    ${audit ? `<button type="button" class="btn btn--ghost btn--sm" data-view-audit="${escapeHtml(route.id)}">Audit Report</button>` : ''}
                    <button type="button" class="btn btn--secondary btn--sm" data-manage-stops="${escapeHtml(route.id)}">Add / Manage Stops</button>
                    <button type="button" class="btn btn--ghost btn--sm" data-edit-route="${escapeHtml(route.id)}">${icons.edit(15)}</button>
                    <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-route="${escapeHtml(route.id)}">${icons.trash(15)}</button>
                  </div>
                </div>
                <div class="stops-preview text-xs">
                  ${stops
                    .map((st, idx) => {
                      const breakBadge = st.isBreakStop
                        ? ` <span class="badge badge--warning" style="padding:1px 6px; font-size:10px;">Break · ${escapeHtml(sanitizeBreakDurationMin(st.breakDurationMin, 15))}m</span>`
                        : '';
                      return `<span>${escapeHtml(st.name)}${breakBadge}</span>${idx < stops.length - 1 ? '<span class="stops-preview__sep">→</span>' : ''}`;
                    })
                    .join('')}
                </div>
                ${
                  breakSummary
                    ? `<div class="text-xs text-muted"><strong>Break / Restroom:</strong> ${escapeHtml(breakSummary)}</div>`
                    : ''
                }
                ${
                  audit
                    ? `<div class="text-xs text-muted">
                        <strong>Admin AI Note:</strong> ${escapeHtml(audit.summary)}
                        ${audit.estimatedDistanceKm != null ? ` (Est. ~${escapeHtml(audit.estimatedDistanceKm)} km vs entered ${escapeHtml(audit.enteredDistanceKm)} km)` : ''}
                      </div>`
                    : ''
                }
              </section>`;
            })
            .join('')}
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#add-route-btn').addEventListener('click', () => openRouteFormModal(null, draw));
    root.querySelector('#ai-rearrange-all-routes-btn')?.addEventListener('click', (ev) => {
      const btn = ev.currentTarget;
      const allRoutes = getState().routes || [];
      if (!allRoutes.length) return;
      showConfirmModal({
        title: 'AI Rearrange All Routes',
        message: `Use AI to rearrange stops into the correct driving order and update distances for all ${allRoutes.length} route(s)?`,
        confirmLabel: 'Rearrange & Save All',
        variant: 'btn--primary',
        onConfirm: async () => {
          setButtonLoading(btn, true, 'Rearranging...');
          let doneCount = 0;
          let updatedCount = 0;
          try {
            for (const r of allRoutes) {
              const result = await adminRearrangeRouteWithAi(r);
              await adminApplyRearrangedRoute(r, result);
              doneCount += 1;
              if (result.changedOrder || result.changedDistance) updatedCount += 1;
            }
            showToast({
              title: 'All routes rearranged',
              message: `Processed ${doneCount} route(s); ${updatedCount} updated with new order or distance.`,
              type: 'success',
            });
            draw();
          } catch (err) {
            showToast({ title: 'AI rearrange failed', message: err.message, type: 'danger' });
            draw();
          }
        },
      });
    });
    root.querySelectorAll('[data-ai-rearrange-route]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r = getState().routes.find((x) => x.id === btn.dataset.aiRearrangeRoute);
        if (!r) return;
        setButtonLoading(btn, true, 'Arranging...');
        try {
          const result = await adminRearrangeRouteWithAi(r);
          openAiRearrangePreviewModal({ route: r, result, onApply: draw });
        } catch (err) {
          showToast({ title: 'AI rearrange failed', message: err.message, type: 'danger' });
        } finally {
          btn.disabled = false;
          btn.classList.remove('is-loading');
          btn.innerHTML = `${icons.sparkles(14)}<span>AI Rearrange</span>`;
        }
      });
    });
    root.querySelector('#ai-check-all-routes-btn')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const allRoutes = getState().routes || [];
      if (!allRoutes.length) return;
      setButtonLoading(btn, true, 'Auditing...');
      let okCount = 0;
      let flaggedCount = 0;
      try {
        for (const r of allRoutes) {
          const audit = await adminCheckRouteWithAi(r, { routeId: r.id, saveToFirestore: true });
          okCount += 1;
          if (audit.verdict !== 'correct') flaggedCount += 1;
        }
        showToast({
          title: 'AI route audit complete',
          message: `Checked ${okCount} route(s); ${flaggedCount} flagged for review.`,
          type: flaggedCount ? 'warning' : 'success',
        });
        draw();
      } catch (err) {
        showToast({ title: 'AI check failed', message: err.message, type: 'danger' });
        draw();
      }
    });
    root.querySelectorAll('[data-ai-check-route]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const r = getState().routes.find((x) => x.id === btn.dataset.aiCheckRoute);
        if (!r) return;
        setButtonLoading(btn, true, 'Checking...');
        try {
          const audit = await adminCheckRouteWithAi(r, { routeId: r.id, saveToFirestore: true });
          showToast({
            title: `AI Audit: ${audit.verdict.toUpperCase()}`,
            message: audit.summary,
            type: getAuditToastType(audit.verdict),
          });
          draw();
          openAiAuditReportModal(audit, draw);
        } catch (err) {
          showToast({ title: 'AI check failed', message: err.message, type: 'danger' });
          draw();
        }
      });
    });
    root.querySelectorAll('[data-view-audit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const audit = getRouteAuditSync(btn.dataset.viewAudit);
        if (audit) openAiAuditReportModal(audit, draw);
      });
    });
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
