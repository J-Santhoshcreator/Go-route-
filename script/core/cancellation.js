/**
 * GoRoute Time-Based Ticket Cancellation & Refund Policy Helper
 * Shared across Passenger and Admin portals so both display identical refund amounts.
 */
import { escapeHtml } from './utils.js';

export const CANCELLATION_POLICY_TIERS = Object.freeze([
  Object.freeze({
    id: 'tier_24h',
    minHours: 24,
    label: '24+ hours before departure',
    shortLabel: '24+ hrs before',
    refundPercent: 100,
    feePercent: 0,
    note: 'Free cancellation',
  }),
  Object.freeze({
    id: 'tier_12h',
    minHours: 12,
    label: '12 to 24 hours before departure',
    shortLabel: '12–24 hrs before',
    refundPercent: 75,
    feePercent: 25,
    note: '25% cancellation fee',
  }),
  Object.freeze({
    id: 'tier_4h',
    minHours: 4,
    label: '4 to 12 hours before departure',
    shortLabel: '4–12 hrs before',
    refundPercent: 50,
    feePercent: 50,
    note: '50% cancellation fee',
  }),
  Object.freeze({
    id: 'tier_2h',
    minHours: 2,
    label: '2 to 4 hours before departure',
    shortLabel: '2–4 hrs before',
    refundPercent: 25,
    feePercent: 75,
    note: '75% cancellation fee',
  }),
  Object.freeze({
    id: 'tier_under_2h',
    minHours: -Infinity,
    label: 'Less than 2 hours before departure or after departure',
    shortLabel: 'Under 2 hrs / departed',
    refundPercent: 0,
    feePercent: 100,
    note: 'No refund',
  }),
]);

export function parseDepartureDateTime(travelDate, departureTime) {
  const dateRaw = String(travelDate || '').trim();
  const dateMatch = dateRaw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dateMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const timeRaw = String(departureTime || '08:00').trim();
  const timeMatch = timeRaw.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
  let hours = 8;
  let minutes = 0;

  if (timeMatch) {
    hours = Number(timeMatch[1]);
    minutes = Number(timeMatch[2]);
    const meridiem = (timeMatch[3] || '').toUpperCase();
    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || minutes < 0 || minutes > 59) {
      return null;
    }
    if (meridiem) {
      if (hours < 1 || hours > 12) return null;
      if (meridiem === 'AM') {
        hours = hours === 12 ? 0 : hours;
      } else {
        hours = hours === 12 ? 12 : hours + 12;
      }
    } else if (hours < 0 || hours > 23) {
      return null;
    }
  }

  const dt = new Date(year, month - 1, day, hours, minutes, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function formatTimeUntilDeparture(hoursUntilDeparture) {
  if (!Number.isFinite(hoursUntilDeparture)) return 'Departure time unavailable';
  if (hoursUntilDeparture <= 0) {
    const agoHrs = Math.abs(hoursUntilDeparture);
    if (agoHrs < 1) return 'Departed less than 1 hr ago';
    if (agoHrs < 24) return `Departed ${Math.floor(agoHrs)}h ago`;
    const agoDays = Math.floor(agoHrs / 24);
    return `Departed ${agoDays}d ago`;
  }
  const totalMinutes = Math.round(hoursUntilDeparture * 60);
  if (totalMinutes < 60) {
    return `${totalMinutes} min before departure`;
  }
  const days = Math.floor(totalMinutes / (60 * 24));
  const remHours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const remMins = totalMinutes % 60;
  if (days > 0) {
    return remHours > 0
      ? `${days}d ${remHours}h before departure`
      : `${days}d before departure`;
  }
  return remMins > 0
    ? `${remHours}h ${remMins}m before departure`
    : `${remHours}h before departure`;
}

export function calculateCancellationRefund(booking, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const forceFullRefund = Boolean(options.forceFullRefund);
  const totalFareRaw = Number(booking?.totalFare ?? 0);
  const totalFare = Number.isFinite(totalFareRaw) && totalFareRaw > 0 ? Math.round(totalFareRaw) : 0;
  const isPaid = booking?.paymentStatus === 'Paid' || Boolean(booking?.paymentId);

  const departureDateTime = parseDepartureDateTime(booking?.travelDate, booking?.departureTime);
  const hoursUntilDeparture = departureDateTime
    ? (departureDateTime.getTime() - now.getTime()) / (1000 * 60 * 60)
    : 0;
  const isAlreadyDeparted = departureDateTime ? hoursUntilDeparture <= 0 : false;

  let matchedTier = CANCELLATION_POLICY_TIERS[CANCELLATION_POLICY_TIERS.length - 1];
  if (departureDateTime) {
    for (const tier of CANCELLATION_POLICY_TIERS) {
      if (hoursUntilDeparture >= tier.minHours) {
        matchedTier = tier;
        break;
      }
    }
  }

  const refundPercent = forceFullRefund ? 100 : matchedTier.refundPercent;
  const feePercent = 100 - refundPercent;
  const refundAmount = Math.round((totalFare * refundPercent) / 100);
  const cancellationFee = Math.max(0, totalFare - refundAmount);
  const tierId = forceFullRefund ? 'admin_override' : matchedTier.id;
  const tierLabel = forceFullRefund
    ? 'Full refund override (operator / admin)'
    : matchedTier.label;

  let refundStatus = 'None';
  if (totalFare > 0 && isPaid) {
    refundStatus = refundAmount > 0 ? 'Pending' : 'No Refund';
  } else if (totalFare > 0) {
    refundStatus = refundAmount > 0 ? 'Pending' : 'No Refund';
  }

  const timeRemainingLabel = formatTimeUntilDeparture(
    departureDateTime ? hoursUntilDeparture : NaN
  );

  return {
    totalFare,
    hoursUntilDeparture: departureDateTime ? Number(hoursUntilDeparture.toFixed(2)) : null,
    departureDateTime,
    departureIso: departureDateTime ? departureDateTime.toISOString() : null,
    isAlreadyDeparted,
    isPaid,
    tierId,
    tierLabel,
    refundPercent,
    feePercent,
    refundAmount,
    cancellationFee,
    refundStatus,
    timeRemainingLabel,
    policyTiers: CANCELLATION_POLICY_TIERS,
  };
}

export function renderRefundPolicyTableHtml(activeTierId = null) {
  return `
    <div class="table-wrap" style="border-radius:var(--radius-md); overflow:hidden;">
      <table class="table" style="font-size:var(--text-xs);">
        <thead>
          <tr>
            <th>Time Before Departure</th>
            <th>Refund</th>
            <th>Fee</th>
          </tr>
        </thead>
        <tbody>
          ${CANCELLATION_POLICY_TIERS.map((tier) => {
            const isActive = activeTierId === tier.id;
            return `
              <tr ${isActive ? 'style="background:var(--color-primary-soft, #eef6ff); font-weight:600;"' : ''}>
                <td>
                  ${escapeHtml(tier.shortLabel)}
                  ${isActive ? ' <span class="badge badge--info" style="margin-left:4px;">Current</span>' : ''}
                </td>
                <td class="tabular" style="color:${tier.refundPercent > 0 ? 'var(--color-success)' : 'var(--color-danger)'};">${tier.refundPercent}%</td>
                <td class="tabular">${tier.feePercent}%</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function getRefundBadgeClass(refundPercent) {
  if (refundPercent === 100) return 'badge--success';
  if (refundPercent > 0) return 'badge--warning';
  return 'badge--danger';
}

export function renderRefundBreakdownHtml(calc, { compact = false } = {}) {
  const refundColor = calc.refundAmount > 0 ? 'var(--color-success)' : 'var(--color-danger)';
  const badgeCls = getRefundBadgeClass(calc.refundPercent);
  return `
    <div class="card card--compact stack-sm" style="background:var(--color-surface-alt, #f8fafc); border-color:${calc.refundAmount > 0 ? '#bfe0cd' : '#f1c6c6'};">
      <div class="row-between" style="flex-wrap:wrap; gap:6px;">
        <span class="text-xs font-semibold" style="color:var(--color-navy);">Refund Calculation</span>
        <span class="badge ${badgeCls}">
          ${calc.refundPercent}% Return
        </span>
      </div>
      <div class="text-xs text-muted">${escapeHtml(calc.timeRemainingLabel)} · ${escapeHtml(calc.tierLabel)}</div>
      <div class="kv-list ${compact ? 'text-xs' : 'text-sm'}">
        <div>
          <div class="kv-item__label">Original Fare</div>
          <div class="kv-item__value tabular">₹${calc.totalFare.toLocaleString('en-IN')}</div>
        </div>
        <div>
          <div class="kv-item__label">Cancellation Fee (${calc.feePercent}%)</div>
          <div class="kv-item__value tabular">−₹${calc.cancellationFee.toLocaleString('en-IN')}</div>
        </div>
        <div>
          <div class="kv-item__label">Money Returned to Passenger</div>
          <div class="kv-item__value tabular font-semibold" style="font-size:${compact ? 'var(--text-sm)' : 'var(--text-lg)'}; color:${refundColor};">
            ₹${calc.refundAmount.toLocaleString('en-IN')}
          </div>
        </div>
      </div>
    </div>
  `;
}

export function formatRefundStatusBadge(status) {
  const s = String(status || 'None');
  if (s === 'Refunded') return { cls: 'badge--success', label: 'Refunded' };
  if (s === 'Pending') return { cls: 'badge--warning', label: 'Refund Pending' };
  if (s === 'No Refund') return { cls: 'badge--danger', label: 'No Refund' };
  return { cls: 'badge--neutral', label: 'None' };
}
