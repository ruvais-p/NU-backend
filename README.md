# NU backend

Docker Compose starts Redis and connects the API to it. For local development with Node.js 24 or newer, run `npm ci` in `backend`, set `REDIS_URL=redis://127.0.0.1:6379` in `backend/.env` to use a local Redis instance, and run `npm run dev`. Leaving `REDIS_URL` unset runs the API with SQLite alone.

Redis caches public vehicle searches, details, filters, featured vehicles and vehicle types for 60 seconds. Committed inventory, vehicle detail and catalogue settings changes invalidate these results immediately, including stock changes from bookings. Private endpoints bypass the cache. If Redis goes offline, the API reads from SQLite and resumes caching when Redis reconnects.

### Render

Create a Docker Web Service from the backend repository. The image listens on `0.0.0.0` and reads Render's `PORT`. Set these environment variables in the service settings before the first deploy.

| Variable | Value |
| --- | --- |
| `JWT_SECRET` | A random secret of at least 32 characters |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | Initial administrator credentials |
| `ADMIN_RECOVERY_KEY` | A separate random recovery secret |
| `REDIS_URL` | Optional internal URL of a Render Key Value instance in the same region |

Attach a persistent disk at `/app/.demo` for the SQLite database. A fresh production database starts with an empty catalogue. Use `/api/v1/featured-vehicles` as the HTTP health check. Customer phone sign-in requires an SMS integration. The current production API returns HTTP 503 for OTP requests.
