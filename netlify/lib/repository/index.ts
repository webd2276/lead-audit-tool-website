import { getSheetsConfig, isHostedRuntime } from '../config';
import { configError } from '../errors';
import { GoogleSheetsRepository } from './google-sheets';
import { LocalJsonRepository } from './local-json';
import type { CrmRepository } from './types';

export interface DatabaseSelection {
  provider: 'google_sheets' | 'local_json' | 'not_configured';
  configured: boolean;
  missing: string[];
  message: string;
  spreadsheet_url: string | null;
}

export function getDatabaseSelection(): DatabaseSelection {
  const requested = (process.env.DATABASE_PROVIDER || '').trim().toLowerCase();
  const sheets = getSheetsConfig();
  const hosted = isHostedRuntime();
  const spreadsheetUrl = sheets.spreadsheetId
    ? `https://docs.google.com/spreadsheets/d/${sheets.spreadsheetId}/edit`
    : null;

  if (requested === 'local') {
    if (hosted) {
      return {
        provider: 'not_configured',
        configured: false,
        missing: ['DATABASE_PROVIDER=google'],
        message:
          'Local JSON storage cannot be used on Netlify because the filesystem is ephemeral. Configure Google Sheets and set DATABASE_PROVIDER=google.',
        spreadsheet_url: null,
      };
    }
    return {
      provider: 'local_json',
      configured: true,
      missing: [],
      message: 'Using local JSON storage (development only). Configure Google Sheets before deploying.',
      spreadsheet_url: null,
    };
  }

  const wantsGoogle = requested === '' || requested === 'google' || requested === 'google_sheets' || requested === 'googlesheets';
  if (!wantsGoogle) {
    return {
      provider: 'not_configured',
      configured: false,
      missing: ['DATABASE_PROVIDER'],
      message: `Unknown DATABASE_PROVIDER "${requested}". Use "google" for Google Sheets (or "local" for local development only).`,
      spreadsheet_url: null,
    };
  }

  if (sheets.configured) {
    return {
      provider: 'google_sheets',
      configured: true,
      missing: [],
      message: 'Google Sheets repository configured.',
      spreadsheet_url: spreadsheetUrl,
    };
  }

  // Development convenience: with no explicit provider and no Google credentials, use the local JSON file.
  if (requested === '' && !hosted) {
    return {
      provider: 'local_json',
      configured: true,
      missing: [],
      message:
        'Google Sheets credentials are not configured, so the local JSON development repository is active. Configure Google Sheets before deploying.',
      spreadsheet_url: null,
    };
  }

  return {
    provider: 'not_configured',
    configured: false,
    missing: sheets.missing,
    message:
      'Google Sheets is not configured. Add the service account credentials and spreadsheet ID to enable the CRM database.',
    spreadsheet_url: null,
  };
}

let cachedRepository: CrmRepository | null = null;
let cachedKey = '';
let overrideRepository: CrmRepository | null = null;

/** Test-only hook: force handlers/services to use a specific repository (e.g. MemoryRepository). */
export function setRepositoryForTests(repository: CrmRepository | null): void {
  overrideRepository = repository;
  cachedRepository = null;
  cachedKey = '';
}

export function resetRepositoryForTests(): void {
  overrideRepository = null;
  cachedRepository = null;
  cachedKey = '';
}

export function getRepository(): CrmRepository {
  if (overrideRepository) return overrideRepository;

  const selection = getDatabaseSelection();
  if (!selection.configured) {
    throw configError(selection.message, 'DATABASE_NOT_CONFIGURED', { missing: selection.missing });
  }

  const key =
    selection.provider === 'google_sheets'
      ? `google:${getSheetsConfig().spreadsheetId}`
      : `local:${process.env.LOCAL_DATA_FILE || '.data/local-db.json'}`;

  if (!cachedRepository || cachedKey !== key) {
    cachedRepository = selection.provider === 'google_sheets' ? new GoogleSheetsRepository() : new LocalJsonRepository();
    cachedKey = key;
  }
  return cachedRepository;
}

export { GoogleSheetsRepository, LocalJsonRepository };
export * from './types';
export * from './sheets-schema';
