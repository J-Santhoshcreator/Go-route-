/**
 * Staff Profile & Account Security Page
 */
import {
  changeStaffPassword,
  logoutStaffSession,
  requestStaffPasswordResetEmail,
  updateStaffProfile,
} from '../../core/api.js';
import { hasPasswordProvider } from '../../core/firebase.js';
import { icons } from '../../core/icons.js';
import { setButtonLoading, showToast } from '../../core/ui.js';
import { escapeHtml } from '../../core/utils.js';
import {
  renderStaffShell,
  setHydratedStaffId,
  stopStaffGeolocation,
  wireLogout,
} from './shared.js';

export function renderStaffProfile(root, session, navigate) {
  const passwordLinked = hasPasswordProvider();

  root.innerHTML = renderStaffShell(
    'profile',
    session,
    `
      <div class="s-page-head">
        <div>
          <h1 class="s-page-title">Staff Profile</h1>
          <p class="s-page-sub">${escapeHtml(session.staffId)} · ${escapeHtml(session.role)}</p>
        </div>
        <button type="button" id="profile-logout-btn" class="btn btn--danger-outline btn--sm">
          ${icons.logout(15)}
          <span>Logout</span>
        </button>
      </div>

      <div class="s-inbox-grid">
        <form id="staff-profile-form" class="card stack-md">
          <h2 class="card__title">Personal Details</h2>
          <div class="form-field">
            <label for="sp-name" class="form-label">Full name</label>
            <input id="sp-name" name="name" class="input" value="${escapeHtml(session.name)}" required />
          </div>
          <div class="form-field">
            <label for="sp-email" class="form-label">Staff Email ID</label>
            <input id="sp-email" name="email" type="email" class="input" value="${escapeHtml(session.email || '')}" readonly />
          </div>
          <div class="form-field">
            <label for="sp-phone" class="form-label">Contact number</label>
            <input id="sp-phone" name="phone" class="input" value="${escapeHtml(session.phone || '')}" required />
          </div>
          <div class="form-field">
            <label class="form-label">Assigned bus</label>
            <input class="input mono" value="${escapeHtml(session.assignedBusNumber || 'Unassigned')}" readonly />
          </div>
          <button type="submit" id="sp-save-btn" class="btn btn--primary">Save Profile</button>
        </form>

        <section class="card stack-md">
          <div class="card__header" style="margin-bottom:0;">
            <h2 class="card__title">Account Security</h2>
            <span class="badge ${passwordLinked ? 'badge--success' : 'badge--neutral'}">
              ${passwordLinked ? 'Password Linked' : 'Google / OTP'}
            </span>
          </div>
          <p class="text-sm text-muted">
            Your staff identity is verified by Firebase Authentication. Passwords can only be updated here after signing in.
          </p>
          <div class="kv-list">
            <div>
              <div class="kv-item__label">Verified Email</div>
              <div class="kv-item__value">${escapeHtml(session.email || 'Not set')}</div>
            </div>
            <div>
              <div class="kv-item__label">Staff ID / Role</div>
              <div class="kv-item__value mono">${escapeHtml(session.staffId)} · ${escapeHtml(session.role)}</div>
            </div>
          </div>

          ${
            passwordLinked
              ? `<form id="staff-change-password-form" class="stack-sm" novalidate>
                  <div class="form-field">
                    <label for="sp-cur-pwd" class="form-label">Current Password</label>
                    <input id="sp-cur-pwd" name="currentPassword" type="password" class="input" autocomplete="current-password" required />
                  </div>
                  <div class="form-field">
                    <label for="sp-new-pwd" class="form-label">New Password</label>
                    <input id="sp-new-pwd" name="newPassword" type="password" class="input" autocomplete="new-password" placeholder="At least 6 characters" required />
                  </div>
                  <div class="form-field">
                    <label for="sp-confirm-pwd" class="form-label">Confirm New Password</label>
                    <input id="sp-confirm-pwd" name="confirmPassword" type="password" class="input" autocomplete="new-password" required />
                  </div>
                  <p id="sp-pwd-err" class="form-error" hidden></p>
                  <div class="row-wrap">
                    <button type="submit" id="sp-pwd-btn" class="btn btn--primary">${icons.lock(15)}<span>Update Password</span></button>
                    <button type="button" id="sp-reset-email-btn" class="btn btn--secondary">Send Reset Email</button>
                  </div>
                </form>`
              : `<div class="stack-sm">
                  <p class="text-xs text-muted">
                    If Email/Password sign-in is enabled for your account in Firebase Authentication, you can send a password link to your verified inbox.
                  </p>
                  <div>
                    <button type="button" id="sp-reset-email-btn" class="btn btn--secondary">${icons.mail(15)}<span>Send Password Reset Email</span></button>
                  </div>
                </div>`
          }
        </section>
      </div>
    `
  );

  wireLogout(root, navigate);
  root.querySelector('#profile-logout-btn').addEventListener('click', async () => {
    stopStaffGeolocation();
    setHydratedStaffId(null);
    await logoutStaffSession();
    navigate('#/staff/login');
  });

  root.querySelector('#staff-profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = root.querySelector('#sp-save-btn');
    setButtonLoading(btn, true, 'Saving...');
    try {
      await updateStaffProfile({
        name: form.name.value,
        phone: form.phone.value,
      });
      showToast({ title: 'Profile updated', message: 'Changes saved to Cloud Firestore.', type: 'success' });
    } catch (err) {
      showToast({ title: 'Update failed', message: err.message, type: 'danger' });
    } finally {
      setButtonLoading(btn, false);
    }
  });

  const pwdForm = root.querySelector('#staff-change-password-form');
  if (pwdForm) {
    pwdForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = root.querySelector('#sp-pwd-err');
      const btn = root.querySelector('#sp-pwd-btn');
      errEl.hidden = true;
      const currentPassword = pwdForm.currentPassword.value;
      const newPassword = pwdForm.newPassword.value;
      const confirmPassword = pwdForm.confirmPassword.value;

      if (newPassword !== confirmPassword) {
        errEl.textContent = 'New password and confirmation do not match.';
        errEl.hidden = false;
        return;
      }

      setButtonLoading(btn, true, 'Updating...');
      try {
        await changeStaffPassword({ currentPassword, newPassword });
        pwdForm.reset();
        showToast({ title: 'Password updated', message: 'Your account password has been changed.', type: 'success' });
      } catch (err) {
        errEl.textContent = err?.message || 'Unable to update password.';
        errEl.hidden = false;
      } finally {
        setButtonLoading(btn, false);
      }
    });
  }

  const resetBtn = root.querySelector('#sp-reset-email-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      setButtonLoading(resetBtn, true, 'Sending...');
      try {
        const res = await requestStaffPasswordResetEmail();
        showToast({
          title: 'Reset email sent',
          message: `Password reset instructions sent to ${res.email}.`,
          type: 'success',
        });
      } catch (err) {
        showToast({ title: 'Failed to send reset link', message: err?.message || 'Try again later.', type: 'danger' });
      } finally {
        setButtonLoading(resetBtn, false);
      }
    });
  }
}
