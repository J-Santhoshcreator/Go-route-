/**
 * GoRoute Utility Functions
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeBusNumber(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function generateId(prefix = 'ID') {
  const now = new Date();
  const y = String(now.getFullYear()).slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${y}${m}${d}-${rand}`;
}

export function formatDateTime(isoString) {
  if (!isoString) return 'Not available';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRelativeTime(isoString) {
  if (!isoString) return 'Unavailable';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return 'Unavailable';
  const diffSec = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatDateTime(isoString);
}

export function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

export function maskContact(phone) {
  if (!phone) return 'Not available';
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length < 4) return 'Available via desk';
  return `Desk relay · ending ${digits.slice(-4)}`;
}

export function downloadTextFile(filename, content, mimeType = 'image/svg+xml') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function statusBadgeClass(status) {
  const s = String(status || '').toLowerCase();
  if (['approved', 'verified', 'active', 'on time', 'live', 'handled', 'completed'].includes(s)) {
    return 'badge--success';
  }
  if (['pending', 'acknowledged', 'stale', 'boarding', 'delayed'].includes(s)) {
    return 'badge--warning';
  }
  if (['declined', 'not verified', 'inactive', 'emergency', 'disconnected', 'cancelled'].includes(s)) {
    return 'badge--danger';
  }
  return 'badge--neutral';
}

export function formatLocationStatus(status) {
  const allowed = {
    live: 'Live',
    stale: 'Stale',
    unavailable: 'Unavailable',
    disconnected: 'Disconnected',
  };
  return allowed[String(status || '').toLowerCase()] || 'Unavailable';
}
