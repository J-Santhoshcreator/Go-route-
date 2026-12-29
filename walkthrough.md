# Security Summary

**Reviewed Files**: 7 (`server.ts`, `js/payments.js`, `js/utils.js`, `js/pages/admin.js`, `js/pages/passenger.js`, `js/pages/login.js`, `firestore.rules`)
**Dependencies Checked**: 395 packages via `bun audit` (0 vulnerabilities found)
**Issues Resolved**: 3

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unprotected Refund Endpoint | `server.ts`, `js/payments.js` | 484–525 | `POST /api/payments/refund` accepted any `paymentId` without verifying that the caller owned the payment. | High | Fixed | `/api/payments/razorpay/verify` now issues a short-lived, single-use signed `refundToken` bound to that exact `paymentId`; `/api/payments/refund` rejects missing, expired, forged, or reused tokens with `403`. |
| Payment Verification Fail-Open | `server.ts` | 446–464 | `POST /api/payments/razorpay/verify` returned `verified: true` even when Razorpay's upstream payment lookup returned a non-OK response. | Medium | Fixed | Verification now fails closed (`502`) when the upstream lookup fails and strictly requires status `captured` or `authorized` plus a matching order ID. |
| Unvalidated QR Image URL Scheme | `js/pages/admin.js`, `js/utils.js` | 1659–1725 | QR photo URLs entered in the Admin portal were previewed and saved without verifying the URL scheme. | Medium | Fixed | Added `isSafeImageUrl()` allowing only `https://`, `http://`, and base64 raster image data URLs (`png`, `jpeg`, `webp`, `gif`) before previewing or saving. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server.ts` | Gemini, Resend, and Razorpay secrets are read strictly from server-side environment variables and never exposed to the browser. |
| Sensitive File Blocking | `server.ts` | Direct access to `/admin`, `/admin.html`, `.env`, `firebase-applet-config.json`, `firestore.rules`, and `server.ts` returns `404`. |
| Email Delivery | `server.ts` | All email routes apply IP rate limiting, header newline stripping, strict email format checks, and HTML escaping. |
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

### Payment Verification Fail-Open

#### Summary
| Field | Value |
|---|---|
| Issue Type | Incomplete Payment Confirmation |
| Impact | Medium |
| Affected File | `server.ts` (`/api/payments/razorpay/verify`) |
| Test Scenario | Upstream Razorpay payment status lookup fails with a non-OK HTTP status or returns an uncaptured status. |

#### How It Was Fixed
Removed the conditional `if (payRes.ok)` bypass so any non-OK response returns `502`, and enforced that `payData.status` must explicitly be `'captured'` or `'authorized'`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `/api/payments/razorpay/verify` fetches the payment status from Razorpay | Returns non-OK or non-captured status |
| 2 | Handler checks `if (!payRes.ok)` and `if (!payData.status \|\| !['captured', 'authorized'].includes(payData.status))` | Rejects with `502` or `400` |
| 3 | No `verified: true` or `refundToken` is issued | **Handled Safely** |

#### Conclusion
**Fix Verified** — Payments are only marked verified when confirmed by Razorpay as captured or authorized.

### Unvalidated QR Image URL Scheme

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe URL Scheme Handling |
| Impact | Medium |
| Affected File | `js/pages/admin.js`, `js/utils.js` |
| Test Scenario | Entering `javascript:alert(1)` or `data:text/html,<script>alert(1)</script>` in the QR photo URL input. |

#### How It Was Fixed
Added `isSafeImageUrl()` in `js/utils.js` and enforced it on both live preview rendering and form save in `js/pages/admin.js`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Admin enters `javascript:alert(1)` in `#qr-photo-url` | Input reaches `updatePreview` / save handler |
| 2 | `isSafeImageUrl(val)` rejects non-`http(s):` and non-raster `data:image/*` URLs | Returns `false` |
| 3 | Preview falls back to generated SVG QR and save throws validation error | **Handled Safely** |

#### Conclusion
**Fix Verified** — Unsafe URL schemes are rejected before rendering or persisting to Firestore.
