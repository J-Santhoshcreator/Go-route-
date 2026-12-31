/**
 * Passenger Request Status & Notifications Page
 */
import { fetchRequestStatus, getBusDetailsSync } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import {
  addTrackedRequestId,
  getOrCreateDeviceId,
  getState,
  getTrackedRequestIds,
} from '../../core/store.js';
import { showToast } from '../../core/ui.js';
import {
  escapeHtml,
  formatDateTime,
  normalizeBusNumber,
  statusBadgeClass,
} from '../../core/utils.js';
import {
  addManualLookupId,
  destroyMap,
  getManualLookupIds,
  isOwnedByCurrentDevice,
  renderBusNotFound,
  renderPassengerLayout,
} from './shared.js';

export function renderRequestStatusPage(root, busNumber) {
  destroyMap();
  const bus = getBusDetailsSync(busNumber);
  if (!bus) {
    renderBusNotFound(root, busNumber);
    return;
  }

  let lookupError = '';

  const draw = () => {
    const s = getState();
    const deviceId = getOrCreateDeviceId();
    const trackedIds = getTrackedRequestIds();
    const manualIds = getManualLookupIds();
    const requests = s.extraTimeRequests.filter(
      (r) =>
        (isOwnedByCurrentDevice(r, deviceId, trackedIds) || manualIds.includes(r.requestId)) &&
        normalizeBusNumber(r.busNumber) === normalizeBusNumber(bus.busNumber)
    );

    root.innerHTML = renderPassengerLayout({
      activeTab: 'requests',
      busNumber: bus.busNumber,
      showBottomNav: true,
      contentHtml: `
        <div class="stack-md" style="max-width:780px; margin:0 auto;">
          <div class="row-between" style="flex-wrap:wrap;">
            <div>
              <h1 style="font-size:var(--text-xl); color:var(--color-navy);">Your Request Status &amp; Updates</h1>
              <p class="text-sm text-muted mt-1">
                Only your own requests for ${escapeHtml(bus.displayCode || bus.busNumber)} are shown here for passenger privacy.
              </p>
            </div>
            <a href="#/bus/${encodeURIComponent(bus.busNumber)}/extra-time" class="btn btn--primary btn--sm">
              ${icons.plus(15)}
              <span>New Request</span>
            </a>
          </div>

          <form id="req-ref-lookup-form" class="card card--compact stack-sm" novalidate>
            <label for="req-ref-lookup-input" class="form-label">Check a specific request by Request Reference ID</label>
            <div class="p-lookup-input-row">
              <input id="req-ref-lookup-input" name="requestId" class="input mono" placeholder="e.g. REQ-261224-A14B" autocomplete="off" />
              <button type="submit" class="btn btn--secondary">Track Request</button>
            </div>
            ${lookupError ? `<p class="form-error" role="alert">${escapeHtml(lookupError)}</p>` : ''}
          </form>

          ${
            requests.length
              ? requests
                  .map((req) => {
                    const decisionBanner =
                      req.status === 'Approved'
                        ? `<div class="alert alert--success">${icons.checkCircle(17)}<span>Your extra-time request has been approved by the bus staff.</span></div>`
                        : req.status === 'Declined'
                          ? `<div class="alert alert--danger">${icons.xCircle(17)}<span>Your extra-time request has been declined. Please follow the bus staff's instructions.</span></div>`
                          : '';
                    return `
                      <article class="card stack-sm">
                        <div class="row-between" style="flex-wrap:wrap;">
                          <div>
                            <strong style="font-size:var(--text-base);">${escapeHtml(req.passengerName)}</strong>
                            <span class="text-xs text-muted"> · +${escapeHtml(req.minutesRequested)} min requested</span>
                          </div>
                          <span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span>
                        </div>

                        ${decisionBanner}

                        <div class="ref-pair">
                          <div>
                            <div class="ref-pair__label">Request Reference ID</div>
                            <div class="ref-pair__val">${escapeHtml(req.requestId)}</div>
                          </div>
                          <div>
                            <div class="ref-pair__label">Passenger / Ticket Reference ID</div>
                            <div class="ref-pair__val">${escapeHtml(req.passengerRef)}</div>
                          </div>
                        </div>

                        <div class="kv-list text-sm">
                          <div>
                            <div class="kv-item__label">Reason</div>
                            <div class="kv-item__value">${escapeHtml(req.reason)}</div>
                          </div>
                          <div>
                            <div class="kv-item__label">Verification Status</div>
                            <div class="kv-item__value">
                              <span class="badge ${statusBadgeClass(req.verificationStatus)}">${escapeHtml(req.verificationStatus || 'Pending')}</span>
                            </div>
                          </div>
                          <div>
                            <div class="kv-item__label">Decision Time</div>
                            <div class="kv-item__value tabular">${escapeHtml(req.decidedAt ? formatDateTime(req.decidedAt) : 'Awaiting staff review')}</div>
                          </div>
                          ${
                            req.staffNote
                              ? `<div>
                                  <div class="kv-item__label">Staff Response</div>
                                  <div class="kv-item__value">${escapeHtml(req.staffNote)}</div>
                                </div>`
                              : ''
                          }
                        </div>

                        <div class="status-timeline" aria-label="Request status history">
                          ${(req.history || [{ status: req.status, time: req.submittedAt, note: 'Request recorded.' }])
                            .map(
                              (h) => `
                              <div class="status-step ${h.status === 'Approved' || h.status === 'Handled' ? 'is-done' : h.status === 'Declined' ? 'is-declined' : 'is-active'}">
                                <span class="status-step__dot" aria-hidden="true"></span>
                                <div>
                                  <strong>${escapeHtml(h.status)}</strong>
                                  <span class="text-muted tabular"> · ${escapeHtml(formatDateTime(h.time))}</span>
                                  <div class="text-muted">${escapeHtml(h.note)}</div>
                                </div>
                              </div>`
                            )
                            .join('')}
                        </div>
                      </article>
                    `;
                  })
                  .join('')
              : `<div class="card empty-state">
                  <span class="empty-state__icon">${icons.clock(20)}</span>
                  <p class="empty-state__title">No requests from this device yet</p>
                  <p class="empty-state__desc">For privacy, only requests you submit on this device or look up using your Request Reference ID appear here.</p>
                  <a href="#/bus/${encodeURIComponent(bus.busNumber)}/extra-time" class="btn btn--primary">Request Extra Time</a>
                </div>`
          }
        </div>
      `,
    });

    root.querySelector('#req-ref-lookup-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      lookupError = '';
      const id = e.currentTarget.requestId.value.trim().toUpperCase();
      if (!id) {
        lookupError = 'Enter your Request Reference ID to track it.';
        draw();
        return;
      }
      let match = getState().extraTimeRequests.find(
        (r) =>
          String(r.requestId).toUpperCase() === id &&
          normalizeBusNumber(r.busNumber) === normalizeBusNumber(bus.busNumber)
      );
      if (!match) {
        try {
          const fetched = await fetchRequestStatus(id);
          if (fetched && normalizeBusNumber(fetched.busNumber) === normalizeBusNumber(bus.busNumber)) {
            match = fetched;
          }
        } catch {
          // ignore not-found lookup error and display inline message below
        }
      }
      if (!match) {
        lookupError = `No request found with ID "${id}" on bus ${bus.displayCode || bus.busNumber}.`;
        draw();
        return;
      }
      addManualLookupId(match.requestId);
      if (!match.deviceId || match.deviceId === getOrCreateDeviceId()) {
        addTrackedRequestId(match.requestId);
      }
      showToast({ title: 'Request added', message: `Now tracking ${match.requestId}.`, type: 'success' });
      draw();
    });
  };

  draw();
}
