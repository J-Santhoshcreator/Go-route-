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

export async function processRazorpayPayment(orderPayload, config, { onStatus } = {}) {
  if (!config?.razorpay?.enabled) {
    throw new Error(
      'Razorpay is not connected yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to your .env file in the project root and restart the localhost server.'
    );
  }

  onStatus?.('creating_order', 'Preparing secure payment...');
  const order = await apiJson('/api/payments/razorpay/order', {
    method: 'POST',
    body: JSON.stringify(orderPayload),
  });

  await loadRazorpayCheckoutScript();

  return new Promise((resolve, reject) => {
    let settled = false;
    const rzp = new window.Razorpay({
      key: order.keyId,
      amount: order.amountPaise,
      currency: order.currency || 'INR',
      name: 'Go Route',
      description: `${orderPayload.busNumber} · Seat(s) ${orderPayload.seatNumbers.join(', ')}`,
      order_id: order.orderId,
      prefill: {
        name: orderPayload.passengerName,
        email: orderPayload.passengerEmail || '',
        contact: orderPayload.passengerPhone,
      },
      theme: { color: '#17365D' },
      modal: {
        ondismiss: () => {
          if (!settled) {
            settled = true;
            onStatus?.('idle', '');
            reject(new Error('Razorpay payment window was closed before completing payment.'));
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

    rzp.on('payment.failed', (resp) => {
      if (!settled) {
        settled = true;
        onStatus?.('idle', '');
        reject(new Error(resp?.error?.description || 'Razorpay payment failed.'));
      }
    });

    onStatus?.('checkout_open', '');
    rzp.open();
  });
}
