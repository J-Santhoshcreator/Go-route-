/**
 * Passenger Extra-Time Request Page
 */
import { getBusDetailsSync, submitExtraTimeRequest } from '../../core/api.js';
import { icons } from '../../core/icons.js';
import { getPassengerSession } from '../../core/store.js';
import { setButtonLoading, setButtonSuccess, showAlertModal, showToast } from '../../core/ui.js';
import { escapeHtml, normalizeBusNumber, statusBadgeClass } from '../../core/utils.js';
import { destroyMap, renderBusNotFound, renderPassengerLayout } from './shared.js';

export function renderExtraTimePage(root, busNumber) {
  destroyMap();
  const bus = getBusDetailsSync(busNumber);
  if (!bus) {
    renderBusNotFound(root, busNumber);
    return;
  }

  let submittedResult = null;
  let isSubmitting = false;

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
      activeTab: 'extra-time',
      busNumber: bus.busNumber,
      showBottomNav: true,
      contentHtml: `
        <div class="stack-md" style="max-width:720px; margin:0 auto;">
          <div>
            <h1 style="font-size:var(--text-xl); color:var(--color-navy);">Need a little more time?</h1>
            <p class="text-sm text-muted mt-1">
              Submit a short notice to the assigned bus staff. All requests are reviewed by the crew; boarding times are never guaranteed to be extended.
            </p>
          </div>

          <section class="card card--compact" aria-label="Active trip summary">
            <div class="kv-list">
              <div>
                <div class="kv-item__label">Selected Bus</div>
                <div class="kv-item__value mono">${escapeHtml(bus.displayCode || bus.busNumber)} (${escapeHtml(bus.type)})</div>
              </div>
              <div>
                <div class="kv-item__label">Active Trip</div>
                <div class="kv-item__value">${escapeHtml(bus.origin)} to ${escapeHtml(bus.destination)} · Dep ${escapeHtml(bus.departureTime)}</div>
              </div>
            </div>
          </section>

          ${
            submittedResult
              ? `<section class="card stack-md" aria-live="polite">
                  <div class="alert alert--info">
                    ${icons.info(18)}
                    <span>Your request has been sent to the bus staff. Please follow the staff's instructions and the scheduled departure time.</span>
                  </div>

                  <div class="ref-pair">
                    <div>
                      <div class="ref-pair__label">Request Reference ID</div>
                      <div class="ref-pair__val">${escapeHtml(submittedResult.requestId)}</div>
                    </div>
                    <div>
                      <div class="ref-pair__label">Passenger / Ticket Reference ID</div>
                      <div class="ref-pair__val">${escapeHtml(submittedResult.passengerRef)}</div>
                    </div>
                  </div>

                  <div class="row-between">
                    <span class="text-sm text-muted">Current Status</span>
                    <span class="badge ${statusBadgeClass(submittedResult.status)}">${escapeHtml(submittedResult.status)}</span>
                  </div>

                  <div class="row-wrap">
                    <a href="#/bus/${encodeURIComponent(bus.busNumber)}/requests" class="btn btn--primary">Track Request Status</a>
                    <button type="button" id="new-request-btn" class="btn btn--secondary">Submit Another Request</button>
                  </div>
                </section>`
              : `<form id="extra-time-form" class="card stack-md" novalidate>
                  <div class="form-grid">
                    <div class="form-field">
                      <label for="et-name" class="form-label">Passenger name<span class="form-label__req">*</span></label>
                      <input id="et-name" name="passengerName" class="input" required placeholder="Enter full name" />
                      <span class="form-error" data-err="passengerName" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="et-ref" class="form-label">Ticket / reference number<span class="form-label__req">*</span></label>
                      <input id="et-ref" name="passengerRef" class="input mono" required readonly aria-readonly="true" value="${escapeHtml(lockedTicketRef)}" placeholder="Sign in with your ticket number" />
                      <span class="form-hint">${
                        lockedTicketRef
                          ? 'Locked from your signed-in ticket session (same as bus number).'
                          : 'Required and locked from your ticket session. <a href="#/">Sign in with your ticket number</a> to continue.'
                      }</span>
                      <span class="form-error" data-err="passengerRef" hidden></span>
                    </div>

                    <div class="form-field">
                      <label for="et-bus" class="form-label">Bus number<span class="form-label__req">*</span></label>
                      <input id="et-bus" name="busNumber" class="input mono" value="${escapeHtml(bus.busNumber)}" readonly aria-readonly="true" required />
                    </div>

                    <div class="form-field">
                      <label for="et-minutes" class="form-label">Additional minutes requested<span class="form-label__req">*</span></label>
                      <select id="et-minutes" name="minutesRequested" class="select">
                        <option value="2">2 minutes</option>
                        <option value="3">3 minutes</option>
                        <option value="5" selected>5 minutes</option>
                        <option value="8">8 minutes</option>
                        <option value="10">10 minutes</option>
                      </select>
                    </div>

                    <div class="form-field form-field--full">
                      <label for="et-reason" class="form-label">Reason for requesting additional time<span class="form-label__req">*</span></label>
                      <textarea id="et-reason" name="reason" class="textarea" required placeholder="Briefly explain why you need extra time to reach the bus..."></textarea>
                      <span class="form-error" data-err="reason" hidden></span>
                    </div>
                  </div>

                  <label class="checkbox-row" for="et-confirm">
                    <input id="et-confirm" type="checkbox" />
                    <span>I confirm that the information provided is correct and understand that my request must be reviewed by the bus staff.</span>
                  </label>

                  <div class="row-between" style="flex-wrap:wrap;">
                    <span class="text-xs text-muted">Submission does not guarantee the bus will wait.</span>
                    <button type="submit" id="et-submit-btn" class="btn btn--primary btn--lg btn--load-check">Send Request</button>
                  </div>
                </form>`
          }
        </div>
      `,
    });

    if (submittedResult) {
      root.querySelector('#new-request-btn').addEventListener('click', () => {
        submittedResult = null;
        draw();
      });
      return;
    }

    const form = root.querySelector('#extra-time-form');
    const confirmBox = root.querySelector('#et-confirm');
    const submitBtn = root.querySelector('#et-submit-btn');

    const setFieldError = (name, msg) => {
      const err = form.querySelector(`[data-err="${name}"]`);
      const field = form.querySelector(`[name="${name}"]`);
      if (err) {
        err.textContent = msg;
        err.hidden = !msg;
      }
      if (field) field.classList.toggle('is-invalid', Boolean(msg));
    };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isSubmitting) return;

      if (!confirmBox.checked) {
        showAlertModal({
          title: 'Confirmation Required',
          message:
            'Please check the confirmation box stating that your information is correct and that your request must be reviewed by the bus staff before submitting.',
          buttonLabel: 'Review Form',
        });
        return;
      }

      const currentLockedRef = getLockedTicketRef();
      const data = {
        passengerName: form.passengerName.value.trim(),
        passengerRef: currentLockedRef,
        busNumber: bus.busNumber,
        tripCode: bus.activeTripCode,
        minutesRequested: form.minutesRequested.value,
        reason: form.reason.value.trim(),
      };

      let valid = true;
      setFieldError('passengerName', '');
      setFieldError('passengerRef', '');
      setFieldError('reason', '');

      if (data.passengerName.length < 2) {
        setFieldError('passengerName', 'Please enter your name.');
        valid = false;
      }
      if (data.passengerRef.length < 4) {
        setFieldError('passengerRef', 'A locked ticket / booking reference is required. Sign in with your ticket number first.');
        valid = false;
      }
      if (data.reason.length < 8) {
        setFieldError('reason', 'Please provide a brief reason (at least 8 characters).');
        valid = false;
      }
      if (!valid) return;

      isSubmitting = true;
      setButtonLoading(submitBtn, true, 'Sending request...');
      try {
        submittedResult = await submitExtraTimeRequest(data);
        setButtonSuccess(submitBtn, 'Request Sent');
        showToast({
          title: 'Request sent',
          message: `Request Reference: ${submittedResult.requestId}`,
          type: 'success',
        });
        await new Promise((resolve) => window.setTimeout(resolve, 900));
        draw();
      } catch (err) {
        showToast({ title: 'Submission failed', message: err.message, type: 'danger' });
        setButtonLoading(submitBtn, false);
      } finally {
        isSubmitting = false;
      }
    });
  };

  draw();
}
