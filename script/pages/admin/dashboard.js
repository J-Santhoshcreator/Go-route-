/**
 * Admin Dashboard Overview Page
 */
import { icons } from '../../core/icons.js';
import { getState } from '../../core/store.js';
import { escapeHtml, formatDateTime } from '../../core/utils.js';
import { renderAdminShell, wireShellControls } from './shared.js';

export function renderAdminDashboard(root, navigate) {
  const s = getState();
  const activeBuses = s.buses.filter((b) => b.active).length;
  const inactiveBuses = s.buses.length - activeBuses;
  const activeTrips = s.buses.filter((b) => b.active && ['On Time', 'Boarding', 'Delayed'].includes(b.tripStatus)).length;
  const confirmedBookings = (s.ticketBookings || []).filter((t) => (t.status || 'Confirmed') === 'Confirmed');
  const totalSeatsSold = confirmedBookings.reduce((sum, t) => sum + Number(t.seatCount || (t.seatNumbers || []).length || 1), 0);

  root.innerHTML = renderAdminShell(
    'dashboard',
    `
      <section class="a-kpi-grid" aria-label="Fleet summary metrics">
        <div class="a-kpi">
          <div><div class="a-kpi__label">Total Buses</div><div class="a-kpi__value">${s.buses.length}</div></div>
          <span class="a-kpi__icon">${icons.bus(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Active Buses</div><div class="a-kpi__value" style="color:var(--color-success);">${activeBuses}</div></div>
          <span class="a-kpi__icon">${icons.checkCircle(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Inactive Buses</div><div class="a-kpi__value" style="color:var(--color-text-secondary);">${inactiveBuses}</div></div>
          <span class="a-kpi__icon">${icons.xCircle(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Total Drivers</div><div class="a-kpi__value">${s.drivers.length}</div></div>
          <span class="a-kpi__icon">${icons.user(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Total Conductors</div><div class="a-kpi__value">${s.conductors.length}</div></div>
          <span class="a-kpi__icon">${icons.users(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Active Trips</div><div class="a-kpi__value" style="color:var(--color-primary);">${activeTrips}</div></div>
          <span class="a-kpi__icon">${icons.route(18)}</span>
        </div>
        <div class="a-kpi">
          <div><div class="a-kpi__label">Tickets / Seats Sold</div><div class="a-kpi__value tabular" style="color:var(--color-primary);">${confirmedBookings.length} / ${totalSeatsSold}</div></div>
          <span class="a-kpi__icon">${icons.ticket(18)}</span>
        </div>
      </section>

      <section class="card mt-6">
        <div class="card__header">
          <div>
            <h2 class="card__title">GoRoute Live Database</h2>
            <p class="text-xs text-muted" style="margin-top:0.2rem;">Auto-synced Staff, Admin, Bus, and Ticket tables across all portals.</p>
          </div>
          <a href="#/admin/database" class="btn btn--primary btn--sm">${icons.database(15)}<span>Open Live Tables</span></a>
        </div>
      </section>

      <section class="card mt-6">
        <div class="card__header">
          <h2 class="card__title">Recent Activities</h2>
          <span class="text-xs text-muted">Latest fleet actions</span>
        </div>
        <div class="a-activity-list">
          ${
            s.activities.length
              ? s.activities
                  .slice(0, 10)
                  .map(
                    (act) => `
                    <div class="a-activity-item">
                      <span>${escapeHtml(act.text)}</span>
                      <span class="text-xs text-muted tabular" style="white-space:nowrap;">${escapeHtml(formatDateTime(act.time))}</span>
                    </div>`
                  )
                  .join('')
              : `<p class="text-sm text-muted">No recent activity logged yet.</p>`
          }
        </div>
      </section>
    `
  );

  wireShellControls(root, navigate);
}
