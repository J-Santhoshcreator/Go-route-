/**
 * Admin Contact Messages Inbox Page
 */
import { adminDeleteContactMessage, adminUpdateContactMessageStatus } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { openModal, showConfirmModal, showToast } from '../../core/ui.js';
import { escapeHtml, formatDateTime } from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function renderContactMessagesPage(root, navigate) {
  let query = '';
  let statusFilter = 'all';

  const draw = () => {
    const s = getState();
    const allMsgs = (s.contactMessages || []).map((m) => ({
      ...m,
      status: m.status || 'Unread',
    }));
    const list = allMsgs.filter((m) => {
      const matchStatus = statusFilter === 'all' ? true : m.status.toLowerCase() === statusFilter;
      const q = query.trim().toLowerCase();
      const matchQ =
        !q ||
        (m.name || '').toLowerCase().includes(q) ||
        (m.email || '').toLowerCase().includes(q) ||
        (m.topic || '').toLowerCase().includes(q) ||
        (m.message || '').toLowerCase().includes(q) ||
        (m.id || '').toLowerCase().includes(q);
      return matchStatus && matchQ;
    });

    root.innerHTML = renderAdminShell(
      'messages',
      `
        <div class="a-toolbar">
          <div class="a-toolbar__filters">
            <div class="search-box">
              <span class="search-box__icon">${icons.search(15)}</span>
              <input id="msg-search" class="input" placeholder="Search sender, email, topic..." value="${escapeHtml(query)}" />
            </div>
            <div class="segmented" role="tablist" aria-label="Filter contact messages">
              ${['all', 'unread', 'read', 'resolved']
                .map(
                  (key) =>
                    `<button type="button" class="segmented__btn ${statusFilter === key ? 'is-active' : ''}" data-msg-filter="${key}">
                      ${key[0].toUpperCase() + key.slice(1)}
                    </button>`
                )
                .join('')}
            </div>
          </div>
          <span class="text-xs text-muted tabular">${allMsgs.length} total message${allMsgs.length === 1 ? '' : 's'}</span>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Reference</th>
                <th>Sender</th>
                <th>Topic</th>
                <th>Message</th>
                <th>Submitted</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                list.length
                  ? list
                      .map(
                        (m) => `
                        <tr>
                          <td class="mono text-xs">${escapeHtml(m.id)}</td>
                          <td>
                            <div class="font-medium">${escapeHtml(m.name)}</div>
                            <div class="text-xs text-muted">${escapeHtml(m.email)}</div>
                          </td>
                          <td>${escapeHtml(m.topic || 'General')}</td>
                          <td style="max-width:280px;">
                            <div class="truncate text-sm">${escapeHtml(m.message)}</div>
                          </td>
                          <td class="tabular text-xs">${escapeHtml(formatDateTime(m.submittedAt))}</td>
                          <td><span class="badge ${m.status === 'Resolved' ? 'badge--success' : m.status === 'Unread' ? 'badge--warning' : 'badge--neutral'}">${escapeHtml(m.status)}</span></td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-view-msg="${escapeHtml(m.id)}" aria-label="View message">${icons.eye(15)}</button>
                              ${
                                m.status !== 'Resolved'
                                  ? `<button type="button" class="btn btn--ghost btn--sm" data-resolve-msg="${escapeHtml(m.id)}">Resolve</button>`
                                  : `<button type="button" class="btn btn--ghost btn--sm" data-reopen-msg="${escapeHtml(m.id)}">Mark Unread</button>`
                              }
                              <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-msg="${escapeHtml(m.id)}" aria-label="Delete message">${icons.trash(15)}</button>
                            </div>
                          </td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No contact messages received yet. Submissions from the passenger Contact page appear here automatically.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#msg-search').addEventListener('input', (e) => {
      query = e.target.value;
      draw();
      const inp = root.querySelector('#msg-search');
      inp.focus();
      inp.setSelectionRange(query.length, query.length);
    });

    root.querySelectorAll('[data-msg-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        statusFilter = btn.dataset.msgFilter;
        draw();
      });
    });

    root.querySelectorAll('[data-view-msg]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const msg = (getState().contactMessages || []).find((m) => m.id === btn.dataset.viewMsg);
        if (!msg) return;
        if ((msg.status || 'Unread') === 'Unread') {
          try {
            await adminUpdateContactMessageStatus(msg.id, 'Read');
          } catch (err) {
            console.warn('Could not mark message as read:', err?.message || err);
          }
        }
        openModal({
          title: `Contact Message · ${msg.id}`,
          bodyHtml: `
            <div class="stack-md">
              <div class="kv-list">
                <div><div class="kv-item__label">Sender</div><div class="kv-item__value">${escapeHtml(msg.name)}</div></div>
                <div><div class="kv-item__label">Email</div><div class="kv-item__value">${escapeHtml(msg.email)}</div></div>
                <div><div class="kv-item__label">Topic</div><div class="kv-item__value">${escapeHtml(msg.topic || 'General')}</div></div>
                <div><div class="kv-item__label">Submitted</div><div class="kv-item__value tabular">${escapeHtml(formatDateTime(msg.submittedAt))}</div></div>
              </div>
              <div>
                <div class="kv-item__label">Message</div>
                <p class="text-sm mt-1" style="white-space:pre-wrap;">${escapeHtml(msg.message)}</p>
              </div>
            </div>
          `,
          footerButtons: [
            { label: 'Close', variant: 'btn--secondary', onClick: () => draw() },
            {
              label: 'Mark Resolved',
              variant: 'btn--success',
              onClick: async () => {
                try {
                  await adminUpdateContactMessageStatus(msg.id, 'Resolved');
                  showToast({ title: 'Message resolved', message: msg.id, type: 'success' });
                  draw();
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

    root.querySelectorAll('[data-resolve-msg]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await adminUpdateContactMessageStatus(btn.dataset.resolveMsg, 'Resolved');
          showToast({ title: 'Message marked resolved', type: 'success' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });

    root.querySelectorAll('[data-reopen-msg]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await adminUpdateContactMessageStatus(btn.dataset.reopenMsg, 'Unread');
          showToast({ title: 'Message marked unread', type: 'info' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });

    root.querySelectorAll('[data-del-msg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.delMsg;
        showConfirmModal({
          title: 'Delete Contact Message',
          message: `Permanently delete contact message ${id}?`,
          confirmLabel: 'Delete',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteContactMessage(id);
              showToast({ title: 'Message deleted', message: id, type: 'warning' });
              draw();
            } catch (err) {
              showToast({ title: 'Delete failed', message: err.message, type: 'danger' });
            }
          },
        });
      });
    });
  };

  draw();
}
