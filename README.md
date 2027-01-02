# DigitalWave Prospect AI

A private, single-admin agency workspace for **evidence-first lead generation, website audits, AI qualification, CRM, and human-approved Gmail outreach** â€” built for DigitalWave.

- **Find Leads** — discover local businesses with the free OpenStreetMap provider (no API key or billing) or the official Google Places API (New), detect duplicates against your CRM, review real listings, and add them as leads.
- **Website Audits** â€” fetch a public website, record verifiable observations (HTTPS, HTTP status, HTML/SEO/accessibility/e-commerce signals), optionally add measured PageSpeed Insights metrics, and produce a transparent weighted score with evidence and recommendations.
- **Lead CRM** â€” table and kanban pipeline, filters, CSV import/export, duplicate detection, lead detail drawer with audits, emails and activity history.
- **AI Email Studio** â€” generate evidence-grounded drafts (or use the deterministic generator), edit them, approve them, and send them individually through Gmail only after explicit confirmation.
- **Follow-ups & Campaigns** â€” schedule, snooze, complete and reschedule follow-ups; group leads by campaign and see computed matching/qualified/sent/reply counts.
- **Integrations & Settings** â€” connect Gmail with OAuth 2.0 (scopes `gmail.send` + `gmail.readonly`), manage suppression lists, signature, limits, and agency profile.

Nothing is sent automatically: **no bulk sending, no automatic follow-up emails, no AI-invented facts.** The product works fully without an AI provider, using deterministic generators and scoring.

> **Portfolio URL note:** the supplied prompt text mentioned `https://digitalwave.netlify.app`, but the actual live DigitalWave portfolio shown in the reference screenshot lives at **`https://digitalwavesz.netlify.app`**. That URL is the default (`AGENCY_PORTFOLIO_URL` and the `portfolio_url` setting). You can override it in Settings or with the environment variable.

---

## Contents

- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Quick start (local)](#quick-start-local)
- [Deploying to Netlify](#deploying-to-netlify)
- [Integrations](#integrations)
  - [Google Sheets (CRM database)](#google-sheets-crm-database)
  - [Gmail OAuth 2.0](#gmail-oauth-20)
  - [Lead discovery: free OpenStreetMap or Google Places](#lead-discovery-free-openstreetmap-or-google-places)
  - [PageSpeed Insights (optional)](#pagespeed-insights-optional)
  - [AI provider (optional)](#ai-provider-optional)
- [Environment variables](#environment-variables)
- [How it works](#how-it-works)
- [Daily workflow](#daily-workflow)
- [API overview](#api-overview)
- [Security summary](#security-summary)
- [Tests and verification](#tests-and-verification)
- [Troubleshooting](#troubleshooting)
- [Documentation index](#documentation-index)

---

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | React 18, TypeScript, Vite 6, Tailwind CSS, shadcn-style components (Radix primitives), Lucide icons, Recharts, TanStack Query, React Router, Sonner |
| Backend | Netlify Functions v2 (standard `Request`/`Response` handlers), shared TypeScript handlers in `netlify/lib/api/handlers.ts` |
| Local server | `server/dev-server.ts` â€” Node HTTP server that calls the **same** handlers as Netlify Functions |
| Database | Google Sheets via service account (official REST APIs + `google-auth-library`); repository abstraction with an in-memory repo for tests and a local JSON file for development only |
| Gmail | OAuth 2.0 authorization-code flow, refresh tokens encrypted with AES-256-GCM, raw MIME sent through the Gmail REST API (no third-party mail SDK) |
| AI (optional) | OpenAI-compatible `/chat/completions` or Ollama `/api/chat` â€” always with deterministic fallbacks |

---

## Project structure

```
.
â”œâ”€ netlify.toml                  # build, SPA fallback, API redirects, security headers
â”œâ”€ src/                          # React frontend
â”‚  â”œâ”€ pages/                     # Overview, FindLeads, Audits, Leads, EmailStudio, Campaigns, Followups, Integrations, Settings, Login
â”‚  â”œâ”€ components/                # AppShell, UI primitives, audit/lead components
â”‚  â”œâ”€ contexts/AuthContext.tsx   # session bootstrap, CSRF token handling
â”‚  â””â”€ lib/                       # fetch wrapper, query client, formatting
â”œâ”€ netlify/
â”‚  â”œâ”€ functions/                 # 29 Netlify Functions v2 entry points (thin wrappers)
â”‚  â””â”€ lib/
â”‚     â”œâ”€ api/handlers.ts         # all HTTP handlers, auth middleware, envelopes
â”‚     â”œâ”€ repository/             # CrmRepository interface, GoogleSheetsRepository, LocalJsonRepository, MemoryRepository
â”‚     â”œâ”€ audit/                  # SSRF guard, guarded fetcher, HTML analyzers, PageSpeed, scoring
â”‚     â”œâ”€ services/               # settings, leads, audits, ai, qualification, email-generator, emails, gmail, followups, campaigns, suppression, dashboard, places, osm, lead-search, integrations
â”‚     â”œâ”€ gmail/oauth-state.ts    # signed OAuth state (JWT) + nonce cookie
â”‚     â”œâ”€ auth.ts                 # session cookies, CSRF, login rate limiter
â”‚     â””â”€ config.ts, crypto.ts, errors.ts, http.ts, password.ts, rate-limit.ts, logger.ts
â”œâ”€ shared/                       # constants, types, zod schemas, CSV helpers (used by frontend and backend)
â”œâ”€ server/dev-server.ts          # local API + static server (npm run dev:api / npm run dev / npm start)
â”œâ”€ scripts/                      # setup:local, admin:hash, sheets:setup
â”œâ”€ tests/                        # Vitest suite (215 tests)
â””â”€ docs/                         # detailed setup, security, API and environment references
```

---

## Quick start (local)

Requirements: **Node.js 20+** (tested on Node 26), npm.

```bash
npm install
npm run setup:local
npm run dev
```

`npm run setup:local` creates a git-ignored `.env.local` with a generated admin email (`admin@digitalwave.local`), a generated strong password (printed **once**), `AUTH_SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, and `DATABASE_PROVIDER=local`. Save the printed password; only its scrypt hash is stored. Re-running it keeps existing values (the password is not printed again) â€” use `npm run setup:local -- --reset` to generate fresh local credentials if you lost them.

`npm run dev` starts:

- Vite UI on **http://localhost:5173**
- API on **http://localhost:8888** (Vite proxies `/api` to it)

Other local commands:

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server (5173) + API watcher (8888) via `concurrently` |
| `npm run dev:api` | API only on 8888 (`tsx watch server/dev-server.ts`) |
| `npm start` | Production-style check: builds must exist; serves `dist/` + API on **http://localhost:8888** |
| `npm run build` | Type-check both tsconfigs and build the SPA into `dist/` |
| `npm run typecheck` | `tsc --noEmit` for the frontend and for functions/server/scripts/tests |
| `npm test` | Run the Vitest suite once (`npm run test:watch` for watch mode) |
| `npm run admin:hash -- "password"` | Print `ADMIN_PASSWORD_HASH=...` (scrypt) for any environment |
| `npm run setup:local -- --reset` | Regenerate local-only values in `.env.local` |
| `npm run sheets:setup` | Create a Google Sheet with all tabs/headers and print env values (see below) |

Local storage lives in `.data/local-db.json` (git-ignored) and is **development only** â€” the hosted runtime refuses `DATABASE_PROVIDER=local`. Use `npm start` after `npm run build` to test the production bundle and SPA fallback locally.

First local smoke test:

1. Open http://localhost:5173, sign in with the credentials printed by `setup:local`.
2. Go to **Website Audits**, run an audit on `https://example.com` â€” you should get real fetched observations and a score.
3. Add a lead manually in **Lead CRM**, or run **Find Leads** (free OpenStreetMap works with no API key; Google Places is used instead when `GOOGLE_PLACES_API_KEY` is configured).
4. In **Email Studio**, compose from a lead, edit/approve, and try sending: without Gmail connected the send is blocked with a clear message and the draft is left untouched (no false "sent" state).

---

## Deploying to Netlify

The repository is Netlify-ready (`netlify.toml` defines build, publish dir, functions dir, API redirects, SPA fallback and security headers).

### 1. Push the code to a Git provider

Netlify â†’ **Add new site â†’ Import an existing project** â†’ pick the repository.

- Build command: `npm run build` (from `netlify.toml`)
- Publish directory: `dist`
- Functions directory: `netlify/functions`
- Node version: `20` (set in `netlify.toml`; Node 20+ works)

`vite build` runs the TypeScript check first, so a type error fails the deploy.

### 2. Configure environment variables

Netlify â†’ **Site configuration â†’ Environment variables**. At minimum for production:

| Variable | Value |
| --- | --- |
| `APP_URL` | `https://YOUR-SITE.netlify.app` (no trailing slash) |
| `ADMIN_EMAIL` | your admin sign-in email |
| `ADMIN_PASSWORD_HASH` | output of `npm run admin:hash -- "your strong password"` |
| `AUTH_SESSION_SECRET` | random string â‰¥ 32 chars (e.g. `openssl rand -base64 48`) |
| `TOKEN_ENCRYPTION_KEY` | 32-byte key, base64 or 64-char hex (`openssl rand -base64 32`) |
| `DATABASE_PROVIDER` | `google` |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | service account email |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | private key on one line with literal `\n` escapes |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | the spreadsheet ID (sheet shared with the service account as Editor) |
| `AGENCY_PORTFOLIO_URL` | `https://digitalwavesz.netlify.app` (or your override) |

Optional integrations (each is independently enabled by its variables):

- **Gmail**: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI=https://YOUR-SITE.netlify.app/api/gmail/callback`
- **Lead discovery**: free OpenStreetMap by default (no variables needed); optional `LEAD_SEARCH_PROVIDER` (`auto` / `osm` / `google_places`) and `GOOGLE_PLACES_API_KEY` for Google Places
- **Measured audit metrics**: `PAGESPEED_API_KEY`
- **AI**: `AI_PROVIDER`, `AI_MODEL`, `AI_API_KEY`, and optionally `AI_BASE_URL`

See [docs/environment-variables.md](docs/environment-variables.md) for the complete reference.

> Use **"Contains only build settings" / Functions scope** for secrets where Netlify offers scopes. Never prefix server secrets with `VITE_` â€” anything with `VITE_` is embedded in the public browser bundle. This app intentionally uses no `VITE_` variables.

### 3. Deploy and finish OAuth setup

1. Trigger the deploy. The build creates the SPA and bundles each function from `netlify/functions/*.ts`.
2. Set the production redirect URI in Google Cloud (**APIs & Services â†’ Credentials â†’ your OAuth client â†’ Authorized redirect URIs**): `https://YOUR-SITE.netlify.app/api/gmail/callback`.
3. Set `GOOGLE_REDIRECT_URI` to the same value and redeploy (env changes require a new deploy to take effect).
4. Sign in at `https://YOUR-SITE.netlify.app`, open **Integrations**, and confirm the status cards: Sheets, Gmail OAuth, Lead discovery (free OpenStreetMap or Google Places), PageSpeed, AI. Connected/not-configured states are shown explicitly.
5. Open **Settings** and verify the agency profile, signature, daily send limit and follow-up interval.

### 4. Post-deploy checklist

- [ ] `https://YOUR-SITE.netlify.app/api/auth/config` returns `admin_configured: true` and `"environment": "production"` (it never returns secrets).
- [ ] Sign-in works and session/CSRF cookies are `Secure` (your site is HTTPS).
- [ ] A manual lead create + Sheets refresh shows the row in the **Leads** tab.
- [ ] A website audit succeeds for a public site.
- [ ] Gmail shows **Connected** after the OAuth flow, and a send to yourself works end-to-end.
- [ ] `DATABASE_PROVIDER=local` is **not** set in production (the API would return `DATABASE_NOT_CONFIGURED`).
- [ ] You rotated any test values used during development.

### Serverless caveats to know before going live

- **In-memory rate limits** (login lockout, per-IP and per-account, API request limits) are per function instance. Netlify may run multiple concurrent instances, so limits are best-effort, not a global guarantee. Put Netlify/Cloudflare WAF rate limiting in front if you need hard global limits.
- **Google Sheets is not a transactional database.** Writes from one instance are serialized by a queue, and lead updates use an optimistic `updated_at` check, but concurrent writes from *different* function instances to the same rows can still race (last write wins, or a retried write). Designed for a small private team / single admin. Keep bulk operations modest. The `CrmRepository` interface (`netlify/lib/repository/types.ts`) is the seam for a future Supabase/Postgres implementation.
- **Google Sheets API latency/quotas** apply (typically 300 read requests/minute per project and 60 per user/service account; writes count against per-minute quotas too). Dashboard and list endpoints read tabs in batches to limit calls; if you hit 429/503 the client shows the error and you can retry.
- **Function timeouts**: Netlify synchronous functions have a 10 s default / 26 s max. Website audits fetch the page and run PageSpeed in parallel with bounded timeouts (page fetch ~8 s budget, PageSpeed ~8.5 s, redirects capped), well inside the limit; a slow site returns a recorded fetch error rather than hanging.
- **OAuth callback and cookies** require the site to be served at `APP_URL` (same origin as the UI). Don't mix `www` and apex origins.

---

## Integrations

### Google Sheets (CRM database)

Full step-by-step guide: **[docs/google-sheets-setup.md](docs/google-sheets-setup.md)**.

TL;DR:

1. Google Cloud project â†’ enable **Google Sheets API** (and **Google Drive API** if you want `npm run sheets:setup` to create and share the file for you).
2. Create a **service account** and a JSON key.
3. Either:
   - **Automatic:** put `GOOGLE_SERVICE_ACCOUNT_EMAIL` and `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` in `.env.local`/`.env`, run `npm run sheets:setup` (optionally set `ADMIN_EMAIL` to share the new sheet with your Google account), and copy the printed `GOOGLE_SHEETS_SPREADSHEET_ID` into your environment; or
   - **Manual:** create a blank spreadsheet, share it as **Editor** with the service account email, and set `GOOGLE_SHEETS_SPREADSHEET_ID`.
4. Set `DATABASE_PROVIDER=google`.

Tabs and columns are created automatically on first use (and missing newer columns are appended to existing headers):

| Tab | Columns |
| --- | --- |
| `Leads` | `lead_id, business_name, contact_name, email, phone, website, country, city, industry, source, place_id, audit_score, opportunity_category, priority, status, notes, created_at, updated_at, last_contacted_at, next_followup_at, opt_out, assigned_owner, qualification_json` |
| `Audits` | `audit_id, lead_id, website, http_status, https_enabled, page_title, meta_description, viewport, h1_present, image_alt_coverage, performance_score, accessibility_score, seo_score, overall_score, findings_json, recommendations_json, created_at` |
| `Emails` | `email_id, lead_id, recipient, subject, body, status, gmail_message_id, created_at, sent_at, reply_status, approved_by` |
| `Activities` | `activity_id, lead_id, activity_type, description, created_at, created_by` |
| `Settings` | `setting_key, setting_value, updated_at` (campaigns live under `crm.campaigns`, search history under `discovery.search_history`, Gmail token under `integration.gmail_oauth_token`, reply-sync state under `integration.gmail_reply_sync`) |
| `Suppression` | `email, reason, created_at` |

Notes:

- Header mapping is dynamic: columns are matched by header name, extra user columns are preserved, and column order does not matter.
- The stored Gmail token in `Settings` is ciphertext (AES-256-GCM), never plaintext.
- Never put the admin password hash or API keys in the sheet.

### Gmail OAuth 2.0

Full step-by-step guide with consent-screen and verification notes: **[docs/gmail-oauth-setup.md](docs/gmail-oauth-setup.md)**.

TL;DR:

1. Google Cloud project â†’ enable **Gmail API**.
2. OAuth consent screen: add scopes `https://www.googleapis.com/auth/gmail.send` and `https://www.googleapis.com/auth/gmail.readonly`; add your sending Google account as a **Test user** while the app is in Testing (or use an Internal app in Workspace).
3. Create an **OAuth client ID** of type *Web application* with redirect URIs:
   - `http://localhost:8888/api/gmail/callback` (local)
   - `https://YOUR-SITE.netlify.app/api/gmail/callback` (production)
4. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (or leave empty to default to `${APP_URL}/api/gmail/callback`), and `TOKEN_ENCRYPTION_KEY`.
5. In the app: **Integrations â†’ Connect Gmail** â†’ grant access. **Integrations â†’ Sync replies** uses the read-only scope to inspect threads of sent messages (max 25 sent messages per sync) and moves matching leads to `Replied` only from `New`, `Qualified` or `Contacted`.

Important: with an **External** app in **Testing** publishing status, Google expires refresh tokens after **7 days** â€” you will be asked to reconnect weekly. Publish the app (may require Google verification for the sensitive Gmail scopes) or use an Internal (Workspace) app to avoid that. The app uses only `gmail.send` and `gmail.readonly` â€” never full mailbox modify/delete scopes.

### Lead discovery: free OpenStreetMap or Google Places

**Free default (no API key, no billing):** Find Leads uses OpenStreetMap automatically whenever `GOOGLE_PLACES_API_KEY` is empty. The backend geocodes the city/country with Nominatim (`nominatim.openstreetmap.org/search`) and searches business POIs with the Overpass API (`overpass-api.de/api/interpreter`, with `overpass.kumi.systems` as fallback). It maps real OSM tags (name, address, website, phone, email, category, city, country) into discovered businesses, flags duplicates against your CRM, supports the same city/country/website/quality filters and adds leads with source `OpenStreetMap`. No ratings are available (shown as none) and OpenStreetMap coverage varies by area. Public OSM services are shared community infrastructure: searches are click-driven, cached in memory for 10 minutes, rate-limited to 30/min per admin, and sent with an identifying `User-Agent`. Details: [docs/free-lead-discovery-osm.md](docs/free-lead-discovery-osm.md). Set `LEAD_SEARCH_PROVIDER=osm` to force the free provider even if a Google key exists.

**Optional upgrade — Google Places API (New):**

1. Google Cloud project → enable **Places API (New)** and billing.
2. Create an API key, restrict it to **Places API (New)** (and optionally your server egress IPs; server-side calls carry no browser referrer).
3. Set `GOOGLE_PLACES_API_KEY` (and optionally `LEAD_SEARCH_PROVIDER=google_places` to require Google Places). When a key is set, `LEAD_SEARCH_PROVIDER=auto` (default) switches to Google Places automatically.
4. Use **Find Leads**: enter a niche (e.g. "dentists") and a location (e.g. "Austin, Texas"). The backend calls `https://places.googleapis.com/v1/places:searchText` with an explicit `X-Goog-FieldMask` (only the fields the CRM needs), `pageSize: 20`, and Google's `nextPageToken` pagination (up to 3 pages / ~60 results per search; tokens expire quickly).
5. Listings without a website are shown as **"No website listed"** (a statement about the source listing â€” not a claim that the business has no website). Each result is checked against existing leads using domain, email, phone, place ID and name+city keys; duplicates are badged and skipped on add. Search history keeps the last 20 searches. The results table can be exported to CSV client-side (with formula-injection guards).

### PageSpeed Insights (optional)

- Enable the **PageSpeed Insights API** in Google Cloud and set `PAGESPEED_API_KEY`.
- When present, every audit calls the PageSpeed Insights API (mobile strategy, performance/accessibility/best-practices/SEO categories) in parallel with the page fetch and records it as **measured** evidence. Timeouts/rate limits/errors are stored as "measured metrics unavailable", never guessed.
- When absent, measured PageSpeed scores are `null` and the audit relies on real fetched-HTML observations + clearly labelled heuristics.

### AI provider (optional)

AI is optional and every AI call has a deterministic fallback. Configure with:

| Variable | Notes |
| --- | --- |
| `AI_PROVIDER` | `openai` (or empty with `AI_API_KEY`), `openai-compatible` / `compatible`, `ollama`, or `none` |
| `AI_MODEL` | required for AI (e.g. `gpt-4o-mini`, `llama3.1:8b`) |
| `AI_API_KEY` | API key for OpenAI-compatible providers (not used by Ollama unless your endpoint requires it) |
| `AI_BASE_URL` | optional; default `https://api.openai.com/v1` for OpenAI-compatible. For Ollama default `http://localhost:11434` locally. Hosted runtimes require **HTTPS** and reject localhost. |

- **OpenAI-compatible**: POST `{AI_BASE_URL}/chat/completions` â€” set `AI_BASE_URL` to the API root (e.g. `https://api.openai.com/v1`), not the full completions path. Requests ask for a JSON object (`response_format` for `AI_PROVIDER=openai`), time out after 20 s, and validate the response before use.
- **Ollama**: POST `{AI_BASE_URL}/api/chat` with `format: "json"`; on Netlify the endpoint must be a public HTTPS URL (e.g. a secured tunnel/self-hosted proxy) â€” serverless functions cannot reach `localhost`.
- **Qualification**: deterministic baseline from the lead + latest audit evidence; AI can only refine within Â±15 points of that baseline; invalid output or failures fall back to the baseline.
- **Email generation**: the model receives an explicit facts sheet and strict rules (no invented facts, metrics, case studies, prices or deadlines; valid evidence URLs only). Output is validated; invalid or suspicious output falls back to the deterministic email. The response's `provider` field tells you whether AI or the deterministic generator produced it.
- **When AI is not configured/disabled/unreachable**: the UI shows "Deterministic mode" and all features keep working.

---

## Environment variables

The complete reference (purpose, required/optional, examples, generation commands, rotation notes) is in **[docs/environment-variables.md](docs/environment-variables.md)**; `.env.example` is the runnable template.

Quick summary:

| Group | Variables |
| --- | --- |
| App | `APP_URL`, `AGENCY_NAME`, `AGENCY_PORTFOLIO_URL` |
| Admin auth | `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `AUTH_SESSION_SECRET`, `SESSION_TTL_HOURS` |
| Google Sheets | `DATABASE_PROVIDER`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, `GOOGLE_SHEETS_SPREADSHEET_ID` |
| Gmail OAuth | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `TOKEN_ENCRYPTION_KEY` |
| Discovery | `LEAD_SEARCH_PROVIDER` (`auto` / `osm` / `google_places`), optional `GOOGLE_PLACES_API_KEY`, optional `OSM_NOMINATIM_URL` / `OSM_OVERPASS_URL` |
| Measured metrics | `PAGESPEED_API_KEY` |
| AI (optional) | `AI_PROVIDER`, `AI_MODEL`, `AI_API_KEY`, `AI_BASE_URL` |
| Local server only | `LOCAL_DATA_FILE`, `PORT`, `HOST`, `SERVE_DIST` |

Platform-provided variables (`NETLIFY`, `AWS_LAMBDA_FUNCTION_NAME`, `AWS_EXECUTION_ENV`, `CONTEXT`) are read to detect the hosted runtime and never need to be set manually.

---

## How it works

### Data model and repository abstraction

`CrmRepository` (`netlify/lib/repository/types.ts`) defines the operations used by every service: leads, audits, emails, activities, settings, suppression, plus bulk helpers. Implementations:

- `GoogleSheetsRepository` â€” production. Dynamic header mapping, schema bootstrap, per-instance serialized write queue, optimistic `expected` checks where supported, retry/backoff for transient Google API errors (429/5xx) and clear error mapping.
- `LocalJsonRepository` â€” local development only (`DATABASE_PROVIDER=local`, refused in hosted runtime).
- `MemoryRepository` â€” used by the test suite.

Services hold the business rules; handlers are thin HTTP adapters. This keeps a future Supabase/Postgres swap straightforward: implement the interface, change `getRepository()`.

### Website audit pipeline

`POST /api/website-audit` â†’ `runAndSaveAudit`:

1. **URL validation (SSRF guard)**: only `http`/`https`; ports limited to 80/443/8080/8443; credentials in URL rejected; localhost/private/internal hostnames rejected; DNS resolved and **every** resolved address must be public unicast (IPv4 and IPv6, including IPv4-mapped); DNS timeout 4 s.
2. **Guarded fetch**: uses `undici` with a custom pinned-address agent, sends a descriptive User-Agent, follows at most 5 redirects and **re-validates every redirect target** through the same SSRF guard, caps body at 2 MB and total time at ~8 s. HTTP errors still produce a report; unreachable sites record the fetch error.
3. **HTML observations** (Cheerio, no JS execution): doctype, title, meta description, H1s, canonical, robots, Open Graph/social tags, viewport, responsive images (`srcset`/`sizes`/`<picture>`), media queries, legacy plugins, `lang`, image alt coverage, form labels, empty links, heading hierarchy, skip link, e-commerce signals (cart/checkout links, store platform markers, product/payment markers), contact visibility, navigation, legacy markup.
4. **Measured PageSpeed** (if `PAGESPEED_API_KEY`): performance/accessibility/best-practices/SEO scores, LCP, CLS, TBT-style diagnostics, opportunities â€” labelled `measured`.
5. **Scoring**: each of 29 checks has a weight and category; categories are weighted **Technical 25% Â· SEO 20% Â· Mobile 15% Â· Accessibility 15% Â· E-commerce 10% Â· Design & conversion 15%**. Missing signals are reported as unknown/skipped, never guessed. The audit stores findings, evidence strings, category scores, overall score, and prioritized recommendations with effort/impact.
6. **Lead update**: audit score and opportunity category are written by the audit/qualification pipeline (not by manual lead edits), and leads linked by exact domain are attached automatically; you can attach/detach an audit to a lead from the audit detail view.

### Lead qualification

- **Auto** (`POST /api/ai/qualify` with `{ lead_id, mode: "auto" }`): deterministic evidence-only baseline from the lead + latest/linked audit, optionally refined by AI within Â±15 points; category from `REDESIGN_REQUIRED`, `NEW_WEBSITE_OPPORTUNITY`, `ECOMMERCE_OPPORTUNITY`, `PERFORMANCE_IMPROVEMENT`, `LOW_PRIORITY`; stores score, confidence, evidence, opportunities, recommended services and adjustments.
- **Manual** (`mode: "manual"`, score 0â€“100 + reason): records the override and adjustment history. Audit score and qualification are separate fields â€” a manual qualification never rewrites the audit score.

### Email safety model

Draft lifecycle: `draft â†’ approved â†’ sending â†’ sent` (or `failed`).

Every send through `POST /api/gmail/send` (`{ email_id, confirm: true }`) is checked in order:

1. **Explicit confirmation** (`confirm: true`, and the UI requires a confirmation dialog) â€” otherwise `400`.
2. Already sent (`EMAIL_ALREADY_SENT`) / already sending (`EMAIL_SENDING_IN_PROGRESS`) â€” `409`.
3. Draft must be **approved** â€” `EMAIL_NOT_APPROVED` `422`. Editing an approved draft (subject, body or recipient) resets it to `draft`.
4. Recipient must not be on the **suppression list** â€” `RECIPIENT_SUPPRESSED` `409`.
5. Lead must exist and not be opted out â€” `LEAD_NOT_FOUND` `422`, `LEAD_OPTED_OUT` `409`.
6. Gmail must be configured, connected and grant send scope â€” `GMAIL_NOT_CONFIGURED`, `GMAIL_NOT_CONNECTED`, `GMAIL_SEND_SCOPE_MISSING` `422`.
7. **Daily send limit** (default 40, setting `daily_send_limit`, counts sent today in UTC + in-flight) â€” `DAILY_SEND_LIMIT_REACHED` `429`.
8. **Duplicate protection**: identical content already sent to the same recipient, or another send in flight for the same lead â€” `409`.
9. Optimistic claim (`status=sending`) â†’ Gmail API send â†’ mark `sent`, record `gmail_message_id`, update lead `last_contacted_at`, move `New` â†’ `Contacted`, schedule a follow-up if none exists (using `default_followup_days`), and log activity. Failures mark the email `failed`, log the reason, and return an error; a `failed` email is not auto-resent.

Limits and safety notes:

- The existing sent/failed email record is never silently overridden; a failed send must be reviewed (edit â†’ approve) before another attempt.
- Follow-up scheduling only records a date; **no email is ever sent automatically**. Every outgoing message is generated/edited, approved and confirmed by the user.
- The daily send limit is enforced per repository (workspace) based on stored `sent_at` timestamps; because Sheets isn't transactional, two instances sending at the exact same moment could exceed it by the number of in-flight requests. In-flight emails count toward the limit, and duplicate detection blocks a second in-flight send to the same lead.

---

## Daily workflow

1. **Find Leads** â€” search a niche + location, review discovered businesses (with badges for no website listed, already in CRM, audit score), add selected or all non-duplicates to the CRM. Or add/import leads directly in **Lead CRM**.
2. **Website Audits** â€” run an audit for a lead's site; inspect evidence, measured metrics, category scores, recommendations. Link it to the lead if not auto-linked. Use **Qualify** (auto or manual) to set the opportunity score/category.
3. **Lead CRM** â€” filter by status/category/priority/industry, use table or kanban, open a lead to see the full timeline, edit, schedule follow-ups, delete. CSV import validates rows, flags duplicates, and reports skipped rows; CSV export streams a formula-safe CSV.
4. **Email Studio** â€” choose a lead and generate a draft (evidence-grounded, optional AI, style/type options, subject suggestions), edit, save, **Approve**, then **Send** with explicit confirmation. Status badges reflect draft/approved/sending/sent/failed. Sync replies after sending.
5. **Follow-ups** â€” work the buckets (all, upcoming, overdue, today, unscheduled active leads); snooze, complete (schedules the next follow-up using the default interval), reschedule, cancel, or jump to a draft email.
6. **Campaigns** â€” lightweight grouping with target industry and status; computed stats show matching leads, qualified leads, emails sent and replies; "View leads" filters the CRM by the campaign industry. Campaigns do not send anything by themselves.
7. **Integrations / Settings** â€” check status cards, connect/disconnect/revoke Gmail, sync replies, manage suppression list, agency profile, signature, reply-to, default follow-up days and daily send limit.

---

## API overview

Full table with methods, bodies, responses and error codes: **[docs/api-routes.md](docs/api-routes.md)**.

Conventions:

- Every function returns JSON `{ "success": boolean, "data": T | null, "error": { "code": string, "message": string, "details"?: unknown } | null }`, except `GET /api/leads/export` (CSV attachment) and the Gmail OAuth callback (302 redirect).
- All routes except `/api/auth/login`, `/api/auth/logout`, `/api/auth/config`, and `/api/gmail/callback` require a valid session cookie. Cookie-authenticated unsafe methods (`POST`/`PATCH`/`PUT`/`DELETE`) also require the `x-csrf-token` header to match the session CSRF claim (and the readable `dw_csrf` cookie when present).
- IDs are passed as query/path parameters forwarded by `netlify.toml` (e.g. `/api/leads/:id?â€¦` â†’ `leads?id=:id`), and the local dev server mirrors those redirects.
- Rate limits (per session/email or per IP, per function instance): login lockout 5 failures/15 min, global authenticated 900 req/min, lead import 12/min, audit 20/min, Places search 30/min, AI 40/min, Gmail send 30/min, Gmail reply sync 10/min, bulk lead update 30/min, lead delete 60/min, suppression delete 60/min.
- Request bodies must be `Content-Type: application/json` (except empty bodies); default size limit 1 MB (CSV import JSON 2 MB).

Route summary (39 API redirects â†’ 29 functions):

| Area | Routes |
| --- | --- |
| Auth | `POST /api/auth/login` Â· `POST /api/auth/logout` Â· `GET /api/auth/session` Â· `GET /api/auth/config` |
| Leads | `GET/POST /api/leads` Â· `GET/PATCH/PUT/DELETE /api/leads/:id` Â· `POST /api/leads/bulk` Â· `POST /api/leads/import` Â· `GET /api/leads/export` |
| Discovery | `GET /api/lead-search` Â· `GET/DELETE /api/lead-search/history` |
| Audits | `POST /api/website-audit` Â· `GET /api/audits` Â· `GET/PATCH/PUT /api/audits/:id` |
| AI | `POST /api/ai/qualify` Â· `POST /api/ai/generate-email` |
| Email drafts | `GET/POST /api/emails` Â· `GET/PATCH/PUT/DELETE /api/emails/:id` |
| Gmail | `POST/GET /api/gmail/connect` (alias `POST /api/gmail/auth-url`) Â· `GET /api/gmail/callback` Â· `GET /api/gmail/status` Â· `POST /api/gmail/send` Â· `POST /api/gmail/disconnect` Â· `POST /api/gmail/revoke` Â· `POST /api/gmail/sync-replies` |
| Follow-ups | `GET /api/followups` Â· `GET/PATCH/PUT /api/followups/:id` |
| Campaigns | `GET/POST /api/campaigns` Â· `GET/PATCH/PUT/DELETE /api/campaigns/:id` |
| Dashboard | `GET /api/dashboard/stats` Â· `GET /api/activities` |
| Settings & suppression | `GET /api/settings` Â· `PUT/POST /api/settings/update` Â· `GET/POST/DELETE /api/suppression` |
| Integrations | `GET /api/integrations/status` |

---

## Security summary

Full checklist with verification steps: **[docs/security-checklist.md](docs/security-checklist.md)**. Highlights:

- **Admin auth**: single admin configured via env; scrypt password hashing (`N=16384, r=8, p=1`, 64-byte key, per-hash salt); no default/hardcoded password; unconfigured env reports `ADMIN_NOT_CONFIGURED` and refuses login; constant-time verification and non-enumerating invalid-credential errors.
- **Sessions**: signed JWT (HS256) in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` on HTTPS requests/origin; 8 h default TTL (1â€“72 h); expiry/jti validated on every request.
- **CSRF**: per-session random CSRF claim, readable `dw_csrf` cookie, `x-csrf-token` header required for unsafe methods; mismatch returns `403 CSRF_FAILED`.
- **Login rate limiting**: 5 failed attempts in 15 minutes locks both the IP and the account email key for 15 minutes (`429 LOGIN_RATE_LIMITED`). Failed attempts are logged without the password.
- **Gmail tokens**: OAuth 2.0 authorization-code flow with `access_type=offline`, `prompt=consent`; state is a short-lived (10 min) signed JWT bound to the admin email + nonce in an HttpOnly cookie; tokens encrypted at rest with AES-256-GCM; never returned to the browser, never stored in localStorage, never logged; disconnect deletes the stored token; revoke also calls Google's revocation endpoint.
- **SSRF-safe audits**: protocol/port/hostname allow-listing, DNS resolution to public unicast only, per-redirect re-validation, pinned-IP fetcher, 2 MB/8 s limits, max 5 redirects, no cookies/auth forwarded.
- **Least privilege**: Gmail scopes only `gmail.send` + `gmail.readonly`; Places field mask limits returned data; Sheets service account should only have access to the CRM spreadsheet.
- **Output handling**: React escaping, zod validation on every write, CSV formula-injection sanitizing for exports, no `dangerouslySetInnerHTML`, `Content-Security-Policy` and security headers in `netlify.toml` (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS, COOP).
- **AI safety**: prompts forbid invented facts; outputs are schema-validated and checked against evidence; deterministic fallback on any failure; AI keys stay server-side.
- **Logging**: structured JSON logs with request context; secrets/passwords/tokens/keys are never logged; user-supplied text is truncated in logs.

---

## Tests and verification

```bash
npm test          # 12 test files, 215 tests (Vitest)
npm run typecheck # both tsconfigs
npm run build     # typecheck + vite build
```

Coverage highlights (`tests/`):

- `auth.test.ts` â€” scrypt hashing, password policy, session JWT creation/expiry/tamper, cookie flags, CSRF, login lockout.
- `api-auth.test.ts` â€” end-to-end handler flow through the real envelope: unauthenticated 401s, CSRF failures, login/logout, leads CRUD (`PATCH`/`DELETE /api/leads/:id`, missing ID â†’ 400, wrong method â†’ 405) + duplicate detection + import/export, audit attach, AI email fallback, settings, suppression, campaigns, Gmail send guard order.
- `followups.test.ts` â€” follow-up buckets/counts (UTC day boundaries, closed leads excluded, `unscheduled` = contacted/replied without a date), complete â†’ next follow-up using `default_followup_days`, cancel, snooze, reschedule, closed/unknown lead errors.
- `leads.test.ts` â€” create/update/delete, duplicate keys (place ID, domain, email, phone, name+city), bulk updates, CSV export/import, follow-up scheduling, opt-out suppression.
- `ssrf.test.ts` â€” URL parsing, private/loopback/link-local/metadata/IPv6 blocking, DNS failures, redirect re-validation, body/time limits, pinned fetcher.
- `scoring.test.ts` â€” audit scoring transparency, category weights, missing-data handling, recommendation generation, e-commerce signals, PageSpeed separation.
- `ai.test.ts` â€” JSON extraction from plain/fenced/prose output, endpoint construction for OpenAI-compatible/Ollama, key handling, error/timeout fallbacks.
- `email-generator.test.ts` â€” deterministic email grounding, honorific-aware greeting, signature de-duplication, AI validation/fallback, subject suggestions.
- `oauth-state.test.ts` â€” OAuth state signing, expiry, tamper, nonce mismatch, user binding.
- `send-workflow.test.ts` â€” draft â†’ approve â†’ confirm â†’ send workflow, every block code, in-flight claim, failure handling, daily limit, duplicate-send prevention.
- `sheets.test.ts` â€” Google Sheets repository header mapping, schema bootstrap, retries/backoff, error mapping, optimistic checks, deletion via row search.

Additional manual verification performed during development (reproducible):

- Local API smoke against `npm start` â€” auth, sessions, CSRF, lead create/update/delete, deterministic AI email, live audit of `https://example.com` (29 checks, real fetched observations).
- Extended lifecycle smoke â€” settings round-trip, follow-up schedule/snooze, audit attach, auto/manual qualification, draft â†’ approve â†’ edit-reset â†’ delete, send guard rails with no Gmail connected, suppression, campaigns, dashboard stats, Places/Gmail configuration errors.
- Headless Chrome UI pass across all sidebar pages at desktop/tablet/mobile widths with zero console/runtime errors and no horizontal overflow.

---

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| Login returns `ADMIN_NOT_CONFIGURED` / auth config shows setup hint | `ADMIN_EMAIL` or `ADMIN_PASSWORD_HASH` missing/invalid. Run `npm run admin:hash -- "password"`, set env vars, restart/redeploy. |
| `AUTH_SESSION_SECRET is not configured` / 503 `AUTH_NOT_CONFIGURED` | Set `AUTH_SESSION_SECRET` to a random string â‰¥ 32 chars. |
| API says `DATABASE_NOT_CONFIGURED` | Set `DATABASE_PROVIDER=google` plus the three Google Sheets variables, and make sure the sheet is shared with the service account (or run `npm run sheets:setup`). On Netlify, `DATABASE_PROVIDER=local` is rejected. |
| `GMAIL_NOT_CONFIGURED` when connecting/sending | Missing `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, or `TOKEN_ENCRYPTION_KEY` â€” check the `missing` details from the API/Integrations page. |
| OAuth callback redirects to `/integrations?gmail=error&reason=...` | `access_denied` = consent not granted; `session_expired` = session expired mid-flow (sign in again); `OAUTH_STATE_*` = state/cookie mismatch/expired (start again; ensure `APP_URL` matches the origin); `oauth_failed`/`GMAIL_TOKEN_EXCHANGE_FAILED` = client ID/secret/redirect URI mismatch or API not enabled. |
| Gmail disconnects after ~7 days | External OAuth app in **Testing** expires refresh tokens after 7 days. Publish the app or use an Internal app (Workspace), then reconnect. |
| `GMAIL_NOT_CONNECTED` / `GMAIL_READ_SCOPE_MISSING` / `GMAIL_SEND_SCOPE_MISSING` | Connect Gmail in Integrations; if scopes were previously denied or changed, disconnect (or revoke) and reconnect to grant both scopes. |
| `PLACES_NOT_CONFIGURED` | `LEAD_SEARCH_PROVIDER=google_places` is set without a key. Add `GOOGLE_PLACES_API_KEY` (enable **Places API (New)**), or set `LEAD_SEARCH_PROVIDER=auto`/`osm` to use the free OpenStreetMap provider. |
| `OSM_RATE_LIMITED` / `OSM_UNREACHABLE` / `OSM_QUERY_FAILED` | Free OpenStreetMap provider is busy or rate-limited; retry after a minute or narrow the search to one city. Results are cached for 10 minutes per function instance. |
| `OSM_LOCATION_NOT_FOUND` | Check the city/country spelling or try a nearby larger city. |
| Audit fetch fails for a valid site | Site blocks bots, times out (>8 s), serves >2 MB HTML, too many redirects, or resolves to a private IP (blocked by design). The audit records the specific fetch error. |
| Audit shows "measured metrics unavailable" | `PAGESPEED_API_KEY` not set, PageSpeed quota/rate limit, or the URL cannot be analyzed by PageSpeed. Heuristic checks still run. |
| Email send returns `EMAIL_NOT_APPROVED` | Click **Approve** first; editing an approved draft resets it to draft. |
| Email send returns `DAILY_SEND_LIMIT_REACHED` | Today's (UTC) sends + in-flight reached `daily_send_limit` (default 40). Raise it in Settings or wait for the next UTC day. |
| `DUPLICATE_EMAIL_SENT` / `EMAIL_ALREADY_SENT` | Identical content was already sent to the recipient, or the email is already sent. Create a new draft/follow-up (changing only the subject is enough for the duplicate-content rule, but avoid spamming). |
| Netlify function logs "Task timed out" on audits | Slow target site + PageSpeed; the code bounds both (â‰ˆ8â€“8.5 s) â€” usually only on very slow sites or cold starts. Retry or remove `PAGESPEED_API_KEY` for unreliable targets. |
| Rate-limit inconsistency across requests | In-memory limiters are per function instance. Expected in serverless; add platform-level WAF rate limiting if you need strict global limits. |

---

## Documentation index

- [docs/netlify-deploy-guide.md](docs/netlify-deploy-guide.md) — Roman Urdu step-by-step Netlify deploy guide: site import, secrets, Google Cloud setup, env vars and post-deploy verification.
- [docs/free-lead-discovery-osm.md](docs/free-lead-discovery-osm.md) — Roman Urdu guide to free lead discovery with OpenStreetMap (no Google Places API key or billing needed).
- [docs/environment-variables.md](docs/environment-variables.md) — every environment variable, required/optional, generation and rotation.
- [docs/google-sheets-setup.md](docs/google-sheets-setup.md) â€” service account, sharing, `sheets:setup`, tabs/headers, quotas and caveats.
- [docs/gmail-oauth-setup.md](docs/gmail-oauth-setup.md) â€” Google Cloud OAuth client, consent screen, scopes, verification/testing-mode notes, token handling, reply sync.
- [docs/security-checklist.md](docs/security-checklist.md) â€” deployment security checklist and verification commands.
- [docs/api-routes.md](docs/api-routes.md) â€” full API route reference, error envelope, common error codes.
- [`.env.example`](.env.example) â€” environment template.

---

Built as a private internal tool for DigitalWave. Keep the repository private â€” it contains the full application source and integration wiring, though no credentials.
