# RAC TICKET REQUESTING SYSTEM

## Complete Project Revision Guide

RAC Rail is a railway reservation demo built with React, Express, SQLite, and optional Redis. Customers can search trains, book a seat or join a waiting list, make a simulated UPI payment, cancel bookings, and make or respond to Side Lower RAC requests. Supervisors can monitor and manage trains, seats, users, bookings, RAC requests, payments, and transaction sagas.

This README is both the local setup guide and a revision sheet for explaining the project.

## 1. Technology and architecture

| Layer | Technology | Responsibility |
| --- | --- | --- |
| Frontend | React 19, Vite, React Router, Bootstrap | Pages, forms, navigation, and API calls |
| API | Node.js, Express | Authentication, validation, role checks, and business operations |
| Persistent database | SQLite with `better-sqlite3` | Users, trains, seats, bookings, payments, RAC data, and audit history |
| Optional cache | Redis | Faster reads for train search and availability |
| Authentication | JWT in an HTTP-only cookie | Session authentication for browser requests |

```mermaid
flowchart LR
  Customer[Customer browser] --> React[React + Vite]
  Supervisor[Supervisor browser] --> React
  React -->|HTTP API + cookie| Express[Express API]
  Express --> Auth[Authentication, validation, role checks]
  Auth --> Services[Booking, payment, RAC, supervisor services]
  Services --> SQLite[(SQLite: persistent source of truth)]
  Services -. train read cache .-> Redis[(Optional Redis)]
  Services -. cache miss or Redis unavailable .-> SQLite
```

SQLite is the source of truth. Redis only speeds up selected train reads. Booking decisions and writes are checked against SQLite inside transactions, even when Redis is enabled.

## 2. Run everything locally

### Requirements

- Node.js 20 or newer and npm
- Redis is optional
- Docker Desktop is only needed if you want to run Redis in a container

### First-time setup (Windows PowerShell)

Open PowerShell in the repository folder:

```powershell
cd C:\path\to\RAC_TICKET_REQUESTING_SYSTEM_REACT_EXPRESS_SQLITE
npm run setup
```

`npm run setup` installs the root and backend dependencies and seeds the development database and demo accounts. A local SQLite database is created automatically at `backend/data/rac_booking.sqlite`; no separate database server is required.

The backend reads `backend/.env` if present. The project includes `backend/.env.example`. If you need a local environment file, copy the example only when you do not already have your own:

```powershell
if (!(Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
```

For local development, the example values are sufficient. Before deployment, replace `JWT_SECRET` with a long random secret. `.env` files and SQLite database files are ignored by Git.

### Optional: start Redis locally

Redis is not required to run the application. To run it with Docker Desktop, open another PowerShell window and start a Redis container:

```powershell
docker run --name rac-redis -p 6379:6379 -d redis
```

If that container already exists and is stopped, start it with:

```powershell
docker start rac-redis
```

The backend defaults to Redis at `127.0.0.1:6379`. Start or restart the backend after Redis is available. If Redis cannot connect, the backend logs that it is using the SQLite fallback; the app remains usable.

### Start frontend and backend

From the repository root:

```powershell
npm run dev:all
```

Open **http://localhost:5173**. The Express API runs at **http://localhost:5000**. Check **http://localhost:5000/api/health** for the API health response.

To run each process in its own terminal instead:

```powershell
# Terminal 1: frontend
npm run dev
```

```powershell
# Terminal 2: backend
npm run backend:dev
```

The backend initializes the SQLite schema and base trains/seats on startup. Development demo users are added by `npm run setup` or `npm run seed`.

### Stop services

Press `Ctrl+C` in the terminal running `npm run dev:all` (or in each separate terminal). To stop the optional Redis container:

```powershell
docker stop rac-redis
```

## 3. Demo accounts

After development seeding, log in with:

| Role | Email | Password |
| --- | --- | --- |
| Customer | `customer@rac.local` | `Customer@123` |
| Supervisor | `supervisor@rac.local` | `Supervisor@123` |

These are development-only credentials. The seed script does not create the defaults when `NODE_ENV=production`.

## 4. Roles and what each role can do

### Customer

- Register and log in.
- Search trains by route or train number and view seat availability.
- Book an available seat or join the waiting list when no seat is available.
- Complete the simulated UPI step for a held seat.
- View their own bookings and cancel an active booking.
- Send a RAC request while waitlisted, when an eligible confirmed Side Lower passenger exists.
- View RAC requests they sent or received; only the targeted passenger can accept or reject a pending request.

### Supervisor

- View the dashboard counts and booking/saga status summaries.
- Create and edit trains, change sales status and capacity, and edit seats.
- Review users and suspend or reactivate accounts.
- Inspect bookings and perform supervisor cancellations.
- Monitor waiting lists, RAC requests, and active RAC pairs; resolve requests and end pairs.
- Review payments, transactions, and audit history; run transaction recovery tools.

Role checks are enforced by backend middleware. Hiding a page in the frontend is not the security boundary; the API also checks the authenticated user’s role.

## 5. Main customer journeys

### Booking and payment

```mermaid
flowchart TD
  A[Search trains] --> B[Open train availability]
  B --> C{Seat available?}
  C -->|Yes| D[Create booking and temporary seat hold]
  D --> E[Enter demo UPI PIN]
  E --> F{Simulated payment succeeds?}
  F -->|Yes| G[Booking becomes CONFIRMED]
  F -->|No or hold expires| H[Payment fails and hold is released]
  C -->|No| I[Create WAITLISTED booking]
  H --> J[Next eligible waiting passenger may be promoted]
```

Seat allocation uses an SQLite `BEGIN IMMEDIATE` transaction so concurrent requests do not both claim the same available seat. A temporary hold gives the customer time to finish the payment step. The hold sweeper releases expired holds.

### RAC request

1. A customer has a `WAITLISTED` booking.
2. The customer sends a RAC request for that booking.
3. The eligible confirmed Side Lower passenger sees the incoming request.
4. The target passenger accepts or rejects it.
5. On acceptance, the two related bookings become `RAC_CONFIRMED` and an active RAC pair is recorded.

RAC payment and fee splitting are not implemented in this demo.

### Cancellation

The customer can cancel an eligible booking from **My Bookings**. Cancellation updates booking state and may release a seat or end an RAC pair. Payment/refund entries are simulated application records, not bank refunds.

## 6. Booking states to remember

| State | Meaning |
| --- | --- |
| `PAYMENT_PENDING` | A seat is held while the demo payment step is pending |
| `CONFIRMED` | Payment simulation succeeded and the booking is confirmed |
| `WAITLISTED` | No seat was available; the booking has a waiting-list position |
| `RAC_CONFIRMED` | Booking participates in an accepted RAC pair |
| `PAYMENT_FAILED` | Simulated payment failed and the booking did not confirm |
| `CANCELLED` | Booking was cancelled |

## 7. Database: where to see the data

The default SQLite file is:

```text
backend/data/rac_booking.sqlite
```

Open it in a SQLite viewer such as DB Browser for SQLite, then choose **Browse Data** and select a table. Refresh the viewer after using the app. Avoid editing database rows manually while the backend is running.

| Table | Stores |
| --- | --- |
| `users` | Customer and supervisor accounts |
| `trains` | Train names, route, times, fare, and sales state |
| `seats` | Train seat numbers and berth types |
| `bookings` | Customer booking records and status |
| `seat_holds` | Temporary seat holds and expiry |
| `payments` | Simulated payment/refund ledger rows |
| `rac_requests` | RAC requests and their status |
| `rac_pairs` | Accepted active RAC seat sharing pairs |
| `booking_transactions`, `saga_events` | Booking workflow state and event history |
| `audit_logs` | Supervisor and application audit entries |

## 8. Redis cache behavior

For selected train search and availability reads, the app uses a cache-aside pattern:

```mermaid
flowchart TD
  Request[Train read request] --> Check{Redis has a usable cached result?}
  Check -->|Yes| Return[Return cached read data]
  Check -->|No| Query[Read from SQLite]
  Query --> Cache[Store result in Redis for its TTL]
  Cache --> Return
  RedisDown[Redis unavailable] -. fallback .-> Query
  Booking[Booking or payment write] --> Truth[Validate and write using SQLite transaction]
```

The default cache lifetime is 30 seconds. Booking changes invalidate related train cache entries. Redis is an optimization: it can be stopped without preventing local development.

## 9. API route map

The browser uses the `/api` prefix. Most routes require the session cookie; customer and supervisor routes enforce roles.

| Area | Routes |
| --- | --- |
| Health | `GET /api/health` |
| Auth | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` |
| Trains | `GET /api/trains`, `GET /api/trains/:id`, `GET /api/trains/:id/availability`, `GET /api/trains/:id/waiting-list-count`, `GET /api/trains/:id/total-seats` |
| Customer bookings | `POST /api/bookings`, `GET /api/bookings`, `GET /api/bookings/:id`, `GET /api/bookings/:id/saga`, `POST /api/bookings/:id/cancel` |
| Payment demo | `POST /api/payments/upi` |
| RAC | `GET /api/rac/requests`, `POST /api/rac/requests`, `GET /api/rac/requests/:id`, `POST /api/rac/requests/:id/respond` |
| Supervisor | `/api/supervisor/overview`, `/trains`, `/seats`, `/users`, `/bookings`, `/waiting-list`, `/rac`, `/payments`, `/transactions`, `/audit` |

Supervisor endpoints are under `/api/supervisor`; every endpoint in that group requires the supervisor role.

## 10. Configuration

Set these in `backend/.env` when you need to change defaults:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5000` | Express API port |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Comma-separated allowed browser origins |
| `JWT_SECRET` | Must be configured (example file has a placeholder) | JWT signing secret; at least 16 characters |
| `JWT_EXPIRES_IN` | `1d` | JWT lifetime |
| `COOKIE_SECURE` | `false` locally; production enables secure cookies | HTTPS cookie behavior |
| `COOKIE_SAMESITE` | `strict` | Session cookie policy |
| `DB_PATH` | `./data/rac_booking.sqlite` | SQLite path, relative to `backend/` |
| `TICKET_FARE` | `200` | Fare used when seeding trains |
| `REDIS_HOST` / `REDIS_PORT` | `127.0.0.1` / `6379` | Redis address |
| `REDIS_CACHE_TTL` | `30` | Cache lifetime in seconds |
| `PAYMENT_TIMEOUT_SECONDS` | `60` | Payment hold timeout |
| `HOLD_SWEEP_INTERVAL_SECONDS` | `5` | Expired hold sweep interval |
| `SEED_CUSTOMER_EMAIL` / `SEED_CUSTOMER_PASSWORD` | Demo account values | Development customer seed |
| `SEED_SUPERVISOR_EMAIL` / `SEED_SUPERVISOR_PASSWORD` | Demo account values | Development supervisor seed |
| `SEED_CUSTOMER_NAME` / `SEED_SUPERVISOR_NAME` | `Demo Customer` / `Supervisor` | Seeded display names |

## 11. Useful commands

| Command | What it does |
| --- | --- |
| `npm run setup` | Install root/backend dependencies and seed development data |
| `npm run dev:all` | Run frontend and backend together |
| `npm run dev` | Run only the frontend |
| `npm run backend:dev` | Run only the backend with watch mode |
| `npm run backend` | Run the backend without watch mode |
| `npm run seed` | Ensure base trains/seats and development demo accounts exist |
| `npm run build` | Build the frontend for production |
| `npm run lint` | Run ESLint |
| `npm test` | Run backend tests with Node’s test runner |

## 12. Limitations and honest demo description

- UPI is simulated. Any valid 4- or 6-digit PIN shape passes unless the demo failure option is selected; no payment provider or bank is contacted.
- RAC fee collection and fee splitting are not implemented.
- Trains have fixed schedules, and bookings have no journey date. The same train’s seats are shared across all dates.
- Pages fetch data when opened; there is no push notification delivery or automatic live refresh.
- Ticket printing/download is not included.
- The seeded setup is a development demo. It is not ready to handle real passenger data or money.

## 13. Interview revision notes

**Why SQLite?** It keeps setup simple because the database is one local file. The backend uses transactions for booking consistency. A deployment still needs persistent storage and backups.

**Why Redis?** It caches selected read-heavy train data. It is optional because SQLite remains the source of truth and the application falls back to SQLite if Redis is down.

**How do you avoid double booking?** The booking service uses a SQLite immediate transaction, checks availability, and creates the hold/booking while the write lock serializes competing booking attempts.

**How is access controlled?** Login issues a JWT in an HTTP-only cookie. Authentication middleware loads the user, and role middleware protects customer/supervisor routes. Ownership is checked for user-specific records such as bookings and RAC requests.

**What does the saga do?** Booking and payment progress through recorded transaction steps. If a later step fails or a hold expires, compensation updates the booking and releases the seat so the system can recover.

**What would you improve next?** Add travel dates, real-time updates, ticket export, and a real payment provider with explicit RAC fee rules. Before production, add HTTPS, persistent database operations/backups, production secrets, and deployment monitoring.

## 14. Deployment checklist

- Use HTTPS and secure cookies (`COOKIE_SECURE=true`).
- Set a unique high-entropy `JWT_SECRET` and exact production `CLIENT_ORIGIN` values.
- Put SQLite on persistent storage and maintain backups; use Redis only as a cache.
- Set `NODE_ENV=production` and provision real supervisor accounts. Never use the demo credentials in production.
- Replace simulated payment with a suitable provider before accepting funds.
- Add monitoring, operational backups, and a deployment-specific database strategy before handling real passengers.
