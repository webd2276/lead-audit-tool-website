import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../netlify/lib/repository/memory';
import { searchLeads } from '../netlify/lib/services/lead-search';
import { listSearchHistory } from '../netlify/lib/services/places';
import { resetOsmCachesForTests, searchOpenStreetMap } from '../netlify/lib/services/osm';
import { makeLead } from './fixtures';

interface MockRoute {
  match: (url: string, init?: RequestInit) => boolean;
  respond: () => Response;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function mockFetch(routes: MockRoute[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const route = routes.find((candidate) => candidate.match(url, init));
    if (!route) throw new Error(`Unexpected fetch: ${url}`);
    return route.respond();
  }) as typeof fetch;
}

const austinGeo = {
  osm_type: 'relation',
  osm_id: 113314,
  lat: '30.2672',
  lon: '-97.7431',
  display_name: 'Austin, Travis County, Texas, United States',
  boundingbox: ['30.09', '30.52', '-97.94', '-97.56'],
  address: { city: 'Austin', state: 'Texas', country: 'United States', country_code: 'us' },
};

const baseQuery = {
  niche: 'Dental clinics',
  category: '',
  business_name: '',
  city: 'Austin',
  country: 'United States',
  website_filter: 'any' as const,
  website_quality: 'any' as const,
  pageToken: '',
  history: '0' as const,
  page: 1,
};

const overpassElements = [
  {
    type: 'node',
    id: 101,
    lat: 30.27,
    lon: -97.74,
    tags: {
      name: 'Bright Smile Dental',
      amenity: 'dentist',
      'addr:housenumber': '100',
      'addr:street': 'Main St',
      'addr:city': 'Austin',
      website: 'https://brightsmile.example',
      phone: '+1 512 555 0100',
      email: 'hello@brightsmile.example',
    },
  },
  {
    type: 'way',
    id: 202,
    center: { lat: 30.25, lon: -97.75 },
    tags: {
      name: 'Lone Star Bakery',
      shop: 'bakery',
      'addr:street': 'Oak Ave',
      'addr:city': 'Austin',
      phone: '+1 512 555 0101',
    },
  },
  {
    type: 'node',
    id: 303,
    tags: { name: 'Round Rock Clinic', amenity: 'clinic', 'addr:city': 'Round Rock' },
  },
];

describe('OpenStreetMap free lead discovery', () => {
  beforeEach(() => {
    resetOsmCachesForTests();
    delete process.env.LEAD_SEARCH_PROVIDER;
    delete process.env.GOOGLE_PLACES_API_KEY;
  });

  afterEach(() => {
    delete process.env.LEAD_SEARCH_PROVIDER;
    delete process.env.GOOGLE_PLACES_API_KEY;
    resetOsmCachesForTests();
  });

  it('geocodes the city, searches Overpass and maps real OSM tags into discovered businesses', async () => {
    const repo = new MemoryRepository({
      leads: [makeLead({ lead_id: 'lead_existing', business_name: 'Bright Smile Dental', website: 'https://brightsmile.example', city: 'Austin', country: 'United States' })],
    });
    let overpassBody = '';
    const fetchImpl = mockFetch([
      {
        match: (url) => url.startsWith('https://nominatim.openstreetmap.org/search'),
        respond: () => json([austinGeo]),
      },
      {
        match: (url) => url === 'https://overpass-api.de/api/interpreter',
        respond: () => json({ elements: overpassElements }),
      },
    ]);
    const wrappedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.body) overpassBody = decodeURIComponent(String(init.body).replace(/^data=/, ''));
      return fetchImpl(input, init);
    }) as typeof fetch;

    const result = await searchOpenStreetMap(repo, baseQuery, 'admin@test', {
      fetchImpl: wrappedFetch,
      now: () => new Date('2026-03-10T10:00:00.000Z'),
    });

    expect(result.source).toBe('openstreetmap');
    expect(result.returned).toBe(2);
    expect(result.total_available).toBe(2);
    expect(result.next_page_token).toBeNull();
    expect(overpassBody).toContain('area(3600113314)');
    expect(overpassBody).toContain('nwr["amenity"~"^(clinic|dentist|doctors|hospital|pharmacy|veterinary)$"]');

    const [dental, bakery] = result.items;
    expect(dental).toMatchObject({
      place_id: 'osm:node/101',
      business_name: 'Bright Smile Dental',
      category: 'dentist',
      address: '100 Main St, Austin',
      website: 'https://brightsmile.example/',
      phone: '+1 512 555 0100',
      email: 'hello@brightsmile.example',
      map_url: 'https://www.openstreetmap.org/node/101',
      rating: null,
      rating_count: null,
      city: 'Austin',
      country: 'United States',
      website_listing: 'listed',
      existing_lead_id: 'lead_existing',
    });
    expect(bakery).toMatchObject({
      place_id: 'osm:way/202',
      business_name: 'Lone Star Bakery',
      website: null,
      website_listing: 'not_listed',
      city: 'Austin',
      map_url: 'https://www.openstreetmap.org/way/202',
    });
    expect(result.notice).toContain('OpenStreetMap');
    expect(result.notice).toContain('1 result(s) were hidden');

    const history = await listSearchHistory(repo);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ result_count: 2, searched_by: 'admin@test' });
  });

  it('applies website and city filters before returning results', async () => {
    const repo = new MemoryRepository();
    const fetchImpl = mockFetch([
      { match: (url) => url.startsWith('https://nominatim.openstreetmap.org/search'), respond: () => json([austinGeo]) },
      { match: (url) => url.includes('overpass'), respond: () => json({ elements: overpassElements }) },
    ]);

    const withWebsite = await searchOpenStreetMap(
      repo,
      { ...baseQuery, website_filter: 'has_website' },
      'admin@test',
      { fetchImpl, skipHistory: true },
    );
    expect(withWebsite.items.map((item) => item.business_name)).toEqual(['Bright Smile Dental']);

    const noWebsite = await searchOpenStreetMap(
      repo,
      { ...baseQuery, website_filter: 'no_website_listed' },
      'admin@test',
      { fetchImpl, skipHistory: true },
    );
    expect(noWebsite.items.map((item) => item.business_name)).toEqual(['Lone Star Bakery']);
  });

  it('paginates OpenStreetMap results with a stable offset token', async () => {
    const repo = new MemoryRepository();
    const elements = Array.from({ length: 25 }, (_, index) => ({
      type: 'node',
      id: 1000 + index,
      tags: {
        name: `Dental Clinic ${String(index + 1).padStart(2, '0')}`,
        amenity: 'dentist',
        website: `https://clinic-${index + 1}.example`,
        'addr:city': 'Austin',
      },
    }));
    const fetchImpl = mockFetch([
      { match: (url) => url.startsWith('https://nominatim.openstreetmap.org/search'), respond: () => json([austinGeo]) },
      { match: (url) => url.includes('overpass'), respond: () => json({ elements }) },
    ]);

    const first = await searchOpenStreetMap(repo, baseQuery, 'admin@test', { fetchImpl, skipHistory: true });
    expect(first.items).toHaveLength(20);
    expect(first.total_available).toBe(25);
    expect(first.next_page_token).toBe('osm:20');
    expect(first.page).toBe(1);

    const second = await searchOpenStreetMap(
      repo,
      { ...baseQuery, page: 2, pageToken: first.next_page_token as string },
      'admin@test',
      { fetchImpl, skipHistory: true },
    );
    expect(second.items).toHaveLength(5);
    expect(second.next_page_token).toBeNull();
    expect(second.page).toBe(2);
    expect(second.items[0]?.business_name).toBe('Dental Clinic 21');
  });

  it('dispatches to the free provider automatically when no Google Places key is configured', async () => {
    const repo = new MemoryRepository();
    const fetchImpl = mockFetch([
      { match: (url) => url.startsWith('https://nominatim.openstreetmap.org/search'), respond: () => json([austinGeo]) },
      { match: (url) => url.includes('overpass'), respond: () => json({ elements: overpassElements }) },
    ]);

    const result = await searchLeads(repo, baseQuery, 'admin@test', { fetchImpl, skipHistory: true });
    expect(result.source).toBe('openstreetmap');
    expect(result.returned).toBe(2);
  });

  it('returns structured errors for missing queries, unknown locations and rate limits', async () => {
    const repo = new MemoryRepository();

    await expect(
      searchOpenStreetMap(repo, { ...baseQuery, niche: '', category: '', business_name: '' }, 'admin@test', { skipHistory: true }),
    ).rejects.toMatchObject({ code: 'SEARCH_QUERY_REQUIRED' });

    const notFoundFetch = mockFetch([{ match: () => true, respond: () => json([]) }]);
    await expect(
      searchOpenStreetMap(repo, baseQuery, 'admin@test', { fetchImpl: notFoundFetch, skipHistory: true }),
    ).rejects.toMatchObject({ code: 'OSM_LOCATION_NOT_FOUND' });

    const rateLimitedFetch = mockFetch([{ match: () => true, respond: () => json({ error: 'rate limited' }, 429) }]);
    await expect(
      searchOpenStreetMap(repo, baseQuery, 'admin@test', { fetchImpl: rateLimitedFetch, skipHistory: true }),
    ).rejects.toMatchObject({ code: 'OSM_RATE_LIMITED' });
  });

  it('only uses Google Places when it is explicitly selected without a key', async () => {
    const repo = new MemoryRepository();
    process.env.LEAD_SEARCH_PROVIDER = 'google_places';
    await expect(searchLeads(repo, baseQuery, 'admin@test', { skipHistory: true })).rejects.toMatchObject({
      code: 'PLACES_NOT_CONFIGURED',
    });
  });
});
