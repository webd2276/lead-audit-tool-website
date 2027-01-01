# Security checklist

Use this checklist before going live and after any change to authentication, integrations, or deployment configuration. Items marked **[verify]** include a manual check you can run.

---

## 1. Secrets and environment

- [ ] `.env`, `.env.local` and any downloaded Google service-account JSON are **not** committed (`.gitignore` excludes `.env`, `.env.*` except `.env.example`, `.data/`, `*.local`, `.netlify/`). **[verify]** `git status --ignored` (or inspect the repo) shows no populated env files or key files.
- [ ] No secret uses a `VITE_` prefix. The frontend has zero `import.meta.env` secret usage; only server-side `process.env` reads exist. **[verify]** `grep -R "VITE_" src` returns nothing.
- [ ] `AUTH_SESSION_SECRET` is random and at least 32 characters, unique per environment.
- [ ] `ADMIN_PASSWORD_HASH` was generated with `npm run admin:hash -- "â€¦"` and is not a known/default password. `ADMIN_PASSWORD_HASH` is not reused from a tutorial or example.
- [ ] `TOKEN_ENCRYPTION_KEY` is a dedicated 32-byte key (not reused from `AUTH_SESSION_SECRET`) and is set only in server env.
- [ ] `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_PLACES_API_KEY`, `PAGESPEED_API_KEY`, `AI_API_KEY` exist only in server env (Netlify environment variables / local env files).
- [ ] Netlify environment variables are scoped appropriately (secrets marked secret; builds/functions scope as supported) and the site/repo is private.
- [ ] API keys are restricted at the provider where possible: Places API key limited to **Places API (New)**; OAuth client is a Web client with only the required redirect URIs; service account has access only to the CRM spreadsheet; AI/PageSpeed keys restricted or budgeted.
- [ ] If any secret was ever pasted into a chat, ticket, screenshot or commit, it has been **rotated** (see [environment-variables.md](environment-variables.md#rotation-and-incident-quick-reference)).

## 2. Admin authentication and sessions

- [ ] `POST /api/auth/login` with an unknown email, wrong password, or malformed body never reveals whether the email exists. **[verify]** error code is `INVALID_CREDENTIALS` for both wrong email and wrong password.
- [ ] Unconfigured admin env returns `ADMIN_NOT_CONFIGURED` and no session cookie; the auth config endpoint reports what is missing **without** returning hashes or secrets. **[verify]** `curl -s https://YOUR-SITE.netlify.app/api/auth/config` â€” contains `admin_configured`, `app_name`, `environment`, `setup_hint`; must not contain `scrypt$` or any secret.
- [ ] Passwords are stored only as scrypt hashes (`N=16384, r=8, p=1`, 64-byte key, 16-byte random salt) and verified in constant time. No plaintext password exists anywhere in the app or logs.
- [ ] Session cookie `dw_session` is `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` on HTTPS/hosted deployments; the session JWT (HS256, issuer/audience checked) expires after `SESSION_TTL_HOURS` (default 8 h, max 72 h). **[verify]** browser DevTools â†’ Application â†’ Cookies.
- [ ] Unauthenticated requests to every protected route return `401` with the standard envelope. **[verify]** `curl -s -i https://YOUR-SITE.netlify.app/api/leads` â†’ `401`; `curl -s https://YOUR-SITE.netlify.app/api/dashboard/stats` â†’ `401`.
- [ ] Logout clears both cookies and the captured session token can no longer be used.
- [ ] Login rate limiting is active: 5 failed attempts within 15 minutes lock both the IP and the account email key for 15 minutes â†’ `429 LOGIN_RATE_LIMITED`. *(Per function instance; see known limitations.)*
- [ ] CSRF protection is active: cookie-authenticated `POST`/`PATCH`/`PUT`/`DELETE` without a matching `x-csrf-token` header return `403 CSRF_FAILED`. **[verify]** sign in, then send a `POST /api/leads` with the session cookie but no `X-CSRF-Token` header â†’ `403`.
- [ ] No credentials are stored in `localStorage`/`sessionStorage`; only the non-secret CSRF token is kept in memory / readable cookie.
- [ ] The app is served only over HTTPS in production (`APP_URL` is `https://â€¦`; HSTS header present).

## 3. Gmail OAuth and token handling

- [ ] OAuth client redirect URIs contain **only** the app's callback URLs (`http(s)://<origin>/api/gmail/callback`). No wildcard or unrelated origins.
- [ ] Requested scopes are exactly `gmail.send` + `gmail.readonly`; no `gmail.modify`, full mail, or Drive/contacts scopes. **[verify]** the consent screen lists only those two; `GET /api/integrations/status` / `/api/gmail/status` report the granted scopes.
- [ ] OAuth consent screen is configured correctly for your situation: Internal (Workspace) preferred; External Testing is limited to Test users and refresh tokens expire after 7 days; External Production with sensitive scopes may require Google verification.
- [ ] OAuth `state` is a signed, 10-minute JWT bound to the admin email, with a per-flow nonce stored in an `HttpOnly` cookie; callback rejects missing/tampered/expired/mismatched state. **[verify]** tests in `tests/oauth-state.test.ts`; manual: alter `state` in the callback URL â†’ `/integrations?gmail=error&reason=OAUTH_STATE_INVALID`.
- [ ] The stored token record in the CRM `Settings` tab (`integration.gmail_oauth_token`) is ciphertext (`v1.<iv>.<tag>.<ciphertext>`), never plaintext refresh/access tokens. **[verify]** open the sheet and inspect that row.
- [ ] Tokens are never returned by API responses, never placed in URLs, localStorage, logs, or error messages. **[verify]** `GET /api/gmail/status` and `/api/integrations/status` payloads contain only connection metadata (email, scopes, timestamps).
- [ ] `TOKEN_ENCRYPTION_KEY` is required before Gmail can be connected; rotating it requires disconnect/reconnect (and revoking the old grant if compromised).
- [ ] Disconnect deletes the local token; Revoke also calls Google's revocation endpoint. Use Revoke when rotating/retiring an account.
- [ ] Gmail send guardrails verified: draft must be approved, `confirm: true` required, suppression/opt-out enforced, daily limit enforced, duplicate sends blocked, failures set status `failed` (no automatic retry), no bulk or scheduled sending exists. **[verify]** tests in `tests/send-workflow.test.ts` and `tests/api-auth.test.ts`.
- [ ] Reply sync is read-only and manual; it only inspects threads of sent messages (â‰¤ 25 per run) and advances lead statuses only from New/Qualified/Contacted.

## 4. SSRF and website audits

- [ ] Audit targets accept only `http://` and `https://`, standard web ports (80, 443, 8080, 8443), no URL credentials, max 500 chars. **[verify]** `POST /api/website-audit` with `{"url":"file:///etc/passwd"}`, `http://127.0.0.1`, `http://169.254.169.254/latest/meta-data/`, `http://[::1]/`, `http://localhost:8888/` â†’ all return `400` (`URL_NOT_ALLOWED` / `INVALID_URL`) and perform no fetch.
- [ ] Hostnames are DNS-resolved and **every** resolved address must be public unicast (blocks loopback, private RFC1918, link-local/metadata, CGNAT, multicast, reserved, benchmark, documentation ranges; IPv4-mapped IPv6 handled). DNS failure/timeout (4 s) is rejected.
- [ ] Redirects (max 5) are re-validated through the same guard before following; credentials/headers are not forwarded; the connection is pinned to the validated IP (rewritten URL + custom `lookup`).
- [ ] Fetch limits: 2 MB body cap, ~8 s total budget, `User-Agent: DigitalWaveProbe/1.0 (+website audit; contact: DigitalWave)`, HTML parsed with Cheerio (no scripts executed). **[verify]** tests in `tests/ssrf.test.ts`.
- [ ] Audit results contain only observed/verified data and explicit "unknown/unavailable" states; measured PageSpeed is clearly labelled and never fabricated.
- [ ] Audit endpoint rate limit active (20/min per admin) and results saved under server-generated IDs.

## 5. Application and API hardening

- [ ] Every handler validates input with zod schemas; invalid or missing fields return `400 VALIDATION_ERROR` and the standard `{ success, data, error }` envelope (unknown keys are stripped by zod; server-managed fields cannot be set through create/update bodies).
- [ ] Every protected handler goes through `withAuth` (session check on every request; no route relies on the frontend hiding UI). The Gmail OAuth callback is public by design but validates a signed state + session.
- [ ] Request bodies require `Content-Type: application/json`; size limits: 1 MB default, 2 MB for lead import. Lead import capped at 500 rows, bulk status at 200 IDs.
- [ ] Rate limits present for authenticated API (900/min global) and sensitive operations: lead import 12/min, bulk 30/min, lead delete 60/min, suppression delete 60/min, website audit 20/min, Places search 30/min, AI 40/min, Gmail send 30/min, reply sync 10/min.
- [ ] Output encoding: React escapes rendered content; no `dangerouslySetInnerHTML` / `innerHTML` with user data; email bodies are rendered as plain text; CSV exports neutralize spreadsheet formula prefixes (`= + - @ tab CR`); CSV imports treat cells as text.
- [ ] Error messages do not leak stack traces, SQL/Sheets internals, file paths, tokens, or whether an arbitrary email exists (login). Upstream Google errors are summarized.
- [ ] Structured logs never include passwords, hashes, tokens, API keys, private keys, or full request bodies. Logs record email (admin), IP on failed login, action outcomes.
- [ ] Security headers present on Netlify responses: `Content-Security-Policy` (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Strict-Transport-Security`, `Cross-Origin-Opener-Policy: same-origin`. **[verify]** `curl -sI https://YOUR-SITE.netlify.app/`.
- [ ] SPA fallback does not shadow API routes: API redirects come before `/* â†’ /index.html` in `netlify.toml`.

## 6. Data protection and privacy

- [ ] The Google spreadsheet is shared only with the service account and the minimum necessary humans; link sharing with "anyone with the link" is disabled.
- [ ] Leads contain business contact data only; do not store special-category or sensitive personal data in notes.
- [ ] Email sending complies with applicable anti-spam/privacy law (e.g. GDPR/CAN-SPAM): contact only relevant businesses, honor opt-outs promptly. Marking a lead `opt_out` and sending an email to a suppressed address are enforced. Adding a lead with `opt_out` automatically adds its email to the suppression list; setting a lead's `opt_out` to true does the same.
- [ ] Suppression list reviewed; removing an address is deliberate and logged (`suppression_removed` activity).
- [ ] The CRM spreadsheet has version history/backups or scheduled exports.
- [ ] AI provider (if used): know where data goes; only the lead's business details and audit evidence are sent to the configured model endpoint; do not configure an untrusted `AI_BASE_URL`. Hosted AI base URLs must be HTTPS; external HTTP is rejected except localhost in local dev.
- [ ] Gmail OAuth app ownership and publishing status documented; test users kept minimal.

## 7. Dependency, build and deployment hygiene

- [ ] `npm test` is green (209 tests) and `npm run typecheck` and `npm run build` pass in CI/Netlify deploy.
- [ ] Dependencies pinned via `package-lock.json`; `npm ci` used in CI/Netlify; schedule `npm audit` / Dependabot or Renovate review.
- [ ] Netlify deploy previews are access-controlled or treated as non-production (they share env variables only if you configure them; don't expose production secrets to preview branches unless intended).
- [ ] No `DATABASE_PROVIDER=local` in production; `DATABASE_PROVIDER=google` is required (the hosted runtime rejects `local`).
- [ ] `APP_URL` and `GOOGLE_REDIRECT_URI` match the real production origin and the Google Cloud redirect URI.
- [ ] Post-change smoke test: sign in, create a lead, run an audit, connect Gmail, send a test email to yourself, sync replies, sign out.

## 8. Known limitations and compensating controls

| Limitation | Risk | Mitigation / control |
| --- | --- | --- |
| Rate limiters are in-memory per function instance (login lockout, per-route and global 900/min API limits) | A distributed attacker can get more attempts across instances; locks reset on cold start | Strong 12+ char admin password; consider Netlify/Cloudflare WAF rate limiting or restricting the site to your IP/VPN; monitor failed sign-in logs (`Failed sign-in attempt`). |
| Google Sheets is not transactional; concurrent writes from different function instances can race or read stale data | Conflicting edits, lost updates under simultaneous multi-admin use | Designed for one admin / small team; optimistic `updated_at` checks (`LEAD_CONFLICT`, `EMAIL_CONFLICT`) surface conflicts; per-instance write queue; move to a transactional DB behind `CrmRepository` if you need concurrency. |
| Gmail tokens share the spreadsheet's `Settings` tab | Anyone with sheet edit access can copy the ciphertext | Ciphertext is AES-256-GCM encrypted with `TOKEN_ENCRYPTION_KEY` held only in env; restrict sheet access; revoke token if the spreadsheet or key is exposed. |
| External OAuth app in Testing expires refresh tokens after 7 days | Weekly reconnects and interrupted sends | Use Internal (Workspace) app or publish the app; reconnect in Integrations. |
| Gmail/Google API quotas and service availability | Sends, sync, Sheets writes fail transiently | Retries/backoff on transient Sheets errors; clear error messages in UI; failed emails stay visible and are never silently re-sent. |
| PageSpeed and audits depend on third-party sites | Broken/blocked sites yield fetch errors; PageSpeed may be unavailable | Errors are recorded as unavailable, not guessed; no SSRF bypass; audits still produce heuristic results. |
| AI output could be inaccurate even when validated | Reputational risk in outreach | Human reviews and approves every email before sending; prompts forbid invented facts; deterministic fallback; provider config is optional. |
| Serverless cannot reach localhost | Ollama/local models don't work from Netlify directly | Point `AI_BASE_URL` at a secure HTTPS endpoint, or leave AI disabled and use deterministic mode. |

---

**Related:** [environment-variables.md](environment-variables.md) Â· [google-sheets-setup.md](google-sheets-setup.md) Â· [gmail-oauth-setup.md](gmail-oauth-setup.md) Â· [api-routes.md](api-routes.md)
