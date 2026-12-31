/**
 * Staff Login Page
 */
import { renderUnifiedLoginCard } from '../login.js';

export function renderStaffLoginPage(root, navigate) {
  root.innerHTML = `
    <div class="s-login-page">
      <div class="s-login-card">
        <div id="unified-staff-login"></div>
        <hr class="divider" />
        <div class="row-between text-xs text-muted">
          <a href="#/">Back to Passenger Portal</a>
          <a href="#/contact">Need help?</a>
        </div>
      </div>
    </div>
  `;

  renderUnifiedLoginCard({
    container: root.querySelector('#unified-staff-login'),
    defaultRole: 'staff',
    navigate,
    compact: true,
  });
}
