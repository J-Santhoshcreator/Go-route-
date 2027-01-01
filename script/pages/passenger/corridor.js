/**
 * Passenger Corridor Live Bus Finder (No Booking / Ticket Required)
 * Built for District, Inter-District, and Inter-State Walk-In & Booking buses (Govt & Private).
 */
import { computeSeatFare, hydratePublicState } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import {
  collectAllCorridorStops,
  findCorridorBuses,
} from '../../core/transit.js';
import {
  escapeHtml,
  formatLocationStatus,
  formatRelativeTime,
} from '../../core/utils.js';
import { destroyMap, renderPassengerLayout } from './shared.js';

export async function renderCorridorPage(root, _navigate) {
  destroyMap();

  let fromQuery = '';
  let toQuery = '';
  let scopeFilter = 'all';
  let modeFilter = 'all';
  let typeFilter = 'all';

  const draw = () => {
    const s = getState();
    const buses = s.buses || [];
    const routes = s.routes || [];
    const locations = s.locations || buses.map((b) => b.location).filter(Boolean);
    const allStops = collectAllCorridorStops(buses, routes);

    const results = findCorridorBuses({
      buses,
      routes,
      locations,
      fromQuery,
      toQuery,
      scopeFilter,
      modeFilter,
      typeFilter,
      estimateFareFn: (bus, fromStop, toStop) => computeSeatFare(bus, fromStop, toStop),
    });

    const liveCount = results.filter((r) => r.isLive).length;
    const walkInCount = results.filter((r) => r.mode === 'Walk-In').length;

    root.innerHTML = renderPassengerLayout({
      activeTab: 'corridor',
      showBottomNav: false,
      contentHtml: `
        <div class="stack-md" style="max-width:920px; margin:0 auto;">
          <div class="row-between" style="flex-wrap:wrap; gap:10px;">
            <div>
              <h1 style="font-size:var(--text-xl); color:var(--color-navy);">Live Corridor Buses</h1>
              <p class="text-sm text-muted mt-1">
                Find running District, Inter-District &amp; Inter-State buses (Government &amp; Private) with live GPS, crowd level, and stage fares — no booking required.
              </p>
            </div>
            <div class="row-wrap">
              <span class="badge badge--success">${liveCount} Live</span>
              <span class="badge badge--neutral">${walkInCount} Walk-In</span>
            </div>
          </div>

          <section class="card stack-md" aria-label="Search corridor buses">
            <form id="corridor-search-form" class="form-grid" novalidate>
              <div class="form-field">
                <label for="corridor-from" class="form-label">From Stop / Town</label>
                <input
                  id="corridor-from"
                  name="from"
                  list="corridor-stops-list"
                  class="input"
                  placeholder="e.g. Madurai"
                  value="${escapeHtml(fromQuery)}"
                  autocomplete="off"
                />
              </div>
              <div class="form-field">
                <label for="corridor-to" class="form-label">To Stop / Town</label>
                <input
                  id="corridor-to"
                  name="to"
                  list="corridor-stops-list"
                  class="input"
                  placeholder="e.g. Chennai"
                  value="${escapeHtml(toQuery)}"
                  autocomplete="off"
                />
              </div>
              <datalist id="corridor-stops-list">
                ${allStops.map((st) => `<option value="${escapeHtml(st)}"></option>`).join('')}
              </datalist>
              <div class="form-field form-field--full row-wrap" style="justify-content:space-between; align-items:center;">
                <div class="row-wrap">
                  <button type="submit" class="btn btn--primary btn--sm">
                    ${icons.search(14)}<span>Find Buses</span>
                  </button>
                  <button type="button" id="corridor-swap-btn" class="btn btn--secondary btn--sm">
                    ${icons.swap(14)}<span>Swap</span>
                  </button>
                  ${
                    fromQuery || toQuery
                      ? `<button type="button" id="corridor-clear-btn" class="btn btn--ghost btn--sm">Clear</button>`
                      : ''
                  }
                </div>
                <div class="row-wrap">
                  <div class="segmented" aria-label="Filter by mode">
                    ${['all', 'Walk-In', 'Booking']
                      .map(
                        (m) =>
                          `<button type="button" class="segmented__btn ${modeFilter === m ? 'is-active' : ''}" data-corridor-mode="${m}">
                            ${m === 'all' ? 'All Modes' : m}
                          </button>`
                      )
                      .join('')}
                  </div>
                </div>
              </div>
            </form>

            <div class="row-wrap" style="justify-content:space-between; align-items:center;">
              <div class="segmented" aria-label="Filter by service scope">
                ${['all', 'District', 'Inter-District', 'Inter-State']
                  .map(
                    (sc) =>
                      `<button type="button" class="segmented__btn ${scopeFilter === sc ? 'is-active' : ''}" data-corridor-scope="${sc}">
                        ${sc === 'all' ? 'All Routes' : sc}
                      </button>`
                  )
                  .join('')}
              </div>
              <div class="segmented" aria-label="Filter by operator type">
                ${['all', 'Government', 'Private']
                  .map(
                    (t) =>
                      `<button type="button" class="segmented__btn ${typeFilter === t ? 'is-active' : ''}" data-corridor-type="${t}">
                        ${t === 'all' ? 'All Operators' : t}
                      </button>`
                  )
                  .join('')}
              </div>
            </div>
          </section>

          <section class="stack-sm" aria-label="Matching buses">
            <div class="row-between" style="flex-wrap:wrap;">
              <h2 style="font-size:var(--text-base); color:var(--color-navy);">
                ${results.length} Bus${results.length === 1 ? '' : 'es'} Found
              </h2>
              <span class="text-xs text-muted">Tap any bus for live GPS map, crew verification &amp; stop ETAs</span>
            </div>

            ${
              results.length
                ? results
                    .map(({ bus, mode, scope, matchedFrom, matchedTo, location, occupancy, estimatedFare, isLive }) => {
                      const gpsLabel = isLive
                        ? 'Live GPS'
                        : formatLocationStatus(location?.status || 'unavailable');
                      const gpsBadgeCls = isLive
                        ? 'badge--success'
                        : location?.status === 'stale'
                          ? 'badge--warning'
                          : 'badge--neutral';

                      return `
                      <article class="card stack-sm">
                        <div class="row-between" style="flex-wrap:wrap; gap:8px;">
                          <div class="row-wrap">
                            <span class="mono font-semibold" style="font-size:var(--text-base); color:var(--color-navy);">${escapeHtml(bus.displayCode || bus.busNumber)}</span>
                            <span class="badge ${bus.type === 'Private' ? 'badge--private' : 'badge--govt'}">${escapeHtml(bus.type)}</span>
                            <span class="badge ${mode === 'Walk-In' ? 'badge--warning' : 'badge--neutral'}">${escapeHtml(mode === 'Walk-In' ? 'Walk-In · Non-Booking' : 'Online Booking')}</span>
                            <span class="badge badge--neutral">${escapeHtml(scope)}</span>
                          </div>
                          <div class="row-wrap">
                            <span class="badge ${gpsBadgeCls}">${escapeHtml(gpsLabel)}</span>
                            ${
                              occupancy
                                ? `<span class="badge ${occupancy.badgeClass}">${escapeHtml(occupancy.label)}</span>`
                                : ''
                            }
                          </div>
                        </div>

                        <div class="kv-list text-sm">
                          <div>
                            <div class="kv-item__label">Route</div>
                            <div class="kv-item__value">${escapeHtml(matchedFrom)} → ${escapeHtml(matchedTo)}</div>
                          </div>
                          <div>
                            <div class="kv-item__label">Departure${bus.platformBay ? ' &amp; Platform' : ''}</div>
                            <div class="kv-item__value tabular">${escapeHtml(bus.departureTime || '—')}${bus.platformBay ? ` · ${escapeHtml(bus.platformBay)}` : ''}</div>
                          </div>
                          <div>
                            <div class="kv-item__label">${mode === 'Walk-In' ? 'Est. Conductor Fare' : 'Est. Ticket Fare'}</div>
                            <div class="kv-item__value tabular font-semibold">${estimatedFare != null ? `₹${estimatedFare}` : '—'}</div>
                          </div>
                          <div>
                            <div class="kv-item__label">Last Location Update</div>
                            <div class="kv-item__value text-xs">${escapeHtml(location?.currentLabel || 'Scheduled position')}${location?.lastUpdated ? ` · ${escapeHtml(formatRelativeTime(location.lastUpdated))}` : ''}</div>
                          </div>
                        </div>

                        ${
                          bus.frequencyNote
                            ? `<p class="text-xs text-muted">${icons.clock(12)} ${escapeHtml(bus.frequencyNote)}</p>`
                            : ''
                        }

                        <div class="row-wrap" style="justify-content:flex-end;">
                          <a href="#/bus/${encodeURIComponent(bus.busNumber)}/location" class="btn btn--secondary btn--sm">
                            ${icons.mapPin(14)}<span>Live Map</span>
                          </a>
                          <a href="#/bus/${encodeURIComponent(bus.busNumber)}" class="btn btn--primary btn--sm">
                            ${icons.bus(14)}<span>Bus Overview</span>
                          </a>
                          ${
                            mode === 'Booking'
                              ? `<a href="#/book/${encodeURIComponent(bus.busNumber)}" class="btn btn--secondary btn--sm">${icons.ticket(14)}<span>Book Seat</span></a>`
                              : ''
                          }
                        </div>
                      </article>
                    `;
                    })
                    .join('')
                : `<div class="card empty-state">
                    <span class="empty-state__icon">${icons.bus(20)}</span>
                    <p class="empty-state__title">No matching buses found</p>
                    <p class="empty-state__desc">Try clearing a stop filter or switching between District, Inter-District, and Inter-State routes.</p>
                    <button type="button" id="corridor-reset-btn" class="btn btn--secondary">Show All Active Buses</button>
                  </div>`
            }
          </section>
        </div>
      `,
    });

    root.querySelector('#corridor-search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      fromQuery = e.currentTarget.from.value.trim();
      toQuery = e.currentTarget.to.value.trim();
      draw();
    });

    root.querySelector('#corridor-swap-btn')?.addEventListener('click', () => {
      const f = root.querySelector('#corridor-from')?.value ?? fromQuery;
      const t = root.querySelector('#corridor-to')?.value ?? toQuery;
      fromQuery = t.trim();
      toQuery = f.trim();
      draw();
    });

    const resetAll = () => {
      fromQuery = '';
      toQuery = '';
      scopeFilter = 'all';
      modeFilter = 'all';
      typeFilter = 'all';
      draw();
    };
    root.querySelector('#corridor-clear-btn')?.addEventListener('click', () => {
      fromQuery = '';
      toQuery = '';
      draw();
    });
    root.querySelector('#corridor-reset-btn')?.addEventListener('click', resetAll);

    root.querySelectorAll('[data-corridor-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        scopeFilter = btn.dataset.corridorScope;
        draw();
      });
    });
    root.querySelectorAll('[data-corridor-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        modeFilter = btn.dataset.corridorMode;
        draw();
      });
    });
    root.querySelectorAll('[data-corridor-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        typeFilter = btn.dataset.corridorType;
        draw();
      });
    });
  };

  draw();
  hydratePublicState()
    .then(() => {
      draw();
    })
    .catch(() => {
      // keep currently hydrated state
    });
}
