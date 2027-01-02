# Environment variables

All secrets are **server-side only**. Nothing in this app reads `VITE_*` variables, so no secret or configuration is compiled into the browser bundle. In Netlify, set these under **Site configuration → Environment variables** (mark credentials as secret / functions-scope where available) and trigger a new deploy after changes. Locally, put them in `.env` or `.env.local` (the dev server and scripts load `.env`, then `.env.local` with override; `.env.local` is git-ignored).

`.env.example` is the copyable template. `npm run setup:local` generates a working **local-only** `.env.local` with an admin password, random secrets and `DATABASE_PROVIDER=local`.

---

## App

| Variable | Required | Default | Purpose / notes |
| --- | --- | --- | --- |
| `APP_URL` | Production: yes | `http://localhost:8888` locally; empty when hosted | Public origin of the app, **no trailing slash**. Used for default OAuth redirect (`${APP_URL}/api/gmail/callback`), secure-cookie detection when not hosted, and links returned in status payloads. Set to `https://YOUR-SITE.netlify.app` in production. |
| `AGENCY_NAME` | No | `DigitalWave` | Initial/default agency name used to seed Settings (`app.agency_name`). Settings stored in the CRM override it afterwards. |
| `AGENCY_PORTFOLIO_URL` | No | `https://digitalwavesz.netlify.app` | Initial/default portfolio URL used to seed Settings and as the base for the email signature. Override in Settings or here. |

> Note: the prompt text referenced `https://digitalwave.netlify.app`; the actual live DigitalWave portfolio used as the default is `https://digitalwavesz.netlify.app`. Set `AGENCY_PORTFOLIO_URL` if your live URL changes.

---

## Private admin login

| Variable | Required | Default | Purpose / notes |
| --- | --- | --- | --- |
| `ADMIN_EMAIL` | Yes | — | The single admin sign-in address (stored/compared lower-case). |
| `ADMIN_PASSWORD_HASH` | Yes | — | scrypt hash in the format `scrypt$N$r$p$salt$hash`. Generate with `npm run admin:hash -- "your strong password"`. Never store the plaintext password. |
| `AUTH_SESSION_SECRET` | Yes | — | Random secret, **minimum 32 characters**, used to sign admin session JWTs (HS256) and Gmail OAuth state tokens. Changing it signs every admin out and invalidates in-flight OAuth state. Generate: `openssl rand -base64 48` or `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`. |
| `SESSION_TTL_HOURS` | No | `8` | Admin session lifetime in hours, clamped to 1–72. |

Password policy accepted by `hashPassword` (enforced by the CLI): 12–256 characters with at least three of lowercase, uppercase, numbers, symbols. There is **no default password**; if the admin variables are missing or the hash is malformed, the login endpoint rejects attempts with `ADMIN_NOT_CONFIGURED` and the auth config endpoint explains what is missing.

`ADMIN_PASSWORD` is not a runtime variable. The `npm run admin:hash` CLI accepts a password as its first argument (or via `ADMIN_PASSWORD` env for non-interactive use) only to compute and print the hash; it is never written to disk or logged by the app.

---

## Database — Google Sheets

| Variable | Required | Default | Purpose / notes |
| --- | --- | --- | --- |
| `DATABASE_PROVIDER` | Production: yes (`google`) | unset → `google` if configured, otherwise local JSON in dev | `google` = Google Sheets repository. `local` = JSON file repository for local development only; refused when running on Netlify/Lambda (`DATABASE_NOT_CONFIGURED`). |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | Yes (for Google) | — | Service account `client_email` from the JSON key. Share the spreadsheet with this address as **Editor**. |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | Yes (for Google) | — | Service account `private_key`. Paste on **one line** with literal `\n` sequences (the app converts `\n` to real newlines). Never commit it. |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | Yes (for Google) | — | ID from `https://docs.google.com/spreadsheets/d/<ID>/edit`. Create a sheet and get the ID from `npm run sheets:setup` or an existing spreadsheet. |

The service account needs the **Google Sheets API** enabled in its Google Cloud project. The setup script additionally uses the **Google Drive API** to create the file and optionally share it with `ADMIN_EMAIL`.

Per-instance write serialization and best-effort optimistic checks are built in; Google Sheets is not a transactional database, so do not run heavy concurrent writes from multiple function instances. See [google-sheets-setup.md](google-sheets-setup.md) and **Security checklist → Known limitations**.

---

## Gmail OAuth 2.0

| Variable | Required | Default | Purpose / notes |
| --- | --- | --- | --- |
| `GOOGLE_CLIENT_ID` | To use Gmail | — | OAuth 2.0 **Web application** client ID. |
| `GOOGLE_CLIENT_SECRET` | To use Gmail | — | OAuth client secret (server-side only). |
| `GOOGLE_REDIRECT_URI` | No (recommended explicit) | `${APP_URL}/api/gmail/callback` | Must **exactly match** an Authorized redirect URI on the OAuth client. Local: `http://localhost:8888/api/gmail/callback`. Production: `https://YOUR-SITE.netlify.app/api/gmail/callback`. |
| `TOKEN_ENCRYPTION_KEY` | To use Gmail | — | 32-byte key used for AES-256-GCM encryption of the Gmail token record stored in the CRM `Settings` tab. Accepts 32-byte base64 (44 chars with padding) or 64-char hex; also accepts other 32+ char secret strings hashed to 32 bytes — prefer `openssl rand -base64 32` or `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Required before Gmail can be connected; rotating it makes the stored token unreadable, so you must reconnect Gmail. |

Requested scopes are fixed and minimal:

- `https://www.googleapis.com/auth/gmail.send`
- `https://www.googleapis.com/auth/gmail.readonly`

The connected account's email address is read from Gmail's `users/me/profile` endpoint. Tokens are encrypted before being written to the repository and are never returned by any API endpoint.

---

## Lead discovery — free OpenStreetMap or Google Places API (New)

| Variable | Required | Default | Purpose / notes |
| --- | --- | --- | --- |
| `LEAD_SEARCH_PROVIDER` | No | `auto` | `auto` = use Google Places when `GOOGLE_PLACES_API_KEY` is set, otherwise the **free OpenStreetMap provider** (no API key, no billing). `osm` / `openstreetmap` = always use the free OpenStreetMap provider. `google_places` = require Google Places; returns `503 PLACES_NOT_CONFIGURED` when the key is missing. Invalid values fall back to `auto`. |
| `GOOGLE_PLACES_API_KEY` | No (only for Google Places) | — | API key for **Places API (New)** enabled for `places.googleapis.com/v1/places:searchText`. Leave empty to use the free OpenStreetMap provider. Restrict the key to Places API (New) in Google Cloud. |
| `OSM_NOMINATIM_URL` | No | `https://nominatim.openstreetmap.org/search` | Optional override for the Nominatim geocoding endpoint used by the free OpenStreetMap provider. A public instance with the standard Nominatim API is fine for this low-volume click-driven use. |
| `OSM_OVERPASS_URL` | No | `https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter` | Optional comma-separated list of Overpass API endpoints. The app tries each in order when one is unavailable or rate-limited. |

**Free lead discovery (default):** with no `GOOGLE_PLACES_API_KEY` and `LEAD_SEARCH_PROVIDER=auto` (or `osm`), Find Leads uses OpenStreetMap — Nominatim geocodes the city/country and Overpass searches business POIs (shops, offices, clinics, restaurants, hotels, crafts, etc.). No API key, credit card or billing account is required. Requests are sent server-side with an identifying `User-Agent` and are cached in memory for 10 minutes. Public OSM services are shared community infrastructure with fair-use expectations: this app is designed for interactive, low-volume searches (rate limit 30 searches/min per admin). Results depend on local OSM coverage: there are no ratings, fewer listings in some cities, and `"No website listed"` only means no website tag appears in OpenStreetMap. See [free-lead-discovery-osm.md](free-lead-discovery-osm.md).

Google Places remains available as an optional upgrade when a key is present (`auto`) or forced with `LEAD_SEARCH_PROVIDER=google_places`.

---

## Measured website metrics — PageSpeed Insights

| Variable | Required | Default | Purpose / notes |
| --- | --- | --- | --- |
| `PAGESPEED_API_KEY` | No | — | When set, each audit calls the PageSpeed Insights API (mobile, `performance`, `accessibility`, `best-practices`, `seo`) and records the measured scores/metrics separately from heuristic checks. When unset, measured fields are `null` / unavailable and the audit uses only real fetched-HTML observations + heuristics. |

---

## AI provider (optional)

| Variable | Required | Default | Purpose / notes |
| --- | --- | --- | --- |
| `AI_PROVIDER` | No | empty (auto) | `openai`, `openai-compatible`, `compatible`, `ollama`, or `none` / `disabled` / `off`. Empty means OpenAI-compatible (requires `AI_API_KEY` and `AI_MODEL`). |
| `AI_MODEL` | To enable AI | — | Model name for the chosen provider (e.g. `gpt-4o-mini`, `llama3.1:8b`). |
| `AI_API_KEY` | For OpenAI-compatible | — | Provider API key. Sent only in the server-side `Authorization` header; never logged or exposed. |
| `AI_BASE_URL` | No | `https://api.openai.com/v1` (OpenAI-compatible) / `http://localhost:11434` (Ollama) | Base URL only; `/chat/completions` (OpenAI-compatible) or `/api/chat` (Ollama) is appended. **Hosted runtimes require HTTPS** and reject localhost/LAN addresses. HTTP is allowed for localhost only in local development. |

If AI is disabled, misconfigured, times out (20 s) or returns invalid output, the app automatically uses deterministic qualification/email generation and reports `provider: "deterministic"` with an explanatory notice. No feature depends on AI.

---

## Local development / self-hosted server only

| Variable | Required | Default | Purpose / notes |
| --- | --- | --- | --- |
| `LOCAL_DATA_FILE` | No | `.data/local-db.json` | JSON file used when `DATABASE_PROVIDER=local` (dev only). Ignored on Netlify. |
| `PORT` | No | `8888` | Port for `server/dev-server.ts` (`npm run dev:api`, `npm run dev`, `npm start`). The Vite dev proxy targets `http://localhost:8888`, so changing this requires editing `vite.config.ts`. |
| `HOST` | No | `127.0.0.1` | Bind address for the local server. Use `0.0.0.0` only if you intentionally expose the local server on your network. |
| `SERVE_DIST` | No | unset | Set to `1` (or pass `--serve-dist`) so the local server also serves `dist/` — `npm start` does this. |

---

## Platform-provided (do not set manually)

| Variable | Notes |
| --- | --- |
| `NETLIFY`, `AWS_LAMBDA_FUNCTION_NAME`, `AWS_EXECUTION_ENV` | Detect the hosted runtime: forces secure cookies, disables the local JSON repository, enforces HTTPS for AI endpoints, and changes the default environment label. |
| `CONTEXT` | Netlify deploy context (`production`, `deploy-preview`, `branch-deploy`, `dev`), reported by `/api/auth/config` as `environment`. |

---

## Rotation and incident quick reference

| If this is exposed | Action |
| --- | --- |
| Admin password | `npm run admin:hash -- "new strong password"`, update `ADMIN_PASSWORD_HASH` (and `ADMIN_EMAIL` if needed), redeploy. Existing sessions remain valid until `AUTH_SESSION_SECRET` is also rotated or they expire. |
| `AUTH_SESSION_SECRET` | Generate a new random value ≥ 32 chars, redeploy. All sessions are invalidated; users must sign in again. In-progress Gmail OAuth flows fail and must be restarted. |
| `TOKEN_ENCRYPTION_KEY` | Generate a new 32-byte key, redeploy. Stored Gmail token becomes unreadable; reconnect Gmail in Integrations (consider **Revoke** first if the old key was leaked — Google's revocation endpoint does not need the key). |
| Google OAuth client secret | Reset in Google Cloud Console, update `GOOGLE_CLIENT_SECRET`, redeploy. Existing refresh tokens keep working unless the client is deleted. |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | Disable/delete the key in Google Cloud, create a new key, update the variable, redeploy, and re-share the spreadsheet with the service account if it was recreated. |
| `GOOGLE_PLACES_API_KEY` / `PAGESPEED_API_KEY` / `AI_API_KEY` | Regenerate at the provider, update env, redeploy, restrict usage/billing as appropriate. (The free OpenStreetMap provider uses no keys.) |
| Gmail refresh token (stored in Sheets `Settings`) | Use **Integrations → Revoke Gmail** (calls Google's revocation endpoint and deletes the stored record) and reconnect. |
