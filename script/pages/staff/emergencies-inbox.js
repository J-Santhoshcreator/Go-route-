/**
 * Staff Emergency Reports Inbox
 */
import { updateEmergencyStatus } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml, formatDateTime, normalizeBusNumber, statusBadgeClass } from '../../core/utils.js';
import { renderStaffShell, wireLogout } from './shared.js';

export function renderEmergencyInbox(root, session, navigate) {
  const assignedBusNumber = normalizeBusNumber(session.assignedBusNumber);
  const draw = () => {
    const reports = getState().emergencyReports.filter(
      (r) =>
        Boolean(assignedBusNumber) &&
        normalizeBusNumber(r.busNumber) === assignedBusNumber
    );
    root.innerHTML = renderStaffShell(
      'emergencies',
      session,
      `
        <div class="s-page-head">
          <div>
            <h1 class="s-page-title">Emergency Reports Inbox${assignedBusNumber ? ` · <span class="mono">${escapeHtml(assignedBusNumber)}</span>` : ''}</h1>
            <p class="s-page-sub">${
              assignedBusNumber
                ? `Acknowledge urgent passenger reports for your assigned bus (${escapeHtml(assignedBusNumber)}) only.`
                : 'No bus is assigned to your staff profile yet. Reports appear once an administrator assigns a bus.'
            }</p>
          </div>
        </div>

        <div class="s-request-list">
          ${
            reports.length
              ? reports
                  .map(
                    (rep) => `
                    <article class="s-request-card" style="border-color:${rep.status === 'Pending' ? '#e6b7b7' : 'var(--color-border)'};">
                      <div class="s-request-card__top">
                        <div>
                          <div class="row-wrap">
                            <strong style="color:var(--color-danger);">${escapeHtml(rep.category)}</strong>
                            <span class="badge badge--neutral mono">${escapeHtml(rep.busNumber)}</span>
                          </div>
                          <div class="meta-line mt-1">
                            <span>${escapeHtml(rep.passengerName)}</span>
                            ${rep.passengerRef ? `<span aria-hidden="true">·</span><span class="mono">${escapeHtml(rep.passengerRef)}</span>` : ''}
                            <span aria-hidden="true">·</span>
                            <span class="tabular">${escapeHtml(formatDateTime(rep.submittedAt))}</span>
                          </div>
                        </div>
                        <span class="badge ${rep.status === 'Pending' ? 'badge--danger' : statusBadgeClass(rep.status)}">${escapeHtml(rep.status)}</span>
                      </div>

                      <p class="text-sm">${escapeHtml(rep.description)}</p>

                      <div class="s-request-card__footer">
                        <span class="text-xs mono text-muted">Report Ref: ${escapeHtml(rep.requestId)}</span>
                        <div class="row-wrap">
                          <button type="button" class="btn btn--secondary btn--sm" data-view-emg="${escapeHtml(rep.requestId)}">Details</button>
                          ${
                            rep.status === 'Pending'
                              ? `<button type="button" class="btn btn--primary btn--sm" data-ack-emg="${escapeHtml(rep.requestId)}">Acknowledge</button>`
                              : ''
                          }
                          ${
                            rep.status !== 'Handled'
                              ? `<button type="button" class="btn btn--success btn--sm" data-handle-emg="${escapeHtml(rep.requestId)}">Mark Handled</button>`
                              : ''
                          }
                        </div>
                      </div>
                    </article>`
                  )
                  .join('')
              : `<div class="card empty-state">
                  <span class="empty-state__icon">${icons.shield(20)}</span>
                  <p class="empty-state__title">No emergency reports</p>
                  <p class="empty-state__desc">Reports submitted by passengers will appear immediately in this inbox.</p>
                </div>`
          }
        </div>
      `
    );

    wireLogout(root, navigate);

    root.querySelectorAll('[data-view-emg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rep = getState().emergencyReports.find((r) => r.requestId === btn.dataset.viewEmg);
        if (!rep) return;
        openModal({
          title: `Emergency Report · ${rep.requestId}`,
          bodyHtml: `
            <div class="stack-md">
              <div class="kv-list">
                <div><div class="kv-item__label">Category</div><div class="kv-item__value">${escapeHtml(rep.category)}</div></div>
                <div><div class="kv-item__label">Bus Number</div><div class="kv-item__value mono">${escapeHtml(rep.busNumber)}</div></div>
                <div><div class="kv-item__label">Passenger</div><div class="kv-item__value">${escapeHtml(rep.passengerName)}</div></div>
                <div><div class="kv-item__label">Passenger Reference</div><div class="kv-item__value mono">${escapeHtml(rep.passengerRef || 'Not provided')}</div></div>
                <div><div class="kv-item__label">Submitted</div><div class="kv-item__value tabular">${escapeHtml(formatDateTime(rep.submittedAt))}</div></div>
                <div><div class="kv-item__label">Status</div><div class="kv-item__value">${escapeHtml(rep.status)}</div></div>
              </div>
              <div>
                <div class="kv-item__label">Description</div>
                <p class="text-sm mt-1">${escapeHtml(rep.description)}</p>
              </div>
              ${rep.handledBy ? `<p class="text-xs text-muted">Updated by ${escapeHtml(rep.handledBy)} on ${escapeHtml(formatDateTime(rep.handledAt))}.</p>` : ''}
            </div>
          `,
          footerButtons: [{ label: 'Close', variant: 'btn--secondary' }],
        });
      });
    });

    root.querySelectorAll('[data-ack-emg]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await updateEmergencyStatus(btn.dataset.ackEmg, 'Acknowledged');
        showToast({ title: 'Report acknowledged', message: btn.dataset.ackEmg, type: 'info' });
        draw();
      });
    });

    root.querySelectorAll('[data-handle-emg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        showConfirmModal({
          title: 'Mark Report as Handled',
          message: `Confirm that emergency report ${btn.dataset.handleEmg} has been attended to by the crew?`,
          confirmLabel: 'Mark Handled',
          variant: 'btn--success',
          onConfirm: async () => {
            await updateEmergencyStatus(btn.dataset.handleEmg, 'Handled', 'Issue attended by onboard crew.');
            showToast({ title: 'Report marked handled', message: btn.dataset.handleEmg, type: 'success' });
            draw();
          },
        });
      });
    });
  };

  draw();
}
