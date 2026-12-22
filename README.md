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

The API creates missing PostgreSQL tables on startup and uses existing rows. For a deployment using SQLite, attach a persistent disk at `/app/.demo`. A fresh production database starts with an empty catalogue. Use `/api/v1/featured-vehicles` as the HTTP health check. Customer phone sign-in sends six-digit WhatsApp codes via DoubleTick. Set these variables in the backend environment:

- `DOUBLETICK_API_KEY` — DoubleTick API key.
- `DOUBLETICK_FROM` — registered WhatsApp sender in international format.
- `DOUBLETICK_OTP_TEMPLATE` — approved WhatsApp authentication template with a code in the body and a copy-code button. Set its displayed expiry to five minutes.
- `DOUBLETICK_OTP_LANGUAGE` — approved template language, default `en`.

Codes expire five minutes after provider acceptance. Pending challenges and rate limits are held in memory, so use one API instance for this flow. Local development without provider configuration prints a demo code.

### DoubleTick customer confirmations and webhook

Configure the four approved WhatsApp templates on the backend. Set `DOUBLETICK_MESSAGE_LANGUAGE` to their approved language (default `en`). All four use the same sender and API key as OTP delivery. An empty template setting disables that confirmation.

| Backend variable | Trigger | Template body placeholders in order |
| --- | --- | --- |
| `DOUBLETICK_REGISTRATION_TEMPLATE` | First recorded phone verification | None |
| `DOUBLETICK_BOOKING_TEMPLATE` | New booking request | Customer name, vehicle title |
| `DOUBLETICK_TEST_DRIVE_TEMPLATE` | New test-drive request | Customer name, vehicle title |
| `DOUBLETICK_BID_TEMPLATE` | New bid submission | Customer name, vehicle title, amount in rupees |

Use wording that acknowledges receipt of each request. Staff confirm bookings separately. The API queues confirmations in the same transaction as the customer action. The worker retries submission failures up to eight attempts using the same message ID. Rows with a null due date in `whatsapp_queue` have exhausted retries.

Deploy the backend with `DOUBLETICK_WEBHOOK_SECRET` set to a private random secret. In DoubleTick **Settings → Webhooks → New Webhook**, choose the connected sender and subscribe to every event you want to receive. Configure a JSON POST to `https://YOUR-BACKEND-HOST/api/v1/webhooks/doubletick` with Bearer authentication using that secret. Use the same callback for additional enabled channels. If configuring separate subscriptions for events without a type field, add the custom header `X-DoubleTick-Event` with the subscribed event name.

The receiver stores receipt fingerprints, event types when supplied, message IDs, delivery statuses, and receipt times in `whatsapp_receipts`. Identical retries produce one receipt. Message bodies (which can contain OTPs) are excluded from storage. Check the table after a provider test callback to verify connectivity.

[DoubleTick webhook registration](https://docs.doubletick.io/docs/register-new-webhook)
