/**
 * Admin Ticket Bookings & Seat Release Page
 */
import {
  adminCancelTicketBooking,
  adminMarkBookingRefunded,
  adminUpdateBusTicketConfig,
  adminUpdateTicketBooking,
  computeSeatFare,
} from '../../core/api.js';
import {
  calculateCancellationRefund,
  formatRefundStatusBadge,
  renderRefundBreakdownHtml,
  renderRefundPolicyTableHtml,
} from '../../core/cancellation.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml, formatDateTime, normalizeBusNumber } from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function renderBookingsPage(root, navigate) {
  let query = '';
  let statusFilter = 'all';

  const draw = () => {
    const s = getState();
    const allBookings = s.ticketBookings || [];
    const confirmedCount = allBookings.filter((b) => (b.status || 'Confirmed') === 'Confirmed').length;
    const lockedSeatsCount = allBookings
      .filter((b) => (b.status || 'Confirmed') === 'Confirmed')
      .reduce((sum, b) => sum + (Array.isArray(b.seatNumbers) ? b.seatNumbers.length : 0), 0);
    const cancelledBookings = allBookings.filter((b) => (b.status || 'Confirmed') === 'Cancelled');
    const totalRefundAmount = cancelledBookings.reduce(
      (sum, b) => sum + (Number.isFinite(Number(b.refundAmount)) ? Number(b.refundAmount) : 0),
      0
    );

    const list = allBookings.filter((b) => {
      const st = (b.status || 'Confirmed').toLowerCase();
      const matchStatus = statusFilter === 'all' ? true : st === statusFilter;
      const q = query.trim().toLowerCase();
      const matchQ =
        !q ||
        (b.bookingId || '').toLowerCase().includes(q) ||
        (b.busNumber || '').toLowerCase().includes(q) ||
        (b.passengerName || '').toLowerCase().includes(q) ||
        (b.passengerPhone || '').toLowerCase().includes(q) ||
        (b.seatNumbers || []).join(',').toLowerCase().includes(q);
      return matchStatus && matchQ;
    });

    root.innerHTML = renderAdminShell(
      'bookings',
      `
        <section class="a-kpi-grid" style="margin-bottom:var(--space-5);" aria-label="Booking metrics">
          <div class="a-kpi">
            <div><div class="a-kpi__label">Total Bookings</div><div class="a-kpi__value tabular">${allBookings.length}</div></div>
            <span class="a-kpi__icon">${icons.ticket(18)}</span>
          </div>
          <div class="a-kpi">
            <div><div class="a-kpi__label">Confirmed</div><div class="a-kpi__value tabular" style="color:var(--color-success);">${confirmedCount}</div></div>
            <span class="a-kpi__icon">${icons.checkCircle(18)}</span>
          </div>
          <div class="a-kpi">
            <div><div class="a-kpi__label">Locked Seats</div><div class="a-kpi__value tabular" style="color:var(--color-primary);">${lockedSeatsCount}</div></div>
            <span class="a-kpi__icon">${icons.lock(18)}</span>
          </div>
          <div class="a-kpi">
            <div><div class="a-kpi__label">Total Refunds</div><div class="a-kpi__value tabular" style="color:var(--color-warning, #b45309);">₹${Math.round(totalRefundAmount).toLocaleString('en-IN')}</div></div>
            <span class="a-kpi__icon">${icons.creditCard(18)}</span>
          </div>
        </section>

        <section class="card stack-md" style="margin-bottom:var(--space-5);" aria-label="Bus ticket prices and details">
          <div class="card__header" style="margin-bottom:0;">
            <div>
              <h2 class="card__title">Bus Ticket Prices &amp; Details</h2>
              <span class="text-xs text-muted">Changes update live passenger fares, seat labels, and ticket info immediately.</span>
            </div>
          </div>
          <div class="table-wrap" style="border:none; box-shadow:none;">
            <table class="table">
              <thead>
                <tr>
                  <th>Bus &amp; Route</th>
                  <th>Base Fare</th>
                  <th>Full-Route Fare</th>
                  <th>Seat Type &amp; Notes</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${
                  (s.buses || []).length
                    ? (s.buses || [])
                        .map((b) => {
                          const tc = b.ticketConfig || {};
                          const defaultFull = computeSeatFare(b, b.origin, b.destination);
                          const displayBase = tc.baseFare ?? (b.type === 'Private' ? 420 : 45);
                          const displayFull = tc.fullFare ?? defaultFull;
                          return `
                          <tr>
                            <td>
                              <div class="mono font-semibold">${escapeHtml(b.displayCode || b.busNumber)}</div>
                              <div class="text-xs text-muted">${escapeHtml(b.type)} · ${escapeHtml(b.origin)} → ${escapeHtml(b.destination)}</div>
                            </td>
                            <td class="tabular font-semibold">₹${escapeHtml(displayBase)}</td>
                            <td class="tabular font-semibold">₹${escapeHtml(displayFull)}</td>
                            <td>
                              <div class="text-sm font-medium">${escapeHtml(tc.seatType || (b.type === 'Private' ? 'Private Coach (2x2)' : 'Standard Seater'))}</div>
                              ${
                                tc.womanSeatsNote || tc.fareNotes
                                  ? `<div class="text-xs text-muted">${escapeHtml([tc.womanSeatsNote, tc.fareNotes].filter(Boolean).join(' · '))}</div>`
                                  : '<div class="text-xs text-muted">No custom notes</div>'
                              }
                            </td>
                            <td>
                              <button type="button" class="btn btn--primary btn--sm" data-edit-fare="${escapeHtml(b.busNumber)}">
                                Edit Price &amp; Details
                              </button>
                            </td>
                          </tr>`;
                        })
                        .join('')
                    : `<tr><td colspan="5" style="text-align:center; padding:24px; color:var(--color-text-secondary);">No buses configured yet.</td></tr>`
                }
              </tbody>
            </table>
          </div>
        </section>

        <div class="a-toolbar">
          <div class="a-toolbar__filters">
            <div class="search-box">
              <span class="search-box__icon">${icons.search(15)}</span>
              <input id="bkg-search" class="input" placeholder="Search ticket ID, bus, passenger, seat..." value="${escapeHtml(query)}" />
            </div>
            <div class="segmented" role="tablist" aria-label="Filter bookings">
              ${['all', 'confirmed', 'cancelled']
                .map(
                  (key) =>
                    `<button type="button" class="segmented__btn ${statusFilter === key ? 'is-active' : ''}" data-bkg-filter="${key}">
                      ${key[0].toUpperCase() + key.slice(1)}
                    </button>`
                )
                .join('')}
            </div>
          </div>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Booking ID</th>
                <th>Passenger</th>
                <th>Bus &amp; Route</th>
                <th>Date &amp; Seats</th>
                <th>Fare</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                list.length
                  ? list
                      .map((bk) => {
                        const isCancelled = (bk.status || 'Confirmed') === 'Cancelled';
                        const hasRefundMeta = bk.refundAmount !== undefined && bk.refundAmount !== null;
                        const refundAmt = hasRefundMeta ? Number(bk.refundAmount) : 0;
                        const refundPct = Number(bk.refundPercent ?? 0);
                        const feeAmt = Number(bk.cancellationFee ?? 0);

                        let refundStatusKey = bk.refundStatus;
                        if (!refundStatusKey) {
                          if (isCancelled) {
                            refundStatusKey = refundAmt > 0 ? 'Pending' : 'No Refund';
                          } else {
                            refundStatusKey = 'None';
                          }
                        }
                        const rBadge = formatRefundStatusBadge(refundStatusKey);
                        const canMarkRefunded =
                          isCancelled && refundAmt > 0 && (bk.refundStatus || 'Pending') === 'Pending';

                        let fareSubHtml = '';
                        if (isCancelled && hasRefundMeta) {
                          const returnColor = refundAmt > 0 ? 'var(--color-success)' : 'var(--color-danger)';
                          fareSubHtml = `<div class="text-xs" style="color:${returnColor};">
                            Return: ₹${refundAmt.toLocaleString('en-IN')} (${refundPct}%) · Fee: ₹${feeAmt.toLocaleString('en-IN')}
                          </div>`;
                        } else if (bk.paymentProvider) {
                          fareSubHtml = `<div class="text-xs text-muted">${escapeHtml(String(bk.paymentProvider).toUpperCase())} · ${escapeHtml(bk.paymentStatus || 'Paid')}</div>`;
                        }

                        let cancelledByHtml = '';
                        if (isCancelled && bk.cancelledBy) {
                          const who = bk.cancelledBy === 'admin' ? 'Admin' : 'Passenger';
                          const when = bk.cancelledAt ? ` · ${escapeHtml(formatDateTime(bk.cancelledAt))}` : '';
                          cancelledByHtml = `<span class="text-xs text-muted">by ${escapeHtml(who)}${when}</span>`;
                        }

                        let rowActionHtml = '<span class="text-xs text-muted">Released</span>';
                        if (!isCancelled) {
                          rowActionHtml = `<button type="button" class="btn btn--danger-outline btn--sm" data-cancel-bkg="${escapeHtml(bk.bookingId)}">Cancel &amp; Refund</button>`;
                        } else if (canMarkRefunded) {
                          rowActionHtml = `<button type="button" class="btn btn--primary btn--sm" data-mark-refunded="${escapeHtml(bk.bookingId)}">Mark Refunded</button>`;
                        }

                        return `
                        <tr>
                          <td class="mono font-semibold">${escapeHtml(bk.bookingId)}</td>
                          <td>
                            <div class="font-medium">${escapeHtml(bk.passengerName)}</div>
                            <div class="text-xs text-muted tabular">${escapeHtml(bk.passengerPhone || '')}</div>
                          </td>
                          <td>
                            <div class="mono font-medium">${escapeHtml(bk.busNumber)}</div>
                            <div class="text-xs text-muted">${escapeHtml(bk.boardingStop)} → ${escapeHtml(bk.dropStop)}</div>
                          </td>
                          <td>
                            <div class="tabular text-xs">${escapeHtml(bk.travelDate)} · ${escapeHtml(bk.departureTime || '08:00')}</div>
                            <div class="mono font-semibold">${escapeHtml(
                              (bk.seatNumbers || []).length
                                ? bk.seatNumbers.join(', ')
                                : `Walk-In QR (${bk.seatCount || 1} pax)`
                            )}</div>
                          </td>
                          <td class="tabular">
                            <div class="font-semibold">₹${escapeHtml(bk.totalFare ?? 0)}</div>
                            ${fareSubHtml}
                          </td>
                          <td>
                            <div class="stack-xs" style="gap:4px;">
                              <span class="badge ${isCancelled ? 'badge--danger' : 'badge--success'}">${escapeHtml(bk.status || 'Confirmed')}</span>
                              ${isCancelled ? `<span class="badge ${rBadge.cls}">${escapeHtml(rBadge.label)}</span>` : ''}
                              ${cancelledByHtml}
                            </div>
                          </td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--secondary btn--sm" data-edit-bkg="${escapeHtml(bk.bookingId)}">Edit Ticket</button>
                              ${rowActionHtml}
                            </div>
                          </td>
                        </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No online ticket bookings recorded yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#bkg-search')?.addEventListener('input', (e) => {
      query = e.target.value;
      draw();
      const inp = root.querySelector('#bkg-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(query.length, query.length);
      }
    });

    root.querySelectorAll('[data-bkg-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        statusFilter = btn.dataset.bkgFilter;
        draw();
      });
    });

    root.querySelectorAll('[data-edit-fare]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const busCode = normalizeBusNumber(btn.dataset.editFare);
        const busObj = (getState().buses || []).find(
          (x) => normalizeBusNumber(x.busNumber) === busCode
        );
        if (!busObj) return;
        const tc = busObj.ticketConfig || {};
        const currentBase = tc.baseFare ?? (busObj.type === 'Private' ? 420 : 45);
        const currentFull = tc.fullFare ?? computeSeatFare(busObj, busObj.origin, busObj.destination);

        openModal({
          title: `Edit Ticket Price & Details — ${busObj.displayCode || busObj.busNumber}`,
          bodyHtml: `
            <form id="edit-bus-fare-form" class="stack-md">
              <div class="form-grid">
                <div class="form-field">
                  <label for="ef-base-fare" class="form-label">Base / Minimum Fare (₹)<span class="form-label__req">*</span></label>
                  <input id="ef-base-fare" name="baseFare" type="number" min="1" max="50000" step="1" class="input tabular" value="${escapeHtml(currentBase)}" required />
                </div>
                <div class="form-field">
                  <label for="ef-full-fare" class="form-label">Full-Route Fare (₹)<span class="form-label__req">*</span></label>
                  <input id="ef-full-fare" name="fullFare" type="number" min="1" max="100000" step="1" class="input tabular" value="${escapeHtml(currentFull)}" required />
                </div>
                <div class="form-field form-field--full">
                  <label for="ef-seat-type" class="form-label">Seat / Coach Type</label>
                  <input id="ef-seat-type" name="seatType" class="input" maxlength="80" value="${escapeHtml(tc.seatType || '')}" placeholder="e.g. AC Seater (2x2), Semi-Sleeper, Ordinary Express" />
                </div>
                <div class="form-field form-field--full">
                  <label for="ef-woman-note" class="form-label">Woman / Reserved Seat Note</label>
                  <input id="ef-woman-note" name="womanSeatsNote" class="input" maxlength="160" value="${escapeHtml(tc.womanSeatsNote || '')}" placeholder="e.g. Rows 1–2 reserved for women passengers" />
                </div>
                <div class="form-field form-field--full">
                  <label for="ef-boarding" class="form-label">Boarding Point Instructions</label>
                  <input id="ef-boarding" name="boardingPoint" class="input" maxlength="160" value="${escapeHtml(tc.boardingPoint || '')}" placeholder="e.g. Platform 4 — arrive 15 minutes before departure" />
                </div>
                <div class="form-field form-field--full">
                  <label for="ef-notes" class="form-label">Fare &amp; Cancellation Details</label>
                  <textarea id="ef-notes" name="fareNotes" class="textarea" maxlength="240" placeholder="e.g. Cancellation allowed up to 2 hours before departure.">${escapeHtml(tc.fareNotes || '')}</textarea>
                </div>
              </div>
              <p id="ef-form-err" class="form-error" hidden></p>
            </form>
          `,
          footerButtons: [
            { label: 'Cancel', variant: 'btn--secondary' },
            {
              label: 'Save Price & Details',
              variant: 'btn--primary',
              onClick: async (backdrop) => {
                const form = backdrop.querySelector('#edit-bus-fare-form');
                const errEl = backdrop.querySelector('#ef-form-err');
                if (errEl) errEl.hidden = true;
                try {
                  await adminUpdateBusTicketConfig(busObj.busNumber, {
                    baseFare: form.baseFare.value,
                    fullFare: form.fullFare.value,
                    seatType: form.seatType.value,
                    womanSeatsNote: form.womanSeatsNote.value,
                    boardingPoint: form.boardingPoint.value,
                    fareNotes: form.fareNotes.value,
                  });
                  showToast({
                    title: 'Ticket price updated',
                    message: `${busObj.displayCode || busObj.busNumber} fare and ticket details are now live.`,
                    type: 'success',
                  });
                  draw();
                } catch (err) {
                  if (errEl) {
                    errEl.textContent = err?.message || 'Unable to update ticket price.';
                    errEl.hidden = false;
                  }
                  return false;
                }
              },
            },
          ],
        });
      });
    });

    root.querySelectorAll('[data-edit-bkg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bookingId = btn.dataset.editBkg;
        const bk = (getState().ticketBookings || []).find((x) => x.bookingId === bookingId);
        if (!bk) return;

        const isWomanSeat = Boolean(bk.seatAttributes?.isWomanSeat || bk.seatAttributes?.category?.includes('Woman'));

        openModal({
          title: `Edit Ticket & Seat Details (${bookingId})`,
          bodyHtml: `
            <form id="edit-bkg-form" class="stack-md">
              <div class="form-field">
                <label class="form-label">Passenger Name</label>
                <input id="edit-bkg-name" class="input" value="${escapeHtml(bk.passengerName || '')}" required />
              </div>
              <div class="form-field">
                <label class="form-label">Passenger Phone</label>
                <input id="edit-bkg-phone" class="input" value="${escapeHtml(bk.passengerPhone || '')}" required />
              </div>
              <div class="form-field">
                <label class="form-label">Total Ticket Fare (₹)</label>
                <input id="edit-bkg-fare" type="number" class="input tabular" value="${escapeHtml(bk.totalFare ?? 0)}" min="0" max="200000" required />
              </div>
              <div class="form-field" style="flex-direction:row; align-items:center; gap:8px;">
                <input id="edit-bkg-woman" type="checkbox" ${isWomanSeat ? 'checked' : ''} style="width:18px; height:18px;" />
                <label for="edit-bkg-woman" class="form-label" style="margin:0; cursor:pointer;">Mark as Woman Seat / Reserved Seat</label>
              </div>
            </form>
          `,
          footerButtons: [
            { label: 'Cancel', variant: 'btn--secondary', onClick: () => {} },
            {
              label: 'Save Changes',
              variant: 'btn--primary',
              onClick: async (modalEl) => {
                const nameInput = modalEl.querySelector('#edit-bkg-name');
                const phoneInput = modalEl.querySelector('#edit-bkg-phone');
                const fareInput = modalEl.querySelector('#edit-bkg-fare');
                const womanInput = modalEl.querySelector('#edit-bkg-woman');

                const passengerName = nameInput?.value.trim();
                const passengerPhone = phoneInput?.value.trim();
                const totalFare = Number(fareInput?.value);
                const isWoman = Boolean(womanInput?.checked);

                if (!passengerName || !passengerPhone) {
                  showToast({ title: 'Validation error', message: 'Passenger name and phone are required.', type: 'warning' });
                  return false;
                }

                try {
                  await adminUpdateTicketBooking(bookingId, {
                    passengerName,
                    passengerPhone,
                    totalFare,
                    seatAttributes: {
                      isWomanSeat: isWoman,
                      category: isWoman ? 'Woman / Reserved Seat' : 'General',
                      updatedByAdminAt: new Date().toISOString(),
                    },
                  });
                  showToast({ title: 'Ticket updated', message: `Successfully updated booking ${bookingId}.`, type: 'success' });
                  draw();
                  return true;
                } catch (err) {
                  showToast({ title: 'Update failed', message: err.message, type: 'danger' });
                  return false;
                }
              },
            },
          ],
        });
      });
    });

    root.querySelectorAll('[data-cancel-bkg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bookingId = btn.dataset.cancelBkg;
        const bk = (getState().ticketBookings || []).find((x) => x.bookingId === bookingId);
        if (!bk) return;

        const baseCalc = calculateCancellationRefund(bk);
        openModal({
          title: `Cancel Booking & Calculate Refund — ${bookingId}`,
          bodyHtml: `
            <div class="stack-md">
              <div class="ref-pair">
                <div>
                  <div class="ref-pair__label">Passenger &amp; Bus</div>
                  <div class="ref-pair__val">${escapeHtml(bk.passengerName || '—')} · ${escapeHtml(bk.busNumber)}</div>
                </div>
                <div>
                  <div class="ref-pair__label">Travel Date &amp; Seats</div>
                  <div class="ref-pair__val tabular">${escapeHtml(bk.travelDate)} ${escapeHtml(bk.departureTime || '08:00')} · ${escapeHtml(
                    (bk.seatNumbers || []).length
                      ? bk.seatNumbers.join(', ')
                      : `Walk-In QR (${bk.seatCount || 1} pax)`
                  )}</div>
                </div>
              </div>

              <div id="admin-refund-breakdown">${renderRefundBreakdownHtml(baseCalc)}</div>
              <div id="admin-refund-policy">${renderRefundPolicyTableHtml(baseCalc.tierId)}</div>

              <div class="stack-sm">
                <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                  <input id="admin-full-refund-toggle" type="checkbox" style="width:17px; height:17px;" />
                  <span class="text-sm font-medium">Override with 100% full refund (bus / operator cancellation)</span>
                </label>
                <label id="admin-mark-refunded-wrap" style="display:${baseCalc.refundAmount > 0 ? 'flex' : 'none'}; align-items:center; gap:8px; cursor:pointer;">
                  <input id="admin-mark-refunded-toggle" type="checkbox" style="width:17px; height:17px;" />
                  <span class="text-sm">Mark refund as already completed (Refunded)</span>
                </label>
              </div>

              <div class="form-field">
                <label for="admin-cancel-reason" class="form-label">Cancellation reason (optional)</label>
                <input id="admin-cancel-reason" class="input" maxlength="200" placeholder="e.g. Passenger request or trip cancelled" />
              </div>
              <p id="admin-cancel-err" class="form-error" hidden></p>
            </div>
          `,
          footerButtons: [
            { label: 'Keep Booking', variant: 'btn--secondary' },
            {
              label: 'Cancel Booking & Release Seats',
              variant: 'btn--danger',
              onClick: async (backdrop) => {
                const errEl = backdrop.querySelector('#admin-cancel-err');
                if (errEl) errEl.hidden = true;
                const fullRefundOverride = Boolean(
                  backdrop.querySelector('#admin-full-refund-toggle')?.checked
                );
                const markRefunded = Boolean(
                  backdrop.querySelector('#admin-mark-refunded-toggle')?.checked
                );
                const reason = backdrop.querySelector('#admin-cancel-reason')?.value?.trim() || '';

                try {
                  const { refund } = await adminCancelTicketBooking(bookingId, {
                    reason,
                    fullRefundOverride,
                    markRefunded,
                  });
                  showToast({
                    title: 'Booking cancelled & seats released',
                    message: `Refund to passenger: ₹${refund.refundAmount.toLocaleString('en-IN')} (${refund.refundPercent}%). Status: ${refund.refundStatus}.`,
                    type: 'warning',
                    duration: 6500,
                  });
                  draw();
                  return true;
                } catch (err) {
                  if (errEl) {
                    errEl.textContent = err?.message || 'Unable to cancel booking.';
                    errEl.hidden = false;
                  }
                  return false;
                }
              },
            },
          ],
          onMount: (backdrop) => {
            const overrideToggle = backdrop.querySelector('#admin-full-refund-toggle');
            const markWrap = backdrop.querySelector('#admin-mark-refunded-wrap');
            const breakdownHost = backdrop.querySelector('#admin-refund-breakdown');
            const policyHost = backdrop.querySelector('#admin-refund-policy');
            const syncPreview = () => {
              const calc = calculateCancellationRefund(bk, {
                forceFullRefund: Boolean(overrideToggle?.checked),
              });
              if (breakdownHost) breakdownHost.innerHTML = renderRefundBreakdownHtml(calc);
              if (policyHost) policyHost.innerHTML = renderRefundPolicyTableHtml(calc.tierId);
              if (markWrap) markWrap.style.display = calc.refundAmount > 0 ? 'flex' : 'none';
            };
            overrideToggle?.addEventListener('change', syncPreview);
          },
        });
      });
    });

    root.querySelectorAll('[data-mark-refunded]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bookingId = btn.dataset.markRefunded;
        const bk = (getState().ticketBookings || []).find((x) => x.bookingId === bookingId);
        if (!bk) return;
        const amt = Number(bk.refundAmount ?? 0);
        showConfirmModal({
          title: 'Mark Refund Completed',
          message: `Confirm that ₹${amt.toLocaleString('en-IN')} has been returned to ${bk.passengerName} for booking ${bookingId}?`,
          confirmLabel: 'Mark Refunded',
          variant: 'btn--primary',
          onConfirm: async () => {
            try {
              await adminMarkBookingRefunded(bookingId);
              showToast({
                title: 'Refund marked completed',
                message: `Booking ${bookingId} refund of ₹${amt.toLocaleString('en-IN')} is now marked Refunded.`,
                type: 'success',
              });
              draw();
            } catch (err) {
              showToast({ title: 'Update failed', message: err.message, type: 'danger' });
            }
          },
        });
      });
    });
  };

  draw();
}
