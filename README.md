# MedStock AI

AI-powered medicine supply intelligence for hospital networks. MedStock AI forecasts stockouts, tracks expiry by batch,
recommends safe hospital-to-hospital redistribution, plans procurement, and explains every recommendation from the
system's own data. **Every transfer and purchase needs a human approval.**

> **Demo environment.** All hospitals, medicines, stock and consumption data are **simulated** and clearly labelled as such.
> Forecasts are decision support only and have **not been clinically validated**.

## Contents

- [Quick start](#quick-start)
- [Demo accounts](#demo-accounts)
- [What is in the app](#what-is-in-the-app)
- [How the AI features work](#how-the-ai-features-work)
- [Business rules enforced by the server](#business-rules-enforced-by-the-server)
- [Architecture](#architecture)
- [Configuration, database and migrations](#configuration-database-and-migrations)
- [Tests](#tests)
- [Honest limitations](#honest-limitations)

## Quick start

Requirements: **Python 3.11 or newer** (developed and tested on 3.14) and **Node.js 20.19+ or 22.12+** (required by Vite 8). Nothing else: the default database is SQLite.

### 1. Backend (FastAPI)

```bash
cd backend
python -m venv .venv
# Windows:        .venv\Scripts\activate
# macOS / Linux:  source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

On first start the API applies the Alembic migrations and generates the simulated data set. It is then available at

- API: <http://127.0.0.1:8000/api>
- Interactive docs (Swagger): <http://127.0.0.1:8000/docs>
- Health check: <http://127.0.0.1:8000/api/health>

To regenerate the simulated data at any time: `python seed.py --reset` (or use *Settings > System status > Reset demo data* as Super Admin).

### 2. Frontend (React + Vite)

```bash
cd frontend
npm install
npm run dev
```

Open <http://localhost:5173>. The dev server proxies `/api` to the backend on port 8000.
`npm run build` type-checks and produces a production build in `frontend/dist`.

## Demo accounts

All demo accounts share the password **`MedStock@2026`** and are shown (click to sign in) on the login page while `DEMO_MODE=true`.

| Role | Account | Can do |
|---|---|---|
| Super Admin | `superadmin@medstock.demo` | Everything: all hospitals, users, system parameters, audit log, reset demo data |
| Hospital Administrator | `admin.<hospital>@medstock.demo` | Manage and approve for **their own hospital** (approve/reject outgoing transfers, approve purchase orders) |
| Inventory Manager | `manager.<hospital>@medstock.demo` | Maintain stock for **their own hospital**, request transfers, dispatch and receive |

Hospital users only see their own hospital's inventory plus the shared supply information they are authorised to see.
`<hospital>` is one of `adyar`, `tambaram`, `ambattur`, `porur`, `sholinganallur`, `poonamallee`, `chengalpattu`
(the exact addresses are listed on the login page).

## What is in the app

The interface is a light, calm enterprise layout: a collapsible sidebar with the 12 sections below, and a compact top bar with the page title, breadcrumb, global search (press `/`), notifications, and the signed-in user with their hospital and a sign-out option. It is responsive down to phone width (the sidebar becomes a drawer).

| Section | What it does |
|---|---|
| **Dashboard** | Six headline numbers, consumption and stock trends, a shortage-prediction chart, hospital comparison, critical alerts, pending transfers and recent activity |
| **Hospitals** | Directory with search and filters, hospital detail with medicine availability, add and edit |
| **Medicine Inventory** | Stock by medicine, batches and movement history. Add stock, update or write off stock, set min/max levels, record dispensing (earliest expiry first), CSV import |
| **Stockout Predictions** | Per medicine and hospital: remaining days, estimated stockout date, risk level, and a *View explanation* panel with the forecast chart, uncertainty range and limitations |
| **Expiry Intelligence** | Expired and expiring batches (7/30/60 days), estimated wastage value, use-first (FEFO) queue |
| **Smart Redistribution** | Source vs destination comparison, safety checks, approve with a confirmation screen, reject, pending approvals and transfer history |
| **Procurement** | Suggested purchase quantities, cost and dates; purchase orders with approve / reject / receive |
| **AI Decision Assistant** | Ask questions in plain language; answers are built only from live system data and show the facts used |
| **Transfer Management** | All transfers by status, and a detail page with an activity timeline |
| **Notifications** | Alerts that resolve themselves when the cause is fixed, plus workflow events |
| **Reports** | Six reports with a preview and CSV download |
| **Settings** | Profile and password, system parameters, users, audit log, system status |

### Hospital Administrator view

A Hospital Administrator gets a simpler interface than the table above: a navy sidebar with nine pages (Dashboard, Medicine
Inventory, Stockout Predictions, Expiry Alerts, Smart Redistribution, Procurement, Transfer Management, Reports, Settings),
blue and teal action buttons, and no decorative motion. Notifications stay available from the bell in the top bar.

- **Dashboard:** four cards (total medicines, critical stock, expiring medicines, pending approvals), two charts (medicines
  running out soonest, and units dispensed per day), then low-stock medicines, expiring medicines, pending transfer
  requests (with Approve / Reject) and recent activities.
- **Transfer Management:** Pending Approvals, Outgoing Transfers and Incoming Transfers. Only outgoing transfers can be
  approved or rejected.
- **Settings:** My Profile, Change Password, Hospital Information and Activity History. No system parameters or users.

The server, not the interface, is what limits an administrator to their own hospital.

### Inventory Manager view

An Inventory Manager (the store keeper) gets the same navy sidebar and button colours with ten pages: Dashboard, Medicine
Inventory, Stockout Predictions, Expiry Intelligence, Smart Redistribution, Procurement, Transfer Management,
Notifications, Reports and Settings.

- **Dashboard:** four cards (total medicines, low stock, expiring, pending requests), a task list, two charts, low-stock
  and expiry alerts, recent stock updates and pending requests.
- **Medicine Inventory:** add stock, record dispensing (earliest expiry first), adjust stock, set minimum and maximum,
  import CSV. The table names the batch that will be used next.
- **Expiry Intelligence:** expired, 30, 60 and 90 day views, with write-off for expired or damaged units.
- **Smart Redistribution:** request a transfer, or hide a suggestion (hiding rejects nothing).
- **Procurement:** request a purchase that follows a system recommendation, track it, and check in approved deliveries.
- **Transfer Management:** incoming, outgoing and pending. The manager sends approved transfers and receives incoming
  ones, recording what arrived and what was damaged.
- **Reports:** Current Stock, Medicine Usage, Expiry Report and Transfer Report. **Settings:** My Profile, Change
  Password and System Information.

The manager cannot approve or reject anything, edit hospital details, view the audit log, manage users or change system
settings; the server refuses these requests.

## How the AI features work

There are no hidden or external AI services. Everything runs locally from the database.

- **Stockout prediction** (`backend/app/ml/forecasting.py`, `services/analysis.py`): four forecasters (moving average, weekday profile, damped trend, ridge regression on scikit-learn) are back-tested on the most recent 14 days and the best one is chosen. The uncertainty range (about 80%) comes from the back-test errors. Stock is then simulated day by day (earliest-expiry-first depletion, incoming orders, expiry losses) to find the stockout date. With less than 28 days of history the system falls back to a simple average and labels it **Fallback estimate** with low confidence.
- **Expiry intelligence**: FEFO ordering, expiry buckets, and a wastage estimate from the projected usage of each batch. Expired stock is never recommended for use or transfer.
- **Smart redistribution**: a source hospital may only give away what it does not need for its own forecast demand, minimum stock and safety stock. Distance (road estimate), travel time and the shelf life left on arrival are checked.
- **Procurement planning**: order-up-to level minus the inventory position (including open purchase orders and pending transfers), reduced by what redistribution can already cover.
- **Decision assistant**: template-based explanations generated from the numbers above. It is not a language model and does not guess.

## Business rules enforced by the server

These live in the backend (`backend/app/services`) and are covered by tests, so the UI cannot bypass them.

- Expired stock is never recommended or transferable.
- A transfer can never exceed the transferable quantity, and the source always keeps its minimum stock.
- No duplicate open transfer or purchase order for the same hospital and medicine (an admin can override a purchase with a written justification).
- Stock never goes negative (database CHECK constraints plus service checks).
- Redistribution lifecycle: `PENDING -> APPROVED -> DISPATCHED -> RECEIVED`, or `REJECTED`. Stock is **reserved** at approval and only **moves** when the source dispatches and the destination receives.
- Procurement never orders stock that a pending redistribution already covers.
- All state changes are written to an audit log. Hospital users cannot read or change other hospitals' inventory.

## Architecture

```
backend/
  app/
    main.py            FastAPI app, startup (migrations + first-run seed), error handlers
    config.py          Environment-driven settings
    database.py        SQLAlchemy engine / session, data-version tracking for cached analysis
    deps.py            Auth and role-based access helpers
    models/            SQLAlchemy models
    schemas/           Pydantic request / response models (validation)
    routes/            REST endpoints (auth, hospitals, inventory, intelligence, operations, admin)
    services/          Business logic: analysis, expiry, redistribution, procurement, transfers, notifications, reports
    ml/forecasting.py  Time-series forecasting and uncertainty
    utils/             Security, geo distance, audit, CSV helpers
  alembic/             Database migrations
  tests/               pytest suite
  seed.py              Simulated data generator (also used on first start)
frontend/
  src/
    pages/             One file per screen
    components/ui/     Design system: buttons, tables, forms, modals, badges, feedback
    layouts/           App shell: collapsible sidebar, top bar
    services/api.ts    Typed API client
    charts/            Shared Recharts styling
```

Stack: React 19, TypeScript, Vite, Tailwind CSS v4, Recharts, Lucide, React Router, Leaflet with OpenStreetMap tiles;
FastAPI, SQLAlchemy 2, Alembic, pandas, NumPy, scikit-learn, PyJWT and bcrypt.

## Configuration, database and migrations

Copy `backend/.env.example` to `backend/.env` to change settings. The important ones:

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./medstock.db` | Database connection string |
| `SECRET_KEY` | development value | JWT signing key: **change it** outside a local demo |
| `CORS_ORIGINS` | `http://localhost:5173,...` | Allowed browser origins |
| `DEMO_MODE` | `true` | Show demo accounts on the login page |
| `AUTO_SEED` | `true` | Create simulated data when the database is empty |
| `RUN_MIGRATIONS_ON_START` | `true` | Apply Alembic migrations on startup |

**PostgreSQL** (optional): `docker compose up -d db`, then set
`DATABASE_URL=postgresql+psycopg://medstock:medstock@localhost:5432/medstock` and `pip install -r requirements-postgres.txt`.
The code avoids dialect-specific features, but **the PostgreSQL path has not been run in this project's test environment**: SQLite is the verified database.

**Migrations** (from `backend/`): `alembic upgrade head` applies them; after changing a model run
`alembic revision --autogenerate -m "describe change"`.

## Tests

```bash
cd backend
pip install -r requirements-dev.txt
pytest
```

The suite covers the forecasting module (including the short-history fallback) and the business rules above.
For the frontend, `npm run build` runs the TypeScript type-check and a production build.

The transfer lifecycle (approve with a confirmation screen, dispatch by the source hospital, receive by the destination, with stock only moving at dispatch and receipt), purchase-order creation, stock updates, reject-with-reason and the unread-notification badge were also exercised by hand through the real UI in a headless browser during development. Those browser checks are not part of the repository's automated test suite.

## Honest limitations

- All data is simulated. Forecast accuracy on real hospital data is unknown and the models are **not clinically validated**.
- Hospital **HFR (Health Facility Registry) IDs and verification are not implemented**: there is no registry integration, so the hospital list shows *Not linked* and *Demo record* instead of inventing identifiers.
- Distances are straight-line estimates with a road factor, not live routing. Map tiles come from OpenStreetMap and need an internet connection.
- Login lockout and the analysis cache are held in memory, so they reset on restart and are per process (run a single worker, or move them to a shared store, for a real deployment).
- **Write-offs have no approval step.** Expired or damaged stock is removed as soon as it is recorded (with a reason and the user's name).
- **Short or damaged transfer receipts are handled in two steps:** the server receives the full quantity, then the interface writes off the damaged or missing units. The transfer record still shows the full quantity, the sending hospital is not notified, and if the second step fails the screen asks for a manual adjustment.
- Rejected purchase requests do not create a notification; the status and reason are shown on the Procurement page.
- Rejecting a *recommendation* on the Smart Redistribution page only hides it for the signed-in user in their browser; rejecting an actual *transfer* is recorded on the server.
- Authentication is demo-grade (JWT in browser storage). Review it before any production use.
