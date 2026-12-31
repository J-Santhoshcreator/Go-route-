/**
 * Admin Login Gate (Unified Role-Based Login: Email/Password or Google)
 */
import { renderUnifiedLoginCard } from '../login.js';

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
