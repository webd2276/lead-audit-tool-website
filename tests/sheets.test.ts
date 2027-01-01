import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleSheetsRepository, type GoogleSheetsRepositoryOptions } from '../netlify/lib/repository/google-sheets';
import { SHEET_TABS, SHEET_TAB_NAMES, type SheetTabName } from '../netlify/lib/repository/sheets-schema';
import type { SheetsConfig } from '../netlify/lib/config';
import { UpstreamHttpError, isRetryableError, withRetry } from '../netlify/lib/google/retry';
import { makeLead } from './fixtures';
import { expectAppError } from './helpers';

const SHEETS_CONFIG: SheetsConfig = {
  configured: true,
  spreadsheetId: 'sheet-test-123',
  clientEmail: 'crm-bot@digitalwave.iam.gserviceaccount.com',
  privateKey: '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n',
  missing: [],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

class FakeSheets {
  tabs: Record<string, string[][]> = {};
  calls: { method: string; path: string; search: string; body: unknown }[] = [];
  /** Optional per-request overrides used to simulate failures. */
  failures: ((call: { method: string; path: string; search: string; body: unknown }, index: number) => Response | null) | null = null;
  /** Simulated spreadsheet-level status overrides for metadata / batch requests. */
  metaStatus: (() => Response | null) | null = null;
  private sheetIds = new Map<string, number>();

  constructor(initial?: Partial<Record<SheetTabName, string[][]>>) {
    for (const tab of SHEET_TAB_NAMES) {
      this.sheetIds.set(tab, SHEET_TAB_NAMES.indexOf(tab) + 100);
      const rows = initial?.[tab];
      if (rows) this.tabs[tab] = rows.map((row) => [...row]);
    }
  }

  fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init?.method || 'GET').toUpperCase();
    const path = decodeURIComponent(url.pathname);
    const search = url.search;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const call = { method, path, search, body };
    const index = this.calls.length;
    this.calls.push(call);

    if (this.failures) {
      const failure = this.failures(call, index);
      if (failure) return failure;
    }

    if (search.includes('fields=')) {
      const override = this.metaStatus?.();
      if (override) return override;
      return json({
        spreadsheetId: SHEETS_CONFIG.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${SHEETS_CONFIG.spreadsheetId}/edit`,
        sheets: Object.keys(this.tabs).map((title) => ({ properties: { sheetId: this.sheetIds.get(title) ?? 1, title } })),
      });
    }

    if (path.endsWith('/values:batchGet')) {
      const ranges = url.searchParams.getAll('ranges');
      return json({
        valueRanges: ranges.map((range) => {
          const tab = range.split('!')[0];
          const header = this.tabs[tab]?.[0];
          return header ? { range, values: [header] } : { range };
        }),
      });
    }

    if (path.endsWith('/values:batchUpdate')) {
      for (const update of (body as { data: { range: string; values: string[][] }[] }).data) {
        const range = update.range.split('!')[1];
        const match = /^A(\d+)(?::[A-Z]+(\d+))?$/.exec(range);
        if (!match) continue;
        const rowIndex = Number(match[1]) - 1;
        const tab = update.range.split('!')[0];
        const sheet = (this.tabs[tab] ??= []);
        while (sheet.length <= rowIndex) sheet.push([]);
        const width = Math.max(sheet[rowIndex]?.length ?? 0, update.values[0].length);
        sheet[rowIndex] = Array.from({ length: width }, (_, i) => update.values[0][i] ?? '');
      }
      return json({});
    }

    if (path.endsWith(':batchUpdate')) {
      type FakeBatchRequest = {
        addSheet?: { properties?: { title?: string; sheetId?: number } };
        deleteDimension?: { range?: { sheetId?: number; startIndex?: number; endIndex?: number } };
      };
      const requests = (body as { requests?: FakeBatchRequest[] }).requests ?? [];
      for (const request of requests) {
        const addSheet = request.addSheet;
        if (addSheet?.properties?.title) {
          const title = addSheet.properties.title;
          this.tabs[title] = [];
          this.sheetIds.set(title, addSheet.properties.sheetId ?? 900 + this.sheetIds.size);
        }
        const deleteRange = request.deleteDimension?.range;
        if (deleteRange) {
          const { sheetId, startIndex = 0, endIndex = 0 } = deleteRange;
          const title = [...this.sheetIds.entries()].find(([, id]) => id === sheetId)?.[0];
          if (title && this.tabs[title]) this.tabs[title].splice(startIndex, Math.max(0, endIndex - startIndex));
        }
      }
      return json({ replies: requests.map(() => ({})) });
    }

    const appendMatch = /\/values\/(.+):append$/.exec(path);
    if (appendMatch) {
      const tab = appendMatch[1].split('!')[0];
      const values = (body as { values: string[][] }).values;
      const sheet = (this.tabs[tab] ??= []);
      for (const row of values) sheet.push([...row]);
      return json({ updates: { updatedRows: values.length } });
    }

    const valuesMatch = /\/values\/(.+)$/.exec(path);
    if (valuesMatch) {
      const range = valuesMatch[1];
      const tab = range.split('!')[0];
      const sheet = (this.tabs[tab] ??= []);
      if (method === 'GET') return json({ values: sheet });
      if (method === 'PUT') {
        const rowMatch = /!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(range);
        if (rowMatch) {
          const startCol = rowMatch[1].split('').reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
          const rowIndex = Number(rowMatch[2]) - 1;
          const values = (body as { values: string[][] }).values[0] ?? [];
          while (sheet.length <= rowIndex) sheet.push([]);
          const row = sheet[rowIndex] ?? [];
          values.forEach((value, offset) => {
            row[startCol + offset] = value;
          });
          sheet[rowIndex] = row;
        }
        return json({});
      }
    }

    return json({ error: { message: `Unhandled fake Sheets request: ${method} ${path}${search}` } }, 500);
  });

  callsTo(fragment: string): typeof this.calls {
    return this.calls.filter((call) => call.path.includes(fragment));
  }
}

function makeRepo(fake: FakeSheets, overrides: Partial<GoogleSheetsRepositoryOptions> = {}) {
  return new GoogleSheetsRepository({
    config: SHEETS_CONFIG,
    fetchImpl: fake.fetch as unknown as typeof fetch,
    accessTokenProvider: async () => 'test-access-token',
    sleep: async () => undefined,
    random: () => 0,
    retries: 2,
    baseDelayMs: 10,
    ...overrides,
  });
}

describe('GoogleSheetsRepository schema bootstrap', () => {
  it('refuses to construct without complete Google Sheets configuration', () => {
    expect(() => new GoogleSheetsRepository({ config: { ...SHEETS_CONFIG, configured: false, missing: ['GOOGLE_SHEETS_SPREADSHEET_ID'] } })).toThrow(
      /Google Sheets is not configured/,
    );
    try {
      new GoogleSheetsRepository({ config: { ...SHEETS_CONFIG, configured: false, missing: [] } });
    } catch (error) {
      expect((error as { code?: string }).code).toBe('SHEETS_NOT_CONFIGURED');
    }
  });

  it('creates missing tabs and headers on first use and appends newer columns to existing tabs', async () => {
    const legacyHeader = SHEET_TABS.Leads.filter((column) => column !== 'assigned_owner' && column !== 'qualification_json');
    const fake = new FakeSheets({ Leads: [[...legacyHeader]] });
    const repo = makeRepo(fake);
    await repo.ping();

    // Missing tabs are added in one spreadsheet batchUpdate (not the values batch update).
    const schemaCalls = fake.calls.filter(
      (call) => call.method === 'POST' && call.path.endsWith(':batchUpdate') && !call.path.includes('/values:'),
    );
    expect(schemaCalls).toHaveLength(1);
    const titles = (schemaCalls[0].body as { requests: { addSheet: { properties: { title: string } } }[] }).requests.map(
      (request) => request.addSheet.properties.title,
    );
    expect(titles).toEqual(SHEET_TAB_NAMES.filter((tab) => tab !== 'Leads'));

    // The legacy Leads header gets the two newer columns appended; all other tabs get their full header row.
    const headerUpdates = fake.calls.filter((call) => call.path.endsWith('/values:batchUpdate'));
    expect(headerUpdates).toHaveLength(1);
    const data = (headerUpdates[0].body as { data: { range: string; values: string[][] }[] }).data;
    const leadsUpdate = data.find((entry) => entry.range === 'Leads!A1');
    expect(leadsUpdate?.values[0]).toEqual([...SHEET_TABS.Leads]);
    expect(data.map((entry) => entry.range)).toEqual(expect.arrayContaining(SHEET_TAB_NAMES.map((tab) => `${tab}!A1`)));
    expect(fake.tabs.Leads[0]).toEqual([...SHEET_TABS.Leads]);

    // A second call reuses the cached schema (no additional bootstrap requests).
    const callsAfterFirst = fake.calls.length;
    await repo.ping();
    expect(fake.calls.length).toBe(callsAfterFirst);

    const reads = fake.calls.filter((call) => call.search.includes('valueRenderOption=FORMATTED_VALUE'));
    expect(reads).toHaveLength(0);
  });

  it('does not call batchUpdate when every tab and header is already present', async () => {
    const initial = Object.fromEntries(SHEET_TAB_NAMES.map((tab) => [tab, [[...SHEET_TABS[tab]]]])) as Record<SheetTabName, string[][]>;
    const fake = new FakeSheets(initial);
    const repo = makeRepo(fake);
    await repo.ping();
    expect(fake.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
    expect(fake.calls.filter((call) => call.path.includes('batchGet'))).toHaveLength(1);
  });

  it('retries schema bootstrap after a failure instead of caching the rejection forever', async () => {
    const fake = new FakeSheets();
    let failing = true;
    fake.failures = (call) =>
      failing && call.search.includes('fields=') ? json({ error: { message: 'Backend error' } }, 500) : null;
    const repo = makeRepo(fake);
    await expect(repo.listLeads()).rejects.toBeInstanceOf(UpstreamHttpError);
    failing = false;
    const leads = await repo.listLeads();
    expect(leads).toEqual([]);
  });
});

describe('GoogleSheetsRepository CRUD against the Sheets API', () => {
  let fake: FakeSheets;
  let repo: GoogleSheetsRepository;

  beforeEach(() => {
    const initial = Object.fromEntries(SHEET_TAB_NAMES.map((tab) => [tab, [[...SHEET_TABS[tab]]]])) as Record<SheetTabName, string[][]>;
    fake = new FakeSheets(initial);
    repo = makeRepo(fake);
  });

  it('appends a new lead row in header order and reads it back with typed fields', async () => {
    const lead = makeLead({ opt_out: true });
    const created = await repo.createLead(lead);
    expect(created).toEqual(lead);

    const append = fake.callsTo(':append');
    expect(append).toHaveLength(1);
    const row = (append[0].body as { values: string[][] }).values[0];
    expect(row).toHaveLength(SHEET_TABS.Leads.length);
    expect(row[SHEET_TABS.Leads.indexOf('lead_id')]).toBe(lead.lead_id);
    expect(row[SHEET_TABS.Leads.indexOf('business_name')]).toBe('Bright Smile Dental');
    expect(row[SHEET_TABS.Leads.indexOf('opt_out')]).toBe('TRUE');
    expect(row[SHEET_TABS.Leads.indexOf('audit_score')]).toBe('');
    expect(row[SHEET_TABS.Leads.indexOf('qualification_json')]).toBe('');

    const leads = await repo.listLeads();
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      lead_id: lead.lead_id,
      business_name: lead.business_name,
      email: lead.email,
      opt_out: true,
      audit_score: null,
      opportunity_category: null,
      qualification: null,
    });

    const authHeaders = fake.calls.filter((call) => call.path.includes('values')).map((call) => call);
    expect(authHeaders.length).toBeGreaterThan(0);
  });

  it('serialises qualification JSON and restores it when reading leads', async () => {
    const lead = makeLead({
      audit_score: 37,
      opportunity_category: 'REDESIGN_REQUIRED',
      qualification: {
        score: 37,
        category: 'REDESIGN_REQUIRED',
        confidence: 'high',
        evidence: ['No mobile viewport'],
        opportunities: ['Responsive redesign'],
        recommended_services: ['Elementor Website Redesign'],
        reasoning: 'Outdated front end.',
        provider: 'deterministic',
        model: null,
        scored_at: '2026-03-10T10:00:00.000Z',
      },
    });
    await repo.createLead(lead);
    const [stored] = await repo.listLeads();
    expect(stored.qualification).toEqual(lead.qualification);
    expect(stored.audit_score).toBe(37);
    expect(stored.opportunity_category).toBe('REDESIGN_REQUIRED');
  });

  it('blocks duplicate lead IDs before appending', async () => {
    const lead = makeLead();
    await repo.createLead(lead);
    await expectAppError(repo.createLead(lead), { code: 'DUPLICATE_ID', status: 409 });
    expect(fake.callsTo(':append')).toHaveLength(1);
  });

  it('enforces optimistic expected checks on update and writes only when the row still matches', async () => {
    const lead = makeLead();
    await repo.createLead(lead);

    await expectAppError(repo.updateLead(lead.lead_id, { status: 'Qualified' }, { expected: { status: 'Contacted' } }), {
      code: 'LEAD_CONFLICT',
      status: 409,
    });
    expect(fake.calls.filter((call) => call.method === 'PUT')).toHaveLength(0);

    await expectAppError(repo.updateLead('lead_missing', { status: 'Qualified' }), { code: 'LEAD_NOT_FOUND', status: 404 });

    const updated = await repo.updateLead(lead.lead_id, { status: 'Qualified', notes: 'Great fit' }, { expected: { status: 'New' } });
    expect(updated.status).toBe('Qualified');
    expect(updated.notes).toBe('Great fit');
    expect(updated.created_at).toBe(lead.created_at);
    expect(updated.updated_at).not.toBe(lead.updated_at);

    const put = fake.calls.find((call) => call.method === 'PUT');
    expect(put).toBeTruthy();
    expect(put?.path).toContain('/values/Leads!A');
    const writtenRow = (put?.body as { values: string[][] }).values[0];
    expect(writtenRow[SHEET_TABS.Leads.indexOf('status')]).toBe('Qualified');
    expect(writtenRow[SHEET_TABS.Leads.indexOf('notes')]).toBe('Great fit');
  });

  it('deletes a lead row through a deleteDimension request scoped to the Leads sheet', async () => {
    const lead = makeLead();
    await repo.createLead(lead);
    await repo.deleteLead(lead.lead_id);

    const deleteCall = fake.calls.find((call) => call.path.endsWith(':batchUpdate') && call.method === 'POST' && !(call.body as { requests: unknown[] }).requests.every((request) => 'addSheet' in (request as object)));
    expect(deleteCall).toBeTruthy();
    const request = (deleteCall?.body as { requests: { deleteDimension: { range: Record<string, unknown> } }[] }).requests[0];
    expect(request.deleteDimension.range).toEqual({
      sheetId: 100,
      dimension: 'ROWS',
      startIndex: 1,
      endIndex: 2,
    });
    expect(await repo.listLeads()).toEqual([]);
  });

  it('stores, overwrites and deletes settings and suppression entries', async () => {
    await repo.setSetting('app.agency_name', 'DigitalWave');
    await repo.setSetting('app.agency_name', 'DigitalWave Agency');
    expect(await repo.getSettings()).toMatchObject({ 'app.agency_name': 'DigitalWave Agency' });

    await repo.addSuppression({ email: 'blocked@example.test', reason: 'Asked to stop', created_at: '2026-03-10T10:00:00.000Z' });
    expect(await repo.listSuppression()).toEqual([{ email: 'blocked@example.test', reason: 'Asked to stop', created_at: '2026-03-10T10:00:00.000Z' }]);
    await repo.addSuppression({ email: 'blocked@example.test', reason: 'Hard bounce', created_at: '2026-03-11T10:00:00.000Z' });
    expect(await repo.listSuppression()).toEqual([{ email: 'blocked@example.test', reason: 'Hard bounce', created_at: '2026-03-11T10:00:00.000Z' }]);
    await repo.removeSuppression('blocked@example.test');
    expect(await repo.listSuppression()).toEqual([]);
  });

  it('serializes concurrent writes through the per-instance queue', async () => {
    const leads = Array.from({ length: 8 }, (_, index) =>
      makeLead({ lead_id: `lead_${index}`, business_name: `Test Business ${index}`, email: `owner${index}@example${index}.test`, website: `https://example${index}.test`, phone: `+1 512 555 01${String(index).padStart(2, '0')}` }),
    );
    await Promise.all(leads.map((lead) => repo.createLead(lead)));
    const stored = await repo.listLeads();
    expect(stored.map((lead) => lead.lead_id).sort()).toEqual(leads.map((lead) => lead.lead_id).sort());
    expect(fake.callsTo(':append')).toHaveLength(8);
  });
});

describe('GoogleSheetsRepository error handling', () => {
  let fake: FakeSheets;

  beforeEach(() => {
    const initial = Object.fromEntries(SHEET_TAB_NAMES.map((tab) => [tab, [[...SHEET_TABS[tab]]]])) as Record<SheetTabName, string[][]>;
    fake = new FakeSheets(initial);
  });

  it('maps a missing spreadsheet (404) to SHEETS_NOT_FOUND without retrying', async () => {
    fake.metaStatus = () => json({ error: { message: 'Requested entity was not found.', status: 'NOT_FOUND' } }, 404);
    const repo = makeRepo(fake);
    const sleep = vi.fn(async () => undefined);
    Object.assign(repo, { sleep });
    await expectAppError(repo.ping(), { code: 'SHEETS_NOT_FOUND', status: 503 });
    expect(fake.fetch).toHaveBeenCalledTimes(1);
  });

  it('maps permission errors (403) to SHEETS_ACCESS_DENIED without retrying', async () => {
    fake.metaStatus = () => json({ error: { message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } }, 403);
    const repo = makeRepo(fake);
    const error = await expectAppError(repo.ping(), { code: 'SHEETS_ACCESS_DENIED', status: 503 });
    expect(error.message).toContain('Share the spreadsheet');
    expect(fake.fetch).toHaveBeenCalledTimes(1);
  });

  it('treats 403 quota/rate-limit responses as retryable rate limits and throws GOOGLE_RATE_LIMIT after exhausting retries', async () => {
    fake.metaStatus = () => json({ error: { message: 'Quota exceeded for quota metric', status: 'RESOURCE_EXHAUSTED' } }, 403);
    const sleep = vi.fn(async () => undefined);
    const repo = makeRepo(fake, { retries: 2, sleep });
    const error = await expectAppError(repo.ping());
    expect(error).toBeInstanceOf(UpstreamHttpError);
    expect((error as unknown as UpstreamHttpError).status).toBe(429);
    expect((error as unknown as UpstreamHttpError).upstreamCode).toBe('GOOGLE_RATE_LIMIT');
    expect(fake.fetch).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('retries transient 503 responses and succeeds when the API recovers', async () => {
    let failuresLeft = 2;
    fake.failures = (call) => {
      if (call.search.includes('fields=') && failuresLeft > 0) {
        failuresLeft -= 1;
        return json({ error: { message: 'The service is currently unavailable.', status: 'UNAVAILABLE' } }, 503);
      }
      return null;
    };
    const sleep = vi.fn(async (_ms: number) => undefined);
    const repo = makeRepo(fake, { retries: 2, sleep });
    await expect(repo.listLeads()).resolves.toEqual([]);
    // two failed metadata attempts + one successful metadata attempt + schema batchGet + Leads read
    expect(fake.calls.filter((call) => call.search.includes('fields='))).toHaveLength(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([10, 20]);
  });

  it('maps 401 responses to SHEETS_AUTH_FAILED without retrying', async () => {
    fake.metaStatus = () => json({ error: { message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } }, 401);
    const repo = makeRepo(fake);
    await expectAppError(repo.ping(), { code: 'SHEETS_AUTH_FAILED', status: 503 });
    expect(fake.fetch).toHaveBeenCalledTimes(1);
  });

  it('retries network failures and surfaces a descriptive error once retries are exhausted', async () => {
    fake.fetch.mockImplementation(async () => {
      throw new TypeError('fetch failed');
    });
    const sleep = vi.fn(async () => undefined);
    const repo = makeRepo(fake, { retries: 2, sleep });
    await expect(repo.ping()).rejects.toThrow(/fetch failed/);
    expect(fake.fetch).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('fails with SHEETS_AUTH_FAILED when the access token provider fails or returns nothing', async () => {
    const failing = makeRepo(fake, {
      accessTokenProvider: async () => {
        throw new Error('invalid_grant: Invalid JWT Signature');
      },
    });
    await expectAppError(failing.ping(), { code: 'SHEETS_AUTH_FAILED', status: 503 });
    expect(fake.fetch).not.toHaveBeenCalled();

    const empty = makeRepo(fake, { accessTokenProvider: async () => '' });
    await expectAppError(empty.ping(), { code: 'SHEETS_AUTH_FAILED', status: 503 });
    expect(fake.fetch).not.toHaveBeenCalled();
  });

  it('retries generic upstream 500 errors and throws UpstreamHttpError with the API message after exhaustion', async () => {
    fake.metaStatus = () => json({ error: { message: 'Internal error encountered.', status: 'INTERNAL' } }, 500);
    const sleep = vi.fn(async () => undefined);
    const repo = makeRepo(fake, { retries: 1, sleep });
    const error = await expectAppError(repo.ping());
    expect(error).toBeInstanceOf(UpstreamHttpError);
    expect((error as unknown as UpstreamHttpError).message).toBe('Internal error encountered.');
    expect((error as unknown as UpstreamHttpError).status).toBe(500);
    expect((error as unknown as UpstreamHttpError).upstreamCode).toBe('INTERNAL');
    expect(fake.fetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry non-idempotent business conflicts inside the repository queue', async () => {
    const repo = makeRepo(fake);
    await repo.createLead(makeLead({ lead_id: 'lead_x' }));
    const callsBefore = fake.fetch.mock.calls.length;
    await expectAppError(repo.createLead(makeLead({ lead_id: 'lead_x' })), { code: 'DUPLICATE_ID', status: 409 });
    // One read to detect the duplicate; no append attempt and no retry loops.
    expect(fake.fetch.mock.calls.length - callsBefore).toBe(1);
    expect(fake.callsTo(':append')).toHaveLength(1);
  });

  it('rejects writes to an uninitialised schema with SHEETS_SCHEMA_NOT_READY rather than guessing column positions', async () => {
    // Simulate a spreadsheet whose metadata reports tabs but whose header rows are all empty.
    for (const tab of SHEET_TAB_NAMES) fake.tabs[tab] = [];
    const repo = makeRepo(fake);
    // Bootstrap would recreate empty headers, so instead force the internal state after a successful bootstrap.
    await repo.ping();
    (repo as unknown as { headersByTab: Map<string, string[]> }).headersByTab.clear();
    const result = repo.createLead(makeLead());
    await expectAppError(result, { code: 'SHEETS_SCHEMA_NOT_READY', status: 500 });
  });
});

describe('withRetry and isRetryableError', () => {
  it('classifies retryable and non-retryable errors', () => {
    expect(isRetryableError(new UpstreamHttpError(429, 'rate limited'))).toBe(true);
    expect(isRetryableError(new UpstreamHttpError(503, 'unavailable'))).toBe(true);
    expect(isRetryableError(new UpstreamHttpError(400, 'bad request'))).toBe(false);
    expect(isRetryableError(new UpstreamHttpError(403, 'forbidden'))).toBe(false);
    expect(isRetryableError(Object.assign(new Error('nope'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isRetryableError(Object.assign(new Error('nope'), { name: 'AppError' }))).toBe(false);
    expect(isRetryableError(new TypeError('fetch failed'))).toBe(true);
    expect(isRetryableError(new TypeError('cannot read property of undefined'))).toBe(false);
    expect(isRetryableError(new Error('plain error'))).toBe(false);
  });

  it('stops immediately for non-retryable errors and computes capped exponential backoff with deterministic jitter', async () => {
    const sleep = vi.fn(async () => undefined);
    const attempt = vi.fn(async () => {
      throw new UpstreamHttpError(400, 'bad request');
    });
    await expect(withRetry(attempt, { retries: 5, sleep, random: () => 0.5 })).rejects.toThrow('bad request');
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();

    const sleeps: number[] = [];
    let calls = 0;
    const flaky = async () => {
      calls += 1;
      if (calls < 4) throw new UpstreamHttpError(503, 'unavailable');
      return 'ok';
    };
    const result = await withRetry(flaky, {
      retries: 3,
      baseDelayMs: 100,
      maxDelayMs: 250,
      random: () => 1,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(result).toBe('ok');
    // backoff: 100 + jitter 25 = 125; 200 + jitter 50 = 250; 250 (capped) + jitter 62 = 312
    expect(sleeps).toEqual([125, 250, 312]);
  });

  it('rethrows the last error after exhausting retries', async () => {
    let calls = 0;
    const alwaysFails = async () => {
      calls += 1;
      throw new UpstreamHttpError(500, `failure ${calls}`);
    };
    await expect(withRetry(alwaysFails, { retries: 2, sleep: async () => undefined })).rejects.toThrow('failure 3');
    expect(calls).toBe(3);
  });
});
