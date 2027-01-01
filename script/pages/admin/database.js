/**
 * Admin Live Database Overview Page (Tables 1–4: Staff, Admin, Bus, Ticket)
 */
import { adminExportDatabaseBackup, adminSaveAdminProfile } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getAdminSession, getState } from '../../core/store.js';
import { openModal, setButtonLoading, showToast } from '../../core/ui.js';
import {
  downloadTextFile,
  escapeHtml,
  normalizeBusNumber,
  statusBadgeClass,
  todayISO,
} from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function renderDatabaseOverviewPage(root, navigate) {
  const s = getState();
  const staffRows = [
    ...(s.drivers || []).map((d) => ({
      id: d.id,
      fullName: d.fullName || '—',
      staffType: 'Driver',
      email: d.email || '—',
      phone: d.phone || '—',
      status: d.status || 'Active',
      editHref: '#/admin/drivers',
    })),
    ...(s.conductors || []).map((c) => ({
      id: c.id,
      fullName: c.fullName || '—',
      staffType: 'Conductor',
      email: c.email || '—',
      phone: c.phone || '—',
      status: c.status || 'Active',
      editHref: '#/admin/conductors',
    })),
  ];

  const adminRows = s.admins || [];
  const allTickets = s.ticketBookings || [];
  const confirmedTickets = allTickets.filter((t) => (t.status || 'Confirmed') === 'Confirmed');
  const totalSeatsSold = confirmedTickets.reduce(
    (sum, t) => sum + Number(t.seatCount || (Array.isArray(t.seatNumbers) ? t.seatNumbers.length : 1) || 1),
    0
  );

  const busBookingStats = new Map();
  confirmedTickets.forEach((t) => {
    const code = normalizeBusNumber(t.busNumber);
    const prev = busBookingStats.get(code) || { bookings: 0, seats: 0, revenue: 0 };
    const seats = Number(t.seatCount || (Array.isArray(t.seatNumbers) ? t.seatNumbers.length : 1) || 1);
    const fare = Number(t.totalFare || 0);
    busBookingStats.set(code, {
      bookings: prev.bookings + 1,
      seats: prev.seats + seats,
      revenue: prev.revenue + (Number.isFinite(fare) ? fare : 0),
    });
  });

  const busRows = s.buses || [];

  root.innerHTML = renderAdminShell(
    'database',
    `
      <section class="a-kpi-grid" aria-label="Live database summary metrics">
        <div class="a-kpi">
          <div><div class="a-kpi__label">Table 1 · Staff</div><div class="a-kpi__value tabular">${staffRows.length}</div></div>
          <span class="a-kpi__icon">${icons.users(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Table 2 · Admins</div><div class="a-kpi__value tabular">${adminRows.length}</div></div>
          <span class="a-kpi__icon">${icons.shield(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Table 3 · Buses</div><div class="a-kpi__value tabular">${busRows.length}</div></div>
          <span class="a-kpi__icon">${icons.bus(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Table 4 · Tickets Sold</div><div class="a-kpi__value tabular" style="color:var(--color-primary);">${confirmedTickets.length}</div></div>
          <span class="a-kpi__icon">${icons.ticket(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Total Seats Sold</div><div class="a-kpi__value tabular" style="color:var(--color-success);">${totalSeatsSold}</div></div>
          <span class="a-kpi__icon">${icons.checkCircle(18)}</span>
        </div>
      </section>

      <section class="card mt-6" aria-label="Admin-only database backup">
        <div class="card__header" style="border-bottom:none;">
          <div>
            <div class="cluster-sm">
              <h2 class="card__title">Database Backup</h2>
              <span class="badge badge--neutral">${icons.lock(12)}<span>Admin Only</span></span>
            </div>
            <p class="text-xs text-muted" style="margin-top:0.25rem;">Download a local JSON snapshot of Firestore collections (capped at 500 records per collection to protect quota). Files download directly to your device and are never saved in browser storage.</p>
          </div>
          <button type="button" id="export-db-backup-btn" class="btn btn--primary btn--sm">
            ${icons.download(15)}<span>Download JSON Backup</span>
          </button>
        </div>
      </section>

      <section class="card mt-6">
        <div class="card__header">
          <div>
            <h2 class="card__title">Table 1 — Staff</h2>
            <p class="text-xs text-muted" style="margin-top:0.2rem;">Live roster combining all Drivers and Conductors.</p>
          </div>
          <div class="cluster-sm">
            <a href="#/admin/drivers" class="btn btn--secondary btn--sm">Manage Drivers</a>
            <a href="#/admin/conductors" class="btn btn--secondary btn--sm">Manage Conductors</a>
          </div>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Staff Name</th>
                <th>Staff Role</th>
                <th>Email ID</th>
                <th>Phone Number</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${
                staffRows.length
                  ? staffRows
                      .map(
                        (st) => `
                        <tr>
                          <td class="font-medium">${escapeHtml(st.fullName)}</td>
                          <td><span class="badge badge--neutral">${escapeHtml(st.staffType)}</span></td>
                          <td class="text-sm">${escapeHtml(st.email)}</td>
                          <td class="tabular text-sm">${escapeHtml(st.phone)}</td>
                          <td><span class="badge ${statusBadgeClass(st.status)}">${escapeHtml(st.status)}</span></td>
                          <td><a href="${st.editHref}" class="btn btn--ghost btn--sm">${icons.edit(14)}<span>Edit</span></a></td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="6" class="text-muted text-sm">No staff records found yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>

      <section class="card mt-6">
        <div class="card__header">
          <div>
            <h2 class="card__title">Table 2 — Admin</h2>
            <p class="text-xs text-muted" style="margin-top:0.2rem;">Authorized administrators with live phone number and operational function.</p>
          </div>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Admin Name</th>
                <th>Email ID</th>
                <th>Phone Number</th>
                <th>Function</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${
                adminRows.length
                  ? adminRows
                      .map(
                        (ad) => `
                        <tr>
                          <td class="font-medium">${escapeHtml(ad.displayName || 'Fleet Administrator')}</td>
                          <td class="text-sm">${escapeHtml(ad.email || '—')}</td>
                          <td class="tabular text-sm">${escapeHtml(ad.phone || 'Not set')}</td>
                          <td class="text-sm">${escapeHtml(ad.adminFunction || 'Fleet Management, Staff & Ticket Administration')}</td>
                          <td>
                            <button type="button" class="btn btn--secondary btn--sm" data-edit-admin-uid="${escapeHtml(ad.uid)}">
                              ${icons.edit(14)}<span>Edit Details</span>
                            </button>
                          </td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="5" class="text-muted text-sm">No administrator records loaded yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>

      <section class="card mt-6">
        <div class="card__header">
          <div>
            <h2 class="card__title">Table 3 — Bus</h2>
            <p class="text-xs text-muted" style="margin-top:0.2rem;">Bus numbers, assigned routes, and live confirmed booking summaries.</p>
          </div>
          <a href="#/admin/buses" class="btn btn--secondary btn--sm">Manage Buses</a>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Bus Number</th>
                <th>Bus Route</th>
                <th>Departure</th>
                <th>Confirmed Bookings</th>
                <th>Seats Sold</th>
                <th>Revenue</th>
              </tr>
            </thead>
            <tbody>
              ${
                busRows.length
                  ? busRows
                      .map((bus) => {
                        const code = normalizeBusNumber(bus.busNumber);
                        const stats = busBookingStats.get(code) || { bookings: 0, seats: 0, revenue: 0 };
                        const stopsCount = Array.isArray(bus.route?.stops) ? bus.route.stops.length : 0;
                        const routeLabel = `${bus.origin || '—'} → ${bus.destination || '—'}`;
                        const fareBase = Number(bus.ticketConfig?.baseFare || 0);
                        return `
                        <tr>
                          <td class="font-medium tabular">${escapeHtml(bus.displayCode || bus.busNumber)}</td>
                          <td>
                            <div class="text-sm font-medium">${escapeHtml(routeLabel)}</div>
                            <div class="text-xs text-muted">${escapeHtml(bus.route?.name || bus.type || '')}${stopsCount ? ` · ${stopsCount} stops` : ''}${fareBase > 0 ? ` · Base ₹${fareBase}` : ''}</div>
                          </td>
                          <td class="tabular text-sm">${escapeHtml(bus.departureTime || '—')}</td>
                          <td class="tabular font-medium">${stats.bookings}</td>
                          <td class="tabular font-medium" style="color:var(--color-success);">${stats.seats}</td>
                          <td class="tabular font-medium">₹${Math.round(stats.revenue).toLocaleString('en-IN')}</td>
                        </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="6" class="text-muted text-sm">No buses registered yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>

      <section class="card mt-6">
        <div class="card__header">
          <div>
            <h2 class="card__title">Table 4 — Ticket</h2>
            <p class="text-xs text-muted" style="margin-top:0.2rem;">Live ticket numbers and seat counts. Total confirmed tickets sold: <strong>${confirmedTickets.length}</strong> (${totalSeatsSold} seats).</p>
          </div>
          <a href="#/admin/bookings" class="btn btn--secondary btn--sm">Manage Bookings</a>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Ticket Number</th>
                <th>Bus Number</th>
                <th>Tickets / Seats Sold</th>
                <th>Passenger Name</th>
                <th>Travel Date</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${
                allTickets.length
                  ? allTickets
                      .map((tk) => {
                        const seatCount = Number(tk.seatCount || (Array.isArray(tk.seatNumbers) ? tk.seatNumbers.length : 1) || 1);
                        const status = tk.status || 'Confirmed';
                        return `
                        <tr>
                          <td class="font-medium tabular">${escapeHtml(tk.bookingId || '—')}</td>
                          <td class="tabular text-sm">${escapeHtml(tk.busNumber || '—')}</td>
                          <td class="tabular font-medium">${seatCount}</td>
                          <td class="text-sm">${escapeHtml(tk.passengerName || '—')}</td>
                          <td class="tabular text-sm">${escapeHtml(tk.travelDate || '—')}</td>
                          <td><span class="badge ${statusBadgeClass(status)}">${escapeHtml(status)}</span></td>
                        </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="6" class="text-muted text-sm">No ticket bookings recorded yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>
    `
  );

  wireShellControls(root, navigate);

  const exportBackupBtn = root.querySelector('#export-db-backup-btn');
  if (exportBackupBtn) {
    exportBackupBtn.addEventListener('click', async () => {
      if (!getAdminSession()) {
        showToast({
          title: 'Admin access required',
          message: 'Please sign in as an administrator to download a database backup.',
          type: 'danger',
        });
        return;
      }

      setButtonLoading(exportBackupBtn, true, 'Exporting...');
      try {
        const backup = await adminExportDatabaseBackup();
        const filename = `goroute-backup-${todayISO()}.json`;
        downloadTextFile(filename, JSON.stringify(backup, null, 2), 'application/json');

        const truncatedCount = Array.isArray(backup.truncatedCollections)
          ? backup.truncatedCollections.length
          : 0;
        const partialCount = backup.errors ? Object.keys(backup.errors).length : 0;

        if (truncatedCount > 0 || partialCount > 0) {
          const notes = [];
          if (truncatedCount > 0) {
            notes.push(
              `${truncatedCount} collection${truncatedCount > 1 ? 's' : ''} hit the ${backup.limitPerCollection}-record cap`
            );
          }
          if (partialCount > 0) {
            notes.push(
              `${partialCount} collection${partialCount > 1 ? 's' : ''} could not be read`
            );
          }
          showToast({
            title: 'Backup downloaded (with notes)',
            message: `Saved ${backup.totalDocuments} records to ${filename}. Note: ${notes.join('; ')}.`,
            type: 'warning',
            duration: 6500,
          });
        } else {
          showToast({
            title: 'Backup downloaded',
            message: `Saved ${backup.totalDocuments} records across ${Object.keys(backup.collections || {}).length} collections to ${filename}.`,
            type: 'success',
          });
        }
      } catch (err) {
        showToast({
          title: 'Backup failed',
          message: err?.message || 'Unable to export database backup.',
          type: 'danger',
        });
      } finally {
        setButtonLoading(exportBackupBtn, false);
      }
    });
  }

  root.querySelectorAll('[data-edit-admin-uid]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.dataset.editAdminUid;
      const ad = (getState().admins || []).find((a) => a.uid === uid);
      if (!ad) return;

      openModal({
        title: 'Edit Administrator Record',
        bodyHtml: `
          <div class="stack-md">
            <div class="form-field">
              <label for="edit-admin-name" class="form-label">Display Name</label>
              <input id="edit-admin-name" class="input" type="text" maxlength="120" value="${escapeHtml(ad.displayName || '')}" required />
            </div>
            <div class="form-field">
              <label for="edit-admin-email" class="form-label">Admin Email ID</label>
              <input id="edit-admin-email" class="input" type="email" maxlength="200" value="${escapeHtml(ad.email || '')}" required />
            </div>
            <div class="form-field">
              <label for="edit-admin-phone" class="form-label">Admin Phone Number</label>
              <input id="edit-admin-phone" class="input" type="tel" maxlength="40" placeholder="+91 98765 43210" value="${escapeHtml(ad.phone || '')}" />
            </div>
            <div class="form-field">
              <label for="edit-admin-fn" class="form-label">Admin Function / Responsibility</label>
              <input id="edit-admin-fn" class="input" type="text" maxlength="240" placeholder="Fleet Management, Staff & Ticket Administration" value="${escapeHtml(ad.adminFunction || '')}" />
            </div>
          </div>
        `,
        footerButtons: [
          { label: 'Cancel', variant: 'btn--secondary', onClick: () => {} },
          {
            label: 'Save Changes',
            variant: 'btn--primary',
            onClick: async (modalEl) => {
              const displayName = modalEl.querySelector('#edit-admin-name')?.value?.trim() || '';
              const email = modalEl.querySelector('#edit-admin-email')?.value?.trim() || '';
              const phone = modalEl.querySelector('#edit-admin-phone')?.value?.trim() || '';
              const adminFunction = modalEl.querySelector('#edit-admin-fn')?.value?.trim() || '';
              try {
                await adminSaveAdminProfile(uid, { displayName, email, phone, adminFunction });
                showToast({
                  title: 'Admin updated',
                  message: 'Administrator details synced to Cloud Firestore.',
                  type: 'success',
                });
                renderDatabaseOverviewPage(root, navigate);
                return true;
              } catch (err) {
                showToast({
                  title: 'Update failed',
                  message: err?.message || 'Unable to update administrator record.',
                  type: 'danger',
                });
                return false;
              }
            },
          },
        ],
      });
    });
  });
}
