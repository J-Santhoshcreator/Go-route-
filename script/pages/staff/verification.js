/**
 * Staff Passenger Verification Page (Government Ticket Feed + Private Bookings + Online Seats)
 */
import {
  getBusDetailsSync,
  staffAddPrivateBooking,
  staffIssueGovtTicket,
} from '../../core/api.js';
import { getState } from '../../core/store.js';
import { setButtonLoading, showToast } from '../../core/ui.js';
import { escapeHtml, normalizeBusNumber } from '../../core/utils.js';
import { renderStaffShell, wireLogout } from './shared.js';

export function renderVerificationSection(root, session, navigate) {
  const assignedBusNumber = normalizeBusNumber(session.assignedBusNumber);
  const assignedBus = assignedBusNumber ? getBusDetailsSync(assignedBusNumber) : null;
  let activeMode = assignedBus?.type === 'Private' ? 'private' : 'govt';

  const draw = () => {
    const s = getState();
    const matchesAssignedBus = (busNum) =>
      Boolean(assignedBusNumber) && normalizeBusNumber(busNum) === assignedBusNumber;

    const govtBuses = s.buses.filter(
      (b) => b.type === 'Government' && matchesAssignedBus(b.busNumber)
    );
    const privateBuses = s.buses.filter(
      (b) => b.type === 'Private' && matchesAssignedBus(b.busNumber)
    );
    const tickets = (s.govtTicketFeed || []).filter((t) => matchesAssignedBus(t.busNumber));
    const bookings = (s.privateBookings || []).filter((b) => matchesAssignedBus(b.busNumber));
    const onlineBookings = (s.ticketBookings || []).filter((bk) => matchesAssignedBus(bk.busNumber));

    const busLabel = assignedBus ? `${assignedBus.displayCode || assignedBus.busNumber}` : 'Unassigned';

    const matchingRequestStatus = (busNum, refId) => {
      const match = (s.extraTimeRequests || []).find(
        (r) =>
          normalizeBusNumber(r.busNumber) === normalizeBusNumber(busNum) &&
          String(r.passengerRef || '').trim().toUpperCase() === String(refId || '').trim().toUpperCase()
      );
      return match ? `${match.verificationStatus} (${match.status})` : 'No request yet';
    };

    root.innerHTML = renderStaffShell(
      'verification',
      session,
      `
        <div class="s-page-head">
          <div>
            <h1 class="s-page-title">Passenger Verification · <span class="mono">${escapeHtml(busLabel)}</span></h1>
            <p class="s-page-sub">
              ${
                assignedBusNumber
                  ? `Showing ticket-machine records and passenger verification lists for your assigned bus (${escapeHtml(busLabel)}) only.`
                  : 'No bus is currently assigned to your staff profile. Records appear here once an administrator assigns a bus.'
              }
            </p>
          </div>
          <div class="segmented" role="tablist" aria-label="Verification source">
            <button type="button" class="segmented__btn ${activeMode === 'govt' ? 'is-active' : ''}" data-ver-tab="govt">Government Ticket Feed</button>
            <button type="button" class="segmented__btn ${activeMode === 'private' ? 'is-active' : ''}" data-ver-tab="private">Private Passenger List</button>
            <button type="button" class="segmented__btn ${activeMode === 'online' ? 'is-active' : ''}" data-ver-tab="online">Online Seat Bookings</button>
          </div>
        </div>

        ${
          activeMode === 'govt'
            ? `<div class="s-inbox-grid">
                <section class="card stack-md">
                  <div class="card__header" style="margin-bottom:0;">
                    <h2 class="card__title">Ticket Machine Records (${escapeHtml(busLabel)})</h2>
                    <span class="badge badge--govt">${tickets.length} issued</span>
                  </div>
                  <div class="table-wrap">
                    <table class="table">
                      <thead>
                        <tr>
                          <th>Ticket ID</th>
                          <th>Passenger Name</th>
                          <th>Bus</th>
                          <th>Request Match</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${
                          tickets.length
                            ? tickets
                                .map(
                                  (t) => `
                                  <tr>
                                    <td class="mono font-semibold">${escapeHtml(t.ticketId)}</td>
                                    <td>${escapeHtml(t.passengerName)}</td>
                                    <td class="mono">${escapeHtml(t.busNumber)}</td>
                                    <td class="text-xs text-muted">${escapeHtml(matchingRequestStatus(t.busNumber, t.ticketId))}</td>
                                  </tr>`
                                )
                                .join('')
                            : `<tr><td colspan="4" style="text-align:center; padding:24px; color:var(--color-text-secondary);">${
                                assignedBusNumber
                                  ? `No ticket-machine records received yet for ${escapeHtml(busLabel)}.`
                                  : 'Assign a bus to view ticket-machine records.'
                              }</td></tr>`
                        }
                      </tbody>
                    </table>
                  </div>
                </section>

                <form id="issue-ticket-form" class="card stack-md" novalidate>
                  <div class="card__header" style="margin-bottom:0;">
                    <h2 class="card__title">Issue Ticket (Conductor Machine)</h2>
                  </div>
                  <p class="text-xs text-muted">
                    Records a ticket issued by the conductor's ticket machine for your assigned bus and automatically verifies matching passenger requests.
                  </p>
                  <div class="form-field">
                    <label for="tk-bus" class="form-label">Assigned Government Bus</label>
                    <select id="tk-bus" name="busNumber" class="select" required>
                      ${
                        govtBuses.length
                          ? govtBuses.map((b) => `<option value="${escapeHtml(b.busNumber)}" selected>${escapeHtml(b.displayCode || b.busNumber)} — ${escapeHtml(b.origin)}</option>`).join('')
                          : `<option value="">${assignedBusNumber ? 'Assigned bus is not a Government bus' : 'No bus assigned'}</option>`
                      }
                    </select>
                  </div>
                  <div class="form-field">
                    <label for="tk-id" class="form-label">Ticket ID</label>
                    <input id="tk-id" name="ticketId" class="input mono" required placeholder="e.g. TKT-4021-701" />
                  </div>
                  <div class="form-field">
                    <label for="tk-name" class="form-label">Passenger Name</label>
                    <input id="tk-name" name="passengerName" class="input" required placeholder="Passenger full name" />
                  </div>
                  <p id="tk-err" class="form-error" hidden></p>
                  <button type="submit" id="tk-submit-btn" class="btn btn--primary" ${govtBuses.length ? '' : 'disabled'}>Record Issued Ticket</button>
                </form>
              </div>`
            : activeMode === 'private'
              ? `<div class="s-inbox-grid">
                  <section class="card stack-md">
                    <div class="card__header" style="margin-bottom:0;">
                      <h2 class="card__title">Private Bus Passenger List (${escapeHtml(busLabel)})</h2>
                      <span class="badge badge--private">${bookings.length} booked</span>
                    </div>
                    <div class="table-wrap">
                      <table class="table">
                        <thead>
                          <tr>
                            <th>Booking Ref</th>
                            <th>Passenger Name</th>
                            <th>Bus</th>
                            <th>Request Match</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${
                            bookings.length
                              ? bookings
                                  .map(
                                    (b) => `
                                    <tr>
                                      <td class="mono font-semibold">${escapeHtml(b.referenceId)}</td>
                                      <td>${escapeHtml(b.passengerName)}</td>
                                      <td class="mono">${escapeHtml(b.busNumber)}</td>
                                      <td class="text-xs text-muted">${escapeHtml(matchingRequestStatus(b.busNumber, b.referenceId))}</td>
                                    </tr>`
                                  )
                                  .join('')
                              : `<tr><td colspan="4" style="text-align:center; padding:24px; color:var(--color-text-secondary);">${
                                  assignedBusNumber
                                    ? `No private passenger bookings listed yet for ${escapeHtml(busLabel)}.`
                                    : 'Assign a bus to view private passenger bookings.'
                                }</td></tr>`
                          }
                        </tbody>
                      </table>
                    </div>
                  </section>

                  <form id="add-booking-form" class="card stack-md" novalidate>
                    <div class="card__header" style="margin-bottom:0;">
                      <h2 class="card__title">Add Booking Record</h2>
                    </div>
                    <p class="text-xs text-muted">
                      Add a confirmed booking reference for your assigned private bus to verify passengers automatically when they submit requests.
                    </p>
                    <div class="form-field">
                      <label for="bk-bus" class="form-label">Assigned Private Bus</label>
                      <select id="bk-bus" name="busNumber" class="select" required>
                        ${
                          privateBuses.length
                            ? privateBuses.map((b) => `<option value="${escapeHtml(b.busNumber)}" selected>${escapeHtml(b.displayCode || b.busNumber)} — ${escapeHtml(b.origin)}</option>`).join('')
                            : `<option value="">${assignedBusNumber ? 'Assigned bus is not a Private bus' : 'No bus assigned'}</option>`
                        }
                      </select>
                    </div>
                    <div class="form-field">
                      <label for="bk-ref" class="form-label">Booking Reference ID</label>
                      <input id="bk-ref" name="referenceId" class="input mono" required placeholder="e.g. BKG-8842-310" />
                    </div>
                    <div class="form-field">
                      <label for="bk-name" class="form-label">Passenger Name</label>
                      <input id="bk-name" name="passengerName" class="input" required placeholder="Passenger full name" />
                    </div>
                    <p id="bk-err" class="form-error" hidden></p>
                    <button type="submit" id="bk-submit-btn" class="btn btn--primary" ${privateBuses.length ? '' : 'disabled'}>Add to Passenger List</button>
                  </form>
                </div>`
              : `<section class="card stack-md">
                  <div class="card__header" style="margin-bottom:0;">
                    <h2 class="card__title">Online Seat Bookings (${escapeHtml(busLabel)})</h2>
                    <span class="badge badge--success tabular">${onlineBookings.length} total</span>
                  </div>
                  <div class="table-wrap">
                    <table class="table">
                      <thead>
                        <tr>
                          <th>Booking Ref</th>
                          <th>Passenger</th>
                          <th>Bus &amp; Date</th>
                          <th>Locked Seat(s)</th>
                          <th>Status</th>
                          <th>Request Match</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${
                          onlineBookings.length
                            ? onlineBookings
                                .map(
                                  (bk) => `
                                  <tr>
                                    <td class="mono font-semibold">${escapeHtml(bk.bookingId)}</td>
                                    <td>
                                      <div class="font-medium">${escapeHtml(bk.passengerName)}</div>
                                      <div class="text-xs text-muted tabular">${escapeHtml(bk.passengerPhone || '')}</div>
                                    </td>
                                    <td>
                                      <div class="mono">${escapeHtml(bk.busNumber)}</div>
                                      <div class="text-xs text-muted tabular">${escapeHtml(bk.travelDate)}</div>
                                    </td>
                                    <td class="mono font-semibold">${escapeHtml((bk.seatNumbers || []).join(', '))}</td>
                                    <td>
                                      <span class="badge ${bk.status === 'Cancelled' ? 'badge--danger' : 'badge--success'}">${escapeHtml(bk.status || 'Confirmed')}</span>
                                      ${
                                        bk.paymentProvider
                                          ? `<div class="text-xs text-muted mt-1">${escapeHtml(String(bk.paymentProvider).toUpperCase())} · ${escapeHtml(bk.paymentStatus || 'Paid')}</div>`
                                          : ''
                                      }
                                    </td>
                                    <td class="text-xs text-muted">${escapeHtml(matchingRequestStatus(bk.busNumber, bk.bookingId))}</td>
                                  </tr>`
                                )
                                .join('')
                            : `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--color-text-secondary);">${
                                assignedBusNumber
                                  ? `No online seat bookings recorded yet for ${escapeHtml(busLabel)}.`
                                  : 'Assign a bus to view online seat bookings.'
                              }</td></tr>`
                        }
                      </tbody>
                    </table>
                  </div>
                </section>`
        }
      `
    );

    wireLogout(root, navigate);

    root.querySelectorAll('[data-ver-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeMode = btn.dataset.verTab;
        draw();
      });
    });

    const ticketForm = root.querySelector('#issue-ticket-form');
    if (ticketForm) {
      ticketForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = root.querySelector('#tk-err');
        const submitBtn = root.querySelector('#tk-submit-btn');
        errEl.hidden = true;
        setButtonLoading(submitBtn, true, 'Recording...');
        try {
          const res = await staffIssueGovtTicket({
            busNumber: ticketForm.busNumber.value,
            ticketId: ticketForm.ticketId.value,
            passengerName: ticketForm.passengerName.value,
          });
          showToast({
            title: 'Ticket synced to staff feed',
            message: res.verifiedCount
              ? `${res.ticketId} recorded and auto-verified ${res.verifiedCount} pending request(s).`
              : `${res.ticketId} is now visible on the staff verification page.`,
            type: 'success',
          });
          draw();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
          setButtonLoading(submitBtn, false);
        }
      });
    }

    const bookingForm = root.querySelector('#add-booking-form');
    if (bookingForm) {
      bookingForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = root.querySelector('#bk-err');
        const submitBtn = root.querySelector('#bk-submit-btn');
        errEl.hidden = true;
        setButtonLoading(submitBtn, true, 'Adding...');
        try {
          const res = await staffAddPrivateBooking({
            busNumber: bookingForm.busNumber.value,
            referenceId: bookingForm.referenceId.value,
            passengerName: bookingForm.passengerName.value,
          });
          showToast({
            title: 'Booking added',
            message: res.verifiedCount
              ? `${res.referenceId} added and auto-verified ${res.verifiedCount} request(s).`
              : `${res.referenceId} added to private passenger list.`,
            type: 'success',
          });
          draw();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
          setButtonLoading(submitBtn, false);
        }
      });
    }
  };

  draw();
}
