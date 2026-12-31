/**
 * Passenger Support Contact Page
 */
import { APP_CONFIG } from '../../core/config.js';
import { submitContactMessage } from '../../core/api.js';
import { sendContactConfirmationEmail } from '../../core/email.js';
import { icons } from '../../core/icons.js';
import { setButtonLoading, showToast } from '../../core/ui.js';
import { escapeHtml, isValidEmail } from '../../core/utils.js';
import { destroyMap, renderPassengerLayout } from './shared.js';

export function renderContactPage(root) {
  destroyMap();
  root.innerHTML = renderPassengerLayout({
    activeTab: 'contact',
    showBottomNav: false,
    contentHtml: `
      <section class="stack-lg" style="max-width:900px; margin:0 auto;">
        <div>
          <h1 style="font-size:var(--text-2xl); color:var(--color-navy);">Contact Go Route Support</h1>
          <p class="text-sm text-muted mt-2">
            Reach our transit support desk for bus-lookup issues, accessibility feedback, or operator onboarding inquiries.
          </p>
        </div>

        <div class="p-bus-grid" style="margin-top:0;">
          <div class="card stack-md">
            <h2 class="card__title">Support Channels</h2>
            <div class="stack-md">
              <div class="row-wrap" style="align-items:flex-start; flex-wrap:nowrap;">
                <span class="empty-state__icon" style="width:36px; height:36px;">${icons.mail(17)}</span>
                <div>
                  <div class="kv-item__label">Email Support</div>
                  <a href="mailto:${escapeHtml(APP_CONFIG.SUPPORT_EMAIL)}" class="font-medium text-sm">${escapeHtml(APP_CONFIG.SUPPORT_EMAIL)}</a>
                </div>
              </div>
              <div class="row-wrap" style="align-items:flex-start; flex-wrap:nowrap;">
                <span class="empty-state__icon" style="width:36px; height:36px;">${icons.phone(17)}</span>
                <div>
                  <div class="kv-item__label">Support Telephone</div>
                  <div class="font-medium text-sm tabular">${escapeHtml(APP_CONFIG.SUPPORT_PHONE)}</div>
                </div>
              </div>
              <div class="row-wrap" style="align-items:flex-start; flex-wrap:nowrap;">
                <span class="empty-state__icon" style="width:36px; height:36px;">${icons.clock(17)}</span>
                <div>
                  <div class="kv-item__label">Desk Hours</div>
                  <div class="text-sm">${escapeHtml(APP_CONFIG.SUPPORT_HOURS)}</div>
                </div>
              </div>
            </div>
            <hr class="divider" />
            <p class="text-xs text-muted">
              For urgent onboard situations, use the Emergency Report option inside your active bus view or contact local emergency services directly.
            </p>
          </div>

          <form id="contact-form" class="card stack-md" novalidate>
            <h2 class="card__title">Send a Message</h2>
            <div class="form-field">
              <label for="ct-name" class="form-label">Full name<span class="form-label__req">*</span></label>
              <input id="ct-name" name="name" class="input" required />
            </div>
            <div class="form-field">
              <label for="ct-email" class="form-label">Email address<span class="form-label__req">*</span></label>
              <input id="ct-email" name="email" type="email" class="input" required />
            </div>
            <div class="form-field">
              <label for="ct-topic" class="form-label">Topic</label>
              <select id="ct-topic" name="topic" class="select">
                <option value="Bus Information">Bus Information</option>
                <option value="Extra-Time Request">Extra-Time Request</option>
                <option value="QR Code Issue">QR Code Issue</option>
                <option value="Operator Inquiry">Operator Inquiry</option>
                <option value="General Feedback">General Feedback</option>
              </select>
            </div>
            <div class="form-field">
              <label for="ct-msg" class="form-label">Message<span class="form-label__req">*</span></label>
              <textarea id="ct-msg" name="message" class="textarea" required placeholder="How can we assist you?"></textarea>
            </div>
            <p id="ct-err" class="form-error" hidden></p>
            <button type="submit" id="ct-submit" class="btn btn--primary">Send Message</button>
          </form>
        </div>
      </section>
    `,
  });

  const form = root.querySelector('#contact-form');
  const errEl = root.querySelector('#ct-err');
  const btn = root.querySelector('#ct-submit');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const name = form.name.value.trim();
    const email = form.email.value.trim();
    const topic = form.topic.value;
    const message = form.message.value.trim();

    if (!name || !isValidEmail(email) || message.length < 10) {
      errEl.textContent = 'Please provide your name, a valid email address, and a message of at least 10 characters.';
      errEl.hidden = false;
      return;
    }

    setButtonLoading(btn, true, 'Sending...');
    try {
      const saved = await submitContactMessage({ name, email, topic, message });
      form.reset();
      const emailRes = await sendContactConfirmationEmail({
        referenceId: saved.id,
        name,
        email,
        topic,
      });
      showToast({
        title: 'Message submitted',
        message: emailRes.sent
          ? `Reference ${saved.id} sent. Confirmation email dispatched.`
          : `Reference ${saved.id} sent to fleet administrators.`,
        type: 'success',
      });
    } catch (err) {
      errEl.textContent = err.message || 'Could not submit contact message.';
      errEl.hidden = false;
    } finally {
      setButtonLoading(btn, false);
    }
  });
}
