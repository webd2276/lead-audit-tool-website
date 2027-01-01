# Gmail OAuth 2.0 setup

DigitalWave Prospect AI sends outreach email from **your own Gmail/Google account** through the Gmail API using OAuth 2.0. The OAuth flow is server-side only; tokens are encrypted at rest and never exposed to the browser.

Scopes requested (only these two):

| Scope | Used for |
| --- | --- |
| `https://www.googleapis.com/auth/gmail.send` | Sending approved, explicitly confirmed email drafts from your connected account. |
| `https://www.googleapis.com/auth/gmail.readonly` | Reading metadata of threads of sent messages to detect replies (`Sync replies`). Read-only; the app never modifies, labels, deletes or archives mail. |

The connected account's email address is read from `GET https://gmail.googleapis.com/gmail/v1/users/me/profile`.

---

## 1. Google Cloud project and Gmail API

You can reuse the same Google Cloud project as Google Sheets/Places.

1. Open [Google Cloud Console](https://console.cloud.google.com/) → select your project.
2. **APIs & Services → Library** → search **Gmail API** → **Enable**.

## 2. OAuth consent screen

**APIs & Services → OAuth consent screen** (newer consoles call this **Google Auth Platform → Branding / Audience / Data access**):

1. Choose **Internal** or **External**:
   - **Internal** (Google Workspace accounts in your organization only): no verification review and refresh tokens do not expire in 7 days. Best for a private agency tool when the sending mailbox is a Workspace account.
   - **External**: available to any Google account. While publishing status is **Testing**, only listed **Test users** can authorize, and **refresh tokens expire after 7 days** — you'll have to reconnect Gmail weekly. Publishing to **In production** avoids the 7-day expiry, but Google may require **app verification** for the sensitive `gmail.send` / `gmail.readonly` scopes (often including a demo video and privacy policy), even for personal use.
2. Set an app name (e.g. `DigitalWave Prospect AI`), user support email, and developer contact email.
3. **Data access / Scopes**: add exactly:
   - `https://www.googleapis.com/auth/gmail.send`
   - `https://www.googleapis.com/auth/gmail.readonly`
4. **Audience / Test users** (while in Testing): add the Google account you will connect for sending.
5. Save.

> The tool is designed for a single private admin connecting one sending mailbox. You do not need to submit for verification while using Internal, or while using External in Testing with your own account as a test user (accept the "Google hasn't verified this app" advanced warning during consent; reconnect after 7 days).

## 3. Create the OAuth client

1. **APIs & Services → Credentials → Create credentials → OAuth client ID**.
2. Application type: **Web application** (the flow is a standard authorization-code flow handled by the backend; no client secret is ever shipped to the browser).
3. **Authorized redirect URIs** — add both, exactly matching what the app uses (scheme, host, path; no trailing slash):
   - Local: `http://localhost:8888/api/gmail/callback`
   - Production: `https://YOUR-SITE.netlify.app/api/gmail/callback`
4. **Authorized JavaScript origins** are not required for the callback flow; you may leave them empty.
5. Save and copy the **Client ID** and **Client secret**.

## 4. Configure environment variables

```dotenv
# Required for Gmail
GOOGLE_CLIENT_ID=1234567890-xxxxxxxx.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-xxxxxxxxxxxxxxxxxxxxxxxx
# Optional: defaults to ${APP_URL}/api/gmail/callback when empty
GOOGLE_REDIRECT_URI=http://localhost:8888/api/gmail/callback
# 32-byte key used for AES-256-GCM encryption of the stored token
TOKEN_ENCRYPTION_KEY=<openssl rand -base64 32>

# Needed so the default redirect and links point to the right origin
APP_URL=http://localhost:8888            # local
# APP_URL=https://YOUR-SITE.netlify.app  # production
```

Generate `TOKEN_ENCRYPTION_KEY` with:

```bash
openssl rand -base64 32
# or
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

For Netlify, set the production values (`APP_URL`, `GOOGLE_REDIRECT_URI=https://YOUR-SITE.netlify.app/api/gmail/callback`, client ID/secret, encryption key) as environment variables and **redeploy**, because environment variable changes apply only to new deploys.

The app also requires `AUTH_SESSION_SECRET` for the OAuth `state` token signing. `TOKEN_ENCRYPTION_KEY` and OAuth client variables must all be present; the **Integrations** page and `POST /api/gmail/connect` report exactly what is missing in `error.details.missing`.

## 5. Connect Gmail in the app

1. Sign in as admin, open **Integrations**.
2. Click **Connect Gmail** (this calls `POST /api/gmail/connect`).
3. The API builds a Google authorization URL with:
   - `access_type=offline`
   - `prompt=consent` (ensures a refresh token is issued)
   - `include_granted_scopes=true`
   - `scope=https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly`
   - `state=<signed JWT>`
4. The server also sets a short-lived (630 s) `HttpOnly` cookie `dw_oauth_state` containing the random nonce embedded in the signed state. The signed state itself is a 10-minute HS256 JWT bound to the signed-in admin's email and nonce (using `AUTH_SESSION_SECRET`), so the callback can verify both the browser session and that it started the flow.
5. Grant access in Google's consent screen. Google redirects to `GET /api/gmail/callback?code=...&state=...`.
6. The callback handler:
   - verifies the admin session cookie and that the `state` nonce matches the `dw_oauth_state` cookie and the state belongs to this admin;
   - exchanges the authorization code at Google's token endpoint with the client ID/secret + redirect URI;
   - reads the connected address (profile) and granted scopes;
   - encrypts the token record with AES-256-GCM and stores it in Settings (`integration.gmail_oauth_token`);
   - clears the state cookie, logs an activity, and redirects to `/integrations?gmail=connected`.

### Callback error reasons

On failure the callback redirects to `/integrations?gmail=error&reason=...`; the UI shows a human-readable message.

| Reason | Meaning |
| --- | --- |
| `access_denied` | You declined consent (or a Workspace admin blocked the app). |
| `missing_code` | Google returned without an authorization code (e.g. the redirect was opened without starting from the app). |
| `session_expired` | Admin session was missing/expired when Google redirected back — sign in and start over. |
| `OAUTH_STATE_INVALID`, `OAUTH_STATE_MISMATCH`, `OAUTH_STATE_EXPIRED` | State is tampered/expired or was started from a different browser/session; start again. |
| `oauth_failed`, `GMAIL_TOKEN_EXCHANGE_FAILED`, `GMAIL_NOT_CONFIGURED` | Client ID/secret/redirect URI mismatch, invalid code, missing env, or Google unreachable. |
| `OAUTH_STATE_*` with cookie missing | Cookies blocked, or the callback was opened on a different origin than the one that started the flow (check `APP_URL` / `GOOGLE_REDIRECT_URI`). |

`GOOGLE_REDIRECT_URI` in the app must exactly match the Authorized redirect URI in Google Cloud, including http vs https and `localhost` vs `127.0.0.1`.

## 6. Token storage and refresh

- The stored record contains the refresh token, cached access token + expiry, connected email, granted scopes, connection timestamps and an `invalid` flag/reason. Only `refresh_token` is long-lived.
- The record is serialized and encrypted with **AES-256-GCM** (`v1.<iv>.<tag>.<ciphertext>`, AAD bound to the app context) using a 32-byte key derived from `TOKEN_ENCRYPTION_KEY`. It is written to the `Settings` tab under `integration.gmail_oauth_token`; the raw token never appears in the sheet, logs, API responses or the browser.
- Before Gmail API calls, the app reuses a still-valid access token or refreshes it using the refresh token (`grant_type=refresh_token`). Refresh failures (`invalid_grant`, revoked access, password/scope change) mark the record invalid and the UI shows **Reconnect required**. Sending then fails with `422 GMAIL_NOT_CONNECTED` ("connection is invalid"); reply sync fails with `422 GMAIL_RECONNECT_REQUIRED`. Both require reconnecting the account in Integrations.
- Rotating `TOKEN_ENCRYPTION_KEY` makes the stored token undecryptable — reconnect Gmail. If you suspect the token was exposed, click **Revoke** in Integrations (calls Google's revocation endpoint and deletes the local record), then reconnect.

## 7. Sending email (human approval required)

Send path: **Email Studio** → compose/generate draft → edit → **Approve** → **Send** → confirmation dialog → `POST /api/gmail/send { email_id, confirm: true }`.

The backend enforces (in order):

1. `confirm === true` — otherwise `400 VALIDATION_ERROR`.
2. Not already sent/in flight — `409 EMAIL_ALREADY_SENT` / `EMAIL_SENDING_IN_PROGRESS`.
3. Status is `approved` — otherwise `422 EMAIL_NOT_APPROVED`. Editing subject/body/recipient on an approved draft resets it to `draft` and requires re-approval.
4. Recipient not suppressed — `409 RECIPIENT_SUPPRESSED` (suppression list + automatic opt-out entries).
5. Lead exists and isn't opted out — `422 LEAD_NOT_FOUND` / `409 LEAD_OPTED_OUT`.
6. Gmail configured, connected, send scope granted — `503/422 GMAIL_*`.
7. Daily send limit not reached — `429 DAILY_SEND_LIMIT_REACHED` (counts sent today UTC + in-flight against `daily_send_limit`, default 40, configurable 1–300 in Settings).
8. Duplicate protection: identical content (recipient + subject + body) already sent to the same recipient, or another email currently in flight for the same lead — `409 DUPLICATE_EMAIL_SENT` / `EMAIL_SENDING_IN_PROGRESS`.
9. Optimistic claim of the email (`status=sending`, conditional on the previous status) → send raw MIME via Gmail API `users/me/messages/send` → mark `sent` (stores `gmail_message_id`, `sent_at`) → update lead `last_contacted_at`, move `New` → `Contacted`, schedule a follow-up if none exists → log activities.

If Gmail's send fails, the email is marked `failed`, the activity log records the failure, and the API returns the error. Failed emails are not retried automatically; review, edit if needed, re-approve and send again. No bulk/automatic sending exists anywhere in the app, and nothing is sent without the per-message confirmation.

## 8. Reply detection (`Sync replies`)

- Trigger: **Integrations → Sync replies** (`POST /api/gmail/sync-replies`, rate limit 10/min per admin). The result summary (checked/found, last sync time) is shown on the Integrations page; detected replies also appear in the lead's activity timeline and email history.
- Requires the connected account to have granted `gmail.readonly` — otherwise `422 GMAIL_READ_SCOPE_MISSING` (disconnect/revoke and reconnect).
- Each sync checks up to **25** sent messages that have a `gmail_message_id`, are not already marked replied, newest first. For each it reads the message's thread metadata (`From`, `To` headers) and looks for any message in the thread whose `From` address is not the connected account's own address.
- When a reply is found: email `reply_status` → `replied` (conditional update), activity `reply_detected` is logged, and the linked lead's status is advanced to `Replied` only if it is currently `New`, `Qualified`, or `Contacted` (leads further along the pipeline are left untouched).
- Sync state (`integration.gmail_reply_sync`: `last_reply_sync_at`, last checked/found counts) is stored and shown in the UI. Sync only runs when you click it — there is no background polling or automatic follow-up.

## 9. Disconnecting vs revoking

- **Disconnect** (`POST /api/gmail/disconnect`): deletes the stored encrypted token locally. Sent-email history and CRM records stay. Sends and reply sync return `GMAIL_NOT_CONNECTED` until you reconnect.
- **Revoke** (`POST /api/gmail/revoke`): calls Google's `https://oauth2.googleapis.com/revoke` with the refresh token **and** deletes the local record. Use this when rotating accounts or retiring the workspace. If Google's revocation call cannot be confirmed the local record is still deleted and the response reports `revoked: false` (the UI warns you).

## 10. Local vs production checklist

| Setting | Local | Production |
| --- | --- | --- |
| Authorized redirect URI (Google Cloud) | `http://localhost:8888/api/gmail/callback` | `https://YOUR-SITE.netlify.app/api/gmail/callback` |
| `APP_URL` | `http://localhost:8888` | `https://YOUR-SITE.netlify.app` |
| `GOOGLE_REDIRECT_URI` | optional (defaults from `APP_URL`); set explicitly if not using `localhost:8888` | `https://YOUR-SITE.netlify.app/api/gmail/callback` |
| OAuth publishing status | Testing with your account as Test user is fine (renews weekly) | Internal (Workspace) or External Production (verification may apply) |
| `TOKEN_ENCRYPTION_KEY`, `AUTH_SESSION_SECRET` | generated by `npm run setup:local` | set as Netlify secret env vars (≥ 32 chars / 32 bytes) |

## 11. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `GMAIL_NOT_CONFIGURED` with `missing` list | Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (or `APP_URL`), `TOKEN_ENCRYPTION_KEY`, `AUTH_SESSION_SECRET`. Redeploy after changing env on Netlify. |
| Google shows `redirect_uri_mismatch` | The URI in Google Cloud must exactly equal `GOOGLE_REDIRECT_URI` (or `${APP_URL}/api/gmail/callback`). `localhost` ≠ `127.0.0.1`; no trailing slash. |
| Connected but status says `Reconnect required` | Refresh token expired/revoked (7-day Testing expiry, password change, admin revoked access, or `TOKEN_ENCRYPTION_KEY` rotated). Click **Revoke** or **Disconnect**, then **Connect Gmail** again. |
| `GMAIL_SEND_SCOPE_MISSING` | The connected account didn't grant send scope (e.g. Google Workspace admin restricted it, or an earlier consent had only read). Disconnect and reconnect with both scopes. |
| `GMAIL_READ_SCOPE_MISSING` | Same for read-only scope; reconnection is needed. |
| Sync finds no replies | The sync only inspects sent messages recorded by this app with a `gmail_message_id`, and replies must be in the same Gmail thread from a different address. Sent items from before connecting Gmail or from another mail client are not checked. |
| `GMAIL_SEND_FORBIDDEN` / `GMAIL_SEND_FAILED` | Gmail API disabled, Workspace policy blocks API sending, quota exceeded, or the recipient address was rejected. The email is marked `failed`; check the message shown in the UI/logs. |
| Send returns `EMAIL_SENDING_IN_PROGRESS` | Another send for the same email/lead is running (or a previous claim is stale). Wait a moment and refresh. |
