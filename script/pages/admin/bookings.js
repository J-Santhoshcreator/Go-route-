/**
 * Admin Ticket Bookings & Seat Release Page
 */
import {
  adminCancelTicketBooking,
  adminUpdateBusTicketConfig,
  adminUpdateTicketBooking,
  computeSeatFare,
} from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml, normalizeBusNumber } from '../../core/utils.js';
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
                      .map(
                        (bk) => `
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
                            <div class="tabular text-xs">${escapeHtml(bk.travelDate)}</div>
                            <div class="mono font-semibold">${escapeHtml((bk.seatNumbers || []).join(', '))}</div>
                          </td>
                          <td class="tabular">
                            <div class="font-semibold">₹${escapeHtml(bk.totalFare ?? 0)}</div>
                            ${
                              bk.paymentProvider
                                ? `<div class="text-xs text-muted">${escapeHtml(String(bk.paymentProvider).toUpperCase())} · ${escapeHtml(bk.paymentStatus || 'Paid')}</div>`
                                : ''
                            }
                          </td>
                          <td><span class="badge ${bk.status === 'Cancelled' ? 'badge--danger' : 'badge--success'}">${escapeHtml(bk.status || 'Confirmed')}</span></td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--secondary btn--sm" data-edit-bkg="${escapeHtml(bk.bookingId)}">Edit Ticket</button>
                              ${
                                (bk.status || 'Confirmed') !== 'Cancelled'
                                  ? `<button type="button" class="btn btn--danger-outline btn--sm" data-cancel-bkg="${escapeHtml(bk.bookingId)}">Cancel &amp; Release</button>`
                                  : '<span class="text-xs text-muted">Released</span>'
                              }
                            </div>
                          </td>
                        </tr>`
                      )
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
        showConfirmModal({
          title: 'Cancel Booking & Release Seats',
          message: `Cancel booking ${bookingId} for ${bk.passengerName} and release seat(s) ${(bk.seatNumbers || []).join(', ')} on ${bk.busNumber}?`,
          confirmLabel: 'Cancel & Release',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminCancelTicketBooking(bookingId);
              showToast({
                title: 'Booking cancelled',
                message: `Released seat(s) ${(bk.seatNumbers || []).join(', ')} for re-booking.`,
                type: 'warning',
              });
              draw();
            } catch (err) {
              showToast({ title: 'Cancel failed', message: err.message, type: 'danger' });
            }
          },
        });
      });
    });
  };

  draw();
}
