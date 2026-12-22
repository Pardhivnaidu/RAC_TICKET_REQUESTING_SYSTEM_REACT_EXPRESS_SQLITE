# RAC Rail

RAC Rail is a demonstration railway booking app built with React, Express, SQLite, and optional Redis. It includes customer registration and login, train search, six seeded seats per train, booking and waiting lists, simulated UPI payment, cancellations, Side Lower RAC requests, and supervisor tools.

## Requirements

- Node.js 20 or newer
- npm
- Redis is optional; the API uses SQLite when Redis is unavailable

## Setup and run

From the repository root:

```bash
npm run setup
npm run dev:all
```

Open `http://localhost:5173`. The API listens on `http://localhost:5000`. To run processes separately, use `npm run dev` and `npm run backend:dev` in separate terminals. `npm run backend` starts the API without watch mode. `npm run seed` creates the development demo users and ensures base trains and seats exist.

## Configuration

Create `backend/.env` as needed. The server loads environment variables with dotenv.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5000` | API port |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Comma-separated allowed browser origins |
| `JWT_SECRET` | none | Required signing secret; use a long random value |
| `JWT_EXPIRES_IN` | `1d` | Session token lifetime |
| `COOKIE_SECURE` | production enables it | Set `true` behind HTTPS |
| `COOKIE_SAMESITE` | `strict` | Session cookie SameSite setting |
| `DB_PATH` | `./data/rac_booking.sqlite` | SQLite database path, relative to `backend/` |
| `TICKET_FARE` | `200` | Fare assigned to seeded trains |
| `REDIS_HOST` / `REDIS_PORT` | `127.0.0.1` / `6379` | Optional Redis connection |
| `REDIS_CACHE_TTL` | `30` | Cache lifetime in seconds |
| `PAYMENT_TIMEOUT_SECONDS` | `60` | Payment hold timeout |
| `HOLD_SWEEP_INTERVAL_SECONDS` | `5` | Expired hold sweep interval |
| `SEED_CUSTOMER_EMAIL`, `SEED_CUSTOMER_PASSWORD` | local demo values | Development customer account |
| `SEED_SUPERVISOR_EMAIL`, `SEED_SUPERVISOR_PASSWORD` | local demo values | Development supervisor account |

The remaining `SEED_CUSTOMER_NAME` and `SEED_SUPERVISOR_NAME` variables set display names. Demo account seeding is skipped when `NODE_ENV=production`. Do not use the default demo credentials in a deployed environment.

## Demo accounts

After `npm run setup` in development:

| Role | Email | Password |
| --- | --- | --- |
| Customer | `customer@rac.local` | `Customer@123` |
| Supervisor | `supervisor@rac.local` | `Supervisor@123` |

## API overview

All routes except health and authentication require the session cookie. Customer and supervisor endpoints enforce their respective roles.

- `GET /api/health`
- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `GET /api/trains`, `GET /api/trains/:id`, `GET /api/trains/:id/availability`, `GET /api/trains/:id/waiting-list-count`, `GET /api/trains/:id/total-seats`
- `POST /api/bookings`, `GET /api/bookings`, `GET /api/bookings/:id`, `GET /api/bookings/:id/saga`, `POST /api/bookings/:id/cancel`
- `POST /api/payments/upi`
- `GET /api/rac/requests`, `POST /api/rac/requests`, `GET /api/rac/requests/:id`, `POST /api/rac/requests/:id/respond`
- Supervisor management is under `/api/supervisor` for trains, seats, users, bookings, waiting lists, RAC, payments, transactions, audit, and overview.

## Scripts

- `npm run dev` — Vite development server
- `npm run backend:dev` — Express with Node watch mode
- `npm run dev:all` — frontend and backend together
- `npm run build` — production frontend build
- `npm run lint` — ESLint
- `npm test` — backend Node test suite
- `npm run setup` — install root and backend dependencies, then seed development data

## Demo scope and limitations

UPI is simulated: the app validates a PIN-shaped input and records a simulated payment outcome. It does not contact a bank or payment provider. RAC requests currently do not have a separate fee collection or revenue split. Trains have fixed schedules, and bookings are not attached to travel dates, so seat capacity is shared across dates. Updates are loaded when pages are opened; there is no notification delivery or live refresh. Ticket printing/export is not included.

## Deployment checklist

- Serve the frontend and API over HTTPS and set `COOKIE_SECURE=true`.
- Set a unique, high-entropy `JWT_SECRET` and production `CLIENT_ORIGIN` values.
- Keep the SQLite file on persistent storage and back it up; configure Redis if shared caching is needed.
- Set `NODE_ENV=production`; create real operator accounts and never expose demo credentials.
- Replace simulated payment with an approved provider before accepting real funds.

## Data and exclusions

Runtime SQLite files under `backend/data/` and `.env` files are excluded by `.gitignore`. Keep secrets and local database files out of commits.
