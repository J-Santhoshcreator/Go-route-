/**
 * Passenger Custom 404 Not Found Page
 */
import { icons } from '../../core/icons.js';
import { escapeHtml } from '../../core/utils.js';
import { destroyMap, renderPassengerLayout } from './shared.js';

export function renderNotFoundPage(root, attemptedPath = '', navigate) {
  destroyMap();
  const safePath = String(attemptedPath || '').replace(/^\/+/, '').slice(0, 120);

  root.innerHTML = renderPassengerLayout({
    activeTab: '',
    showBottomNav: false,
    contentHtml: `
      <section class="not-found-wrap" aria-labelledby="nf-heading">
        <div class="card not-found-card stack-md">
          <div class="not-found-graphic" aria-hidden="true">
            <span class="not-found-code tabular">4</span>
            <span class="not-found-badge">${icons.compass(32)}</span>
            <span class="not-found-code tabular">4</span>
          </div>
          <div>
            <h1 id="nf-heading" class="not-found-title">This stop isn't on our route</h1>
            <p class="text-sm text-muted not-found-desc">
              The page you're looking for doesn't exist or may have moved. Head back to live bus tracking or book your next seat below.
            </p>
          </div>
          ${
            safePath
              ? `<p class="not-found-path" aria-label="Requested route">Requested route: <code>#/${escapeHtml(safePath)}</code></p>`
              : ''
          }
          <div class="not-found-actions">
            <a href="#/" class="btn btn--primary">Find a Bus</a>
            <a href="#/book" class="btn btn--secondary">Book Ticket</a>
            <button type="button" id="nf-back-btn" class="btn btn--ghost">Go Back</button>
          </div>
          <p class="text-xs text-muted">
            Think this link should work? <a href="#/feedback" class="font-medium">Send us feedback</a> or <a href="#/contact" class="font-medium">contact support</a>.
          </p>
        </div>
      </section>
    `,
  });

  root.querySelector('#nf-back-btn')?.addEventListener('click', () => {
    if (window.history.length > 1) {
      window.history.back();
    } else if (typeof navigate === 'function') {
      navigate('#/');
    } else {
      window.location.hash = '#/';
    }
  });
}
