# Google Sheets setup (CRM database)

Google Sheets is the primary CRM database for DigitalWave Prospect AI. The app talks to the official Google Sheets REST API v4 (`sheets.googleapis.com`) using a service-account JWT (`google-auth-library`); no browser OAuth or user login to Google is involved for Sheets.

---

## 1. Create / choose a Google Cloud project

1. Go to the [Google Cloud Console](https://console.cloud.google.com/) and create (or select) a project for DigitalWave Prospect AI.
2. Under **APIs & Services → Library**, enable:
   - **Google Sheets API** — required at runtime.
   - **Google Drive API** — required only for `npm run sheets:setup` (to create the file and optionally share it with your admin Google account).

## 2. Create a service account and key

1. **APIs & Services → Credentials → Create credentials → Service account**.
2. Give it a name such as `prospect-ai-crm`; no project-level IAM roles are needed (access is granted per spreadsheet).
3. Open the service account → **Keys → Add key → Create new key → JSON**. Download the JSON file and keep it out of the repository.
4. Note two values from the JSON:

   ```json
   {
     "client_email": "prospect-ai-crm@YOUR-PROJECT.iam.gserviceaccount.com",
     "private_key": "-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----\n"
   }
   ```

   - `GOOGLE_SERVICE_ACCOUNT_EMAIL` = `client_email`
   - `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` = `private_key`, pasted on **one line** with literal `\n` escapes (the app converts `\n` to real newlines). In Netlify's environment variable UI, paste the single-line form exactly as it appears in the JSON file.

## 3. Choose how to create the spreadsheet

### Option A — automatic (recommended)

`npm run sheets:setup` creates a spreadsheet titled **DigitalWave Prospect AI CRM** with all tabs and headers, then prints the IDs to add to your environment.

1. Put these in `.env.local` (or `.env`) in the project root, or export them in your shell:

   ```dotenv
   GOOGLE_SERVICE_ACCOUNT_EMAIL=prospect-ai-crm@YOUR-PROJECT.iam.gserviceaccount.com
   GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----\n"
   # Optional: share the new spreadsheet with this Google account as Editor
   ADMIN_EMAIL=you@digitalwave.example
   ```

2. Run:

   ```bash
   npm run sheets:setup
   ```

3. The script:
   - creates the spreadsheet with tabs `Leads`, `Audits`, `Emails`, `Activities`, `Settings`, `Suppression`;
   - writes the header rows;
   - if `ADMIN_EMAIL` is set, tries to grant that Google account **Editor** access via the Drive API (best effort — if the Drive API is disabled it prints a warning and you can share the sheet manually);
   - prints `DATABASE_PROVIDER=google`, `GOOGLE_SHEETS_SPREADSHEET_ID=...`, the spreadsheet URL and the service account email.

4. Add the printed `GOOGLE_SHEETS_SPREADSHEET_ID` to `.env.local` locally and to Netlify's environment variables for production. Keep the service account as an **Editor** on the sheet even after sharing it with yourself.

> If the spreadsheet is created but sharing fails, open the printed URL as the Google account that can access it (or from the Cloud console) and add the service account as Editor, or enable the Drive API and re-run the sharing step. The service account must always retain Editor access.

### Option B — manual spreadsheet

1. Create a blank spreadsheet in Google Sheets.
2. Click **Share**, add the service account email (`...iam.gserviceaccount.com`) with **Editor** access, and save. (Disable "Notify people" if you like.)
3. Copy the spreadsheet ID from the URL: `https://docs.google.com/spreadsheets/d/<SPREADSHEET_ID>/edit`.
4. Set the environment variables:

   ```dotenv
   DATABASE_PROVIDER=google
   GOOGLE_SERVICE_ACCOUNT_EMAIL=prospect-ai-crm@YOUR-PROJECT.iam.gserviceaccount.com
   GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n
   GOOGLE_SHEETS_SPREADSHEET_ID=1AbC...YourSpreadsheetId
   ```

5. On first use the app creates any missing tabs and header rows automatically. You can also pre-create the tabs listed below; existing tabs are completed with missing headers.

## 4. Tabs and columns

The app bootstraps tabs in this order and appends any missing columns to an existing header row. Extra columns you add are preserved; columns are matched by header name, so order does not matter.

| Tab | Headers |
| --- | --- |
| `Leads` | `lead_id`, `business_name`, `contact_name`, `email`, `phone`, `website`, `country`, `city`, `industry`, `source`, `place_id`, `audit_score`, `opportunity_category`, `priority`, `status`, `notes`, `created_at`, `updated_at`, `last_contacted_at`, `next_followup_at`, `opt_out`, `assigned_owner`, `qualification_json` |
| `Audits` | `audit_id`, `lead_id`, `website`, `http_status`, `https_enabled`, `page_title`, `meta_description`, `viewport`, `h1_present`, `image_alt_coverage`, `performance_score`, `accessibility_score`, `seo_score`, `overall_score`, `findings_json`, `recommendations_json`, `created_at` |
| `Emails` | `email_id`, `lead_id`, `recipient`, `subject`, `body`, `status`, `gmail_message_id`, `created_at`, `sent_at`, `reply_status`, `approved_by` |
| `Activities` | `activity_id`, `lead_id`, `activity_type`, `description`, `created_at`, `created_by` |
| `Settings` | `setting_key`, `setting_value`, `updated_at` |
| `Suppression` | `email`, `reason`, `created_at` |

Setting keys stored in the `Settings` tab:

| Key | Contents |
| --- | --- |
| `app.agency_name`, `app.portfolio_url`, `app.sender_name`, `app.reply_to`, `app.email_signature`, `app.default_followup_days`, `app.daily_send_limit` | Agency profile and outreach defaults |
| `crm.campaigns` | JSON array of campaigns |
| `discovery.search_history` | JSON array of the last 20 lead searches |
| `integration.gmail_oauth_token` | AES-256-GCM **encrypted** Gmail token record (refresh token, access token cache, connected email, granted scopes). Useless without `TOKEN_ENCRYPTION_KEY`. |
| `integration.gmail_reply_sync` | Reply-sync cursor/state |

Rules for humans editing the sheet:

- Do not edit `lead_id`, `audit_id`, `email_id`, `activity_id` or JSON columns by hand; IDs link records and JSON columns are parsed strictly.
- Do not store secrets (admin password hash, API keys, tokens) in the sheet.
- Avoid sorting only part of a tab or adding blank rows in the middle; the repository reads the header row and contiguous data rows.
- Do not rename the six app tabs; keep them in the same spreadsheet.

## 5. Verify the connection

Start the API (`npm run dev` or `npm run dev:api`) and check:

```bash
curl -s http://localhost:8888/api/integrations/status
# after signing in, or view the Integrations page in the UI
```

Or simply create a lead in the UI and refresh the spreadsheet — a new row should appear in `Leads`. On first use you may see tabs/headers being created automatically; that is the schema bootstrap.

If status reports `DATABASE_NOT_CONFIGURED` or a sheet error, the `details.missing` / error code tells you what to fix:

| Error code | Meaning / fix |
| --- | --- |
| `SHEETS_NOT_CONFIGURED` / `DATABASE_NOT_CONFIGURED` | One of the three Google variables or `DATABASE_PROVIDER=google` is missing. `details.missing` lists them. |
| `SHEETS_NOT_FOUND` | Wrong `GOOGLE_SHEETS_SPREADSHEET_ID`, or the spreadsheet was not shared with the service account. |
| `SHEETS_ACCESS_DENIED` | The service account has only viewer access (needs **Editor**) or the Sheets API is disabled/quota is exhausted. |
| `SHEETS_AUTH_FAILED` | The private key is malformed (check newline escaping), the key was deleted/disabled, or the system clock is wrong. |
| `GOOGLE_RATE_LIMIT` | Google returned 429/quota — wait and retry. Reduce concurrent/bulk operations. |
| `GOOGLE_SHEETS_ERROR` | Any other Google API error; the message includes the upstream error and details. Transient 5xx/429 responses are retried with exponential backoff before surfacing. |

## 6. Limits, concurrency and security notes

- **Quotas**: Google Sheets API allows 300 read requests/min per project and 60 read requests/min per user (the service account); writes are limited per minute as well. The repository batches reads where practical, but large imports (up to 500 rows per import request) and rapid automation can hit quotas. Slow down or split large imports.
- **Not transactional**: Each app instance serializes its own writes through a queue and lead updates send an optimistic `updated_at` check, but there is no cross-instance lock. Two Netlify function instances writing the same row at the same moment can race (last write wins or the second write gets `LEAD_CONFLICT`/`EMAIL_CONFLICT` and the UI asks you to refresh). This is acceptable for a small private team; do not use it as a high-concurrency multi-tenant database.
- **Eventual consistency**: After a write, an immediate read from a different instance can briefly return stale data. Refresh if something looks one step behind.
- **Least privilege**: The service account should have access only to this spreadsheet. Don't reuse a broad Workspace admin service account.
- **Backups**: In Google Sheets, use **File → Version history** or schedule a copy/export if the pipeline becomes business-critical.
- **Future database swap**: all persistence goes through `CrmRepository` (`netlify/lib/repository/types.ts`). A Supabase/Postgres implementation can be added later without touching UI or services — implement the interface, add a selector branch in `netlify/lib/repository/index.ts`, and add the corresponding env vars.

## 7. Deploying with Sheets on Netlify

Add to Netlify → **Site configuration → Environment variables**:

```dotenv
DATABASE_PROVIDER=google
GOOGLE_SERVICE_ACCOUNT_EMAIL=prospect-ai-crm@YOUR-PROJECT.iam.gserviceaccount.com
GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n
GOOGLE_SHEETS_SPREADSHEET_ID=1AbC...YourSpreadsheetId
```

Then trigger a deploy. `DATABASE_PROVIDER=local` is refused in the Netlify runtime because the filesystem is ephemeral — always use Google Sheets in production.
