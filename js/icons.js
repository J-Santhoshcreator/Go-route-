/**
 * Clean inline SVG icons — zero emojis, functional UI affordances only.
 */
const svgWrap = (inner, size = 18) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

export const icons = {
  bus: (s) =>
    svgWrap(
      '<rect x="4" y="3" width="16" height="14" rx="2"/><path d="M4 11h16"/><path d="M8 17v3"/><path d="M16 17v3"/><circle cx="8" cy="14" r="1"/><circle cx="16" cy="14" r="1"/>',
      s
    ),
  ticket: (s) =>
    svgWrap(
      '<path d="M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1.5a1.5 1.5 0 0 0 0 3V15a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1.5a1.5 1.5 0 0 0 0-3V9z"/><path d="M13 7v10"/>',
      s
    ),
  creditCard: (s) =>
    svgWrap('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/><path d="M6 15h4"/>', s),
  search: (s) => svgWrap('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>', s),
  qr: (s) =>
    svgWrap(
      '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3z"/><path d="M20 14v3"/><path d="M14 20h6"/>',
      s
    ),
  route: (s) =>
    svgWrap(
      '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H13a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h4.5"/>',
      s
    ),
  mapPin: (s) =>
    svgWrap(
      '<path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
      s
    ),
  clock: (s) => svgWrap('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>', s),
  alert: (s) =>
    svgWrap(
      '<path d="M12 3l9.5 17H2.5L12 3z"/><path d="M12 9v5"/><path d="M12 17h.01"/>',
      s
    ),
  check: (s) => svgWrap('<path d="M20 6L9 17l-5-5"/>', s),
  checkCircle: (s) =>
    svgWrap('<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>', s),
  info: (s) =>
    svgWrap('<circle cx="12" cy="12" r="9"/><path d="M12 10v6"/><path d="M12 7h.01"/>', s),
  x: (s) => svgWrap('<path d="M18 6L6 18"/><path d="M6 6l12 12"/>', s),
  xCircle: (s) =>
    svgWrap('<circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6"/><path d="M9 9l6 6"/>', s),
  chevronDown: (s) => svgWrap('<path d="M6 9l6 6 6-6"/>', s),
  arrowUp: (s) => svgWrap('<path d="M12 19V5"/><path d="M5 12l7-7 7 7"/>', s),
  arrowDown: (s) => svgWrap('<path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/>', s),
  arrowRight: (s) => svgWrap('<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>', s),
  swap: (s) =>
    svgWrap(
      '<path d="M7 16l-4-4 4-4"/><path d="M3 12h14"/><path d="M17 8l4 4-4 4"/><path d="M21 12H10"/>',
      s
    ),
  home: (s) => svgWrap('<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-7h6v7"/>', s),
  bell: (s) =>
    svgWrap(
      '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
      s
    ),
  user: (s) => svgWrap('<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>', s),
  users: (s) =>
    svgWrap(
      '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9" r="2.5"/><path d="M17 13.5c2.2 0 4.5 1.4 4.5 4.5"/>',
      s
    ),
  shield: (s) =>
    svgWrap('<path d="M12 3l8 3.5V12c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6.5L12 3z"/><path d="M9 12l2 2 4-4"/>', s),
  menu: (s) => svgWrap('<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/>', s),
  dashboard: (s) =>
    svgWrap(
      '<rect x="3" y="3" width="7" height="8" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="15" width="7" height="6" rx="1"/>',
      s
    ),
  database: (s) =>
    svgWrap(
      '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3"/>',
      s
    ),
  plus: (s) => svgWrap('<path d="M12 5v14"/><path d="M5 12h14"/>', s),
  edit: (s) => svgWrap('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>', s),
  trash: (s) =>
    svgWrap('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v5"/><path d="M14 11v5"/>', s),
  eye: (s) =>
    svgWrap('<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/>', s),
  eyeOff: (s) =>
    svgWrap(
      '<path d="M17.9 17.9A10.1 10.1 0 0 1 12 19c-6.5 0-10-7-10-7a18 18 0 0 1 4.2-5"/><path d="M9.9 5.2A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-2.2 3.3"/><path d="M3 3l18 18"/>',
      s
    ),
  logout: (s) =>
    svgWrap('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/>', s),
  refresh: (s) =>
    svgWrap('<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>', s),
  download: (s) =>
    svgWrap('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/>', s),
  calendar: (s) =>
    svgWrap('<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/>', s),
  phone: (s) =>
    svgWrap('<path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3.1 5.2 2 2 0 0 1 5.1 3h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.9a2 2 0 0 1-.5 2.1L9.1 11a16 16 0 0 0 3.9 3.9l1.3-1.2a2 2 0 0 1 2.1-.5c.9.3 1.9.6 2.9.7a2 2 0 0 1 1.7 2z"/>', s),
  mail: (s) =>
    svgWrap('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 6l10 7 10-7"/>', s),
  camera: (s) =>
    svgWrap('<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>', s),
  locate: (s) =>
    svgWrap('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3"/><path d="M12 19v3"/><path d="M2 12h3"/><path d="M19 12h3"/>', s),
  link: (s) =>
    svgWrap('<path d="M10 13a5 5 0 0 0 7.5.5l2.5-2.5a5 5 0 0 0-7-7L11.5 5"/><path d="M14 11a5 5 0 0 0-7.5-.5L4 13a5 5 0 0 0 7 7l1.5-1.5"/>', s),
  lock: (s) =>
    svgWrap('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', s),
  sparkles: (s) =>
    svgWrap(
      '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z"/><path d="M19 3v3"/><path d="M20.5 4.5h-3"/><path d="M5 17v3"/><path d="M6.5 18.5h-3"/>',
      s
    ),
  google: (s = 18) =>
    `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3.02h3.88c2.27-2.09 3.54-5.17 3.54-8.89z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.02c-1.07.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.27v3.12A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.28 14.27A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.27V6.61H1.27A12 12 0 0 0 0 12c0 1.94.46 3.77 1.27 5.39l4.01-3.12z"/><path fill="#EA4335" d="M12 4.77c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.61l4.01 3.12C6.23 6.88 8.88 4.77 12 4.77z"/></svg>`,
  apple: (s = 18) =>
    `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="currentColor" aria-hidden="true"><path d="M16.36 12.83c-.03-2.85 2.33-4.22 2.44-4.29-1.33-1.95-3.4-2.21-4.13-2.24-1.74-.18-3.42 1.04-4.31 1.04-.9 0-2.27-1.02-3.74-.99-1.91.03-3.68 1.12-4.66 2.83-2 3.47-.51 8.6 1.43 11.41.95 1.38 2.09 2.93 3.58 2.87 1.44-.06 1.99-.93 3.73-.93 1.74 0 2.24.93 3.75.9 1.55-.03 2.53-1.4 3.47-2.79 1.11-1.61 1.56-3.18 1.58-3.26-.04-.02-3.01-1.15-3.14-4.55zM13.52 4.53c.79-.96 1.32-2.29 1.18-3.63-1.14.05-2.53.76-3.34 1.72-.72.83-1.36 2.19-1.19 3.49 1.27.1 2.56-.63 3.35-1.58z"/></svg>`,
};
