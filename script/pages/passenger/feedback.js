/**
 * Passenger Experience Feedback Page
 */
import { submitContactMessage } from '../../core/api.js';
import { sendThankYouEmail } from '../../core/email.js';
import { icons } from '../../core/icons.js';
import { setButtonLoading, setButtonSuccess, showToast, triggerButtonShake } from '../../core/ui.js';
import { escapeHtml, isValidEmail } from '../../core/utils.js';
import { destroyMap, renderPassengerLayout } from './shared.js';

export function renderFeedbackPage(root) {
  destroyMap();
  const ratingLabels = {
    1: 'Needs work',
    2: 'Fair',
    3: 'Good',
    4: 'Very good',
    5: 'Excellent',
  };
  let selectedRating = 0;

  const renderView = (submitted = null) => {
    root.innerHTML = renderPassengerLayout({
      activeTab: 'feedback',
      showBottomNav: false,
      contentHtml: `
        <section class="stack-lg feedback-page">
          <div>
            <h1 style="font-size:var(--text-2xl); color:var(--color-navy);">Share Your Feedback</h1>
            <p class="text-sm text-muted mt-2">
              Tell us how your journey and Go Route experience went so we can improve live tracking, booking, and passenger assistance.
            </p>
          </div>

          <div class="p-bus-grid" style="margin-top:0;">
            <div class="card stack-md">
              <div class="row-wrap" style="flex-wrap:nowrap; align-items:flex-start;">
                <span class="empty-state__icon" style="width:38px; height:38px;">${icons.messageSquare(18)}</span>
                <div>
                  <h2 class="card__title">What helps most</h2>
                  <p class="text-xs text-muted mt-1">
                    Specific details make it easier for our transit team to act on your feedback quickly.
                  </p>
                </div>
              </div>
              <ul class="feedback-tips">
                <li>How accurate the live bus location and ETAs felt</li>
                <li>Ease of seat selection and ticket booking</li>
                <li>Response speed on extra-time requests</li>
                <li>Bus number or route name if reporting a trip issue</li>
              </ul>
              <hr class="divider" />
              <div class="stack-sm">
                <p class="text-xs text-muted">
                  Need direct support with a ticket or urgent issue?
                </p>
                <div class="row-wrap" style="gap:8px;">
                  <a href="#/contact" class="btn btn--secondary btn--sm">Contact Support</a>
                  <a href="#/" class="btn btn--ghost btn--sm">Find Bus</a>
                </div>
              </div>
            </div>

            ${
              submitted
                ? `
                  <div class="card feedback-success-card stack-md" role="status" aria-live="polite">
                    <span class="feedback-success-icon" aria-hidden="true">${icons.checkCircle(30)}</span>
                    <div>
                      <h2 class="card__title" style="color:var(--color-navy);">Thank you for your feedback!</h2>
                      <p class="text-sm text-muted mt-1">
                        Your rating and comments have been delivered to the Go Route team.
                      </p>
                    </div>
                    <div class="feedback-summary-box">
                      <div class="feedback-summary-row">
                        <span class="text-xs text-muted">Reference ID</span>
                        <strong class="text-sm tabular">${escapeHtml(submitted.id)}</strong>
                      </div>
                      <div class="feedback-summary-row">
                        <span class="text-xs text-muted">Rating</span>
                        <strong class="text-sm tabular">${submitted.rating}/5 · ${escapeHtml(ratingLabels[submitted.rating] || '')}</strong>
                      </div>
                      <div class="feedback-summary-row">
                        <span class="text-xs text-muted">Category</span>
                        <strong class="text-sm">${escapeHtml(submitted.category)}</strong>
                      </div>
                      ${
                        submitted.busNumber
                          ? `<div class="feedback-summary-row">
                              <span class="text-xs text-muted">Bus Number</span>
                              <strong class="text-sm tabular">${escapeHtml(submitted.busNumber)}</strong>
                            </div>`
                          : ''
                      }
                    </div>
                    <div class="row-wrap" style="justify-content:center; gap:10px;">
                      <button type="button" id="fb-another" class="btn btn--primary">Send More Feedback</button>
                      <a href="#/" class="btn btn--secondary">Back to Home</a>
                    </div>
                  </div>
                `
                : `
                  <form id="feedback-form" class="card stack-md" novalidate>
                    <h2 class="card__title">Rate Your Experience</h2>

                    <div class="form-field">
                      <span class="form-label" id="fb-rating-label">Overall rating<span class="form-label__req">*</span></span>
                      <div class="feedback-rating-row">
                        <div class="feedback-stars" role="radiogroup" aria-labelledby="fb-rating-label">
                          ${[1, 2, 3, 4, 5]
                            .map(
                              (star) => `
                                <button
                                  type="button"
                                  class="feedback-star ${star <= selectedRating ? 'is-active' : ''}"
                                  data-rating="${star}"
                                  role="radio"
                                  aria-checked="${star === selectedRating ? 'true' : 'false'}"
                                  aria-label="Rate ${star} out of 5 stars (${escapeHtml(ratingLabels[star])})"
                                >${icons.star(24)}</button>
                              `
                            )
                            .join('')}
                        </div>
                        <span id="fb-rating-text" class="text-xs text-muted">${selectedRating ? `${selectedRating}/5 · ${escapeHtml(ratingLabels[selectedRating])}` : 'Tap a star to rate'}</span>
                      </div>
                    </div>

                    <div class="feedback-meta-row">
                      <div class="form-field">
                        <label for="fb-category" class="form-label">Category</label>
                        <select id="fb-category" name="category" class="select">
                          <option value="Live Tracking">Live Tracking</option>
                          <option value="Ticket Booking">Ticket Booking</option>
                          <option value="Extra-Time Request">Extra-Time Request</option>
                          <option value="Bus Information">Bus Information</option>
                          <option value="App Design & Speed">App Design &amp; Speed</option>
                          <option value="Other">Other</option>
                        </select>
                      </div>
                      <div class="form-field">
                        <label for="fb-bus" class="form-label">Bus number (optional)</label>
                        <input id="fb-bus" name="busNumber" class="input" maxlength="24" placeholder="e.g. TN-01-N-1234" />
                      </div>
                    </div>

                    <div class="feedback-meta-row">
                      <div class="form-field">
                        <label for="fb-name" class="form-label">Your name<span class="form-label__req">*</span></label>
                        <input id="fb-name" name="name" class="input" maxlength="120" required />
                      </div>
                      <div class="form-field">
                        <label for="fb-email" class="form-label">Email address<span class="form-label__req">*</span></label>
                        <input id="fb-email" name="email" type="email" class="input" maxlength="200" required />
                      </div>
                    </div>

                    <div class="form-field">
                      <div class="feedback-label-row">
                        <label for="fb-comment" class="form-label">Your feedback<span class="form-label__req">*</span></label>
                        <span id="fb-char-count" class="text-xs text-muted tabular">0 / 1200</span>
                      </div>
                      <textarea
                        id="fb-comment"
                        name="comment"
                        class="textarea"
                        rows="4"
                        maxlength="1200"
                        required
                        placeholder="Share what worked well or what we should improve..."
                      ></textarea>
                    </div>

                    <p id="fb-err" class="form-error" hidden></p>
                    <button type="submit" id="fb-submit" class="btn btn--primary btn--load-check">Submit Feedback</button>
                  </form>
                `
            }
          </div>
        </section>
      `,
    });

    if (submitted) {
      root.querySelector('#fb-another')?.addEventListener('click', () => {
        selectedRating = 0;
        renderView(null);
      });
      return;
    }

    const form = root.querySelector('#feedback-form');
    const starButtons = Array.from(root.querySelectorAll('.feedback-star'));
    const ratingText = root.querySelector('#fb-rating-text');
    const commentEl = root.querySelector('#fb-comment');
    const charCountEl = root.querySelector('#fb-char-count');
    const errEl = root.querySelector('#fb-err');
    const btn = root.querySelector('#fb-submit');

    const paintStars = (previewVal = selectedRating) => {
      starButtons.forEach((starBtn) => {
        const val = Number(starBtn.dataset.rating);
        starBtn.classList.toggle('is-active', val <= previewVal);
        starBtn.setAttribute('aria-checked', val === selectedRating ? 'true' : 'false');
      });
      if (ratingText) {
        ratingText.textContent = previewVal
          ? `${previewVal}/5 · ${ratingLabels[previewVal]}`
          : 'Tap a star to rate';
      }
    };

    starButtons.forEach((starBtn, idx) => {
      const val = Number(starBtn.dataset.rating);
      starBtn.addEventListener('click', () => {
        selectedRating = val;
        paintStars(selectedRating);
        errEl.hidden = true;
      });
      starBtn.addEventListener('mouseenter', () => paintStars(val));
      starBtn.addEventListener('mouseleave', () => paintStars(selectedRating));
      starBtn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          const next = starButtons[Math.min(idx + 1, starButtons.length - 1)];
          selectedRating = Number(next.dataset.rating);
          paintStars(selectedRating);
          next.focus();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          const prev = starButtons[Math.max(idx - 1, 0)];
          selectedRating = Number(prev.dataset.rating);
          paintStars(selectedRating);
          prev.focus();
        }
      });
    });

    commentEl?.addEventListener('input', () => {
      if (charCountEl) {
        charCountEl.textContent = `${commentEl.value.length} / 1200`;
      }
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.hidden = true;

      const name = form.name.value.trim().slice(0, 120);
      const email = form.email.value.trim().slice(0, 200);
      const category = form.category.value || 'Other';
      const busNumber = form.busNumber.value
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9 -]/g, '')
        .slice(0, 24);
      const comment = form.comment.value.trim().slice(0, 1200);

      if (selectedRating < 1 || selectedRating > 5) {
        errEl.textContent = 'Please select a star rating from 1 to 5.';
        errEl.hidden = false;
        triggerButtonShake(btn);
        return;
      }
      if (!name) {
        errEl.textContent = 'Please enter your name.';
        errEl.hidden = false;
        triggerButtonShake(btn);
        return;
      }
      if (!isValidEmail(email)) {
        errEl.textContent = 'Please enter a valid email address.';
        errEl.hidden = false;
        triggerButtonShake(btn);
        return;
      }
      if (comment.length < 10) {
        errEl.textContent = 'Please write at least 10 characters of feedback.';
        errEl.hidden = false;
        triggerButtonShake(btn);
        return;
      }

      const topic = `Feedback: ${category}`.slice(0, 80);
      const headerParts = [`Rating: ${selectedRating}/5 (${ratingLabels[selectedRating]})`];
      if (busNumber) headerParts.push(`Bus: ${busNumber}`);
      const message = `${headerParts.join(' | ')}\n\n${comment}`.slice(0, 1480);

      setButtonLoading(btn, true, 'Submitting...');
      try {
        const saved = await submitContactMessage({ name, email, topic, message });
        setButtonSuccess(btn, 'Feedback Sent');
        sendThankYouEmail({
          referenceId: saved.id,
          name,
          email,
          reason: 'feedback',
          rating: selectedRating,
          category,
        })
          .then((emailRes) => {
            if (!emailRes.sent && emailRes.error) {
              showToast({
                title: 'Feedback saved (email not sent)',
                message: emailRes.error,
                type: 'warning',
                duration: 7000,
              });
            }
          })
          .catch(() => {});
        showToast({
          title: 'Feedback received',
          message: `Thank you! Reference ${saved.id} has been logged.`,
          type: 'success',
        });
        window.setTimeout(() => {
          renderView({
            id: saved.id,
            rating: selectedRating,
            category,
            busNumber,
          });
        }, 420);
      } catch (err) {
        setButtonLoading(btn, false);
        errEl.textContent = err?.message || 'Could not submit feedback right now. Please try again.';
        errEl.hidden = false;
        triggerButtonShake(btn);
      }
    });
  };

  renderView(null);
}
