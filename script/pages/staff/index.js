/**
 * Staff Portal Entry Router
 */
import { hydrateStaffInbox } from '../../core/api.js';
import { getSession } from '../../core/store.js';
import { renderStaffDashboard } from './dashboard.js';
import { renderEmergencyInbox } from './emergencies-inbox.js';
import { renderExtraTimeInbox } from './extra-time-inbox.js';
import { renderStaffLoginPage } from './login.js';
import { renderStaffProfile } from './profile.js';
import { getHydratedStaffId, setHydratedStaffId } from './shared.js';
import { renderVerificationSection } from './verification.js';

export { renderStaffLoginPage };

export function renderStaffSection(root, section, navigate) {
  const session = getSession();
  if (!session) {
    setHydratedStaffId(null);
    renderStaffLoginPage(root, navigate);
    return;
  }

  if (getHydratedStaffId() !== session.staffId) {
    setHydratedStaffId(session.staffId);
    hydrateStaffInbox()
      .then(() => {
        if (getSession()?.staffId === session.staffId) {
          renderStaffView(root, session, section, navigate);
        }
      })
      .catch(() => {
        // Keep rendering local state if offline
      });
  }

  renderStaffView(root, session, section, navigate);
}

function renderStaffView(root, session, section, navigate) {
  if (section === 'extra-time') {
    renderExtraTimeInbox(root, session, navigate);
  } else if (section === 'emergencies') {
    renderEmergencyInbox(root, session, navigate);
  } else if (section === 'verification') {
    renderVerificationSection(root, session, navigate);
  } else if (section === 'profile') {
    renderStaffProfile(root, session, navigate);
  } else {
    renderStaffDashboard(root, session, navigate);
  }
}
