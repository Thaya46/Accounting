# Security checklist

Audit of 28 December 2026. "Checked by" says what proves it, so it can be repeated.

## In the code

| Area | Check | Result | Checked by |
|---|---|---|---|
| Access | Every API route refuses a visitor who isn't signed in | Pass | 109 route/method pairs called on a production build: all 401 |
| Access | Someone from another workspace, or not a Super Admin, is refused | Pass | 104 API calls (all 403) and 160 pages |
| Access | Records are looked up inside the caller's workspace | Pass, 1 fixed | Scan of database calls and reading; job work returned another workspace's journal if its request ID was known |
| Access | People can only grant permissions they hold | Pass | Reading of `src/lib/workspace-admin` |
| Sign-in | Passwords hashed (scrypt), 10+ characters, lockout after 5 wrong tries | Pass | `sign-in-security.test.ts` |
| Sign-in | Answers don't reveal which accounts exist | Fixed | A locked account answered differently; reset emails delayed the answer |
| Sign-in | Authenticator codes can't be guessed by signing in again and again | Fixed | The limit was per session; now also per person |
| Sign-in | An authenticator code works once, even in two requests at the same moment | Fixed | `sign-in-security.test.ts` |
| Sign-in | Authenticator app required for Super Admins and Workspace Admins | Pass | Reading of `isMfaRequired` |
| Sessions | Cookie HttpOnly, Secure, SameSite; token stored hashed; ends on password change | Pass | Live sign-in; reading |
| Limits | A faked `X-Forwarded-For` can't get round sign-in limits | Fixed | `CLIENT_IP_HEADER`; 33 live requests |
| Limits | Oversized JSON is refused | Fixed | Live request: 413 |
| Browser | Content-Security-Policy with a nonce per request | Added | Injected script blocked in Chromium |
| Browser | HSTS, no framing, nosniff, referrer, permissions, opener policies | Pass, 2 added | Live headers |
| Browser | Cross-site requests refused | Pass | Live request: 403 |
| Data | No unsafe SQL building; no unescaped user HTML | Pass | Search and reading |
| Data | CSV exports can't carry formulas | Fixed | TDS, salary TDS and payroll files; `hardening.test.ts` |
| Data | Uploads limited in size, type read from their bytes, never run as pages | Pass | Reading |
| Data | Authenticator secrets and bank account numbers encrypted (AES-256-GCM) | Pass | Reading |
| Secrets | None in the code or its history | Pass | Search of the Git history for known key formats |
| Secrets | Server won't start without its database address and a valid key | Added | Live start without the key |
| Secrets | Default and demo passwords can't reach a hosted database | Fixed | `prisma/seed.ts` |
| Secrets | Undelivered emails (one-time links) not kept in production | Fixed | Off unless `EMAIL_DEV_OUTBOX=true` |
| Packages | No known vulnerabilities | Pass, 3 fixed | `npm audit`: 0 |

## On the server, to do when deploying

These can't be checked before the site exists.

- [ ] `APP_ENCRYPTION_KEY` is new, set as a secret, and a copy is kept somewhere safe outside DigitalOcean.
- [ ] The database accepts connections only from the app (**Databases → Settings → Trusted sources**).
- [ ] `CLIENT_IP_HEADER` is set, and the address on **Admin → Security** is your own, not a proxy's.
- [ ] The site opens on `https://`, and `http://` redirects to it.
- [ ] The first Super Admin has signed in, set up an authenticator app and stored the recovery codes; `SEED_*` variables are removed.
- [ ] A test email arrives; SPF and DKIM are set for the sending domain.
- [ ] **Platform Settings** shows that the daily job ran.
- [ ] Copies of backups go to a bucket outside the database, and one has been restored as a test.
- [ ] The server log has no `[startup]` warnings.

## Known limits

- Vercel BotID works only on Vercel. Elsewhere the header, in-page and strong checks still run.
- Styles are allowed inline (`style-src 'unsafe-inline'`), which charts and print sheets need.
- Uploaded documents aren't scanned for viruses.
- Repeated wrong passwords lock an account for 15 minutes, so someone could keep a known address locked. A password reset unlocks it.
