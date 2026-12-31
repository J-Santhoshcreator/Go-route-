/**
 * GoRoute Admin Portal Shared Shell & Session Controls
 */
import { logoutAdminSession } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getAdminSession, getState } from '../../core/store.js';
import { renderBrand, showToast } from '../../core/ui.js';
import { escapeHtml } from '../../core/utils.js';

export const SIDEBAR_ITEMS = [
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

export const PAGE_TITLES = {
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

let hydratedAdminId = null;

export function getHydratedAdminId() {
  return hydratedAdminId;
}

export function setHydratedAdminId(id) {
  hydratedAdminId = id;
}

export function renderAdminShell(activeKey, contentHtml) {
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

export function wireShellControls(root, navigate) {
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
