import type { LeadSearchQuery } from '../../../shared/schemas';
import type { DiscoveredBusiness, Lead, LeadSearchResult } from '../../../shared/types';
import { getAdminConfig, getAppUrl } from '../config';
import { badGateway, isAppError, unprocessable } from '../errors';
import type { CrmRepository } from '../repository/types';
import {
  buildExistingIndex,
  clean,
  evaluateWebsiteQuality,
  inferIndustry,
  normalizeText,
  sanitizeWebsite,
  saveSearchHistory,
} from './places';
import { buildLeadKeys, normalizeDomainForMatch } from './leads';

const NOMINATIM_DEFAULT_URL = 'https://nominatim.openstreetmap.org/search';
const OVERPASS_DEFAULT_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const NOMINATIM_TIMEOUT_MS = 8000;
const OVERPASS_TIMEOUT_MS = 10000;
const PAGE_SIZE = 20;
const OVERPASS_LIMIT = 300;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX_ENTRIES = 40;

export interface OsmSearchOptions {
  now?: () => Date;
  fetchImpl?: typeof fetch;
  skipHistory?: boolean;
}

interface NominatimAddress {
  city?: string;
  town?: string;
  village?: string;
  municipality?: string;
  county?: string;
  state?: string;
  postcode?: string;
  country?: string;
  country_code?: string;
}

interface NominatimResult {
  osm_type?: string;
  osm_id?: number;
  lat?: string;
  lon?: string;
  display_name?: string;
  name?: string;
  category?: string;
  type?: string;
  boundingbox?: string[];
  address?: NominatimAddress;
  extratags?: Record<string, string | undefined>;
  namedetails?: Record<string, string | undefined>;
}

interface OverpassElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string | undefined>;
}

interface OverpassPayload {
  elements?: OverpassElement[];
  remark?: string;
}

interface GeoContext {
  city: string | null;
  country: string | null;
  countryCode: string | null;
}

interface OsmCandidate {
  placeId: string;
  name: string;
  category: string | null;
  address: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  country: string | null;
  countryCode: string | null;
  mapUrl: string;
}

// ── Small in-process caches (per serverless instance) ───────────────────────────
const geocodeCache = new Map<string, { at: number; value: NominatimResult }>();
const overpassCache = new Map<string, { at: number; value: OverpassElement[] }>();
const nameSearchCache = new Map<string, { at: number; value: NominatimResult[] }>();

function cacheGet<T>(cache: Map<string, { at: number; value: T }>, key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function cacheSet<T>(cache: Map<string, { at: number; value: T }>, key: string, value: T): void {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

/** Test helper: clear the module-level response caches. */
export function resetOsmCachesForTests(): void {
  geocodeCache.clear();
  overpassCache.clear();
  nameSearchCache.clear();
}

function endpointFor(envValue: string | undefined, fallback: string | string[]): string[] {
  const raw = clean(envValue);
  if (!raw) return Array.isArray(fallback) ? fallback : [fallback];
  return raw.split(',').map((part) => part.trim()).filter(Boolean);
}

function userAgent(): string {
  const url = getAppUrl() || 'http://localhost:8888';
  const email = getAdminConfig().email || 'admin';
  return `DigitalWave-Prospect-AI/1.0 (+${url}; ${email})`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/"/g, '');
}

function humanize(value: string | undefined): string | null {
  const raw = clean(value);
  if (!raw) return null;
  return raw.replace(/[_;]+/g, ' ').replace(/\s+/g, ' ').trim() || null;
}

function validEmail(value: string | null | undefined): string | null {
  const email = clean(value).toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function candidateCity(address?: NominatimAddress): string | null {
  if (!address) return null;
  return clean(address.city || address.town || address.village || address.municipality || address.county) || null;
}

// ── OSM tag mapping: natural-language niches → Overpass selectors ───────────────
interface OsmRule {
  pattern: RegExp;
  selectors: string[];
}

const OSM_RULES: OsmRule[] = [
  {
    pattern: /restaurant|cafe|café|coffee|bakery|bistro|diner|pizzeria|food|eatery|bar\b|pub\b|fast food/,
    selectors: ['nwr["amenity"~"^(restaurant|cafe|fast_food|pub|bar|bakery|ice_cream|food_court)$"]'],
  },
  {
    pattern: /hotel|resort|hostel|motel|guest ?house|lodging|bed and breakfast/,
    selectors: ['nwr["tourism"~"^(hotel|guest_house|motel|hostel|apartment|chalet)$"]'],
  },
  {
    pattern: /travel|tour|tourism|trip|vacation/,
    selectors: ['nwr["office"="travel_agent"]', 'nwr["tourism"="information"]'],
  },
  {
    pattern: /clinic|dental|dentist|medical|doctor|health|physio|chiro|hospital|therapist|wellness|spa\b|orthodont|veterinar/,
    selectors: [
      'nwr["amenity"~"^(clinic|dentist|doctors|hospital|pharmacy|veterinary)$"]',
      'nwr["healthcare"]',
      'nwr["shop"~"^(beauty|massage|optician|hearing_aids)$"]',
    ],
  },
  {
    pattern: /real estate|realtor|property|estate agent|broker|letting/,
    selectors: ['nwr["office"~"^(estate_agent|property_management)$"]'],
  },
  {
    pattern: /e-?commerce|online store|online shop|dropship/,
    selectors: ['nwr["shop"]'],
  },
  {
    pattern: /cloth|boutique|fashion|apparel|garment|streetwear|shoe|sneaker/,
    selectors: ['nwr["shop"~"^(clothes|shoes|fashion|boutique|jewelry|bag|accessories)$"]'],
  },
  {
    pattern: /salon|beauty|barber|hairdress|nail|makeup|cosmetic|lash|brow/,
    selectors: ['nwr["shop"~"^(beauty|hairdresser|cosmetics|nail_salon|tattoo|massage)$"]'],
  },
  {
    pattern: /construction|builder|contractor|plumb|electrician|roof|hvac|carpent|paint|landscap|renovat/,
    selectors: ['nwr["craft"]', 'nwr["office"="construction_company"]', 'nwr["shop"~"^(doityourself|trade|hardware|paint)$"]'],
  },
  {
    pattern: /agency|marketing|seo|advertising|branding|web design|digital/,
    selectors: ['nwr["office"~"^(advertising_agency|marketing|it|company|consulting)$"]'],
  },
  {
    pattern: /law|account|consult|insurance|finance|bookkeep|tax/,
    selectors: ['nwr["office"~"^(lawyer|accountant|tax_advisor|insurance|financial|financial_advisor|consulting)$"]'],
  },
  {
    pattern: /auto|car repair|garage|mechanic/,
    selectors: ['nwr["shop"~"^(car_repair|car|tyres|car_parts)$"]'],
  },
  {
    pattern: /fitness|gym|yoga|pilates/,
    selectors: ['nwr["leisure"~"^(fitness_centre|sports_centre)$"]', 'nwr["amenity"="gym"]'],
  },
  {
    pattern: /law|service|repair|cleaning|laundry|tailor|local service/,
    selectors: ['nwr["shop"]', 'nwr["craft"]', 'nwr["office"]'],
  },
];

const GENERIC_SELECTORS = [
  'nwr["shop"]',
  'nwr["office"]',
  'nwr["craft"]',
  'nwr["amenity"~"^(restaurant|cafe|fast_food|pub|bar|bakery|clinic|dentist|doctors|pharmacy|veterinary|bank|driving_school|travel_agency)$"]',
  'nwr["tourism"~"^(hotel|guest_house|motel|hostel|apartment)$"]',
  'nwr["leisure"~"^(fitness_centre|sports_centre)$"]',
];

const GENERIC_WORDS = new Set([
  'clinic', 'clinics', 'shop', 'shops', 'store', 'stores', 'service', 'services', 'company', 'companies',
  'agency', 'agencies', 'firm', 'firms', 'business', 'businesses', 'local', 'near', 'me', 'the', 'and',
  'in', 'of', 'for', 'best', 'top', 'a', 'an',
]);

function buildSelectors(query: LeadSearchQuery): string[] {
  const niche = clean(query.niche);
  const category = clean(query.category);
  const businessName = clean(query.business_name);
  const haystack = normalizeText([niche, category, businessName].filter(Boolean).join(' '));

  const matched = OSM_RULES.find((rule) => rule.pattern.test(haystack));
  let selectors = matched ? [...matched.selectors] : [];

  if (selectors.length === 0) {
    const terms = normalizeText([niche, category].filter(Boolean).join(' '))
      .split(/\s+/)
      .filter((term) => term.length >= 3 && !GENERIC_WORDS.has(term));
    if (terms.length > 0) {
      const nameRegex = escapeRegex(terms.slice(0, 3).join('|'));
      selectors = [`nwr["name"~"${nameRegex}",i]`];
    } else {
      selectors = [...GENERIC_SELECTORS];
    }
  }

  if (businessName) {
    const nameRegex = escapeRegex(businessName).slice(0, 80);
    if (nameRegex) selectors = selectors.slice(0, 4).map((selector) => `${selector}["name"~"${nameRegex}",i]`);
  }

  return selectors.slice(0, 6);
}

// ── Nominatim (geocoding / name search) ─────────────────────────────────────────
async function callNominatim(
  params: Record<string, string>,
  fetchImpl: typeof fetch,
  label: string,
): Promise<NominatimResult[]> {
  const endpoint = endpointFor(process.env.OSM_NOMINATIM_URL, NOMINATIM_DEFAULT_URL)[0];
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        'User-Agent': userAgent(),
        Accept: 'application/json',
        'Accept-Language': 'en',
      },
      signal: AbortSignal.timeout(NOMINATIM_TIMEOUT_MS),
    });
  } catch {
    throw badGateway('OpenStreetMap geocoding did not respond in time. Try again in a moment.', 'OSM_UNREACHABLE');
  }

  if (response.status === 429) {
    throw badGateway('OpenStreetMap is rate-limiting requests right now. Wait a minute and try again.', 'OSM_RATE_LIMITED');
  }
  if (!response.ok) {
    throw badGateway(`OpenStreetMap ${label} returned HTTP ${response.status}. Try again later.`, 'OSM_REQUEST_FAILED');
  }
  const payload = (await response.json().catch(() => [])) as unknown;
  return Array.isArray(payload) ? (payload as NominatimResult[]) : [];
}

async function geocodeLocation(locationQuery: string, fetchImpl: typeof fetch): Promise<NominatimResult> {
  const cacheKey = normalizeText(locationQuery);
  const cached = cacheGet(geocodeCache, cacheKey);
  if (cached) return cached;

  const results = await callNominatim(
    { q: locationQuery, format: 'jsonv2', addressdetails: '1', limit: '1', 'accept-language': 'en' },
    fetchImpl,
    'geocoding',
  );
  const first = results[0];
  if (!first || !first.osm_type || !first.osm_id) {
    throw unprocessable(
      `OpenStreetMap could not find the location "${locationQuery}". Try a nearby larger city or check the spelling.`,
      'OSM_LOCATION_NOT_FOUND',
    );
  }
  cacheSet(geocodeCache, cacheKey, first);
  return first;
}

async function searchByName(businessName: string, fetchImpl: typeof fetch): Promise<NominatimResult[]> {
  const cacheKey = normalizeText(businessName);
  const cached = cacheGet(nameSearchCache, cacheKey);
  if (cached) return cached;

  const results = await callNominatim(
    {
      q: businessName,
      format: 'jsonv2',
      addressdetails: '1',
      extratags: '1',
      namedetails: '1',
      limit: '20',
      dedupe: '1',
      'accept-language': 'en',
    },
    fetchImpl,
    'search',
  );
  cacheSet(nameSearchCache, cacheKey, results);
  return results;
}

function contextFromNominatim(result: NominatimResult): GeoContext {
  const address = result.address || {};
  return {
    city: candidateCity(address),
    country: clean(address.country) || null,
    countryCode: clean(address.country_code).toUpperCase() || null,
  };
}

function nominatimNameToCandidate(result: NominatimResult): OsmCandidate | null {
  const type = clean(result.osm_type).toLowerCase();
  const id = result.osm_id;
  if (!id || !['node', 'way', 'relation'].includes(type)) return null;

  const category = clean(result.category).toLowerCase();
  const businessCategories = ['amenity', 'shop', 'office', 'craft', 'tourism', 'leisure', 'healthcare', 'industrial'];
  const extra = result.extratags || {};
  const hasContact = Boolean(extra.website || extra.phone || extra.email || extra['contact:website'] || extra['contact:phone'] || extra['contact:email'] || extra.url);
  if (!businessCategories.includes(category) && !hasContact) return null;

  const name = clean(result.namedetails?.name) || clean(result.name) || clean(result.display_name).split(',')[0]?.trim() || '';
  if (!name) return null;

  const addressParts = [
    [clean(result.address?.city || result.address?.town || result.address?.village), clean(result.address?.state)].filter(Boolean).join(', '),
    clean(result.address?.country),
  ].filter(Boolean);
  const website = sanitizeWebsite(extra.website || extra['contact:website'] || extra.url);
  const phone = clean(extra.phone || extra['contact:phone'] || extra['contact:mobile']) || null;
  const email = validEmail(extra.email || extra['contact:email']);
  const city = candidateCity(result.address);
  const country = clean(result.address?.country) || null;

  return {
    placeId: `osm:${type}/${id}`,
    name,
    category: humanize(result.type || category),
    address: clean(result.display_name) || (addressParts.length ? addressParts.join(', ') : null),
    website,
    phone,
    email,
    city,
    country,
    countryCode: clean(result.address?.country_code).toUpperCase() || null,
    mapUrl: `https://www.openstreetmap.org/${type}/${id}`,
  };
}

// ── Overpass (business POI search) ──────────────────────────────────────────────
function buildOverpassQuery(selectors: string[], location: NominatimResult, useBbox: boolean): string {
  let scopeDecl = '';
  let scope = '';
  const relationId = location.osm_type === 'relation' && location.osm_id ? 3600000000 + Number(location.osm_id) : NaN;
  const bbox = Array.isArray(location.boundingbox) && location.boundingbox.length === 4 ? location.boundingbox : null;

  if (!useBbox && Number.isFinite(relationId)) {
    scopeDecl = `area(${relationId})->.searchArea;`;
    scope = '(area.searchArea)';
  } else if (bbox) {
    const [south, north, west, east] = bbox;
    scope = `(${south},${west},${north},${east})`;
  } else {
    throw badGateway(
      'OpenStreetMap returned a location without usable boundaries. Try a nearby larger city.',
      'OSM_LOCATION_UNRESOLVED',
    );
  }

  const clauses = selectors.map((selector) => `  ${selector}${scope};`).join('\n');
  return `[out:json][timeout:8];\n${scopeDecl}\n(\n${clauses}\n);\nout center tags ${OVERPASS_LIMIT};`;
}

async function callOverpass(query: string, fetchImpl: typeof fetch): Promise<OverpassElement[]> {
  const cached = cacheGet(overpassCache, query);
  if (cached) return cached;

  const endpoints = endpointFor(process.env.OSM_OVERPASS_URL, OVERPASS_DEFAULT_ENDPOINTS);
  let lastError: unknown = null;

  for (const endpoint of endpoints) {
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': userAgent(),
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(OVERPASS_TIMEOUT_MS),
      });
    } catch {
      lastError = badGateway('OpenStreetMap search did not respond in time. Try again in a moment.', 'OSM_UNREACHABLE');
      continue;
    }

    if (response.status === 429) {
      lastError = badGateway('OpenStreetMap is rate-limiting searches right now. Wait a minute and try again.', 'OSM_RATE_LIMITED');
      continue;
    }
    if (!response.ok) {
      lastError = badGateway(`OpenStreetMap search returned HTTP ${response.status}. Try again later.`, 'OSM_REQUEST_FAILED');
      continue;
    }

    const payload = (await response.json().catch(() => ({}))) as OverpassPayload;
    const remark = clean(payload.remark).toLowerCase();
    if (remark && /(error|timed out|timeout|out of memory)/.test(remark)) {
      lastError = badGateway(
        'OpenStreetMap search failed or timed out. Try a smaller city or a narrower niche.',
        'OSM_QUERY_FAILED',
      );
      continue;
    }

    const elements = Array.isArray(payload.elements) ? payload.elements : [];
    cacheSet(overpassCache, query, elements);
    return elements;
  }

  throw lastError ?? badGateway('OpenStreetMap search is unavailable right now. Try again later.', 'OSM_UNREACHABLE');
}

function elementToCandidate(element: OverpassElement, context: GeoContext, query: LeadSearchQuery): OsmCandidate | null {
  const type = clean(element.type).toLowerCase();
  const id = element.id;
  if (!id || !['node', 'way', 'relation'].includes(type)) return null;
  const tags = element.tags || {};
  const name = clean(tags.name || tags.brand || tags.operator);
  if (!name) return null;

  const website = sanitizeWebsite(tags.website || tags['contact:website'] || tags.url);
  const phone = clean(tags.phone || tags['contact:phone'] || tags['contact:mobile']) || null;
  const email = validEmail(tags.email || tags['contact:email']);
  const cityTag = clean(tags['addr:city'] || tags['addr:town'] || tags['addr:village'] || tags['addr:suburb']);
  const city = cityTag || context.city || clean(query.city) || null;

  const rawCountryTag = clean(tags['addr:country']);
  const countryTag = rawCountryTag && rawCountryTag.length > 2 ? rawCountryTag : '';
  const countryCode = (countryTag ? '' : rawCountryTag.toUpperCase()) || context.countryCode || null;
  const country = countryTag || context.country || clean(query.country) || null;

  const street = [clean(tags['addr:housenumber']), clean(tags['addr:street'])].filter(Boolean).join(' ');
  const addressParts = [
    street,
    clean(tags['addr:city'] || tags['addr:town'] || tags['addr:village']),
    clean(tags['addr:state']),
    clean(tags['addr:postcode']),
  ].filter(Boolean);
  const address = addressParts.length ? addressParts.join(', ') : clean(tags['addr:full']) || null;

  const category =
    [tags.shop, tags.amenity, tags.office, tags.craft, tags.tourism, tags.leisure, tags.healthcare]
      .map(humanize)
      .find((value): value is string => value !== null && !['yes', 'no'].includes(value.toLowerCase())) ?? null;

  return {
    placeId: `osm:${type}/${id}`,
    name,
    category,
    address,
    website,
    phone,
    email,
    city,
    country,
    countryCode,
    mapUrl: `https://www.openstreetmap.org/${type}/${id}`,
  };
}

// ── Search orchestration ────────────────────────────────────────────────────────
function compareCandidates(a: OsmCandidate, b: OsmCandidate): number {
  const left = normalizeText(a.name);
  const right = normalizeText(b.name);
  if (left < right) return -1;
  if (left > right) return 1;
  if (a.placeId < b.placeId) return -1;
  if (a.placeId > b.placeId) return 1;
  return 0;
}

function resolveOffset(query: LeadSearchQuery): number {
  const match = /^osm:(\d+)$/.exec(query.pageToken || '');
  if (match) return Number(match[1]);
  return (query.page - 1) * PAGE_SIZE;
}

export async function searchOpenStreetMap(
  repo: CrmRepository,
  query: LeadSearchQuery,
  actor: string,
  options: OsmSearchOptions = {},
): Promise<LeadSearchResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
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

  const locationParts = [city, country].filter(Boolean).join(', ');
  const keywords = [niche, category, businessName].filter(Boolean).join(' ');
  const textQuery = `${keywords}${locationParts ? ` in ${locationParts}` : ''}`.replace(/\s+/g, ' ').trim().slice(0, 300);

  let candidates: OsmCandidate[] = [];
  let locationContext: GeoContext = { city: city || null, country: country || null, countryCode: null };

  if (!city && !country && businessName) {
    // Name-only search: Nominatim returns matching named places directly.
    const results = await searchByName(businessName, fetchImpl);
    const needle = normalizeText(businessName);
    candidates = results
      .map(nominatimNameToCandidate)
      .filter((candidate): candidate is OsmCandidate => Boolean(candidate))
      .filter((candidate) => normalizeText(candidate.name).includes(needle) || needle.includes(normalizeText(candidate.name)));
    const first = results.find((result) => result.address);
    if (first) locationContext = contextFromNominatim(first);
  } else {
    const geo = await geocodeLocation(locationParts, fetchImpl);
    locationContext = contextFromNominatim(geo);
    const selectors = buildSelectors(query);

    let elements: OverpassElement[];
    const canUseArea = geo.osm_type === 'relation' && Boolean(geo.osm_id);
    if (canUseArea) {
      try {
        elements = await callOverpass(buildOverpassQuery(selectors, geo, false), fetchImpl);
      } catch (error) {
        const hasBbox = Array.isArray(geo.boundingbox) && geo.boundingbox.length === 4;
        if (isAppError(error) && error.code === 'OSM_QUERY_FAILED' && hasBbox) {
          elements = await callOverpass(buildOverpassQuery(selectors, geo, true), fetchImpl);
        } else {
          throw error;
        }
      }
    } else {
      elements = await callOverpass(buildOverpassQuery(selectors, geo, true), fetchImpl);
    }

    const seenCandidates = new Set<string>();
    for (const element of elements) {
      const candidate = elementToCandidate(element, locationContext, query);
      if (!candidate || seenCandidates.has(candidate.placeId)) continue;
      seenCandidates.add(candidate.placeId);
      candidates.push(candidate);
    }
  }

  candidates.sort(compareCandidates);

  const [leads, audits] = await Promise.all([repo.listLeads(), repo.listAudits()]);
  const { auditByDomain, leadByDomain, leadByKey } = buildExistingIndex(leads, audits);

  const cityNeedle = normalizeText(city);
  const countryNeedle = normalizeText(country);
  const explicitCountryCode = /^[A-Za-z]{2}$/.test(country) ? country.toUpperCase() : null;

  const seen = new Set<string>();
  let duplicatesInPage = 0;
  let filteredOut = 0;
  const allItems: DiscoveredBusiness[] = [];

  for (const candidate of candidates) {
    if (seen.has(candidate.placeId)) {
      duplicatesInPage += 1;
      continue;
    }
    seen.add(candidate.placeId);

    // City / country post-filters (guards against bounding-box spill-over and name-only searches).
    if (city && cityNeedle) {
      const candidatesForCity = [candidate.city, candidate.address].filter(Boolean).map((value) => normalizeText(value as string));
      if (!candidatesForCity.some((value) => value.includes(cityNeedle))) {
        filteredOut += 1;
        continue;
      }
    }
    if (country) {
      if (explicitCountryCode) {
        if (candidate.countryCode && candidate.countryCode.toUpperCase() !== explicitCountryCode) {
          filteredOut += 1;
          continue;
        }
      } else if (countryNeedle) {
        const candidatesForCountry = [candidate.country, candidate.countryCode].filter(Boolean).map((value) => normalizeText(value as string));
        if (!candidatesForCountry.some((value) => value === countryNeedle || countryNeedle.includes(value) || value.includes(countryNeedle))) {
          filteredOut += 1;
          continue;
        }
      }
    }

    if (query.website_filter === 'has_website' && !candidate.website) {
      filteredOut += 1;
      continue;
    }
    if (query.website_filter === 'no_website_listed' && candidate.website) {
      filteredOut += 1;
      continue;
    }

    if (query.website_quality !== 'any') {
      const quality = evaluateWebsiteQuality(candidate.website, auditByDomain);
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

    const candidateKeys = buildLeadKeys({
      place_id: candidate.placeId,
      website: candidate.website,
      business_name: candidate.name,
      phone: candidate.phone,
      city: candidate.city,
      country: candidate.country,
    });
    let existingLead: Lead | null = null;
    for (const key of candidateKeys.keys()) {
      const found = leadByKey.get(key);
      if (found) {
        existingLead = found;
        break;
      }
    }
    if (!existingLead && candidate.website) existingLead = leadByDomain.get(normalizeDomainForMatch(candidate.website)) ?? null;
    const domain = normalizeDomainForMatch(candidate.website);
    const audit = domain ? auditByDomain.get(domain) : undefined;

    allItems.push({
      place_id: candidate.placeId,
      business_name: candidate.name,
      category: candidate.category,
      address: candidate.address,
      website: candidate.website,
      phone: candidate.phone,
      email: candidate.email,
      map_url: candidate.mapUrl,
      rating: null,
      rating_count: null,
      country: candidate.country,
      city: candidate.city,
      industry: inferIndustry({ niche: [niche, category].filter(Boolean).join(' ') || businessName, category: '' }),
      website_listing: candidate.website ? 'listed' : 'not_listed',
      existing_lead_id: existingLead?.lead_id ?? null,
      existing_audit_score: audit?.overall_score ?? existingLead?.audit_score ?? null,
    });
  }

  const offset = resolveOffset(query);
  const pageItems = allItems.slice(offset, offset + PAGE_SIZE);
  const nextOffset = offset + PAGE_SIZE;
  const nextPageToken = nextOffset < allItems.length ? `osm:${nextOffset}` : null;
  const page = Math.floor(offset / PAGE_SIZE) + 1;

  const notices: string[] = [];
  notices.push(
    'Results come from OpenStreetMap (free, no API key). OpenStreetMap is community-maintained: some businesses may be missing or have outdated details.',
  );
  notices.push(
    '"No website listed" only means no website link is present in the OpenStreetMap listing — it is not proof that the business has no website.',
  );
  if (allItems.length >= OVERPASS_LIMIT) {
    notices.push(`OpenStreetMap returned the first ${OVERPASS_LIMIT} matching places; refine your niche or city for a smaller, more relevant set.`);
  }
  if (filteredOut > 0) notices.push(`${filteredOut} result(s) were hidden by your city, country, website or website-quality filters.`);
  if (pageItems.length === 0) notices.push('No businesses matched. Try a broader niche, remove a filter, or search a nearby city.');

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

  if (offset === 0 && !options.skipHistory) {
    await saveSearchHistory(repo, filtersEcho, allItems.length, actor, options.now);
  }

  return {
    items: pageItems,
    next_page_token: nextPageToken,
    page,
    returned: pageItems.length,
    total_available: allItems.length,
    filters_echo: filtersEcho,
    duplicates_in_page: duplicatesInPage,
    source: 'openstreetmap',
    notice: notices.join(' '),
  };
}

// Keep the location context helper available for future source providers/tests.
export type { GeoContext };
