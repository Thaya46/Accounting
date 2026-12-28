# Production deployment

BIZACC is a standard Next.js server application backed by PostgreSQL. It runs on any Node.js 20+ host (a VM, a container platform, or a Node-capable PaaS). It does not require Docker.

## 1. Infrastructure checklist

| Component | Recommendation |
|---|---|
| Node.js | 20 LTS or newer |
| PostgreSQL | 14+ (tested on 17 and 18). Managed service with automated backups and point-in-time recovery. |
| Region | **Run the app in the same region as the database.** Each request performs several queries; cross-continent latency (≈200 ms per round trip) makes pages slow. |
| TLS | Terminate HTTPS at a load balancer or reverse proxy. Session cookies are `Secure` in production. |
| Email | Brevo account with a verified sender domain (SPF/DKIM). |
| Secrets | A secret manager or the platform's encrypted environment variables. |

## 2. Environment variables

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | Application connection. When using a pooler (PgBouncer), append `pgbouncer=true`. Add `connection_limit`/`pool_timeout` to suit your instance size. If the provider closes idle connections (Layerbase does after 300 s), set `max_idle_connection_lifetime` below that, e.g. `240`. |
| `DIRECT_DATABASE_URL` | yes | Direct (non-pooled) connection used by `prisma migrate deploy`. |
| `APP_URL` | yes | Public base URL, e.g. `https://ledger.example.com` (used in email links). |
| `APP_ENCRYPTION_KEY` | yes | 32 random bytes, base64. Encrypts TOTP secrets. **Back it up** outside Vercel too: losing it invalidates every enrolled authenticator, and workspace backups can only be restored with it. |
| `BREVO_API_KEY` | yes | Brevo API key (`xkeysib-…`), or an SMTP key (`xsmtpsib-…`) together with `BREVO_SMTP_LOGIN`. |
| `BREVO_SMTP_LOGIN` | with SMTP key | Brevo SMTP login. |
| `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` | yes | Must be a verified Brevo sender. |
| `EMAIL_DEV_OUTBOX` | set `false` | In production undelivered email bodies (which may contain one-time links) must not be stored. |
| `AI_PROVIDER` | optional | `none` (default, rule-based), `anthropic`, or `openai`. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | if `anthropic` | Model defaults to `claude-opus-5-5`. |
| `OPENAI_COMPATIBLE_BASE_URL`, `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_MODEL` | if `openai` | Any OpenAI-compatible chat endpoint. |
| `SEED_SUPER_ADMIN_EMAIL`, `SEED_SUPER_ADMIN_PASSWORD` | first deploy | Creates the first Super Admin. Use a strong one-off password and rotate after first sign-in. |
| `SEED_DEMO` | leave out | Demo workspaces are never made on a hosted database, whatever this says. |
| `CRON_SECRET` | optional | Enables `POST /api/cron/summaries?period=daily\|monthly` with `Authorization: Bearer <secret>` for scheduled summary emails. |
| `BACKUP_STORAGE_REGION`, `BACKUP_STORAGE_BUCKET`, `BACKUP_STORAGE_KEY_ID`, `BACKUP_STORAGE_SECRET` | optional, all four | A private bucket that each automatic backup is copied to, outside the database. See [Backup copies outside the database](#backup-copies-outside-the-database). |
| `BACKUP_STORAGE_ENDPOINT`, `BACKUP_STORAGE_FOLDER` | optional | The storage's address, for services other than Amazon S3 (default: Amazon's address for the region), and the folder in the bucket (default `bizacc`). |
| `CLIENT_IP_HEADER` | off Vercel | The header in which the host's proxy puts the visitor's address. Sign-in limits and the IP allow-list rely on it. DigitalOcean App Platform: `do-connecting-ip`. Your own nginx: `x-real-ip`. |
| `COOKIE_SECURE` | optional | `auto` (default): the session cookie is `Secure` when the request arrived over https (directly or via a proxy's `X-Forwarded-Proto`). Set `true` behind a TLS proxy that does not send that header. |

### Opening the site from other devices (IP address on a local network)

`npm start` and `npm run dev` listen on every network interface, so other devices on the same network can open `http://<this-computer's-IP>:3000`.

* **Sign-in** works over plain http because the session cookie only gets the `Secure` flag on https requests.
* **Email links** use `APP_URL`. Set it to the address other people open, e.g. `APP_URL="http://192.168.1.20:3000"`, and restart.
* **Voice input** (microphone) only works on `https://` addresses or `http://localhost`, because browsers block the microphone elsewhere. Over a plain http IP address the app says so and typing still works. For voice on other devices, serve the site over https (a reverse proxy with a certificate). For a quick test on one device, add the address under `chrome://flags/#unsafely-treat-insecure-origin-as-secure` in that device's Chrome. Spoken replies (text-to-speech) work either way.
* **Firewall** — allow inbound TCP port 3000 for Node.js on private networks (Windows asks the first time the server starts).

## 3. Build and release

```bash
npm ci
npx prisma migrate deploy        # uses DIRECT_DATABASE_URL
npm run db:seed                  # first deploy only: permissions, adapters, Super Admin
npm run build
npm start                        # listens on port 3000 (set PORT or put a proxy in front)
```

### Deploying on Vercel

`vercel.json` pins the server functions to `iad1` (US East). Keep that region close to the database: every page makes several queries, so distance multiplies. It also schedules the summary emails.

1. In Vercel choose **Add New → Project**, import the GitHub repository, and keep the detected Next.js settings. The build command `npm run build` runs `prisma generate` first.
2. Under **Settings → Environment Variables**, add the variables from the table above for Production (and Preview if used):
   * `DATABASE_URL` and `DIRECT_DATABASE_URL`. On Vercel each running copy of the app is limited to 2 connections whatever the URL's `connection_limit` says (`src/lib/db.ts`). Set `DATABASE_POOL_SIZE` to change that. Poolers such as PgBouncer cap the total number of client connections (`FATAL: no more connections allowed (max_client_conn)`), and every copy plus every local server pointed at the same database counts towards it. Give local servers a small `DATABASE_POOL_SIZE` too.
   * `APP_ENCRYPTION_KEY` — the **same** value the database was set up with, or enrolled authenticator apps stop working.
   * `BREVO_*`, `EMAIL_DEV_OUTBOX=false`, `AI_*` as needed. Add `CRON_SECRET`, a long random string, to enable the scheduled summaries.
   * `APP_URL` is optional. Without it, email links use the project's production domain (`VERCEL_PROJECT_PRODUCTION_URL`). Set it when you use a custom domain.
   * Leave out the local-only variables `TEST_DATABASE_URL`, `LOCAL_PG_PORT`, `SEED_*`. Never upload a `.env` that still has `APP_URL="http://localhost:3000"`.
3. **Brevo:** if *Authorised IPs* is enabled in Brevo (Security → Authorised IPs), the API rejects requests from Vercel with `401 unrecognised IP`. Vercel's outgoing addresses change, so deactivate the IP restriction for this key, or send through a fixed-IP relay.
4. **Migrations** are not run by the build. Before deploying a change that adds a migration, run `npx prisma migrate deploy` once against the production database from a trusted machine.
5. Cron: `vercel.json` calls `/api/cron/summaries?period=daily` at 00:30 UTC and `?period=monthly` at 01:00 UTC on the 1st. Vercel sends `Authorization: Bearer $CRON_SECRET` automatically.

### Deploying on DigitalOcean

`.do/app.yaml` describes the site for **App Platform**: the web server, a job that applies migrations before each release, the daily and monthly jobs, and a PostgreSQL 17 database. The region is Bangalore.

1. **Database:** create a Managed PostgreSQL 17 cluster named `bizacc-db` in BLR1. The app description attaches it by that name.
2. **App:** `doctl apps create --spec .do/app.yaml`. DigitalOcean needs access to the GitHub repository first. Then replace each `CHANGE_ME` under **Settings → Environment Variables**. The server won't start with a placeholder `APP_ENCRYPTION_KEY`, so the first release fails until that one is set.
3. **First Super Admin:** in the web component's **Console** run the line below with your own values. The password needs 10+ characters with upper and lower case, a number and a symbol.

   ```bash
   SEED_SUPER_ADMIN_EMAIL=you@example.com SEED_SUPER_ADMIN_PASSWORD='…' npm run db:seed
   ```
4. **Own domain:** add it under **Settings → Domains** and make it the primary one. Then check that a test email links to it; if not, type the address into `APP_URL`.
5. **Trusted sources:** in the database's settings allow only the app.
6. Go through "On the server" in [SECURITY-CHECKLIST.md](SECURITY-CHECKLIST.md).

Releases are started by hand (`deploy_on_push: false`). The scheduled jobs run `npm run job -- daily` and `-- monthly`, so `CRON_SECRET` isn't needed.

**On a Droplet** instead, put nginx in front and never open port 3000 to the internet: `proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-Proto $scheme; proxy_set_header Host $host; client_max_body_size 6m;`. Set `CLIENT_IP_HEADER=x-real-ip`, run the app as a non-root user under systemd, and run the two jobs from cron.

Migrations are forward-only SQL in `prisma/migrations`. They include the integrity triggers (balanced journals, append-only audit, immutable ledger, workspace isolation). Do not edit applied migrations; add new ones.

Run the application as a non-root user. Start several instances behind a load balancer if needed — sessions and rate limits are stored in PostgreSQL, so instances are stateless.

## 4. After the first deploy

1. Sign in as the Super Admin and enrol an authenticator app (mandatory). Store the recovery codes offline.
2. In **Platform Settings** set accounting defaults, session lifetime, invitation lifetime and whether MFA is required for all users.
3. In **Email outbox** send a test email to confirm Brevo delivery.
4. Create the first workspace; the Workspace Admin receives an invitation link.

## 5. Scheduled summary emails

Workspaces can opt in to daily (previous day) and monthly (previous month) summaries. Trigger them once per period from any scheduler:

* **HTTP** (hosted cron, e.g. a platform scheduler): `POST https://<host>/api/cron/summaries?period=daily` with `Authorization: Bearer $CRON_SECRET`.
* **CLI** (cron on macOS/Linux, Task Scheduler on Windows): `npm run summaries -- daily` and `npm run summaries -- monthly`.

## 6. Operations

* **Backups** — rely on managed PostgreSQL backups plus periodic logical dumps (`pg_dump`). Audit history lives in `audit_events` and must be retained according to your record-keeping obligations. Workspaces can also turn on automatic backups (Workspace Settings → Backup), made by the daily job and kept in the database.
* **Monitoring** — watch HTTP 5xx rates, database CPU/connections, and `notification_logs` with status `FAILED`.
* **Security headers** — set in `next.config.ts` (`X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, a restrictive `Permissions-Policy` that allows only same-origin microphone use for voice entry). HSTS is sent too. The Content-Security-Policy is made in `src/middleware.ts`, with a new nonce for each request.
* **Key rotation** — rotating `APP_ENCRYPTION_KEY` requires re-encrypting `mfa_credentials.secretEncrypted` (decrypt with the old key, encrypt with the new key) in a maintenance window. Workspace backups made before the change can only be restored with the old key, so keep it for as long as you keep them.
* **Data isolation** — every workspace query is scoped in the application, and PostgreSQL triggers reject cross-workspace ledger references. Super Admins see usage metrics, not workspace financial records, unless they open a workspace for **remote support** from its page in the console: that gives full access for the sign-in session, and each visit (with its reason) is written to the workspace's own audit log as `SUPPORT_OPENED` / `SUPPORT_ENDED`.
* **Automation blocking** — three layers. `src/middleware.ts` refuses requests from headless browsers, Claude's built-in browser, AI agents and crawlers, HTTP libraries and Web Bot Auth-signed agents. In the page, `AutomationGuard` covers the screen with "Automation detected" on WebDriver, driver variables, headless Chrome or Claude agent traces. On Vercel, every save (server actions and non-GET API calls) is checked with Vercel BotID (Basic, free). BotID needs the project's OIDC token; if Vercel's logs show `[botid] The bot check could not run`, turn on **Secure backend access with OIDC federation** in the Vercel project's security settings. Stealth automation tools can still get past these checks.

### Backup copies outside the database

Automatic backups are kept in the same database as the books. To survive losing that database, have each one copied to a storage bucket:

1. Create a **private** bucket at a storage service that speaks the Amazon S3 API. Companies in India are asked by rule 3(5) of the Companies (Accounts) Rules, 2014 for a daily backup on a server in India, so choose a region there, e.g. Amazon S3 in Mumbai (`ap-south-1`) or Hyderabad (`ap-south-2`). Turn on **versioning**, so a copy can't be silently overwritten.
2. Create an access key that may only add files to that bucket:

   ```json
   { "Version": "2012-10-17", "Statement": [{ "Effect": "Allow", "Action": "s3:PutObject", "Resource": "arn:aws:s3:::YOUR-BUCKET/*" }] }
   ```

3. Set `BACKUP_STORAGE_REGION`, `BACKUP_STORAGE_BUCKET`, `BACKUP_STORAGE_KEY_ID` and `BACKUP_STORAGE_SECRET`, and redeploy.
4. In the Super Admin console open **Platform Settings → Backup copies outside the site** and press **Test the storage**. Backups already kept are copied by the next daily job, or at once with **Copy them now**.

Files are saved as `bizacc/<workspace code>/<year>/BIZACC-<code>-<date>-auto-<time, UTC>.bizacc`. BIZACC never deletes them; use the bucket's lifecycle rule to remove old ones, keeping as many years as your record-keeping rules ask. They hold salaries and PAN numbers, so keep the bucket private.

**After losing the database:** create a new one, run the migrations and the seed, keep the same `APP_ENCRYPTION_KEY`, download the newest file of each workspace from the bucket, and restore each in the Super Admin console under **Workspaces → Restore from backup**.
