/**
 * Passenger My Tickets & Cancellation / Refund Calculator Page
 */
import {
  fetchMyGoogleBookings,
  fetchPassengerBookingById,
  passengerCancelTicketBooking,
  submitContactMessage,
} from '../../core/api.js';
import {
  calculateCancellationRefund,
  formatRefundStatusBadge,
  renderRefundBreakdownHtml,
  renderRefundPolicyTableHtml,
} from '../../core/cancellation.js';
import { APP_CONFIG } from '../../core/config.js';
import { auth, signInWithGoogle } from '../../core/firebase.js';
import { icons } from '../../core/icons.js';
import { addSavedBooking, getSavedBookings } from '../../core/store.js';
import { openModal, setButtonLoading, showToast } from '../../core/ui.js';
import { escapeHtml, formatDateTime, normalizeTicketKey } from '../../core/utils.js';
import { destroyMap, renderPassengerLayout } from './shared.js';

function mergeBookings(...lists) {
  const map = new Map();
  lists.forEach((list) => {
    (list || []).forEach((item) => {
      if (!item?.bookingId) return;
      const key = normalizeTicketKey(item.bookingId);
      const existing = map.get(key);
      if (!existing) {
        map.set(key, item);
        return;
      }
      // Prefer cancelled or fresher updatedAt record when merging local cache and Firestore.
      const existingCancelled = (existing.status || 'Confirmed') === 'Cancelled';
      const nextCancelled = (item.status || 'Confirmed') === 'Cancelled';
      if (nextCancelled && !existingCancelled) {
        map.set(key, item);
      } else if (existingCancelled && !nextCancelled) {
        map.set(key, existing);
      } else if (String(item.updatedAt || '') >= String(existing.updatedAt || '')) {
        map.set(key, item);
      }
    });
  });
  return Array.from(map.values()).sort((a, b) =>
    String(b.bookedAt || b.createdAt || '').localeCompare(String(a.bookedAt || a.createdAt || ''))
  );
}

export async function renderMyTicketsPage(root, _navigate) {
  destroyMap();

  let bookings = mergeBookings(getSavedBookings());
  let lookupError = '';
  let isLoadingList = false;

  const canDirectCancel = (bk) => {
    if (APP_CONFIG.MODE !== 'firebase') return true;
    return Boolean(auth.currentUser && bk?.ownerUid && bk.ownerUid === auth.currentUser.uid);
  };

  const openCancelModal = (bk) => {
    const calc = calculateCancellationRefund(bk);
    const directAllowed = canDirectCancel(bk);
    const isGuestBooking = APP_CONFIG.MODE === 'firebase' && !bk?.ownerUid;

    openModal({
      title: directAllowed
        ? `Cancel Ticket — ${bk.bookingId}`
        : `Request Ticket Cancellation — ${bk.bookingId}`,
      bodyHtml: `
        <div class="stack-md">
          <div class="ref-pair">
            <div>
              <div class="ref-pair__label">Bus &amp; Seat(s)</div>
              <div class="ref-pair__val">${escapeHtml(bk.busNumber)} · ${escapeHtml(
                (bk.seatNumbers || []).length
                  ? bk.seatNumbers.join(', ')
                  : `Walk-In QR (${bk.seatCount || 1} pax)`
              )}</div>
            </div>
            <div>
              <div class="ref-pair__label">Travel Date &amp; Departure</div>
              <div class="ref-pair__val tabular">${escapeHtml(bk.travelDate)} · ${escapeHtml(bk.departureTime || '08:00')}</div>
            </div>
          </div>

          ${renderRefundBreakdownHtml(calc)}

          <div>
            <p class="text-xs font-semibold" style="margin-bottom:6px; color:var(--color-navy);">Cancellation Refund Policy</p>
            ${renderRefundPolicyTableHtml(calc.tierId)}
          </div>

          ${
            !directAllowed
              ? `<div class="alert alert--warning text-xs">
                  ${icons.shield(16)}
                  <span>${
                    isGuestBooking
                      ? 'This ticket was booked without a Google account sign-in. Submit a cancellation request below and an administrator will cancel the ticket, release your seats, and process the eligible refund.'
                      : 'Sign in with the Google account used to book this ticket for instant self-service cancellation, or submit a cancellation request below.'
                  }</span>
                </div>`
              : ''
          }

          <div class="form-field">
            <label for="passenger-cancel-reason" class="form-label">Reason for cancellation (optional)</label>
            <textarea id="passenger-cancel-reason" class="textarea" maxlength="200" placeholder="e.g. Change of travel plan"></textarea>
          </div>
          ${
            !directAllowed && !bk.passengerEmail
              ? `<div class="form-field">
                  <label for="passenger-cancel-email" class="form-label">Your email for confirmation<span class="form-label__req">*</span></label>
                  <input id="passenger-cancel-email" type="email" class="input" maxlength="200" placeholder="you@example.com" required />
                </div>`
              : ''
          }
          <p id="passenger-cancel-err" class="form-error" hidden></p>
        </div>
      `,
      footerButtons: [
        { label: 'Keep Ticket', variant: 'btn--secondary' },
        {
          label: directAllowed
            ? calc.refundAmount > 0
              ? `Confirm Cancel (₹${calc.refundAmount.toLocaleString('en-IN')} Refund)`
              : 'Confirm Cancel (₹0 Refund)'
            : 'Submit Cancellation Request',
          variant: 'btn--danger',
          onClick: async (backdrop) => {
            const errEl = backdrop.querySelector('#passenger-cancel-err');
            if (errEl) errEl.hidden = true;
            const reason = backdrop.querySelector('#passenger-cancel-reason')?.value?.trim() || '';

            if (directAllowed) {
              try {
                const { booking, refund } = await passengerCancelTicketBooking(bk.bookingId, { reason });
                bookings = mergeBookings([booking], bookings);
                showToast({
                  title: 'Ticket cancelled',
                  message:
                    refund.refundAmount > 0
                      ? `${booking.bookingId} cancelled. Eligible refund: ₹${refund.refundAmount.toLocaleString('en-IN')} (${refund.refundPercent}%).`
                      : `${booking.bookingId} cancelled. No refund applies under the cancellation time policy.`,
                  type: refund.refundAmount > 0 ? 'success' : 'warning',
                  duration: 6500,
                });
                draw();
                return true;
              } catch (err) {
                if (errEl) {
                  errEl.textContent = err?.message || 'Unable to cancel ticket.';
                  errEl.hidden = false;
                }
                return false;
              }
            }

            // Guest / non-owner fallback: submit locked-in cancellation request to Admin queue.
            const contactEmail =
              (bk.passengerEmail || '').trim() ||
              backdrop.querySelector('#passenger-cancel-email')?.value?.trim() ||
              '';
            if (!contactEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
              if (errEl) {
                errEl.textContent = 'Enter a valid email address so we can confirm your cancellation and refund.';
                errEl.hidden = false;
              }
              return false;
            }

            try {
              const summary = [
                `Cancellation Request for Booking ID: ${bk.bookingId}`,
                `Bus: ${bk.busNumber} | Travel: ${bk.travelDate} ${bk.departureTime || ''}`,
                `Route: ${bk.boardingStop || '—'} -> ${bk.dropStop || '—'} | Seat(s): ${
                  (bk.seatNumbers || []).length
                    ? bk.seatNumbers.join(', ')
                    : `Walk-In QR (${bk.seatCount || 1} pax)`
                }`,
                `Passenger: ${bk.passengerName || '—'} (${bk.passengerPhone || '—'})`,
                `Requested At: ${new Date().toISOString()} (${calc.timeRemainingLabel})`,
                `Original Fare: ₹${calc.totalFare} | Policy: ${calc.tierLabel}`,
                `Cancellation Fee (${calc.feePercent}%): ₹${calc.cancellationFee}`,
                `Estimated Money Returned: ₹${calc.refundAmount} (${calc.refundPercent}%)`,
                reason ? `Passenger Reason: ${reason}` : '',
              ]
                .filter(Boolean)
                .join('\n');

              await submitContactMessage({
                name: bk.passengerName || 'Passenger',
                email: contactEmail,
                topic: `Ticket Cancellation Request — ${bk.bookingId}`,
                message: summary,
              });

              showToast({
                title: 'Cancellation request sent',
                message: `Admin received your request for ${bk.bookingId}. Estimated refund: ₹${calc.refundAmount.toLocaleString('en-IN')} (${calc.refundPercent}%).`,
                type: 'success',
                duration: 6500,
              });
              return true;
            } catch (err) {
              if (errEl) {
                errEl.textContent = err?.message || 'Unable to submit cancellation request.';
                errEl.hidden = false;
              }
              return false;
            }
          },
        },
      ],
    });
  };

  const renderBookingCard = (bk) => {
    const isCancelled = (bk.status || 'Confirmed') === 'Cancelled';
    const seatList =
      Array.isArray(bk.seatNumbers) && bk.seatNumbers.length
        ? bk.seatNumbers.join(', ')
        : `Walk-In QR (${bk.seatCount || 1} pax)`;

    if (isCancelled) {
      const refundedAmt = Number(bk.refundAmount ?? 0);
      const refundPct = Number(bk.refundPercent ?? 0);
      const feeAmt = Number(bk.cancellationFee ?? 0);
      const rBadge = formatRefundStatusBadge(bk.refundStatus || (refundedAmt > 0 ? 'Pending' : 'No Refund'));
      const byLabel = bk.cancelledBy === 'admin' ? 'Administrator' : 'Passenger';

      return `
        <article class="card stack-sm" style="border-color:#f1c6c6; background:#fffafa;">
          <div class="row-between" style="flex-wrap:wrap; gap:8px;">
            <div class="row-wrap">
              <span class="mono font-semibold" style="font-size:var(--text-base);">${escapeHtml(bk.bookingId)}</span>
              <span class="badge badge--danger">Cancelled</span>
              <span class="badge ${rBadge.cls}">${escapeHtml(rBadge.label)}</span>
            </div>
            <span class="text-xs text-muted tabular">Cancelled by ${escapeHtml(byLabel)}${bk.cancelledAt ? ` · ${escapeHtml(formatDateTime(bk.cancelledAt))}` : ''}</span>
          </div>

          <div class="kv-list text-sm">
            <div><div class="kv-item__label">Bus &amp; Seats</div><div class="kv-item__value mono">${escapeHtml(bk.busNumber)} · ${escapeHtml(seatList)}</div></div>
            <div><div class="kv-item__label">Travel Date &amp; Time</div><div class="kv-item__value tabular">${escapeHtml(bk.travelDate)} · ${escapeHtml(bk.departureTime || '08:00')}</div></div>
            <div><div class="kv-item__label">Journey</div><div class="kv-item__value">${escapeHtml(bk.boardingStop || '—')} → ${escapeHtml(bk.dropStop || '—')}</div></div>
            <div><div class="kv-item__label">Original Fare</div><div class="kv-item__value tabular">₹${Number(bk.totalFare || 0).toLocaleString('en-IN')}</div></div>
            <div><div class="kv-item__label">Cancellation Fee</div><div class="kv-item__value tabular">−₹${feeAmt.toLocaleString('en-IN')}</div></div>
            <div>
              <div class="kv-item__label">Money Returned</div>
              <div class="kv-item__value tabular font-semibold" style="color:${refundedAmt > 0 ? 'var(--color-success)' : 'var(--color-danger)'};">
                ₹${refundedAmt.toLocaleString('en-IN')} (${refundPct}%)
              </div>
            </div>
          </div>

          ${
            bk.refundTier || bk.cancellationReason
              ? `<p class="text-xs text-muted">${escapeHtml([bk.refundTier, bk.cancellationReason].filter(Boolean).join(' · '))}</p>`
              : ''
          }
        </article>
      `;
    }

    const calc = calculateCancellationRefund(bk);
    const directAllowed = canDirectCancel(bk);

    return `
      <article class="card stack-sm">
        <div class="row-between" style="flex-wrap:wrap; gap:8px;">
          <div class="row-wrap">
            <span class="mono font-semibold" style="font-size:var(--text-base);">${escapeHtml(bk.bookingId)}</span>
            <span class="badge badge--success">Confirmed</span>
            <span class="badge ${bk.busType === 'Private' ? 'badge--private' : 'badge--govt'}">${escapeHtml(bk.busType || 'Government')}</span>
          </div>
          <span class="text-xs text-muted tabular">${escapeHtml(bk.travelDate)} · ${escapeHtml(bk.departureTime || '08:00')}</span>
        </div>

        <div class="kv-list text-sm">
          <div><div class="kv-item__label">Bus &amp; Seats</div><div class="kv-item__value mono">${escapeHtml(bk.busNumber)} · ${escapeHtml(seatList)}</div></div>
          <div><div class="kv-item__label">Passenger</div><div class="kv-item__value">${escapeHtml(bk.passengerName || '—')}</div></div>
          <div><div class="kv-item__label">Journey</div><div class="kv-item__value">${escapeHtml(bk.boardingStop || '—')} → ${escapeHtml(bk.dropStop || '—')}</div></div>
          <div><div class="kv-item__label">Fare Paid</div><div class="kv-item__value tabular font-semibold">₹${Number(bk.totalFare || 0).toLocaleString('en-IN')}</div></div>
        </div>

        ${renderRefundBreakdownHtml(calc, { compact: true })}

        <div class="row-wrap" style="justify-content:space-between; align-items:center;">
          <a href="#/bus/${encodeURIComponent(bk.busNumber)}" class="btn btn--secondary btn--sm">
            ${icons.mapPin(14)}<span>Track Bus</span>
          </a>
          <button type="button" class="btn btn--danger-outline btn--sm" data-cancel-ticket="${escapeHtml(bk.bookingId)}">
            ${icons.xCircle(14)}<span>${directAllowed ? 'Cancel Ticket' : 'Cancel / Request Refund'}</span>
          </button>
        </div>
      </article>
    `;
  };

  const draw = () => {
    const signedInEmail = auth.currentUser?.email || '';

    root.innerHTML = renderPassengerLayout({
      activeTab: 'tickets',
      showBottomNav: false,
      contentHtml: `
        <div class="stack-md" style="max-width:820px; margin:0 auto;">
          <div class="row-between" style="flex-wrap:wrap; gap:10px;">
            <div>
              <h1 style="font-size:var(--text-xl); color:var(--color-navy);">My Tickets &amp; Cancellation</h1>
              <p class="text-sm text-muted mt-1">
                Check your exact refund amount based on time remaining before departure and cancel confirmed tickets.
              </p>
            </div>
            <div class="row-wrap">
              ${
                APP_CONFIG.MODE === 'firebase' && !auth.currentUser
                  ? `<button type="button" id="tickets-google-signin" class="btn btn--secondary btn--sm">
                      ${icons.user(14)}<span>Sign in with Google</span>
                    </button>`
                  : signedInEmail
                    ? `<span class="badge badge--neutral">${icons.checkCircle(12)}<span>${escapeHtml(signedInEmail)}</span></span>`
                    : ''
              }
              <a href="#/book" class="btn btn--primary btn--sm">${icons.ticket(14)}<span>Book Ticket</span></a>
            </div>
          </div>

          <section class="card stack-sm" aria-label="Find ticket by booking ID">
            <form id="ticket-lookup-form" class="stack-sm" novalidate>
              <label for="ticket-lookup-input" class="form-label">Find a ticket by Booking / Ticket ID</label>
              <div class="p-lookup-input-row">
                <input id="ticket-lookup-input" name="bookingId" class="input mono" placeholder="e.g. TKT-BK-261231-A1B2" autocomplete="off" />
                <button type="submit" id="ticket-lookup-btn" class="btn btn--primary">Check Refund</button>
              </div>
              ${lookupError ? `<p class="form-error" role="alert">${escapeHtml(lookupError)}</p>` : ''}
            </form>
          </section>

          <section class="card stack-sm" aria-label="Cancellation refund policy">
            <div class="row-between" style="flex-wrap:wrap;">
              <h2 class="card__title">Cancellation Refund Policy</h2>
              <span class="text-xs text-muted">Calculated automatically from departure time</span>
            </div>
            ${renderRefundPolicyTableHtml()}
          </section>

          <section class="stack-sm" aria-label="Your bookings">
            <div class="row-between" style="flex-wrap:wrap;">
              <h2 style="font-size:var(--text-base); color:var(--color-navy);">Your Bookings (${bookings.length})</h2>
              ${isLoadingList ? '<span class="text-xs text-muted">Refreshing from database...</span>' : ''}
            </div>
            ${
              bookings.length
                ? bookings.map(renderBookingCard).join('')
                : `<div class="card empty-state">
                    <span class="empty-state__icon">${icons.ticket(20)}</span>
                    <p class="empty-state__title">No saved tickets on this device</p>
                    <p class="empty-state__desc">Enter your Booking ID above to check your refund amount or cancel a ticket, or book a new seat.</p>
                    <a href="#/book" class="btn btn--primary">Book a Ticket</a>
                  </div>`
            }
          </section>
        </div>
      `,
    });

    root.querySelector('#tickets-google-signin')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      setButtonLoading(btn, true, 'Signing in...');
      try {
        await signInWithGoogle();
        showToast({ title: 'Signed in', message: 'Loading your linked ticket bookings.', type: 'success' });
        await refreshBookings();
      } catch (err) {
        showToast({ title: 'Sign-in cancelled', message: err?.message || 'Unable to sign in.', type: 'warning' });
      } finally {
        setButtonLoading(btn, false);
      }
    });

    root.querySelector('#ticket-lookup-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      lookupError = '';
      const rawId = e.currentTarget.bookingId.value.trim();
      const btn = root.querySelector('#ticket-lookup-btn');
      if (!rawId) {
        lookupError = 'Please enter your Ticket or Booking ID.';
        draw();
        return;
      }
      setButtonLoading(btn, true, 'Checking...');
      try {
        const bk = await fetchPassengerBookingById(rawId);
        addSavedBooking(bk);
        bookings = mergeBookings([bk], bookings);
        showToast({
          title: 'Ticket loaded',
          message: `Showing refund preview for ${bk.bookingId}.`,
          type: 'success',
        });
        draw();
      } catch (err) {
        lookupError = err?.message || `No booking found matching "${rawId}".`;
        setButtonLoading(btn, false);
        draw();
      }
    });

    root.querySelectorAll('[data-cancel-ticket]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.cancelTicket;
        const bk = bookings.find((b) => normalizeTicketKey(b.bookingId) === normalizeTicketKey(id));
        if (bk) openCancelModal(bk);
      });
    });
  };

  const refreshBookings = async () => {
    isLoadingList = true;
    draw();
    try {
      const remoteMine = await fetchMyGoogleBookings();
      const saved = getSavedBookings();
      const refreshedSaved = [];
      for (const item of saved.slice(0, 6)) {
        if (!item?.bookingId) continue;
        try {
          const fresh = await fetchPassengerBookingById(item.bookingId);
          addSavedBooking(fresh);
          refreshedSaved.push(fresh);
        } catch {
          refreshedSaved.push(item);
        }
      }
      bookings = mergeBookings(remoteMine, refreshedSaved, saved);
    } finally {
      isLoadingList = false;
      draw();
    }
  };

  draw();
  if (APP_CONFIG.MODE === 'firebase' && (auth.currentUser || getSavedBookings().length > 0)) {
    refreshBookings();
  }
}
