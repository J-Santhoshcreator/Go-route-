import dotenv from 'dotenv';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { Resend } from 'resend';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

interface PendingRazorpayOrder {
  orderId: string;
  amountInr: number;
  amountPaise: number;
  busNumber: string;
  travelDate: string;
  seatNumbers: string[];
  createdAtMs: number;
}

const pendingOrders = new Map<string, PendingRazorpayOrder>();
const REFUND_TOKEN_TTL_MS = 15 * 60 * 1000;
const REFUND_SIGNING_SECRET =
  String(process.env.REFUND_SIGNING_SECRET || '').trim() ||
  crypto.randomBytes(32).toString('hex');
const consumedRefundPayments = new Map<string, number>();

function issueRefundToken(paymentId: string): string {
  const exp = Date.now() + REFUND_TOKEN_TTL_MS;
  const payload = `${paymentId}.${exp}`;
  const sig = crypto.createHmac('sha256', REFUND_SIGNING_SECRET).update(payload).digest('hex');
  return `${exp}.${sig}`;
}

function verifyRefundToken(paymentId: string, token: string): boolean {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return false;
  const [expRaw, sigRaw] = parts;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Date.now() || !/^[a-f0-9]{64}$/i.test(sigRaw)) {
    return false;
  }
  const now = Date.now();
  if (consumedRefundPayments.size > 5000) {
    for (const [k, ts] of consumedRefundPayments.entries()) {
      if (now - ts > REFUND_TOKEN_TTL_MS) consumedRefundPayments.delete(k);
    }
  }
  if (consumedRefundPayments.has(paymentId)) return false;
  const expectedSig = crypto
    .createHmac('sha256', REFUND_SIGNING_SECRET)
    .update(`${paymentId}.${expRaw}`)
    .digest('hex');
  const sigBuf = Buffer.from(sigRaw.toLowerCase(), 'utf8');
  const expBuf = Buffer.from(expectedSig.toLowerCase(), 'utf8');
  return sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);
}

function pruneExpiredOrders() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [key, value] of pendingOrders.entries()) {
    if (value.createdAtMs < cutoff) {
      pendingOrders.delete(key);
    }
  }
}

function cleanEnvSecret(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/[\r\n\t]+/g, '')
    .trim();
}

function resolveRazorpayKeys(): { keyId: string; keySecret: string } {
  const rawId = cleanEnvSecret(process.env.RAZORPAY_KEY_ID);
  const rawSecret = cleanEnvSecret(process.env.RAZORPAY_KEY_SECRET);
  if (!rawId || !rawSecret) {
    return { keyId: rawId, keySecret: rawSecret };
  }
  const idLooksLikeKeyId = /^rzp_(test|live)_/i.test(rawId);
  const secretLooksLikeKeyId = /^rzp_(test|live)_/i.test(rawSecret);
  if (!idLooksLikeKeyId && secretLooksLikeKeyId) {
    return { keyId: rawSecret, keySecret: rawId };
  }
  return { keyId: rawId, keySecret: rawSecret };
}

function isValidRazorpayKeyIdFormat(keyId: string): boolean {
  return /^rzp_(test|live)_[a-zA-Z0-9]+$/i.test(keyId);
}

function getRazorpayConfigSummary() {
  const { keyId, keySecret } = resolveRazorpayKeys();
  const hasBoth = Boolean(keyId && keySecret);
  const validFormat = hasBoth && isValidRazorpayKeyIdFormat(keyId) && keyId !== keySecret;
  const mode = !validFormat
    ? null
    : keyId.toLowerCase().startsWith('rzp_live_')
      ? 'live'
      : 'test';
  const issue = !hasBoth
    ? 'missing_keys'
    : !isValidRazorpayKeyIdFormat(keyId)
      ? 'invalid_key_id'
      : keyId === keySecret
        ? 'duplicate_key_secret'
        : null;

  return {
    currency: 'INR',
    localhostReady: true,
    razorpay: {
      enabled: validFormat,
      keyId: validFormat ? keyId : null,
      mode,
      issue,
    },
  };
}

function validateBookingOrderBody(body: Record<string, unknown>) {
  const amountInr = Number(body.amountInr);
  if (!Number.isFinite(amountInr) || amountInr <= 0 || amountInr > 200000) {
    throw new Error('Invalid ticket payment amount.');
  }
  const busNumber = String(body.busNumber || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  if (!busNumber || busNumber.length < 2 || busNumber.length > 32) {
    throw new Error('Invalid bus number.');
  }
  const travelDate = String(body.travelDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(travelDate)) {
    throw new Error('Invalid travel date.');
  }
  const rawSeats = Array.isArray(body.seatNumbers) ? body.seatNumbers : [];
  const seatNumbers = rawSeats
    .map((s) => String(s || '').trim().toUpperCase())
    .filter((s) => /^[1-8][A-D]$/.test(s));
  if (seatNumbers.length === 0 || seatNumbers.length > 4) {
    throw new Error('Select between 1 and 4 valid seats.');
  }
  const passengerName = String(body.passengerName || '').trim().slice(0, 120);
  const passengerPhone = String(body.passengerPhone || '').trim().slice(0, 40);
  const passengerEmail = String(body.passengerEmail || '').trim().slice(0, 200);
  const roundedInr = Math.round(amountInr);
  return {
    amountInr: roundedInr,
    amountPaise: roundedInr * 100,
    busNumber,
    travelDate,
    seatNumbers,
    passengerName,
    passengerPhone,
    passengerEmail,
  };
}

function isSafeExternalId(val: string): boolean {
  return /^[a-zA-Z0-9_-]{4,128}$/.test(val);
}

/* ---------- Resend Email Helpers (Server-Side Only) ---------- */
const emailRateBuckets = new Map<string, number[]>();
const sentBookingReceipts = new Map<string, number>();
const sentWelcomeEmails = new Map<string, number>();
const sentCancellationEmails = new Map<string, number>();
const sentThankYouEmails = new Map<string, number>();

function pruneSentCache(cache: Map<string, number>, maxSize = 5000, ttlMs = 24 * 60 * 60 * 1000) {
  if (cache.size <= maxSize) return;
  const now = Date.now();
  for (const [k, ts] of cache.entries()) {
    if (now - ts > ttlMs) cache.delete(k);
  }
}

function checkEmailRateLimit(bucketKey: string, maxRequests = 5, windowMs = 60_000): boolean {
  const now = Date.now();
  const prev = emailRateBuckets.get(bucketKey) || [];
  const active = prev.filter((ts) => now - ts < windowMs);
  if (active.length >= maxRequests) {
    emailRateBuckets.set(bucketKey, active);
    return false;
  }
  active.push(now);
  emailRateBuckets.set(bucketKey, active);
  if (emailRateBuckets.size > 1000) {
    for (const [k, list] of emailRateBuckets.entries()) {
      const kept = list.filter((ts) => now - ts < windowMs);
      if (kept.length === 0) emailRateBuckets.delete(k);
      else emailRateBuckets.set(k, kept);
    }
  }
  return true;
}

function getClientIpKey(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function escapeEmailHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeaderLine(val: unknown, maxLen = 140): string {
  return String(val ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isValidEmailAddress(val: string): boolean {
  if (!val || val.length > 200) return false;
  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(val);
}

const FREE_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
]);

function normalizeGoRouteFromEmail(raw: unknown): { fromEmail: string; usedWebmailFallback: boolean } {
  const cleaned = sanitizeHeaderLine(raw || '', 200);
  if (!cleaned) return { fromEmail: 'Go Route <onboarding@resend.dev>', usedWebmailFallback: false };
  const angleMatch = cleaned.match(/<([^<>]+)>/);
  const candidate = (angleMatch ? angleMatch[1] : cleaned).trim();
  if (!isValidEmailAddress(candidate)) {
    return { fromEmail: 'Go Route <onboarding@resend.dev>', usedWebmailFallback: false };
  }
  const domain = candidate.split('@')[1]?.toLowerCase() || '';
  if (FREE_WEBMAIL_DOMAINS.has(domain)) {
    return { fromEmail: 'Go Route <onboarding@resend.dev>', usedWebmailFallback: true };
  }
  return { fromEmail: `Go Route <${candidate}>`, usedWebmailFallback: false };
}

function getResendConfig() {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  const { fromEmail, usedWebmailFallback } = normalizeGoRouteFromEmail(process.env.RESEND_FROM_EMAIL);
  const domMatch = fromEmail.match(/@([^>\s]+)>?$/);
  const fromDomain = (domMatch ? domMatch[1] : 'resend.dev').toLowerCase();
  const isSandboxSender = fromDomain === 'resend.dev';
  const rawAdminEmail = String(process.env.RESEND_ADMIN_EMAIL || '').trim();
  const adminEmail = isValidEmailAddress(rawAdminEmail) ? rawAdminEmail : '';
  return {
    enabled: Boolean(apiKey),
    apiKey,
    fromEmail,
    isSandboxSender,
    usedWebmailFallback,
    adminEmail,
  };
}

function formatResendError(routeLabel: string, error: { name?: string; statusCode?: number | null; message?: string } | null | undefined, fallback: string): string {
  const code = error?.statusCode ?? 0;
  const msg = String(error?.message || '').trim();
  console.error(`[Resend] ${routeLabel} failed (${code} ${error?.name || 'error'}): ${msg}`);
  if (/only send testing emails to your own email/i.test(msg)) {
    return 'Resend is in testing mode (onboarding@resend.dev). Verify a custom domain in Resend to send emails to other passengers, or test with your Resend account email.';
  }
  if (/domain is not verified|not verified|cannot send from/i.test(msg)) {
    return 'Your RESEND_FROM_EMAIL domain is not verified in Resend yet. Verify that domain in your Resend dashboard or use onboarding@resend.dev for testing.';
  }
  if (/api key is invalid|unauthorized/i.test(msg) || code === 401) {
    return 'RESEND_API_KEY appears invalid or expired. Check your secret in AI Studio Settings.';
  }
  if (/rate limit|too many requests/i.test(msg) || code === 429) {
    return 'Resend rate limit reached. Please wait a minute and try again.';
  }
  return fallback;
}

function buildGoRouteEmailFrame(title: string, bodyHtml: string): string {
  return `
    <div style="font-family:Inter,Arial,sans-serif;background:#f4f7fb;padding:24px;color:#1b2638;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #d9e2ec;border-radius:12px;overflow:hidden;">
        <div style="background:#17365d;color:#ffffff;padding:18px 24px;">
          <div style="font-size:18px;font-weight:700;letter-spacing:0.2px;">Go Route</div>
          <div style="font-size:12px;opacity:0.85;margin-top:2px;">Smart Bus Tracking &amp; Passenger Assistance</div>
        </div>
        <div style="padding:24px;">
          <h1 style="margin:0 0 12px;font-size:18px;color:#17365d;">${escapeEmailHtml(title)}</h1>
          ${bodyHtml}
        </div>
        <div style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e5ecf3;font-size:12px;color:#5c6b7a;">
          Sent by Go Route · Do not reply with sensitive payment details.
        </div>
      </div>
    </div>
  `.trim();
}

function buildCustom404Html(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>404 — Page Not Found · Go Route</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: linear-gradient(180deg, #f3f7fc 0%, #e7eef7 100%);
      color: #16243d;
      display: flex;
      flex-direction: column;
    }
    header {
      background: #ffffff;
      border-bottom: 1px solid #d9e2ec;
      padding: 14px 24px;
    }
    .brand {
      max-width: 1120px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      gap: 10px;
      text-decoration: none;
      color: #17365d;
      font-weight: 800;
      font-size: 18px;
      letter-spacing: -0.02em;
    }
    .brand-mark {
      width: 34px;
      height: 34px;
      border-radius: 10px;
      background: #17365d;
      color: #ffffff;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 14px;
    }
    main {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 32px 16px;
    }
    .card {
      width: 100%;
      max-width: 520px;
      background: #ffffff;
      border: 1px solid #d9e2ec;
      border-radius: 20px;
      padding: 40px 32px;
      text-align: center;
      box-shadow: 0 18px 40px -24px rgba(23, 54, 93, 0.25);
    }
    .code-row {
      display: inline-flex;
      align-items: center;
      gap: 14px;
      margin-bottom: 18px;
      color: #17365d;
    }
    .code-num {
      font-size: clamp(52px, 12vw, 72px);
      font-weight: 800;
      line-height: 1;
      letter-spacing: -0.04em;
      font-variant-numeric: tabular-nums;
    }
    .code-icon {
      width: 62px;
      height: 62px;
      border-radius: 18px;
      background: #eef4fb;
      border: 1.5px dashed #9fb7d4;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #17365d;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 22px;
      font-weight: 700;
      color: #17365d;
    }
    p {
      margin: 0 auto 24px;
      max-width: 390px;
      font-size: 14.5px;
      line-height: 1.6;
      color: #526277;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 10px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 11px 20px;
      border-radius: 10px;
      font-size: 14px;
      font-weight: 600;
      text-decoration: none;
      transition: transform 0.14s ease, background 0.14s ease;
    }
    .btn-primary {
      background: #17365d;
      color: #ffffff;
    }
    .btn-primary:hover { background: #102a49; }
    .btn-secondary {
      background: #eef4fb;
      color: #17365d;
      border: 1px solid #d1deed;
    }
    .btn-secondary:hover { background: #e3edf8; }
    footer {
      text-align: center;
      padding: 16px;
      font-size: 12.5px;
      color: #5c6b7a;
    }
    @media (max-width: 480px) {
      .card { padding: 32px 20px; }
      .actions { flex-direction: column; }
      .btn { width: 100%; }
    }
  </style>
</head>
<body>
  <header>
    <a class="brand" href="/">
      <span class="brand-mark">GR</span>
      <span>Go Route</span>
    </a>
  </header>
  <main>
    <section class="card" aria-labelledby="nf-title">
      <div class="code-row" aria-hidden="true">
        <span class="code-num">4</span>
        <span class="code-icon">
          <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <rect x="4" y="3" width="16" height="14" rx="2"/>
            <path d="M4 11h16"/>
            <path d="M8 17v3"/>
            <path d="M16 17v3"/>
            <circle cx="8" cy="14" r="1"/>
            <circle cx="16" cy="14" r="1"/>
          </svg>
        </span>
        <span class="code-num">4</span>
      </div>
      <h1 id="nf-title">This stop isn't on our route</h1>
      <p>The page you tried to open doesn't exist or isn't available. Let's get you back to live bus tracking or ticket booking.</p>
      <div class="actions">
        <a class="btn btn-primary" href="/#/">Go to Home</a>
        <a class="btn btn-secondary" href="/#/book">Book a Ticket</a>
        <a class="btn btn-secondary" href="/#/feedback">Send Feedback</a>
      </div>
    </section>
  </main>
  <footer>Developed by <strong>Santhosh J</strong></footer>
</body>
</html>`;
}

/* ---------- Gemini AI Auto-Locate Helpers (Server-Side Only) ---------- */
const AI_AUTO_LOCATE_MODEL = 'gemini-helium';
const AI_CACHE_TTL_MS = 45_000;
const aiEstimateCache = new Map<string, { value: Record<string, unknown>; storedAt: number }>();

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

interface CleanStop {
  index: number;
  name: string;
  state: string;
  distanceKm: number | null;
  eta: string | null;
  lat: number | null;
  lng: number | null;
}

function sanitizeStopsPayload(rawStops: unknown): CleanStop[] {
  if (!Array.isArray(rawStops)) return [];
  return rawStops
    .slice(0, 40)
    .map((item, idx) => {
      const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const lat = typeof s.lat === 'number' && Number.isFinite(s.lat) && s.lat >= -90 && s.lat <= 90 ? s.lat : null;
      const lng = typeof s.lng === 'number' && Number.isFinite(s.lng) && s.lng >= -180 && s.lng <= 180 ? s.lng : null;
      const distanceKm =
        s.distanceKm != null && Number.isFinite(Number(s.distanceKm)) ? Math.max(0, Number(s.distanceKm)) : null;
      return {
        index: idx,
        name: sanitizeHeaderLine(s.name || `Stop ${idx + 1}`, 120),
        state: ['completed', 'current', 'upcoming'].includes(String(s.state)) ? String(s.state) : 'upcoming',
        distanceKm,
        eta: s.eta ? sanitizeHeaderLine(s.eta, 20) : null,
        lat,
        lng,
      };
    })
    .filter((s) => Boolean(s.name));
}

function clampCoordToCorridor(
  lat: number,
  lng: number,
  stops: CleanStop[],
  fallbackIdx: number
): { lat: number | null; lng: number | null } {
  const coordStops = stops.filter((s) => s.lat !== null && s.lng !== null) as Array<CleanStop & { lat: number; lng: number }>;
  if (coordStops.length === 0) {
    return { lat: null, lng: null };
  }
  const lats = coordStops.map((s) => s.lat);
  const lngs = coordStops.map((s) => s.lng);
  const minLat = Math.min(...lats) - 0.12;
  const maxLat = Math.max(...lats) + 0.12;
  const minLng = Math.min(...lngs) - 0.12;
  const maxLng = Math.max(...lngs) + 0.12;

  if (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= minLat &&
    lat <= maxLat &&
    lng >= minLng &&
    lng <= maxLng
  ) {
    return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
  }
  const fallbackStop = stops[Math.min(Math.max(0, fallbackIdx), stops.length - 1)];
  if (fallbackStop && fallbackStop.lat !== null && fallbackStop.lng !== null) {
    return { lat: fallbackStop.lat, lng: fallbackStop.lng };
  }
  return { lat: coordStops[0].lat, lng: coordStops[0].lng };
}

/* ---------- Cyber Deception & Active Defense Engine ---------- */
const DECOY_TRAP_PATHS = new Set<string>([
  '/wp-login.php',
  '/wp-admin',
  '/wp-admin/',
  '/xmlrpc.php',
  '/phpmyadmin',
  '/phpmyadmin/',
  '/pma',
  '/adminer',
  '/adminer.php',
  '/actuator/env',
  '/actuator/heapdump',
  '/server-status',
  '/cgi-bin/',
  '/.aws/credentials',
  '/.ssh/id_rsa',
  '/api/v1/debug/vars',
  '/api/internal/export-db',
  '/api/graphql',
  '/backup.sql',
  '/dump.sql',
  '/db_backup.zip',
  '/config.php',
]);

const SCANNER_UA_RE = /\b(sqlmap|nikto|gobuster|dirbuster|wfuzz|ffuf|nuclei|masscan|zgrab|nmap|hydra|acunetix|nessus)\b/i;
const EXPLOIT_PROBE_RE = /(\.\.[/\\]|%2e%2e|%00|\x00|union(?:\s|%20|\+)+select|<script|javascript:|\$\{jndi:|\/etc\/passwd|xp_cmdshell|cmd\.exe|powershell(?:\s|%20)+-)/i;
const DECEPTION_WINDOW_MS = 15 * 60 * 1000;
const DECEPTION_COOLDOWN_THRESHOLD = 6;
const DECEPTION_MAX_IPS = 2000;
const DECEPTION_MAX_EVENTS = 250;

interface DeceptionStrikeRecord {
  count: number;
  updatedAtMs: number;
}

interface DeceptionEvent {
  category: string;
  path: string;
  ip: string;
  strikes: number;
  timestamp: string;
}

const deceptionStrikes = new Map<string, DeceptionStrikeRecord>();
const deceptionEvents: DeceptionEvent[] = [];

const DECOY_HTML_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Maintenance Console</title>
</head>
<body>
  <h1>Service Locked</h1>
  <p>Authorized gateway session token required.</p>
</body>
</html>`;

function getActiveDeceptionStrikes(ipKey: string): number {
  const rec = deceptionStrikes.get(ipKey);
  if (!rec) return 0;
  if (Date.now() - rec.updatedAtMs > DECEPTION_WINDOW_MS) {
    deceptionStrikes.delete(ipKey);
    return 0;
  }
  return rec.count;
}

function recordDeceptionStrike(ipKey: string, category: string, targetPath: string): number {
  const now = Date.now();
  if (deceptionStrikes.size >= DECEPTION_MAX_IPS) {
    for (const [key, val] of deceptionStrikes.entries()) {
      if (now - val.updatedAtMs > DECEPTION_WINDOW_MS) deceptionStrikes.delete(key);
    }
    while (deceptionStrikes.size >= DECEPTION_MAX_IPS) {
      const oldestKey = deceptionStrikes.keys().next().value;
      if (oldestKey === undefined) break;
      deceptionStrikes.delete(oldestKey);
    }
  }

  const prev = deceptionStrikes.get(ipKey);
  const count = prev && now - prev.updatedAtMs <= DECEPTION_WINDOW_MS ? prev.count + 1 : 1;
  deceptionStrikes.set(ipKey, { count, updatedAtMs: now });

  if (deceptionEvents.length >= DECEPTION_MAX_EVENTS) {
    deceptionEvents.shift();
  }
  const safePath = sanitizeHeaderLine(targetPath || '/', 140);
  deceptionEvents.push({
    category,
    path: safePath,
    ip: sanitizeHeaderLine(ipKey, 64),
    strikes: count,
    timestamp: new Date(now).toISOString(),
  });
  console.warn(`[Deception] ${category} from ${sanitizeHeaderLine(ipKey, 48)} on ${safePath} (strikes=${count})`);
  return count;
}

function waitDeceptionTarpit(strikes: number): Promise<void> {
  const delayMs = Math.min(900, Math.max(120, strikes * 120));
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

async function bootstrap() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Defensive security headers (iframe-safe for preview environments)
  app.use((req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (/^\/(api|admin|staff)(\/|\.html|$)/i.test(req.path)) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  // Cyber deception traps, exploit/scanner probe detection, and blocked admin/sensitive paths
  app.use(async (req: Request, res: Response, next) => {
    let decodedPath = req.path || '';
    try {
      decodedPath = decodeURIComponent(decodedPath);
    } catch {
      res.status(400).type('text/plain').send('400 Bad Request');
      return;
    }
    const normalizedPath = decodedPath.replace(/\\+/g, '/').replace(/\/{2,}/g, '/');
    const lowerPath = normalizedPath.toLowerCase();
    const ipKey = getClientIpKey(req);
    const rawUrl = String(req.originalUrl || normalizedPath);
    const userAgent = String(req.headers['user-agent'] || '');

    const isDecoyTrap =
      DECOY_TRAP_PATHS.has(lowerPath) ||
      lowerPath.startsWith('/wp-admin/') ||
      lowerPath.startsWith('/cgi-bin/');
    const hasDotSegment = normalizedPath.split('/').some((seg) => seg === '..' || seg === '.');
    const isBlockedAdminPath = /^\/(admin|template\/admin)(\/|\.html|$)/i.test(normalizedPath);
    const isViteDevFirebaseModule =
      !IS_PROD &&
      normalizedPath === '/firebase-applet-config.json' &&
      Object.prototype.hasOwnProperty.call(req.query, 'import');
    const isBlockedSensitiveFile =
      !isViteDevFirebaseModule &&
      (hasDotSegment ||
        /^\/(\.env|\.git|\.aistudio|firebase-applet-config|firestore\.rules|firebase-blueprint|security_spec|walkthrough\.md|README\.md|pyproject\.toml|requirements\.txt|tsconfig\.json|package\.json|package-lock\.json|bun\.lock|eslint\.config|vite\.config|server\.ts|app(\/|$)|tests(\/|$)|dist(\/|$))/i.test(
          normalizedPath
        ) ||
        /^\/[^/]+\.(md|py|toml|ts|rules|lock|example|bak|txt)$/i.test(normalizedPath));

    if (
      getActiveDeceptionStrikes(ipKey) >= DECEPTION_COOLDOWN_THRESHOLD &&
      (isDecoyTrap || isBlockedAdminPath || isBlockedSensitiveFile || lowerPath.startsWith('/api/'))
    ) {
      recordDeceptionStrike(ipKey, 'cooldown_lock', normalizedPath);
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
      res.status(429).json({ error: 'Rate cooldown active.', node: 'edge-decoy-01', status: 'locked' });
      return;
    }

    if (EXPLOIT_PROBE_RE.test(rawUrl)) {
      const strikes = recordDeceptionStrike(ipKey, 'exploit_probe', normalizedPath);
      await waitDeceptionTarpit(strikes);
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
      res.status(403).json({ error: 'Request blocked by security policy.', node: 'edge-decoy-01' });
      return;
    }

    if (SCANNER_UA_RE.test(userAgent)) {
      const strikes = recordDeceptionStrike(ipKey, 'scanner_ua', normalizedPath);
      await waitDeceptionTarpit(strikes);
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
      res.status(403).json({ error: 'Automated scanner signature blocked.', node: 'edge-decoy-01' });
      return;
    }

    if (isDecoyTrap) {
      const strikes = recordDeceptionStrike(ipKey, 'honeypot_trap', normalizedPath);
      await waitDeceptionTarpit(strikes);
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
      if (lowerPath.endsWith('.php') || lowerPath.includes('wp-admin') || lowerPath.includes('phpmyadmin')) {
        res.status(401).type('text/html').send(DECOY_HTML_PAGE);
      } else {
        res.status(401).json({ error: 'Unauthorized node token.', node: 'edge-decoy-01', status: 'locked' });
      }
      return;
    }

    if (isBlockedAdminPath || isBlockedSensitiveFile) {
      recordDeceptionStrike(ipKey, isBlockedAdminPath ? 'admin_probe' : 'sensitive_probe', normalizedPath);
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
      const acceptsHtml = req.method === 'GET' && String(req.headers.accept || '').includes('text/html') && !req.xhr;
      if (acceptsHtml && isBlockedAdminPath) {
        res.status(404).type('text/html').send(buildCustom404Html());
      } else {
        res.status(404).type('text/plain').send('404 Not Found');
      }
      return;
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, mode: IS_PROD ? 'production' : 'development', port: PORT });
  });

  if (!IS_PROD) {
    app.get('/__local/goroute-reference.pdf', (_req: Request, res: Response) => {
      const pdfPath = path.resolve(
        __dirname,
        '.aistudio/artifacts/brain/9a1b511e-fd2c-4168-b1be-719ffc8aee6c/GoRoute_Project_Reference_Guide.pdf'
      );
      if (!fs.existsSync(pdfPath)) {
        res.status(404).type('text/plain').send('404 Not Found');
        return;
      }
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="GoRoute_Project_Reference_Guide.pdf"');
      res.sendFile(pdfPath, { dotfiles: 'allow' });
    });
  }

  app.get('/api/payments/config', (_req: Request, res: Response) => {
    res.json(getRazorpayConfigSummary());
  });

  /* ---------- Razorpay Order Creation ---------- */
  app.post('/api/payments/razorpay/order', async (req: Request, res: Response) => {
    try {
      if (!checkEmailRateLimit(`pay-order:${getClientIpKey(req)}`, 12, 60_000)) {
        res.status(429).json({ error: 'Too many payment requests. Please wait a minute.' });
        return;
      }
      const { keyId, keySecret } = resolveRazorpayKeys();
      if (!keyId || !keySecret) {
        res.status(503).json({
          error:
            'Razorpay keys are not configured on this server (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET).',
        });
        return;
      }
      if (!/^rzp_(test|live)_[a-zA-Z0-9]+$/i.test(keyId) || keyId === keySecret) {
        res.status(500).json({
          error:
            'Invalid Razorpay key configuration on server. Make sure RAZORPAY_KEY_ID starts with rzp_live_ or rzp_test_ and RAZORPAY_KEY_SECRET is its matching secret.',
        });
        return;
      }

      const orderInput = validateBookingOrderBody((req.body || {}) as Record<string, unknown>);
      const receipt = `GR_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

      const upstream = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: orderInput.amountPaise,
          currency: 'INR',
          receipt,
          payment_capture: 1,
          notes: {
            busNumber: orderInput.busNumber,
            travelDate: orderInput.travelDate,
            seats: orderInput.seatNumbers.join(','),
          },
        }),
      });

      const data = (await upstream.json()) as {
        id?: string;
        amount?: number;
        currency?: string;
        error?: { description?: string };
      };
      if (!upstream.ok || !data.id) {
        const modeLabel = keyId.startsWith('rzp_live_') ? 'Live' : 'Test';
        const maskedKey = `${keyId.slice(0, 12)}...`;
        if (upstream.status === 401) {
          console.error(`[Razorpay] 401 Authentication failed on order creation (${modeLabel} key ${maskedKey})`);
          res.status(401).json({
            error: `Razorpay merchant authentication failed in ${modeLabel} mode (${maskedKey}). Update RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in your live server environment to a matching active ${modeLabel} key pair from Razorpay Dashboard -> API Keys (ensure no quotes/spaces and Live KYC is active).`,
          });
          return;
        }
        res.status(upstream.status >= 400 ? upstream.status : 502).json({
          error: data.error?.description || 'Failed to create Razorpay order.',
        });
        return;
      }

      pruneExpiredOrders();
      pendingOrders.set(data.id, {
        orderId: data.id,
        amountInr: orderInput.amountInr,
        amountPaise: orderInput.amountPaise,
        busNumber: orderInput.busNumber,
        travelDate: orderInput.travelDate,
        seatNumbers: orderInput.seatNumbers,
        createdAtMs: Date.now(),
      });

      res.json({
        orderId: data.id,
        amount: orderInput.amountInr,
        amountPaise: data.amount ?? orderInput.amountPaise,
        currency: data.currency || 'INR',
        keyId,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Razorpay request.' });
    }
  });

  /* ---------- Razorpay HMAC-SHA256 Signature & Payment Verification ---------- */
  app.post('/api/payments/razorpay/verify', async (req: Request, res: Response) => {
    try {
      if (!checkEmailRateLimit(`pay-verify:${getClientIpKey(req)}`, 15, 60_000)) {
        res.status(429).json({ error: 'Too many verification attempts. Please wait a minute.' });
        return;
      }
      const { keyId, keySecret } = resolveRazorpayKeys();
      if (!keyId || !keySecret) {
        res.status(503).json({ error: 'Razorpay is not configured on this server.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const orderId = String(body.razorpay_order_id || '').trim();
      const paymentId = String(body.razorpay_payment_id || '').trim();
      const signature = String(body.razorpay_signature || '').trim();

      if (
        !isSafeExternalId(orderId) ||
        !isSafeExternalId(paymentId) ||
        !/^[a-f0-9]{64}$/i.test(signature)
      ) {
        res.status(400).json({ error: 'Invalid Razorpay payment signature payload.' });
        return;
      }

      const expectedSig = crypto
        .createHmac('sha256', keySecret)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');

      const sigBuf = Buffer.from(signature.toLowerCase(), 'utf8');
      const expBuf = Buffer.from(expectedSig.toLowerCase(), 'utf8');
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        res.status(400).json({ error: 'Razorpay payment signature verification failed.' });
        return;
      }

      const expected = pendingOrders.get(orderId);
      const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

      interface RazorpayPaymentRecord {
        status?: string;
        amount?: number;
        currency?: string;
        order_id?: string;
        error_description?: string;
      }

      let payRes: globalThis.Response | null = null;
      let payData: RazorpayPaymentRecord = {};
      const retryDelays = [700, 1200, 1800, 2500];

      for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
        try {
          payRes = await fetch(
            `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
            {
              headers: { Authorization: `Basic ${authHeader}` },
            }
          );
          if (payRes.ok) {
            payData = (await payRes.json()) as RazorpayPaymentRecord;
            if (payData.status !== 'created') {
              break;
            }
          } else if (payRes.status < 500 && payRes.status !== 429) {
            break;
          }
        } catch (fetchErr) {
          if (attempt >= retryDelays.length) {
            throw fetchErr;
          }
        }
        if (attempt < retryDelays.length) {
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
        }
      }

      if (!payRes || !payRes.ok) {
        console.error(`[Razorpay] Verify lookup failed for ${paymentId}: HTTP ${payRes?.status || 'network'}`);
        res.status(502).json({ error: 'Unable to confirm payment status with Razorpay. Please try again.' });
        return;
      }

      if (payData.order_id && payData.order_id !== orderId) {
        res.status(400).json({ error: 'Payment does not match the created Razorpay order.' });
        return;
      }

      if (payData.status === 'authorized' && typeof payData.amount === 'number' && payData.amount > 0) {
        try {
          const capRes = await fetch(
            `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/capture`,
            {
              method: 'POST',
              headers: {
                Authorization: `Basic ${authHeader}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                amount: payData.amount,
                currency: payData.currency || 'INR',
              }),
            }
          );
          if (capRes.ok) {
            const capData = (await capRes.json()) as RazorpayPaymentRecord;
            if (capData.status) payData.status = capData.status;
          }
        } catch {
          // Proceed with authorized status if capture settles asynchronously
        }
      }

      if (!payData.status || !['captured', 'authorized'].includes(payData.status)) {
        const detail = payData.error_description ? ` (${payData.error_description})` : '';
        console.error(`[Razorpay] Unexpected status for ${paymentId}: ${payData.status || 'unknown'}${detail}`);
        res.status(400).json({
          error:
            payData.status === 'created'
              ? 'Payment confirmation is still processing with your bank. Check your bank/UPI app before retrying.'
              : `Razorpay payment status is ${payData.status || 'unknown'}${detail}.`,
        });
        return;
      }
      if (expected && typeof payData.amount === 'number' && payData.amount < expected.amountPaise) {
        res.status(400).json({ error: 'Paid amount is less than expected ticket fare.' });
        return;
      }

      pendingOrders.delete(orderId);
      res.json({
        verified: true,
        paymentProvider: 'razorpay',
        paymentId,
        orderId,
        amountInr: expected?.amountInr ?? null,
        currency: 'INR',
        paidAt: new Date().toISOString(),
        refundToken: issueRefundToken(paymentId),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to verify Razorpay payment.',
      });
    }
  });

  /* ---------- Automatic Razorpay Refund on Seat Conflict or Admin Cancellation ---------- */
  app.post('/api/payments/refund', async (req: Request, res: Response) => {
    try {
      if (!checkEmailRateLimit(`pay-refund:${getClientIpKey(req)}`, 8, 60_000)) {
        res.status(429).json({ error: 'Too many refund requests. Please wait a minute.' });
        return;
      }
      const body = (req.body || {}) as Record<string, unknown>;
      const paymentId = String(body.paymentId || '').trim();
      const refundToken = String(body.refundToken || '').trim();
      if (!isSafeExternalId(paymentId)) {
        res.status(400).json({ error: 'Invalid Razorpay paymentId for refund.' });
        return;
      }
      if (!verifyRefundToken(paymentId, refundToken)) {
        res.status(403).json({ error: 'Unauthorized or expired refund authorization token.' });
        return;
      }

      const { keyId, keySecret } = resolveRazorpayKeys();
      if (!keyId || !keySecret) {
        res.status(503).json({ error: 'Razorpay is not configured for refunds.' });
        return;
      }

      const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const up = await fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/refund`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${authHeader}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ notes: { reason: 'Seat conflict or booking cancellation' } }),
        }
      );
      const data = (await up.json()) as { id?: string; error?: { description?: string } };
      if (!up.ok) {
        res.status(400).json({ error: data.error?.description || 'Razorpay refund failed.' });
        return;
      }

      consumedRefundPayments.set(paymentId, Date.now());
      res.json({ refunded: true, paymentProvider: 'razorpay', refundId: data.id || paymentId });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Refund error.' });
    }
  });

  /* ---------- Resend Email Delivery Endpoints (Server-Templated, Rate-Limited) ---------- */
  app.get('/api/email/config', (_req: Request, res: Response) => {
    const cfg = getResendConfig();
    res.json({
      provider: 'resend',
      enabled: cfg.enabled,
      fromConfigured: Boolean(cfg.fromEmail),
      isSandboxSender: cfg.isSandboxSender,
      usedWebmailFallback: cfg.usedWebmailFallback,
      adminAlertsConfigured: Boolean(cfg.adminEmail),
    });
  });

  app.post('/api/email/booking-confirmation', async (req: Request, res: Response) => {
    try {
      const cfg = getResendConfig();
      if (!cfg.enabled) {
        res.status(503).json({
          sent: false,
          error: 'Email service is not configured yet (set RESEND_API_KEY in .env).',
        });
        return;
      }
      const ipKey = `booking:${getClientIpKey(req)}`;
      if (!checkEmailRateLimit(ipKey, 6, 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many email requests. Please try again shortly.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const passengerEmail = String(body.passengerEmail || '').trim();
      const bookingId = String(body.bookingId || '').trim().toUpperCase();
      const busNumber = sanitizeHeaderLine(body.busNumber, 32);
      const travelDate = String(body.travelDate || '').trim();
      const boardingStop = sanitizeHeaderLine(body.boardingStop, 120);
      const dropStop = sanitizeHeaderLine(body.dropStop, 120);
      const passengerName = sanitizeHeaderLine(body.passengerName, 120);
      const paymentId = sanitizeHeaderLine(body.paymentId, 128);
      const departureTime = sanitizeHeaderLine(body.departureTime, 24);
      const totalFare = Number(body.totalFare);
      const seatNumbers = Array.isArray(body.seatNumbers)
        ? body.seatNumbers
            .map((s) => String(s || '').trim().toUpperCase())
            .filter((s) => /^[1-8][A-D]$/.test(s))
        : [];

      if (
        !isValidEmailAddress(passengerEmail) ||
        !isSafeExternalId(bookingId) ||
        !busNumber ||
        !/^\d{4}-\d{2}-\d{2}$/.test(travelDate) ||
        seatNumbers.length === 0 ||
        !Number.isFinite(totalFare) ||
        totalFare <= 0
      ) {
        res.status(400).json({ sent: false, error: 'Invalid booking confirmation email details.' });
        return;
      }
      if (!checkEmailRateLimit(`booking-to:${passengerEmail.toLowerCase()}`, 4, 10 * 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many booking emails for this recipient. Please wait a few minutes.' });
        return;
      }

      const now = Date.now();
      if (sentBookingReceipts.size > 5000) {
        for (const [k, ts] of sentBookingReceipts.entries()) {
          if (now - ts > 24 * 60 * 60 * 1000) sentBookingReceipts.delete(k);
        }
      }
      if (sentBookingReceipts.has(bookingId)) {
        res.json({ sent: true, duplicate: true });
        return;
      }

      const resend = new Resend(cfg.apiKey);
      const subject = sanitizeHeaderLine(`Go Route Ticket Confirmed — ${bookingId}`);
      const html = buildGoRouteEmailFrame(
        'Your ticket is confirmed',
        `
          <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">
            Hello ${escapeEmailHtml(passengerName || 'Passenger')}, your seat reservation on Go Route is confirmed.
          </p>
          <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
            <tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Ticket / Reference ID</td><td style="padding:8px 0;font-weight:700;text-align:right;border-bottom:1px solid #edf2f7;font-family:monospace;">${escapeEmailHtml(bookingId)}</td></tr>
            <tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Bus Number</td><td style="padding:8px 0;font-weight:600;text-align:right;border-bottom:1px solid #edf2f7;">${escapeEmailHtml(busNumber)}</td></tr>
            <tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Travel Date</td><td style="padding:8px 0;font-weight:600;text-align:right;border-bottom:1px solid #edf2f7;">${escapeEmailHtml(travelDate)}${departureTime ? ` · ${escapeEmailHtml(departureTime)}` : ''}</td></tr>
            <tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Route</td><td style="padding:8px 0;font-weight:600;text-align:right;border-bottom:1px solid #edf2f7;">${escapeEmailHtml(boardingStop)} → ${escapeEmailHtml(dropStop)}</td></tr>
            <tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Seat(s)</td><td style="padding:8px 0;font-weight:700;text-align:right;border-bottom:1px solid #edf2f7;font-family:monospace;">${escapeEmailHtml(seatNumbers.join(', '))}</td></tr>
            <tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Total Paid</td><td style="padding:8px 0;font-weight:700;text-align:right;border-bottom:1px solid #edf2f7;">₹${escapeEmailHtml(Math.round(totalFare))}</td></tr>
            ${
              paymentId
                ? `<tr><td style="padding:8px 0;color:#5c6b7a;">Payment Reference</td><td style="padding:8px 0;text-align:right;font-family:monospace;">${escapeEmailHtml(paymentId)}</td></tr>`
                : ''
            }
          </table>
          <p style="margin:0;font-size:13px;color:#5c6b7a;line-height:1.5;">
            Thank you for choosing Go Route! Keep Ticket ID <strong>${escapeEmailHtml(bookingId)}</strong> handy to sign in for live bus tracking, extra-time requests, and emergency assistance.
          </p>
        `
      );
      const text = [
        'Go Route — Ticket Confirmed',
        `Ticket ID: ${bookingId}`,
        `Bus: ${busNumber}`,
        `Date: ${travelDate}${departureTime ? ` ${departureTime}` : ''}`,
        `Route: ${boardingStop} -> ${dropStop}`,
        `Seats: ${seatNumbers.join(', ')}`,
        `Total Paid: INR ${Math.round(totalFare)}`,
        paymentId ? `Payment Ref: ${paymentId}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const { data, error } = await resend.emails.send({
        from: cfg.fromEmail,
        to: [passengerEmail],
        subject,
        html,
        text,
      });

      if (error) {
        res.status(502).json({
          sent: false,
          error: formatResendError('booking-confirmation', error, 'Unable to send booking confirmation email.'),
        });
        return;
      }

      sentBookingReceipts.set(bookingId, now);
      res.json({ sent: true, id: data?.id || null });
    } catch {
      res.status(500).json({ sent: false, error: 'Failed to process booking email request.' });
    }
  });

  app.post('/api/email/welcome', async (req: Request, res: Response) => {
    try {
      const cfg = getResendConfig();
      if (!cfg.enabled) {
        res.status(503).json({
          sent: false,
          error: 'Email service is not configured yet (set RESEND_API_KEY in .env).',
        });
        return;
      }
      const ipKey = `welcome:${getClientIpKey(req)}`;
      if (!checkEmailRateLimit(ipKey, 5, 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many welcome email requests. Please wait a minute.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const email = String(body.email || '').trim().toLowerCase();
      const name = sanitizeHeaderLine(body.name || 'Passenger', 120);
      const referenceId = String(body.referenceId || '').trim().toUpperCase();
      const safeRef = referenceId && isSafeExternalId(referenceId) ? referenceId : '';

      if (!isValidEmailAddress(email)) {
        res.status(400).json({ sent: false, error: 'Invalid passenger email address.' });
        return;
      }
      if (!checkEmailRateLimit(`welcome-to:${email}`, 2, 10 * 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many welcome emails for this recipient. Please wait a few minutes.' });
        return;
      }

      const now = Date.now();
      pruneSentCache(sentWelcomeEmails);
      if (sentWelcomeEmails.has(email)) {
        res.json({ sent: true, duplicate: true });
        return;
      }

      const resend = new Resend(cfg.apiKey);
      const html = buildGoRouteEmailFrame(
        'Welcome to Go Route',
        `
          <p style="margin:0 0 14px;font-size:14px;line-height:1.55;">
            Hello ${escapeEmailHtml(name)}, welcome aboard <strong>Go Route</strong>! We're glad to have you travelling with us.
          </p>
          <p style="margin:0 0 12px;font-size:13.5px;line-height:1.55;color:#334155;">
            With Go Route you can:
          </p>
          <ul style="margin:0 0 16px;padding-left:18px;font-size:13.5px;line-height:1.65;color:#334155;">
            <li>Track your bus live with stop-by-stop route timelines</li>
            <li>Book seats safely online with instant confirmation</li>
            <li>Send extra-time requests or urgent alerts straight to onboard staff</li>
            <li>Share ratings and trip feedback anytime</li>
          </ul>
          ${
            safeRef
              ? `<p style="margin:0 0 12px;font-size:13px;color:#5c6b7a;">Your latest ticket reference: <strong style="font-family:monospace;color:#17365d;">${escapeEmailHtml(safeRef)}</strong></p>`
              : ''
          }
          <p style="margin:0;font-size:13px;color:#5c6b7a;">
            Safe travels,<br/><strong>The Go Route Team</strong>
          </p>
        `
      );
      const text = [
        `Welcome to Go Route, ${name}!`,
        'Track buses live, book seats online, request extra time, and share feedback anytime.',
        safeRef ? `Latest Ticket Reference: ${safeRef}` : '',
        'Safe travels — Go Route',
      ]
        .filter(Boolean)
        .join('\n');

      const { data, error } = await resend.emails.send({
        from: cfg.fromEmail,
        to: [email],
        subject: 'Welcome to Go Route!',
        html,
        text,
      });

      if (error) {
        res.status(502).json({
          sent: false,
          error: formatResendError('welcome', error, 'Unable to send welcome email.'),
        });
        return;
      }

      sentWelcomeEmails.set(email, now);
      res.json({ sent: true, id: data?.id || null });
    } catch {
      res.status(500).json({ sent: false, error: 'Failed to process welcome email request.' });
    }
  });

  app.post('/api/email/booking-cancellation', async (req: Request, res: Response) => {
    try {
      const cfg = getResendConfig();
      if (!cfg.enabled) {
        res.status(503).json({
          sent: false,
          error: 'Email service is not configured yet (set RESEND_API_KEY in .env).',
        });
        return;
      }
      const ipKey = `cancel:${getClientIpKey(req)}`;
      if (!checkEmailRateLimit(ipKey, 6, 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many cancellation email requests. Please try again shortly.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const passengerEmail = String(body.passengerEmail || '').trim();
      const bookingId = String(body.bookingId || '').trim().toUpperCase();
      const busNumber = sanitizeHeaderLine(body.busNumber, 32);
      const travelDate = String(body.travelDate || '').trim();
      const boardingStop = sanitizeHeaderLine(body.boardingStop, 120);
      const dropStop = sanitizeHeaderLine(body.dropStop, 120);
      const passengerName = sanitizeHeaderLine(body.passengerName || 'Passenger', 120);
      const paymentId = sanitizeHeaderLine(body.paymentId, 128);
      const refundStatusRaw = String(body.refundStatus || 'Pending').trim();
      const refundStatus = ['Refunded', 'Pending', 'No Refund', 'None'].includes(refundStatusRaw) ? refundStatusRaw : 'Pending';
      const reasonRaw = String(body.reason || 'cancelled').trim();
      const isSeatConflict = reasonRaw === 'seat_conflict';
      const totalFare = Number(body.totalFare);
      const refundAmountRaw = body.refundAmount !== undefined ? Number(body.refundAmount) : NaN;
      const hasRefundAmount = Number.isFinite(refundAmountRaw) && refundAmountRaw >= 0;
      const refundPercentRaw = body.refundPercent !== undefined ? Number(body.refundPercent) : NaN;
      const hasRefundPercent = Number.isFinite(refundPercentRaw) && refundPercentRaw >= 0 && refundPercentRaw <= 100;
      const cancellationFeeRaw = body.cancellationFee !== undefined ? Number(body.cancellationFee) : NaN;
      const hasCancellationFee = Number.isFinite(cancellationFeeRaw) && cancellationFeeRaw >= 0;
      const refundTier = sanitizeHeaderLine(body.refundTier, 120);
      const cancelledByRaw = String(body.cancelledBy || '').trim().toLowerCase();
      const cancelledByLabel = cancelledByRaw === 'passenger' ? 'Passenger' : cancelledByRaw === 'admin' ? 'Administrator' : '';
      const seatNumbers = Array.isArray(body.seatNumbers)
        ? body.seatNumbers
            .map((s) => String(s || '').trim().toUpperCase())
            .filter((s) => /^[1-8][A-D]$/.test(s))
            .slice(0, 8)
        : [];

      if (
        !isValidEmailAddress(passengerEmail) ||
        !isSafeExternalId(bookingId) ||
        !busNumber ||
        !/^\d{4}-\d{2}-\d{2}$/.test(travelDate)
      ) {
        res.status(400).json({ sent: false, error: 'Invalid booking cancellation email details.' });
        return;
      }
      if (!checkEmailRateLimit(`cancel-to:${passengerEmail.toLowerCase()}`, 4, 10 * 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many cancellation emails for this recipient. Please wait a few minutes.' });
        return;
      }

      const now = Date.now();
      pruneSentCache(sentCancellationEmails);
      if (sentCancellationEmails.has(bookingId)) {
        res.json({ sent: true, duplicate: true });
        return;
      }

      const refundNote =
        refundStatus === 'Refunded'
          ? 'Your eligible refund has been completed. It typically reflects in your account within 5–7 business days.'
          : refundStatus === 'No Refund'
            ? 'Based on the cancellation time policy, no refund applies to this cancelled booking.'
            : refundStatus === 'Pending'
              ? hasRefundAmount
                ? `Your refund of ₹${Math.round(refundAmountRaw)} is queued for processing. It typically reflects within 5–7 business days.`
                : 'Please contact Go Route Support with your payment reference if you need help with your refund.'
              : 'No payment charge applies to this cancelled reservation.';

      const resend = new Resend(cfg.apiKey);
      const subject = sanitizeHeaderLine(
        isSeatConflict
          ? `Go Route Seat Unavailable & Refund Update — ${bookingId}`
          : `Go Route Ticket Cancelled — ${bookingId}`
      );
      const html = buildGoRouteEmailFrame(
        isSeatConflict ? 'Booking could not be completed' : 'Your ticket has been cancelled',
        `
          <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">
            Hello ${escapeEmailHtml(passengerName)}, ${
              isSeatConflict
                ? 'the seat you selected was booked by another passenger moments before your reservation finished.'
                : 'your Go Route ticket reservation has been cancelled and your seat(s) have been released.'
            }
          </p>
          <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
            <tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Reference ID</td><td style="padding:8px 0;font-weight:700;text-align:right;border-bottom:1px solid #edf2f7;font-family:monospace;">${escapeEmailHtml(bookingId)}</td></tr>
            <tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Bus Number</td><td style="padding:8px 0;font-weight:600;text-align:right;border-bottom:1px solid #edf2f7;">${escapeEmailHtml(busNumber)}</td></tr>
            <tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Travel Date</td><td style="padding:8px 0;font-weight:600;text-align:right;border-bottom:1px solid #edf2f7;">${escapeEmailHtml(travelDate)}</td></tr>
            ${
              boardingStop && dropStop
                ? `<tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Route</td><td style="padding:8px 0;font-weight:600;text-align:right;border-bottom:1px solid #edf2f7;">${escapeEmailHtml(boardingStop)} → ${escapeEmailHtml(dropStop)}</td></tr>`
                : ''
            }
            ${
              seatNumbers.length
                ? `<tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Seat(s)</td><td style="padding:8px 0;font-weight:700;text-align:right;border-bottom:1px solid #edf2f7;font-family:monospace;">${escapeEmailHtml(seatNumbers.join(', '))}</td></tr>`
                : ''
            }
            ${
              cancelledByLabel
                ? `<tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Cancelled By</td><td style="padding:8px 0;font-weight:600;text-align:right;border-bottom:1px solid #edf2f7;">${escapeEmailHtml(cancelledByLabel)}</td></tr>`
                : ''
            }
            ${
              Number.isFinite(totalFare) && totalFare > 0
                ? `<tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Fare Amount</td><td style="padding:8px 0;font-weight:700;text-align:right;border-bottom:1px solid #edf2f7;">₹${escapeEmailHtml(Math.round(totalFare))}</td></tr>`
                : ''
            }
            ${
              hasCancellationFee
                ? `<tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Cancellation Fee</td><td style="padding:8px 0;font-weight:600;text-align:right;border-bottom:1px solid #edf2f7;">−₹${escapeEmailHtml(Math.round(cancellationFeeRaw))}</td></tr>`
                : ''
            }
            ${
              hasRefundAmount
                ? `<tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Money Returned</td><td style="padding:8px 0;font-weight:700;text-align:right;color:${refundAmountRaw > 0 ? '#0f766e' : '#b91c1c'};border-bottom:1px solid #edf2f7;">₹${escapeEmailHtml(Math.round(refundAmountRaw))}${hasRefundPercent ? ` (${Math.round(refundPercentRaw)}%)` : ''}</td></tr>`
                : ''
            }
            ${
              refundTier
                ? `<tr><td style="padding:8px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Policy Applied</td><td style="padding:8px 0;font-weight:500;text-align:right;border-bottom:1px solid #edf2f7;">${escapeEmailHtml(refundTier)}</td></tr>`
                : ''
            }
            <tr><td style="padding:8px 0;color:#5c6b7a;${paymentId ? 'border-bottom:1px solid #edf2f7;' : ''}">Refund Status</td><td style="padding:8px 0;font-weight:700;text-align:right;color:${refundStatus === 'Refunded' ? '#0f766e' : refundStatus === 'No Refund' ? '#b91c1c' : '#9a3412'};${paymentId ? 'border-bottom:1px solid #edf2f7;' : ''}">${escapeEmailHtml(refundStatus)}</td></tr>
            ${
              paymentId
                ? `<tr><td style="padding:8px 0;color:#5c6b7a;">Payment Reference</td><td style="padding:8px 0;text-align:right;font-family:monospace;">${escapeEmailHtml(paymentId)}</td></tr>`
                : ''
            }
          </table>
          <p style="margin:0 0 12px;font-size:13px;color:#334155;line-height:1.5;">
            ${escapeEmailHtml(refundNote)}
          </p>
          <p style="margin:0;font-size:13px;color:#5c6b7a;">
            Thank you for using Go Route — we hope to welcome you onboard again soon.
          </p>
        `
      );
      const text = [
        `Go Route — ${isSeatConflict ? 'Seat Unavailable / Refund Update' : 'Ticket Cancelled'}`,
        `Reference ID: ${bookingId}`,
        `Bus: ${busNumber}`,
        `Date: ${travelDate}`,
        boardingStop && dropStop ? `Route: ${boardingStop} -> ${dropStop}` : '',
        seatNumbers.length ? `Seats: ${seatNumbers.join(', ')}` : '',
        cancelledByLabel ? `Cancelled By: ${cancelledByLabel}` : '',
        hasCancellationFee ? `Cancellation Fee: Rs. ${Math.round(cancellationFeeRaw)}` : '',
        hasRefundAmount ? `Money Returned: Rs. ${Math.round(refundAmountRaw)}${hasRefundPercent ? ` (${Math.round(refundPercentRaw)}%)` : ''}` : '',
        refundTier ? `Policy Applied: ${refundTier}` : '',
        `Refund Status: ${refundStatus}`,
        paymentId ? `Payment Ref: ${paymentId}` : '',
        refundNote,
      ]
        .filter(Boolean)
        .join('\n');

      const { data, error } = await resend.emails.send({
        from: cfg.fromEmail,
        to: [passengerEmail],
        subject,
        html,
        text,
      });

      if (error) {
        res.status(502).json({
          sent: false,
          error: formatResendError('booking-cancellation', error, 'Unable to send cancellation email.'),
        });
        return;
      }

      sentCancellationEmails.set(bookingId, now);
      res.json({ sent: true, id: data?.id || null });
    } catch {
      res.status(500).json({ sent: false, error: 'Failed to process cancellation email request.' });
    }
  });

  app.post('/api/email/thank-you', async (req: Request, res: Response) => {
    try {
      const cfg = getResendConfig();
      if (!cfg.enabled) {
        res.status(503).json({
          sent: false,
          error: 'Email service is not configured yet (set RESEND_API_KEY in .env).',
        });
        return;
      }
      const ipKey = `thankyou:${getClientIpKey(req)}`;
      if (!checkEmailRateLimit(ipKey, 5, 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many requests. Please wait a minute.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const email = String(body.email || '').trim().toLowerCase();
      const name = sanitizeHeaderLine(body.name || 'Passenger', 120);
      const referenceId = String(body.referenceId || '').trim().toUpperCase();
      const safeRef = referenceId && isSafeExternalId(referenceId) ? referenceId : '';
      const reasonRaw = String(body.reason || 'feedback').trim();
      const reason = ['feedback', 'booking', 'contact', 'trip'].includes(reasonRaw) ? reasonRaw : 'feedback';
      const category = sanitizeHeaderLine(body.category || '', 80);
      const ratingNum = Number(body.rating);
      const rating = Number.isInteger(ratingNum) && ratingNum >= 1 && ratingNum <= 5 ? ratingNum : 0;

      if (!isValidEmailAddress(email)) {
        res.status(400).json({ sent: false, error: 'Invalid email address.' });
        return;
      }
      if (!checkEmailRateLimit(`thankyou-to:${email}`, 2, 10 * 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many thank-you emails for this recipient. Please wait a few minutes.' });
        return;
      }

      const dedupeKey = `${reason}:${safeRef || email}`;
      const now = Date.now();
      pruneSentCache(sentThankYouEmails);
      if (sentThankYouEmails.has(dedupeKey)) {
        res.json({ sent: true, duplicate: true });
        return;
      }

      const copyByReason: Record<string, { subject: string; title: string; line: string }> = {
        feedback: {
          subject: 'Thank You for Your Feedback — Go Route',
          title: 'Thank you for your feedback!',
          line: 'We truly appreciate you taking a moment to share your experience with Go Route. Your feedback helps us make bus tracking and booking better for every passenger.',
        },
        booking: {
          subject: 'Thank You for Choosing Go Route',
          title: 'Thank you for booking with us!',
          line: 'We appreciate you choosing Go Route for your journey. Have a comfortable and safe trip!',
        },
        contact: {
          subject: 'Thank You for Contacting Go Route',
          title: 'Thank you for reaching out!',
          line: 'Our support team has received your message and appreciates you getting in touch with Go Route.',
        },
        trip: {
          subject: 'Thank You for Travelling with Go Route',
          title: 'Thank you for travelling with us!',
          line: 'We hope you had a smooth and comfortable journey. We look forward to seeing you onboard Go Route again soon.',
        },
      };
      const copy = copyByReason[reason];

      const resend = new Resend(cfg.apiKey);
      const html = buildGoRouteEmailFrame(
        copy.title,
        `
          <p style="margin:0 0 14px;font-size:14px;line-height:1.55;">
            Hello ${escapeEmailHtml(name)},
          </p>
          <p style="margin:0 0 16px;font-size:14px;line-height:1.55;color:#334155;">
            ${escapeEmailHtml(copy.line)}
          </p>
          ${
            rating || category || safeRef
              ? `
                <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
                  ${safeRef ? `<tr><td style="padding:7px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Reference ID</td><td style="padding:7px 0;font-weight:700;text-align:right;border-bottom:1px solid #edf2f7;font-family:monospace;">${escapeEmailHtml(safeRef)}</td></tr>` : ''}
                  ${rating ? `<tr><td style="padding:7px 0;color:#5c6b7a;border-bottom:1px solid #edf2f7;">Your Rating</td><td style="padding:7px 0;font-weight:700;text-align:right;border-bottom:1px solid #edf2f7;color:#d97706;">${'★'.repeat(rating)}${'☆'.repeat(5 - rating)} (${rating}/5)</td></tr>` : ''}
                  ${category ? `<tr><td style="padding:7px 0;color:#5c6b7a;">Category</td><td style="padding:7px 0;font-weight:600;text-align:right;">${escapeEmailHtml(category)}</td></tr>` : ''}
                </table>
              `
              : ''
          }
          <p style="margin:0;font-size:13px;color:#5c6b7a;">
            Warm regards,<br/><strong>Go Route</strong>
          </p>
        `
      );
      const text = [
        `Hello ${name},`,
        copy.line,
        safeRef ? `Reference ID: ${safeRef}` : '',
        rating ? `Rating: ${rating}/5` : '',
        category ? `Category: ${category}` : '',
        'Warm regards, Go Route',
      ]
        .filter(Boolean)
        .join('\n');

      const { data, error } = await resend.emails.send({
        from: cfg.fromEmail,
        to: [email],
        subject: sanitizeHeaderLine(copy.subject),
        html,
        text,
      });

      if (reason === 'feedback' && cfg.adminEmail) {
        const adminHtml = buildGoRouteEmailFrame(
          'New passenger feedback received',
          `
            ${safeRef ? `<p style="margin:0 0 8px;font-size:14px;">Reference: <strong style="font-family:monospace;">${escapeEmailHtml(safeRef)}</strong></p>` : ''}
            <p style="margin:0 0 6px;font-size:13px;">From: ${escapeEmailHtml(name)} (${escapeEmailHtml(email)})</p>
            ${rating ? `<p style="margin:0 0 6px;font-size:13px;">Rating: <strong>${rating}/5</strong></p>` : ''}
            ${category ? `<p style="margin:0;font-size:13px;">Category: ${escapeEmailHtml(category)}</p>` : ''}
          `
        );
        resend.emails
          .send({
            from: cfg.fromEmail,
            to: [cfg.adminEmail],
            subject: sanitizeHeaderLine(`Go Route Admin: Feedback${rating ? ` (${rating}/5)` : ''}${safeRef ? ` — ${safeRef}` : ''}`),
            html: adminHtml,
            text: `New Go Route feedback${safeRef ? ` ${safeRef}` : ''} from ${name} (${email})${rating ? ` — ${rating}/5` : ''}${category ? ` (${category})` : ''}.`,
          })
          .catch(() => {});
      }

      if (error) {
        res.status(502).json({
          sent: false,
          error: formatResendError('thank-you', error, 'Unable to send thank-you email.'),
        });
        return;
      }

      sentThankYouEmails.set(dedupeKey, now);
      res.json({ sent: true, id: data?.id || null });
    } catch {
      res.status(500).json({ sent: false, error: 'Failed to process thank-you email request.' });
    }
  });

  app.post('/api/email/contact-confirmation', async (req: Request, res: Response) => {
    try {
      const cfg = getResendConfig();
      if (!cfg.enabled) {
        res.status(503).json({
          sent: false,
          error: 'Email service is not configured yet (set RESEND_API_KEY in .env).',
        });
        return;
      }
      const ipKey = `contact:${getClientIpKey(req)}`;
      if (!checkEmailRateLimit(ipKey, 4, 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many requests. Please wait a minute.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const honeypotTrap = String(body.website || body._hp_trap || '').trim();
      if (honeypotTrap) {
        recordDeceptionStrike(getClientIpKey(req), 'form_honeypot', req.path);
        res.json({ sent: true, id: 'DECOY-ACK' });
        return;
      }
      const referenceId = String(body.referenceId || '').trim().toUpperCase();
      const name = sanitizeHeaderLine(body.name, 120);
      const email = String(body.email || '').trim();
      const topic = sanitizeHeaderLine(body.topic || 'General Feedback', 80);

      if (!isSafeExternalId(referenceId) || !name || !isValidEmailAddress(email)) {
        res.status(400).json({ sent: false, error: 'Invalid contact acknowledgement details.' });
        return;
      }
      if (!checkEmailRateLimit(`contact-to:${email.toLowerCase()}`, 2, 10 * 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many support emails for this recipient. Please wait a few minutes.' });
        return;
      }

      const resend = new Resend(cfg.apiKey);
      const html = buildGoRouteEmailFrame(
        'We received your message',
        `
          <p style="margin:0 0 12px;font-size:14px;line-height:1.5;">
            Hello ${escapeEmailHtml(name)}, thank you for contacting Go Route Support.
          </p>
          <p style="margin:0 0 12px;font-size:14px;line-height:1.5;">
            Your inquiry regarding <strong>${escapeEmailHtml(topic)}</strong> has been logged under reference
            <strong style="font-family:monospace;">${escapeEmailHtml(referenceId)}</strong>.
          </p>
          <p style="margin:0;font-size:13px;color:#5c6b7a;">
            Our transit support desk reviews incoming messages during operating hours (Mon – Sat, 06:00 – 22:00 IST).
          </p>
        `
      );
      const { data, error } = await resend.emails.send({
        from: cfg.fromEmail,
        to: [email],
        subject: sanitizeHeaderLine(`Go Route Support Reference — ${referenceId}`),
        html,
        text: `Hello ${name}, Go Route Support received your message (${topic}) under reference ${referenceId}.`,
      });

      if (cfg.adminEmail) {
        const adminHtml = buildGoRouteEmailFrame(
          'New support message received',
          `
            <p style="margin:0 0 10px;font-size:14px;">Reference: <strong style="font-family:monospace;">${escapeEmailHtml(referenceId)}</strong></p>
            <p style="margin:0 0 6px;font-size:13px;">From: ${escapeEmailHtml(name)} (${escapeEmailHtml(email)})</p>
            <p style="margin:0;font-size:13px;">Topic: ${escapeEmailHtml(topic)}</p>
          `
        );
        resend.emails
          .send({
            from: cfg.fromEmail,
            to: [cfg.adminEmail],
            subject: sanitizeHeaderLine(`Go Route Admin: Contact ${referenceId} (${topic})`),
            html: adminHtml,
            text: `New Go Route support message ${referenceId} from ${name} (${email}) — Topic: ${topic}.`,
          })
          .catch(() => {});
      }

      if (error) {
        res.status(502).json({
          sent: false,
          error: formatResendError('contact-confirmation', error, 'Unable to send acknowledgement email.'),
        });
        return;
      }

      res.json({ sent: true, id: data?.id || null });
    } catch {
      res.status(500).json({ sent: false, error: 'Failed to process contact email request.' });
    }
  });

  app.post('/api/email/emergency-alert', async (req: Request, res: Response) => {
    try {
      const cfg = getResendConfig();
      if (!cfg.enabled || !cfg.adminEmail) {
        res.json({ sent: false, skipped: true });
        return;
      }
      const ipKey = `emergency:${getClientIpKey(req)}`;
      if (!checkEmailRateLimit(ipKey, 4, 60_000)) {
        res.status(429).json({ sent: false, error: 'Too many alert requests. Please wait a minute.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const requestId = String(body.requestId || '').trim().toUpperCase();
      const busNumber = sanitizeHeaderLine(body.busNumber, 32);
      const category = sanitizeHeaderLine(body.category, 80);
      const passengerRef = sanitizeHeaderLine(body.passengerRef, 64);

      if (!isSafeExternalId(requestId) || !busNumber || !category || !passengerRef) {
        res.status(400).json({ sent: false, error: 'Invalid emergency alert payload.' });
        return;
      }

      const resend = new Resend(cfg.apiKey);
      const html = buildGoRouteEmailFrame(
        `Emergency Alert: ${category}`,
        `
          <p style="margin:0 0 12px;font-size:14px;color:#9b1c1c;font-weight:600;">
            An urgent passenger report was submitted on Go Route.
          </p>
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <tr><td style="padding:6px 0;color:#5c6b7a;">Report ID</td><td style="padding:6px 0;text-align:right;font-family:monospace;font-weight:700;">${escapeEmailHtml(requestId)}</td></tr>
            <tr><td style="padding:6px 0;color:#5c6b7a;">Bus Number</td><td style="padding:6px 0;text-align:right;font-weight:600;">${escapeEmailHtml(busNumber)}</td></tr>
            <tr><td style="padding:6px 0;color:#5c6b7a;">Category</td><td style="padding:6px 0;text-align:right;font-weight:600;">${escapeEmailHtml(category)}</td></tr>
            <tr><td style="padding:6px 0;color:#5c6b7a;">Ticket Reference</td><td style="padding:6px 0;text-align:right;font-family:monospace;">${escapeEmailHtml(passengerRef)}</td></tr>
          </table>
          <p style="margin:14px 0 0;font-size:13px;color:#5c6b7a;">
            Open the Go Route Staff or Admin portal to review the full report details and take action.
          </p>
        `
      );
      const { data, error } = await resend.emails.send({
        from: cfg.fromEmail,
        to: [cfg.adminEmail],
        subject: sanitizeHeaderLine(`Go Route URGENT: ${category} on ${busNumber} (${requestId})`),
        html,
        text: `Go Route Emergency Alert ${requestId}: ${category} on bus ${busNumber} (Ref: ${passengerRef}). Open Staff/Admin portal to review.`,
      });

      if (error) {
        res.status(502).json({ sent: false, error: 'Unable to send emergency alert email.' });
        return;
      }

      res.json({ sent: true, id: data?.id || null });
    } catch {
      res.status(500).json({ sent: false, error: 'Failed to process emergency alert request.' });
    }
  });

  /* ---------- AI Automatic Bus Location Agent (When Staff GPS Is Off) ---------- */
  app.get('/api/ai/status', (_req: Request, res: Response) => {
    const enabled = Boolean(String(process.env.GEMINI_API_KEY || '').trim());
    res.json({
      enabled,
      model: AI_AUTO_LOCATE_MODEL,
    });
  });

  app.post('/api/ai/auto-locate', async (req: Request, res: Response) => {
    try {
      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'AI auto-location is not configured yet (missing GEMINI_API_KEY on server).',
        });
        return;
      }

      const ipKey = `ai-locate:${getClientIpKey(req)}`;
      if (!checkEmailRateLimit(ipKey, 20, 60_000)) {
        res.status(429).json({
          error: 'Too many AI location checks. Please wait a minute and try again.',
        });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const busNumber = String(body.busNumber || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, '')
        .slice(0, 32);
      if (!busNumber) {
        res.status(400).json({ error: 'Valid busNumber is required.' });
        return;
      }

      const stops = sanitizeStopsPayload(body.stops);
      if (stops.length === 0) {
        res.status(400).json({ error: 'Route stops are required to estimate bus location.' });
        return;
      }

      const currentLocalTime = sanitizeHeaderLine(body.currentLocalTime || '', 12);
      const forceRefresh = Boolean(body.forceRefresh);
      const cacheKey = `${busNumber}:${currentLocalTime}`;
      if (!forceRefresh) {
        const cached = aiEstimateCache.get(cacheKey);
        if (cached && Date.now() - cached.storedAt < AI_CACHE_TTL_MS) {
          res.json({ ...cached.value, cached: true });
          return;
        }
      }

      const busContext = {
        busNumber,
        displayCode: sanitizeHeaderLine(body.displayCode || busNumber, 40),
        type: body.type === 'Private' ? 'Private' : 'Government',
        origin: sanitizeHeaderLine(body.origin || stops[0].name, 120),
        destination: sanitizeHeaderLine(body.destination || stops[stops.length - 1].name, 120),
        departureTime: sanitizeHeaderLine(body.departureTime || '', 20),
        tripStatus: sanitizeHeaderLine(body.tripStatus || 'On Time', 40),
        totalDistanceKm:
          body.totalDistanceKm != null && Number.isFinite(Number(body.totalDistanceKm))
            ? Number(body.totalDistanceKm)
            : null,
        destinationEta: body.destinationEta ? sanitizeHeaderLine(body.destinationEta, 20) : null,
        breakLocation: body.breakLocation ? sanitizeHeaderLine(body.breakLocation, 120) : null,
        breakTime: body.breakTime ? sanitizeHeaderLine(body.breakTime, 20) : null,
        staffLocationStatus: sanitizeHeaderLine(body.staffLocationStatus || 'unavailable', 32),
        lastKnownLocation:
          body.lastKnownLocation && typeof body.lastKnownLocation === 'object'
            ? body.lastKnownLocation
            : null,
        currentLocalTime: currentLocalTime || new Date().toISOString().slice(11, 16),
        stops,
      };

      const systemInstruction = [
        'You are the Go Route AI Automatic Bus Location Agent.',
        'Your job is to estimate the most likely current bus position along its assigned route when the staff onboard GPS is OFF (unavailable, disconnected, or stale).',
        'Use: (1) ordered route stops and their coordinates/ETAs, (2) departure time vs currentLocalTime, (3) tripStatus (if Delayed add a realistic ~10-15 min lag; if Boarding place at origin; if Completed place at destination), (4) any stale lastKnownLocation as a strong anchor, and (5) realistic average speeds (~28 km/h Government city, ~50 km/h Private highway).',
        'Interpolate lat/lng smoothly along the straight line between the two surrounding route stops that have coordinates.',
        'Always be honest in currentLabel and reasoning: clearly describe it as an AI estimate (never claim hardware GPS is connected). Keep currentLabel under 70 characters and reasoning to 1-2 short sentences.',
      ].join(' ');

      const interaction = await ai.interactions.create({
        model: AI_AUTO_LOCATE_MODEL,
        store: false,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        input: `Estimate the current location of this bus right now (staff GPS is ${busContext.staffLocationStatus}):\n${JSON.stringify(busContext)}`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              lat: { type: 'number', description: 'Estimated latitude along the route corridor.' },
              lng: { type: 'number', description: 'Estimated longitude along the route corridor.' },
              currentLabel: { type: 'string', description: 'Short human-readable estimated position label.' },
              activeStopIndex: { type: 'integer', description: 'Zero-based index of the current or most recently passed stop.' },
              nextStopName: { type: 'string', description: 'Name of the next upcoming stop.' },
              nextStopDistanceKm: { type: 'number', description: 'Approximate distance in km to nextStopName.' },
              nextStopEtaMin: { type: 'number', description: 'Approximate minutes to arrive at nextStopName.' },
              progressPercent: { type: 'number', description: 'Estimated trip progress from 0 to 100.' },
              confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
              reasoning: { type: 'string', description: 'Brief 1-2 sentence explanation of how this position was estimated.' },
            },
            required: [
              'lat',
              'lng',
              'currentLabel',
              'activeStopIndex',
              'nextStopName',
              'nextStopDistanceKm',
              'nextStopEtaMin',
              'progressPercent',
              'confidence',
              'reasoning',
            ],
          },
        },
      });

      const rawText = interaction.output_text?.trim() || '';
      if (!rawText) {
        res.status(502).json({ error: 'AI agent returned an empty location response.' });
        return;
      }

      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const activeStopIndex = Math.min(
        Math.max(0, Math.round(Number(parsed.activeStopIndex) || 0)),
        stops.length - 1
      );
      const coords = clampCoordToCorridor(Number(parsed.lat), Number(parsed.lng), stops, activeStopIndex);
      const nextStopIdx = Math.min(activeStopIndex + 1, stops.length - 1);
      const safeLabel = sanitizeHeaderLine(
        parsed.currentLabel || `AI Estimated: Near ${stops[activeStopIndex].name}`,
        140
      );
      const confidence = ['high', 'medium', 'low'].includes(String(parsed.confidence))
        ? String(parsed.confidence)
        : 'medium';

      const result = {
        busNumber,
        lat: coords.lat,
        lng: coords.lng,
        currentLabel: safeLabel,
        activeStopIndex,
        nextStopName: sanitizeHeaderLine(parsed.nextStopName || stops[nextStopIdx].name, 120),
        nextStopDistanceKm: Number.isFinite(Number(parsed.nextStopDistanceKm))
          ? Math.max(0, Math.min(5000, Math.round(Number(parsed.nextStopDistanceKm) * 10) / 10))
          : null,
        nextStopEtaMin: Number.isFinite(Number(parsed.nextStopEtaMin))
          ? Math.max(0, Math.min(1440, Math.round(Number(parsed.nextStopEtaMin))))
          : null,
        progressPercent: Number.isFinite(Number(parsed.progressPercent))
          ? Math.max(0, Math.min(100, Math.round(Number(parsed.progressPercent))))
          : null,
        confidence,
        reasoning: sanitizeHeaderLine(parsed.reasoning || '', 300),
        model: AI_AUTO_LOCATE_MODEL,
        estimatedAt: new Date().toISOString(),
      };

      if (aiEstimateCache.size > 200) {
        const cutoff = Date.now() - AI_CACHE_TTL_MS;
        for (const [k, v] of aiEstimateCache.entries()) {
          if (v.storedAt < cutoff) aiEstimateCache.delete(k);
        }
      }
      aiEstimateCache.set(cacheKey, { value: result, storedAt: Date.now() });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI auto-location request failed.';
      const status =
        /429|RESOURCE_EXHAUSTED|quota/i.test(msg)
          ? 429
          : /401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)
            ? 503
            : 502;
      res.status(status).json({
        error:
          status === 429
            ? 'AI quota limit reached. Please try again shortly.'
            : status === 503
              ? 'AI auto-location key is invalid or not configured in Settings > Secrets.'
              : 'Unable to reach AI auto-location agent right now.',
      });
    }
  });

  /* ---------- Admin-Only AI Route & Distance Checker (Never Exposed to Passengers) ---------- */
  app.post('/api/ai/check-route', async (req: Request, res: Response) => {
    try {
      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'AI route checker is not configured yet (missing GEMINI_API_KEY on server).',
        });
        return;
      }

      const ipKey = `ai-route-check:${getClientIpKey(req)}`;
      if (!checkEmailRateLimit(ipKey, 20, 60_000)) {
        res.status(429).json({
          error: 'Too many AI route checks. Please wait a minute and try again.',
        });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const routeName = sanitizeHeaderLine(body.routeName || '', 160);
      const origin = sanitizeHeaderLine(body.origin || '', 160);
      const destination = sanitizeHeaderLine(body.destination || '', 160);
      const enteredDistanceKmRaw = Number(body.distanceKm);
      const enteredDistanceKm =
        Number.isFinite(enteredDistanceKmRaw) && enteredDistanceKmRaw >= 0
          ? Math.min(20000, Math.round(enteredDistanceKmRaw * 10) / 10)
          : 0;

      if (!origin || !destination) {
        res.status(400).json({ error: 'Starting point (origin) and destination are required.' });
        return;
      }

      const rawStops = Array.isArray(body.stops) ? body.stops : [];
      const stops = rawStops
        .slice(0, 50)
        .map((st, idx) => {
          const item = (st && typeof st === 'object' ? st : {}) as Record<string, unknown>;
          const d = item.distanceKm != null && item.distanceKm !== '' ? Number(item.distanceKm) : null;
          return {
            order: idx + 1,
            name: sanitizeHeaderLine(typeof st === 'string' ? st : item.name || '', 160),
            distanceKm: d !== null && Number.isFinite(d) && d >= 0 ? Math.min(20000, Math.round(d * 10) / 10) : null,
            eta: item.eta ? sanitizeHeaderLine(item.eta, 24) : null,
          };
        })
        .filter((st) => Boolean(st.name));

      const auditPayload = {
        routeName: routeName || `${origin} – ${destination}`,
        origin,
        destination,
        enteredDistanceKm,
        stops,
      };

      const systemInstruction = [
        'You are the Go Route Admin AI Route & Distance Auditor.',
        'Your output is strictly for administrators (never shown to passengers).',
        'Verify whether the entered bus route, intermediate stops sequence, and total road distance (km) are geographically accurate and realistic.',
        'Check all of the following:',
        '1. Are origin, destination, and every intermediate stop real places along or reasonably near a single driving corridor (especially Indian state/district highways when in India)?',
        '2. Are the intermediate stops ordered properly from origin to destination without backtracking or reversed order?',
        '3. Does the entered total distanceKm match realistic highway/road driving distance (within ~20% is correct; 20%-35% off is warning; >35% off or impossibly low/high is wrong)?',
        '4. If individual stop distanceKm values are provided, check if they increase monotonically from 0 at origin to total distance at destination and make geographic sense.',
        'Set verdict to "correct" if both route and distance are realistic, "warning" if minor concern or uncertainty/slight mismatch, or "wrong" if stops are off-corridor/severely out of order or distance is clearly incorrect.',
        'Keep summary to 1-2 crisp sentences, each issue short and actionable, and only include suggestedStopsOrder if reordering would fix the route.',
      ].join(' ');

      const interaction = await ai.interactions.create({
        model: AI_AUTO_LOCATE_MODEL,
        store: false,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        input: `Audit this entered bus route and distance:\n${JSON.stringify(auditPayload)}`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              verdict: { type: 'string', enum: ['correct', 'warning', 'wrong'] },
              routeCorrect: { type: 'boolean' },
              distanceCorrect: { type: 'boolean' },
              estimatedDistanceKm: { type: 'number', description: 'Estimated realistic road driving distance in km.' },
              confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
              summary: { type: 'string', description: '1-2 sentence admin verdict explaining correctness or errors.' },
              issues: {
                type: 'array',
                items: { type: 'string' },
                description: 'List of specific route, stop order, or distance issues found (empty if none).',
              },
              suggestedStopsOrder: {
                type: 'array',
                items: { type: 'string' },
                description: 'Corrected stop order from origin to destination if stops are out of order, otherwise empty array.',
              },
            },
            required: [
              'verdict',
              'routeCorrect',
              'distanceCorrect',
              'estimatedDistanceKm',
              'confidence',
              'summary',
              'issues',
              'suggestedStopsOrder',
            ],
          },
        },
      });

      const rawText = interaction.output_text?.trim() || '';
      if (!rawText) {
        res.status(502).json({ error: 'AI route checker returned an empty response.' });
        return;
      }

      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const verdict = ['correct', 'warning', 'wrong'].includes(String(parsed.verdict))
        ? String(parsed.verdict)
        : 'warning';
      const confidence = ['high', 'medium', 'low'].includes(String(parsed.confidence))
        ? String(parsed.confidence)
        : 'medium';
      const estRaw = Number(parsed.estimatedDistanceKm);
      const estimatedDistanceKm =
        Number.isFinite(estRaw) && estRaw >= 0
          ? Math.min(20000, Math.round(estRaw * 10) / 10)
          : null;
      const differenceKm =
        estimatedDistanceKm !== null
          ? Math.round((enteredDistanceKm - estimatedDistanceKm) * 10) / 10
          : null;
      const issues = Array.isArray(parsed.issues)
        ? parsed.issues
            .slice(0, 15)
            .map((x) => sanitizeHeaderLine(x, 220))
            .filter(Boolean)
        : [];
      const suggestedStopsOrder = Array.isArray(parsed.suggestedStopsOrder)
        ? parsed.suggestedStopsOrder
            .slice(0, 50)
            .map((x) => sanitizeHeaderLine(x, 160))
            .filter(Boolean)
        : [];

      res.json({
        routeName: auditPayload.routeName,
        origin,
        destination,
        enteredDistanceKm,
        estimatedDistanceKm,
        differenceKm,
        verdict,
        routeCorrect: Boolean(parsed.routeCorrect),
        distanceCorrect: Boolean(parsed.distanceCorrect),
        confidence,
        summary: sanitizeHeaderLine(parsed.summary || 'AI route check completed.', 580),
        issues,
        suggestedStopsOrder,
        model: AI_AUTO_LOCATE_MODEL,
        checkedAt: new Date().toISOString(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI route check request failed.';
      const status =
        /429|RESOURCE_EXHAUSTED|quota/i.test(msg)
          ? 429
          : /401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)
            ? 503
            : 502;
      res.status(status).json({
        error:
          status === 429
            ? 'AI quota limit reached. Please try again shortly.'
            : status === 503
              ? 'AI route checker key is invalid or not configured in Settings > Secrets.'
              : 'Unable to reach AI route checker right now.',
      });
    }
  });

  app.post('/api/ai/rearrange-route', async (req: Request, res: Response) => {
    try {
      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'AI route arranger is not configured yet (missing GEMINI_API_KEY on server).',
        });
        return;
      }

      const ipKey = `ai-route-rearrange:${getClientIpKey(req)}`;
      if (!checkEmailRateLimit(ipKey, 20, 60_000)) {
        res.status(429).json({
          error: 'Too many AI route rearrangements. Please wait a minute and try again.',
        });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const routeName = sanitizeHeaderLine(body.routeName || '', 160);
      const origin = sanitizeHeaderLine(body.origin || '', 160);
      const destination = sanitizeHeaderLine(body.destination || '', 160);
      const enteredDistanceKmRaw = Number(body.distanceKm);
      const previousDistanceKm =
        Number.isFinite(enteredDistanceKmRaw) && enteredDistanceKmRaw >= 0
          ? Math.min(20000, Math.round(enteredDistanceKmRaw * 10) / 10)
          : 0;
      const departureTime = sanitizeHeaderLine(body.departureTime || '', 24);

      if (!origin || !destination) {
        res.status(400).json({ error: 'Starting point (origin) and destination are required.' });
        return;
      }

      const rawStops = Array.isArray(body.stops) ? body.stops : [];
      const normalizedInputStops = rawStops
        .slice(0, 50)
        .map((st, idx) => {
          const item = (st && typeof st === 'object' ? st : {}) as Record<string, unknown>;
          const d = item.distanceKm != null && item.distanceKm !== '' ? Number(item.distanceKm) : null;
          return {
            index: idx,
            name: sanitizeHeaderLine(typeof st === 'string' ? st : item.name || '', 160),
            distanceKm:
              d !== null && Number.isFinite(d) && d >= 0 ? Math.min(20000, Math.round(d * 10) / 10) : null,
            eta: item.eta ? sanitizeHeaderLine(item.eta, 24) : '',
          };
        })
        .filter((st) => Boolean(st.name));

      const normKey = (v: string) =>
        String(v || '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();

      const originKey = normKey(origin);
      const destKey = normKey(destination);
      const intermediateInputs = normalizedInputStops.filter((st, idx) => {
        const k = normKey(st.name);
        if (idx === 0 && (k === originKey || !k)) return false;
        if (idx === normalizedInputStops.length - 1 && normalizedInputStops.length > 1 && k === destKey) {
          return false;
        }
        return k !== originKey && k !== destKey;
      });

      const inputPayload = {
        routeName: routeName || `${origin} – ${destination}`,
        origin,
        destination,
        enteredTotalDistanceKm: previousDistanceKm,
        departureTime: departureTime || '08:00',
        intermediateStops: intermediateInputs.map((st, i) => ({
          originalIndex: st.index,
          currentPosition: i + 1,
          name: st.name,
          currentDistanceKm: st.distanceKm,
          currentEta: st.eta || null,
        })),
      };

      const systemInstruction = [
        'You are the Go Route Admin AI Route Optimizer & Distance Calculator.',
        'Your task is to rearrange the given bus route stops into the exact realistic geographic driving sequence from origin to destination along real highways/roads (especially Indian state/district highways when in India), and calculate accurate cumulative road distances in km from the origin.',
        'Strict rules:',
        '1. Keep the exact origin as the first stop with distanceKm = 0.',
        '2. Keep the exact destination as the last stop with distanceKm = totalDistanceKm.',
        '3. Include EVERY provided intermediate stop exactly once (preserve its original name and originalIndex) arranged in true driving order from origin to destination with zero backtracking.',
        '4. Set distanceKm for every stop to realistic cumulative road driving distance from the origin, strictly non-decreasing from 0 up to totalDistanceKm.',
        '5. Set totalDistanceKm to the realistic total road driving distance in km between origin and destination via those stops.',
        '6. Provide realistic ETA strings in HH:MM (24-hour) format starting from departureTime (assume realistic bus highway speeds ~45-55 km/h for intercity, ~25-35 km/h for local/district). Keep valid existing ETAs when they already make sense.',
        '7. Write a concise 1-2 sentence admin summary explaining what stops were reordered and how distances were corrected.',
      ].join(' ');

      const interaction = await ai.interactions.create({
        model: AI_AUTO_LOCATE_MODEL,
        store: false,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        input: `Rearrange these stops in true driving order and assign accurate cumulative road distances:\n${JSON.stringify(inputPayload)}`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              totalDistanceKm: {
                type: 'number',
                description: 'Realistic total road driving distance from origin to destination in km.',
              },
              orderedIntermediateStops: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    originalIndex: {
                      type: 'integer',
                      description: 'The originalIndex from intermediateStops input.',
                    },
                    name: { type: 'string' },
                    distanceKm: {
                      type: 'number',
                      description: 'Cumulative road distance in km from origin.',
                    },
                    eta: { type: 'string', description: 'Estimated arrival time in HH:MM format.' },
                  },
                  required: ['originalIndex', 'name', 'distanceKm', 'eta'],
                },
                description: 'All intermediate stops sorted in true driving order from origin to destination.',
              },
              originEta: { type: 'string', description: 'Departure time at origin in HH:MM.' },
              destinationEta: { type: 'string', description: 'Estimated arrival time at destination in HH:MM.' },
              confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
              summary: {
                type: 'string',
                description: '1-2 sentence explanation of stop order and distance corrections.',
              },
            },
            required: [
              'totalDistanceKm',
              'orderedIntermediateStops',
              'originEta',
              'destinationEta',
              'confidence',
              'summary',
            ],
          },
        },
      });

      const rawText = interaction.output_text?.trim() || '';
      if (!rawText) {
        res.status(502).json({ error: 'AI route arranger returned an empty response.' });
        return;
      }

      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const totalRaw = Number(parsed.totalDistanceKm);
      const totalDistanceKm =
        Number.isFinite(totalRaw) && totalRaw > 0
          ? Math.min(20000, Math.round(totalRaw * 10) / 10)
          : previousDistanceKm;

      const aiMiddleRaw = Array.isArray(parsed.orderedIntermediateStops)
        ? parsed.orderedIntermediateStops
        : [];

      const byOrigIdx = new Map<number, (typeof intermediateInputs)[number]>();
      const byNormName = new Map<string, (typeof intermediateInputs)[number]>();
      intermediateInputs.forEach((st) => {
        byOrigIdx.set(st.index, st);
        const k = normKey(st.name);
        if (k && !byNormName.has(k)) byNormName.set(k, st);
      });

      const usedIndexes = new Set<number>();
      const resolvedMiddle: Array<{
        originalIndex: number | null;
        name: string;
        distanceKm: number;
        eta: string;
      }> = [];

      for (const rawItem of aiMiddleRaw) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const origIdxNum = Number(item.originalIndex);
        let matched =
          Number.isInteger(origIdxNum) && byOrigIdx.has(origIdxNum)
            ? byOrigIdx.get(origIdxNum)
            : undefined;
        if (!matched) {
          const itemNameKey = normKey(String(item.name || ''));
          matched = byNormName.get(itemNameKey);
        }
        if (matched && usedIndexes.has(matched.index)) continue;
        if (matched) usedIndexes.add(matched.index);

        const distVal = Number(item.distanceKm);
        const safeDist =
          Number.isFinite(distVal) && distVal >= 0
            ? Math.min(totalDistanceKm > 0 ? totalDistanceKm : 20000, Math.round(distVal * 10) / 10)
            : 0;

        resolvedMiddle.push({
          originalIndex: matched ? matched.index : null,
          name: matched ? matched.name : sanitizeHeaderLine(item.name || '', 160),
          distanceKm: safeDist,
          eta: sanitizeHeaderLine(item.eta || matched?.eta || 'TBD', 24) || 'TBD',
        });
      }

      // Preserve any intermediate stop omitted by the AI so no admin data is silently dropped
      intermediateInputs.forEach((st) => {
        if (!usedIndexes.has(st.index)) {
          resolvedMiddle.push({
            originalIndex: st.index,
            name: st.name,
            distanceKm:
              st.distanceKm != null && totalDistanceKm > 0
                ? Math.min(totalDistanceKm, st.distanceKm)
                : st.distanceKm ?? 0,
            eta: st.eta || 'TBD',
          });
        }
      });

      const cappedMiddle = resolvedMiddle.slice(0, 48);

      // Enforce monotonic non-decreasing cumulative distances from 0 to totalDistanceKm
      let runningDist = 0;
      const finalMiddle = cappedMiddle.map((st, idx) => {
        let d = Number.isFinite(st.distanceKm) ? st.distanceKm : runningDist;
        if (d < runningDist) d = runningDist;
        if (totalDistanceKm > 0 && d > totalDistanceKm) d = totalDistanceKm;
        if (totalDistanceKm > 0 && d === 0 && idx >= 0) {
          d = Math.round(((totalDistanceKm * (idx + 1)) / (cappedMiddle.length + 1)) * 10) / 10;
          if (d < runningDist) d = runningDist;
        }
        runningDist = Math.round(d * 10) / 10;
        return {
          originalIndex: st.originalIndex,
          name: st.name,
          distanceKm: runningDist,
          eta: st.eta || 'TBD',
        };
      });

      const finalTotalDistanceKm = Math.max(totalDistanceKm, runningDist);
      const startOrig = normalizedInputStops[0];
      const endOrig = normalizedInputStops.length > 1 ? normalizedInputStops[normalizedInputStops.length - 1] : null;
      const orderedStops = [
        {
          originalIndex: startOrig && normKey(startOrig.name) === originKey ? startOrig.index : null,
          name: origin,
          distanceKm: 0,
          eta: sanitizeHeaderLine(parsed.originEta || startOrig?.eta || departureTime || '08:00', 24) || '08:00',
        },
        ...finalMiddle,
        {
          originalIndex: endOrig && normKey(endOrig.name) === destKey ? endOrig.index : null,
          name: destination,
          distanceKm: Math.round(finalTotalDistanceKm * 10) / 10,
          eta: sanitizeHeaderLine(parsed.destinationEta || endOrig?.eta || 'TBD', 24) || 'TBD',
        },
      ];

      const origMiddleNames = intermediateInputs.map((s) => normKey(s.name));
      const newMiddleNames = finalMiddle.map((s) => normKey(s.name));
      const changedOrder =
        origMiddleNames.length !== newMiddleNames.length ||
        origMiddleNames.some((n, i) => n !== newMiddleNames[i]);
      const changedDistance = Math.abs(finalTotalDistanceKm - previousDistanceKm) >= 1;
      const confidence = ['high', 'medium', 'low'].includes(String(parsed.confidence))
        ? String(parsed.confidence)
        : 'medium';

      res.json({
        routeName: inputPayload.routeName,
        origin,
        destination,
        previousDistanceKm,
        totalDistanceKm: Math.round(finalTotalDistanceKm * 10) / 10,
        orderedStops,
        changedOrder,
        changedDistance,
        confidence,
        summary: sanitizeHeaderLine(
          parsed.summary || 'AI rearranged stops in geographic driving order and updated road distances.',
          580
        ),
        model: AI_AUTO_LOCATE_MODEL,
        rearrangedAt: new Date().toISOString(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI route rearrange request failed.';
      const status =
        /429|RESOURCE_EXHAUSTED|quota/i.test(msg)
          ? 429
          : /401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)
            ? 503
            : 502;
      res.status(status).json({
        error:
          status === 429
            ? 'AI quota limit reached. Please try again shortly.'
            : status === 503
              ? 'AI route arranger key is invalid or not configured in Settings > Secrets.'
              : 'Unable to reach AI route arranger right now.',
      });
    }
  });

  // Unknown API routes always return JSON 404
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.get(['/staff', '/staff/'], (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'staff.html'));
    });
    app.use(express.static(distDir));
  } else {
    const allowedDevHtmlPaths = new Set(['/', '/index.html', '/staff', '/staff/', '/staff.html']);
    app.use((req: Request, res: Response, next) => {
      if (req.method === 'GET' && String(req.headers.accept || '').includes('text/html')) {
        const reqPath = req.path || '/';
        const isViteOrAssetPrefix =
          /^\/(@|__|api\/|node_modules\/|script\/|style\/|template\/|assets\/|public\/|app\/)/i.test(reqPath);
        const hasNonHtmlExt = /\.[a-z0-9]{1,10}$/i.test(reqPath) && !/\.html$/i.test(reqPath);
        if (!isViteOrAssetPrefix && !hasNonHtmlExt && !allowedDevHtmlPaths.has(reqPath)) {
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
          res.status(404).type('text/html').send(buildCustom404Html());
          return;
        }
      }
      next();
    });
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  }

  // Branded custom 404 fallback for unmatched browser routes
  app.use((req: Request, res: Response) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (req.method === 'GET' && String(req.headers.accept || '').includes('text/html')) {
      res.status(404).type('text/html').send(buildCustom404Html());
      return;
    }
    res.status(404).type('text/plain').send('404 Not Found');
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Go Route server running on http://localhost:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start Go Route server:', err);
  process.exit(1);
});
