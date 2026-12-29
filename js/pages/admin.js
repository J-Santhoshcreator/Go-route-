/**
 * GoRoute Admin Portal
 * Fixed desktop left sidebar + collapsible mobile drawer with overlay.
 * Complete working CRUD for Buses (govt & private crew), Drivers, Conductors,
 * Routes (with stop add/edit/delete/reorder), QR Codes, and Assignments (with conflict prevention).
 */
import {
  adminCancelTicketBooking,
  adminUpdateBusTicketConfig,
  adminUpdateTicketBooking,
  computeSeatFare,
  adminDeleteAssignment,
  adminDeleteBus,
  adminDeleteConductor,
  adminDeleteContactMessage,
  adminDeleteDriver,
  adminDeleteRoute,
  adminSaveAdminProfile,
  adminSaveAssignment,
  adminSaveBus,
  adminSaveBusQrPhoto,
  adminSaveConductor,
  adminSaveDriver,
  adminSaveRoute,
  adminToggleBusActive,
  adminToggleQr,
  adminUpdateContactMessageStatus,
  hydrateAdminState,
  logoutAdminSession,
} from '../api.js';
import { icons } from '../icons.js';
import { getAdminSession, getState } from '../store.js';
import { renderUnifiedLoginCard } from './login.js';
import {
  generateBusQrSvg,
  openModal,
  renderBrand,
  showConfirmModal,
  showToast,
} from '../ui.js';
import {
  compressImageFileToDataUrl,
  downloadDataUrlFile,
  downloadTextFile,
  escapeHtml,
  formatDateTime,
  isSafeImageUrl,
  normalizeBusNumber,
  renderStaffAvatar,
  statusBadgeClass,
  todayISO,
} from '../utils.js';

const SIDEBAR_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', href: '#/admin', icon: 'dashboard' },
  { key: 'database', label: 'Database', href: '#/admin/database', icon: 'database' },
  { key: 'buses', label: 'Buses', href: '#/admin/buses', icon: 'bus' },
  { key: 'drivers', label: 'Drivers', href: '#/admin/drivers', icon: 'user' },
  { key: 'conductors', label: 'Conductors', href: '#/admin/conductors', icon: 'users' },
  { key: 'routes', label: 'Routes', href: '#/admin/routes', icon: 'route' },
  { key: 'qr-codes', label: 'QR Codes', href: '#/admin/qr-codes', icon: 'qr' },
  { key: 'assignments', label: 'Assignments', href: '#/admin/assignments', icon: 'calendar' },
  { key: 'bookings', label: 'Bookings', href: '#/admin/bookings', icon: 'ticket' },
  { key: 'messages', label: 'Contact Messages', href: '#/admin/messages', icon: 'mail' },
];

const PAGE_TITLES = {
  dashboard: 'Dashboard',
  database: 'GoRoute Live Database',
  buses: 'Bus Management',
  drivers: 'Driver Management',
  conductors: 'Conductor Management',
  routes: 'Route Management',
  'qr-codes': 'QR Code Management',
  assignments: 'Staff Assignments',
  bookings: 'Ticket Bookings & Seat Locks',
  messages: 'Contact Messages',
};

function renderAdminShell(activeKey, contentHtml) {
  const s = getState();
  const unreadCount = (s.contactMessages || []).filter((m) => (m.status || 'Unread') === 'Unread').length;
  const admin = getAdminSession();
  return `
    <div class="a-shell" id="admin-shell">
      <div class="a-sidebar-backdrop" id="admin-sidebar-backdrop"></div>
      <aside class="a-sidebar" aria-label="Admin navigation">
        <div class="a-sidebar__brand">
          ${renderBrand({ light: true, href: '#/admin' })}
          <button type="button" class="a-sidebar__close" id="admin-sidebar-close" aria-label="Close sidebar">${icons.x(18)}</button>
        </div>
        <nav class="a-sidebar__nav">
          ${SIDEBAR_ITEMS.map(
            (item) => `
            <a href="${item.href}" class="a-nav-item ${activeKey === item.key ? 'is-active' : ''}">
              ${icons[item.icon](18)}
              <span style="flex:1;">${escapeHtml(item.label)}</span>
              ${item.key === 'messages' && unreadCount > 0 ? `<span class="s-nav__count">${unreadCount}</span>` : ''}
            </a>`
          ).join('')}
        </nav>
        <div class="a-sidebar__footer">
          <a href="#/" class="a-nav-item">
            ${icons.link(18)}
            <span>Passenger Portal</span>
          </a>
          <button type="button" id="admin-logout-btn" class="a-nav-item">
            ${icons.logout(18)}
            <span>Logout</span>
          </button>
        </div>
      </aside>

      <div class="a-content-wrap">
        <header class="a-topbar">
          <div class="a-topbar__left">
            <button type="button" class="a-menu-btn" id="admin-menu-btn" aria-label="Open sidebar">${icons.menu(18)}</button>
            <h1 class="a-topbar__title">${escapeHtml(PAGE_TITLES[activeKey] || 'Admin Portal')}</h1>
          </div>
          <div class="a-topbar__right">
            <span class="demo-chip s-hide-mobile">Cloud Firestore</span>
            <div class="a-profile">
              <span class="a-profile__avatar" aria-hidden="true">AD</span>
              <span class="a-profile__name font-medium">${escapeHtml(admin?.adminId || 'Fleet Admin')}</span>
            </div>
          </div>
        </header>

        <main id="app-main" class="a-main">
          ${contentHtml}
        </main>
      </div>
    </div>
  `;
}

let hydratedAdminId = null;

function wireShellControls(root, navigate) {
  const shell = root.querySelector('#admin-shell');
  root.querySelector('#admin-menu-btn')?.addEventListener('click', () => shell.classList.add('is-sidebar-open'));
  root.querySelector('#admin-sidebar-close')?.addEventListener('click', () => shell.classList.remove('is-sidebar-open'));
  root.querySelector('#admin-sidebar-backdrop')?.addEventListener('click', () => shell.classList.remove('is-sidebar-open'));
  root.querySelector('#admin-logout-btn')?.addEventListener('click', async () => {
    hydratedAdminId = null;
    await logoutAdminSession();
    showToast({ title: 'Logged out', message: 'You have signed out of the Admin Portal.', type: 'info' });
    navigate('#/');
  });
}

/* ---------- Admin Login Gate (Unified Role-Based Login: Email/Password or Google) ---------- */
export function renderAdminLoginPage(root, navigate) {
  root.innerHTML = `
    <div class="s-login-page">
      <div class="s-login-card">
        <div id="unified-admin-login"></div>
        <hr class="divider" />
        <div class="row-between text-xs text-muted">
          <a href="#/">Back to Passenger Portal</a>
          <a href="index.html#/contact">Contact Support</a>
        </div>
      </div>
    </div>
  `;

  renderUnifiedLoginCard({
    container: root.querySelector('#unified-admin-login'),
    defaultRole: 'admin',
    navigate,
    compact: true,
  });
}

function renderAdminView(root, section, navigate) {
  switch (section) {
    case 'database':
      renderDatabaseOverviewPage(root, navigate);
      break;
    case 'buses':
      renderBusesPage(root, navigate);
      break;
    case 'drivers':
      renderDriversPage(root, navigate);
      break;
    case 'conductors':
      renderConductorsPage(root, navigate);
      break;
    case 'routes':
      renderRoutesPage(root, navigate);
      break;
    case 'qr-codes':
      renderQrCodesPage(root, navigate);
      break;
    case 'assignments':
      renderAssignmentsPage(root, navigate);
      break;
    case 'bookings':
      renderBookingsPage(root, navigate);
      break;
    case 'messages':
      renderContactMessagesPage(root, navigate);
      break;
    default:
      renderAdminDashboard(root, navigate);
  }
}

export function renderAdminSection(root, section, navigate) {
  const admin = getAdminSession();
  if (!admin) {
    hydratedAdminId = null;
    navigate('#/');
    return;
  }

  renderAdminView(root, section, navigate);

  if (hydratedAdminId !== admin.adminId) {
    hydratedAdminId = admin.adminId;
    hydrateAdminState()
      .then(() => {
        if (getAdminSession()?.adminId === admin.adminId) {
          renderAdminView(root, section, navigate);
        }
      })
      .catch((err) => {
        hydratedAdminId = null;
        if (err?.status === 401 || err?.status === 403) {
          logoutAdminSession();
          navigate('#/');
        }
      });
  }
}

/* ---------- 8.2 Admin Dashboard ---------- */
function renderAdminDashboard(root, navigate) {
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

/* ---------- 8.3 Bus Management (Full CRUD, Private + Govt crew) ---------- */
function renderBusesPage(root, navigate) {
  let query = '';
  let typeFilter = 'all';

  const draw = () => {
    const s = getState();
    const filtered = s.buses.filter((b) => {
      const matchType = typeFilter === 'all' ? true : b.type === typeFilter;
      const q = query.trim().toLowerCase();
      const matchQ =
        !q ||
        b.busNumber.toLowerCase().includes(q) ||
        b.origin.toLowerCase().includes(q) ||
        b.destination.toLowerCase().includes(q);
      return matchType && matchQ;
    });

    const driverName = (id) => s.drivers.find((d) => d.id === id)?.fullName || 'Unassigned';
    const condName = (id) => s.conductors.find((c) => c.id === id)?.fullName || 'Unassigned';

    root.innerHTML = renderAdminShell(
      'buses',
      `
        <div class="a-toolbar">
          <div class="a-toolbar__filters">
            <div class="search-box">
              <span class="search-box__icon">${icons.search(15)}</span>
              <input id="bus-search" class="input" placeholder="Search bus, origin, destination..." value="${escapeHtml(query)}" />
            </div>
            <div class="segmented">
              ${['all', 'Government', 'Private']
                .map(
                  (t) =>
                    `<button type="button" class="segmented__btn ${typeFilter === t ? 'is-active' : ''}" data-bus-filter="${t}">
                      ${t === 'all' ? 'All Types' : t}
                    </button>`
                )
                .join('')}
            </div>
          </div>
          <button type="button" id="add-bus-btn" class="btn btn--primary">${icons.plus(16)}<span>Add Bus</span></button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Bus Number</th>
                <th>Type</th>
                <th>Route / Corridor</th>
                <th>Departure</th>
                <th>Driver</th>
                <th>Conductor</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                filtered.length
                  ? filtered
                      .map(
                        (b) => `
                        <tr>
                          <td class="mono font-semibold">${escapeHtml(b.displayCode || b.busNumber)}</td>
                          <td><span class="badge ${b.type === 'Government' ? 'badge--govt' : 'badge--private'}">${escapeHtml(b.type)}</span></td>
                          <td>${escapeHtml(b.origin)} → ${escapeHtml(b.destination)}</td>
                          <td class="tabular">${escapeHtml(b.departureTime)}</td>
                          <td>${escapeHtml(driverName(b.driverId))}</td>
                          <td>${escapeHtml(condName(b.conductorId))}</td>
                          <td><span class="badge ${b.active ? 'badge--success' : 'badge--danger'}">${b.active ? 'Active' : 'Inactive'}</span></td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-view-bus="${escapeHtml(b.id)}" aria-label="View bus">${icons.eye(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-edit-bus="${escapeHtml(b.id)}" aria-label="Edit bus">${icons.edit(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-qr-bus="${escapeHtml(b.id)}" aria-label="View QR">${icons.qr(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-toggle-bus="${escapeHtml(b.id)}">${b.active ? 'Deactivate' : 'Activate'}</button>
                              <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-bus="${escapeHtml(b.id)}" aria-label="Delete bus">${icons.trash(15)}</button>
                            </div>
                          </td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="8" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No buses found matching your search.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#bus-search').addEventListener('input', (e) => {
      query = e.target.value;
      draw();
      const input = root.querySelector('#bus-search');
      input.focus();
      input.setSelectionRange(query.length, query.length);
    });

    root.querySelectorAll('[data-bus-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        typeFilter = btn.dataset.busFilter;
        draw();
      });
    });

    root.querySelector('#add-bus-btn').addEventListener('click', () => openBusFormModal(null, draw));
    root.querySelectorAll('[data-edit-bus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.editBus);
        if (bus) openBusFormModal(bus, draw);
      });
    });
    root.querySelectorAll('[data-view-bus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.viewBus);
        if (bus) openBusViewModal(bus);
      });
    });
    root.querySelectorAll('[data-qr-bus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.qrBus);
        if (bus) openQrPreviewModal(bus, draw);
      });
    });
    root.querySelectorAll('[data-toggle-bus]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await adminToggleBusActive(btn.dataset.toggleBus);
          showToast({ title: 'Bus status updated', type: 'info' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });
    root.querySelectorAll('[data-del-bus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.delBus);
        if (!bus) return;
        showConfirmModal({
          title: 'Delete Bus',
          message: `Remove bus ${bus.displayCode || bus.busNumber} from the fleet? This cannot be undone.`,
          confirmLabel: 'Delete Bus',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteBus(bus.id);
              showToast({ title: 'Bus deleted', message: bus.busNumber, type: 'warning' });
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

function openBusFormModal(bus, refreshFn) {
  const s = getState();
  const isEdit = Boolean(bus);
  const dp = bus?.destinationProgress || {};
  const isPrivateInit = bus?.type === 'Private';

  openModal({
    title: isEdit ? `Edit Bus · ${bus.busNumber}` : 'Add New Bus',
    size: 'lg',
    bodyHtml: `
      <form id="bus-modal-form" class="form-grid">
        <div class="form-field">
          <label class="form-label" for="bf-num">Bus Number<span class="form-label__req">*</span></label>
          <input id="bf-num" name="busNumber" class="input mono" ${isEdit ? 'readonly' : 'required'} value="${escapeHtml(bus?.busNumber || '')}" placeholder="e.g. TN09G3310" />
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-type">Operator Type</label>
          <select id="bf-type" name="type" class="select">
            <option value="Government" ${bus?.type === 'Government' ? 'selected' : ''}>Government</option>
            <option value="Private" ${bus?.type === 'Private' ? 'selected' : ''}>Private</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-origin">Starting Point<span class="form-label__req">*</span></label>
          <input id="bf-origin" name="origin" class="input" required value="${escapeHtml(bus?.origin || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-dest">Destination<span class="form-label__req">*</span></label>
          <input id="bf-dest" name="destination" class="input" required value="${escapeHtml(bus?.destination || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-dep">Departure Time</label>
          <input id="bf-dep" name="departureTime" type="time" class="input" value="${escapeHtml(bus?.departureTime || '08:00')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-route">Assigned Route</label>
          <select id="bf-route" name="routeId" class="select">
            <option value="">None</option>
            ${s.routes.map((r) => `<option value="${escapeHtml(r.id)}" ${bus?.routeId === r.id ? 'selected' : ''}>${escapeHtml(r.name)}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-driver">Assigned Driver (Govt &amp; Private)</label>
          <select id="bf-driver" name="driverId" class="select">
            <option value="">Unassigned</option>
            ${s.drivers.map((d) => `<option value="${escapeHtml(d.id)}" ${bus?.driverId === d.id ? 'selected' : ''}>${escapeHtml(d.fullName)} (${escapeHtml(d.id)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-cond">Assigned Conductor (Govt &amp; Private)</label>
          <select id="bf-cond" name="conductorId" class="select">
            <option value="">Unassigned</option>
            ${s.conductors.map((c) => `<option value="${escapeHtml(c.id)}" ${bus?.conductorId === c.id ? 'selected' : ''}>${escapeHtml(c.fullName)} (${escapeHtml(c.id)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-trip">Trip Status</label>
          <select id="bf-trip" name="tripStatus" class="select">
            ${['On Time', 'Boarding', 'Delayed', 'Completed'].map((st) => `<option value="${st}" ${bus?.tripStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="bf-active">Active Status</label>
          <select id="bf-active" name="active" class="select">
            <option value="true" ${bus?.active !== false ? 'selected' : ''}>Active</option>
            <option value="false" ${bus?.active === false ? 'selected' : ''}>Inactive</option>
          </select>
        </div>

        <div id="bf-private-break-fields" class="form-field form-field--full card card--compact stack-sm" ${isPrivateInit ? '' : 'hidden'}>
          <div>
            <strong class="text-sm">Private Bus Break-Time Stop</strong>
            <p class="text-xs text-muted mt-1">Private buses only display the scheduled Break-Time Stop between origin and destination.</p>
          </div>
          <div class="form-grid">
            <div class="form-field">
              <label class="form-label" for="bf-break-loc">Break Stop Location</label>
              <input id="bf-break-loc" name="breakLocation" class="input" value="${escapeHtml(dp.breakLocation || '')}" placeholder="e.g. Vikravandi Highway Plaza" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-break-time">Break Time</label>
              <input id="bf-break-time" name="breakTime" type="time" class="input" value="${escapeHtml(dp.breakTime || '10:30')}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-break-dur">Break Duration (min)</label>
              <input id="bf-break-dur" name="breakDurationMin" type="number" min="5" max="120" class="input tabular" value="${escapeHtml(dp.breakDurationMin ?? 20)}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-total-dist">Total Distance (km)</label>
              <input id="bf-total-dist" name="totalDistanceKm" type="number" min="1" class="input tabular" value="${escapeHtml(dp.totalDistanceKm ?? 120)}" />
            </div>
            <div class="form-field">
              <label class="form-label" for="bf-eta">Destination ETA</label>
              <input id="bf-eta" name="eta" class="input tabular" value="${escapeHtml(dp.eta || '')}" placeholder="e.g. 15:40" />
            </div>
          </div>
        </div>

        <p id="bf-err" class="form-error form-field--full" hidden></p>
      </form>
    `,
    onMount: (backdrop) => {
      const typeSel = backdrop.querySelector('#bf-type');
      const breakBox = backdrop.querySelector('#bf-private-break-fields');
      typeSel?.addEventListener('change', () => {
        if (breakBox) breakBox.hidden = typeSel.value !== 'Private';
      });
    },
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: isEdit ? 'Save Changes' : 'Add Bus',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#bus-modal-form');
          const err = backdrop.querySelector('#bf-err');
          err.hidden = true;
          try {
            if (!form.busNumber.value.trim() || !form.origin.value.trim() || !form.destination.value.trim()) {
              throw new Error('Bus number, starting point, and destination are required.');
            }
            const isPrivate = form.type.value === 'Private';
            await adminSaveBus(
              {
                busNumber: form.busNumber.value,
                type: form.type.value,
                origin: form.origin.value,
                destination: form.destination.value,
                departureTime: form.departureTime.value,
                routeId: form.routeId.value,
                driverId: form.driverId.value,
                conductorId: form.conductorId.value,
                tripStatus: form.tripStatus.value,
                active: form.active.value === 'true',
                ...(isPrivate
                  ? {
                      breakLocation: form.breakLocation.value,
                      breakTime: form.breakTime.value,
                      breakDurationMin: Number(form.breakDurationMin.value) || 20,
                      totalDistanceKm: Number(form.totalDistanceKm.value) || 120,
                      eta: form.eta.value,
                    }
                  : {}),
              },
              bus?.id || null
            );
            showToast({ title: isEdit ? 'Bus updated' : 'Bus added', type: 'success' });
            refreshFn();
          } catch (e) {
            err.textContent = e.message;
            err.hidden = false;
            return false;
          }
        },
      },
    ],
  });
}

function openBusViewModal(bus) {
  const s = getState();
  const route = s.routes.find((r) => r.id === bus.routeId);
  const driver = s.drivers.find((d) => d.id === bus.driverId);
  const cond = s.conductors.find((c) => c.id === bus.conductorId);
  const dp = bus.destinationProgress;
  openModal({
    title: `Bus Details · ${bus.displayCode || bus.busNumber}`,
    bodyHtml: `
      <div class="kv-list">
        <div><div class="kv-item__label">Operator Type</div><div class="kv-item__value">${escapeHtml(bus.type)}</div></div>
        <div><div class="kv-item__label">Status</div><div class="kv-item__value">${bus.active ? 'Active' : 'Inactive'} · ${escapeHtml(bus.tripStatus)}</div></div>
        <div><div class="kv-item__label">Origin</div><div class="kv-item__value">${escapeHtml(bus.origin)}</div></div>
        <div><div class="kv-item__label">Destination</div><div class="kv-item__value">${escapeHtml(bus.destination)}</div></div>
        <div><div class="kv-item__label">Route</div><div class="kv-item__value">${escapeHtml(route?.name || 'Not assigned')}</div></div>
        <div><div class="kv-item__label">Departure</div><div class="kv-item__value tabular">${escapeHtml(bus.departureTime)}</div></div>
        <div><div class="kv-item__label">Driver</div><div class="kv-item__value">${escapeHtml(driver ? `${driver.fullName} (${driver.id})` : 'Unassigned')}</div></div>
        <div><div class="kv-item__label">Conductor</div><div class="kv-item__value">${escapeHtml(cond ? `${cond.fullName} (${cond.id})` : 'Unassigned')}</div></div>
        ${
          bus.type === 'Private' && dp
            ? `<div style="grid-column: 1 / -1;"><div class="kv-item__label">Break-Time Stop Only</div><div class="kv-item__value">${escapeHtml(dp.breakLocation || 'Scheduled')} · ${escapeHtml(dp.breakTime || '10:30')} (${escapeHtml(dp.breakDurationMin || 20)} min break)</div></div>`
            : ''
        }
      </div>
    `,
    footerButtons: [{ label: 'Close', variant: 'btn--secondary' }],
  });
}

/* ---------- 8.4 Driver Management (Full CRUD) ---------- */
function renderDriversPage(root, navigate) {
  let query = '';
  const draw = () => {
    const s = getState();
    const list = s.drivers.filter((d) => {
      const q = query.trim().toLowerCase();
      return (
        !q ||
        d.id.toLowerCase().includes(q) ||
        d.fullName.toLowerCase().includes(q) ||
        (d.assignedBusNumber || '').toLowerCase().includes(q)
      );
    });

    root.innerHTML = renderAdminShell(
      'drivers',
      `
        <div class="a-toolbar">
          <div class="a-toolbar__filters">
            <div class="search-box">
              <span class="search-box__icon">${icons.search(15)}</span>
              <input id="driver-search" class="input" placeholder="Search driver ID, name, bus..." value="${escapeHtml(query)}" />
            </div>
          </div>
          <button type="button" id="add-driver-btn" class="btn btn--primary">${icons.plus(16)}<span>Add Driver</span></button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Driver ID</th>
                <th>Full Name</th>
                <th>Contact</th>
                <th>Email</th>
                <th>Licence Verification</th>
                <th>Assigned Bus</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                list.length
                  ? list
                      .map(
                        (d) => `
                        <tr>
                          <td class="mono font-semibold">${escapeHtml(d.id)}</td>
                          <td>
                            <div class="staff-row__identity">
                              ${renderStaffAvatar({ photoUrl: d.photoUrl, fullName: d.fullName, size: 36 })}
                              <span>${escapeHtml(d.fullName)}</span>
                            </div>
                          </td>
                          <td class="tabular">${escapeHtml(d.phone)}</td>
                          <td>${escapeHtml(d.email)}</td>
                          <td><span class="badge ${statusBadgeClass(d.licenceStatus)}">${escapeHtml(d.licenceStatus)}</span></td>
                          <td class="mono">${escapeHtml(d.assignedBusNumber || 'Unassigned')}</td>
                          <td><span class="badge ${d.status === 'Active' ? 'badge--success' : 'badge--danger'}">${escapeHtml(d.status)}</span></td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-view-drv="${escapeHtml(d.id)}" aria-label="View driver">${icons.eye(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-edit-drv="${escapeHtml(d.id)}" aria-label="Edit driver">${icons.edit(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-toggle-drv="${escapeHtml(d.id)}">${d.status === 'Active' ? 'Deactivate' : 'Activate'}</button>
                              <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-drv="${escapeHtml(d.id)}" aria-label="Delete driver">${icons.trash(15)}</button>
                            </div>
                          </td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="8" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No drivers found.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#driver-search').addEventListener('input', (e) => {
      query = e.target.value;
      draw();
      const inp = root.querySelector('#driver-search');
      inp.focus();
      inp.setSelectionRange(query.length, query.length);
    });

    root.querySelector('#add-driver-btn').addEventListener('click', () => openDriverModal(null, draw));
    root.querySelectorAll('[data-edit-drv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = getState().drivers.find((x) => x.id === btn.dataset.editDrv);
        if (d) openDriverModal(d, draw);
      });
    });
    root.querySelectorAll('[data-view-drv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = getState().drivers.find((x) => x.id === btn.dataset.viewDrv);
        if (!d) return;
        openModal({
          title: `Driver Profile · ${d.id}`,
          bodyHtml: `
            <div class="stack-md">
              <div class="staff-row__identity">
                ${renderStaffAvatar({ photoUrl: d.photoUrl, fullName: d.fullName, size: 64 })}
                <div>
                  <strong style="font-size:var(--text-base);">${escapeHtml(d.fullName)}</strong>
                  <div class="text-xs text-muted mono mt-1">${escapeHtml(d.id)} · ${escapeHtml(d.status)}</div>
                </div>
              </div>
              <div class="kv-list">
                <div><div class="kv-item__label">Contact Number</div><div class="kv-item__value tabular">${escapeHtml(d.phone)}</div></div>
                <div><div class="kv-item__label">Email</div><div class="kv-item__value">${escapeHtml(d.email)}</div></div>
                <div><div class="kv-item__label">Licence Status</div><div class="kv-item__value">${escapeHtml(d.licenceStatus)}</div></div>
                <div><div class="kv-item__label">Assigned Bus</div><div class="kv-item__value mono">${escapeHtml(d.assignedBusNumber || 'Unassigned')}</div></div>
              </div>
            </div>`,
          footerButtons: [{ label: 'Close', variant: 'btn--secondary' }],
        });
      });
    });
    root.querySelectorAll('[data-toggle-drv]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const d = getState().drivers.find((x) => x.id === btn.dataset.toggleDrv);
        if (!d) return;
        try {
          await adminSaveDriver({ ...d, status: d.status === 'Active' ? 'Inactive' : 'Active' }, d.id);
          showToast({ title: 'Driver status updated', type: 'info' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });
    root.querySelectorAll('[data-del-drv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = getState().drivers.find((x) => x.id === btn.dataset.delDrv);
        if (!d) return;
        showConfirmModal({
          title: 'Delete Driver',
          message: `Permanently delete driver ${d.fullName} (${d.id})? Any assigned bus will be marked unassigned.`,
          confirmLabel: 'Delete Driver',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteDriver(d.id);
              showToast({ title: 'Driver deleted', message: d.id, type: 'warning' });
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

function openDriverModal(driver, refreshFn) {
  const s = getState();
  const isEdit = Boolean(driver);
  openModal({
    title: isEdit ? `Edit Driver · ${driver.id}` : 'Add New Driver',
    size: 'lg',
    bodyHtml: `
      <form id="drv-form" class="form-grid">
        <div class="form-field form-field--full">
          <span class="form-label">Driver Photo</span>
          <div class="photo-upload-box">
            <div id="df-photo-preview">
              ${renderStaffAvatar({ photoUrl: driver?.photoUrl || '', fullName: driver?.fullName || 'Driver', size: 64 })}
            </div>
            <div class="photo-upload-actions">
              <div class="row-wrap">
                <input type="file" id="df-photo-file" accept="image/*" hidden />
                <button type="button" id="df-photo-pick-btn" class="btn btn--secondary btn--sm">${icons.camera(14)}<span>Upload Photo</span></button>
                <button type="button" id="df-photo-clear-btn" class="btn btn--ghost btn--sm">Clear</button>
              </div>
              <input id="df-photo-url" name="photoUrl" class="input text-xs" value="${escapeHtml(driver?.photoUrl || '')}" placeholder="Or paste photo URL (https://...)" />
            </div>
          </div>
        </div>
        <div class="form-field">
          <label class="form-label" for="df-id">Driver ID<span class="form-label__req">*</span></label>
          <input id="df-id" name="id" class="input mono" ${isEdit ? 'readonly' : 'required'} value="${escapeHtml(driver?.id || '')}" placeholder="e.g. DRV-105" />
        </div>
        <div class="form-field">
          <label class="form-label" for="df-name">Full Name<span class="form-label__req">*</span></label>
          <input id="df-name" name="fullName" class="input" required value="${escapeHtml(driver?.fullName || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="df-phone">Contact Number<span class="form-label__req">*</span></label>
          <input id="df-phone" name="phone" class="input" required value="${escapeHtml(driver?.phone || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="df-email">Email ID (Staff Login)<span class="form-label__req">*</span></label>
          <input id="df-email" name="email" type="email" class="input" required value="${escapeHtml(driver?.email || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="df-lic">Licence Verification Status</label>
          <select id="df-lic" name="licenceStatus" class="select">
            ${['Verified', 'Pending', 'Not Verified'].map((st) => `<option value="${st}" ${driver?.licenceStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="df-bus">Assigned Bus</label>
          <select id="df-bus" name="assignedBusNumber" class="select">
            <option value="">Unassigned</option>
            ${s.buses.map((b) => `<option value="${escapeHtml(b.busNumber)}" ${normalizeBusNumber(driver?.assignedBusNumber) === normalizeBusNumber(b.busNumber) ? 'selected' : ''}>${escapeHtml(b.displayCode || b.busNumber)} (${escapeHtml(b.type)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="df-status">Employment Status</label>
          <select id="df-status" name="status" class="select">
            <option value="Active" ${driver?.status !== 'Inactive' ? 'selected' : ''}>Active</option>
            <option value="Inactive" ${driver?.status === 'Inactive' ? 'selected' : ''}>Inactive</option>
          </select>
        </div>
        <p id="df-err" class="form-error form-field--full" hidden></p>
      </form>
    `,
    onMount: (backdrop) => {
      const preview = backdrop.querySelector('#df-photo-preview');
      const fileInp = backdrop.querySelector('#df-photo-file');
      const urlInp = backdrop.querySelector('#df-photo-url');
      const nameInp = backdrop.querySelector('#df-name');
      const errEl = backdrop.querySelector('#df-err');
      const refreshPreview = () => {
        if (preview) {
          preview.innerHTML = renderStaffAvatar({
            photoUrl: urlInp?.value || '',
            fullName: nameInp?.value || 'Driver',
            size: 64,
          });
        }
      };
      backdrop.querySelector('#df-photo-pick-btn')?.addEventListener('click', () => fileInp?.click());
      backdrop.querySelector('#df-photo-clear-btn')?.addEventListener('click', () => {
        if (urlInp) urlInp.value = '';
        if (fileInp) fileInp.value = '';
        refreshPreview();
      });
      urlInp?.addEventListener('input', refreshPreview);
      nameInp?.addEventListener('input', refreshPreview);
      fileInp?.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        errEl.hidden = true;
        try {
          const dataUrl = await compressImageFileToDataUrl(file, { maxSize: 200, maxChars: 90000 });
          if (urlInp) urlInp.value = dataUrl;
          refreshPreview();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      });
    },
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: isEdit ? 'Save Changes' : 'Add Driver',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#drv-form');
          const err = backdrop.querySelector('#df-err');
          err.hidden = true;
          try {
            if (!form.id.value.trim() || !form.fullName.value.trim() || !form.phone.value.trim()) {
              throw new Error('Driver ID, full name, and contact number are required.');
            }
            const photoUrl = String(form.photoUrl.value || '').trim();
            if (photoUrl.length > 100000) {
              throw new Error('Staff photo exceeds size limit. Please upload a smaller image or link.');
            }
            await adminSaveDriver(
              {
                id: form.id.value,
                fullName: form.fullName.value,
                phone: form.phone.value,
                email: form.email.value,
                licenceStatus: form.licenceStatus.value,
                assignedBusNumber: form.assignedBusNumber.value,
                photoUrl,
                status: form.status.value,
              },
              driver?.id || null
            );
            showToast({ title: isEdit ? 'Driver updated' : 'Driver added', type: 'success' });
            refreshFn();
          } catch (e) {
            err.textContent = e.message;
            err.hidden = false;
            return false;
          }
        },
      },
    ],
  });
}

/* ---------- 8.5 Conductor Management (Full CRUD) ---------- */
function renderConductorsPage(root, navigate) {
  let query = '';
  const draw = () => {
    const s = getState();
    const list = s.conductors.filter((c) => {
      const q = query.trim().toLowerCase();
      return (
        !q ||
        c.id.toLowerCase().includes(q) ||
        c.fullName.toLowerCase().includes(q) ||
        (c.assignedBusNumber || '').toLowerCase().includes(q)
      );
    });

    root.innerHTML = renderAdminShell(
      'conductors',
      `
        <div class="a-toolbar">
          <div class="a-toolbar__filters">
            <div class="search-box">
              <span class="search-box__icon">${icons.search(15)}</span>
              <input id="cond-search" class="input" placeholder="Search conductor ID, name, bus..." value="${escapeHtml(query)}" />
            </div>
          </div>
          <button type="button" id="add-cond-btn" class="btn btn--primary">${icons.plus(16)}<span>Add Conductor</span></button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Conductor ID</th>
                <th>Full Name</th>
                <th>Contact</th>
                <th>Email</th>
                <th>Assigned Bus</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                list.length
                  ? list
                      .map(
                        (c) => `
                        <tr>
                          <td class="mono font-semibold">${escapeHtml(c.id)}</td>
                          <td>
                            <div class="staff-row__identity">
                              ${renderStaffAvatar({ photoUrl: c.photoUrl, fullName: c.fullName, size: 36 })}
                              <span>${escapeHtml(c.fullName)}</span>
                            </div>
                          </td>
                          <td class="tabular">${escapeHtml(c.phone)}</td>
                          <td>${escapeHtml(c.email)}</td>
                          <td class="mono">${escapeHtml(c.assignedBusNumber || 'Unassigned')}</td>
                          <td><span class="badge ${c.status === 'Active' ? 'badge--success' : 'badge--danger'}">${escapeHtml(c.status)}</span></td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-view-cnd="${escapeHtml(c.id)}" aria-label="View conductor">${icons.eye(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-edit-cnd="${escapeHtml(c.id)}" aria-label="Edit conductor">${icons.edit(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" data-toggle-cnd="${escapeHtml(c.id)}">${c.status === 'Active' ? 'Deactivate' : 'Activate'}</button>
                              <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-cnd="${escapeHtml(c.id)}" aria-label="Delete conductor">${icons.trash(15)}</button>
                            </div>
                          </td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No conductors found.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#cond-search').addEventListener('input', (e) => {
      query = e.target.value;
      draw();
      const inp = root.querySelector('#cond-search');
      inp.focus();
      inp.setSelectionRange(query.length, query.length);
    });

    root.querySelector('#add-cond-btn').addEventListener('click', () => openConductorModal(null, draw));
    root.querySelectorAll('[data-edit-cnd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = getState().conductors.find((x) => x.id === btn.dataset.editCnd);
        if (c) openConductorModal(c, draw);
      });
    });
    root.querySelectorAll('[data-view-cnd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = getState().conductors.find((x) => x.id === btn.dataset.viewCnd);
        if (!c) return;
        openModal({
          title: `Conductor Profile · ${c.id}`,
          bodyHtml: `
            <div class="stack-md">
              <div class="staff-row__identity">
                ${renderStaffAvatar({ photoUrl: c.photoUrl, fullName: c.fullName, size: 64 })}
                <div>
                  <strong style="font-size:var(--text-base);">${escapeHtml(c.fullName)}</strong>
                  <div class="text-xs text-muted mono mt-1">${escapeHtml(c.id)} · ${escapeHtml(c.status)}</div>
                </div>
              </div>
              <div class="kv-list">
                <div><div class="kv-item__label">Contact Number</div><div class="kv-item__value tabular">${escapeHtml(c.phone)}</div></div>
                <div><div class="kv-item__label">Email</div><div class="kv-item__value">${escapeHtml(c.email)}</div></div>
                <div><div class="kv-item__label">Assigned Bus</div><div class="kv-item__value mono">${escapeHtml(c.assignedBusNumber || 'Unassigned')}</div></div>
              </div>
            </div>`,
          footerButtons: [{ label: 'Close', variant: 'btn--secondary' }],
        });
      });
    });
    root.querySelectorAll('[data-toggle-cnd]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const c = getState().conductors.find((x) => x.id === btn.dataset.toggleCnd);
        if (!c) return;
        try {
          await adminSaveConductor({ ...c, status: c.status === 'Active' ? 'Inactive' : 'Active' }, c.id);
          showToast({ title: 'Conductor status updated', type: 'info' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });
    root.querySelectorAll('[data-del-cnd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = getState().conductors.find((x) => x.id === btn.dataset.delCnd);
        if (!c) return;
        showConfirmModal({
          title: 'Delete Conductor',
          message: `Permanently delete conductor ${c.fullName} (${c.id})?`,
          confirmLabel: 'Delete Conductor',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteConductor(c.id);
              showToast({ title: 'Conductor deleted', message: c.id, type: 'warning' });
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

function openConductorModal(cond, refreshFn) {
  const s = getState();
  const isEdit = Boolean(cond);
  openModal({
    title: isEdit ? `Edit Conductor · ${cond.id}` : 'Add New Conductor',
    size: 'lg',
    bodyHtml: `
      <form id="cnd-form" class="form-grid">
        <div class="form-field form-field--full">
          <span class="form-label">Conductor Photo</span>
          <div class="photo-upload-box">
            <div id="cf-photo-preview">
              ${renderStaffAvatar({ photoUrl: cond?.photoUrl || '', fullName: cond?.fullName || 'Conductor', size: 64 })}
            </div>
            <div class="photo-upload-actions">
              <div class="row-wrap">
                <input type="file" id="cf-photo-file" accept="image/*" hidden />
                <button type="button" id="cf-photo-pick-btn" class="btn btn--secondary btn--sm">${icons.camera(14)}<span>Upload Photo</span></button>
                <button type="button" id="cf-photo-clear-btn" class="btn btn--ghost btn--sm">Clear</button>
              </div>
              <input id="cf-photo-url" name="photoUrl" class="input text-xs" value="${escapeHtml(cond?.photoUrl || '')}" placeholder="Or paste photo URL (https://...)" />
            </div>
          </div>
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-id">Conductor ID<span class="form-label__req">*</span></label>
          <input id="cf-id" name="id" class="input mono" ${isEdit ? 'readonly' : 'required'} value="${escapeHtml(cond?.id || '')}" placeholder="e.g. CND-205" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-name">Full Name<span class="form-label__req">*</span></label>
          <input id="cf-name" name="fullName" class="input" required value="${escapeHtml(cond?.fullName || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-phone">Contact Number<span class="form-label__req">*</span></label>
          <input id="cf-phone" name="phone" class="input" required value="${escapeHtml(cond?.phone || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-email">Email ID (Staff Login)<span class="form-label__req">*</span></label>
          <input id="cf-email" name="email" type="email" class="input" required value="${escapeHtml(cond?.email || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-bus">Assigned Bus</label>
          <select id="cf-bus" name="assignedBusNumber" class="select">
            <option value="">Unassigned</option>
            ${s.buses.map((b) => `<option value="${escapeHtml(b.busNumber)}" ${normalizeBusNumber(cond?.assignedBusNumber) === normalizeBusNumber(b.busNumber) ? 'selected' : ''}>${escapeHtml(b.displayCode || b.busNumber)} (${escapeHtml(b.type)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="cf-status">Employment Status</label>
          <select id="cf-status" name="status" class="select">
            <option value="Active" ${cond?.status !== 'Inactive' ? 'selected' : ''}>Active</option>
            <option value="Inactive" ${cond?.status === 'Inactive' ? 'selected' : ''}>Inactive</option>
          </select>
        </div>
        <p id="cf-err" class="form-error form-field--full" hidden></p>
      </form>
    `,
    onMount: (backdrop) => {
      const preview = backdrop.querySelector('#cf-photo-preview');
      const fileInp = backdrop.querySelector('#cf-photo-file');
      const urlInp = backdrop.querySelector('#cf-photo-url');
      const nameInp = backdrop.querySelector('#cf-name');
      const errEl = backdrop.querySelector('#cf-err');
      const refreshPreview = () => {
        if (preview) {
          preview.innerHTML = renderStaffAvatar({
            photoUrl: urlInp?.value || '',
            fullName: nameInp?.value || 'Conductor',
            size: 64,
          });
        }
      };
      backdrop.querySelector('#cf-photo-pick-btn')?.addEventListener('click', () => fileInp?.click());
      backdrop.querySelector('#cf-photo-clear-btn')?.addEventListener('click', () => {
        if (urlInp) urlInp.value = '';
        if (fileInp) fileInp.value = '';
        refreshPreview();
      });
      urlInp?.addEventListener('input', refreshPreview);
      nameInp?.addEventListener('input', refreshPreview);
      fileInp?.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        errEl.hidden = true;
        try {
          const dataUrl = await compressImageFileToDataUrl(file, { maxSize: 200, maxChars: 90000 });
          if (urlInp) urlInp.value = dataUrl;
          refreshPreview();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      });
    },
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: isEdit ? 'Save Changes' : 'Add Conductor',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#cnd-form');
          const err = backdrop.querySelector('#cf-err');
          err.hidden = true;
          try {
            if (!form.id.value.trim() || !form.fullName.value.trim() || !form.phone.value.trim()) {
              throw new Error('Conductor ID, full name, and contact number are required.');
            }
            const photoUrl = String(form.photoUrl.value || '').trim();
            if (photoUrl.length > 100000) {
              throw new Error('Staff photo exceeds size limit. Please upload a smaller image or link.');
            }
            await adminSaveConductor(
              {
                id: form.id.value,
                fullName: form.fullName.value,
                phone: form.phone.value,
                email: form.email.value,
                assignedBusNumber: form.assignedBusNumber.value,
                photoUrl,
                status: form.status.value,
                verificationStatus: cond?.verificationStatus || 'Verified',
              },
              cond?.id || null
            );
            showToast({ title: isEdit ? 'Conductor updated' : 'Conductor added', type: 'success' });
            refreshFn();
          } catch (e) {
            err.textContent = e.message;
            err.hidden = false;
            return false;
          }
        },
      },
    ],
  });
}

/* ---------- 8.6 Route Management (CRUD + Stop Add/Edit/Delete/Reorder) ---------- */
function renderRoutesPage(root, navigate) {
  const draw = () => {
    const routes = getState().routes;
    root.innerHTML = renderAdminShell(
      'routes',
      `
        <div class="a-toolbar">
          <p class="text-sm text-muted">Manage routes and reorder ordered stops for passenger timelines.</p>
          <button type="button" id="add-route-btn" class="btn btn--primary">${icons.plus(16)}<span>Add Route</span></button>
        </div>

        <div class="stack-md">
          ${routes
            .map(
              (route) => `
              <section class="card stack-sm">
                <div class="row-between" style="flex-wrap:wrap;">
                  <div>
                    <h2 class="card__title">${escapeHtml(route.name)}</h2>
                    <div class="meta-line mt-1">
                      <span>${escapeHtml(route.origin)} → ${escapeHtml(route.destination)}</span>
                      <span aria-hidden="true">·</span>
                      <span class="tabular">${escapeHtml(route.distanceKm)} km</span>
                      <span aria-hidden="true">·</span>
                      <span class="tabular">${route.stops.length} stops</span>
                    </div>
                  </div>
                  <div class="row-wrap">
                    <button type="button" class="btn btn--secondary btn--sm" data-manage-stops="${escapeHtml(route.id)}">Manage Stops</button>
                    <button type="button" class="btn btn--ghost btn--sm" data-edit-route="${escapeHtml(route.id)}">${icons.edit(15)}</button>
                    <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-route="${escapeHtml(route.id)}">${icons.trash(15)}</button>
                  </div>
                </div>
                <div class="stops-preview text-xs">
                  ${route.stops.map((st, idx) => `<span>${escapeHtml(st.name)}</span>${idx < route.stops.length - 1 ? '<span class="stops-preview__sep">→</span>' : ''}`).join('')}
                </div>
              </section>`
            )
            .join('')}
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#add-route-btn').addEventListener('click', () => openRouteFormModal(null, draw));
    root.querySelectorAll('[data-edit-route]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = getState().routes.find((x) => x.id === btn.dataset.editRoute);
        if (r) openRouteFormModal(r, draw);
      });
    });
    root.querySelectorAll('[data-manage-stops]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = getState().routes.find((x) => x.id === btn.dataset.manageStops);
        if (r) openStopsModal(r, draw);
      });
    });
    root.querySelectorAll('[data-del-route]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = getState().routes.find((x) => x.id === btn.dataset.delRoute);
        if (!r) return;
        showConfirmModal({
          title: 'Delete Route',
          message: `Delete route "${r.name}"?`,
          confirmLabel: 'Delete Route',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteRoute(r.id);
              showToast({ title: 'Route deleted', type: 'warning' });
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

function openRouteFormModal(route, refreshFn) {
  const isEdit = Boolean(route);
  openModal({
    title: isEdit ? 'Edit Route' : 'Add New Route',
    bodyHtml: `
      <form id="route-form" class="form-grid">
        <div class="form-field form-field--full">
          <label class="form-label" for="rf-name">Route Name<span class="form-label__req">*</span></label>
          <input id="rf-name" name="name" class="input" required value="${escapeHtml(route?.name || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rf-origin">Origin<span class="form-label__req">*</span></label>
          <input id="rf-origin" name="origin" class="input" required value="${escapeHtml(route?.origin || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rf-dest">Destination<span class="form-label__req">*</span></label>
          <input id="rf-dest" name="destination" class="input" required value="${escapeHtml(route?.destination || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="rf-dist">Total Distance (km)</label>
          <input id="rf-dist" name="distanceKm" type="number" min="1" class="input tabular" value="${escapeHtml(route?.distanceKm || 25)}" />
        </div>
      </form>
    `,
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: isEdit ? 'Save Route' : 'Create Route',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#route-form');
          if (!form.name.value.trim() || !form.origin.value.trim() || !form.destination.value.trim()) {
            showToast({ title: 'Missing fields', message: 'Complete route name, origin, and destination.', type: 'warning' });
            return false;
          }
          const stops = route?.stops || [
            { id: `st-${Date.now()}-1`, name: form.origin.value.trim(), state: 'current', distanceKm: 0, eta: '08:00' },
            { id: `st-${Date.now()}-2`, name: form.destination.value.trim(), state: 'upcoming', distanceKm: Number(form.distanceKm.value) || 0, eta: '09:00' },
          ];
          try {
            await adminSaveRoute(
              {
                name: form.name.value,
                origin: form.origin.value,
                destination: form.destination.value,
                distanceKm: Number(form.distanceKm.value) || 0,
                stops,
              },
              route?.id || null
            );
            showToast({ title: isEdit ? 'Route updated' : 'Route created', type: 'success' });
            refreshFn();
          } catch (err) {
            showToast({ title: 'Save failed', message: err.message, type: 'danger' });
            return false;
          }
        },
      },
    ],
  });
}

function openStopsModal(route, refreshFn) {
  let workingStops = structuredClone(route.stops || []);

  openModal({
    title: `Manage Stops · ${route.name}`,
    size: 'lg',
    bodyHtml: `<div id="stops-modal-body" class="stack-md"></div>`,
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: 'Save Stop Order',
        variant: 'btn--primary',
        onClick: async () => {
          try {
            await adminSaveRoute({ ...route, stops: workingStops }, route.id);
            showToast({ title: 'Stops saved', message: `${workingStops.length} stops updated.`, type: 'success' });
            refreshFn();
          } catch (err) {
            showToast({ title: 'Save failed', message: err.message, type: 'danger' });
            return false;
          }
        },
      },
    ],
    onMount: (backdrop) => {
      const container = backdrop.querySelector('#stops-modal-body');
      const renderEditor = () => {
        container.innerHTML = `
          <div class="stack-sm">
            ${workingStops
              .map(
                (st, idx) => `
                <div class="stop-editor-row">
                  <span class="stop-editor-row__order">${idx + 1}</span>
                  <input class="input" data-stop-name="${idx}" value="${escapeHtml(st.name)}" aria-label="Stop name ${idx + 1}" />
                  <input class="input tabular" data-stop-eta="${idx}" value="${escapeHtml(st.eta || '')}" placeholder="ETA" aria-label="Stop ETA ${idx + 1}" />
                  <div class="table__actions">
                    <button type="button" class="btn btn--ghost btn--sm" data-move-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="Move stop up">${icons.arrowUp(14)}</button>
                    <button type="button" class="btn btn--ghost btn--sm" data-move-down="${idx}" ${idx === workingStops.length - 1 ? 'disabled' : ''} aria-label="Move stop down">${icons.arrowDown(14)}</button>
                    <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-remove-stop="${idx}" aria-label="Delete stop">${icons.trash(14)}</button>
                  </div>
                </div>`
              )
              .join('')}
          </div>
          <div class="row-wrap" style="padding-top:8px; border-top:1px solid var(--color-border);">
            <input id="new-stop-name" class="input" style="flex:1; min-width:180px;" placeholder="Add new stop name..." />
            <input id="new-stop-eta" class="input tabular" style="width:110px;" placeholder="ETA e.g. 09:15" />
            <button type="button" id="add-stop-btn" class="btn btn--secondary">${icons.plus(15)}<span>Add Stop</span></button>
          </div>
        `;

        container.querySelectorAll('[data-stop-name]').forEach((inp) => {
          inp.addEventListener('input', () => {
            workingStops[Number(inp.dataset.stopName)].name = inp.value;
          });
        });
        container.querySelectorAll('[data-stop-eta]').forEach((inp) => {
          inp.addEventListener('input', () => {
            workingStops[Number(inp.dataset.stopEta)].eta = inp.value;
          });
        });
        container.querySelectorAll('[data-move-up]').forEach((b) => {
          b.addEventListener('click', () => {
            const i = Number(b.dataset.moveUp);
            [workingStops[i - 1], workingStops[i]] = [workingStops[i], workingStops[i - 1]];
            renderEditor();
          });
        });
        container.querySelectorAll('[data-move-down]').forEach((b) => {
          b.addEventListener('click', () => {
            const i = Number(b.dataset.moveDown);
            [workingStops[i + 1], workingStops[i]] = [workingStops[i], workingStops[i + 1]];
            renderEditor();
          });
        });
        container.querySelectorAll('[data-remove-stop]').forEach((b) => {
          b.addEventListener('click', () => {
            workingStops.splice(Number(b.dataset.removeStop), 1);
            renderEditor();
          });
        });
        container.querySelector('#add-stop-btn').addEventListener('click', () => {
          const name = container.querySelector('#new-stop-name').value.trim();
          const eta = container.querySelector('#new-stop-eta').value.trim();
          if (!name) return;
          workingStops.push({
            id: `st-${Date.now()}`,
            name,
            eta: eta || 'TBD',
            state: 'upcoming',
            distanceKm: null,
          });
          renderEditor();
        });
      };

      renderEditor();
    },
  });
}

/* ---------- 8.7 QR Code Management (Generated SVG + Custom QR Photos) ---------- */
function renderQrVisualHtml(bus) {
  const customUrl = String(bus?.qrPhotoUrl || '').trim();
  if (customUrl) {
    return `<img class="qr-photo-img" src="${escapeHtml(customUrl)}" alt="QR Code photo for ${escapeHtml(bus.displayCode || bus.busNumber)}" />`;
  }
  return generateBusQrSvg(bus.busNumber, bus.type);
}

function downloadBusQrAsset(bus) {
  const customUrl = String(bus?.qrPhotoUrl || '').trim();
  if (customUrl && customUrl.startsWith('data:')) {
    const ext = customUrl.includes('image/png') ? 'png' : 'jpg';
    downloadDataUrlFile(`goroute-qr-${bus.busNumber}.${ext}`, customUrl);
    showToast({ title: 'QR photo downloaded', message: `goroute-qr-${bus.busNumber}.${ext}`, type: 'success' });
    return;
  }
  if (customUrl) {
    downloadDataUrlFile(`goroute-qr-${bus.busNumber}`, customUrl);
    showToast({ title: 'QR photo download started', message: bus.displayCode || bus.busNumber, type: 'success' });
    return;
  }
  downloadTextFile(`goroute-qr-${bus.busNumber}.svg`, generateBusQrSvg(bus.busNumber, bus.type), 'image/svg+xml');
  showToast({ title: 'QR downloaded', message: `goroute-qr-${bus.busNumber}.svg`, type: 'success' });
}

function renderQrCodesPage(root, navigate) {
  const draw = () => {
    const buses = getState().buses;
    root.innerHTML = renderAdminShell(
      'qr-codes',
      `
        <div class="a-toolbar">
          <p class="text-sm text-muted">Each QR code uniquely identifies its assigned bus for passenger lookup. Upload a custom QR photo or use the auto-generated bus QR.</p>
        </div>

        <div class="qr-grid">
          ${buses
            .map(
              (b) => `
              <article class="qr-card">
                <div class="row-between">
                  <div>
                    <div class="mono font-semibold">${escapeHtml(b.displayCode || b.busNumber)}</div>
                    <div class="text-xs text-muted">${escapeHtml(b.type)} · ${escapeHtml(b.origin)}</div>
                  </div>
                  <div class="row-wrap" style="gap:4px;">
                    ${b.qrPhotoUrl ? `<span class="badge badge--neutral">Custom QR Photo</span>` : ''}
                    <span class="badge ${b.qrActive ? 'badge--success' : 'badge--danger'}">${b.qrActive ? 'Active' : 'Inactive'}</span>
                  </div>
                </div>
                <div class="qr-preview">
                  ${renderQrVisualHtml(b)}
                </div>
                <div class="row-wrap">
                  <button type="button" class="btn btn--secondary btn--sm" data-view-qr="${escapeHtml(b.id)}">View</button>
                  <button type="button" class="btn btn--secondary btn--sm" data-upload-qr="${escapeHtml(b.id)}">${icons.camera(14)}<span>QR Photo</span></button>
                  <button type="button" class="btn btn--primary btn--sm" data-dl-qr="${escapeHtml(b.id)}">${icons.download(14)}<span>Download</span></button>
                  <button type="button" class="btn btn--ghost btn--sm" data-toggle-qr="${escapeHtml(b.id)}">${b.qrActive ? 'Deactivate' : 'Activate'}</button>
                </div>
              </article>`
            )
            .join('')}
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelectorAll('[data-view-qr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.viewQr);
        if (bus) openQrPreviewModal(bus, draw);
      });
    });

    root.querySelectorAll('[data-upload-qr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.uploadQr);
        if (bus) openQrPreviewModal(bus, draw);
      });
    });

    root.querySelectorAll('[data-dl-qr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bus = getState().buses.find((b) => b.id === btn.dataset.dlQr);
        if (bus) downloadBusQrAsset(bus);
      });
    });

    root.querySelectorAll('[data-toggle-qr]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await adminToggleQr(btn.dataset.toggleQr);
          showToast({ title: 'QR status updated', type: 'info' });
          draw();
        } catch (err) {
          showToast({ title: 'Update failed', message: err.message, type: 'danger' });
        }
      });
    });
  };

  draw();
}

function openQrPreviewModal(bus, refreshFn) {
  let workingPhotoUrl = String(bus.qrPhotoUrl || '').trim();

  openModal({
    title: `QR Code · ${bus.displayCode || bus.busNumber}`,
    bodyHtml: `
      <div class="stack-md">
        <div class="stack-sm" style="align-items:center; text-align:center;">
          <div id="qr-modal-preview" class="qr-preview" style="width:240px;">${renderQrVisualHtml(bus)}</div>
          <p class="text-sm text-muted">Encodes payload <code class="mono">GOROUTE:${escapeHtml(bus.busNumber)}</code></p>
          <span class="badge ${bus.qrActive ? 'badge--success' : 'badge--danger'}">${bus.qrActive ? 'QR Active' : 'QR Inactive'}</span>
        </div>

        <div class="photo-upload-box">
          <div class="photo-upload-actions">
            <span class="form-label text-xs">QR Photo Option</span>
            <div class="row-wrap">
              <input type="file" id="qr-photo-file" accept="image/*" hidden />
              <button type="button" id="qr-photo-pick-btn" class="btn btn--secondary btn--sm">${icons.camera(14)}<span>Upload QR Photo</span></button>
              <button type="button" id="qr-photo-reset-btn" class="btn btn--ghost btn--sm">Reset to Auto QR</button>
            </div>
            <input id="qr-photo-url" class="input text-xs" value="${escapeHtml(workingPhotoUrl)}" placeholder="Or paste QR image URL (https://...)" />
            <p id="qr-photo-err" class="form-error" hidden></p>
          </div>
        </div>
      </div>
    `,
    onMount: (backdrop) => {
      const previewBox = backdrop.querySelector('#qr-modal-preview');
      const fileInp = backdrop.querySelector('#qr-photo-file');
      const urlInp = backdrop.querySelector('#qr-photo-url');
      const errEl = backdrop.querySelector('#qr-photo-err');

      const updatePreview = (url) => {
        const candidate = String(url || '').trim();
        workingPhotoUrl = candidate && isSafeImageUrl(candidate) ? candidate : '';
        if (previewBox) {
          previewBox.innerHTML = workingPhotoUrl
            ? `<img class="qr-photo-img" src="${escapeHtml(workingPhotoUrl)}" alt="QR Code photo for ${escapeHtml(bus.displayCode || bus.busNumber)}" />`
            : generateBusQrSvg(bus.busNumber, bus.type);
        }
      };

      backdrop.querySelector('#qr-photo-pick-btn')?.addEventListener('click', () => fileInp?.click());
      backdrop.querySelector('#qr-photo-reset-btn')?.addEventListener('click', () => {
        if (urlInp) urlInp.value = '';
        if (fileInp) fileInp.value = '';
        updatePreview('');
      });
      urlInp?.addEventListener('input', () => updatePreview(urlInp.value));
      fileInp?.addEventListener('change', async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        errEl.hidden = true;
        try {
          const dataUrl = await compressImageFileToDataUrl(file, { maxSize: 320, maxChars: 90000 });
          if (urlInp) urlInp.value = dataUrl;
          updatePreview(dataUrl);
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      });
    },
    footerButtons: [
      { label: 'Close', variant: 'btn--secondary' },
      {
        label: bus.qrActive ? 'Deactivate' : 'Activate',
        variant: 'btn--secondary',
        onClick: async () => {
          try {
            await adminToggleQr(bus.id);
            showToast({ title: 'QR status updated', type: 'info' });
            refreshFn?.();
          } catch (err) {
            showToast({ title: 'Update failed', message: err.message, type: 'danger' });
            return false;
          }
        },
      },
      {
        label: 'Download',
        variant: 'btn--secondary',
        onClick: () => {
          downloadBusQrAsset({ ...bus, qrPhotoUrl: workingPhotoUrl });
          return false;
        },
      },
      {
        label: 'Save QR Photo',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const errEl = backdrop.querySelector('#qr-photo-err');
          errEl.hidden = true;
          try {
            const val = String(backdrop.querySelector('#qr-photo-url')?.value || '').trim();
            if (val && !isSafeImageUrl(val)) {
              throw new Error('Enter a valid https:// image link or upload an image file.');
            }
            if (val.length > 100000) {
              throw new Error('QR photo exceeds size limit. Choose a smaller image.');
            }
            await adminSaveBusQrPhoto(bus.id, val);
            showToast({
              title: val ? 'QR photo saved' : 'Reset to auto-generated QR',
              message: bus.displayCode || bus.busNumber,
              type: 'success',
            });
            refreshFn?.();
          } catch (err) {
            errEl.textContent = err.message;
            errEl.hidden = false;
            return false;
          }
        },
      },
    ],
  });
}

/* ---------- 8.8 Staff Assignments (Conflict Prevention for Govt & Private) ---------- */
function renderAssignmentsPage(root, navigate) {
  const draw = () => {
    const s = getState();
    const busObj = (num) => s.buses.find((b) => normalizeBusNumber(b.busNumber) === normalizeBusNumber(num));
    const driverName = (id) => s.drivers.find((d) => d.id === id)?.fullName || id || 'Unassigned';
    const condName = (id) => s.conductors.find((c) => c.id === id)?.fullName || id || 'Unassigned';

    root.innerHTML = renderAdminShell(
      'assignments',
      `
        <div class="a-toolbar">
          <p class="text-sm text-muted">Assign both drivers and conductors to government and private buses with automatic date-conflict prevention.</p>
          <button type="button" id="add-asn-btn" class="btn btn--primary">${icons.plus(16)}<span>New Assignment</span></button>
        </div>

        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Bus</th>
                <th>Type</th>
                <th>Driver</th>
                <th>Conductor</th>
                <th>Dates</th>
                <th>Notes</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                s.assignments.length
                  ? s.assignments
                      .map((a) => {
                        const b = busObj(a.busNumber);
                        return `
                        <tr>
                          <td class="mono text-xs">${escapeHtml(a.id)}</td>
                          <td class="mono font-semibold">${escapeHtml(b?.displayCode || a.busNumber)}</td>
                          <td><span class="badge ${b?.type === 'Private' ? 'badge--private' : 'badge--govt'}">${escapeHtml(b?.type || 'Scheduled')}</span></td>
                          <td>${escapeHtml(driverName(a.driverId))}</td>
                          <td>${escapeHtml(condName(a.conductorId))}</td>
                          <td class="tabular text-xs">${escapeHtml(a.startDate)} → ${escapeHtml(a.endDate)}</td>
                          <td class="text-xs text-muted">${escapeHtml(a.notes || '—')}</td>
                          <td>
                            <div class="table__actions">
                              <button type="button" class="btn btn--ghost btn--sm" data-edit-asn="${escapeHtml(a.id)}">${icons.edit(15)}</button>
                              <button type="button" class="btn btn--ghost btn--sm" style="color:var(--color-danger);" data-del-asn="${escapeHtml(a.id)}">${icons.trash(15)}</button>
                            </div>
                          </td>
                        </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="8" style="text-align:center; padding:32px; color:var(--color-text-secondary);">No staff assignments yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      `
    );

    wireShellControls(root, navigate);

    root.querySelector('#add-asn-btn').addEventListener('click', () => openAssignmentModal(null, draw));
    root.querySelectorAll('[data-edit-asn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = getState().assignments.find((x) => x.id === btn.dataset.editAsn);
        if (a) openAssignmentModal(a, draw);
      });
    });
    root.querySelectorAll('[data-del-asn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        showConfirmModal({
          title: 'Remove Assignment',
          message: `Delete staff assignment ${btn.dataset.delAsn}?`,
          confirmLabel: 'Remove',
          variant: 'btn--danger',
          onConfirm: async () => {
            try {
              await adminDeleteAssignment(btn.dataset.delAsn);
              showToast({ title: 'Assignment removed', type: 'warning' });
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

function openAssignmentModal(assignment, refreshFn) {
  const s = getState();
  const isEdit = Boolean(assignment);
  openModal({
    title: isEdit ? `Edit Assignment · ${assignment.id}` : 'Create Staff Assignment',
    bodyHtml: `
      <form id="asn-form" class="form-grid">
        <div class="form-field form-field--full">
          <label class="form-label" for="af-bus">Bus (Government or Private)<span class="form-label__req">*</span></label>
          <select id="af-bus" name="busNumber" class="select" required>
            ${s.buses.map((b) => `<option value="${escapeHtml(b.busNumber)}" ${normalizeBusNumber(assignment?.busNumber) === normalizeBusNumber(b.busNumber) ? 'selected' : ''}>${escapeHtml(b.displayCode || b.busNumber)} · ${escapeHtml(b.type)}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="af-drv">Driver<span class="form-label__req">*</span></label>
          <select id="af-drv" name="driverId" class="select" required>
            ${s.drivers.map((d) => `<option value="${escapeHtml(d.id)}" ${assignment?.driverId === d.id ? 'selected' : ''}>${escapeHtml(d.fullName)} (${escapeHtml(d.id)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="af-cnd">Conductor<span class="form-label__req">*</span></label>
          <select id="af-cnd" name="conductorId" class="select" required>
            ${s.conductors.map((c) => `<option value="${escapeHtml(c.id)}" ${assignment?.conductorId === c.id ? 'selected' : ''}>${escapeHtml(c.fullName)} (${escapeHtml(c.id)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="af-start">Start Date</label>
          <input id="af-start" name="startDate" type="date" class="input" value="${escapeHtml(assignment?.startDate || todayISO())}" />
        </div>
        <div class="form-field">
          <label class="form-label" for="af-end">End Date</label>
          <input id="af-end" name="endDate" type="date" class="input" value="${escapeHtml(assignment?.endDate || todayISO())}" />
        </div>
        <div class="form-field form-field--full">
          <label class="form-label" for="af-notes">Notes</label>
          <input id="af-notes" name="notes" class="input" value="${escapeHtml(assignment?.notes || '')}" placeholder="Optional shift details..." />
        </div>
        <div id="af-err" class="alert alert--danger form-field--full" hidden></div>
      </form>
    `,
    footerButtons: [
      { label: 'Cancel', variant: 'btn--secondary' },
      {
        label: isEdit ? 'Update Assignment' : 'Assign Crew',
        variant: 'btn--primary',
        onClick: async (backdrop) => {
          const form = backdrop.querySelector('#asn-form');
          const err = backdrop.querySelector('#af-err');
          err.hidden = true;
          try {
            await adminSaveAssignment(
              {
                busNumber: form.busNumber.value,
                driverId: form.driverId.value,
                conductorId: form.conductorId.value,
                startDate: form.startDate.value,
                endDate: form.endDate.value,
                notes: form.notes.value,
              },
              assignment?.id || null
            );
            showToast({ title: isEdit ? 'Assignment updated' : 'Crew assigned', type: 'success' });
            refreshFn();
          } catch (e) {
            err.textContent = e.message;
            err.hidden = false;
            return false;
          }
        },
      },
    ],
  });
}

/* ---------- 8.9 Contact Messages Inbox ---------- */
function renderContactMessagesPage(root, navigate) {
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

/* ---------- 8.10 Online Ticket Bookings & Seat Release ---------- */
function renderBookingsPage(root, navigate) {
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

/* ---------- GoRoute Live Database (Tables 1–4: Staff, Admin, Bus, Ticket) ---------- */
function renderDatabaseOverviewPage(root, navigate) {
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
