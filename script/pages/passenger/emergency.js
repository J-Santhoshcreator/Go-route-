/**
 * Passenger Emergency Report Page
 */
import { getBusDetailsSync, submitEmergencyReport } from '../../core/api.js';
import { sendEmergencyAlertEmail } from '../../core/email.js';
import { icons } from '../../core/icons.js';
import { getPassengerSession } from '../../core/store.js';
import { setButtonLoading, setButtonSuccess, showAlertModal, showToast } from '../../core/ui.js';
import { escapeHtml, normalizeBusNumber } from '../../core/utils.js';
import { destroyMap, renderBusNotFound, renderPassengerLayout } from './shared.js';

export function renderEmergencyPage(root, busNumber) {
  destroyMap();
  const bus = getBusDetailsSync(busNumber);
  if (!bus) {
    renderBusNotFound(root, busNumber);
    return;
  }

  let submitted = null;

  const getLockedTicketRef = () => {
    const pSession = getPassengerSession();
    return pSession?.busNumber &&
      normalizeBusNumber(pSession.busNumber) === normalizeBusNumber(bus.busNumber)
      ? String(pSession.ticketNumber || '').trim()
      : '';
  };

  const draw = () => {
    const lockedTicketRef = getLockedTicketRef();
    root.innerHTML = renderPassengerLayout({
      activeTab: 'emergency',
      busNumber: bus.busNumber,
      showBottomNav: true,
      contentHtml: `
        <div class="stack-md" style="max-width:720px; margin:0 auto;">
          <section class="emergency-banner" role="region" aria-label="Emergency guidance">
            ${icons.alert(20)}
            <div>
              <h1 style="font-size:var(--text-lg); font-weight:700;">Emergency Report</h1>
              <p class="text-sm mt-1">
                Send an urgent issue report directly to the assigned bus staff. This portal does not automatically contact police, ambulance, or fire services.
              </p>
            </div>
          </section>

          ${
            submitted
              ? `<section class="card stack-md" aria-live="polite">
                  <div class="alert alert--danger">
                    ${icons.info(18)}
                    <span>Your report has been received by bus staff. If you are in immediate danger, use the appropriate local emergency service.</span>
                  </div>
                  <div class="ref-pair">
                    <div>
                      <div class="ref-pair__label">Report Reference ID</div>
                      <div class="ref-pair__val">${escapeHtml(submitted.requestId)}</div>
                    </div>
                    <div>
                      <div class="ref-pair__label">Bus Number</div>
                      <div class="ref-pair__val">${escapeHtml(submitted.busNumber)}</div>
                    </div>
                  </div>
                  <div class="row-wrap">
                    <a href="#/bus/${encodeURIComponent(bus.busNumber)}" class="btn btn--secondary">Back to Bus Overview</a>
                    <button type="button" id="emg-another-btn" class="btn btn--danger-outline">Submit Another Report</button>
                  </div>
                </section>`
              : `<form id="emergency-form" class="card stack-md" novalidate>
                  <div class="form-grid">
                    <div class="form-field">
                      <label for="emg-cat" class="form-label">Emergency category<span class="form-label__req">*</span></label>
                      <select id="emg-cat" name="category" class="select" required>
                        <option value="">Select category...</option>
                        <option value="Medical Assistance">Medical Assistance</option>
                        <option value="Safety Concern">Safety Concern</option>
                        <option value="Mechanical / Breakdown">Mechanical / Breakdown</option>
                        <option value="Lost Vulnerable Passenger">Lost Vulnerable Passenger</option>
                        <option value="Other Urgent Issue">Other Urgent Issue</option>
                      </select>
                      <span class="form-error" data-err="category" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="emg-bus" class="form-label">Bus number<span class="form-label__req">*</span></label>
                      <input id="emg-bus" class="input mono" value="${escapeHtml(bus.busNumber)}" readonly aria-readonly="true" required />
                    </div>

                    <div class="form-field">
                      <label for="emg-name" class="form-label">Passenger name<span class="form-label__req">*</span></label>
                      <input id="emg-name" name="passengerName" class="input" required placeholder="Enter your full name" />
                      <span class="form-error" data-err="passengerName" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="emg-ref" class="form-label">Ticket / reference number<span class="form-label__req">*</span></label>
                      <input id="emg-ref" name="passengerRef" class="input mono" required readonly aria-readonly="true" value="${escapeHtml(lockedTicketRef)}" placeholder="Sign in with your ticket number" />
                      <span class="form-hint">${
                        lockedTicketRef
                          ? 'Locked from your signed-in ticket session (same as bus number).'
                          : 'Required and locked from your ticket session. <a href="#/">Sign in with your ticket number</a> to continue.'
                      }</span>
                      <span class="form-error" data-err="passengerRef" hidden></span>
                    </div>

                    <div class="form-field form-field--full">
                      <label for="emg-desc" class="form-label">Short description<span class="form-label__req">*</span></label>
                      <textarea id="emg-desc" name="description" class="textarea" required placeholder="Describe what happened and where on the bus assistance is needed..."></textarea>
                      <span class="form-error" data-err="description" hidden></span>
                    </div>
                  </div>

                  <label class="checkbox-row" for="emg-confirm">
                    <input id="emg-confirm" type="checkbox" />
                    <span>I confirm this report is for bus <strong>${escapeHtml(bus.displayCode || bus.busNumber)}</strong> (${escapeHtml(bus.origin)} to ${escapeHtml(bus.destination)}).</span>
                  </label>

                  <div class="row-between" style="flex-wrap:wrap;">
                    <a href="#/bus/${encodeURIComponent(bus.busNumber)}" class="btn btn--secondary">Cancel</a>
                    <button type="submit" id="emg-submit-btn" class="btn btn--danger btn--lg btn--load-check">Submit Emergency Report</button>
                  </div>
                </form>`
          }
        </div>
      `,
    });

    if (submitted) {
      root.querySelector('#emg-another-btn').addEventListener('click', () => {
        submitted = null;
        draw();
      });
      return;
    }

    const form = root.querySelector('#emergency-form');
    const confirmBox = root.querySelector('#emg-confirm');
    const submitBtn = root.querySelector('#emg-submit-btn');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!confirmBox.checked) {
        showAlertModal({
          title: 'Confirm Bus Information',
          message: `Please confirm that this emergency report applies to bus ${bus.displayCode || bus.busNumber} before submitting.`,
        });
        return;
      }

      const category = form.category.value;
      const passengerName = form.passengerName.value.trim();
      const description = form.description.value.trim();
      const passengerRef = getLockedTicketRef();

      let valid = true;
      ['category', 'passengerName', 'passengerRef', 'description'].forEach((k) => {
        const el = form.querySelector(`[data-err="${k}"]`);
        if (el) el.hidden = true;
      });

      if (!category) {
        const el = form.querySelector('[data-err="category"]');
        el.textContent = 'Please select an emergency category.';
        el.hidden = false;
        valid = false;
      }
      if (!passengerName) {
        const el = form.querySelector('[data-err="passengerName"]');
        el.textContent = 'Enter your full name.';
        el.hidden = false;
        valid = false;
      }
      if (passengerRef.length < 4) {
        const el = form.querySelector('[data-err="passengerRef"]');
        el.textContent = 'A locked ticket / booking reference is required. Sign in with your ticket number first.';
        el.hidden = false;
        valid = false;
      }
      if (description.length < 10) {
        const el = form.querySelector('[data-err="description"]');
        el.textContent = 'Please describe the issue (at least 10 characters).';
        el.hidden = false;
        valid = false;
      }
      if (!valid) return;

      setButtonLoading(submitBtn, true, 'Submitting...');
      try {
        submitted = await submitEmergencyReport({
          busNumber: bus.busNumber,
          category,
          passengerName,
          passengerRef,
          description,
        });
        void sendEmergencyAlertEmail(submitted);
        setButtonSuccess(submitBtn, 'Report Sent');
        showToast({
          title: 'Emergency report recorded',
          message: `Reference: ${submitted.requestId}`,
          type: 'warning',
        });
        await new Promise((resolve) => window.setTimeout(resolve, 900));
        draw();
      } catch (err) {
        showToast({ title: 'Could not submit report', message: err.message, type: 'danger' });
        setButtonLoading(submitBtn, false);
      }
    });
  };

  draw();
}
