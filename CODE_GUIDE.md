# Go Route — Complete Updated Project & File Reference Guide

> **Developer:** Santhosh J  
> **Reference Base:** Updated from the earlier 6-page *GoRoute Project Reference Guide* PDF to include **every change added after that PDF**, organized strictly into **Frontend**, **Backend**, and **Others**, with dedicated headings for **Security Used** and **Other Technologies & Features Used**.  
> **Privacy Note:** This guide contains **zero API keys, secrets, or credentials**.

---

## 1. What Changed After the Earlier PDF

Compared with the earlier PDF (58 files using `css/`, `js/`, and 934-line `firestore.rules`), the project has been refactored and expanded to **145+ documented source/config files** (1,066-line `firestore.rules` and 2,587-line `server.ts`):

| Area | Earlier PDF | Current Project (Updated) |
| --- | --- | --- |
| **Folder Structure** | Flat `css/` (6 files) and `js/` (17 files) | Modular `template/` (28 HTML), `style/` (16 CSS), `script/` (52 JS) |
| **Ticket Cancellation** | Not documented | Shared time-based refund policy (100% / 75% / 50% / 25% / 0%) on post-booking receipt & Admin Bookings |
| **Walk-In / Non-Booking Buses** | Booking buses only | Added `Booking` vs. `Walk-In` modes, `District` / `Inter-District` / `Inter-State` scopes, corridor search & live crowd status |
| **Passenger Header / Footer** | `My Tickets`, `Feedback`, `Contact` in header | Removed `My Tickets` from header/overview; moved `Feedback` & `Contact` into footer with `Developed by Santhosh J` |
| **Staff Scoping** | General staff views + Issue Ticket form | Scoped strictly to assigned bus type/number; `Live Crowd & Seat Availability` only for Walk-In buses; manual `Issue Ticket` removed |
| **Admin Route Stops Editor** | Basic stop list | Reusable intermediate stops editor (Start first, End last, add stops in between with km & ETA) + quick stop pin button on bus rows |
| **Admin-Only AI Route Tools** | Not present | Added **AI Check Route & Distance** (`/api/ai/check-route`) and **AI Rearrange & Distance** (`/api/ai/rearrange-route`) saved in admin-only Firestore `/routeAudits/{auditId}` |
| **Python Flask Backend** | 14 legacy files | Modularized to **27 files** in `app/` + `requirements.txt` + `pyproject.toml` + `tests/test_routes.py`, mirroring all 4 AI endpoints |
| **Cyber-Deception Security** | Basic 404 path blocks | Added honeypot canary traps, scanner UA blocking, exploit signature checks, progressive tarpit delays, and cooldown locks in both `server.ts` and `app/security/deception.py` |
| **Code Readability** | Dense helpers in places | Added plain-English guide comments across all 28 HTML templates, 16 CSS files, and `store.js`; simplified nested conditions in `ai_route_service.py`, `cancellation.js`, `routes.js`, `buses.js`, and `bookings.js` |

---

## 2. Navigation Bars & Sign-In UX (Updated)

### Passenger Portal (`index.html` / `#/`)
- **Top Sticky Header (`.p-header`)**: Brand lockup on the left (`Go Route`) and primary links (`Find Bus`, `Book Ticket`, `Privacy`). `My Tickets` is removed from the header; `Manage / Cancel Ticket` appears only inside the post-booking receipt card after a passenger books a ticket.
- **Footer (`.p-footer`)**: Shows `Developed by Santhosh J` alongside `Feedback` (`#/feedback`) and `Contact` (`#/contact`).
- **Bus-Only Bottom Bar (`.p-bnav`)**: Appears only on active bus views (`#/bus/:busNumber/*`) with quick links for Overview, Location, Extra Time, Status, and Emergency.
- **Unified Role Sign-In Card (`script/pages/login.js`)**: Tabs for **Passenger** (ticket/booking lookup, bus number search, QR scan), **Staff** (email/password, reset, Google Sign-In), and **Admin** (email/password, reset, Google Sign-In).

### Staff Portal (`staff.html` / `#/staff`)
- **Top Navy Header (`.s-header`)**: Dashboard, Extra-Time inbox, Emergencies inbox, Verification, Profile, Passenger View, and Sign Out — all filtered strictly to the staff member's assigned bus type and number.
- **Walk-In Only Crowd Controls**: `Live Crowd & Seat Availability` appears only when assigned to a `Walk-In` bus (hidden on `Booking` buses).

### Admin Portal (`admin.html` / `#/admin`)
- **Sidebar & Topbar (`.a-sidebar` + `.a-topbar`)**: Dashboard, Database, Buses, Drivers, Conductors, Routes, QR Codes, Assignments, Bookings, and Contact Messages.

---

## 3. Frontend Files (101 files)

### 3.1 Portal Entry Shells & Icons (5 files)
| File | Purpose |
| --- | --- |
| `index.html` | Main Passenger Portal entry shell (SEO tags, Bootstrap 5, Leaflet, CSS imports, header/footer, script loader). |
| `staff.html` | Staff Portal entry shell (operations login and dashboard container). |
| `admin.html` | Admin Portal entry shell (fleet administration login and dashboard container). |
| `favicon.ico` | Root browser tab icon for Go Route. |
| `public/favicon.ico` | Static public copy of the favicon bundled into `dist/`. |

### 3.2 Semantic HTML Page Templates (`template/` — 28 files)
Every template now starts with a plain-English `<!-- Go Route Page Guide: ... -->` comment.

- **Passenger (`template/passenger/` — 11 files):** `lookup.html`, `bus-overview.html`, `live-location.html`, `book-ticket.html`, `extra-time.html`, `request-status.html`, `emergency.html`, `feedback.html`, `contact.html`, `privacy.html`, `not-found.html`.
- **Staff (`template/staff/` — 6 files):** `login.html`, `dashboard.html`, `extra-time-inbox.html`, `emergencies-inbox.html`, `verification.html`, `profile.html`.
- **Admin (`template/admin/` — 11 files):** `login.html`, `dashboard.html`, `database.html`, `buses.html`, `drivers.html`, `conductors.html`, `routes.html`, `qr-codes.html`, `assignments.html`, `bookings.html`, `messages.html`.

### 3.3 Modular CSS3 Stylesheets (`style/` — 16 files)
Every stylesheet now starts with a plain-English `/* Simple guide: ... */` comment.

- **Core (`style/core/` — 3 files):** `tokens.css` (colors, fonts, spacing, shadows), `base.css` (resets, typography, accessibility), `components.css` (buttons, cards, badges, inputs, tables, modals, toasts).
- **Passenger (`style/passenger/` — 7 files):** `layout.css`, `lookup.css`, `bus-overview.css`, `live-location.css`, `requests-emergency.css`, `booking.css`, `feedback-404.css`.
- **Staff (`style/staff/` — 3 files):** `layout.css`, `dashboard.css`, `inbox.css`.
- **Admin (`style/admin/` — 3 files):** `layout.css`, `dashboard.css`, `management.css` (toolbars, ordered stop editor rows, QR cards).

### 3.4 JavaScript Modules (`script/` — 52 files)
- **Bootstrap & Shared Login (2 files):**
  - `script/main.js` — App startup, hash router, auth restoration, offline banner, live notifications.
  - `script/pages/login.js` — Unified Passenger / Staff / Admin sign-in card.
- **Core Modules (`script/core/` — 14 files):**
  - `config.js` — Global app constants and storage keys.
  - `firebase.js` — Firebase Auth & Cloud Firestore initialization (with named `firestoreDatabaseId`).
  - `store.js` — In-memory state store; strips admin-only `routeAudits` before writing to `localStorage`.
  - `api.js` — Full Firestore CRUD, atomic seat booking, cancellation/refund updates, and admin-only AI route check/rearrange helpers.
  - `realtime.js` — Live `onSnapshot` listeners for GPS, seat locks, staff queues, and admin data.
  - `transit.js` — Booking vs. Walk-In helpers, service scopes, occupancy levels, and corridor search.
  - `cancellation.js` — Shared time-based refund policy tiers and refund calculation helpers.
  - `payments.js` — Client Razorpay Checkout integration (order creation, signature check, refund calls).
  - `email.js` — Client helper for server-side Resend transactional emails.
  - `ai-auto-locate.js` — Client helper for `/api/ai/auto-locate` (30s cache when staff GPS is off).
  - `ui.js` — Reusable modals, confirm dialogs, loading buttons, toasts, QR SVG, and Leaflet map fallback.
  - `icons.js` — Clean inline SVG icon library (no emojis).
  - `utils.js` — `escapeHtml()`, `isSafeImageUrl()`, date/time formatters, bus/ticket normalizers.
  - `demo-data.js` — Initial sample/offline dataset.
- **Passenger Page Controllers (`script/pages/passenger/` — 15 files):** `index.js`, `shared.js`, `lookup.js`, `corridor.js`, `bus-overview.js`, `live-location.js`, `book-ticket.js`, `my-tickets.js`, `extra-time.js`, `request-status.js`, `emergency.js`, `feedback.js`, `contact.js`, `privacy.js`, `not-found.js`.
- **Staff Page Controllers (`script/pages/staff/` — 8 files):** `index.js`, `shared.js`, `login.js`, `dashboard.js`, `extra-time-inbox.js`, `emergencies-inbox.js`, `verification.js`, `profile.js`.
- **Admin Page Controllers (`script/pages/admin/` — 13 files):** `index.js`, `shared.js`, `login.js`, `dashboard.js`, `database.js`, `buses.js`, `drivers.js`, `conductors.js`, `routes.js`, `qr-codes.js`, `assignments.js`, `bookings.js`, `messages.js`.

---

## 4. Backend Files (31 files)

### 4.1 Primary Node.js + Express Server (1 file — Active in AI Studio)
| File | Purpose |
| --- | --- |
| `server.ts` (2,587 lines) | Express 5 server (port 3000) serving Vite dev middleware / `dist/` static build, Razorpay order/verify/capture/refund APIs, Resend email APIs, **Gemini AI APIs** (`/api/ai/status`, `/api/ai/auto-locate`, `/api/ai/check-route`, `/api/ai/rearrange-route`), rate limiting, and cyber-deception defense. |

### 4.2 Optional Python Flask + Socket.IO Backend (`app/` — 27 files + 3 config/test files)
Ready for self-hosting outside AI Studio (`pip install -r requirements.txt` → `python3 -m app.main`).

- **App Core (3 files):** `app/__init__.py` (Flask factory), `app/main.py` (entry point), `app/config.py` (env & Firebase config loader).
- **Models (2 files):** `app/models/__init__.py`, `app/models/schemas.py` (bus number regex, coordinate validation, contact masking).
- **Security (2 files):** `app/security/__init__.py`, `app/security/deception.py` (honeypot traps, exploit/scanner blocks, adaptive cooldown locks).
- **Services (7 files):** `app/services/__init__.py` (lazy PEP 562 exports so tests run without Flask), `auth_service.py`, `bus_service.py`, `bus_summary_service.py`, `extra_time_service.py`, `location_service.py`, **`ai_route_service.py`** (simplified plain-Python Gemini helpers for status, auto-locate, route check, and route rearrange).
- **HTTP & Socket Routes (13 files):**
  - `app/routes/__init__.py`, `app/routes/sockets.py`
  - API (`app/routes/api/`): `__init__.py`, `health.py`, `buses.py`, `locations.py`, `extra_time.py`, **`ai.py`**
  - Pages (`app/routes/pages/`): `__init__.py`, `passenger_pages.py`, `staff_pages.py`, `admin_pages.py`, `assets.py`
- **Python Packaging & Tests (3 files):** `requirements.txt` (includes `google-genai`), `pyproject.toml`, `tests/test_routes.py` (16 unit tests covering schemas, cyber-deception, Flask routes, and AI route rearrangement invariants).

---

## 5. Others — Config, Database Rules, Tooling & Docs

### 5.1 Build, Tooling & Manifests (8 files)
| File | Purpose |
| --- | --- |
| `vite.config.js` | Vite 8 bundler config (port 3000, multi-page inputs: `index.html`, `staff.html`, `admin.html`, outputs `dist/`). |
| `package.json` | npm scripts (`dev`, `build`, `start`, `preview`, `lint`) and dependencies. |
| `bun.lock` | Locked dependency tree for deterministic installs. |
| `eslint.config.mjs` | ESLint 10 flat config checking JS code and Firestore security rules (`@firebase/eslint-plugin-security-rules`). |
| `metadata.json` | App manifest declaring name, permissions (camera, geolocation), and `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API`. |
| `.env.example` | Blank template listing required server env vars (`PORT`, `RAZORPAY_*`, `RESEND_*`, `GEMINI_API_KEY`). |
| `firebase-applet-config.example.json` | Safe blank template for Firebase SDK configuration. |
| `.gitignore` | Keeps secrets (`.env*`, `firebase-applet-config.json`), `dist/`, `node_modules/`, Python caches, and `.aistudio/` out of Git. |

### 5.2 Database Schema, Security Rules & Audits (4 files)
| File | Purpose |
| --- | --- |
| `firestore.rules` (1,066 lines) | Strict Firestore security rules covering role-based access, schema validation, atomic seat locks, server timestamps, and **admin-only `/routeAudits/{auditId}`**. |
| `firebase-blueprint.json` | JSON Schema definitions for every Firestore collection, including `RouteAudit`. |
| `firestore.rules.test.js` | Adversarial security rule test cases verifying denied unauthorized access. |
| `security_spec.md` | Security invariants, role isolation, and PII masking documentation. |

### 5.3 Documentation (3 files)
| File | Purpose |
| --- | --- |
| `README.md` | Setup instructions, API routes table, integrations, and run commands. |
| `CODE_GUIDE.md` | This complete updated plain-English project & file guide. |
| `walkthrough.md` | Verification log of resolved security findings and safeguards. |

### 5.4 Local / Gitignored Runtime Files (Excluded from GitHub)
- `.env` — Server-side secrets (never committed, blocked over HTTP).
- `firebase-applet-config.json` — Provisioned Firebase web identifiers (gitignored, blocked from HTTP download).
- `public/assets/aistudio/` — Uploaded reference attachments (such as the earlier PDF guide).
- `.aistudio/` — Internal workspace artifacts.

---

## 6. Security Measures Used

| Layer | Security Control |
| --- | --- |
| **Database Access Control (`firestore.rules`)** | Strict `hasAll`/`hasOnly` field validation, type/length bounds, server timestamps (`request.time`), bootstrapped & dynamic Admin checks, active Staff roster verification, and **admin-only `/routeAudits/{auditId}`** (passengers and staff cannot read or list AI route audits). |
| **Browser Privacy & Local Cache** | `sanitizeStateForLocalStorage()` in `script/core/store.js` strips sensitive/admin collections (including `routeAudits`) before saving to `localStorage`. |
| **Role-Based Staff Scoping** | Staff dashboard, Verification list, Extra-Time inbox, and Emergencies inbox show **only** records for the signed-in staff member's assigned bus type and bus number. |
| **API Key & Secret Isolation** | `GEMINI_API_KEY`, `RAZORPAY_KEY_SECRET`, and `RESEND_API_KEY` stay strictly on the server (`server.ts` / Flask `os.environ`) and are never bundled into browser JS. |
| **Payment & Refund Integrity** | Razorpay signatures verified with constant-time HMAC-SHA256 (`crypto.timingSafeEqual`); `/api/payments/refund` requires a short-lived, single-use signed `refundToken`; atomic Firestore `runTransaction` seat locks prevent double-booking. |
| **Cyber-Deception Active Defense** | Both `server.ts` and `app/security/deception.py` deploy honeypot decoy traps (`/wp-login.php`, `/actuator/env`, `/.aws/credentials`, `/backup.sql`), exploit/traversal signature blocks (`../`, `<script`, `UNION SELECT`, JNDI), scanner User-Agent blocks (`sqlmap`, `nikto`, `gobuster`, `nuclei`, `nmap`), progressive tarpit delays, and automatic `429` cooldown locks. |
| **Form & Email Protection** | IP + per-recipient rate limiting, deduplication, and hidden bot-trap fields (`website` / `_hp_trap`) on contact forms protect Resend quotas and prevent spam. |
| **XSS & Safe URL Rendering** | `escapeHtml()` escapes user/database text before DOM insertion; `isSafeImageUrl()` validates QR/avatar image URL schemes; blocked `/admin`, `/admin.html`, `.env`, and config paths return `404`. |
| **Automated Security Checks** | ESLint checks JavaScript plus Firestore security rules via `@firebase/eslint-plugin-security-rules`; Python `tests/test_routes.py` validates schemas, deception traps, and AI route invariants. |

---

## 7. Other Technologies, Integrations & Features Used

### Frontend UI & Design System
- **HTML5**, **CSS3 Design Tokens**, **Bootstrap 5.3**, **Vanilla ES6+ JavaScript** (zero React/Vue overhead), **Inter & IBM Plex Mono** fonts, and custom inline SVG icons.

### Mapping & Live Location
- **Leaflet 1.9.4 + OpenStreetMap** live bus map with automatic inline SVG corridor fallback.
- **Browser Geolocation API** for live crew GPS broadcasting and **Camera QR Scanner** for passenger lookup.

### Payments
- **Razorpay Checkout** (`checkout.js` + server-side order creation, auto-capture, signature verification, and automatic/manual refunds).

### Transactional Email
- **Resend** server-templated emails for booking confirmations, cancellation/refund receipts, welcome emails, feedback thank-you notes, contact acknowledgements, and urgent admin emergency alerts.

### AI Agents (Gemini via `@google/genai` & `google-genai`)
- **Model:** `gemini-helium` called server-side via Interactions API (`store: false`).
- **AI Auto-Locate (`/api/ai/auto-locate`):** Estimates bus position along its corridor when staff GPS is offline (30s client cache, 180s server cache).
- **AI Route & Distance Checker (`/api/ai/check-route`):** Admin-only check verifying corridor, stop sequence, and road distance accuracy.
- **AI Route Rearranger (`/api/ai/rearrange-route`):** Admin-only optimizer sorting stops in true driving order with strictly non-decreasing cumulative road distances and ETAs (with before/after preview modal and bulk rearrange).

### Database & Authentication
- **Firebase Authentication** (Email/Password, Password Reset, Email Sign-In Link, Google Sign-In).
- **Cloud Firestore** (`ai-studio-goroute-2bbd831f-68c4-4c64-9cff-6fb6628f446b`) with real-time `onSnapshot` listeners and atomic transactions.

### Build, Runtime, Tooling & Testing
- **Node.js + Express 5 + TypeScript (`tsx`) + Vite 8** (primary runtime).
- **Python 3.10+ + Flask + Flask-SocketIO + `firebase-admin` + `google-genai`** (optional self-hosted backend).
- **ESLint 10**, **`@firebase/eslint-plugin-security-rules`**, **Python `unittest`**, and **Bun lockfile (`bun.lock`)**.
