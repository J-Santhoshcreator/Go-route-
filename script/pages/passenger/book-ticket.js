/**
 * Concurrency-Safe Online Bus Ticket Booking & Double-Deck Berth Selector Page
 */
import {
  bookTicketAtomic,
  bookWalkInQrTicket,
  computeSeatFare,
  fetchBusSeatLocks,
  fetchSeatLocksByDate,
  hydratePublicState,
} from '../../core/api.js';
import {
  sendBookingCancellationEmail,
  sendBookingConfirmationEmail,
  sendWelcomeEmail,
} from '../../core/email.js';
import { icons } from '../../core/icons.js';
import {
  fetchPaymentGatewayConfig,
  processRazorpayPayment,
  refundVerifiedPayment,
} from '../../core/payments.js';
import {
  subscribeBusSeatLocks,
  unsubscribeBusSeatLocks,
} from '../../core/realtime.js';
import { isWalkInBus } from '../../core/transit.js';
import { getState } from '../../core/store.js';
import {
  hidePaymentBusLoader,
  renderBusSkeleton,
  setButtonLoading,
  showPaymentBusCrash,
  showPaymentBusLoader,
  showToast,
  updatePaymentBusLoader,
} from '../../core/ui.js';
import {
  escapeHtml,
  formatDateTime,
  isValidEmail,
  normalizeBusNumber,
  todayISO,
} from '../../core/utils.js';
import {
  destroyMap,
  parseTimeToMinutes,
  renderPassengerLayout,
} from './shared.js';

const COACH_COLS_LEFT = ['A', 'B'];
const COACH_COLS_RIGHT = ['C', 'D'];
const TOTAL_COACH_SEATS = 32;

function formatMinutesToTime(totalMins) {
  const wrapped = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatDurationMinutes(mins) {
  const safe = Math.max(0, Math.round(mins));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function getBusTimingInfo(bus) {
  const stops = Array.isArray(bus?.route?.stops) ? bus.route.stops : [];
  const defaultBoarding = stops.length >= 2 ? stops[0].name : bus?.origin || '';
  const defaultDrop = stops.length >= 2 ? stops[stops.length - 1].name : bus?.destination || '';

  const depRaw = String(bus?.departureTime || '08:00').trim();
  const depMin = parseTimeToMinutes(depRaw);
  const depLabel = depMin !== null ? formatMinutesToTime(depMin) : depRaw;

  const distKm = Number(bus?.route?.distanceKm || bus?.destinationProgress?.totalDistanceKm || 0);
  const dpEtaMin = parseTimeToMinutes(bus?.destinationProgress?.eta);
  const lastStopEtaMin = stops.length >= 2 ? parseTimeToMinutes(stops[stops.length - 1]?.eta) : null;

  let arrMin = null;
  let isEstimatedArr = false;
  if (dpEtaMin !== null) {
    arrMin = dpEtaMin;
  } else if (lastStopEtaMin !== null) {
    arrMin = lastStopEtaMin;
  } else if (depMin !== null && distKm > 0) {
    const avgSpeedKmh = bus?.type === 'Private' ? 50 : 40;
    const estDuration = Math.max(25, Math.round(((distKm / avgSpeedKmh) * 60) / 5) * 5);
    arrMin = (depMin + estDuration) % 1440;
    isEstimatedArr = true;
  }

  let isNextDay = false;
  let durationMin = null;
  if (depMin !== null && arrMin !== null) {
    isNextDay = arrMin <= depMin;
    durationMin = isNextDay ? arrMin + 1440 - depMin : arrMin - depMin;
  }

  const arrLabel = arrMin !== null ? formatMinutesToTime(arrMin) : '';
  const durationLabel = durationMin !== null ? formatDurationMinutes(durationMin) : '';

  let viaStop = '';
  if (bus?.type === 'Private' && bus?.destinationProgress?.breakLocation) {
    viaStop = String(bus.destinationProgress.breakLocation).trim();
  } else if (stops.length >= 3) {
    viaStop = String(stops[Math.floor(stops.length / 2)]?.name || '').trim();
  }

  const fareFrom = computeSeatFare(bus, defaultBoarding, defaultDrop);
  const tripStatus = String(bus?.tripStatus || 'On Time').trim();
  const statusTagMod =
    tripStatus === 'Delayed'
      ? 'bk-bus-card__status-tag--warn'
      : tripStatus === 'Cancelled'
      ? 'bk-bus-card__status-tag--danger'
      : tripStatus === 'Boarding' || tripStatus === 'Completed'
      ? 'bk-bus-card__status-tag--info'
      : '';

  return {
    depMin: depMin ?? 9999,
    depLabel,
    arrLabel,
    isEstimatedArr,
    isNextDay,
    durationMin: durationMin ?? 99999,
    durationLabel,
    viaStop,
    distKm,
    fareFrom,
    tripStatus,
    statusTagMod,
    routeName: String(bus?.route?.name || '').trim(),
    isLive: bus?.location?.status === 'live',
  };
}

function matchStopIndexByName(names, query, startIdx = 0) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return -1;
  for (let i = startIdx; i < names.length; i += 1) {
    if (names[i].toLowerCase() === q) return i;
  }
  for (let i = startIdx; i < names.length; i += 1) {
    if (names[i].toLowerCase().includes(q)) return i;
  }
  return -1;
}

async function renderWalkInQrBookingPage(root, bus, preselect = {}) {
  unsubscribeBusSeatLocks();
  const paymentConfig = await fetchPaymentGatewayConfig();
  const rawStops = Array.isArray(bus?.route?.stops) ? bus.route.stops : [];
  const stopNames = (() => {
    const names = rawStops.map((s) => String(s?.name || '').trim()).filter(Boolean);
    if (names.length >= 2) return names;
    return Array.from(
      new Set([String(bus?.origin || '').trim(), String(bus?.destination || '').trim()].filter(Boolean))
    );
  })();
  const hasStops = stopNames.length >= 2;

  let bIdx = matchStopIndexByName(stopNames, preselect?.fromStop, 0);
  if (bIdx < 0 || bIdx >= stopNames.length - 1) bIdx = 0;
  let dIdx = matchStopIndexByName(stopNames, preselect?.toStop, bIdx + 1);
  if (dIdx <= bIdx) dIdx = Math.max(bIdx + 1, stopNames.length - 1);

  let boardingStop = hasStops ? stopNames[bIdx] : (bus.origin || 'Origin');
  let dropStop = hasStops ? stopNames[dIdx] : (bus.destination || 'Destination');
  let travelDate = todayISO();
  let passengerCount = Math.max(1, Math.min(4, Math.floor(Number(preselect?.paxCount) || 1)));
  let draft = {
    passengerName: '',
    passengerPhone: '',
    passengerEmail: '',
  };
  let confirmedBooking = null;
  let isSubmitting = false;

  const getFareBreakdown = () => {
    const unitFare = computeSeatFare(bus, boardingStop, dropStop);
    return { unitFare, totalFare: unitFare * passengerCount };
  };

  const buildDropOptions = (fromIdx) =>
    stopNames
      .slice(fromIdx + 1)
      .map(
        (name) =>
          `<option value="${escapeHtml(name)}" ${name === dropStop ? 'selected' : ''}>${escapeHtml(name)}</option>`
      )
      .join('');

  const drawWalkIn = () => {
    const { unitFare, totalFare } = getFareBreakdown();
    const busCode = bus.displayCode || bus.busNumber;

    root.innerHTML = renderPassengerLayout({
      activeTab: 'book',
      showBottomNav: false,
      contentHtml: `
        <section class="stack-md" style="max-width:960px; margin:0 auto;" aria-label="Walk-In QR Ticket Booking">
          <div class="row-between" style="flex-wrap:wrap; gap:8px;">
            <div>
              <div class="row-wrap" style="gap:6px; margin-bottom:4px;">
                <span class="badge badge--warning">Walk-In · QR Ticket</span>
                <span class="badge ${bus.type === 'Private' ? 'badge--private' : 'badge--govt'}">${escapeHtml(bus.type || 'Bus')}</span>
              </div>
              <h1 style="font-size:var(--text-xl); font-weight:700; color:var(--color-navy);">
                ${escapeHtml(busCode)} · ${escapeHtml(bus.origin || 'Origin')} → ${escapeHtml(bus.destination || 'Destination')}
              </h1>
              <p class="text-sm text-muted">Instant digital ticket for Walk-In buses — no seat reservation grid required.</p>
            </div>
            <a href="#/bus/${encodeURIComponent(bus.busNumber)}" class="btn btn--secondary btn--sm">
              ${icons.mapPin(15)}
              <span>View Live Bus</span>
            </a>
          </div>

          ${
            confirmedBooking
              ? `<article class="card stack-md" style="max-width:680px;">
                  <div class="row-between" style="flex-wrap:wrap;">
                    <div class="row-wrap">
                      <span class="badge badge--success">Confirmed · Walk-In QR Ticket</span>
                      <span class="badge ${confirmedBooking.busType === 'Private' ? 'badge--private' : 'badge--govt'}">${escapeHtml(confirmedBooking.busType)}</span>
                    </div>
                    <span class="text-xs text-muted tabular">${escapeHtml(formatDateTime(confirmedBooking.bookedAt))}</span>
                  </div>

                  <div class="ref-pair">
                    <div>
                      <div class="ref-pair__label">Ticket / Booking Reference ID</div>
                      <div class="ref-pair__val">${escapeHtml(confirmedBooking.bookingId)}</div>
                    </div>
                    <div>
                      <div class="ref-pair__label">Bus &amp; Passengers</div>
                      <div class="ref-pair__val">${escapeHtml(confirmedBooking.busNumber)} · ${escapeHtml(confirmedBooking.seatCount)} passenger${confirmedBooking.seatCount === 1 ? '' : 's'}</div>
                    </div>
                  </div>

                  <div class="kv-list">
                    <div><div class="kv-item__label">Passenger Name</div><div class="kv-item__value">${escapeHtml(confirmedBooking.passengerName)}</div></div>
                    <div><div class="kv-item__label">Travel Date &amp; Departure</div><div class="kv-item__value tabular">${escapeHtml(confirmedBooking.travelDate)} · ${escapeHtml(confirmedBooking.departureTime)}</div></div>
                    <div><div class="kv-item__label">Journey</div><div class="kv-item__value">${escapeHtml(confirmedBooking.boardingStop)} → ${escapeHtml(confirmedBooking.dropStop)}</div></div>
                    <div><div class="kv-item__label">Total Fare Paid</div><div class="kv-item__value tabular font-semibold">₹${escapeHtml(confirmedBooking.totalFare)} (${confirmedBooking.seatCount} passenger${confirmedBooking.seatCount === 1 ? '' : 's'})</div></div>
                    ${
                      confirmedBooking.paymentProvider
                        ? `<div>
                            <div class="kv-item__label">Payment Gateway</div>
                            <div class="kv-item__value mono">${escapeHtml(String(confirmedBooking.paymentProvider).toUpperCase())} · ${escapeHtml(confirmedBooking.paymentId || '')} (${escapeHtml(confirmedBooking.paymentStatus || 'Paid')})</div>
                          </div>`
                        : ''
                    }
                  </div>

                  <div class="alert alert--info">
                    ${icons.shield(17)}
                    <span>Show Ticket ID <strong class="mono">${escapeHtml(confirmedBooking.bookingId)}</strong> to the conductor onboard for instant verification.</span>
                  </div>

                  <div class="row-wrap">
                    <a href="#/bus/${encodeURIComponent(confirmedBooking.busNumber)}" class="btn btn--primary">
                      ${icons.mapPin(16)}
                      <span>Open Bus Overview &amp; Live Tracking</span>
                    </a>
                    <a href="#/my-tickets" class="btn btn--danger-outline">
                      ${icons.xCircle(15)}
                      <span>Manage / Cancel Ticket</span>
                    </a>
                    <button type="button" id="qr-book-another-btn" class="btn btn--secondary">Book Another QR Ticket</button>
                  </div>
                </article>`
              : `<div class="booking-grid">
                  <section class="card stack-md" aria-label="Walk-in stops and passengers">
                    <div class="card__header" style="margin-bottom:0;">
                      <div>
                        <h2 class="card__title">1. Stops &amp; Passengers</h2>
                        <span class="text-xs text-muted">Choose your boarding stop, drop stop, and passenger count</span>
                      </div>
                      <span class="badge badge--warning">No Seat Lock</span>
                    </div>

                    <div class="form-grid">
                      <div class="form-field">
                        <label for="wqr-boarding" class="form-label">Boarding Stop</label>
                        <select id="wqr-boarding" class="select">
                          ${
                            hasStops
                              ? stopNames
                                  .slice(0, stopNames.length - 1)
                                  .map(
                                    (n) =>
                                      `<option value="${escapeHtml(n)}" ${n === boardingStop ? 'selected' : ''}>${escapeHtml(n)}</option>`
                                  )
                                  .join('')
                              : `<option value="${escapeHtml(boardingStop)}" selected>${escapeHtml(boardingStop)}</option>`
                          }
                        </select>
                      </div>
                      <div class="form-field">
                        <label for="wqr-drop" class="form-label">Drop Stop</label>
                        <select id="wqr-drop" class="select">
                          ${
                            hasStops
                              ? buildDropOptions(Math.max(0, stopNames.indexOf(boardingStop)))
                              : `<option value="${escapeHtml(dropStop)}" selected>${escapeHtml(dropStop)}</option>`
                          }
                        </select>
                      </div>
                      <div class="form-field">
                        <label for="wqr-date" class="form-label">Travel Date</label>
                        <input id="wqr-date" type="date" class="input tabular" min="${escapeHtml(todayISO())}" value="${escapeHtml(travelDate)}" />
                      </div>
                      <div class="form-field">
                        <label for="wqr-pax" class="form-label">Passengers</label>
                        <select id="wqr-pax" class="select">
                          ${[1, 2, 3, 4]
                            .map(
                              (n) =>
                                `<option value="${n}" ${passengerCount === n ? 'selected' : ''}>${n} Passenger${n === 1 ? '' : 's'}</option>`
                            )
                            .join('')}
                        </select>
                      </div>
                    </div>

                    <div class="bk-selected-timing-strip" style="margin:0;">
                      <div>
                        <strong id="wqr-route-label">${escapeHtml(boardingStop)} → ${escapeHtml(dropStop)}</strong>
                        <span style="margin-left:8px;" id="wqr-unit-label">₹${escapeHtml(unitFare)} / passenger</span>
                      </div>
                      <span id="wqr-total-strip" class="tabular font-semibold">₹${escapeHtml(totalFare)}</span>
                    </div>

                    <div class="alert alert--info" style="font-size:var(--text-xs);">
                      ${icons.info(15)}
                      <span>Walk-In buses have open seating — sit in any available seat once you board. Your QR ticket ID is instantly added to the conductor's verification feed.</span>
                    </div>
                  </section>

                  <form id="wqr-booking-form" class="card stack-md" novalidate aria-label="Passenger details and payment">
                    <h2 class="card__title">2. Passenger Details &amp; Pay</h2>

                    <div class="form-field">
                      <label for="wqr-name" class="form-label">Full Name</label>
                      <input id="wqr-name" name="passengerName" class="input" required placeholder="Enter passenger name" value="${escapeHtml(draft.passengerName)}" />
                    </div>

                    <div class="form-field">
                      <label for="wqr-phone" class="form-label">Mobile Number</label>
                      <input id="wqr-phone" name="passengerPhone" class="input tabular" required inputmode="tel" placeholder="10-digit mobile number" value="${escapeHtml(draft.passengerPhone)}" />
                    </div>

                    <div class="form-field">
                      <label for="wqr-email" class="form-label">Email (optional, for receipt)</label>
                      <input id="wqr-email" name="passengerEmail" type="email" class="input" placeholder="you@example.com" value="${escapeHtml(draft.passengerEmail)}" />
                    </div>

                    <p id="wqr-form-err" class="form-error" hidden></p>

                    <button type="submit" id="wqr-pay-btn" class="btn btn--primary btn--lg btn--block">
                      ${icons.creditCard(17)}
                      <span id="wqr-pay-btn-label">Pay ₹${escapeHtml(totalFare)} &amp; Issue QR Ticket</span>
                    </button>
                  </form>
                </div>`
          }
        </section>
      `,
    });

    if (confirmedBooking) {
      root.querySelector('#qr-book-another-btn')?.addEventListener('click', () => {
        confirmedBooking = null;
        drawWalkIn();
      });
      return;
    }

    const syncFareDom = () => {
      const { unitFare: unit, totalFare: total } = getFareBreakdown();
      const routeEl = root.querySelector('#wqr-route-label');
      const unitEl = root.querySelector('#wqr-unit-label');
      const stripEl = root.querySelector('#wqr-total-strip');
      const payLabel = root.querySelector('#wqr-pay-btn-label');
      if (routeEl) routeEl.textContent = `${boardingStop} → ${dropStop}`;
      if (unitEl) unitEl.textContent = `₹${unit} / passenger`;
      if (stripEl) stripEl.textContent = `₹${total}`;
      if (payLabel && !isSubmitting) payLabel.textContent = `Pay ₹${total} & Issue QR Ticket`;
    };

    const boardingSel = root.querySelector('#wqr-boarding');
    const dropSel = root.querySelector('#wqr-drop');

    boardingSel?.addEventListener('change', () => {
      boardingStop = boardingSel.value;
      if (hasStops && dropSel) {
        const curB = Math.max(0, stopNames.indexOf(boardingStop));
        const curD = stopNames.indexOf(dropStop);
        if (curD <= curB) {
          dropStop = stopNames[Math.min(curB + 1, stopNames.length - 1)];
        }
        dropSel.innerHTML = buildDropOptions(curB);
      }
      syncFareDom();
    });

    dropSel?.addEventListener('change', () => {
      dropStop = dropSel.value;
      syncFareDom();
    });

    root.querySelector('#wqr-date')?.addEventListener('change', (e) => {
      travelDate = e.target.value || todayISO();
    });

    root.querySelector('#wqr-pax')?.addEventListener('change', (e) => {
      passengerCount = Math.max(1, Math.min(4, Number(e.target.value) || 1));
      syncFareDom();
    });

    root.querySelector('#wqr-name')?.addEventListener('input', (e) => {
      draft.passengerName = e.target.value;
    });
    root.querySelector('#wqr-phone')?.addEventListener('input', (e) => {
      draft.passengerPhone = e.target.value;
    });
    root.querySelector('#wqr-email')?.addEventListener('input', (e) => {
      draft.passengerEmail = e.target.value;
    });

    const form = root.querySelector('#wqr-booking-form');
    const errEl = root.querySelector('#wqr-form-err');
    const payBtn = root.querySelector('#wqr-pay-btn');

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (errEl) errEl.hidden = true;

      const passengerName = form.passengerName.value.trim();
      const passengerPhone = form.passengerPhone.value.trim();
      const passengerEmail = form.passengerEmail.value.trim();
      draft = { passengerName, passengerPhone, passengerEmail };

      if (!boardingStop || !dropStop || boardingStop === dropStop) {
        errEl.textContent = 'Select a valid boarding stop and a later drop stop.';
        errEl.hidden = false;
        return;
      }
      if (passengerName.length < 2) {
        errEl.textContent = 'Enter passenger full name.';
        errEl.hidden = false;
        return;
      }
      if (passengerPhone.replace(/\D/g, '').length < 10) {
        errEl.textContent = 'Enter a valid 10-digit mobile number for Razorpay verification.';
        errEl.hidden = false;
        return;
      }
      if (passengerEmail && !isValidEmail(passengerEmail)) {
        errEl.textContent = 'Enter a valid email address or leave it blank.';
        errEl.hidden = false;
        return;
      }

      isSubmitting = true;
      const { totalFare: amountInr } = getFareBreakdown();
      let paymentReceipt = null;

      try {
        setButtonLoading(payBtn, true, 'Opening Razorpay...');
        showPaymentBusLoader('Preparing Walk-In QR ticket payment...');
        paymentReceipt = await processRazorpayPayment(
          {
            amountInr,
            busNumber: normalizeBusNumber(bus.busNumber),
            travelDate,
            seatNumbers: [`QR-${passengerCount}PAX`],
            passengerName,
            passengerPhone,
            passengerEmail,
          },
          paymentConfig,
          {
            onStatus: (stage, message) => {
              if (stage === 'creating_order') {
                showPaymentBusLoader(message || 'Preparing secure payment...');
              } else if (stage === 'checkout_open') {
                hidePaymentBusLoader();
              } else if (stage === 'verifying') {
                showPaymentBusLoader(message || 'Verifying payment with Razorpay...');
              } else {
                hidePaymentBusLoader();
              }
            },
          }
        );

        setButtonLoading(payBtn, true, 'Issuing QR ticket...');
        updatePaymentBusLoader('Issuing your Walk-In QR ticket...');
        const booking = await bookWalkInQrTicket({
          busNumber: bus.busNumber,
          travelDate,
          boardingStop,
          dropStop,
          passengerCount,
          passengerName,
          passengerPhone,
          passengerEmail,
          payment: paymentReceipt,
        });
        confirmedBooking = booking;
        hidePaymentBusLoader();
        if (booking.passengerEmail) {
          sendWelcomeEmail({ name: booking.passengerName, email: booking.passengerEmail }).catch(() => {});
          sendBookingConfirmationEmail(booking).catch(() => {});
        }
        showToast({
          title: 'Walk-In QR Ticket Confirmed',
          message: `Ticket ID ${booking.bookingId} issued for ${booking.boardingStop} → ${booking.dropStop}.`,
          type: 'success',
          duration: 6000,
        });
        drawWalkIn();
      } catch (err) {
        let failMsg = err?.message || 'Unable to complete Walk-In QR ticket booking.';
        if (paymentReceipt?.paymentId) {
          const refunded = await refundVerifiedPayment(paymentReceipt);
          const refundNote = refunded
            ? ` Payment ${paymentReceipt.paymentId} was automatically refunded.`
            : ` Please contact support with Payment ID ${paymentReceipt.paymentId} for a refund.`;
          failMsg = `Ticket could not be saved after payment.${refundNote}`;
          if (passengerEmail) {
            sendBookingCancellationEmail({
              bookingId: paymentReceipt.orderId || paymentReceipt.paymentId,
              passengerName,
              passengerEmail,
              busNumber: bus.busNumber,
              travelDate,
              boardingStop,
              dropStop,
              seatNumbers: [],
              totalFare: amountInr,
              paymentId: paymentReceipt.paymentId,
              refundStatus: refunded ? 'Refunded' : 'Pending',
              reason: 'booking_failed',
            }).catch(() => {});
          }
        }
        if (errEl) {
          errEl.textContent = failMsg;
          errEl.hidden = false;
        }
        showPaymentBusCrash(
          paymentReceipt?.paymentId ? 'Ticket Failed — Refund Triggered' : 'Payment Failed',
          failMsg,
          'Try Again'
        );
      } finally {
        isSubmitting = false;
        if (!confirmedBooking) {
          setButtonLoading(payBtn, false);
          syncFareDom();
        }
      }
    });
  };

  drawWalkIn();
}

export async function renderBookTicketPage(root, initialBusNumber = '', _navigate, preselect = {}) {
  destroyMap();

  const normalizedInitial = normalizeBusNumber(initialBusNumber);
  if (preselect?.qrWalkIn && normalizedInitial) {
    if (!(getState().buses || []).length) {
      root.innerHTML = renderPassengerLayout({
        activeTab: 'book',
        showBottomNav: false,
        contentHtml: renderBusSkeleton(),
      });
      try {
        await hydratePublicState();
      } catch {
        // fall through
      }
    }
    const targetBus = (getState().buses || []).find(
      (b) => b.active !== false && normalizeBusNumber(b.busNumber) === normalizedInitial
    );
    if (targetBus && isWalkInBus(targetBus)) {
      await renderWalkInQrBookingPage(root, targetBus, preselect);
      return;
    }
    if (targetBus && !isWalkInBus(targetBus)) {
      showToast({
        title: 'Walk-In buses only',
        message: 'QR ticket booking is only for Walk-In buses. Use reserved seat booking below.',
        type: 'warning',
      });
    }
  }

  let activeBuses = (getState().buses || []).filter(
    (b) => b.active !== false && !isWalkInBus(b)
  );
  if (!activeBuses.length) {
    root.innerHTML = renderPassengerLayout({
      activeTab: 'book',
      showBottomNav: false,
      contentHtml: renderBusSkeleton(),
    });
    try {
      await hydratePublicState();
      activeBuses = (getState().buses || []).filter(
        (b) => b.active !== false && !isWalkInBus(b)
      );
    } catch {
      // fall through to empty state
    }
  }

  if (!activeBuses.length) {
    unsubscribeBusSeatLocks();
    root.innerHTML = renderPassengerLayout({
      activeTab: 'book',
      showBottomNav: false,
      contentHtml: `
        <section class="card empty-state" style="max-width:540px; margin:var(--space-8) auto;">
          <span class="empty-state__icon">${icons.ticket(22)}</span>
          <h1 class="empty-state__title">No active buses available</h1>
          <p class="empty-state__desc">Online ticket booking opens when at least one bus is marked active by fleet administration.</p>
          <a href="#/" class="btn btn--primary">Back to Bus Lookup</a>
        </section>
      `,
    });
    return;
  }

  const initialBus =
    activeBuses.find((b) => normalizeBusNumber(b.busNumber) === normalizedInitial) || activeBuses[0];

  const paymentConfig = await fetchPaymentGatewayConfig();

  let selectedBusNumber = normalizeBusNumber(initialBus.busNumber);
  let travelDate = todayISO();
  let typeFilter = 'all';
  let sortBy = 'departure';
  let searchFrom = '';
  let searchTo = '';
  let searchApplied = false;
  let bookedCountByBus = new Map();

  const getBerthDisplayLabel = (seatCode) => {
    const code = String(seatCode || '').toUpperCase();
    const match = code.match(/^([1-8])([A-D])$/);
    if (!match) return code;
    const rowNum = Number(match[1]);
    return rowNum <= 4 ? `L${rowNum}${match[2]}` : `U${rowNum - 4}${match[2]}`;
  };
  let dateLocksLoading = true;
  let selectedSeats = [];
  let conflictSeats = [];
  let conflictAlert = '';
  let liveLocks = [];
  let locksLoading = true;
  let isSubmitting = false;
  let confirmedBooking = null;

  const getBusStopNames = (bus) => {
    const stops = Array.isArray(bus?.route?.stops) ? bus.route.stops : [];
    if (stops.length >= 2) {
      return stops.map((s) => String(s?.name || '').trim()).filter(Boolean);
    }
    return [String(bus?.origin || '').trim(), String(bus?.destination || '').trim()].filter(Boolean);
  };

  const stopDirectory = (() => {
    const counts = new Map();
    activeBuses.forEach((b) => {
      const seenInBus = new Set();
      getBusStopNames(b).forEach((name) => {
        const key = name.toLowerCase();
        if (seenInBus.has(key)) return;
        seenInBus.add(key);
        const cur = counts.get(key) || { name, busCount: 0 };
        cur.busCount += 1;
        counts.set(key, cur);
      });
    });
    return Array.from(counts.values()).sort((a, b) =>
      b.busCount !== a.busCount ? b.busCount - a.busCount : a.name.localeCompare(b.name)
    );
  })();

  const popularCorridors = (() => {
    const seen = new Set();
    const list = [];
    activeBuses.forEach((b) => {
      const from = String(b.origin || '').trim();
      const to = String(b.destination || '').trim();
      if (!from || !to) return;
      const key = `${from.toLowerCase()}__${to.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ from, to });
    });
    return list.slice(0, 4);
  })();

  const matchBusStopsForSearch = (bus, fromQ, toQ) => {
    const fromNorm = String(fromQ || '').trim().toLowerCase();
    const toNorm = String(toQ || '').trim().toLowerCase();
    if (!fromNorm && !toNorm) return { matched: true, boarding: null, drop: null };

    const names = getBusStopNames(bus);
    const findIdx = (query, startIdx = 0) => {
      for (let i = startIdx; i < names.length; i += 1) {
        if (names[i].toLowerCase().includes(query)) return i;
      }
      return -1;
    };

    if (fromNorm && toNorm) {
      const fromIdx = findIdx(fromNorm, 0);
      if (fromIdx === -1) return { matched: false, boarding: null, drop: null };
      const toIdx = findIdx(toNorm, fromIdx + 1);
      if (toIdx === -1) return { matched: false, boarding: null, drop: null };
      return { matched: true, boarding: names[fromIdx], drop: names[toIdx] };
    }
    if (fromNorm) {
      const fromIdx = findIdx(fromNorm, 0);
      if (fromIdx === -1 || fromIdx >= names.length - 1) return { matched: false, boarding: null, drop: null };
      return { matched: true, boarding: names[fromIdx], drop: null };
    }
    const toIdx = findIdx(toNorm, 1);
    if (toIdx === -1) return { matched: false, boarding: null, drop: null };
    return { matched: true, boarding: null, drop: names[toIdx] };
  };

  const getActiveBus = () =>
    activeBuses.find((b) => normalizeBusNumber(b.busNumber) === selectedBusNumber) || activeBuses[0];

  const getFilteredSortedBuses = () => {
    const filtered = activeBuses.filter((b) => {
      if (typeFilter !== 'all' && String(b.type || '') !== typeFilter) return false;
      if (searchApplied && (searchFrom.trim() || searchTo.trim())) {
        return matchBusStopsForSearch(b, searchFrom, searchTo).matched;
      }
      return true;
    });
    return filtered.slice().sort((a, b) => {
      const ta = getBusTimingInfo(a);
      const tb = getBusTimingInfo(b);
      if (sortBy === 'fare') {
        return ta.fareFrom !== tb.fareFrom ? ta.fareFrom - tb.fareFrom : ta.depMin - tb.depMin;
      }
      if (sortBy === 'duration') {
        return ta.durationMin !== tb.durationMin
          ? ta.durationMin - tb.durationMin
          : ta.depMin - tb.depMin;
      }
      return ta.depMin !== tb.depMin ? ta.depMin - tb.depMin : ta.fareFrom - tb.fareFrom;
    });
  };

  const getOpenSeatsLabel = (busCode) => {
    const code = normalizeBusNumber(busCode);
    if (dateLocksLoading && !bookedCountByBus.has(code)) {
      return 'Checking seats…';
    }
    const booked = bookedCountByBus.get(code) || 0;
    const open = Math.max(0, TOTAL_COACH_SEATS - booked);
    return `${open} ${open === 1 ? 'Seat' : 'Seats'} left`;
  };

  const buildBusCardHtml = (b) => {
    const code = normalizeBusNumber(b.busNumber);
    const isSelected = code === selectedBusNumber;
    const info = getBusTimingInfo(b);
    const title = b.displayCode || b.busNumber;
    const tc = b.ticketConfig || null;
    const subParts = [
      tc?.seatType || (b.type === 'Private' ? 'Private Coach' : 'Government Service'),
      info.routeName && info.routeName !== `${b.origin} - ${b.destination}` ? info.routeName : '',
    ].filter(Boolean);
    const metaParts = [
      `${b.origin || 'Origin'} → ${b.destination || 'Destination'}`,
      info.distKm > 0 ? `${info.distKm} km` : '',
      b.type === 'Private' && b.destinationProgress?.breakTime
        ? `Break ${b.destinationProgress.breakTime}${b.destinationProgress?.breakDurationMin ? ` (${b.destinationProgress.breakDurationMin}m)` : ''}`
        : '',
      info.isLive ? 'Live GPS' : '',
    ].filter(Boolean);

    return `
      <button
        type="button"
        class="bk-bus-card ${isSelected ? 'is-selected' : ''}"
        data-select-bus="${escapeHtml(b.busNumber)}"
        aria-pressed="${isSelected ? 'true' : 'false'}"
      >
        ${info.viaStop ? `<div class="bk-bus-card__via">Via ${escapeHtml(info.viaStop)}</div>` : ''}
        <div class="bk-bus-card__top">
          <div class="bk-bus-card__timing">
            <div class="bk-bus-card__times">
              <span class="bk-bus-card__dep">${escapeHtml(info.depLabel)}</span>
              ${
                info.arrLabel
                  ? `<span class="bk-bus-card__dash" aria-hidden="true">—</span>
                     <span class="bk-bus-card__arr">${info.isEstimatedArr ? '~' : ''}${escapeHtml(info.arrLabel)}</span>
                     ${info.isNextDay ? '<span class="bk-bus-card__nextday">+1d</span>' : ''}`
                  : ''
              }
            </div>
            <div class="bk-bus-card__duration">
              ${info.durationLabel ? `${escapeHtml(info.durationLabel)} · ` : ''}<span data-card-seats="${escapeHtml(code)}">${escapeHtml(getOpenSeatsLabel(code))}</span>
            </div>
          </div>
          <div class="bk-bus-card__price">
            <span class="bk-bus-card__fare">₹${escapeHtml(info.fareFrom)}</span>
            <span class="bk-bus-card__onwards">Onwards</span>
          </div>
        </div>
        <div class="bk-bus-card__mid">
          <div class="bk-bus-card__identity">
            <span class="bk-bus-card__name">${escapeHtml(title)}</span>
            <span class="bk-bus-card__sub">${escapeHtml(subParts.join(' · '))}</span>
          </div>
          <div class="bk-bus-card__status">
            <span class="bk-bus-card__status-tag ${info.statusTagMod}">${escapeHtml(info.tripStatus)}</span>
            <span class="bk-bus-card__code-sub">${escapeHtml(b.busNumber)}</span>
          </div>
        </div>
        <div class="bk-bus-card__meta">
          ${metaParts.map((part) => `<span>${escapeHtml(part)}</span>`).join('<span aria-hidden="true">·</span>')}
        </div>
      </button>
    `;
  };

  const buildBusCardsGridHtml = () => {
    const list = getFilteredSortedBuses();
    if (!list.length) {
      const hasRouteSearch = searchApplied && (searchFrom.trim() || searchTo.trim());
      return `
        <div class="card empty-state" style="grid-column: 1 / -1; padding: var(--space-6);">
          <p class="empty-state__title">${
            hasRouteSearch
              ? `No buses found for ${escapeHtml(searchFrom || 'Any stop')} → ${escapeHtml(searchTo || 'Any stop')}`
              : `No ${escapeHtml(typeFilter)} buses active`
          }</p>
          <p class="empty-state__desc">${
            hasRouteSearch
              ? 'Try clearing the stop filter or picking one of the popular corridors above.'
              : 'Switch filter to All to view available buses and departure timings.'
          }</p>
        </div>
      `;
    }
    return list.map(buildBusCardHtml).join('');
  };

  const updateBusCardsSeatCountsDom = () => {
    root.querySelectorAll('[data-card-seats]').forEach((el) => {
      const code = el.getAttribute('data-card-seats') || '';
      el.textContent = getOpenSeatsLabel(code);
    });
  };

  const loadDateSeatCounts = () => {
    const targetDate = travelDate;
    dateLocksLoading = true;
    updateBusCardsSeatCountsDom();
    fetchSeatLocksByDate(targetDate)
      .then((locks) => {
        if (travelDate !== targetDate) return;
        const perBusSeats = new Map();
        (locks || []).forEach((lock) => {
          if (lock.status !== 'Booked' || !lock.busNumber || !lock.seatNumber) return;
          const bCode = normalizeBusNumber(lock.busNumber);
          if (!perBusSeats.has(bCode)) perBusSeats.set(bCode, new Set());
          perBusSeats.get(bCode).add(String(lock.seatNumber).toUpperCase());
        });
        const nextCounts = new Map();
        perBusSeats.forEach((seatSet, bCode) => nextCounts.set(bCode, seatSet.size));
        bookedCountByBus = nextCounts;
        dateLocksLoading = false;
        updateBusCardsSeatCountsDom();
      })
      .catch(() => {
        if (travelDate !== targetDate) return;
        dateLocksLoading = false;
        updateBusCardsSeatCountsDom();
      });
  };

  const getStopPair = (bus) => {
    const stops = bus?.route?.stops || [];
    if (stops.length >= 2) {
      return {
        stops,
        defaultBoarding: stops[0].name,
        defaultDrop: stops[stops.length - 1].name,
      };
    }
    return {
      stops: [
        { id: 'orig', name: bus.origin },
        { id: 'dest', name: bus.destination },
      ],
      defaultBoarding: bus.origin,
      defaultDrop: bus.destination,
    };
  };

  const { defaultBoarding, defaultDrop } = getStopPair(getActiveBus());
  let boardingStop = defaultBoarding;
  let dropStop = defaultDrop;
  let passengerDraft = {
    passengerName: '',
    passengerPhone: '',
    passengerEmail: '',
    passengerGender: 'general',
  };

  const getBookedSeatsMap = () => {
    const map = new Map();
    liveLocks.forEach((lock) => {
      if (lock.status === 'Booked' && lock.seatNumber) {
        map.set(String(lock.seatNumber).toUpperCase(), lock);
      }
    });
    return map;
  };

  const buildSeatGridMarkup = () => {
    const bookedMap = getBookedSeatsMap();
    const bookedCount = bookedMap.size;
    const openCount = Math.max(0, 32 - bookedCount);

    const renderSeatBtn = (seatCode) => {
      const bookedLock = bookedMap.get(seatCode);
      const isBooked = Boolean(bookedLock);
      const isWomanBooked = isBooked && Boolean(bookedLock.seatAttributes?.isWomanSeat || bookedLock.seatAttributes?.gender === 'female');
      const isManBooked = isBooked && !isWomanBooked;
      const isSelected = !isBooked && selectedSeats.includes(seatCode);
      const isConflict = conflictSeats.includes(seatCode);
      const berthLabel = getBerthDisplayLabel(seatCode);
      const deckName = parseInt(seatCode, 10) <= 4 ? 'Lower Deck' : 'Upper Deck';
      const classes = [
        'seat-btn',
        'seat-btn--berth',
        isWomanBooked ? 'is-booked-woman' : '',
        isManBooked ? 'is-booked-man' : isBooked ? 'is-booked' : '',
        isSelected ? 'is-selected' : '',
        isConflict ? 'is-conflict' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const stateText = isWomanBooked ? 'Booked (Woman Seat)' : isManBooked ? 'Booked (Men/General)' : isSelected ? 'Selected' : 'Available';
      return `
        <button
          type="button"
          class="${classes}"
          data-seat-code="${seatCode}"
          ${isBooked ? 'disabled aria-disabled="true"' : ''}
          aria-pressed="${isSelected ? 'true' : 'false'}"
          aria-label="${deckName} Berth ${berthLabel} (${seatCode}), ${stateText}"
          title="${deckName} · ${berthLabel} (${seatCode}) — ${stateText}"
        >
          <span>${berthLabel}</span>
          <small class="seat-btn__sub">${seatCode}</small>
          ${isBooked ? icons.lock(10) : isSelected ? icons.check(11) : ''}
        </button>
      `;
    };

    const renderDeckBlock = (title, rowNums, note) => {
      const rows = rowNums
        .map((rowNum) => {
          const left = COACH_COLS_LEFT.map((col) => renderSeatBtn(`${rowNum}${col}`)).join('');
          const aisleNum = rowNum <= 4 ? rowNum : rowNum - 4;
          const aisle = `<div class="seat-aisle" aria-hidden="true">${aisleNum}</div>`;
          const right = COACH_COLS_RIGHT.map((col) => renderSeatBtn(`${rowNum}${col}`)).join('');
          return `${left}${aisle}${right}`;
        })
        .join('');
      return `
        <div class="bk-deck-block">
          <div class="bk-deck-header">
            <span>${title}</span>
            <span class="text-xs text-muted">${note}</span>
          </div>
          <div class="seat-grid" role="group" aria-label="${title} sleeper berths">${rows}</div>
        </div>
      `;
    };

    const gridHtml = `
      <div class="bk-decks-grid">
        ${renderDeckBlock('Lower Deck', [1, 2, 3, 4], '16 berths · 1A–4D')}
        ${renderDeckBlock('Upper Deck', [5, 6, 7, 8], '16 berths · 5A–8D')}
      </div>
    `;

    return {
      bookedCount,
      openCount,
      gridHtml,
    };
  };

  const toggleSeatSelection = (rawCode) => {
    const code = String(rawCode || '').toUpperCase();
    if (!code) return;
    const bookedMap = getBookedSeatsMap();
    if (bookedMap.has(code)) return;

    conflictAlert = '';
    conflictSeats = [];
    if (selectedSeats.includes(code)) {
      selectedSeats = selectedSeats.filter((s) => s !== code);
    } else {
      if (selectedSeats.length >= 4) {
        showToast({
          title: 'Seat limit reached',
          message: 'You can lock up to 4 sleeper berths per booking transaction.',
          type: 'warning',
        });
        return;
      }
      selectedSeats = [...selectedSeats, code].sort((a, b) => {
        const rA = parseInt(a, 10);
        const rB = parseInt(b, 10);
        return rA !== rB ? rA - rB : a.localeCompare(b);
      });
    }
    syncSeatDomOnly();
  };

  const buildFareSummaryHtml = () => {
    const bus = getActiveBus();
    const farePerSeat = computeSeatFare(bus, boardingStop, dropStop);
    const totalFare = farePerSeat * selectedSeats.length;
    const selectedDisplay = selectedSeats.length
      ? selectedSeats.map((s) => `${getBerthDisplayLabel(s)} (${s})`).join(', ')
      : 'None selected';
    return `
      <div class="booking-summary-row">
        <span class="text-muted">Fare per berth</span>
        <span class="font-semibold tabular">₹${farePerSeat}</span>
      </div>
      <div class="booking-summary-row">
        <span class="text-muted">Selected berths (${selectedSeats.length}/4 max)</span>
        <span class="mono font-semibold">${escapeHtml(selectedDisplay)}</span>
      </div>
      <div class="booking-summary-row booking-summary-row--total">
        <span>Total Payable</span>
        <span class="tabular">₹${totalFare}</span>
      </div>
    `;
  };

  const wireSeatButtons = () => {
    root.querySelectorAll('[data-seat-code]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        toggleSeatSelection(btn.dataset.seatCode);
      });
    });
  };

  const syncSeatDomOnly = () => {
    const host = root.querySelector('#seat-grid-host');
    const summaryHost = root.querySelector('#booking-fare-summary');
    const availBadge = root.querySelector('#seat-availability-badge');
    const conflictBox = root.querySelector('#booking-conflict-alert');
    const conflictText = root.querySelector('#booking-conflict-text');
    const submitBtn = root.querySelector('#bk-confirm-btn');

    const { openCount, gridHtml } = buildSeatGridMarkup();
    if (host) {
      host.innerHTML = gridHtml;
      wireSeatButtons();
    }
    if (summaryHost) {
      summaryHost.innerHTML = buildFareSummaryHtml();
    }
    if (availBadge) {
      availBadge.textContent = locksLoading ? 'Checking live berths...' : `${openCount} / 32 open`;
    }
    if (conflictBox && conflictText) {
      conflictText.textContent = conflictAlert || '';
      conflictBox.hidden = !conflictAlert;
    }
    if (submitBtn && !isSubmitting) {
      submitBtn.disabled = selectedSeats.length === 0;
      const farePerSeat = computeSeatFare(getActiveBus(), boardingStop, dropStop);
      const totalFare = farePerSeat * selectedSeats.length;
      const labelSpan = submitBtn.querySelector('span');
      if (labelSpan) {
        labelSpan.textContent =
          selectedSeats.length > 0
            ? `Pay ₹${totalFare} & Lock Berth(s)`
            : 'Pay & Lock Berth(s)';
      }
    }
  };

  const syncLocksForCurrentSelection = () => {
    locksLoading = true;
    syncSeatDomOnly();

    subscribeBusSeatLocks(selectedBusNumber, travelDate, (locks) => {
      locksLoading = false;
      liveLocks = locks || [];

      const bookedSet = new Set(
        liveLocks
          .filter((l) => l.status === 'Booked' && l.seatNumber)
          .map((l) => String(l.seatNumber || '').toUpperCase())
      );
      bookedCountByBus.set(selectedBusNumber, bookedSet.size);
      updateBusCardsSeatCountsDom();

      const newlyTaken = selectedSeats.filter((s) => bookedSet.has(s));
      if (newlyTaken.length > 0) {
        selectedSeats = selectedSeats.filter((s) => !bookedSet.has(s));
        conflictSeats = newlyTaken;
        conflictAlert = `Seat ${newlyTaken.join(', ')} ${newlyTaken.length === 1 ? 'was' : 'were'} just booked by another passenger. Please select another available seat.`;
        showToast({
          title: 'Seat no longer available',
          message: conflictAlert,
          type: 'warning',
          duration: 6000,
        });
      }
      syncSeatDomOnly();
    });

    fetchBusSeatLocks(selectedBusNumber, travelDate)
      .then((locks) => {
        locksLoading = false;
        liveLocks = locks || [];
        const bookedCount = new Set(
          liveLocks
            .filter((l) => l.status === 'Booked' && l.seatNumber)
            .map((l) => String(l.seatNumber || '').toUpperCase())
        ).size;
        bookedCountByBus.set(selectedBusNumber, bookedCount);
        updateBusCardsSeatCountsDom();
        syncSeatDomOnly();
      })
      .catch(() => {
        locksLoading = false;
        syncSeatDomOnly();
      });
  };

  const drawPage = () => {
    const bus = getActiveBus();
    const { stops } = getStopPair(bus);
    const { openCount, gridHtml } = buildSeatGridMarkup();
    const hasActiveRouteSearch = searchApplied && (searchFrom.trim() || searchTo.trim());

    root.innerHTML = renderPassengerLayout({
      activeTab: 'book',
      showBottomNav: false,
      contentHtml: `
        <section class="stack-lg" aria-label="Online bus ticket booking">
          <div class="row-between" style="flex-wrap:wrap;">
            <div>
              <h1 style="font-size:var(--text-2xl); color:var(--color-navy);">Book Bus Ticket</h1>
              <p class="text-sm text-muted mt-1">
                Search by boarding and drop stops, then pick your Lower or Upper Deck sleeper berth.
              </p>
            </div>
            <a href="#/bus/${encodeURIComponent(bus.busNumber)}" class="btn btn--secondary btn--sm">
              ${icons.bus(15)}
              <span>View Selected Bus</span>
            </a>
          </div>

          ${
            confirmedBooking
              ? `<article class="card stack-md" style="border-color:#bfe0cd; background:#f7fcf9;">
                  <div class="row-between" style="flex-wrap:wrap;">
                    <div class="row-wrap">
                      <span class="badge badge--success">Confirmed &amp; Seat Locked</span>
                      <span class="badge ${confirmedBooking.busType === 'Private' ? 'badge--private' : 'badge--govt'}">${escapeHtml(confirmedBooking.busType)}</span>
                    </div>
                    <span class="text-xs text-muted tabular">${escapeHtml(formatDateTime(confirmedBooking.bookedAt))}</span>
                  </div>

                  <div class="ref-pair">
                    <div>
                      <div class="ref-pair__label">Ticket / Booking Reference ID</div>
                      <div class="ref-pair__val">${escapeHtml(confirmedBooking.bookingId)}</div>
                    </div>
                    <div>
                      <div class="ref-pair__label">Bus &amp; Locked Seat(s)</div>
                      <div class="ref-pair__val">${escapeHtml(confirmedBooking.busNumber)} · ${escapeHtml(confirmedBooking.seatNumbers.join(', '))}</div>
                    </div>
                  </div>

                  <div class="kv-list">
                    <div><div class="kv-item__label">Passenger Name</div><div class="kv-item__value">${escapeHtml(confirmedBooking.passengerName)}</div></div>
                    <div><div class="kv-item__label">Travel Date &amp; Departure</div><div class="kv-item__value tabular">${escapeHtml(confirmedBooking.travelDate)} · ${escapeHtml(confirmedBooking.departureTime)}</div></div>
                    <div><div class="kv-item__label">Journey</div><div class="kv-item__value">${escapeHtml(confirmedBooking.boardingStop)} → ${escapeHtml(confirmedBooking.dropStop)}</div></div>
                    <div><div class="kv-item__label">Total Fare Paid</div><div class="kv-item__value tabular font-semibold">₹${escapeHtml(confirmedBooking.totalFare)} (${confirmedBooking.seatCount} seat${confirmedBooking.seatCount === 1 ? '' : 's'})</div></div>
                    ${
                      confirmedBooking.paymentProvider
                        ? `<div>
                            <div class="kv-item__label">Payment Gateway</div>
                            <div class="kv-item__value mono">${escapeHtml(String(confirmedBooking.paymentProvider).toUpperCase())} · ${escapeHtml(confirmedBooking.paymentId || '')} (${escapeHtml(confirmedBooking.paymentStatus || 'Paid')})</div>
                          </div>`
                        : ''
                    }
                  </div>

                  <div class="alert alert--info">
                    ${icons.shield(17)}
                    <span>Use Ticket ID <strong class="mono">${escapeHtml(confirmedBooking.bookingId)}</strong> on the passenger sign-in screen or staff verification feed.</span>
                  </div>

                  <div class="row-wrap">
                    <a href="#/bus/${encodeURIComponent(confirmedBooking.busNumber)}" class="btn btn--primary">
                      ${icons.mapPin(16)}
                      <span>Open Bus Overview &amp; Live Tracking</span>
                    </a>
                    <a href="#/my-tickets" class="btn btn--danger-outline">
                      ${icons.xCircle(15)}
                      <span>Manage / Cancel Ticket</span>
                    </a>
                    <button type="button" id="book-another-btn" class="btn btn--secondary">Book Another Ticket</button>
                  </div>
                </article>`
              : `<form id="rb-ticket-search-form" class="rb-search-card" autocomplete="off" aria-label="Search buses between stops">
                  <div class="rb-search-grid">
                    <div class="rb-autocomplete">
                      <label for="rb-from-input" class="form-label">From Stop</label>
                      <div class="rb-input-icon-wrap">
                        <span class="rb-input-icon" aria-hidden="true">${icons.mapPin(16)}</span>
                        <input
                          id="rb-from-input"
                          type="text"
                          class="input"
                          placeholder="Enter boarding city or stop"
                          value="${escapeHtml(searchFrom)}"
                          aria-autocomplete="list"
                          aria-controls="rb-from-suggest"
                        />
                      </div>
                      <div id="rb-from-suggest" class="rb-suggest-list" role="listbox" hidden></div>
                    </div>

                    <div class="rb-swap-wrap">
                      <button type="button" id="rb-swap-btn" class="rb-swap-btn" title="Swap From and To stops" aria-label="Swap From and To stops">
                        ${icons.swap(17)}
                      </button>
                    </div>

                    <div class="rb-autocomplete">
                      <label for="rb-to-input" class="form-label">To Stop</label>
                      <div class="rb-input-icon-wrap">
                        <span class="rb-input-icon" aria-hidden="true">${icons.route(16)}</span>
                        <input
                          id="rb-to-input"
                          type="text"
                          class="input"
                          placeholder="Enter destination city or stop"
                          value="${escapeHtml(searchTo)}"
                          aria-autocomplete="list"
                          aria-controls="rb-to-suggest"
                        />
                      </div>
                      <div id="rb-to-suggest" class="rb-suggest-list" role="listbox" hidden></div>
                    </div>

                    <div>
                      <label for="rb-date-input" class="form-label">Travel Date</label>
                      <input
                        id="rb-date-input"
                        type="date"
                        class="input tabular"
                        min="${escapeHtml(todayISO())}"
                        value="${escapeHtml(travelDate)}"
                      />
                    </div>

                    <div style="display:flex; gap:6px;">
                      <button type="submit" class="btn btn--primary" style="min-height:44px; white-space:nowrap;">
                        ${icons.search(16)}
                        <span>Search Buses</span>
                      </button>
                    </div>
                  </div>

                  <div class="rb-popular-routes">
                    <span class="text-xs text-muted" style="font-weight:600;">Popular Routes:</span>
                    ${popularCorridors
                      .map(
                        (c) => `
                          <button
                            type="button"
                            class="rb-route-chip"
                            data-rb-corridor-from="${escapeHtml(c.from)}"
                            data-rb-corridor-to="${escapeHtml(c.to)}"
                          >
                            <span>${escapeHtml(c.from)}</span>
                            ${icons.arrowRight(13)}
                            <span>${escapeHtml(c.to)}</span>
                          </button>
                        `
                      )
                      .join('')}
                    ${
                      hasActiveRouteSearch
                        ? `<button type="button" id="rb-clear-search-btn" class="btn btn--ghost btn--sm" style="margin-left:auto;">
                            ${icons.x(14)}
                            <span>Clear Filter</span>
                          </button>`
                        : ''
                    }
                  </div>
                </form>

                <section class="bk-results-section" aria-label="Available buses and timings">
                  <div class="bk-results-toolbar">
                    <div class="bk-filter-bar" role="group" aria-label="Filter buses by type">
                      ${['all', 'Government', 'Private']
                        .map(
                          (f) => `
                            <button
                              type="button"
                              class="bk-filter-btn ${typeFilter === f ? 'is-active' : ''}"
                              data-bk-type-filter="${f}"
                              aria-pressed="${typeFilter === f ? 'true' : 'false'}"
                            >
                              ${f === 'all' ? 'All Buses' : f}
                            </button>
                          `
                        )
                        .join('')}
                      <span id="bk-bus-count" class="text-xs text-muted tabular" style="margin-left:6px;">
                        ${getFilteredSortedBuses().length} bus${getFilteredSortedBuses().length === 1 ? '' : 'es'}
                      </span>
                    </div>
                    <div class="bk-toolbar-right">
                      <label for="bk-sort-select" class="sr-only">Sort buses</label>
                      <select id="bk-sort-select" class="select" aria-label="Sort buses">
                        <option value="departure" ${sortBy === 'departure' ? 'selected' : ''}>Sort: Departure</option>
                        <option value="fare" ${sortBy === 'fare' ? 'selected' : ''}>Sort: Lowest Fare</option>
                        <option value="duration" ${sortBy === 'duration' ? 'selected' : ''}>Sort: Shortest Trip</option>
                      </select>
                    </div>
                  </div>

                  <div id="bk-bus-cards-grid" class="bk-bus-cards">
                    ${buildBusCardsGridHtml()}
                  </div>
                </section>

                <div class="booking-grid" id="booking-step-seat-panel">
                  <section class="card stack-md" aria-label="Trip and interactive seat selection">
                    <div class="card__header" style="margin-bottom:0;">
                      <div>
                        <h2 class="card__title">1. Select Stops &amp; Seats</h2>
                        <span class="text-xs text-muted">Tap up to 4 open seats</span>
                      </div>
                      <span id="seat-availability-badge" class="badge badge--govt tabular">
                        ${locksLoading ? 'Checking live seats...' : `${openCount} / ${TOTAL_COACH_SEATS} open`}
                      </span>
                    </div>

                    ${(() => {
                      const activeInfo = getBusTimingInfo(bus);
                      const tc = bus.ticketConfig || null;
                      const detailLines = [
                        tc?.womanSeatsNote ? `Reserved Seats: ${tc.womanSeatsNote}` : '',
                        tc?.boardingPoint ? `Boarding: ${tc.boardingPoint}` : '',
                        tc?.fareNotes ? `Note: ${tc.fareNotes}` : '',
                      ].filter(Boolean);
                      return `
                        <div class="bk-selected-timing-strip">
                          <div>
                            <strong>${escapeHtml(activeInfo.depLabel)}${activeInfo.arrLabel ? ` — ${activeInfo.isEstimatedArr ? '~' : ''}${escapeHtml(activeInfo.arrLabel)}` : ''}${activeInfo.isNextDay ? ' (+1d)' : ''}</strong>
                            <span style="margin-left:8px;">${escapeHtml(bus.origin)} → ${escapeHtml(bus.destination)}</span>
                          </div>
                          <span>${escapeHtml(bus.displayCode || bus.busNumber)}${activeInfo.durationLabel ? ` · ${escapeHtml(activeInfo.durationLabel)}` : ''}</span>
                        </div>
                        ${
                          detailLines.length
                            ? `<div class="alert alert--info" style="font-size:var(--text-xs);">
                                ${icons.info(15)}
                                <span>${detailLines.map((line) => escapeHtml(line)).join(' · ')}</span>
                              </div>`
                            : ''
                        }
                      `;
                    })()}

                    <div class="form-grid">
                      <div class="form-field">
                        <label for="bk-boarding" class="form-label">Boarding Stop</label>
                        <select id="bk-boarding" class="select">
                          ${stops
                            .slice(0, Math.max(1, stops.length - 1))
                            .map(
                              (st) =>
                                `<option value="${escapeHtml(st.name)}" ${st.name === boardingStop ? 'selected' : ''}>${escapeHtml(st.name)}</option>`
                            )
                            .join('')}
                        </select>
                      </div>

                      <div class="form-field">
                        <label for="bk-drop" class="form-label">Drop Stop</label>
                        <select id="bk-drop" class="select">
                          ${stops
                            .filter((st) => {
                              const bIdx = stops.findIndex((x) => x.name === boardingStop);
                              const sIdx = stops.findIndex((x) => x.name === st.name);
                              return bIdx === -1 ? true : sIdx > bIdx;
                            })
                            .map(
                              (st) =>
                                `<option value="${escapeHtml(st.name)}" ${st.name === dropStop ? 'selected' : ''}>${escapeHtml(st.name)}</option>`
                            )
                            .join('')}
                        </select>
                      </div>
                    </div>

                    <div id="booking-conflict-alert" class="alert alert--danger" role="alert" ${conflictAlert ? '' : 'hidden'}>
                      ${icons.alert(17)}
                      <span id="booking-conflict-text">${escapeHtml(conflictAlert)}</span>
                    </div>

                    <div class="seat-legend" role="list" aria-label="Seat color legend">
                      <span class="seat-legend__item" role="listitem">
                        <span class="seat-legend__swatch" aria-hidden="true"></span>
                        <span>Available</span>
                      </span>
                      <span class="seat-legend__item" role="listitem">
                        <span class="seat-legend__swatch seat-legend__swatch--selected" aria-hidden="true">${icons.check(11)}</span>
                        <span>Selected</span>
                      </span>
                      <span class="seat-legend__item" role="listitem">
                        <span class="seat-legend__swatch seat-legend__swatch--woman" aria-hidden="true">${icons.lock(10)}</span>
                        <span>Woman Booked</span>
                      </span>
                      <span class="seat-legend__item" role="listitem">
                        <span class="seat-legend__swatch seat-legend__swatch--man" aria-hidden="true">${icons.lock(10)}</span>
                        <span>Men/General Booked</span>
                      </span>
                    </div>

                    <div class="seat-coach" id="seat-2d-wrap">
                      <div class="seat-coach__front">
                        <span>Entry / Door</span>
                        <span>Driver Cabin</span>
                      </div>
                      <div id="seat-grid-host" role="group" aria-label="32-berth double deck sleeper layout">
                        ${gridHtml}
                      </div>
                    </div>
                  </section>

                  <form id="ticket-booking-form" class="card stack-md" novalidate>
                    <div class="card__header" style="margin-bottom:0;">
                      <h2 class="card__title">2. Passenger Details &amp; Confirm</h2>
                    </div>

                    <div class="form-field">
                      <label for="bk-pax-name" class="form-label">Passenger Full Name<span class="form-label__req">*</span></label>
                      <input id="bk-pax-name" name="passengerName" class="input" value="${escapeHtml(passengerDraft.passengerName)}" placeholder="Enter full name as on ID" required />
                    </div>

                    <div class="form-field">
                      <label for="bk-pax-phone" class="form-label">Mobile Number<span class="form-label__req">*</span></label>
                      <input id="bk-pax-phone" name="passengerPhone" type="tel" class="input tabular" value="${escapeHtml(passengerDraft.passengerPhone)}" placeholder="e.g. +91 98401 11201" required />
                    </div>

                    <div class="form-field">
                      <label for="bk-pax-email" class="form-label">Email Address (Optional)</label>
                      <input id="bk-pax-email" name="passengerEmail" type="email" class="input" value="${escapeHtml(passengerDraft.passengerEmail)}" placeholder="For ticket reference receipt" />
                    </div>

                    <div class="form-field">
                      <label for="bk-pax-gender" class="form-label">Passenger Category / Gender<span class="form-label__req">*</span></label>
                      <select id="bk-pax-gender" name="passengerGender" class="input" required>
                        <option value="general" ${passengerDraft.passengerGender !== 'female' ? 'selected' : ''}>General / Men Seat</option>
                        <option value="female" ${passengerDraft.passengerGender === 'female' ? 'selected' : ''}>Female (Woman / Reserved Seat)</option>
                      </select>
                    </div>

                    <div id="booking-fare-summary" class="booking-summary-box">
                      ${buildFareSummaryHtml()}
                    </div>

                    <div class="form-field">
                      <span class="form-label">Payment Gateway</span>
                      <div class="razorpay-status-box ${paymentConfig?.razorpay?.enabled ? 'is-ready' : ''}">
                        <div>
                          <div class="razorpay-status-box__title">Razorpay Checkout (UPI / Cards / NetBanking)</div>
                          <div class="razorpay-status-box__sub">
                            ${
                              paymentConfig?.razorpay?.enabled
                                ? `Connected in ${paymentConfig.razorpay.mode === 'live' ? 'Live' : 'Test'} Mode`
                                : paymentConfig?.razorpay?.issue === 'invalid_key_id'
                                  ? 'RAZORPAY_KEY_ID must start with rzp_live_ or rzp_test_ in Secrets'
                                  : paymentConfig?.razorpay?.issue === 'duplicate_key_secret'
                                    ? 'RAZORPAY_KEY_ID &amp; RAZORPAY_KEY_SECRET cannot be identical'
                                    : 'Add RAZORPAY_KEY_ID &amp; RAZORPAY_KEY_SECRET in Secrets or .env to enable checkout'
                            }
                          </div>
                        </div>
                        <span class="badge ${paymentConfig?.razorpay?.enabled ? 'badge--success' : 'badge--warning'}">
                          ${paymentConfig?.razorpay?.enabled ? 'Ready' : 'Setup Needed'}
                        </span>
                      </div>
                    </div>

                    <p id="bk-form-err" class="form-error" hidden></p>

                    <button type="submit" id="bk-confirm-btn" class="btn btn--primary btn--lg btn--block" ${selectedSeats.length === 0 ? 'disabled' : ''}>
                      ${icons.creditCard(17)}
                      <span>${selectedSeats.length ? `Pay ₹${computeSeatFare(bus, boardingStop, dropStop) * selectedSeats.length} &amp; Lock Seat(s)` : 'Pay &amp; Lock Seat(s)'}</span>
                    </button>
                  </form>
                </div>`
          }
        </section>
      `,
    });

    if (confirmedBooking) {
      root.querySelector('#book-another-btn')?.addEventListener('click', () => {
        confirmedBooking = null;
        selectedSeats = [];
        conflictAlert = '';
        conflictSeats = [];
        drawPage();
        syncLocksForCurrentSelection();
      });
      return;
    }

    wireSeatButtons();

    const wireBusCardButtons = () => {
      root.querySelectorAll('[data-select-bus]').forEach((cardBtn) => {
        cardBtn.addEventListener('click', () => {
          const nextCode = normalizeBusNumber(cardBtn.dataset.selectBus);
          if (!nextCode || nextCode === selectedBusNumber) {
            if (window.innerWidth < 860) {
              root.querySelector('#booking-step-seat-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            return;
          }
          selectedBusNumber = nextCode;
          selectedSeats = [];
          conflictSeats = [];
          conflictAlert = '';
          const activeNextBus = getActiveBus();
          const nextStops = getStopPair(activeNextBus);
          const matched = searchApplied ? matchBusStopsForSearch(activeNextBus, searchFrom, searchTo) : { boarding: null, drop: null };
          boardingStop = matched.boarding || nextStops.defaultBoarding;
          dropStop = matched.drop || nextStops.defaultDrop;
          if (boardingStop === dropStop) {
            boardingStop = nextStops.defaultBoarding;
            dropStop = nextStops.defaultDrop;
          }
          drawPage();
          syncLocksForCurrentSelection();
          if (window.innerWidth < 860) {
            root.querySelector('#booking-step-seat-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
      });
    };

    const refreshBusCardsGrid = () => {
      const gridEl = root.querySelector('#bk-bus-cards-grid');
      const countEl = root.querySelector('#bk-bus-count');
      const list = getFilteredSortedBuses();
      if (gridEl) {
        gridEl.innerHTML = buildBusCardsGridHtml();
        wireBusCardButtons();
      }
      if (countEl) {
        countEl.textContent = `${list.length} bus${list.length === 1 ? '' : 'es'}`;
      }
    };

    wireBusCardButtons();

    const fromInput = root.querySelector('#rb-from-input');
    const toInput = root.querySelector('#rb-to-input');
    const fromSuggest = root.querySelector('#rb-from-suggest');
    const toSuggest = root.querySelector('#rb-to-suggest');

    const closeSuggest = (el) => {
      if (el) el.hidden = true;
    };

    const renderStopSuggest = (inputEl, listEl, isFrom) => {
      if (!inputEl || !listEl) return;
      const q = inputEl.value.trim().toLowerCase();
      const matches = stopDirectory
        .filter((s) => (!q ? true : s.name.toLowerCase().includes(q)))
        .slice(0, 8);
      if (!matches.length) {
        listEl.innerHTML = `<div class="text-xs text-muted" style="padding:10px 12px;">No matching stop found</div>`;
        listEl.hidden = false;
        return;
      }
      listEl.innerHTML = matches
        .map(
          (item) => `
            <button type="button" class="rb-suggest-item" role="option" data-pick-stop="${escapeHtml(item.name)}">
              <span>${escapeHtml(item.name)}</span>
              <span class="rb-suggest-item__sub">${item.busCount} ${item.busCount === 1 ? 'bus' : 'buses'}</span>
            </button>
          `
        )
        .join('');
      listEl.hidden = false;
      listEl.querySelectorAll('[data-pick-stop]').forEach((optBtn) => {
        optBtn.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          const picked = optBtn.getAttribute('data-pick-stop') || '';
          inputEl.value = picked;
          if (isFrom) searchFrom = picked;
          else searchTo = picked;
          closeSuggest(listEl);
        });
      });
    };

    fromInput?.addEventListener('focus', () => renderStopSuggest(fromInput, fromSuggest, true));
    fromInput?.addEventListener('input', () => {
      searchFrom = fromInput.value;
      renderStopSuggest(fromInput, fromSuggest, true);
    });
    fromInput?.addEventListener('blur', () => setTimeout(() => closeSuggest(fromSuggest), 120));

    toInput?.addEventListener('focus', () => renderStopSuggest(toInput, toSuggest, false));
    toInput?.addEventListener('input', () => {
      searchTo = toInput.value;
      renderStopSuggest(toInput, toSuggest, false);
    });
    toInput?.addEventListener('blur', () => setTimeout(() => closeSuggest(toSuggest), 120));

    const applySearchAndSelectMatch = () => {
      searchFrom = fromInput ? fromInput.value.trim() : searchFrom.trim();
      searchTo = toInput ? toInput.value.trim() : searchTo.trim();
      searchApplied = Boolean(searchFrom || searchTo);
      closeSuggest(fromSuggest);
      closeSuggest(toSuggest);

      const matches = getFilteredSortedBuses();
      if (matches.length > 0) {
        const currentStillMatches = matches.some(
          (b) => normalizeBusNumber(b.busNumber) === selectedBusNumber
        );
        const targetBus = currentStillMatches ? getActiveBus() : matches[0];
        selectedBusNumber = normalizeBusNumber(targetBus.busNumber);
        const stopHit = matchBusStopsForSearch(targetBus, searchFrom, searchTo);
        const stopPair = getStopPair(targetBus);
        boardingStop = stopHit.boarding || stopPair.defaultBoarding;
        dropStop = stopHit.drop || stopPair.defaultDrop;
        if (!currentStillMatches) {
          selectedSeats = [];
          conflictSeats = [];
          conflictAlert = '';
        }
      }
      drawPage();
      syncLocksForCurrentSelection();
    };

    root.querySelector('#rb-swap-btn')?.addEventListener('click', () => {
      const tmp = fromInput ? fromInput.value : searchFrom;
      searchFrom = toInput ? toInput.value : searchTo;
      searchTo = tmp;
      if (fromInput) fromInput.value = searchFrom;
      if (toInput) toInput.value = searchTo;
    });

    root.querySelector('#rb-ticket-search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      applySearchAndSelectMatch();
    });

    root.querySelectorAll('[data-rb-corridor-from]').forEach((chip) => {
      chip.addEventListener('click', () => {
        searchFrom = chip.getAttribute('data-rb-corridor-from') || '';
        searchTo = chip.getAttribute('data-rb-corridor-to') || '';
        if (fromInput) fromInput.value = searchFrom;
        if (toInput) toInput.value = searchTo;
        applySearchAndSelectMatch();
      });
    });

    root.querySelector('#rb-clear-search-btn')?.addEventListener('click', () => {
      searchFrom = '';
      searchTo = '';
      searchApplied = false;
      drawPage();
      syncLocksForCurrentSelection();
    });

    root.querySelectorAll('[data-bk-type-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextFilter = btn.dataset.bkTypeFilter || 'all';
        if (nextFilter === typeFilter) return;
        typeFilter = nextFilter;
        root.querySelectorAll('[data-bk-type-filter]').forEach((b) => {
          const active = b.dataset.bkTypeFilter === typeFilter;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        refreshBusCardsGrid();
      });
    });

    root.querySelector('#bk-sort-select')?.addEventListener('change', (e) => {
      sortBy = e.target.value || 'departure';
      refreshBusCardsGrid();
    });

    root.querySelector('#rb-date-input')?.addEventListener('change', (e) => {
      travelDate = e.target.value || todayISO();
      selectedSeats = [];
      conflictSeats = [];
      conflictAlert = '';
      bookedCountByBus = new Map();
      syncLocksForCurrentSelection();
      loadDateSeatCounts();
    });

    root.querySelector('#bk-boarding')?.addEventListener('change', (e) => {
      boardingStop = e.target.value;
      const nextStops = getStopPair(getActiveBus()).stops;
      const bIdx = nextStops.findIndex((x) => x.name === boardingStop);
      const dIdx = nextStops.findIndex((x) => x.name === dropStop);
      if (dIdx <= bIdx && bIdx + 1 < nextStops.length) {
        dropStop = nextStops[bIdx + 1].name;
      }
      const dropSel = root.querySelector('#bk-drop');
      if (dropSel) {
        dropSel.innerHTML = nextStops
          .filter((_, idx) => idx > bIdx)
          .map(
            (st) =>
              `<option value="${escapeHtml(st.name)}" ${st.name === dropStop ? 'selected' : ''}>${escapeHtml(st.name)}</option>`
          )
          .join('');
      }
      syncSeatDomOnly();
    });

    root.querySelector('#bk-drop')?.addEventListener('change', (e) => {
      dropStop = e.target.value;
      syncSeatDomOnly();
    });

    root.querySelector('#bk-pax-name')?.addEventListener('input', (e) => {
      passengerDraft.passengerName = e.target.value;
    });
    root.querySelector('#bk-pax-phone')?.addEventListener('input', (e) => {
      passengerDraft.passengerPhone = e.target.value;
    });
    root.querySelector('#bk-pax-email')?.addEventListener('input', (e) => {
      passengerDraft.passengerEmail = e.target.value;
    });
    root.querySelector('#bk-pax-gender')?.addEventListener('change', (e) => {
      passengerDraft.passengerGender = e.target.value;
    });

    const form = root.querySelector('#ticket-booking-form');
    const errEl = root.querySelector('#bk-form-err');
    const submitBtn = root.querySelector('#bk-confirm-btn');

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.hidden = true;
      conflictAlert = '';
      conflictSeats = [];

      const passengerName = form.passengerName.value.trim();
      const passengerPhone = form.passengerPhone.value.trim();
      const passengerEmail = form.passengerEmail.value.trim();
      const passengerGender = form.passengerGender?.value || 'general';
      passengerDraft = { passengerName, passengerPhone, passengerEmail, passengerGender };
      const isWomanSeat = passengerGender === 'female';
      const seatAttributes = {
        gender: passengerGender,
        isWomanSeat,
        category: isWomanSeat ? 'Woman Seat' : 'General',
      };

      if (!selectedSeats.length) {
        errEl.textContent = 'Select at least 1 available seat on the coach layout.';
        errEl.hidden = false;
        return;
      }
      if (passengerName.length < 2) {
        errEl.textContent = 'Enter passenger full name.';
        errEl.hidden = false;
        return;
      }
      if (passengerPhone.replace(/\D/g, '').length < 10) {
        errEl.textContent = 'Enter a valid 10-digit mobile number for Razorpay verification.';
        errEl.hidden = false;
        return;
      }
      if (passengerEmail && !isValidEmail(passengerEmail)) {
        errEl.textContent = 'Enter a valid email address or leave it blank.';
        errEl.hidden = false;
        return;
      }

      isSubmitting = true;
      setButtonLoading(submitBtn, true, 'Checking seat availability...');
      showPaymentBusLoader('Checking seat availability...');
      let paymentReceipt = null;
      let amountInr = 0;
      try {
        const latestLocks = await fetchBusSeatLocks(selectedBusNumber, travelDate).catch(() => liveLocks);
        liveLocks = latestLocks || [];
        const latestBookedSet = new Set(
          liveLocks
            .filter((l) => l.status === 'Booked')
            .map((l) => String(l.seatNumber || '').toUpperCase())
        );
        const preHit = selectedSeats.filter((s) => latestBookedSet.has(s));
        if (preHit.length > 0) {
          const preErr = new Error(
            `Seat ${preHit.join(', ')} ${preHit.length === 1 ? 'was' : 'were'} just booked by another passenger. Choose another open seat.`
          );
          preErr.code = 'SEAT_CONFLICT';
          preErr.conflictSeats = preHit;
          throw preErr;
        }

        const activeBus = getActiveBus();
        amountInr = computeSeatFare(activeBus, boardingStop, dropStop) * selectedSeats.length;

        setButtonLoading(submitBtn, true, 'Opening Razorpay...');
        paymentReceipt = await processRazorpayPayment(
          {
            amountInr,
            busNumber: selectedBusNumber,
            travelDate,
            seatNumbers: selectedSeats,
            passengerName,
            passengerPhone,
            passengerEmail,
          },
          paymentConfig,
          {
            onStatus: (stage, message) => {
              if (stage === 'creating_order') {
                showPaymentBusLoader(message || 'Preparing secure payment...');
              } else if (stage === 'checkout_open') {
                hidePaymentBusLoader();
              } else if (stage === 'verifying') {
                showPaymentBusLoader(message || 'Verifying payment with Razorpay...');
              } else {
                hidePaymentBusLoader();
              }
            },
          }
        );

        setButtonLoading(submitBtn, true, 'Locking seat(s)...');
        updatePaymentBusLoader('Confirming & locking your seat(s)...');
        const booking = await bookTicketAtomic({
          busNumber: selectedBusNumber,
          travelDate,
          boardingStop,
          dropStop,
          seatNumbers: selectedSeats,
          passengerName,
          passengerPhone,
          passengerEmail,
          seatAttributes,
          payment: paymentReceipt,
        });
        confirmedBooking = booking;
        selectedSeats = [];
        conflictSeats = [];
        conflictAlert = '';
        let receiptNote = '';
        if (booking.passengerEmail) {
          updatePaymentBusLoader('Sending confirmation email...');
          const emailRes = await sendBookingConfirmationEmail(booking);
          sendWelcomeEmail({
            name: booking.passengerName,
            email: booking.passengerEmail,
            referenceId: booking.bookingId,
          }).catch(() => {});
          if (emailRes.sent) {
            receiptNote = ` Receipt emailed to ${booking.passengerEmail}.`;
          } else if (emailRes.error) {
            showToast({
              title: 'Email not sent',
              message: emailRes.error,
              type: 'warning',
              duration: 8000,
            });
          }
        }
        hidePaymentBusLoader();
        showToast({
          title: 'Payment & Ticket confirmed',
          message: `${booking.bookingId} paid via Razorpay and locked seat(s) ${booking.seatNumbers.join(', ')}.${receiptNote}`,
          type: 'success',
          duration: 6000,
        });
        drawPage();
      } catch (err) {
        if (err?.code === 'SEAT_CONFLICT') {
          let refundSuffix = '';
          let refunded = null;
          if (paymentReceipt?.paymentId) {
            refunded = await refundVerifiedPayment(paymentReceipt);
            refundSuffix = refunded
              ? ` Payment ${paymentReceipt.paymentId} was automatically refunded.`
              : ` Contact support with payment ID ${paymentReceipt.paymentId} for refund.`;
            if (passengerEmail) {
              sendBookingCancellationEmail({
                bookingId: paymentReceipt.orderId || paymentReceipt.paymentId,
                passengerName,
                passengerEmail,
                busNumber: selectedBusNumber,
                travelDate,
                boardingStop,
                dropStop,
                seatNumbers: Array.isArray(err.conflictSeats) && err.conflictSeats.length ? err.conflictSeats : selectedSeats,
                totalFare: amountInr,
                paymentId: paymentReceipt.paymentId,
                refundStatus: refunded ? 'Refunded' : 'Pending',
                reason: 'seat_conflict',
              }).catch(() => {});
            }
          }
          const hit = Array.isArray(err.conflictSeats) ? err.conflictSeats : [];
          conflictSeats = hit;
          selectedSeats = selectedSeats.filter((s) => !hit.includes(s));
          conflictAlert = `${err.message || 'Selected seat was just booked by another passenger.'}${refundSuffix}`;
          showPaymentBusCrash(
            'Oops! Seat Already Taken',
            conflictAlert,
            'Pick Another Seat'
          );
          try {
            liveLocks = await fetchBusSeatLocks(selectedBusNumber, travelDate);
          } catch {
            // keep listener state
          }
          syncSeatDomOnly();
        } else {
          let failMsg = err?.message || 'Unable to complete payment right now.';
          if (paymentReceipt?.paymentId) {
            const refunded = await refundVerifiedPayment(paymentReceipt);
            const refundNote = refunded
              ? ` Payment ${paymentReceipt.paymentId} was automatically refunded.`
              : ` Please contact support with Payment ID ${paymentReceipt.paymentId} for a refund.`;
            failMsg = `Booking could not be saved after payment.${refundNote}`;
            if (passengerEmail) {
              sendBookingCancellationEmail({
                bookingId: paymentReceipt.orderId || paymentReceipt.paymentId,
                passengerName,
                passengerEmail,
                busNumber: selectedBusNumber,
                travelDate,
                boardingStop,
                dropStop,
                seatNumbers: selectedSeats,
                totalFare: amountInr,
                paymentId: paymentReceipt.paymentId,
                refundStatus: refunded ? 'Refunded' : 'Pending',
                reason: 'booking_failed',
              }).catch(() => {});
            }
          }
          errEl.textContent = failMsg;
          errEl.hidden = false;
          showPaymentBusCrash(
            paymentReceipt?.paymentId ? 'Booking Failed — Refund Triggered' : 'Payment Failed',
            failMsg,
            'Try Again'
          );
        }
      } finally {
        isSubmitting = false;
        if (!confirmedBooking) {
          setButtonLoading(submitBtn, false);
          submitBtn.disabled = selectedSeats.length === 0;
          syncSeatDomOnly();
        }
      }
    });
  };

  drawPage();
  syncLocksForCurrentSelection();
  loadDateSeatCounts();
}
