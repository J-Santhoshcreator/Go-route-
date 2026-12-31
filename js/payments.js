/**
 * GoRoute Localhost Razorpay Payment Integration
 * Communicates strictly with same-origin /api/payments/* Express routes on localhost:3000.
 * Razorpay Key Secret remains on server.ts and is never exposed in browser code.
 */

const RAZORPAY_SCRIPT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
let razorpayLoadPromise = null;

function loadRazorpayCheckoutScript() {
  if (typeof window.Razorpay === 'function') {
    return Promise.resolve();
  }
  if (razorpayLoadPromise) {
    return razorpayLoadPromise;
  }
  razorpayLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${RAZORPAY_SCRIPT_SRC}"]`);
    if (existing && typeof window.Razorpay === 'function') {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = RAZORPAY_SCRIPT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      razorpayLoadPromise = null;
      reject(new Error('Unable to load Razorpay Checkout SDK. Check your internet connection.'));
    };
    document.head.appendChild(script);
  });
  return razorpayLoadPromise;
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  let payload = {};
  try {
    payload = await res.json();
  } catch {
    payload = {};
  }
  if (!res.ok) {
    throw new Error(payload?.error || `Razorpay request failed (${res.status}).`);
  }
  return payload;
}

export async function fetchPaymentGatewayConfig() {
  try {
    return await apiJson('/api/payments/config', { method: 'GET' });
  } catch {
    return {
      currency: 'INR',
      localhostReady: false,
      razorpay: { enabled: false, keyId: null, mode: null },
    };
  }
}

export async function refundVerifiedPayment(payment) {
  if (!payment?.paymentId || !payment?.refundToken) return null;
  try {
    return await apiJson('/api/payments/refund', {
      method: 'POST',
      body: JSON.stringify({
        paymentProvider: 'razorpay',
        paymentId: payment.paymentId,
        refundToken: payment.refundToken,
      }),
    });
  } catch {
    return null;
  }
}

function formatRazorpayPrefillContact(rawPhone) {
  const raw = String(rawPhone || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (raw.startsWith('+') && digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length > 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  return digits;
}

export async function processRazorpayPayment(orderPayload, config, { onStatus } = {}) {
  let activeConfig = config;
  if (!activeConfig?.razorpay?.enabled) {
    activeConfig = await fetchPaymentGatewayConfig();
  }
  if (!activeConfig?.razorpay?.enabled) {
    const issue = activeConfig?.razorpay?.issue;
    if (issue === 'invalid_key_id') {
      throw new Error(
        'RAZORPAY_KEY_ID is invalid: it must include the full rzp_live_ or rzp_test_ prefix at the start (not just the ID characters). Update it in Secrets and redeploy.'
      );
    }
    if (issue === 'duplicate_key_secret') {
      throw new Error(
        'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET cannot be the same value. Paste your Key ID and Key Secret separately in Secrets.'
      );
    }
    throw new Error(
      'Razorpay is not configured on the server yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings > Secrets (or .env) and restart.'
    );
  }

  onStatus?.('creating_order', 'Preparing secure payment...');
  const order = await apiJson('/api/payments/razorpay/order', {
    method: 'POST',
    body: JSON.stringify(orderPayload),
  });

  await loadRazorpayCheckoutScript();

  const prefill = {
    name: String(orderPayload.passengerName || '').trim(),
  };
  const cleanEmail = String(orderPayload.passengerEmail || '').trim();
  if (cleanEmail) {
    prefill.email = cleanEmail;
  }
  const cleanContact = formatRazorpayPrefillContact(orderPayload.passengerPhone);
  if (cleanContact) {
    prefill.contact = cleanContact;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let lastFailure = null;

    const rzp = new window.Razorpay({
      key: order.keyId,
      amount: order.amountPaise,
      currency: order.currency || 'INR',
      name: 'Go Route',
      description: `${orderPayload.busNumber} · Seat(s) ${orderPayload.seatNumbers.join(', ')}`,
      order_id: order.orderId,
      prefill,
      retry: {
        enabled: true,
        max_count: 3,
      },
      theme: { color: '#17365D' },
      modal: {
        confirm_close: true,
        ondismiss: () => {
          if (!settled) {
            settled = true;
            onStatus?.('idle', '');
            const failMsg = lastFailure?.description
              ? `${lastFailure.description}${lastFailure.reason ? ` (${lastFailure.reason.replace(/_/g, ' ')})` : ''}`
              : 'Razorpay payment window was closed before completing payment.';
            reject(new Error(failMsg));
          }
        },
      },
      handler: async (response) => {
        try {
          onStatus?.('verifying', 'Verifying payment with Razorpay...');
          const verified = await apiJson('/api/payments/razorpay/verify', {
            method: 'POST',
            body: JSON.stringify(response),
          });
          settled = true;
          resolve(verified);
        } catch (err) {
          settled = true;
          onStatus?.('idle', '');
          reject(err);
        }
      },
    });

    // Store failure reason while Razorpay keeps the modal open for user retries;
    // only reject once the user dismisses/abandons checkout or exhausts retries.
    rzp.on('payment.failed', (resp) => {
      if (resp?.error) {
        lastFailure = resp.error;
      }
    });

    onStatus?.('checkout_open', '');
    rzp.open();
  });
}
