# Free Lead Discovery — OpenStreetMap (No Google Places API Needed)

Agar aap ke paas **Google Places API key ya billing account nahi hai**, to Find Leads ab **free OpenStreetMap** provider se kaam karta hai. Is ke liye koi API key, credit card, Google Cloud billing ya registration nahi chahiye.

---

## Ye kaise kaam karta hai

1. Aap **Find Leads** page par niche/category/business name + city/country enter karte hain (e.g. `Dental clinics` + `Austin` + `United States`).
2. Backend **Nominatim** (`https://nominatim.openstreetmap.org/search`) se city/country ka OpenStreetMap area dhundta hai.
3. Phir **Overpass API** (`https://overpass-api.de/api/interpreter`, fallback `https://overpass.kumi.systems/api/interpreter`) se us area ke business POIs laata hai — shops, offices, clinics, restaurants, hotels, crafts, fitness centres, etc.
4. Har result ke tags se ye fields nikale jaate hain:
   - `name` → business name
   - `website` / `contact:website` / `url` → website
   - `phone` / `contact:phone` → phone
   - `email` / `contact:email` → email (agar OSM par ho, to CRM lead mein bhi save hota hai)
   - `addr:*` → address, city, country
   - `shop` / `amenity` / `office` / `craft` / `tourism` / `leisure` / `healthcare` → category
   - OpenStreetMap link → map URL (`https://www.openstreetmap.org/node/...`)
5. Sab results aap ke CRM ke existing leads/audits ke against duplicate-check hote hain (place ID, website domain, phone, name+city). Jo pehle se CRM mein hain unpar **Already in CRM** badge aata hai aur add nahi ho sakta.
6. **Add to CRM** ya **Add selected** dabane par lead `source: "OpenStreetMap"` ke saath save hota hai. Notes mein address + map link jaata hai.

> **Khud verify karein:** OSM community-maintained hai. Har business listing complete ya up-to-date nahi hogi. Outreach se pehle website/phone verify karna aap ki responsibility hai.

---

## Kya free hai aur kya nahi

| Cheez | Free OpenStreetMap (default) | Google Places API (New) (optional) |
|---|---|---|
| API key / billing | **Nahi chahiye** | Key + billing account chahiye |
| Search by niche + city | Haan | Haan |
| Website / phone / email | Jitna OSM par mapped hai | Website/phone generally zyada complete, email nahi |
| Address / category | Haan | Haan |
| Ratings & review counts | Nahi (`null`) | Haan |
| Results per search | Up to 300 (20 per page) | Up to 60 (20 per page) |
| Coverage | Area-dependent; US/Europe cities strong, kuch areas mein kam | Generally zyada consistent |
| Cost | $0 | Google pricing / free tier |

**Aap ke paas dono ka option hai:** `LEAD_SEARCH_PROVIDER=auto` (default) rakhein — jab `GOOGLE_PLACES_API_KEY` khali ho to free OpenStreetMap chalega; agar future mein Google key add karein to automatically Google Places use hone lagega.

---

## Environment variables

| Variable | Required | Default | Notes |
|---|---|---|---|
| `LEAD_SEARCH_PROVIDER` | No | `auto` | `auto` = Google key ho to Google Places, warna free OSM. `osm` / `openstreetmap` = hamesha free OSM. `google_places` = sirf Google Places (key na ho to `503 PLACES_NOT_CONFIGURED`). |
| `GOOGLE_PLACES_API_KEY` | No | — | Khali chhod dein to free OSM use hoga. Google Places optional upgrade hai. |
| `OSM_NOMINATIM_URL` | No | `https://nominatim.openstreetmap.org/search` | Optional custom/self-hosted Nominatim endpoint. |
| `OSM_OVERPASS_URL` | No | `https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter` | Comma-separated list; app pehle available endpoint try karta hai. |

Netlify par **koi extra env var nahi chahiye** — free OSM provider by default active hai. Naam ke liye `LEAD_SEARCH_PROVIDER=osm` set karna optional hai.

---

## Fair-use aur performance

Public OpenStreetMap services (Nominatim + Overpass) shared community infrastructure hain. App unko respect karta hai:

- Requests **server-side** jaati hain (browser se nahi), identifying `User-Agent` ke saath (aap ka `APP_URL` + `ADMIN_EMAIL` contact).
- Nominatim sirf explicit search click par call hota hai (autocomplete nahi).
- Har search ka result aur geocoding **10 minute** ke liye serverless instance memory mein cache hota hai; same city search dobara OSM par nahi jaata.
- Lead-search endpoint par rate limit **30 searches/minute per admin** hai (plus global 900 requests/min budget).
- Overpass query max **300 elements** leti hai aur 8-second query timeout / 10-second HTTP timeout use karti hai; Nominatim 8-second timeout.
- Query specific tag filters (e.g. `amenity=dentist` etc.) use karti hai, poora city dump nahi.

Agar aap ko bohat zyada search volume chahiye ya public Overpass rate-limit kare, to apna Nominatim/Overpass instance host karke `OSM_NOMINATIM_URL` / `OSM_OVERPASS_URL` set kar sakte hain.

---

## UI mein kaise use karein

1. **Find Leads** open karein.
2. Niche/keywords like `Dental clinics`, city `Austin`, country `United States`.
3. Optional filters:
   - **Website status**: `Website listed` ya `No website listed`
   - **Website quality (from your audits)**: `Needs an audit`, `Weak`, `Fair`, `Strong`
4. **Search businesses** dabayein. Result header par `OpenStreetMap (free)` aur item par OpenStreetMap map link dikhega.
5. Results par **Add to CRM** ya checkbox se select karke **Add selected** dabayein.
6. **Export CSV** se current page ke results download kar sakte hain (email column ke saath).

**Business name only search:** agar aap sirf business ka naam likhein (city/country khali), to Nominatim naam se matching named places return karta hai. Behtar results ke liye city/country bhi dein.

---

## Honest limitations

- **"No website listed" proof nahi hai** ke business ka website nahi hai — iska matlab sirf ye hai ke OpenStreetMap listing par website tag nahi hai.
- OSM par **ratings/reviews nahi** hote — CRM/UI mein rating khali dikhegi.
- Kuch businesses OSM par mapped hi nahi hongi; Google Maps par listings zyada complete ho sakti hain.
- OSM data mein kabhi purani phone/website/address ho sakti hai — outreach se pehle verify karein.
- `email` field tabhi aayega jab OSM listing par `email` ya `contact:email` tag ho (Google Places email nahi deta).
- Permanently closed filter Google Places jaisa strong nahi hai kyunki OSM mein standard closed status har jagah nahi hota.

---

## Errors aur troubleshooting

| Error / symptom | Wajah / hal |
|---|---|
| `OSM_LOCATION_NOT_FOUND` (422) | City/country ka naam galat ya OSM geocoder ko nahi mila. Spelling check karein ya nearby bara city try karein. |
| `OSM_RATE_LIMITED` (502) | Public Overpass/Nominatim busy hai. 1 minute baad retry karein. |
| `OSM_UNREACHABLE` / `OSM_REQUEST_FAILED` (502) | OSM endpoint timeout/error. Retry karein; agar masla jari rahe to `OSM_OVERPASS_URL` mein alternate mirror set karein. |
| `OSM_QUERY_FAILED` (502) | Query time out ho gayi (bohat bara area/niche). City chhota karein ya niche specific karein. |
| `OSM_UNREACHABLE` on Netlify only | Function ka outbound network block hai (unlikely on Netlify) ya region/network issue. Netlify function logs check karein. |
| `PLACES_NOT_CONFIGURED` | Aap ne `LEAD_SEARCH_PROVIDER=google_places` set kiya hai magar key nahi. Ya key add karein ya `auto`/`osm` par wapas aayein. |
| Results kam ya khali | OSM coverage kam hai ya filters sakht hain. Niche broaden karein, filter `Any` karein, ya Google Places key optional add karein. |
| Search slow (3–8s) | Pehli baar Nominatim + Overpass round-trip; repeat searches 10 min cache se fast honge. |

---

## Free se Google Places par switch karna (optional)

Jab chahein:

1. Google Cloud mein **Places API (New)** enable karein aur API key banayein.
2. Netlify env mein `GOOGLE_PLACES_API_KEY` add karein (aur `LEAD_SEARCH_PROVIDER` ko `auto` rakhein ya `google_places` karein).
3. Naya deploy trigger karein. Integrations page par Lead discovery card ab `Google Places` dikhayega.

Wapas free par aane ke liye: `GOOGLE_PLACES_API_KEY` hata dein (ya `LEAD_SEARCH_PROVIDER=osm` set karein) aur redeploy karein.

---

## Verification

Local:

```powershell
npm run dev
# Login → Find Leads → Dental clinics + Austin + United States → Search businesses
```

Production deploy ke baad:

1. `https://YOUR-SITE.netlify.app/api/integrations/status` → `lead_discovery.provider: "openstreetmap"`, `free: true`, `configured: true`.
2. Find Leads par ek search chalayein aur kisi result ko CRM mein add karein → Google Sheet ke **Leads** tab mein row check karein (`source` = `OpenStreetMap`).
3. Tests: `npx vitest run tests/osm.test.ts` (mocked OSM responses) aur poora `npm test`.
