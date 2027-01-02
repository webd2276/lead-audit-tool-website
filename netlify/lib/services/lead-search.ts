import type { LeadSearchQuery } from '../../../shared/schemas';
import type { LeadSearchResult } from '../../../shared/types';
import { getLeadSearchConfig } from '../config';
import { configError } from '../errors';
import type { CrmRepository } from '../repository/types';
import { searchOpenStreetMap, type OsmSearchOptions } from './osm';
import { searchBusinesses, type SearchOptions } from './places';

export type LeadSearchOptions = SearchOptions & OsmSearchOptions;

/**
 * Dispatches lead discovery to the configured provider:
 * - LEAD_SEARCH_PROVIDER=auto (default): Google Places when GOOGLE_PLACES_API_KEY is set,
 *   otherwise the free OpenStreetMap provider (no API key/billing).
 * - google_places: requires GOOGLE_PLACES_API_KEY.
 * - osm / openstreetmap: always free OpenStreetMap provider.
 */
export async function searchLeads(
  repo: CrmRepository,
  query: LeadSearchQuery,
  actor: string,
  options: LeadSearchOptions = {},
): Promise<LeadSearchResult> {
  const config = getLeadSearchConfig();
  if (!config.configured) {
    throw configError(
      'Google Places is not configured. Add GOOGLE_PLACES_API_KEY or set LEAD_SEARCH_PROVIDER=osm to use the free OpenStreetMap provider.',
      'PLACES_NOT_CONFIGURED',
      { missing: config.missing },
    );
  }
  if (config.provider === 'openstreetmap') {
    return searchOpenStreetMap(repo, query, actor, {
      now: options.now,
      fetchImpl: options.fetchImpl,
      skipHistory: options.skipHistory,
    });
  }
  return searchBusinesses(repo, query, actor, options);
}
