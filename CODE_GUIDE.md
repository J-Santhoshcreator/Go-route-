# Go Route — Simple Code Guide

This guide explains how every folder and file in **Go Route** works in plain English, without changing your project structure.

---

## 1. The 3 Portal HTML Pages (Root Folder)
| File | What it does |
| --- | --- |
| `index.html` | **Passenger Portal** — the home page where passengers look up buses, book seats, track live location, and view Feedback / Contact in the footer. |
| `staff.html` | **Staff Portal** — login and dashboard shell for drivers and conductors. |
| `admin.html` | **Admin Portal** — login and management shell for administrators. |

Each HTML page loads the CSS files, shows a simple layout, and loads `/script/main.js` at the bottom to run the interactive pages.

### `template/`
Contains the semantic HTML layouts for each individual page, split cleanly into:
- `template/passenger/` — lookup, bus overview, live location, booking, extra time, emergency, contact, feedback, privacy.
- `template/staff/` — login, dashboard, verification, extra-time inbox, emergencies inbox, profile.
- `template/admin/` — login, dashboard, database, buses, drivers, conductors, routes, QR codes, assignments, bookings, messages.

---

## 2. CSS Design Files (`style/`)
| Folder | What it styles |
| --- | --- |
| `style/core/tokens.css` | Shared colors, font sizes, spacing, rounded corners, and shadows. Change a color here to update the whole app. |
| `style/core/base.css` | General page resets and clean typography defaults. |
| `style/core/components.css` | Reusable buttons, cards, badges, inputs, tables, modals, and toasts. |
| `style/passenger/` | Styles only for Passenger screens (bus cards, seat layout, live map, footer). |
| `style/staff/` | Styles only for Staff dashboard and inbox pages. |
| `style/admin/` | Styles only for Admin layout, toolbars, route stop editor rows, and QR cards. |

---

## 3. Frontend JavaScript (`script/`)
### Entry & Shared Helpers
| File | What it does |
| --- | --- |
| `script/main.js` | Starts the app, reads the URL hash (`#/book`, `#/live`, etc.), and loads the right portal page. |
| `script/core/firebase.js` | Connects the browser to Firebase Authentication and Cloud Firestore. |
| `script/core/store.js` | Keeps the app's in-memory state (and safely strips admin-only `routeAudits` before saving cache to `localStorage`). |
| `script/core/api.js` | All database read/write helpers for buses, routes, bookings, cancellations, staff requests, and admin-only AI route audits/rearrangements. |
| `script/core/transit.js` | Simple helpers for Booking vs. Walk-In buses, District/Inter-District/Inter-State scope, and stop matching. |
| `script/core/cancellation.js` | Time-based ticket refund rules and refund amount calculator shared by Passenger and Admin. |
| `script/core/ui.js` | Reusable popup modals, confirmation dialogs, loading buttons, and toast messages. |
| `script/core/icons.js` | Clean inline SVG icons used throughout the app. |
| `script/core/utils.js` | Formatting dates/times, escaping HTML safely, and normalizing bus numbers. |
| `script/core/payments.js` | Calls the server to create/verify Razorpay orders and refunds. |
| `script/core/email.js` | Calls the server to send confirmation and cancellation emails. |
| `script/core/ai-auto-locate.js` | Calls the server when staff GPS is offline to estimate bus position. |

### Portal Page Scripts (`script/pages/`)
- `script/pages/passenger/` — One file per passenger screen.
- `script/pages/staff/` — One file per staff screen. Staff views are filtered strictly to the signed-in crew member's assigned bus (and crowd status only appears for Walk-In buses).
- `script/pages/admin/` — One file per admin screen:
  - `routes.js` — Add/edit routes, manage stops between Start & Destination, **AI Check**, and **AI Rearrange & Distance**.
  - `buses.js` — Add/edit buses, assign crew/route, edit intermediate stops, and run AI route checks/rearrangements.

---

## 4. Backend Servers
### Primary Server (Used by AI Studio Live Preview): `server.ts`
Runs on Node.js + Express (`npm run dev` / `npm start`). It keeps secret keys (`GEMINI_API_KEY`, `RAZORPAY_KEY_SECRET`, `RESEND_API_KEY`) safe on the server and provides `/api/*` endpoints for payments, emails, and Gemini AI features (`/api/ai/status`, `/api/ai/auto-locate`, `/api/ai/check-route`, `/api/ai/rearrange-route`).

### Optional Python Flask Backend (`app/` + `tests/`)
Mirrors the backend for self-hosting with Python (`python3 -m app.main`):
| File | What it does |
| --- | --- |
| `app/main.py` | Starts the Python Flask + Socket.IO server. |
| `app/config.py` | Reads `.env` and `firebase-applet-config.json` settings. |
| `app/models/schemas.py` | Simple validation helpers (bus number, coordinates, masking phone numbers). |
| `app/services/auth_service.py` | Verifies Firebase login tokens and user roles. |
| `app/services/ai_route_service.py` | Simple Python Gemini helpers for AI bus location, AI route checking, and AI stop/distance rearranging. |
| `app/routes/api/ai.py` | Exposes `/api/ai/status`, `/api/ai/auto-locate`, `/api/ai/check-route`, and `/api/ai/rearrange-route` in Flask. |
| `app/security/deception.py` | Blocks automated vulnerability scanners and honeypot probes. |
| `tests/test_routes.py` | Automated unit tests (`python3 -m unittest discover -s tests -v`). |

---

## 5. Firebase Security Files
| File | What it does |
| --- | --- |
| `firebase-blueprint.json` | Describes every Firestore collection and its fields. |
| `firestore.rules` | Enforces who can read/write each collection (for example, `routeAudits` is strictly **admin-only** and hidden from passengers). |
| `firebase-applet-config.json` | Public Firebase project identifiers used to connect to Firestore. |

---

## 6. How to Run Common Checks
```bash
# Start the live Node.js + Vite server
npm run dev

# Build the frontend and check code quality
npm run build
npm run lint

# Run Python unit tests (for the optional Flask backend)
python3 -m unittest discover -s tests -v
```
