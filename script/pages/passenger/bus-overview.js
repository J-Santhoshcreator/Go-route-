/**
 * Passenger Bus Overview Page (Assigned Crew + Vertical Route Timeline)
 */
import { requestAiAutoLocation, shouldUseAiAutoLocate } from '../../core/ai-auto-locate.js';
import {
  computeSeatFare,
  getBusDetailsSync,
  logoutPassengerSession,
  lookupBus,
} from '../../core/api.js';
import {
  getBusServiceScope,
  getOccupancyMeta,
  getOrderedStopNames,
  isWalkInBus,
} from '../../core/transit.js';
import { icons } from '../../core/icons.js';
import { onLocationUpdate } from '../../core/realtime.js';
import { getPassengerSession, getState } from '../../core/store.js';
import { renderBusAnimation, renderBusSkeleton } from '../../core/ui.js';
import {
  escapeHtml,
  formatLocationStatus,
  maskContact,
  normalizeBusNumber,
  renderStaffAvatar,
  statusBadgeClass,
} from '../../core/utils.js';
import {
  computeStopArrivalEstimate,
  destroyMap,
  getAiPageToken,
  getCorridorRouteModel,
  getDefaultPassengerStopId,
  renderBusNotFound,
  renderBreakDepartureBannerHtml,
  renderMyStopArrivalCard,
  renderPassengerLayout,
  savePreferredPassengerStop,
  setStopLocationListener,
  syncBreakDepartureBanner,
} from './shared.js';

export async function renderBusHomePage(root, busNumber, _navigate) {
  destroyMap();
  let bus = getBusDetailsSync(busNumber);
  if (!bus) {
    root.innerHTML = renderPassengerLayout({
      activeTab: 'home',
      busNumber,
      showBottomNav: true,
      contentHtml: renderBusSkeleton(),
    });
    try {
      bus = await lookupBus(busNumber);
    } catch {
      renderBusNotFound(root, busNumber);
      return;
    }
  }

  const drawHome = (currentBus) => {
    const {
      route,
      loc,
      isPrivate,
      progress,
      pct,
      orderedStops,
      selectedInitial,
      isBusMoving,
      busMarkerIdx,
    } = getCorridorRouteModel(currentBus);

    const pSession = getPassengerSession();
    const activeTicket =
      pSession && normalizeBusNumber(pSession.busNumber) === normalizeBusNumber(currentBus.busNumber)
        ? pSession.ticketNumber
        : '';
    const walkIn = isWalkInBus(currentBus);
    const serviceScope = getBusServiceScope(currentBus);
    const occupancyMeta = getOccupancyMeta(loc?.occupancyStatus);
    const stopNames = getOrderedStopNames(currentBus, getState().routes || []);
    const defaultFromStop = stopNames[0] || currentBus.origin || '';
    const defaultToStop = stopNames[stopNames.length - 1] || currentBus.destination || '';
    const initialStageFare = computeSeatFare(currentBus, defaultFromStop, defaultToStop);
    let myStopId = getDefaultPassengerStopId(currentBus.busNumber, orderedStops, pSession);

    const busMarkerHtml = `
      <div id="timeline-active-bus" class="timeline-bus-marker ${isBusMoving ? 'is-moving' : ''}" role="status">
        <span class="timeline-bus-marker__badge" aria-hidden="true">
          <span class="timeline-bus-marker__icon">${icons.bus(15)}</span>
        </span>
        <span style="flex:1; min-width:0;">
          <span style="display:block;">${escapeHtml(currentBus.displayCode || currentBus.busNumber)} · ${isBusMoving ? 'Moving along route' : escapeHtml(formatLocationStatus(loc.status))}</span>
          <span style="display:block; font-weight:400; opacity:0.82;">${escapeHtml(loc.currentLabel || 'Scheduled position')}</span>
        </span>
        <span class="timeline-bus-marker__pulse" aria-hidden="true"></span>
      </div>
    `;

    root.innerHTML = renderPassengerLayout({
      activeTab: 'home',
      busNumber: currentBus.busNumber,
      showBottomNav: true,
      contentHtml: `
        <section class="p-bus-header" aria-label="Selected bus overview">
          <div class="p-bus-header__top">
            <div>
              <div class="row-wrap">
                <span class="p-bus-number">${escapeHtml(currentBus.displayCode || currentBus.busNumber)}</span>
                <span class="badge p-badge-light">${escapeHtml(currentBus.type)}</span>
                <span class="badge p-badge-light">${escapeHtml(serviceScope)}</span>
                ${walkIn ? '<span class="badge badge--warning">Walk-In · Non-Booking</span>' : ''}
                <span class="badge p-badge-light">${escapeHtml(currentBus.tripStatus)}</span>
                <span id="overview-occupancy-badge" class="badge ${occupancyMeta ? occupancyMeta.badgeClass : 'p-badge-light'}" ${occupancyMeta ? '' : 'hidden'}>
                  ${escapeHtml(occupancyMeta ? occupancyMeta.label : '')}
                </span>
                ${activeTicket ? `<span class="badge p-badge-light mono">Ticket: ${escapeHtml(activeTicket)}</span>` : ''}
              </div>
              <div class="p-bus-route-headline mt-2">
                <span>${escapeHtml(currentBus.origin)}</span>
                ${icons.arrowRight(16)}
                <span>${escapeHtml(currentBus.destination)}</span>
              </div>
            </div>
            <div class="row-wrap">
              ${
                walkIn
                  ? `<a href="#/book/${encodeURIComponent(currentBus.busNumber)}?qr=1" class="btn btn--primary btn--sm">
                      ${icons.qr(15)}
                      <span>Book QR Ticket</span>
                    </a>
                    <a href="#/corridor" class="btn btn--secondary btn--sm">
                      ${icons.search(15)}
                      <span>Corridor Buses</span>
                    </a>`
                  : `<a href="#/book/${encodeURIComponent(currentBus.busNumber)}" class="btn btn--primary btn--sm">
                      ${icons.ticket(15)}
                      <span>Book Seat</span>
                    </a>`
              }
              <a href="#/" id="change-bus-btn" class="btn btn--secondary btn--sm">Switch Ticket / Bus</a>
            </div>
          </div>

          <div class="p-bus-header__meta">
            <div>
              <div class="p-bus-stat-label">Departure${currentBus.platformBay ? ' · Platform' : ''}</div>
              <div class="p-bus-stat-value tabular">${escapeHtml(currentBus.departureTime)}${currentBus.platformBay ? ` · ${escapeHtml(currentBus.platformBay)}` : ''}</div>
            </div>
            <div>
              <div class="p-bus-stat-label">Route</div>
              <div class="p-bus-stat-value truncate">${escapeHtml(route?.name || `${currentBus.origin} – ${currentBus.destination}`)}</div>
            </div>
            <div>
              <div class="p-bus-stat-label">${isPrivate ? 'Stop Policy' : 'Stops'}</div>
              <div class="p-bus-stat-value tabular">${isPrivate ? 'Break Stop Only' : `${orderedStops.length} stops`}</div>
            </div>
          </div>
        </section>

        <div id="break-departure-banner-host" ${renderBreakDepartureBannerHtml(currentBus, loc) ? '' : 'hidden'}>
          ${renderBreakDepartureBannerHtml(currentBus, loc)}
        </div>

        ${
          walkIn
            ? `<section class="card stack-sm" aria-label="Walk-in bus information and stage fare estimator">
                <div class="row-between" style="flex-wrap:wrap; gap:8px;">
                  <div>
                    <h2 class="card__title">Walk-In / Non-Booking Service</h2>
                    <p class="text-xs text-muted mt-1">
                      Walk-In service — book a QR ticket right on this website or buy a paper ticket from the conductor onboard.${currentBus.frequencyNote ? ` ${escapeHtml(currentBus.frequencyNote)}.` : ''}
                    </p>
                  </div>
                  <span id="walkin-occupancy-pill" class="badge ${occupancyMeta ? occupancyMeta.badgeClass : 'badge--neutral'}">
                    ${escapeHtml(occupancyMeta ? occupancyMeta.label : 'Crowd Status: Pending')}
                  </span>
                </div>
                ${
                  stopNames.length >= 2
                    ? `<div class="form-grid" style="align-items:end;">
                        <div class="form-field">
                          <label for="stage-fare-from" class="form-label">From Stop</label>
                          <select id="stage-fare-from" class="select">
                            ${stopNames.map((n, idx) => `<option value="${escapeHtml(n)}" ${idx === 0 ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('')}
                          </select>
                        </div>
                        <div class="form-field">
                          <label for="stage-fare-to" class="form-label">To Stop</label>
                          <select id="stage-fare-to" class="select">
                            ${stopNames.map((n, idx) => `<option value="${escapeHtml(n)}" ${idx === stopNames.length - 1 ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('')}
                          </select>
                        </div>
                        <div class="form-field">
                          <div class="kv-item__label">Estimated Conductor Fare</div>
                          <div id="stage-fare-output" class="kv-item__value tabular font-semibold" style="font-size:var(--text-lg); color:var(--color-primary);">₹${initialStageFare}</div>
                        </div>
                      </div>`
                    : ''
                }
              </section>`
            : ''
        }

        <div id="my-stop-arrival-host">
          ${renderMyStopArrivalCard({
            bus: currentBus,
            orderedStops,
            selectedStopId: myStopId,
            loc,
            selectId: 'home-my-stop-select',
            containerId: 'home-my-stop-card',
          })}
        </div>

        ${renderBusAnimation(currentBus)}

        <div class="p-bus-grid">
          <section class="card" aria-label="Assigned bus staff">
            <div class="card__header">
              <h2 class="card__title">Assigned Crew</h2>
              <span class="text-xs text-muted">${escapeHtml(currentBus.type)} service</span>
            </div>
            <div>
              <div class="staff-row">
                <div class="staff-row__identity">
                  ${renderStaffAvatar({
                    photoUrl: currentBus.driver?.photoUrl,
                    fullName: currentBus.driver?.fullName || 'Driver',
                    size: 48,
                  })}
                  <div>
                    <div class="staff-row__role">Driver</div>
                    <div class="staff-row__name">${escapeHtml(currentBus.driver?.fullName || 'Not assigned')}</div>
                    <div class="text-xs text-muted mt-1">
                      ${escapeHtml(maskContact(currentBus.driver?.phone))}
                    </div>
                  </div>
                </div>
                <span class="badge ${statusBadgeClass(currentBus.driver?.licenceStatus || 'Pending')}">
                  ${escapeHtml(currentBus.driver?.licenceStatus || 'Pending')}
                </span>
              </div>

              <div class="staff-row">
                <div class="staff-row__identity">
                  ${renderStaffAvatar({
                    photoUrl: currentBus.conductor?.photoUrl,
                    fullName: currentBus.conductor?.fullName || 'Conductor',
                    size: 48,
                  })}
                  <div>
                    <div class="staff-row__role">Conductor</div>
                    <div class="staff-row__name">${escapeHtml(currentBus.conductor?.fullName || 'Not assigned')}</div>
                    <div class="text-xs text-muted mt-1">
                      ${escapeHtml(maskContact(currentBus.conductor?.phone))}
                    </div>
                  </div>
                </div>
                <span class="badge ${statusBadgeClass(currentBus.conductor?.verificationStatus || 'Pending')}">
                  ${escapeHtml(currentBus.conductor?.verificationStatus || 'Pending')}
                </span>
              </div>
            </div>
            <p class="text-xs text-muted mt-4">
              Personal contact numbers and full licence identifiers are protected and not displayed publicly.
            </p>
          </section>

          <section class="card stack-md" aria-label="${isPrivate ? 'Private bus break stop and route' : 'Vertical ordered bus route'}">
            <div class="card__header" style="margin-bottom:0;">
              <div>
                <h2 class="card__title">${isPrivate ? 'Break-Time Stop & Route' : 'Vertical Route Order'}</h2>
                <span class="text-xs text-muted">${orderedStops.length} ${isPrivate ? 'corridor points (break stop only)' : 'ordered stops'}</span>
              </div>
              <a href="#/bus/${encodeURIComponent(currentBus.busNumber)}/location" class="btn btn--primary btn--sm">
                ${icons.mapPin(15)}
                <span>Live Location</span>
              </a>
            </div>

            ${
              isPrivate
                ? (() => {
                    const breakList = orderedStops.filter((st) => st.isBreakStop);
                    const breakLabel = breakList.length
                      ? breakList.map((st) => `${st.name} (${st.breakDurationMin || 20} min)`).join(' · ')
                      : progress?.breakLocation || 'Highway Rest Stop';
                    const totalStayMin = breakList.length
                      ? breakList.reduce((acc, st) => acc + (Number(st.breakDurationMin) || 20), 0)
                      : Number(progress?.breakDurationMin) || 20;
                    const breakTimeBadge =
                      breakList.length === 1
                        ? breakList[0].eta || progress?.breakTime || 'Scheduled'
                        : progress?.breakTime || 'Scheduled';
                    return `<div class="private-break-card">
                      <div class="private-break-card__title">
                        <span>Break / Restroom Stop${breakList.length > 1 ? 's' : ''}</span>
                        <span class="badge badge--private">${escapeHtml(breakTimeBadge)}</span>
                      </div>
                      <div class="text-sm font-semibold">${escapeHtml(breakLabel)}</div>
                      <div class="text-xs text-muted">
                        Scheduled ${escapeHtml(totalStayMin)} min total stay · Direct corridor without regular intermediate stops
                      </div>
                      <div class="progress-track mt-1" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
                        <div class="progress-track__fill" style="width:${pct}%"></div>
                      </div>
                    </div>`;
                  })()
                : ''
            }

            <div class="timeline-toolbar" style="margin-bottom:0;">
              <span class="text-xs text-muted">Click a stop to focus or scroll the route</span>
              <div class="timeline-scroll-controls">
                <button type="button" id="timeline-scroll-up" class="btn btn--secondary btn--sm" aria-label="Scroll route up">${icons.arrowUp(14)}</button>
                <button type="button" id="timeline-scroll-down" class="btn btn--primary btn--sm">${icons.arrowDown(14)}<span>Scroll Down</span></button>
                <button type="button" id="timeline-scroll-bus" class="btn btn--ghost btn--sm">${icons.locate(14)}<span>Bus</span></button>
              </div>
            </div>

            <div class="timeline-scroll" id="route-timeline-scroll">
              <div class="timeline timeline--vertical" id="stop-timeline">
                ${
                  orderedStops.length
                    ? orderedStops
                        .map((stop, idx) => {
                          const stopEst = computeStopArrivalEstimate(currentBus, stop, orderedStops, loc);
                          const isMyStop = stop.id === myStopId;
                          const etaLabel = stopEst
                            ? stopEst.mode === 'live'
                              ? `${stopEst.primaryTime} · ${stopEst.countdown}`
                              : stopEst.mode === 'arrived'
                                ? 'At stop'
                                : stopEst.scheduledClock
                            : stop.eta || 'Scheduled';
                          const itemHtml = `
                            <button
                              type="button"
                              class="timeline-item ${stop.state === 'completed' ? 'is-completed' : ''} ${stop.state === 'current' ? 'is-current' : ''} ${stop.id === selectedInitial ? 'is-selected' : ''} ${isMyStop ? 'is-my-stop' : ''}"
                              data-stop-btn="${escapeHtml(stop.id)}"
                            >
                              <span class="timeline-item__rail" aria-hidden="true">
                                <span class="timeline-item__node"></span>
                              </span>
                              <span>
                                <span class="timeline-item__name">
                                  ${escapeHtml(stop.name)}
                                  ${stop.isBreakStop ? `<span class="badge badge--warning" style="padding:1px 6px; font-size:10px; margin-left:4px;">Break / Restroom · ${escapeHtml(stop.breakDurationMin || 15)}m</span>` : ''}
                                  ${isMyStop ? '<span class="timeline-my-stop-tag">Your Stop</span>' : ''}
                                </span>
                                <span class="timeline-item__sub">
                                  ${escapeHtml(
                                    stop.subLabel ||
                                      (stop.isBreakStop
                                        ? `Break / Restroom stop · ${stop.breakDurationMin || 15} min stay`
                                        : stop.state === 'completed'
                                          ? 'Completed'
                                          : stop.state === 'current'
                                            ? 'Current stop'
                                            : 'Upcoming')
                                  )}
                                  ${stop.distanceKm != null ? ` · ${stop.distanceKm} km` : ''}
                                </span>
                              </span>
                              <span class="timeline-item__eta tabular">
                                ${escapeHtml(etaLabel)}
                              </span>
                            </button>`;
                          return idx === busMarkerIdx ? `${itemHtml}${busMarkerHtml}` : itemHtml;
                        })
                        .join('')
                    : `<div class="empty-state"><p class="empty-state__desc">No stops have been configured for this route yet.</p></div>`
                }
              </div>
            </div>
          </section>
        </div>
      `,
    });

    root.querySelector('#change-bus-btn')?.addEventListener('click', () => {
      logoutPassengerSession();
    });

    const scrollBox = root.querySelector('#route-timeline-scroll');
    const setSelectedStopUI = (stopId) => {
      root.querySelectorAll('[data-stop-btn]').forEach((b) => {
        b.classList.toggle('is-selected', b.dataset.stopBtn === stopId);
      });
    };

    const stepStopSelection = (direction) => {
      const btns = Array.from(root.querySelectorAll('[data-stop-btn]'));
      if (!btns.length) return;
      const currentIdx = btns.findIndex((b) => b.classList.contains('is-selected'));
      const nextIdx =
        currentIdx === -1
          ? direction > 0
            ? 0
            : btns.length - 1
          : (currentIdx + direction + btns.length) % btns.length;
      const targetBtn = btns[nextIdx];
      const id = targetBtn?.dataset?.stopBtn;
      if (!id) return;
      setSelectedStopUI(id);
      targetBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };

    root.querySelector('#timeline-scroll-down')?.addEventListener('click', () => {
      if (scrollBox && scrollBox.scrollHeight > scrollBox.clientHeight + 8) {
        const atBottom = scrollBox.scrollTop + scrollBox.clientHeight >= scrollBox.scrollHeight - 8;
        if (atBottom) {
          scrollBox.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
          scrollBox.scrollBy({ top: 180, behavior: 'smooth' });
        }
      } else {
        stepStopSelection(1);
      }
    });

    root.querySelector('#timeline-scroll-up')?.addEventListener('click', () => {
      if (scrollBox && scrollBox.scrollHeight > scrollBox.clientHeight + 8) {
        if (scrollBox.scrollTop <= 8) {
          scrollBox.scrollTo({ top: scrollBox.scrollHeight, behavior: 'smooth' });
        } else {
          scrollBox.scrollBy({ top: -180, behavior: 'smooth' });
        }
      } else {
        stepStopSelection(-1);
      }
    });

    root.querySelector('#timeline-scroll-bus')?.addEventListener('click', () => {
      root.querySelector('#timeline-active-bus')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    const syncMyStopUI = (nextStopId, latestLoc = loc) => {
      myStopId = nextStopId;
      savePreferredPassengerStop(currentBus.busNumber, myStopId);
      const host = root.querySelector('#my-stop-arrival-host');
      if (host) {
        host.innerHTML = renderMyStopArrivalCard({
          bus: currentBus,
          orderedStops,
          selectedStopId: myStopId,
          loc: latestLoc,
          selectId: 'home-my-stop-select',
          containerId: 'home-my-stop-card',
        });
        host.querySelector('#home-my-stop-select')?.addEventListener('change', (ev) => {
          syncMyStopUI(ev.target.value, getBusDetailsSync(currentBus.busNumber)?.location || latestLoc);
        });
      }
      root.querySelectorAll('[data-stop-btn]').forEach((b) => {
        const isMine = b.dataset.stopBtn === myStopId;
        b.classList.toggle('is-my-stop', isMine);
        const nameEl = b.querySelector('.timeline-item__name');
        if (nameEl) {
          const existingTag = nameEl.querySelector('.timeline-my-stop-tag');
          if (isMine && !existingTag) {
            const tag = document.createElement('span');
            tag.className = 'timeline-my-stop-tag';
            tag.textContent = 'Your Stop';
            nameEl.appendChild(tag);
          } else if (!isMine && existingTag) {
            existingTag.remove();
          }
        }
      });
    };

    root.querySelector('#home-my-stop-select')?.addEventListener('change', (ev) => {
      syncMyStopUI(ev.target.value, getBusDetailsSync(currentBus.busNumber)?.location || loc);
    });

    root.querySelectorAll('[data-stop-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setSelectedStopUI(btn.dataset.stopBtn);
        syncMyStopUI(btn.dataset.stopBtn, getBusDetailsSync(currentBus.busNumber)?.location || loc);
      });
    });

    const stageFromSel = root.querySelector('#stage-fare-from');
    const stageToSel = root.querySelector('#stage-fare-to');
    const stageOut = root.querySelector('#stage-fare-output');
    const syncStageFare = () => {
      if (!stageFromSel || !stageToSel || !stageOut) return;
      const fare = computeSeatFare(currentBus, stageFromSel.value, stageToSel.value);
      stageOut.textContent = `₹${fare}`;
    };
    stageFromSel?.addEventListener('change', syncStageFare);
    stageToSel?.addEventListener('change', syncStageFare);

    return { syncMyStopUI };
  };

  const homeHandles = drawHome(bus);
  let activeHomeAiLoc = null;
  const currentHomeToken = getAiPageToken();

  const applyHomeAiEstimate = (aiLoc) => {
    if (!aiLoc || currentHomeToken !== getAiPageToken()) return;
    activeHomeAiLoc = aiLoc;
    const busMarker = root.querySelector('#timeline-active-bus');
    if (busMarker) {
      busMarker.classList.add('is-moving', 'is-ai');
      const spans = busMarker.querySelectorAll('span > span');
      if (spans.length >= 2) {
        spans[0].textContent = `${bus.displayCode || bus.busNumber} · AI Auto-Estimate`;
        spans[1].textContent = aiLoc.currentLabel || 'Estimated position (staff GPS off)';
      }
    }
    const currentStopSel = root.querySelector('#home-my-stop-select')?.value;
    if (currentStopSel && homeHandles?.syncMyStopUI) {
      homeHandles.syncMyStopUI(currentStopSel, aiLoc);
    }
  };

  if (shouldUseAiAutoLocate(bus.location) && bus.route?.stops?.length) {
    requestAiAutoLocation(bus)
      .then((aiLoc) => {
        const latest = getBusDetailsSync(bus.busNumber);
        if (latest && !shouldUseAiAutoLocate(latest.location)) return;
        applyHomeAiEstimate(aiLoc);
      })
      .catch(() => {
        // Keep honest scheduled timetable when AI agent is unconfigured or offline
      });
  }

  syncBreakDepartureBanner(root, bus, bus.location);

  setStopLocationListener(
    onLocationUpdate((payload) => {
      if (normalizeBusNumber(payload?.busNumber) !== normalizeBusNumber(bus.busNumber)) return;
      const latest = getBusDetailsSync(bus.busNumber);
      if (!latest) return;
      if (payload.location) {
        syncBreakDepartureBanner(root, latest, payload.location);
      }
      const realLive = payload.location && !shouldUseAiAutoLocate(payload.location);
      const busMarker = root.querySelector('#timeline-active-bus');
      if (busMarker && payload.location) {
        const moving = Boolean(latest.active && (payload.location.status === 'live' || payload.location.status === 'stale'));
        busMarker.classList.toggle('is-moving', moving);
        if (realLive) busMarker.classList.remove('is-ai');
      }
      if (realLive) {
        activeHomeAiLoc = null;
      }
      if (payload.location && homeHandles?.syncMyStopUI) {
        const currentStopSel = root.querySelector('#home-my-stop-select')?.value;
        if (currentStopSel) {
          homeHandles.syncMyStopUI(currentStopSel, realLive ? payload.location : activeHomeAiLoc || payload.location);
        }
      }
      if (payload.location?.occupancyStatus) {
        const meta = getOccupancyMeta(payload.location.occupancyStatus);
        const hdrBadge = root.querySelector('#overview-occupancy-badge');
        const walkinBadge = root.querySelector('#walkin-occupancy-pill');
        if (hdrBadge && meta) {
          hdrBadge.textContent = meta.label;
          hdrBadge.className = `badge ${meta.badgeClass}`;
          hdrBadge.hidden = false;
        }
        if (walkinBadge && meta) {
          walkinBadge.textContent = meta.label;
          walkinBadge.className = `badge ${meta.badgeClass}`;
        }
      }
    })
  );
}
