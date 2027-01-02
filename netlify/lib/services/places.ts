import { TARGET_INDUSTRIES } from '../../../shared/constants';
import type { LeadSearchQuery } from '../../../shared/schemas';
import type { Audit, DiscoveredBusiness, Lead, LeadSearchResult, SearchHistoryEntry } from '../../../shared/types';
import { badGateway, configError, unprocessable } from '../errors';
import type { CrmRepository } from '../repository/types';
import { buildLeadKeys, normalizeDomainForMatch } from './leads';
import { newId, nowIso, safeJsonParse } from './helpers';
import { SEARCH_HISTORY_KEY } from './settings';

const PLACES_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
const PLACES_TIMEOUT_MS = 15000;
const HISTORY_LIMIT = 20;

const PLACES_FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.websiteUri',
  'places.nationalPhoneNumber',
  'places.internationalPhoneNumber',
  'places.googleMapsUri',
  'places.rating',
  'places.userRatingCount',
  'places.primaryType',
  'places.primaryTypeDisplayName',
  'places.addressComponents',
  'places.businessStatus',
  'nextPageToken',
].join(',');

// Common country names â†’ ISO 3166-1 alpha-2 for the Places regionCode hint.
const COUNTRY_CODES: Record<string, string> = {
  'united states': 'US', 'united states of america': 'US', usa: 'US', us: 'US', america: 'US',
  canada: 'CA', 'united kingdom': 'GB', uk: 'GB', 'great britain': 'GB', england: 'GB', scotland: 'GB', wales: 'GB',
  australia: 'AU', 'new zealand': 'NZ', ireland: 'IE', germany: 'DE', france: 'FR', spain: 'ES', portugal: 'PT',
  italy: 'IT', netherlands: 'NL', belgium: 'BE', switzerland: 'CH', austria: 'AT', sweden: 'SE', norway: 'NO',
  denmark: 'DK', finland: 'FI', poland: 'PL', 'czech republic': 'CZ', czechia: 'CZ', greece: 'GR', turkey: 'TR',
  'tÃ¼rkiye': 'TR', 'united arab emirates': 'AE', uae: 'AE', 'saudi arabia': 'SA', qatar: 'QA', kuwait: 'KW',
  bahrain: 'BH', oman: 'OM', israel: 'IL', egypt: 'EG', 'south africa': 'ZA', nigeria: 'NG', kenya: 'KE',
  morocco: 'MA', india: 'IN', pakistan: 'PK', bangladesh: 'BD', 'sri lanka': 'LK', nepal: 'NP',
  singapore: 'SG', malaysia: 'MY', indonesia: 'ID', thailand: 'TH', vietnam: 'VN', 'viet nam': 'VN',
  philippines: 'PH', china: 'CN', 'hong kong': 'HK', taiwan: 'TW', japan: 'JP', 'south korea': 'KR', 'korea': 'KR',
  mexico: 'MX', brazil: 'BR', argentina: 'AR', chile: 'CL', colombia: 'CO', peru: 'PE', uruguay: 'UY',
  'costa rica': 'CR', panama: 'PA', ecuador: 'EC', bolivia: 'BO', venezuela: 'VE', russia: 'RU', ukraine: 'UA',
  romania: 'RO', hungary: 'HU', bulgaria: 'BG', croatia: 'HR', serbia: 'RS', slovakia: 'SK', slovenia: 'SI',
  lithuania: 'LT', latvia: 'LV', estonia: 'EE', iceland: 'IS', luxembourg: 'LU', malta: 'MT', cyprus: 'CY',
};

export function clean(value: string | undefined | null): string {
  return (value || '').trim();
}

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function inferIndustry(query: Pick<LeadSearchQuery, 'niche' | 'category'>): string {
  const haystack = `${query.category} ${query.niche}`.toLowerCase();
  const rules: { pattern: RegExp; industry: string }[] = [
    { pattern: /restaurant|cafe|cafÃ©|coffee|bakery|bistro|diner|pizzeria|food|eatery|bar\b|pub\b/, industry: 'Restaurants' },
    { pattern: /hotel|resort|hostel|motel|guest ?house|lodging|bed and breakfast/, industry: 'Hotels' },
    { pattern: /travel|tour|tourism|trip|vacation|airline/, industry: 'Travel agencies' },
    { pattern: /clinic|dental|dentist|medical|doctor|health|physio|chiro|hospital|therapist|wellness|spa\b|orthodont/, industry: 'Clinics' },
    { pattern: /real estate|realtor|property|estate agent|broker|letting/, industry: 'Real estate' },
    { pattern: /e-?commerce|online store|online shop|dropship/, industry: 'E-commerce brands' },
    { pattern: /cloth|boutique|fashion|apparel|garment|streetwear|shoe|sneaker/, industry: 'Clothing stores' },
    { pattern: /salon|beauty|barber|hairdress|nail|makeup|cosmetic|lash|brow/, industry: 'Beauty salons' },
    { pattern: /construction|builder|contractor|plumb|electrician|roof|hvac|carpent|paint|landscap|renovat/, industry: 'Construction companies' },
    { pattern: /agency|marketing|seo|advertising|branding|web design|digital/, industry: 'Digital agencies' },
    { pattern: /law|account|consult|insurance|finance|bookkeep|tax|service|repair|cleaning|fitness|gym|studio/, industry: 'Local service businesses' },
  ];
  for (const rule of rules) {
    if (rule.pattern.test(haystack)) return rule.industry;
  }
  return 'Other';
}

export function inferCategoryLabel(query: Pick<LeadSearchQuery, 'niche' | 'category' | 'business_name'>): string {
  const niche = clean(query.niche);
  const category = clean(query.category);
  if (niche) return niche;
  if (category) return category;
  return clean(query.business_name);
}

interface PlacesAddressComponent {
  longText?: string;
  shortText?: string;
  types?: string[];
}

export interface RawPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  websiteUri?: string;
  nationalPhoneNumber?: string;
  internationalPhoneNumber?: string;
  googleMapsUri?: string;
  rating?: number;
  userRatingCount?: number;
  primaryType?: string;
  primaryTypeDisplayName?: { text?: string };
  addressComponents?: PlacesAddressComponent[];
  businessStatus?: string;
}

function componentValue(place: RawPlace, types: string[], field: 'longText' | 'shortText'): string | null {
  const components = place.addressComponents || [];
  for (const type of types) {
    const found = components.find((component) => (component.types || []).includes(type));
    const value = found?.[field];
    if (value) return value;
  }
  return null;
}

export function placeCity(place: RawPlace): string | null {
  return (
    componentValue(place, ['locality', 'postal_town', 'sublocality_level_1', 'sublocality', 'administrative_area_level_2'], 'longText') ||
    null
  );
}

export function placeCountry(place: RawPlace): string | null {
  return componentValue(place, ['country'], 'longText');
}

function placeCountryCode(place: RawPlace): string | null {
  return componentValue(place, ['country'], 'shortText');
}

export function sanitizeWebsite(raw: string | undefined): string | null {
  const value = clean(raw);
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function latestAuditByDomain(audits: Audit[]): Map<string, Audit> {
  const map = new Map<string, Audit>();
  const sorted = [...audits].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  for (const audit of sorted) {
    const domain = normalizeDomainForMatch(audit.website);
    if (domain && !map.has(domain)) map.set(domain, audit);
  }
  return map;
}

export function buildExistingIndex(leads: Lead[], audits: Audit[]) {
  const auditByDomain = latestAuditByDomain(audits);
  const leadByDomain = new Map<string, Lead>();
  const leadByKey = new Map<string, Lead>();
  for (const lead of leads) {
    for (const key of buildLeadKeys(lead).keys()) {
      if (!leadByKey.has(key)) leadByKey.set(key, lead);
    }
    const domain = normalizeDomainForMatch(lead.website);
    if (domain && !leadByDomain.has(domain)) leadByDomain.set(domain, lead);
    else if (domain && leadByDomain.has(domain)) {
      const existing = leadByDomain.get(domain) as Lead;
      if (lead.audit_score !== null && (existing.audit_score === null || lead.audit_score < existing.audit_score)) leadByDomain.set(domain, lead);
    }
  }
  return { auditByDomain, leadByDomain, leadByKey };
}

export function evaluateWebsiteQuality(
  website: string | null,
  auditByDomain: Map<string, Audit>,
): { status: 'needs_audit' | 'weak' | 'fair' | 'strong'; score: number | null } {
  if (!website) return { status: 'needs_audit', score: null };
  const audit = auditByDomain.get(normalizeDomainForMatch(website));
  if (!audit || audit.overall_score === null) return { status: 'needs_audit', score: null };
  if (audit.overall_score < 55) return { status: 'weak', score: audit.overall_score };
  if (audit.overall_score < 75) return { status: 'fair', score: audit.overall_score };
  return { status: 'strong', score: audit.overall_score };
}

export interface PlacesSearchResponse {
  places?: RawPlace[];
  nextPageToken?: string;
}

export async function callPlacesSearch(
  body: Record<string, unknown>,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PlacesSearchResponse> {
  let response: Response;
  try {
    response = await fetchImpl(PLACES_SEARCH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': PLACES_FIELD_MASK,
        accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PLACES_TIMEOUT_MS),
    });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    throw badGateway(
      name === 'TimeoutError' || name === 'AbortError'
        ? 'Google Places did not respond in time. Try again in a moment.'
        : 'Google Places could not be reached. Check the server network and try again.',
      'PLACES_UNREACHABLE',
    );
  }
  const payload = (await response.json().catch(() => ({}))) as PlacesSearchResponse & { error?: { message?: string; status?: string } };
  if (!response.ok) {
    if (response.status === 400 || response.status === 403) {
      throw badGateway(
        `Google Places rejected the request${payload.error?.message ? `: ${payload.error.message}` : ` (HTTP ${response.status})`}. Check that the Places API (New) is enabled and the API key allows it.`,
        'PLACES_REQUEST_FAILED',
      );
    }
    if (response.status === 429) throw badGateway('Google Places rate limit reached. Wait a moment and try again.', 'PLACES_RATE_LIMITED');
    throw badGateway(`Google Places returned HTTP ${response.status}. Try again later.`, 'PLACES_REQUEST_FAILED');
  }
  return payload;
}

export interface SearchOptions {
  now?: () => Date;
  fetchImpl?: typeof fetch;
  apiKey?: string;
  skipHistory?: boolean;
}

export async function searchBusinesses(
  repo: CrmRepository,
  query: LeadSearchQuery,
  actor: string,
  options: SearchOptions = {},
): Promise<LeadSearchResult> {
  const apiKey = clean(options.apiKey ?? process.env.GOOGLE_PLACES_API_KEY);
  if (!apiKey) {
    throw configError('Google Places is not configured. Add GOOGLE_PLACES_API_KEY to enable lead discovery.', 'PLACES_NOT_CONFIGURED', {
      missing: ['GOOGLE_PLACES_API_KEY'],
    });
  }

  const niche = clean(query.niche);
  const category = clean(query.category);
  const businessName = clean(query.business_name);
  const city = clean(query.city);
  const country = clean(query.country);
  if (!niche && !category && !businessName) {
    throw unprocessable('Enter a niche, business category or business name to search for leads.', 'SEARCH_QUERY_REQUIRED');
  }
  if (!city && !country && !businessName) {
    throw unprocessable('Add a city or country so results stay relevant to your target market.', 'SEARCH_LOCATION_REQUIRED');
  }

  const keywords = [niche, category, businessName].filter(Boolean).join(' ');
  const locationParts = [city, country].filter(Boolean).join(', ');
  const textQuery = [keywords, locationParts ? `in ${locationParts}` : ''].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);

  const countryCode = COUNTRY_CODES[normalizeText(country)] || (/^[A-Za-z]{2}$/.test(country) ? country.toUpperCase() : null);
  const body: Record<string, unknown> = {
    textQuery,
    pageSize: 20,
    languageCode: 'en',
  };
  if (countryCode) body.regionCode = countryCode;
  if (query.pageToken) body.pageToken = query.pageToken;

  const response = await callPlacesSearch(body, apiKey, options.fetchImpl);
  const rawPlaces = Array.isArray(response.places) ? response.places : [];

  const [leads, audits] = await Promise.all([repo.listLeads(), repo.listAudits()]);
  const { auditByDomain, leadByDomain, leadByKey } = buildExistingIndex(leads, audits);

  const cityNeedle = normalizeText(city);
  const countryNeedle = normalizeText(country);
  const explicitCountryCode = /^[A-Za-z]{2}$/.test(country) ? country.toUpperCase() : null;

  const seen = new Set<string>();
  let duplicatesInPage = 0;
  let filteredOut = 0;
  let closedFiltered = 0;
  const items: DiscoveredBusiness[] = [];

  for (const place of rawPlaces) {
    const placeId = clean(place.id);
    if (!placeId) continue;
    if (seen.has(placeId)) {
      duplicatesInPage += 1;
      continue;
    }
    seen.add(placeId);
    if (place.businessStatus === 'CLOSED_PERMANENTLY') {
      closedFiltered += 1;
      continue;
    }

    const website = sanitizeWebsite(place.websiteUri);
    const placeCityName = placeCity(place);
    const placeCountryName = placeCountry(place);
    const placeCountryShort = placeCountryCode(place);

    // City / country post-filtering (the API only supports a country-level regionCode hint).
    if (city && cityNeedle) {
      const candidates = [placeCityName, place.formattedAddress].filter(Boolean).map((value) => normalizeText(value as string));
      if (!candidates.some((value) => value.includes(cityNeedle))) {
        filteredOut += 1;
        continue;
      }
    }
    if (country && !explicitCountryCode && countryNeedle) {
      const candidates = [placeCountryName, placeCountryShort].filter(Boolean).map((value) => normalizeText(value as string));
      if (!candidates.some((value) => value === countryNeedle || countryNeedle.includes(value) || value.includes(countryNeedle))) {
        filteredOut += 1;
        continue;
      }
    }
    if (country && explicitCountryCode && placeCountryShort && placeCountryShort.toUpperCase() !== explicitCountryCode) {
      filteredOut += 1;
      continue;
    }

    // Website filter â€” "not listed" is only ever the absence of a website URI in Google's listing.
    if (query.website_filter === 'has_website' && !website) {
      filteredOut += 1;
      continue;
    }
    if (query.website_filter === 'no_website_listed' && website) {
      filteredOut += 1;
      continue;
    }

    // Website quality filter uses only audits already stored in the CRM.
    if (query.website_quality !== 'any') {
      const quality = evaluateWebsiteQuality(website, auditByDomain);
      if (query.website_quality === 'needs_audit') {
        if (quality.status !== 'needs_audit') {
          filteredOut += 1;
          continue;
        }
      } else if (quality.status !== query.website_quality) {
        filteredOut += 1;
        continue;
      }
    }

    const businessNameValue = clean(place.displayName?.text) || '(unnamed business)';
    const countryValue = placeCountryName || (countryCode ? country : null);
    const candidateKeys = buildLeadKeys({
      place_id: placeId,
      website,
      business_name: businessNameValue,
      phone: place.nationalPhoneNumber || place.internationalPhoneNumber || null,
      city: placeCityName,
      country: countryValue,
    });
    let existingLead: Lead | null = null;
    for (const key of candidateKeys.keys()) {
      const found = leadByKey.get(key);
      if (found) {
        existingLead = found;
        break;
      }
    }
    if (!existingLead && website) existingLead = leadByDomain.get(normalizeDomainForMatch(website)) ?? null;
    const domain = normalizeDomainForMatch(website);
    const audit = domain ? auditByDomain.get(domain) : undefined;

    items.push({
      place_id: placeId,
      business_name: businessNameValue,
      category: clean(place.primaryTypeDisplayName?.text) || clean(place.primaryType) || null,
      address: clean(place.formattedAddress) || null,
      website,
      phone: clean(place.nationalPhoneNumber) || clean(place.internationalPhoneNumber) || null,
      email: null,
      map_url: clean(place.googleMapsUri) || null,
      rating: typeof place.rating === 'number' ? place.rating : null,
      rating_count: typeof place.userRatingCount === 'number' ? place.userRatingCount : null,
      country: countryValue,
      city: placeCityName,
      industry: inferIndustry({ niche, category }),
      website_listing: website ? 'listed' : 'not_listed',
      existing_lead_id: existingLead?.lead_id ?? null,
      existing_audit_score: audit?.overall_score ?? existingLead?.audit_score ?? null,
    });
  }

  const nextPageToken = clean(response.nextPageToken) || null;
  const notices: string[] = [];
  notices.push('Website presence reflects what Google Maps lists for each business. "Not listed" means no website appears in the listing and is not proof that the business has no website.');
  if (nextPageToken) notices.push('Google Places returns up to 60 results per search (3 pages of 20). Results that match your filters may be fewer than the total available.');
  if (pageOf(query) > 1 || query.pageToken) notices.push('Pagination is powered by Google page tokens, which expire after a short time.');
  if (countryCode && !explicitCountryCode) notices.push(`Country filter applied as "${country}" (${countryCode}).`);
  if (closedFiltered > 0) notices.push(`${closedFiltered} permanently closed business(es) were hidden.`);
  if (filteredOut > 0) notices.push(`${filteredOut} result(s) were hidden by your city, country, website or website-quality filters.`);
  if (items.length === 0) notices.push('No businesses matched. Try a broader niche or a nearby city.');

  const filtersEcho: Record<string, string> = {
    niche,
    category,
    business_name: businessName,
    city,
    country,
    website_filter: query.website_filter,
    website_quality: query.website_quality,
    text_query: textQuery,
  };

  // Save fresh searches (first page, not from a page token) to search history.
  if (!query.pageToken && !options.skipHistory && pageOf(query) <= 1) {
    await saveSearchHistory(repo, filtersEcho, items.length, actor, options.now);
  }

  return {
    items,
    next_page_token: nextPageToken,
    page: pageOf(query),
    returned: items.length,
    total_available: nextPageToken ? null : items.length,
    filters_echo: filtersEcho,
    duplicates_in_page: duplicatesInPage,
    source: 'google_places',
    notice: notices.join(' '),
  };
}

function pageOf(query: LeadSearchQuery): number {
  return query.page ?? 1;
}

// â”€â”€ Search history â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
export async function listSearchHistory(repo: CrmRepository): Promise<SearchHistoryEntry[]> {
  const raw = (await repo.getSettings())[SEARCH_HISTORY_KEY];
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((entry): entry is SearchHistoryEntry => Boolean(entry && typeof entry === 'object' && typeof (entry as SearchHistoryEntry).id === 'string'));
}

export async function saveSearchHistory(
  repo: CrmRepository,
  filters: Record<string, string>,
  resultCount: number,
  actor: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  const history = await listSearchHistory(repo);
  const entry: SearchHistoryEntry = {
    id: newId('search'),
    filters,
    result_count: resultCount,
    searched_at: now().toISOString(),
    searched_by: actor,
  };
  // Collapse consecutive identical searches so pagination/retries do not flood history.
  const last = history[0];
  if (last && JSON.stringify(last.filters) === JSON.stringify(filters)) {
    history[0] = { ...last, result_count: resultCount, searched_at: entry.searched_at, searched_by: actor };
  } else {
    history.unshift(entry);
  }
  await repo.setSetting(SEARCH_HISTORY_KEY, JSON.stringify(history.slice(0, HISTORY_LIMIT)));
}

export async function clearSearchHistory(repo: CrmRepository, actor: string): Promise<void> {
  await repo.setSetting(SEARCH_HISTORY_KEY, JSON.stringify([]));
  void actor;
}

/** Convert a discovered business into the lead-create payload expected by POST /api/leads. */
export function discoveredToLeadInput(item: DiscoveredBusiness, existingIndustries: readonly string[] = TARGET_INDUSTRIES) {
  const source = item.map_url?.includes('openstreetmap.org') ? 'OpenStreetMap' : 'Google Places';
  return {
    business_name: item.business_name,
    contact_name: null,
    email: item.email,
    phone: item.phone,
    website: item.website,
    country: item.country,
    city: item.city,
    industry: existingIndustries.includes(item.industry) ? item.industry : 'Other',
    source,
    place_id: item.place_id,
    priority: null,
    status: 'New' as const,
    notes: item.address ? `Address: ${item.address}${item.map_url ? `\nMap: ${item.map_url}` : ''}` : '',
    next_followup_at: null,
    opt_out: false,
    assigned_owner: null,
  };
}
