/**
 * Staff Extra-Time Requests Inbox
 */
import { getBusDetailsSync, updateExtraTimeStatus } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml, formatDateTime, normalizeBusNumber, statusBadgeClass } from '../../core/utils.js';
import { renderStaffShell, wireLogout } from './shared.js';

export function renderExtraTimeInbox(root, session, navigate) {
  let statusFilter = 'all';
  const assignedBusNumber = normalizeBusNumber(session.assignedBusNumber);
  const draw = () => {
    const s = getState();
    const list = s.extraTimeRequests.filter(
      (r) =>
        Boolean(assignedBusNumber) &&
        normalizeBusNumber(r.busNumber) === assignedBusNumber &&
        (statusFilter === 'all' ? true : r.status.toLowerCase() === statusFilter)
    );

    root.innerHTML = renderStaffShell(
      'extra-time',
      session,
      `
        <div class="s-page-head">
          <div>
            <h1 class="s-page-title">Extra-Time Requests Inbox${assignedBusNumber ? ` · <span class="mono">${escapeHtml(assignedBusNumber)}</span>` : ''}</h1>
            <p class="s-page-sub">${
              assignedBusNumber
                ? `Review passenger assistance requests for your assigned bus (${escapeHtml(assignedBusNumber)}) only.`
                : 'No bus is assigned to your staff profile yet. Requests appear once an administrator assigns a bus.'
            }</p>
          </div>
          <div class="segmented" role="tablist" aria-label="Filter requests by status">
            ${['all', 'pending', 'acknowledged', 'approved', 'declined']
              .map(
                (key) =>
                  `<button type="button" class="segmented__btn ${statusFilter === key ? 'is-active' : ''}" data-et-filter="${key}">
                    ${key[0].toUpperCase() + key.slice(1)}
                  </button>`
              )
              .join('')}
          </div>
        </div>

        <div class="s-request-list">
          ${
            list.length
              ? list
                  .map(
                    (req) => `
                    <article class="s-request-card">
                      <div class="s-request-card__top">
                        <div>
                          <div class="row-wrap">
                            <strong style="font-size:var(--text-base);">${escapeHtml(req.passengerName)}</strong>
                            <span class="badge ${statusBadgeClass(req.verificationStatus)}">${escapeHtml(req.verificationStatus)}</span>
                          </div>
                          <div class="meta-line mt-1">
                            <span class="mono">${escapeHtml(req.busNumber)}</span>
                            <span aria-hidden="true">·</span>
                            <span>+${escapeHtml(req.minutesRequested)} minutes</span>
                            <span aria-hidden="true">·</span>
                            <span class="tabular">${escapeHtml(formatDateTime(req.submittedAt))}</span>
                          </div>
                        </div>
                        <span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span>
                      </div>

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

                      <p class="text-sm">${escapeHtml(req.reason)}</p>

                      <div class="s-request-card__footer">
                        <span class="text-xs text-muted">Verification source: ${escapeHtml(req.verificationSource || 'Backend pending')}</span>
                        <div class="row-wrap">
                          <button type="button" class="btn btn--secondary btn--sm" data-view-et="${escapeHtml(req.requestId)}">View Details</button>
                          ${
                            ['Pending', 'Acknowledged'].includes(req.status)
                              ? `<button type="button" class="btn btn--success btn--sm" data-approve-et="${escapeHtml(req.requestId)}">Approve</button>
                                 <button type="button" class="btn btn--danger-outline btn--sm" data-decline-et="${escapeHtml(req.requestId)}">Decline</button>`
                              : ''
                          }
                        </div>
                      </div>
                    </article>`
                  )
                  .join('')
              : `<div class="card empty-state">
                  <span class="empty-state__icon">${icons.clock(20)}</span>
                  <p class="empty-state__title">No requests match this filter</p>
                  <p class="empty-state__desc">Passenger extra-time requests will appear here as soon as they are submitted.</p>
                </div>`
          }
        </div>
      `
    );

    wireLogout(root, navigate);

    root.querySelectorAll('[data-et-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        statusFilter = btn.dataset.etFilter;
        draw();
      });
    });

    root.querySelectorAll('[data-view-et]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const req = getState().extraTimeRequests.find((r) => r.requestId === btn.dataset.viewEt);
        if (req) openExtraTimeDetailModal(req, draw);
      });
    });

    root.querySelectorAll('[data-approve-et]').forEach((btn) => {
      btn.addEventListener('click', () => confirmDecision(btn.dataset.approveEt, 'Approved', draw));
    });

    root.querySelectorAll('[data-decline-et]').forEach((btn) => {
      btn.addEventListener('click', () => confirmDecision(btn.dataset.declineEt, 'Declined', draw));
    });
  };

  draw();
}

function confirmDecision(requestId, status, refreshFn) {
  const isApprove = status === 'Approved';
  showConfirmModal({
    title: isApprove ? 'Approve Extra-Time Request' : 'Decline Extra-Time Request',
    message: isApprove
      ? `Confirm approval of request ${requestId}? The passenger will be notified: "Your extra-time request has been approved by the bus staff."`
      : `Confirm declining request ${requestId}? The passenger will be notified: "Your extra-time request has been declined. Please follow the bus staff's instructions."`,
    confirmLabel: isApprove ? 'Confirm Approval' : 'Confirm Decline',
    variant: isApprove ? 'btn--success' : 'btn--danger',
    onConfirm: async () => {
      const note = isApprove
        ? 'Approved by onboard staff. Please reach the boarding gate promptly.'
        : 'Unable to hold departure beyond scheduled time.';
      await updateExtraTimeStatus(requestId, status, note);
      showToast({
        title: `Request ${status}`,
        message: `${requestId} status updated and sent to passenger view.`,
        type: isApprove ? 'success' : 'warning',
      });
      refreshFn();
    },
  });
}

function openExtraTimeDetailModal(req, refreshFn) {
  const bus = getBusDetailsSync(req.busNumber);
  openModal({
    title: `Request Details · ${req.requestId}`,
    size: 'lg',
    bodyHtml: `
      <div class="stack-md">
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

        <div class="kv-list">
          <div>
            <div class="kv-item__label">Passenger Name</div>
            <div class="kv-item__value">${escapeHtml(req.passengerName)}</div>
          </div>
          <div>
            <div class="kv-item__label">Bus &amp; Type</div>
            <div class="kv-item__value mono">${escapeHtml(req.busNumber)} · ${escapeHtml(bus?.type || 'Scheduled')}</div>
          </div>
          <div>
            <div class="kv-item__label">Additional Time Requested</div>
            <div class="kv-item__value tabular">+${escapeHtml(req.minutesRequested)} minutes</div>
          </div>
          <div>
            <div class="kv-item__label">Submitted Time</div>
            <div class="kv-item__value tabular">${escapeHtml(formatDateTime(req.submittedAt))}</div>
          </div>
          <div>
            <div class="kv-item__label">Passenger Verification</div>
            <div class="kv-item__value">
              <span class="badge ${statusBadgeClass(req.verificationStatus)}">${escapeHtml(req.verificationStatus)}</span>
              <div class="text-xs text-muted mt-1">${escapeHtml(req.verificationSource || '')}</div>
            </div>
          </div>
          <div>
            <div class="kv-item__label">Current Status</div>
            <div class="kv-item__value">
              <span class="badge ${statusBadgeClass(req.status)}">${escapeHtml(req.status)}</span>
            </div>
          </div>
        </div>

        <div>
          <div class="kv-item__label">Reason</div>
          <p class="text-sm mt-1">${escapeHtml(req.reason)}</p>
        </div>

        <div class="form-field">
          <label for="staff-response-note" class="form-label">Staff Response Note (visible to passenger)</label>
          <textarea id="staff-response-note" class="textarea" placeholder="Add brief instructions for the passenger...">${escapeHtml(req.staffNote || '')}</textarea>
        </div>

        ${
          req.decidedBy
            ? `<p class="text-xs text-muted">Last decision by ${escapeHtml(req.decidedBy)} on ${escapeHtml(formatDateTime(req.decidedAt))}.</p>`
            : ''
        }
      </div>
    `,
    footerButtons: [
      { label: 'Close', variant: 'btn--secondary' },
      ...(req.status === 'Pending'
        ? [
            {
              label: 'Acknowledge',
              variant: 'btn--primary',
              onClick: async (backdrop) => {
                const note = backdrop.querySelector('#staff-response-note').value;
                await updateExtraTimeStatus(req.requestId, 'Acknowledged', note || 'Seen by bus crew.');
                showToast({ title: 'Request acknowledged', message: req.requestId, type: 'info' });
                refreshFn();
              },
            },
          ]
        : []),
      ...(['Pending', 'Acknowledged'].includes(req.status)
        ? [
            {
              label: 'Decline',
              variant: 'btn--danger-outline',
              onClick: (backdrop) => {
                const note = backdrop.querySelector('#staff-response-note').value;
                showConfirmModal({
                  title: 'Confirm Decline',
                  message: `Decline extra-time request ${req.requestId}?`,
                  confirmLabel: 'Decline',
                  variant: 'btn--danger',
                  onConfirm: async () => {
                    await updateExtraTimeStatus(req.requestId, 'Declined', note || 'Please follow scheduled departure time.');
                    showToast({ title: 'Request declined', message: req.requestId, type: 'warning' });
                    refreshFn();
                  },
                });
                return true;
              },
            },
            {
              label: 'Approve',
              variant: 'btn--success',
              onClick: (backdrop) => {
                const note = backdrop.querySelector('#staff-response-note').value;
                showConfirmModal({
                  title: 'Confirm Approval',
                  message: `Approve extra-time request ${req.requestId} for ${req.passengerName}?`,
                  confirmLabel: 'Approve',
                  variant: 'btn--success',
                  onConfirm: async () => {
                    await updateExtraTimeStatus(req.requestId, 'Approved', note || 'Approved. Please proceed directly to boarding bay.');
                    showToast({ title: 'Request approved', message: req.requestId, type: 'success' });
                    refreshFn();
                  },
                });
                return true;
              },
            },
          ]
        : []),
    ],
  });
}
