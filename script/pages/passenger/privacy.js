/**
 * Passenger Privacy Policy Page
 */
import { APP_CONFIG } from '../../core/config.js';
import { icons } from '../../core/icons.js';
import { escapeHtml } from '../../core/utils.js';
import { destroyMap, renderPassengerLayout } from './shared.js';

export function renderPrivacyPage(root) {
  destroyMap();
  const sections = [
    {
      title: '1. Information Collected',
      body: 'Go Route collects only the information needed to deliver bus lookup, route guidance, extra-time requests, and emergency reporting: bus numbers entered, passenger name and reference submitted on assistance forms, and operational staff records managed by authorized administrators.',
    },
    {
      title: '2. Camera Permission',
      body: 'Camera access is requested solely when a passenger taps Scan Bus QR Code. Go Route does not record, upload, or retain video frames. If permission is denied, manual bus-number entry remains fully available.',
    },
    {
      title: '3. Location Permission',
      body: 'Location data shown for buses originates from authorized transit staff devices using explicit Browser Geolocation permission. Passengers never need to share GPS coordinates unless optional map centering is requested.',
    },
    {
      title: '4. Passenger Information',
      body: 'Passengers do not need to register to view public bus schedules, staff verification badges, or route stops. Reference numbers entered for assistance requests are used strictly for staff verification and request status tracking.',
    },
    {
      title: '5. Staff Information',
      body: 'Public passenger views display only assigned driver and conductor names and verification status. Complete driving licence numbers, home addresses, and private telephone numbers are never exposed on passenger pages.',
    },
    {
      title: '6. Data Usage',
      body: 'Collected information is used strictly to operate transit tracking, coordinate passenger assistance requests between passengers and onboard staff, and maintain fleet assignment records.',
    },
    {
      title: '7. Data Security',
      body: 'Passwords and auth tokens are never stored in browser localStorage. Firebase Authentication (Email & Password or Google Sign-In) and Cloud Firestore Security Rules enforce verified identity and strict role-based access control.',
    },
    {
      title: '8. Contact Information',
      body: `For privacy questions or data removal requests, email ${APP_CONFIG.SUPPORT_EMAIL} or call ${APP_CONFIG.SUPPORT_PHONE} during ${APP_CONFIG.SUPPORT_HOURS}.`,
    },
  ];

  root.innerHTML = renderPassengerLayout({
    activeTab: 'privacy',
    showBottomNav: false,
    contentHtml: `
      <section class="stack-md" style="max-width:820px; margin:0 auto;">
        <div>
          <h1 style="font-size:var(--text-2xl); color:var(--color-navy);">Privacy Policy</h1>
          <p class="text-sm text-muted mt-2">
            Clear explanation of how Go Route handles passenger, camera, location, and staff data.
          </p>
        </div>

        <div class="accordion" id="privacy-accordion">
          ${sections
            .map(
              (sec, idx) => `
              <div class="accordion__item ${idx === 0 ? 'is-open' : ''}">
                <button
                  type="button"
                  class="accordion__trigger"
                  aria-expanded="${idx === 0 ? 'true' : 'false'}"
                  aria-controls="priv-panel-${idx}"
                >
                  <span>${escapeHtml(sec.title)}</span>
                  <span class="accordion__chevron">${icons.chevronDown(16)}</span>
                </button>
                <div id="priv-panel-${idx}" class="accordion__panel" ${idx === 0 ? '' : 'hidden'}>
                  <p>${escapeHtml(sec.body)}</p>
                </div>
              </div>`
            )
            .join('')}
        </div>

        <div class="row-wrap">
          <a href="#/contact" class="btn btn--secondary">Contact Support</a>
          <a href="#/" class="btn btn--ghost">Back to Bus Lookup</a>
        </div>
      </section>
    `,
  });

  root.querySelectorAll('.accordion__trigger').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const item = trigger.closest('.accordion__item');
      const panel = item.querySelector('.accordion__panel');
      const isOpen = item.classList.toggle('is-open');
      trigger.setAttribute('aria-expanded', String(isOpen));
      panel.hidden = !isOpen;
    });
  });
}
