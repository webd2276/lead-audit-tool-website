# Netlify Deployment Guide (Setup + Deploy + Env Vars)

> Ye guide Roman Urdu + English technical terms mein hai taake deployment ke waqt har step clear ho.
> English reference: [`../README.md`](../README.md) (Deploying to Netlify), [`google-sheets-setup.md`](google-sheets-setup.md), [`gmail-oauth-setup.md`](gmail-oauth-setup.md), [`environment-variables.md`](environment-variables.md).

Code production-ready hai:
- `npm run build` → pass (typecheck + Vite build)
- `npm test` → 12 files, 215 tests pass (including OpenStreetMap free lead discovery tests)
- GitHub repo: `webd2276/lead-audit-tool-website`, branch `main`
- Koi secret repo mein tracked nahi (`.env.local`, `.data/`, `dist/` gitignored)

Deploy ke liye sirf 4 cheezein karni hain: **Netlify site import → secrets generate → Google Cloud setup → env vars + redeploy**.

---

## Step 1 — Netlify par site import karein

1. https://app.netlify.com → **Add new site → Import an existing project → GitHub**
2. Repo select karein: `webd2276/lead-audit-tool-website`, branch **main**
3. Build settings `netlify.toml` se khud aa jayengi — confirm karein:
   - Build command: `npm run build`
   - Publish directory: `dist`
   - Functions directory: `netlify/functions`
   - Node version: `20` (already `netlify.toml` mein set hai)
4. **Deploy site** click karein. Pehla deploy bina env vars ke bhi pass ho jayega — site khulegi aur login page par admin setup hint dikhega.
5. Site ka URL note karein, jaise `https://digitalwave-prospect-ai.netlify.app` (Site configuration → Change site name se set kar sakte hain). Neeche `YOUR-SITE` ka matlab yahi URL hai.

---

## Step 2 — Secrets generate karein (local terminal, project folder mein)

```powershell
# 1) Admin password hash (apna strong password likhein: 12+ chars, 3 types)
npm run admin:hash -- "YourStrongPassword!2027"
# Output: ADMIN_PASSWORD_HASH=scrypt$16384$8$1$...

# 2) Session secret
node -e "console.log('AUTH_SESSION_SECRET=' + require('crypto').randomBytes(48).toString('base64url'))"

# 3) Token encryption key
node -e "console.log('TOKEN_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
```

Har output copy karke safe jagah rakh lein. Password bhool gaye to naya hash bana lein (`npm run admin:hash`). Local `.env.local` wala password production mein use **na** karein.

---

## Step 3 — Google Cloud setup

Ek hi Google Cloud project use kar sakte hain: https://console.cloud.google.com

### A) Google Sheets (CRM database) — zaroori

1. **APIs & Services → Library** → enable karein:
   - **Google Sheets API** (runtime ke liye zaroori)
   - **Google Drive API** (`npm run sheets:setup` se sheet banane ke liye)
2. **Credentials → Create credentials → Service account** → naam `prospect-ai-crm` → **Keys → Add key → Create new key → JSON** → JSON file download karein (repo mein save na karein).
3. JSON file se do values note karein:
   - `client_email` → `GOOGLE_SERVICE_ACCOUNT_EMAIL`
   - `private_key` → `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` (ek hi line mein literal `\n` ke saath)
4. Sheet banayein (2 tareeqe):

   **Automatic (aasan):** local `.env` mein ye lines daalein:
   ```dotenv
   GOOGLE_SERVICE_ACCOUNT_EMAIL=prospect-ai-crm@YOUR-PROJECT.iam.gserviceaccount.com
   GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----\n"
   ADMIN_EMAIL=your-google-account@gmail.com
   ```
   Phir chalayein:
   ```powershell
   npm run sheets:setup
   ```
   Ye **DigitalWave Prospect AI CRM** sheet banata hai, tabs/headers set karta hai, aur `GOOGLE_SHEETS_SPREADSHEET_ID=...` print karta hai.

   **Manual:** blank Google Sheet banayein → **Share** mein service account email ko **Editor** access dein → URL se sheet ID copy karein (`.../spreadsheets/d/<SPREADSHEET_ID>/edit`). Tabs/headers pehli use par khud ban jayenge.

### B) Gmail OAuth 2.0 — optional (email bhejne ke liye zaroori)

1. **Library** → **Gmail API** enable karein.
2. **APIs & Services → OAuth consent screen**:
   - User type: **External** (Testing) — ya Google Workspace ho to **Internal** (best; 7-day expiry nahi hoti)
   - App name: `DigitalWave Prospect AI`
   - **Scopes** add karein (sirf ye do):
     - `https://www.googleapis.com/auth/gmail.send`
     - `https://www.googleapis.com/auth/gmail.readonly`
   - **Test users** mein apna Gmail address add karein (Testing mode ke liye)
3. **Credentials → Create credentials → OAuth client ID → Web application**
   - Authorized redirect URI (exact, no trailing slash):
     `https://YOUR-SITE.netlify.app/api/gmail/callback`
   - Local testing ke liye `http://localhost:8888/api/gmail/callback` bhi add kar sakte hain.
   - Client ID + Client Secret copy karein.

> Note: External app Testing mode mein refresh token **7 din** baad expire hota hai — phir Integrations se reconnect karna padega. Publish/Internal karne se ye issue nahi hota (sensitive scopes ki wajah se Google verification maang sakta hai).

### C) Optional integrations

| Feature | Google Cloud mein kya karein | Env vars |
|---|---|---|
| **Find Leads** | **Free (default):** koi Google setup nahi — OpenStreetMap (Nominatim + Overpass) automatically use hota hai, na API key na billing. **Optional upgrade:** **Places API (New)** enable → API key banayein (key ko Places API (New) tak restrict karein) | Koi env var zaroori nahi (free); optional `GOOGLE_PLACES_API_KEY` (Google Places ke liye) |
| **Measured PageSpeed** | **PageSpeed Insights API** enable → API key | `PAGESPEED_API_KEY` |
| **AI (optional)** | Koi Google setup nahi | `AI_PROVIDER`, `AI_MODEL`, `AI_API_KEY`, optional `AI_BASE_URL` |

---

## Step 4 — Env variables Netlify par add karein

Netlify → site → **Site configuration → Environment variables → Add a variable**.
Sab variables ko **Functions** scope dein (Builds scope optional), secrets par "Contains secret values" on karein.

### Zaroori (production)

| Key | Value |
|---|---|
| `APP_URL` | `https://YOUR-SITE.netlify.app` (no trailing slash) |
| `AGENCY_NAME` | `DigitalWave` |
| `AGENCY_PORTFOLIO_URL` | `https://digitalwavesz.netlify.app` |
| `ADMIN_EMAIL` | aapka login email |
| `ADMIN_PASSWORD_HASH` | Step 2 ka `scrypt$...` output |
| `AUTH_SESSION_SECRET` | Step 2 ka random secret (32+ chars) |
| `SESSION_TTL_HOURS` | `8` (1–72 allowed) |
| `TOKEN_ENCRYPTION_KEY` | Step 2 ki 32-byte hex key |
| `DATABASE_PROVIDER` | `google` (**kabhi `local` nahi**) |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | `prospect-ai-crm@...iam.gserviceaccount.com` |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | JSON key ka `private_key`, ek line mein `\n` ke saath |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | Google Sheet ID |

### Gmail (agar email bhejna/read karna ho)

| Key | Value |
|---|---|
| `GOOGLE_CLIENT_ID` | `....apps.googleusercontent.com` |
| `GOOGLE_CLIENT_SECRET` | `GOCSPX-...` |
| `GOOGLE_REDIRECT_URI` | `https://YOUR-SITE.netlify.app/api/gmail/callback` |

### Optional

| Key | Value |
|---|---|
| `LEAD_SEARCH_PROVIDER` | `auto` (default) = Google Places key ho to Google, warna free OpenStreetMap; `osm` = hamesha free OpenStreetMap; `google_places` = sirf Google Places (key zaroori) |
| `GOOGLE_PLACES_API_KEY` | Optional — Places API (New) key. Khali chhodne par Find Leads free OpenStreetMap use karega |
| `PAGESPEED_API_KEY` | PageSpeed Insights key |
| `AI_PROVIDER` | `openai` / `openai-compatible` / `ollama` / `none` (khali = auto) |
| `AI_MODEL` | jaise `gpt-4o-mini` ya `llama3.1:8b` |
| `AI_API_KEY` | provider API key |
| `AI_BASE_URL` | `https://api.openai.com/v1` (OpenAI-compatible) ya Ollama ka public HTTPS URL |

> **Important:** Env vars add/change karne ke baad **naya deploy zaroori hai** — Deploys → **Trigger deploy → Deploy site**. Warna purane env vars hi rehte hain.
> `DATABASE_PROVIDER=local` hosted runtime par refuse hota hai — production mein sirf `google`.
> Kisi bhi secret ko `VITE_` prefix na dein — app khud koi `VITE_` variable use nahi karta.
> **Google Places API ki zaroorat nahi:** Find Leads ke liye koi Places key/billing nahi chahiye — free OpenStreetMap source default hai. Bas `GOOGLE_PLACES_API_KEY` khali rakhein (ya `LEAD_SEARCH_PROVIDER=osm` set karein).

---

## Step 5 — Deploy ke baad verification (5 minute)

1. **Config check** (browser ya curl):
   ```
   https://YOUR-SITE.netlify.app/api/auth/config
   ```
   → `admin_configured: true`, `environment: "production"`. Koi secret nahi dikhna chahiye.
2. **Auth guard:** `https://YOUR-SITE.netlify.app/api/leads` → `401` JSON.
3. **Login:** apne `ADMIN_EMAIL` + password se sign in karein.
4. **Sheets:** Lead CRM mein ek lead add karein → Google Sheet ke **Leads** tab mein row verify karein.
5. **Audit:** Website Audits mein `https://example.com` chalayein → real checks + score.
6. **Find Leads (free):** Find Leads mein niche `Dental clinics` + city `Austin` + country `United States` se search karein → OpenStreetMap results aa jayenge (bina kisi API key ke). Kisi result par **Add to CRM** dabayein aur Sheet mein row check karein.
7. **Gmail:** Integrations → **Connect Gmail** → Google consent ("Google hasn't verified this app" par Advanced → Go to app) → connected dikhe to Email Studio se khud ko test email bhejein (draft → Approve → Send → confirm dialog).
8. **Integrations page:** har card ka status check karein — Lead discovery card par "Free · OpenStreetMap" dikhna chahiye (agar Google key nahi hai).
9. **Security headers:** `curl -sI https://YOUR-SITE.netlify.app/` → CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy.

Checklist form: [`security-checklist.md`](security-checklist.md)

---

## Common errors → fix

| Error / symptom | Wajah / hal |
|---|---|
| Login par `ADMIN_NOT_CONFIGURED` | `ADMIN_EMAIL` / `ADMIN_PASSWORD_HASH` missing, ya env add karne ke baad **redeploy nahi kiya** |
| `DATABASE_NOT_CONFIGURED` / `SHEETS_AUTH_FAILED` | `DATABASE_PROVIDER=google` + 3 Sheets vars check karein; private key ek line mein `\n` ke saath ho |
| `SHEETS_NOT_FOUND` | Sheet ID galat hai ya sheet service account email ke saath **Editor** share nahi |
| `SHEETS_ACCESS_DENIED` | Service account ko sirf Viewer access hai (Editor chahiye) ya Sheets API disabled hai |
| Google par `redirect_uri_mismatch` | Redirect URI bilkul `GOOGLE_REDIRECT_URI` / `${APP_URL}/api/gmail/callback` jaisa ho (https, no trailing slash, `www` vs apex mix na karein) |
| `GMAIL_NOT_CONFIGURED` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY` missing — Integrations card missing list dikhata hai |
| Gmail ~7 din baad disconnect | External app Testing mode ki refresh-token expiry — Integrations se reconnect karein, ya Internal/Production karein |
| Login par 429 `LOGIN_RATE_LIMITED` | 5 ghalat attempts = 15 min lock (per function instance) |
| `PLACES_NOT_CONFIGURED` | `LEAD_SEARCH_PROVIDER=google_places` set hai magar key nahi — ya to `GOOGLE_PLACES_API_KEY` add karke redeploy karein, ya `LEAD_SEARCH_PROVIDER=auto`/`osm` karein (free OpenStreetMap) |
| `OSM_RATE_LIMITED` / `OSM_UNREACHABLE` | Free OpenStreetMap service busy/rate-limited hai — 1 minute baad retry karein (search results 10 min cache hote hain) |
| `OSM_LOCATION_NOT_FOUND` | City/country ka naam check karein ya nearby bara city try karein |
| Send par `EMAIL_NOT_APPROVED` | Pehle **Approve** karein; approved draft edit karne par wapas draft ban jata hai |
| Send par `DAILY_SEND_LIMIT_REACHED` | Aaj (UTC) ke sends + in-flight limit (default 40) — Settings se barhayein ya agle din |
| `AUTH_SESSION_SECRET is not configured` | 32+ chars ka random secret set karein |

---

## Optional: Netlify CLI se deploy

Agar dashboard ke bajaye CLI use karna ho:

```powershell
npx netlify-cli login          # browser mein Netlify login
npx netlify-cli init           # existing site se link karein (ya naya banayein)
npx netlify-cli env:list       # env vars check karein
npx netlify-cli deploy --build --prod
```

---

## Local par test karna ho to

```powershell
npm install
npm run setup:local     # .env.local banata hai (local admin email + generated password print karta hai)
npm run dev             # UI: http://localhost:5173  |  API: http://localhost:8888
```

Production bundle check:
```powershell
npm run build
npm start               # http://localhost:8888 (dist/ + API)
```

Local data `.data/local-db.json` mein rehta hai (sirf development ke liye — Netlify par `DATABASE_PROVIDER=google`).
