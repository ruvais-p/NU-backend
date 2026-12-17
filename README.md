# NU backend

Docker Compose starts Redis and connects the API to it. For local development with Node.js 24 or newer, run `npm ci` in `backend`, set `REDIS_URL=redis://127.0.0.1:6379` in `backend/.env` to use a local Redis instance, and run `npm run dev`. Set `DATABASE_URL` to connect to PostgreSQL (including Neon), or leave it unset to use local SQLite. The API starts without Redis when `REDIS_URL` is unset.

Redis caches public vehicle searches, details, filters, featured vehicles and vehicle types for 60 seconds. Committed inventory, vehicle detail and catalogue settings changes invalidate these results immediately, including stock changes from bookings. Private endpoints bypass the cache. If Redis goes offline, the API reads from the configured database and resumes caching when Redis reconnects.

### Render

Create a Docker Web Service from the backend repository. The image listens on `0.0.0.0` and reads Render's `PORT`. Set these environment variables in the service settings before the first deploy.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string from the Neon production branch |
| `JWT_SECRET` | A random secret of at least 32 characters |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | Initial administrator credentials |
| `ADMIN_RECOVERY_KEY` | A separate random recovery secret |
| `REDIS_URL` | Optional internal URL of a Render Key Value instance in the same region |

The API creates missing PostgreSQL tables on startup and uses existing rows. For a deployment using SQLite, attach a persistent disk at `/app/.demo`. A fresh production database starts with an empty catalogue. Use `/api/v1/featured-vehicles` as the HTTP health check. Customer phone sign-in requires an SMS integration. The current production API returns HTTP 503 for OTP requests.
