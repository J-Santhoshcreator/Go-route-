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

export function isSafeImageUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(raw)) return true;
  try {
    const parsed = new URL(raw, typeof window !== 'undefined' ? window.location.origin : 'https://localhost');
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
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

export function normalizeTicketKey(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 64);
}

export function getInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return 'GR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function renderStaffAvatar({ photoUrl = '', fullName = 'Staff', size = 48, className = '' } = {}) {
  const cleanUrl = String(photoUrl || '').trim();
  const safeUrl = cleanUrl && isSafeImageUrl(cleanUrl) ? cleanUrl : '';
  const initials = getInitials(fullName);
  const style = `width:${size}px; height:${size}px;`;
  return `
    <span class="staff-avatar ${className}" style="${style}" aria-hidden="true">
      <span class="staff-avatar__initials">${escapeHtml(initials)}</span>
      ${
        safeUrl
          ? `<img class="staff-avatar__img" src="${escapeHtml(safeUrl)}" alt="${escapeHtml(fullName)}" loading="lazy" onerror="this.remove()" />`
          : ''
      }
    </span>
  `;
}

export function compressImageFileToDataUrl(file, { maxSize = 200, quality = 0.82, maxChars = 90000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!file || !String(file.type || '').startsWith('image/')) {
      reject(new Error('Please select a valid image file (PNG, JPG, WebP).'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Unable to read the selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unable to decode the selected image file.'));
      img.onload = () => {
        const ratio = Math.min(1, maxSize / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round((img.width || maxSize) * ratio));
        const height = Math.max(1, Math.round((img.height || maxSize) * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Image processing is unavailable in this browser.'));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        let dataUrl = canvas.toDataURL('image/webp', quality);
        if (!dataUrl.startsWith('data:image/webp') || dataUrl.length > maxChars) {
          dataUrl = canvas.toDataURL('image/jpeg', Math.min(quality, 0.76));
        }
        if (dataUrl.length > maxChars) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.55);
        }
        if (dataUrl.length > maxChars) {
          reject(new Error('Image is still too large after compression. Choose a smaller photo.'));
          return;
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export function downloadDataUrlFile(filename, dataUrl) {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
