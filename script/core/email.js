/**
 * Go Route Client Email Notification Helper
 * Calls same-origin server routes backed by Resend.
 * RESEND_API_KEY remains strictly on the server (server.ts).
 */

async function postEmailJson(url, payload) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && Boolean(data.sent), ...data };
  } catch {
    return { ok: false, sent: false };
  }
}

export async function fetchEmailConfig() {
  try {
    const res = await fetch('/api/email/config', { method: 'GET' });
    if (!res.ok) return { provider: 'resend', enabled: false, adminAlertsConfigured: false };
    return await res.json();
  } catch {
    return { provider: 'resend', enabled: false, adminAlertsConfigured: false };
  }
}

export async function sendBookingConfirmationEmail(booking) {
  if (!booking?.passengerEmail || !booking?.bookingId) {
    return { ok: false, sent: false, skipped: true };
  }
  return postEmailJson('/api/email/booking-confirmation', {
    bookingId: booking.bookingId,
    passengerName: booking.passengerName || '',
    passengerEmail: booking.passengerEmail,
    busNumber: booking.busNumber,
    travelDate: booking.travelDate,
    departureTime: booking.departureTime || '',
    boardingStop: booking.boardingStop || '',
    dropStop: booking.dropStop || '',
    seatNumbers: booking.seatNumbers || [],
    totalFare: booking.totalFare,
    paymentId: booking.paymentId || '',
  });
}

export async function sendWelcomeEmail({ name, email, referenceId = '' }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) {
    return { ok: false, sent: false, skipped: true };
  }
  const storageKey = 'goroute_welcomed_emails_v1';
  let seen = [];
  try {
    seen = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (!Array.isArray(seen)) seen = [];
    if (seen.includes(cleanEmail)) {
      return { ok: true, sent: true, duplicate: true };
    }
  } catch {
    seen = [];
  }
  const res = await postEmailJson('/api/email/welcome', {
    name: name || '',
    email: cleanEmail,
    referenceId,
  });
  if (res.sent) {
    try {
      const next = [...new Set([...seen, cleanEmail])].slice(-50);
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // ignore storage quota failures
    }
  }
  return res;
}

export async function sendBookingCancellationEmail(booking) {
  if (!booking?.passengerEmail || !booking?.bookingId) {
    return { ok: false, sent: false, skipped: true };
  }
  return postEmailJson('/api/email/booking-cancellation', {
    bookingId: booking.bookingId,
    passengerName: booking.passengerName || '',
    passengerEmail: booking.passengerEmail,
    busNumber: booking.busNumber || '',
    travelDate: booking.travelDate || '',
    boardingStop: booking.boardingStop || '',
    dropStop: booking.dropStop || '',
    seatNumbers: booking.seatNumbers || [],
    totalFare: booking.totalFare || 0,
    refundAmount: booking.refundAmount,
    refundPercent: booking.refundPercent,
    cancellationFee: booking.cancellationFee,
    refundTier: booking.refundTier || '',
    cancelledBy: booking.cancelledBy || '',
    paymentId: booking.paymentId || '',
    refundStatus: booking.refundStatus || 'Pending',
    reason: booking.reason || 'cancelled',
  });
}

export async function sendThankYouEmail({
  referenceId = '',
  name = '',
  email = '',
  reason = 'feedback',
  rating = 0,
  category = '',
}) {
  if (!email) {
    return { ok: false, sent: false, skipped: true };
  }
  return postEmailJson('/api/email/thank-you', {
    referenceId,
    name,
    email,
    reason,
    rating,
    category,
  });
}

export async function sendContactConfirmationEmail({ referenceId, name, email, topic }) {
  if (!referenceId || !email) {
    return { ok: false, sent: false, skipped: true };
  }
  return postEmailJson('/api/email/contact-confirmation', {
    referenceId,
    name: name || '',
    email,
    topic: topic || 'General Feedback',
  });
}

export async function sendEmergencyAlertEmail(report) {
  if (!report?.requestId || !report?.busNumber) {
    return { ok: false, sent: false, skipped: true };
  }
  return postEmailJson('/api/email/emergency-alert', {
    requestId: report.requestId,
    busNumber: report.busNumber,
    category: report.category || '',
    passengerRef: report.passengerRef || '',
  });
}
