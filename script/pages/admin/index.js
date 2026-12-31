/**
 * GoRoute Admin Portal Barrel & Section Dispatcher
 */
import { hydrateAdminState, logoutAdminSession } from '../../core/api.js';
import { getAdminSession } from '../../core/store.js';
import { renderAssignmentsPage } from './assignments.js';
import { renderBookingsPage } from './bookings.js';
import { renderBusesPage } from './buses.js';
import { renderConductorsPage } from './conductors.js';
import { renderAdminDashboard } from './dashboard.js';
import { renderDatabaseOverviewPage } from './database.js';
import { renderDriversPage } from './drivers.js';
import { renderAdminLoginPage } from './login.js';
import { renderContactMessagesPage } from './messages.js';
import { renderQrCodesPage } from './qr-codes.js';
import { renderRoutesPage } from './routes.js';
import { getHydratedAdminId, setHydratedAdminId } from './shared.js';

export { renderAdminLoginPage };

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
    setHydratedAdminId(null);
    navigate('#/');
    return;
  }

  renderAdminView(root, section, navigate);

  if (getHydratedAdminId() !== admin.adminId) {
    setHydratedAdminId(admin.adminId);
    hydrateAdminState()
      .then(() => {
        if (getAdminSession()?.adminId === admin.adminId) {
          renderAdminView(root, section, navigate);
        }
      })
      .catch((err) => {
        setHydratedAdminId(null);
        if (err?.status === 401 || err?.status === 403) {
          logoutAdminSession();
          navigate('#/');
        }
      });
  }
}
