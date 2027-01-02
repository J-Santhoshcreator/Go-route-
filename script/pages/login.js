/**
 * GoRoute Unified Role-Based Login Form
 * Single login interface supporting:
 *  - Passenger: Ticket / Booking Number, Search by Bus Number & Bus QR Scanner
 *  - Staff / Admin: Email & Password, Email ID OTP Link, Google
 * Strictly sign-in only (no disclaimers, no password-setup or self-registration on login form).
 */
import {
  completeAuthFromEmailOtpLink,
  lookupBus,
  requestAuthEmailOtpLink,
  signInAdminWithEmailPassword,
  signInAdminWithGoogle,
  signInPassengerByTicket,
  signInStaffWithEmailPassword,
  signInStaffWithGoogle,
} from '../core/api.js';
import { auth, sendCurrentUserPasswordReset, signOutFirebase } from '../core/firebase.js';
import { icons } from '../core/icons.js';
import { renderBrand, setButtonLoading, setButtonSuccess, showToast, triggerButtonShake } from '../core/ui.js';
import { escapeHtml, normalizeBusNumber } from '../core/utils.js';

const ROLES = [
  { id: 'passenger', label: 'Passenger' },
  { id: 'staff', label: 'Staff' },
  { id: 'admin', label: 'Admin' },
];

export function renderUnifiedLoginCard({
  container,
  defaultRole = 'passenger',
  navigate,
  compact = false,
  onOpenQrScanner = null,
  onFindByBusNumber = null,
} = {}) {
  if (!container) return;

  let activeRole = ROLES.some((r) => r.id === defaultRole) ? defaultRole : 'passenger';
  let authMethod = 'password'; // 'password' | 'otp'
  let errorMsg = '';
  let errorTitle = '';
  let errorVariant = 'danger';
  let unauthorizedEmail = '';
  let showPassword = false;
  let showBusFallback = false;
  let emailDraft = '';
  let otpSentToEmail = '';
  let shakeTargetId = '';

  const applyLoginError = (err, fallbackMsg) => {
    if (err?.code === 'DRIVER_BUS_MOVING') {
      unauthorizedEmail = '';
      errorVariant = 'warning';
      errorTitle = 'Login Blocked — Bus Is Moving';
      errorMsg =
        err.message ||
        'Drivers cannot log in while the bus is moving. Please park safely before signing in.';
      showToast({
        title: errorTitle,
        message: errorMsg,
        type: 'warning',
      });
      return;
    }
    errorVariant = 'danger';
    errorTitle = '';
    if (
      err?.code === 'UNAUTHORIZED_ADMIN' ||
      err?.code === 'UNAUTHORIZED_STAFF' ||
      err?.code === 'INACTIVE_STAFF'
    ) {
      unauthorizedEmail = err.email || auth.currentUser?.email || '';
    }
    errorMsg = err?.message || fallbackMsg;
  };

  const goToPassengerBus = (busNumber) => {
    const encoded = encodeURIComponent(normalizeBusNumber(busNumber));
    const portal = document.body?.dataset?.portal || 'passenger';
    if (portal === 'passenger') {
      navigate(`#/bus/${encoded}`);
    } else {
      window.location.href = `index.html#/bus/${encoded}`;
    }
  };

  container.innerHTML = `
    <div class="unified-login ${compact ? 'unified-login--compact' : ''}">
      <div id="unified-login-content"></div>
    </div>
  `;

  const contentHost = container.querySelector('#unified-login-content');

  const render = () => {
    const currentEmail = auth.currentUser?.email || '';

    const otpSectionHtml = otpSentToEmail
      ? `<div class="otp-sent-box mt-4 stack-md" role="status">
          <div class="row-wrap" style="align-items:center;">
            ${icons.mail(18)}
            <strong>Verification email sent to ${escapeHtml(otpSentToEmail)}</strong>
          </div>
          <p class="text-xs" style="margin:0; opacity:0.9;">
            Open the link in your email on this browser, <strong>or</strong> copy the sign-in link (or its verification code) and enter it below to sign in right here.
          </p>
          <form id="otp-verify-form" class="stack-sm" novalidate>
            <div class="form-field">
              <label for="otp-code-input" class="form-label text-xs">Verification Code or Sign-In Link</label>
              <input
                id="otp-code-input"
                name="otpCode"
                type="text"
                class="input mono"
                placeholder="Paste link or verification code from email"
                autocomplete="one-time-code"
                required
              />
            </div>
            <button type="submit" id="verify-otp-btn" class="btn btn--navy btn--lg btn--block btn--load-check">
              ${icons.shield(16)}
              <span>Verify &amp; Sign In</span>
            </button>
          </form>
          <div class="row-wrap">
            <button type="button" id="otp-resend-btn" class="btn btn--secondary btn--sm">Resend Email OTP</button>
            <button type="button" id="otp-change-email-btn" class="btn btn--ghost btn--sm">Change Email</button>
          </div>
        </div>`
      : `<form id="auth-otp-form" class="stack-md mt-4" novalidate>
          <div class="form-field">
            <label for="otp-email-input" class="form-label">
              ${activeRole === 'admin' ? 'Admin Email ID' : 'Staff Email ID'}
            </label>
            <input
              id="otp-email-input"
              name="email"
              type="email"
              class="input"
              value="${escapeHtml(emailDraft)}"
              placeholder="${activeRole === 'admin' ? 'admin@goroute-transit.example' : 'staff@goroute-transit.example'}"
              autocomplete="email"
              required
            />
          </div>
          <button type="submit" id="send-otp-link-btn" class="btn btn--navy btn--lg btn--block">
            ${icons.mail(16)}
            <span>Send OTP to Email ID</span>
          </button>
        </form>`;

    const staffOrAdminAuthHtml = `
      <div class="auth-method-tabs mt-4" role="tablist" aria-label="Sign-in method">
        <button
          type="button"
          role="tab"
          aria-selected="${authMethod === 'password' ? 'true' : 'false'}"
          class="auth-method-tab ${authMethod === 'password' ? 'is-active' : ''}"
          data-auth-method="password"
        >
          Password
        </button>
        <button
          type="button"
          role="tab"
          aria-selected="${authMethod === 'otp' ? 'true' : 'false'}"
          class="auth-method-tab ${authMethod === 'otp' ? 'is-active' : ''}"
          data-auth-method="otp"
        >
          Enter OTP
        </button>
      </div>

      ${
        authMethod === 'password'
          ? `<form id="auth-credentials-form" class="stack-md mt-4" novalidate>
              <div class="form-field">
                <label for="auth-email-input" class="form-label">
                  ${activeRole === 'admin' ? 'Admin Email ID' : 'Staff Email ID'}
                </label>
                <input
                  id="auth-email-input"
                  name="email"
                  type="email"
                  class="input"
                  value="${escapeHtml(emailDraft)}"
                  placeholder="${activeRole === 'admin' ? 'admin@goroute-transit.example' : 'staff@goroute-transit.example'}"
                  autocomplete="email"
                  required
                />
              </div>

              <div class="form-field">
                <div class="row-between" style="align-items:center;">
                  <label for="auth-password-input" class="form-label">Password</label>
                  <button type="button" id="forgot-password-btn" class="btn btn--ghost btn--xs" style="padding:0; height:auto; color:var(--color-primary); font-size:var(--text-xs);">Forgot Password?</button>
                </div>
                <div class="input-with-action">
                  <input
                    id="auth-password-input"
                    name="password"
                    type="${showPassword ? 'text' : 'password'}"
                    class="input"
                    placeholder="Enter your password"
                    autocomplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    id="toggle-password-vis"
                    class="input-with-action__btn"
                    aria-label="${showPassword ? 'Hide password' : 'Show password'}"
                  >
                    ${showPassword ? icons.eyeOff(16) : icons.eye(16)}
                  </button>
                </div>
              </div>

              <button type="submit" id="email-signin-btn" class="btn btn--navy btn--lg btn--block">
                ${icons.shield(16)}
                <span>${activeRole === 'admin' ? 'Sign In as Admin' : 'Sign In as Staff'}</span>
              </button>
            </form>`
          : otpSectionHtml
      }

      <div class="login-divider"><span>or</span></div>

      <div class="oauth-stack">
        <button type="button" id="google-signin-btn" class="btn btn--secondary btn--lg btn--block">
          ${icons.google(18)}
          <span>Continue with Google</span>
        </button>
        ${
          currentEmail || unauthorizedEmail
            ? `<button type="button" id="switch-google-acct-btn" class="btn btn--ghost btn--sm btn--block">
                Switch Account
              </button>`
            : ''
        }
      </div>
    `;

    contentHost.innerHTML = `
      ${
        compact
          ? `<div class="s-login-card__head">
              ${renderBrand({ href: '#/' })}
              <h1 class="s-login-card__title">Go Route Sign In</h1>
            </div>`
          : `<div class="unified-login__head">
              <h1 class="p-lookup-hero__title">Sign in to Go Route</h1>
            </div>`
      }

      <div class="login-role-tabs" role="tablist" aria-label="Select login role">
        ${ROLES.map(
          (role) => `
          <button
            type="button"
            role="tab"
            aria-selected="${activeRole === role.id ? 'true' : 'false'}"
            class="login-role-tab ${activeRole === role.id ? 'is-active' : ''}"
            data-login-role="${role.id}"
          >
            ${escapeHtml(role.label)}
          </button>`
        ).join('')}
      </div>

      <div id="unified-login-err" class="alert ${errorVariant === 'warning' ? 'alert--warning' : 'alert--danger'} mt-3" role="alert" ${errorMsg ? '' : 'hidden'}>
        ${errorVariant === 'warning' ? icons.alert(18) : icons.xCircle(17)}
        <div>
          ${errorTitle ? `<div class="font-semibold" style="margin-bottom:2px;">${escapeHtml(errorTitle)}</div>` : ''}
          <span>${escapeHtml(errorMsg)}</span>
        </div>
      </div>

      ${
        activeRole === 'passenger'
          ? `<form id="passenger-ticket-form" class="p-lookup-form" novalidate>
              <div class="form-field">
                <label for="login-ticket-input" class="form-label">Ticket Number / Booking Reference</label>
                <div class="p-lookup-input-row">
                  <input
                    id="login-ticket-input"
                    name="ticketNumber"
                    type="text"
                    class="input mono"
                    placeholder="e.g. TKT-4021-552 or BKG-8842-104"
                    autocomplete="off"
                    required
                  />
                  <button type="submit" id="passenger-login-btn" class="btn btn--navy btn--lg">
                    ${icons.search(16)}
                    <span>View Bus</span>
                  </button>
                </div>
              </div>
            </form>

            <div class="row-wrap mt-3">
              <button type="button" id="toggle-bus-num-btn" class="btn btn--primary btn--sm">
                ${icons.search(15)}
                <span>${showBusFallback ? 'Hide Bus Number Search' : 'Search by Bus Number'}</span>
              </button>
              ${
                onOpenQrScanner
                  ? `<button type="button" id="login-scan-qr-btn" class="btn btn--secondary btn--sm">
                      ${icons.qr(15)}
                      <span>Scan Bus QR</span>
                    </button>`
                  : ''
              }
            </div>

            ${
              showBusFallback
                ? `<form id="bus-number-fallback-form" class="card card--compact mt-3 stack-sm" novalidate>
                    <label for="fallback-bus-input" class="form-label text-xs">Bus Number</label>
                    <div class="p-lookup-input-row">
                      <input id="fallback-bus-input" name="busNumber" class="input mono" placeholder="e.g. TN01N4021" autocomplete="off" />
                      <button type="submit" id="fallback-bus-btn" class="btn btn--primary">Find Bus</button>
                    </div>
                  </form>`
                : ''
            }`
          : staffOrAdminAuthHtml
      }
    `;

    contentHost.querySelectorAll('[data-login-role]').forEach((tab) => {
      tab.addEventListener('click', () => {
        activeRole = tab.dataset.loginRole;
        errorMsg = '';
        errorTitle = '';
        errorVariant = 'danger';
        unauthorizedEmail = '';
        otpSentToEmail = '';
        render();
      });
    });

    if (activeRole === 'passenger') {
      const form = contentHost.querySelector('#passenger-ticket-form');
      const ticketInput = contentHost.querySelector('#login-ticket-input');
      const submitBtn = contentHost.querySelector('#passenger-login-btn');

      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorMsg = '';
        const raw = ticketInput.value.trim();
        if (!raw) {
          errorMsg = 'Please enter your ticket or booking number.';
          shakeTargetId = 'passenger-login-btn';
          render();
          contentHost.querySelector('#login-ticket-input')?.focus();
          return;
        }
        setButtonLoading(submitBtn, true, 'Checking ticket...');
        try {
          const result = await signInPassengerByTicket(raw);
          showToast({
            title: 'Ticket verified',
            message: `Opening ${result.bus.displayCode || result.bus.busNumber}.`,
            type: 'success',
          });
          goToPassengerBus(result.bus.busNumber);
        } catch (err) {
          errorMsg = err?.message || 'Unable to find that ticket number.';
          shakeTargetId = 'passenger-login-btn';
          render();
        }
      });

      contentHost.querySelector('#login-scan-qr-btn')?.addEventListener('click', () => {
        onOpenQrScanner?.();
      });

      contentHost.querySelector('#toggle-bus-num-btn')?.addEventListener('click', () => {
        showBusFallback = !showBusFallback;
        errorMsg = '';
        render();
        if (showBusFallback) {
          contentHost.querySelector('#fallback-bus-input')?.focus();
        }
      });

      const busFallbackForm = contentHost.querySelector('#bus-number-fallback-form');
      busFallbackForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorMsg = '';
        const busInput = busFallbackForm.querySelector('#fallback-bus-input');
        const btn = busFallbackForm.querySelector('#fallback-bus-btn');
        const val = busInput?.value.trim() || '';
        if (!val) {
          errorMsg = 'Please enter a bus number.';
          shakeTargetId = 'fallback-bus-btn';
          render();
          contentHost.querySelector('#fallback-bus-input')?.focus();
          return;
        }
        setButtonLoading(btn, true, 'Searching...');
        try {
          if (onFindByBusNumber) {
            await onFindByBusNumber(val);
          } else {
            const bus = await lookupBus(val);
            goToPassengerBus(bus.busNumber);
          }
        } catch (err) {
          errorMsg = err?.message || 'Bus not found.';
          shakeTargetId = 'fallback-bus-btn';
          render();
        }
      });
    } else {
      contentHost.querySelectorAll('[data-auth-method]').forEach((btn) => {
        btn.addEventListener('click', () => {
          authMethod = btn.dataset.authMethod;
          errorMsg = '';
          render();
        });
      });

      const form = contentHost.querySelector('#auth-credentials-form');
      const emailInput = contentHost.querySelector('#auth-email-input');
      const pwdInput = contentHost.querySelector('#auth-password-input');
      const emailBtn = contentHost.querySelector('#email-signin-btn');
      const toggleVis = contentHost.querySelector('#toggle-password-vis');

      const otpForm = contentHost.querySelector('#auth-otp-form');
      const otpEmailInput = contentHost.querySelector('#otp-email-input');
      const otpSendBtn = contentHost.querySelector('#send-otp-link-btn');
      const otpResendBtn = contentHost.querySelector('#otp-resend-btn');
      const otpChangeEmailBtn = contentHost.querySelector('#otp-change-email-btn');

      const googleBtn = contentHost.querySelector('#google-signin-btn');
      const switchBtn = contentHost.querySelector('#switch-google-acct-btn');

      emailInput?.addEventListener('input', () => {
        emailDraft = emailInput.value;
      });
      otpEmailInput?.addEventListener('input', () => {
        emailDraft = otpEmailInput.value;
      });

      toggleVis?.addEventListener('click', () => {
        const curVal = pwdInput?.value || '';
        showPassword = !showPassword;
        if (pwdInput) {
          pwdInput.type = showPassword ? 'text' : 'password';
          pwdInput.value = curVal;
          toggleVis.innerHTML = showPassword ? icons.eyeOff(16) : icons.eye(16);
          toggleVis.setAttribute('aria-label', showPassword ? 'Hide password' : 'Show password');
        }
      });

      const forgotBtn = contentHost.querySelector('#forgot-password-btn');
      forgotBtn?.addEventListener('click', async () => {
        errorMsg = '';
        const email = emailInput?.value.trim() || emailDraft;
        if (!email) {
          errorMsg = 'Please enter your email ID above first to reset your password.';
          render();
          emailInput?.focus();
          return;
        }
        try {
          await sendCurrentUserPasswordReset(email);
          showToast({
            title: 'Password reset email sent',
            message: `Check ${email} for instructions to reset your password.`,
            type: 'success',
          });
        } catch (err) {
          errorMsg = err?.message || 'Unable to send password reset email.';
          render();
        }
      });

      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorMsg = '';
        unauthorizedEmail = '';
        const email = emailInput.value.trim();
        const password = pwdInput.value;
        emailDraft = email;

        if (!email || !password) {
          errorMsg = 'Enter both your email ID and password.';
          shakeTargetId = 'email-signin-btn';
          render();
          return;
        }

        setButtonLoading(emailBtn, true, 'Signing in...');
        try {
          if (activeRole === 'admin') {
            const session = await signInAdminWithEmailPassword(email, password);
            showToast({
              title: 'Admin signed in',
              message: `Signed in as ${session.email || session.adminId}.`,
              type: 'success',
            });
            navigate('#/admin');
          } else {
            const session = await signInStaffWithEmailPassword(email, password);
            showToast({
              title: `Welcome, ${session.name}`,
              message: `${session.role} portal ready.`,
              type: 'success',
            });
            navigate('#/staff');
          }
        } catch (err) {
          applyLoginError(err, 'Sign-in failed.');
          shakeTargetId = 'email-signin-btn';
          render();
        }
      });

      const sendOtpLink = async (targetEmail, btnEl) => {
        errorMsg = '';
        unauthorizedEmail = '';
        const targetBtnId = btnEl?.id || 'send-otp-link-btn';
        const clean = String(targetEmail || '').trim();
        if (!clean) {
          errorMsg = 'Enter your email ID.';
          shakeTargetId = targetBtnId;
          render();
          return;
        }
        emailDraft = clean;
        setButtonLoading(btnEl, true, 'Sending Email OTP...');
        try {
          const res = await requestAuthEmailOtpLink(clean, activeRole);
          otpSentToEmail = res.email;
          showToast({
            title: 'Email OTP link sent',
            message: `Check ${res.email} to complete sign-in.`,
            type: 'success',
          });
          render();
        } catch (err) {
          errorMsg = err?.message || 'Unable to send Email OTP link.';
          shakeTargetId = targetBtnId;
          render();
        }
      };

      otpForm?.addEventListener('submit', (e) => {
        e.preventDefault();
        sendOtpLink(otpEmailInput?.value, otpSendBtn);
      });

      const otpVerifyForm = contentHost.querySelector('#otp-verify-form');
      const otpCodeInput = contentHost.querySelector('#otp-code-input');
      const otpVerifyBtn = contentHost.querySelector('#verify-otp-btn');
      otpVerifyForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorMsg = '';
        unauthorizedEmail = '';
        const codeOrUrl = otpCodeInput?.value.trim() || '';
        if (!codeOrUrl) {
          errorMsg = 'Paste the sign-in link or verification code from your email.';
          shakeTargetId = 'verify-otp-btn';
          render();
          contentHost.querySelector('#otp-code-input')?.focus();
          return;
        }
        setButtonLoading(otpVerifyBtn, true, 'Verifying...');
        try {
          const res = await completeAuthFromEmailOtpLink(otpSentToEmail || emailDraft, activeRole, codeOrUrl);
          setButtonSuccess(otpVerifyBtn, 'Verified');
          showToast({
            title: res.role === 'admin' ? 'Admin signed in' : `Welcome, ${res.session.name}`,
            message: 'Email verification succeeded.',
            type: 'success',
          });
          await new Promise((resolve) => window.setTimeout(resolve, 650));
          if (res.role === 'admin') {
            navigate('#/admin');
          } else {
            navigate('#/staff');
          }
        } catch (err) {
          applyLoginError(err, 'Unable to verify that code or link.');
          shakeTargetId = 'verify-otp-btn';
          render();
        }
      });

      otpResendBtn?.addEventListener('click', () => {
        sendOtpLink(otpSentToEmail || emailDraft, otpResendBtn);
      });

      otpChangeEmailBtn?.addEventListener('click', () => {
        otpSentToEmail = '';
        errorMsg = '';
        render();
      });

      const handleOAuthSignIn = async (providerFn, btnEl, loadingLabel) => {
        errorMsg = '';
        unauthorizedEmail = '';
        setButtonLoading(btnEl, true, loadingLabel);
        try {
          if (activeRole === 'admin') {
            const session = await providerFn();
            showToast({
              title: 'Admin signed in',
              message: `Signed in as ${session.email || session.adminId}.`,
              type: 'success',
            });
            navigate('#/admin');
          } else {
            const session = await providerFn();
            showToast({
              title: `Welcome, ${session.name}`,
              message: `${session.role} portal ready.`,
              type: 'success',
            });
            navigate('#/staff');
          }
        } catch (err) {
          applyLoginError(err, 'Sign-in failed.');
          shakeTargetId = btnEl?.id || '';
          render();
        }
      };

      googleBtn?.addEventListener('click', () => {
        const fn = activeRole === 'admin' ? signInAdminWithGoogle : signInStaffWithGoogle;
        handleOAuthSignIn(fn, googleBtn, 'Signing in with Google...');
      });

      switchBtn?.addEventListener('click', async () => {
        await signOutFirebase();
        errorMsg = '';
        unauthorizedEmail = '';
        otpSentToEmail = '';
        render();
      });
    }

    if (shakeTargetId) {
      const targetBtn = contentHost.querySelector(`#${shakeTargetId}`);
      shakeTargetId = '';
      triggerButtonShake(targetBtn);
    }
  };

  render();
}
