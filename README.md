# Go Route — Smart Bus Tracking & Passenger Assistance

**Go Route** is a three-portal transit operations and ticket booking platform built with HTML5, CSS3, Vanilla ES6+ JavaScript, Bootstrap 5, Leaflet.js + OpenStreetMap, Firebase Authentication, Cloud Firestore, Express + Vite, Razorpay Checkout, and Resend email delivery.

> **Security Note:** This repository intentionally excludes all environment files, API keys, service accounts, and Firebase runtime configs via `.gitignore`. Use the provided `.env.example` and `firebase-applet-config.example.json` templates to configure your own environment locally.

---

## Portals & Key Features

### Passenger Portal (`index.html`)
- **Unified Sign-In & Bus Lookup**: Sign in with a Ticket / Booking Reference number, browse active buses, or scan an onboard QR code via the device camera (with manual fallback).
- **Bus Listing Cards with Timings**: Browse buses with **Via** stop, bold departure/arrival times (`+1d` indicator for overnight trips), trip duration, live remaining seat counts by date, fare onwards, service type (`Government` / `Private`), and live trip status badges. Includes **All / Government / Private** filtering and sorting by departure, lowest fare, or shortest trip.
- **Interactive Seat Selection & Atomic Booking**: 32-seat live coach layout with real-time Firestore seat locking (no double bookings), **pink/blue color-coded Woman vs. Men/General booked seats**, up to 4 seats per transaction, and automatic Razorpay refund on simultaneous seat conflicts.
- **Live Bus Tracking & Route Timeline**: Leaflet + OpenStreetMap live map (with built-in fallback view), ordered stop timeline for government buses, and break-stop/ETA progress for private coaches.
- **Extra-Time Requests & Status Tracking**: Submit crew-reviewed boarding delay notices with real-time status history. **Ticket / reference number and bus number are locked (`readonly`) and compulsory** from the passenger's signed-in ticket session.
- **Emergency Reporting**: Submit categorized urgent reports directly to the assigned bus crew (with locked, compulsory ticket/reference number and optional admin email alerting via Resend).
- **Contact Support & Privacy Policy**: Support desk contact form with optional Resend acknowledgement emails and expandable privacy policy documentation.

### Staff Portal (`staff.html`)
- **Role-Based Sign-In**: Email & Password, Google Sign-In, and Forgot / Reset Password link, restricted to authorized active drivers, conductors, and administrators.
- **Live GPS Broadcasting**: Shares real-time vehicle coordinates via the Browser Geolocation API.
- **Operations Inbox**: Review and respond to passenger extra-time requests, handle emergency reports, and verify tickets/bookings.

### Admin Portal (`admin.html`)
- **Fleet & Route Management**: Full CRUD for Buses, Drivers, Conductors, Routes, QR Codes, and conflict-free Staff Assignments.
- **Ticket & Seat Management**: View bookings and update ticket details including passenger info, fare, and **Woman / Reserved Seat** attributes.
- **Support Inbox**: Review incoming passenger contact messages.
- **Security & Account Access**: Admin-only Firestore permissions plus Email/Password, Google Sign-In, and Forgot / Reset Password support.

---

## Integrations

| Integration | Purpose | Where Configured |
| --- | --- | --- |
| **Firebase Authentication** | Email/Password, Google Sign-In, email sign-in links, password reset, and role-based access for Staff & Admin | `firebase-applet-config.json` + Firebase Console |
| **Cloud Firestore** | Persistent real-time database for buses, routes, crew, live GPS, atomic seat locks, ticket bookings, extra-time requests, emergency reports, and contact messages | `firebase-applet-config.json`, `firebase-blueprint.json`, `firestore.rules` |
| **Razorpay Payments** | Server-side order creation (`POST /api/payments/razorpay/order`), HMAC-SHA256 signature verification (`POST /api/payments/razorpay/verify`), and refunds (`POST /api/payments/refund`) | Server-side `.env` (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`) |
| **Resend Email** | Server-templated **Go Route** emails for ticket booking receipts (`POST /api/email/booking-confirmation`), support acknowledgements (`POST /api/email/contact-confirmation`), and urgent admin emergency alerts (`POST /api/email/emergency-alert`) | Server-side `.env` (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_ADMIN_EMAIL`) |
| **Leaflet + OpenStreetMap** | Interactive live bus location maps with offline/fallback rendering | Loaded in `index.html` |
| **Browser Camera & Geolocation** | Onboard QR code scanning for passengers and live GPS updates from staff devices | Browser permissions (`metadata.json`) |
| **Bootstrap 5 + Custom CSS** | Responsive mobile-first layout and page-by-page design-token CSS across all three portals | `style/` & CDN links in `template/` and portal shells |

---

## Environment Setup (No Secrets Committed)

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure `.env`

Copy `.env.example` to `.env` and fill in your credentials locally (`.env` is gitignored):

```bash
cp .env.example .env
```

| Variable | Required | Description |
| --- | --- | --- |
| `VITE_APP_NAME` | No | Display name (`"Go Route"`) |
| `PORT` | No | Express + Vite server port (default `3000`) |
| `RAZORPAY_KEY_ID` | For payments | Razorpay Key ID (`rzp_test_...` or `rzp_live_...`) — server-side only |
| `RAZORPAY_KEY_SECRET` | For payments | Razorpay Key Secret — server-side only, never exposed to client |
| `RESEND_API_KEY` | For email | Resend API key — server-side only |
| `RESEND_FROM_EMAIL` | For email | Sender address (defaults to `Go Route <onboarding@resend.dev>` for testing; use a verified domain in production) |
| `RESEND_ADMIN_EMAIL` | Optional | Admin inbox for contact message copies and emergency report alerts |
| `FLASK_SECRET_KEY` | Optional | Only needed if running the optional Python Flask backend (`app/`) |

### 3. Configure Firebase

Copy `firebase-applet-config.example.json` to `firebase-applet-config.json` and populate your Firebase web app values (`firebase-applet-config.json` is gitignored):

```bash
cp firebase-applet-config.example.json firebase-applet-config.json
```

Deploy Firestore security rules from your Firebase project:

```bash
firebase deploy --only firestore:rules
```

> **Branding Note for Emails & Google Sign-In:**
> - **Firebase Auth emails** (password reset & sign-in links): Set **Public-facing name** to `Go Route` in **Firebase Console → Project Settings → General** and customize templates under **Authentication → Templates**.
> - **Google Sign-In consent screen**: Set **App name** to `Go Route` in **Google Cloud Console → APIs & Services → OAuth consent screen**. To replace the default `*.firebaseapp.com` domain in the popup, connect a verified custom domain in **Firebase Hosting / Auth**.

---

## Running, Building & Linting

```bash
# Development server (Express + Vite on http://localhost:3000)
npm run dev

# Production build
npm run build

# Start production server
npm start

# Lint JavaScript & Firestore security rules
npm run lint
```

### Optional Python Flask + Socket.IO Backend (`app/`)

```bash
pip install -e .
python3 -m app.main
python3 -m unittest discover -s tests -v
```

---

## Backend API Routes (`server.ts`)

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Server health check |
| `GET` | `/api/payments/config` | Public Razorpay readiness & mode (`test` / `live`) |
| `POST` | `/api/payments/razorpay/order` | Create a validated Razorpay order |
| `POST` | `/api/payments/razorpay/verify` | Verify HMAC-SHA256 payment signature & amount |
| `POST` | `/api/payments/refund` | Trigger a Razorpay refund on seat conflict or cancellation |
| `GET` | `/api/email/config` | Public Resend readiness flags (never returns keys or private emails) |
| `POST` | `/api/email/booking-confirmation` | Send templated **Go Route** ticket receipt (rate-limited, deduplicated) |
| `POST` | `/api/email/contact-confirmation` | Send support acknowledgement (+ optional admin alert) |
| `POST` | `/api/email/emergency-alert` | Send urgent alert to server-configured admin email |

---

## Security Practices

- **Zero Secrets in Git**: `.gitignore` blocks `.env*`, `firebase-applet-config.json`, service accounts, certificates, key files, and internal credentials documents.
- **Server-Side Key Isolation**: `RAZORPAY_KEY_SECRET`, `RESEND_API_KEY`, and `RESEND_ADMIN_EMAIL` are read strictly in `server.ts` and never bundled into browser code.
- **Payment Verification**: Razorpay payments are verified server-side with HMAC-SHA256 constant-time signature checks (`crypto.timingSafeEqual`) before locking seats.
- **Email Abuse Protection**: Resend routes use fixed server-side HTML templates with strict escaping, header sanitization, per-IP rate limiting, and duplicate receipt prevention—no open-relay endpoint exists.
- **Database Access Control**: Cloud Firestore Security Rules enforce role-based access control, atomic seat locking, and compulsory ticket/reference numbers on new extra-time requests and emergency reports.
- **Credential Hygiene**: If an API key or secret is ever shared publicly or in chat, rotate it immediately in the provider dashboard (Razorpay, Resend, or Firebase/GCP).

---

## Project Structure

```text
goroute/
├── index.html                           # Passenger portal shell
├── staff.html                           # Staff portal shell
├── admin.html                           # Admin portal shell
├── template/                            # Semantic HTML5 page-by-page templates
│   ├── passenger/                       # 11 passenger pages (lookup, bus-overview, live-location, extra-time, request-status, emergency, book-ticket, contact, feedback, privacy, not-found)
│   ├── staff/                           # 6 staff pages (login, dashboard, extra-time-inbox, emergencies-inbox, verification, profile)
│   └── admin/                           # 11 admin pages (login, dashboard, database, buses, drivers, conductors, routes, qr-codes, assignments, bookings, messages)
├── style/                               # Modular CSS3 split by core & page
│   ├── core/                            # tokens.css, base.css, components.css
│   ├── passenger/                       # layout.css, lookup.css, bus-overview.css, live-location.css, requests-emergency.css, booking.css, feedback-404.css
│   ├── staff/                           # layout.css, dashboard.css, inbox.css
│   └── admin/                           # layout.css, dashboard.css, management.css
├── script/                              # Vanilla ES6+ JavaScript split by core & page
│   ├── main.js                          # SPA/MPA hash router & portal bootstrap
│   ├── core/                            # config.js, firebase.js, store.js, api.js, realtime.js, payments.js, email.js, ai-auto-locate.js, ui.js, icons.js, utils.js, demo-data.js
│   └── pages/
│       ├── login.js                     # Unified Passenger / Staff / Admin sign-in card
│       ├── passenger/                   # 12 page modules + shared.js + index.js
│       ├── staff/                       # 6 page modules + shared.js + index.js
│       └── admin/                       # 11 page modules + shared.js + index.js
├── app/                                 # Optional Python Flask + Socket.IO backend (modularized by portal & feature)
│   ├── __init__.py                      # Application factory (create_app, socketio)
│   ├── config.py                        # Paths, allowed prefixes, Firebase/Flask settings
│   ├── main.py                          # Python entry point
│   ├── models/schemas.py                # Validation & normalization helpers
│   ├── services/                        # auth_service.py, bus_summary_service.py, location_service.py, extra_time_service.py, bus_service.py
│   └── routes/
│       ├── __init__.py                  # Registers pages_bp, api_bp & Socket.IO handlers
│       ├── sockets.py                   # Socket.IO room join/leave events
│       ├── pages/                       # __init__.py, passenger_pages.py, staff_pages.py, admin_pages.py, assets.py
│       └── api/                         # __init__.py, health.py, buses.py, locations.py, extra_time.py
├── tests/                               # Python route & schema unit tests
├── server.ts                            # Express + Vite server (Razorpay, Resend & AI proxy APIs)
├── package.json                         # Dependencies & npm scripts
├── vite.config.js                       # Vite MPA build configuration
├── eslint.config.mjs                    # ESLint configuration (script/**/*.js & firestore.rules)
├── .gitignore                           # Excludes secrets, configs & build outputs
├── .env.example                         # Blank environment variable template
├── firebase-applet-config.example.json  # Blank Firebase config template
├── firebase-blueprint.json              # Firestore collection schemas
├── firestore.rules                      # Cloud Firestore security rules
├── firestore.rules.test.js              # Security rules test suite
├── security_spec.md                     # Firestore security specification
└── public/                              # Static public assets
```
