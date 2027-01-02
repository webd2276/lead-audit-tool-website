# API routes

All backend endpoints are Netlify Functions v2 (`netlify/functions/*.ts`) that delegate to shared handlers in `netlify/lib/api/handlers.ts`. The local dev server (`server/dev-server.ts`) imports the same handlers and mirrors the redirects in `netlify.toml`, so behaviour is identical locally and on Netlify.

---

## Conventions

### Response envelope

Every JSON response uses:

```json
{
  "success": true,
  "data": { "...": "endpoint specific" },
  "error": null
}
```

```json
{
  "success": false,
  "data": null,
  "error": { "code": "VALIDATION_ERROR", "message": "…", "details": { "issues": [] } }
}
```

Exceptions:

- `GET /api/leads/export` returns `text/csv` as an attachment.
- `GET /api/gmail/callback` returns a `302` redirect to `/integrations?gmail=connected` or `/integrations?gmail=error&reason=…`.

### Authentication and CSRF

| Route | Auth |
| --- | --- |
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/config` | Public |
| `GET /api/gmail/callback` | Public route, but requires a valid admin session cookie **and** a valid signed OAuth `state` + nonce cookie |
| Everything else | Valid `dw_session` cookie (signed JWT) |

For cookie-authenticated `POST`, `PATCH`, `PUT`, `DELETE` requests the header `X-CSRF-Token` must equal the session's `csrf_token` (from login/session response). Missing/mismatched token → `403 CSRF_FAILED`.

### Request bodies and methods

- Body-bearing requests must send `Content-Type: application/json` (otherwise `415 UNSUPPORTED_MEDIA_TYPE`). Empty body → `400 EMPTY_BODY`; invalid JSON → `400 INVALID_JSON`; invalid or missing fields → `400 VALIDATION_ERROR` with `details.issues`. Unrecognized keys are dropped by the zod schemas, and server-managed fields (record IDs, timestamps, audit scores, opportunity category, qualification data) are not accepted in create/update bodies.
- Max body size: **1 MB** by default; **2 MB** for `POST /api/leads/import`.
- Wrong method on a known route → `405 METHOD_NOT_ALLOWED`.
- IDs are passed through `netlify.toml` query redirects (`/api/leads/:id` → `/.netlify/functions/leads?id=:id`). `PATCH`/`PUT` bodies do **not** carry the ID; missing ID → `400 MISSING_ID`.

### Rate limits (in-memory, per function instance)

| Scope | Limit | Applies to |
| --- | --- | --- |
| `api` (global, per admin) | 900 req / 60 s | Every authenticated request |
| Login (`ip:` and `email:` keys) | 5 failures → 15 min lock, 15 min window | `POST /api/auth/login` |
| `leads-import` | 12 / 60 s | `POST /api/leads/import` |
| `leads-bulk` | 30 / 60 s | `POST /api/leads/bulk` |
| `leads-delete` | 60 / 60 s | `DELETE /api/leads/:id` |
| `suppression-delete` | 60 / 60 s | `DELETE /api/suppression` |
| `website-audit` | 20 / 60 s | `POST /api/website-audit` |
| `lead-search` | 30 / 60 s | `GET /api/lead-search` |
| `ai-qualify` | 40 / 60 s | `POST /api/ai/qualify` |
| `ai-email` | 40 / 60 s | `POST /api/ai/generate-email` |
| `gmail-send` | 30 / 60 s | `POST /api/gmail/send` |
| `gmail-sync` | 10 / 60 s | `POST /api/gmail/sync-replies` |

Exceeded → `429 RATE_LIMITED` with `details.retry_after_seconds`.

### Common error codes

| HTTP | Code | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | zod validation failed (details contain field issues) |
| 400 | `INVALID_JSON`, `EMPTY_BODY`, `MISSING_ID`, `MISSING_EMAIL`, `SEND_CONFIRMATION_REQUIRED` | Malformed request |
| 401 | `UNAUTHENTICATED`, `SESSION_EXPIRED`, `INVALID_SESSION` | Missing/expired/tampered session |
| 403 | `CSRF_FAILED` | Missing or mismatched CSRF token |
| 404 | `LEAD_NOT_FOUND`, `AUDIT_NOT_FOUND`, `EMAIL_NOT_FOUND`, `CAMPAIGN_NOT_FOUND`, `FOLLOWUP_NOT_FOUND`, `ROUTE_NOT_FOUND` | Resource missing |
| 409 | `DUPLICATE_LEAD`, `LEAD_CONFLICT`, `EMAIL_CONFLICT`, `EMAIL_ALREADY_SENT`, `EMAIL_SENDING_IN_PROGRESS`, `DUPLICATE_EMAIL_SENT`, `RECIPIENT_SUPPRESSED`, `LEAD_OPTED_OUT`, `EMAIL_NOT_DELETABLE` | Conflicts / policy blocks |
| 422 | `EMAIL_NOT_APPROVED`, `EMAIL_NOT_SENDABLE`, `GMAIL_NOT_CONFIGURED`, `GMAIL_NOT_CONNECTED`, `GMAIL_SEND_SCOPE_MISSING`, `GMAIL_READ_SCOPE_MISSING`, `GMAIL_RECONNECT_REQUIRED`, `GMAIL_*` | Business rule violation |
| 429 | `RATE_LIMITED`, `LOGIN_RATE_LIMITED`, `DAILY_SEND_LIMIT_REACHED` | Limit reached |
| 500 | `INTERNAL_ERROR`, `GOOGLE_SHEETS_ERROR` | Unexpected server error |
| 502/503 | `SHEETS_*`, `DATABASE_NOT_CONFIGURED`, `ADMIN_NOT_CONFIGURED`, `AUTH_NOT_CONFIGURED`, `PLACES_NOT_CONFIGURED`, `GMAIL_NOT_CONFIGURED` (connect), `AI_*` | Configuration / upstream availability |

Validation error details look like `{ "issues": [{ "path": "email", "message": "Enter a valid email address" }] }`.

---

## Auth

| Method & path | Auth | Request | Response `data` |
| --- | --- | --- | --- |
| `POST /api/auth/login` | Public | `{ "email": string, "password": string }` | `{ user: { email, role: "admin" }, expires_at, csrf_token, app_name }` + sets `dw_session` (HttpOnly) and `dw_csrf` cookies. Invalid email or password → `401 INVALID_CREDENTIALS` (same message for unknown email and wrong password); missing admin config → `503 ADMIN_NOT_CONFIGURED`; lockout (5 failures / 15 min, IP + account key) → `429 LOGIN_RATE_LIMITED` with `details.retry_after_seconds`. |
| `POST /api/auth/logout` | Public | — | `{ logged_out: true }` + clears cookies. |
| `GET /api/auth/session` | Session | — | Same shape as login `data`. |
| `GET /api/auth/config` | Public | — | `{ app_name, environment, admin_configured, setup_hint, has_session_cookie }` — never contains secrets. |

## Leads

| Method & path | Request | Response `data` | Notes |
| --- | --- | --- | --- |
| `GET /api/leads` | Query: `page` (1+), `pageSize` (1–200, default 25), `search`, `status`, `category`, `priority`, `industry`, `owner`, `sortBy` (`created_at`,`updated_at`,`business_name`,`audit_score`,`status`,`next_followup_at`,`last_contacted_at`), `sortDir` (`asc`/`desc`) | `{ items: Lead[], total, page, pageSize, totalPages, statusCounts }` | `statusCounts` counts all matching leads ignoring the `status` filter. |
| `GET /api/leads/:id` | — | `{ lead, audits: Audit[], emails: EmailDraft[], activities: Activity[] }` | Lead detail bundle. |
| `POST /api/leads` | `leadCreate`: `business_name` (req), `email` (valid email or empty), `website` (http/https URL or empty), `industry` (default `Other`), `source` (default `Manual`), `status` (default `New`), `priority` (default `null`), `notes` (default `''`), `opt_out` (default `false`), optional `contact_name`, `phone`, `country`, `city`, `place_id`, `next_followup_at`, `assigned_owner` | `201 { lead }` | Duplicate keys (place ID, email, normalized website domain, phone, name+city) → `409 DUPLICATE_LEAD` with `details.existing_lead_id`. A lead created with `opt_out: true` and an email is added to the suppression list. |
| `PATCH` / `PUT /api/leads/:id` | Any subset of the update fields (`business_name`, `contact_name`, `email`, `phone`, `website`, `country`, `city`, `industry`, `source`, `priority`, `status`, `notes`, `next_followup_at`, `opt_out`, `assigned_owner`); non-empty required | `{ lead }` | `audit_score`, `opportunity_category`, `place_id`, `qualification` cannot be edited manually (ignored/rejected). Setting status `Qualified`/`Contacted`/`Replied` etc. is a plain status change; setting `opt_out: true` adds the email to suppression. Status `Replied` also marks the latest sent email as replied. |
| `DELETE /api/leads/:id` | — | `{ deleted: true, lead_id }` | Related audits/emails are retained in storage for reporting (history), activities get a `lead_deleted` entry. |
| `POST /api/leads/bulk` | `{ ids: string[] (1–200), status: LeadStatus }` | `{ updated, leads }` | Unknown IDs are ignored; none valid → `404 LEAD_NOT_FOUND`. |
| `POST /api/leads/import` | `{ rows: LeadCreate[], source? }` (1–500 rows) | `{ imported, skipped, imported_leads, skipped_rows: [{ row, business_name, reason, existing_lead_id? }] }` | Validates each row, skips duplicates/invalid rows with reasons; row numbers are spreadsheet-style (row 1 = header). |
| `GET /api/leads/export` | Same filters as `GET /api/leads` (paging ignored) | CSV attachment `leads-export-YYYY-MM-DD.csv` | Formula-injection guarded (`= + - @ tab CR` prefixed with `'`). |

**Lead statuses:** `New`, `Qualified`, `Contacted`, `Replied`, `Interested`, `Meeting Scheduled`, `Proposal Sent`, `Won`, `Lost` (see `shared/constants.ts`). Moving a lead to `Replied` or later marks its latest sent email as replied; setting `Won`/`Lost` via bulk update clears the follow-up date.
**Opportunity categories:** `REDESIGN_REQUIRED`, `NEW_WEBSITE_OPPORTUNITY`, `ECOMMERCE_OPPORTUNITY`, `PERFORMANCE_IMPROVEMENT`, `LOW_PRIORITY`.
**Priorities:** `High`, `Medium`, `Low`.

## Lead discovery (free OpenStreetMap or Google Places API New)

The active provider is chosen by `LEAD_SEARCH_PROVIDER` (`auto` default: Google Places if `GOOGLE_PLACES_API_KEY` is set, otherwise free OpenStreetMap; `osm`; `google_places`).

| Method & path | Request | Response `data` |
| --- | --- | --- |
| `GET /api/lead-search` | Query: `niche` (≤100), `category` (≤100), `business_name` (≤120), `city` (≤100), `country` (≤100), `website_filter` (`any`/`has_website`/`no_website_listed`), `website_quality` (`any`/`needs_audit`/`weak`/`fair`/`strong`), `pageToken`, `page` (1–50), `history` (`0`/`1`) | `{ items: DiscoveredBusiness[], next_page_token, page, returned, total_available, filters_echo, duplicates_in_page, source: "google_places" \| "openstreetmap", notice }`. Each item: `{ place_id, business_name, category, address, website, phone, email, map_url, rating, rating_count, country, city, industry, website_listing: "listed" \| "not_listed", existing_lead_id, existing_audit_score }`. OpenStreetMap items have `place_id` like `osm:node/123`, null ratings and an OpenStreetMap `map_url`; Google items use their Places ID and a Google Maps `map_url`. `LEAD_SEARCH_PROVIDER=google_places` without a key → `503 PLACES_NOT_CONFIGURED`. At least one search criterion is required (`400 VALIDATION_ERROR`). |
| `GET /api/lead-search/history` | — | `{ items: SearchHistoryEntry[] }` (last 20, newest first) |
| `DELETE /api/lead-search/history` | — | `{ cleared: true }` |

`website_listing: "not_listed"` means the source (OpenStreetMap or Google Places) returned no website link — the UI labels it "No website listed" and it is not proof the business has no website. Results already in the CRM carry `existing_lead_id` (and `existing_audit_score`) and the UI blocks adding them again. Free-provider errors: `OSM_LOCATION_NOT_FOUND` (422), `OSM_RATE_LIMITED` / `OSM_UNREACHABLE` / `OSM_REQUEST_FAILED` / `OSM_QUERY_FAILED` (502).

## Website audits

| Method & path | Request | Response `data` | Notes |
| --- | --- | --- | --- |
| `POST /api/website-audit` | `{ url: string, lead_id?: string \| null }` | `201 { audit: Audit }` | URL must be `http(s)`, public host, allowed ports; invalid/blocked URL → `400 INVALID_URL` / `URL_NOT_ALLOWED`. Fetch/SSRF failures are recorded in the audit (or rejected before fetch for disallowed URLs). If `lead_id` omitted, a lead with the same website domain is attached automatically. |
| `GET /api/audits` | Query: `page`, `pageSize` (1–100, default 12), `search`, `lead_id`, `sortDir` | `{ items: AuditListItem[], total, page, pageSize, totalPages }` | `AuditListItem` = audit metadata + `critical_count`, `top_priority`, `pagespeed_available`, `category_scores: [{ key, label, score }]`. |
| `GET /api/audits/:id` | — | `{ audit: Audit }` | Full audit including `findings`, `recommendations`, `scoring` breakdown, measured PageSpeed block and observed HTML data. |
| `PATCH` / `PUT /api/audits/:id` | `{ lead_id: string \| null }` | `{ audit }` | Attach/detach the audit to/from a lead. |

## AI

| Method & path | Request | Response `data` |
| --- | --- | --- |
| `POST /api/ai/qualify` | Auto: `{ lead_id, audit_id?: string \| null }` (mode omitted or `"auto"`). Manual: `{ mode: "manual", lead_id, score: 0–100, category?, reason: 3–500 chars }` | `{ lead, qualification }` where `qualification` is `{ score, category, confidence: "high" \| "medium" \| "low", evidence[], opportunities[], recommended_services[], reasoning, provider: "ai" \| "deterministic", model, scored_at, baseline_score?, adjustments?: [{ date, from_score, to_score, from_category, to_category, reason, by }] }`. AI output is optional and clamped to ±15 of the deterministic baseline; failures fall back silently with `provider: "deterministic"`. Manual qualification never changes `audit_score`. |
| `POST /api/ai/generate-email` | `{ lead_id, audit_id?: string \| null, style?: "professional" \| "friendly" \| "short" \| "consultative" (default "professional"), email_type?: "initial" \| "followup" (default "initial"), mode?: "full" \| "subjects" (default "full"), additional_context?: string (≤500) }` | `mode: "full"` (default): `{ subject, body, provider: "ai" \| "deterministic", model, style, email_type, notice, evidence_used[] }`. `mode: "subjects"`: `{ subjects: string[], provider, model, notice }`. Does not save a draft — use `POST /api/emails`. |

Both routes are rate-limited at 40/min. `generate-email` never invents facts: the deterministic generator uses only the lead record, audit evidence and Settings (agency name, signature, portfolio). If AI is disabled, fails or returns output that fails validation, the response has `provider: "deterministic"` and a `notice` explaining why. The result is not saved — pass it to `POST /api/emails` to create a draft.

## Email drafts

| Method & path | Request | Response `data` | Notes |
| --- | --- | --- | --- |
| `GET /api/emails` | Query: `page`, `pageSize` (1–100, default 30), `status` (`draft`/`approved`/`sending`/`sent`/`failed`), `search`, `lead_id` | `{ items: EmailDraft[], total, page, pageSize, totalPages }` | |
| `GET /api/emails/:id` | — | `{ email: EmailDraft }` | |
| `POST /api/emails` | `{ lead_id?: string \| null, recipient, subject (≤200), body (≤20000) }` | `201 { email }` | Always created as `status: "draft"`. |
| `PATCH` / `PUT /api/emails/:id` | Any of `recipient`, `subject`, `body`, `status: "draft" \| "approved"` | `{ email }` | Editing content of an approved draft resets it to `draft` (re-approval required). `sent` is not writable; `sending`/`sent` drafts cannot be edited or deleted (`409 EMAIL_NOT_EDITABLE` / `EMAIL_NOT_DELETABLE`). Editing content of an approved draft, or setting `status: "approved"`, records `approved_by`. |
| `DELETE /api/emails/:id` | — | `{ deleted: true, email_id }` | Only `draft`, `approved`, `failed` drafts can be deleted. |

`EmailDraft`: `{ email_id, lead_id, recipient, subject, body, status, gmail_message_id, created_at, sent_at, reply_status: "none" \| "replied", approved_by }`.

## Gmail

| Method & path | Request | Response `data` | Notes |
| --- | --- | --- | --- |
| `POST /api/gmail/connect` (aliases: `GET /api/gmail/connect`, `POST /api/gmail/auth-url`) | — | `{ url, expires_at, redirect_uri }` + `Set-Cookie: dw_oauth_state` (HttpOnly, ~10.5 min) | `url` is Google's consent URL with `gmail.send` + `gmail.readonly`, `access_type=offline`, `prompt=consent`, signed `state` (10 min JWT). Not configured → `503 GMAIL_NOT_CONFIGURED` with `details.missing`. |
| `GET /api/gmail/callback` | Query: `code`, `state` (or `error`) | `302` to `/integrations?gmail=connected` or `/integrations?gmail=error&reason=…` | Verifies session + signed state + nonce cookie, exchanges code, stores AES-256-GCM encrypted token in Settings. Error reasons: `access_denied`, `google_error`, `missing_code`, `session_expired`, `OAUTH_STATE_*`, `GMAIL_TOKEN_EXCHANGE_FAILED`, `oauth_failed`, etc. |
| `GET /api/gmail/status` | — | `GmailStatus`: `{ configured, connected, email, scopes[], connected_at, connected_by, has_refresh_token, invalid, can_send, can_read_replies, last_reply_sync_at, last_reply_sync_result, missing_config[] }` | Never returns tokens. |
| `POST /api/gmail/send` | `{ email_id, confirm: true }` | `{ email: EmailDraft, lead_status_updated: boolean }` | See guard order below. |
| `POST /api/gmail/disconnect` | — | `{ disconnected: true, revoked: false, warned: false }` | Deletes the stored token; sent history remains. |
| `POST /api/gmail/revoke` | — | `{ disconnected: true, revoked: boolean, warned: boolean }` | Calls Google's revocation endpoint and always deletes the local token. `revoked: false` + `warned: true` means Google's revocation could not be confirmed (the UI warns you). |
| `POST /api/gmail/sync-replies` | — | `{ checked, replies_found, marked_lead_ids: string[], errors: [{ email_id, error }] }` | Read-only scope required; checks up to 25 sent messages; manual trigger only. |

**Send guard order** (`POST /api/gmail/send`):

1. Body schema requires `confirm: true` → otherwise `400 VALIDATION_ERROR`.
2. Email exists → `404 EMAIL_NOT_FOUND`.
3. `sent` → `409 EMAIL_ALREADY_SENT`; `sending` → `409 EMAIL_SENDING_IN_PROGRESS`; not `approved` → `422 EMAIL_NOT_APPROVED`.
4. Recipient on suppression list (including auto opt-outs) → `409 RECIPIENT_SUPPRESSED`.
5. Linked lead missing → `422 LEAD_NOT_FOUND`; lead opted out → `409 LEAD_OPTED_OUT`.
6. Gmail not configured → `422 GMAIL_NOT_CONFIGURED`; not connected/invalid → `422 GMAIL_NOT_CONNECTED`; send scope missing → `422 GMAIL_SEND_SCOPE_MISSING`.
7. Daily send limit (sent today UTC + in-flight vs `daily_send_limit`) → `429 DAILY_SEND_LIMIT_REACHED`.
8. Duplicate-send protection: another in-flight send for the same lead/recipient → `409 EMAIL_SENDING_IN_PROGRESS`; identical recipient + subject + body already `sent` → `409 DUPLICATE_EMAIL_SENT`.
9. Optimistic claim → Gmail send → `sent` + `gmail_message_id` + `sent_at`, lead `last_contacted_at`, `New → Contacted`, follow-up scheduled if none, activities logged. Gmail failure → email marked `failed`, `502 GMAIL_SEND_FAILED` (or `422 GMAIL_SEND_FORBIDDEN`), no automatic retry.

Checks 1–8 do not change the email status.

## Follow-ups

| Method & path | Request | Response `data` |
| --- | --- | --- |
| `GET /api/followups` | Query: `view` (`all`/`upcoming`/`overdue`/`today`/`unscheduled`, default `all`), `from`, `to` (ISO datetime with offset), `search` | `{ items: FollowupItem[], counts: { overdue, today, upcoming, unscheduled }, generated_at }`. `FollowupItem`: `{ lead_id, business_name, contact_name, email, status, opportunity_category, priority, next_followup_at, last_contacted_at, bucket, last_activity }`. Buckets use UTC day boundaries (`overdue` < today, `today` = today UTC, `upcoming` = later). `unscheduled` lists open leads in `Contacted` or `Replied` status with no follow-up date. Closed leads (`Won`/`Lost`) and `New`/`Qualified` leads without a date never appear. `counts` always covers the whole queue (search/date filters applied), regardless of `view`. |
| `GET /api/followups/:id` | — | `{ item: FollowupItem, counts }` (`404 FOLLOWUP_NOT_FOUND` if the lead isn't in the follow-up queue) |
| `PATCH` / `PUT /api/followups/:id` | One of: `{ "action": "complete" }` · `{ "action": "cancel" }` · `{ "action": "snooze", "days": 1–60 (default 3) }` · `{ "action": "reschedule", "next_followup_at": ISO datetime with offset }` | `{ lead }` (updated lead). `:id` is the **lead ID**. `complete` schedules the next follow-up `default_followup_days` from now (no email is sent); `cancel` clears the date; `snooze` sets it `days` from now; `reschedule` stores the exact requested date. Closed leads → `422 LEAD_CLOSED`; unknown lead → `404 LEAD_NOT_FOUND`. |

## Campaigns

| Method & path | Request | Response `data` |
| --- | --- | --- |
| `GET /api/campaigns` | — | `{ items: CampaignWithStats[] }` (includes computed `matching_leads`, `qualified_leads`, `emails_sent`, `replies`) |
| `GET /api/campaigns/:id` | — | `{ campaign: CampaignWithStats }` |
| `POST /api/campaigns` | `{ name (req, ≤120), description?, target_industry?, status? }` (`status`: `Draft`/`Active`/`Paused`/`Completed`, default `Draft`) | `201 { campaign }` |
| `PATCH` / `PUT /api/campaigns/:id` | Any subset of `name`, `description`, `target_industry`, `status` (non-empty) | `{ campaign }` |
| `DELETE /api/campaigns/:id` | — | `{ deleted: true, campaign_id }` |

Campaigns are organizational only — they never send email or schedule follow-ups automatically.

## Dashboard, activities, settings, suppression, integrations

| Method & path | Request | Response `data` |
| --- | --- | --- |
| `GET /api/dashboard/stats` | — | `DashboardStats`: `{ metrics: { total_leads, new_leads, qualified_leads, websites_audited, redesign_opportunities, ecommerce_opportunities, new_website_opportunities, performance_opportunities, email_drafts, emails_sent, replies_received, interested_prospects, meetings_scheduled, proposals_sent, won_clients, lost_leads }, conversion: { lead_to_qualified, contacted_to_replied, replied_to_interested, lead_to_won, sent_to_reply, interested_to_won }, charts: { lead_acquisition[{date, leads, qualified}], status_distribution[{status, count}], opportunity_categories[{category, label, count}], outreach_activity[{date, drafts, sent, replies}], monthly_conversion[{month, leads, won, conversion_rate}] }, recent_activity: Activity[], generated_at }`. Computed only from stored records — no mock data. |
| `GET /api/activities` | Query: `lead_id`, `activity_type`, `limit` (1–200, default 50) | `{ items: Activity[], total }` (newest first) |
| `GET /api/settings` | — | `{ settings: AppSettings }`: `{ agency_name, portfolio_url, sender_name, reply_to, email_signature, default_followup_days, daily_send_limit }` |
| `PUT` / `POST /api/settings/update` | Full `AppSettings` object (`agency_name`, `portfolio_url` http(s), `sender_name`, `reply_to` email or null/empty, `email_signature`, `default_followup_days` 1–60, `daily_send_limit` 1–300) | `{ settings }` |
| `GET /api/suppression` | — | `{ items: SuppressionEntry[] }` (`{ email, reason, created_at }`) |
| `POST /api/suppression` | `{ email, reason (2–300 chars) }` | `201 { entry }` |
| `DELETE /api/suppression` | Query `?email=…` | `{ removed: true, email }` (`400 MISSING_EMAIL` if absent) |
| `GET /api/integrations/status` | — | `IntegrationStatus`: `{ app: { name, portfolio_url, environment }, admin: { configured, email }, database: { provider, configured, connected, message, spreadsheet_url, missing_config[] }, google_places, pagespeed, ai: { configured, provider, model, mode, message }, gmail: GmailStatus, encryption: { configured, message } }` |

Default settings: agency `DigitalWave`, portfolio `https://digitalwavesz.netlify.app`, follow-up interval 3 days, daily send limit 40.

---

## Route map (`netlify.toml` → functions)

| Public route | Function |
| --- | --- |
| `POST /api/auth/login` | `auth-login` |
| `POST /api/auth/logout` | `auth-logout` |
| `GET /api/auth/session` | `auth-session` |
| `GET /api/auth/config` | `auth-config` |
| `/api/leads/bulk` | `leads?bulk=1` |
| `/api/leads/import` | `leads-import` |
| `/api/leads/export` | `leads-export` |
| `/api/leads/:id`, `/api/leads` | `leads` |
| `/api/lead-search/history`, `/api/lead-search` | `lead-search-history`, `lead-search` |
| `/api/website-audit` | `website-audit` |
| `/api/audits/:id`, `/api/audits` | `audits` |
| `/api/ai/qualify`, `/api/ai/generate-email` | `ai-qualify`, `ai-email-generate` |
| `/api/emails/:id`, `/api/emails` | `emails` |
| `/api/gmail/connect`, `/api/gmail/auth-url` | `gmail-auth-url` |
| `/api/gmail/callback` | `gmail-oauth-callback` |
| `/api/gmail/status` | `gmail-status` |
| `/api/gmail/send` | `gmail-send` |
| `/api/gmail/disconnect`, `/api/gmail/revoke` | `gmail-disconnect`, `gmail-revoke` |
| `/api/gmail/sync-replies` | `gmail-sync-replies` |
| `/api/followups/:id`, `/api/followups` | `followups` |
| `/api/campaigns/:id`, `/api/campaigns` | `campaigns` |
| `/api/dashboard/stats` | `dashboard-stats` |
| `/api/activities` | `activities` |
| `/api/settings/update`, `/api/settings` | `settings-update`, `settings-get` |
| `/api/suppression` | `suppression` |
| `/api/integrations/status` | `integrations-status` |

The ordering in `netlify.toml` matters: `/api/leads/bulk`, `/api/leads/import`, `/api/leads/export` are declared before `/api/leads/:id`; `/api/settings/update` before `/api/settings`; `/api/lead-search/history` before `/api/lead-search`. API redirects are declared before the `/* → /index.html` SPA fallback.

## Quick examples (local)

```bash
# 1. Sign in (stores cookies; grab csrf_token from the response)
curl -s -c cookies.txt -H "Content-Type: application/json" \
  -d '{"email":"admin@digitalwave.local","password":"<password from setup:local>"}' \
  http://localhost:8888/api/auth/login

# 2. Create a lead (replace <csrf> and cookie jar usage; use -b cookies.txt)
curl -s -b cookies.txt -H "Content-Type: application/json" -H "X-CSRF-Token: <csrf>" \
  -d '{"business_name":"Acme Dental","website":"https://acme.example","industry":"Dental","notes":""}' \
  http://localhost:8888/api/leads

# 3. Run an audit
curl -s -b cookies.txt -H "Content-Type: application/json" -H "X-CSRF-Token: <csrf>" \
  -d '{"url":"https://example.com"}' http://localhost:8888/api/website-audit

# 4. List leads with filters
curl -s -b cookies.txt "http://localhost:8888/api/leads?status=New&pageSize=10"

# 5. Send a draft (requires an approved draft and connected Gmail)
curl -s -b cookies.txt -H "Content-Type: application/json" -H "X-CSRF-Token: <csrf>" \
  -d '{"email_id":"email_...","confirm":true}' http://localhost:8888/api/gmail/send
```

Use the browser's DevTools network tab or `document.cookie` for `dw_csrf` if you prefer; the frontend handles cookies and the `X-CSRF-Token` header automatically.
