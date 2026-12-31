# Security Summary

**Reviewed Files**: 11 (`server.ts`, `js/payments.js`, `js/utils.js`, `js/ui.js`, `js/api.js`, `js/store.js`, `js/pages/admin.js`, `js/pages/passenger.js`, `js/pages/staff.js`, `js/pages/login.js`, `firestore.rules`)
**Dependencies Checked**: 395 packages via `bun audit` (0 vulnerabilities found)
**Issues Resolved**: 6

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unprotected Refund Endpoint | `server.ts`, `js/payments.js` | 880–925 | `POST /api/payments/refund` accepted any `paymentId` without verifying that the caller owned the payment. | High | Fixed | `/api/payments/razorpay/verify` now issues a short-lived, single-use signed `refundToken` bound to that exact `paymentId`; `/api/payments/refund` rejects missing, expired, forged, or reused tokens with `403`. |
| Exposed Project Docs & Internal Paths | `server.ts` | 598–636 | Documentation and config files such as `walkthrough.md`, `README.md`, and `pyproject.toml`, along with unnormalized paths, could be served directly over HTTP. | Medium | Fixed | Request paths are decoded and normalized before routing, dot segments (`..` / `.`) are rejected, and internal docs, config files, source directories (`/app`, `/tests`, `/dist`, `/.aistudio`), and `/admin` routes return `404`. |
| Rate-Limit Header Spoofing & Email Flooding | `server.ts` | 208–210, 981–1470 | `getClientIpKey()` read the first value of `X-Forwarded-For` directly (which can be spoofed by callers), and email routes lacked per-recipient throttling against changing `referenceId` values. | Medium | Fixed | `getClientIpKey()` now uses Express's trusted `req.ip`, and all unauthenticated email routes enforce sliding-window per-recipient rate limits alongside per-IP limits. |
| Payment Verification Fail-Open | `server.ts` | 730–815 | `POST /api/payments/razorpay/verify` returned `verified: true` even when Razorpay's upstream payment lookup returned a non-OK response. | Medium | Fixed | Verification now fails closed (`502`) when the upstream lookup fails and strictly requires status `captured` (auto-capturing `authorized` payments first) plus a matching order ID. |
| Unvalidated Staff & QR Photo URLs | `js/pages/admin.js`, `js/utils.js` | 137–151, 946–1545 | Driver/conductor `photoUrl` inputs, avatar rendering (`renderStaffAvatar`), and QR asset rendering/downloads did not consistently enforce safe URL schemes. | Medium | Fixed | Enforced `isSafeImageUrl()` across driver/conductor form saves, `renderStaffAvatar()`, `renderQrVisualHtml()`, `downloadBusQrAsset()`, and the QR photo modal (`https://`, `http://`, or base64 raster images only). |
| Unvalidated QR Modal URL Preview | `js/pages/admin.js`, `js/utils.js` | 1660–1730 | QR photo URLs entered in the Admin QR modal were previewed and saved without verifying the URL scheme. | Medium | Fixed | Added `isSafeImageUrl()` validation on live preview rendering and form save before persisting custom QR URLs to Firestore. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server.ts` | Gemini, Resend, and Razorpay secrets are read strictly from server-side environment variables and never exposed to the browser. |
| Sensitive File Blocking | `server.ts` | Direct access to `/admin`, `/admin.html`, `.env`, `firebase-applet-config.json`, `firestore.rules`, `server.ts`, `walkthrough.md`, `README.md`, `pyproject.toml`, `/app/`, and `/tests/` returns `404`. |
| HTML & Map Output Escaping | `js/utils.js`, `js/ui.js`, `js/pages/*.js` | All user- and database-sourced values interpolated into HTML templates, stop autocomplete suggestions, and Leaflet map popups pass through `escapeHtml()`. |
| Email Delivery | `server.ts` | All email routes apply trusted-IP and per-recipient rate limiting, header newline stripping, strict email format checks, and HTML escaping. |
| Database Rules & Client Storage | `firestore.rules`, `js/store.js` | Firestore rules pass automated ESLint security rule checks, and sensitive records (`admins`, `drivers`, `conductors`, `ticketBookings`, `contactMessages`) are stripped from `localStorage`. |
| Dependencies | `package.json`, `bun.lock` | `bun audit` checked 395 packages and reported zero known vulnerabilities. |

## PoC Verification

### Unprotected Refund Endpoint

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Authorization on Payment Refund Route |
| Impact | High |
| Affected File | `server.ts` (`/api/payments/refund`), `js/payments.js` |
| Test Scenario | Sending `POST /api/payments/refund` with `{ "paymentId": "pay_Test12345" }` and no `refundToken` (or a forged token). |

#### How It Was Fixed
Added an HMAC-SHA256 refund token issuer (`issueRefundToken`) invoked only after successful payment verification, plus a constant-time validator (`verifyRefundToken`) with 15-minute expiry and single-use tracking (`consumedRefundPayments`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Caller sends `POST /api/payments/refund` with `{ paymentId: "pay_Test12345" }` | Request enters handler |
| 2 | `verifyRefundToken(paymentId, refundToken)` checks signature, expiry, and single-use map | Fails (`false`) |
| 3 | Server responds with HTTP `403` before calling Razorpay | **Handled Safely** |

#### Conclusion
**Fix Verified** — Unauthorized callers can no longer trigger Razorpay refunds using only a payment ID.

### Exposed Project Docs & Internal Paths

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unintended File Exposure |
| Impact | Medium |
| Affected File | `server.ts` (static/dev guard middleware) |
| Test Scenario | Requesting `GET /walkthrough.md`, `GET /README.md`, `GET /pyproject.toml`, `GET //admin`, or `GET /..%2fserver.ts` over HTTP. |

#### How It Was Fixed
Decoded and normalized request paths (`decodeURIComponent`, backslash-to-slash conversion, collapsed slashes) and blocked traversal dot segments, internal project directories (`/app`, `/tests`, `/dist`, `/.aistudio`), and root `.md`/`.py`/`.toml`/`.ts`/`.lock` files with `404`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Browser or client requests `/walkthrough.md` or `//admin` | Path blocking middleware runs before Vite/static serving |
| 2 | `normalizedPath` matches blocked patterns or `hasDotSegment` detects traversal | Guard triggers |
| 3 | Server sets `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, and returns `404` | **Handled Safely** |

#### Conclusion
**Fix Verified** — Internal documentation, project manifests, and admin entry points are blocked with `404`.

### Rate-Limit Header Spoofing & Email Flooding

#### Summary
| Field | Value |
|---|---|
| Issue Type | Rate-Limit Bypass & Unauthenticated Email Spam |
| Impact | Medium |
| Affected File | `server.ts` (`getClientIpKey` and `/api/email/*`) |
| Test Scenario | Sending repeated `POST /api/email/thank-you` calls with rotating `X-Forwarded-For` headers and unique `referenceId` values targeting one victim email. |

#### How It Was Fixed
Switched `getClientIpKey(req)` to read Express's proxy-aware `req.ip` instead of raw `X-Forwarded-For` headers, and added `checkEmailRateLimit` per-recipient buckets across all unauthenticated email endpoints.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Caller rotates `X-Forwarded-For` header and sends 3 requests to the same recipient within 10 minutes | IP cannot spoof `req.ip` directly |
| 2 | Per-recipient limiter (`thankyou-to:${email}`, max 2 / 10 min) evaluates active window | Exceeds limit on 3rd request |
| 3 | Server returns HTTP `429` before invoking Resend | **Handled Safely** |

#### Conclusion
**Fix Verified** — Email routes enforce both trusted-IP limits and per-recipient caps.

### Payment Verification Fail-Open

#### Summary
| Field | Value |
|---|---|
| Issue Type | Incomplete Payment Confirmation |
| Impact | Medium |
| Affected File | `server.ts` (`/api/payments/razorpay/verify`) |
| Test Scenario | Upstream Razorpay payment status lookup fails with a non-OK HTTP status or returns an uncaptured status. |

#### How It Was Fixed
Removed the conditional `if (payRes.ok)` bypass so any non-OK response returns `502`, and enforced that `payData.status` must explicitly be `'captured'` (after attempting server-side capture if `'authorized'`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `/api/payments/razorpay/verify` fetches the payment status from Razorpay | Returns non-OK or non-captured status |
| 2 | Handler checks `if (!payRes.ok)` and `if (payData.status !== 'captured')` | Rejects with `502` or `400` |
| 3 | No `verified: true` or `refundToken` is issued | **Handled Safely** |

#### Conclusion
**Fix Verified** — Payments are only marked verified when confirmed by Razorpay as captured.

### Unvalidated Staff & QR Photo URLs

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe URL Scheme Handling |
| Impact | Medium |
| Affected File | `js/pages/admin.js`, `js/utils.js` |
| Test Scenario | Entering `javascript:alert(1)` or `data:text/html,<script>alert(1)</script>` in the QR photo input or driver/conductor photo URL fields. |

#### How It Was Fixed
Enforced `isSafeImageUrl()` in `renderStaffAvatar()`, driver/conductor form submissions, `renderQrVisualHtml()`, `downloadBusQrAsset()`, and the QR photo modal preview/save handlers.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Untrusted or `javascript:` URL enters photo save, avatar render, QR preview, or download helper | Checked by `isSafeImageUrl()` |
| 2 | Scheme is not `https:`, `http:`, or raster `data:image/(png\|jpeg\|jpg\|webp\|gif);base64,` | Returns `false` |
| 3 | Save throws validation error and UI renders fallback initials or SVG QR cleanly | **Handled Safely** |

#### Conclusion
**Fix Verified** — Unsafe URL schemes are rejected before rendering, downloading, or persisting to Firestore.
