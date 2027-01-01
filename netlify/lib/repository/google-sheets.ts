import { JWT } from 'google-auth-library';
import {
  LEAD_STATUSES,
  OPPORTUNITY_CATEGORIES,
  PRIORITIES,
  EMAIL_STATUSES,
  type LeadStatus,
  type OpportunityCategory,
  type Priority,
} from '../../../shared/constants';
import type {
  Activity,
  Audit,
  EmailDraft,
  Lead,
  QualificationResult,
  SuppressionEntry,
} from '../../../shared/types';
import { getSheetsConfig, type SheetsConfig } from '../config';
import { AppError, configError, conflict, notFound } from '../errors';
import { UpstreamHttpError, withRetry } from '../google/retry';
import { logger } from '../logger';
import { matchesExpected } from './memory';
import { SHEET_TABS, SHEET_TAB_NAMES, type SheetTabName } from './sheets-schema';
import type { CrmRepository, UpdateOptions } from './types';

interface SpreadsheetMeta {
  spreadsheetId: string;
  spreadsheetUrl?: string;
  sheets: { properties: { sheetId: number; title: string } }[];
}

interface RawRow {
  rowNumber: number;
  cells: Record<string, string>;
}

interface BatchGetValuesResponse {
  valueRanges?: { range?: string; values?: string[][] }[];
}

export interface GoogleSheetsRepositoryOptions {
  config?: SheetsConfig;
  fetchImpl?: typeof fetch;
  accessTokenProvider?: () => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  retries?: number;
  baseDelayMs?: number;
}

const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

// ── Cell parsing helpers ────────────────────────────────────────────────────────
function emptyToNull(value: string | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = String(value);
  return trimmed === '' ? null : trimmed;
}

function parseNumberOrNull(value: string | undefined): number | null {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseBoolOrNull(value: string | undefined): boolean | null {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  return ['true', '1', 'yes', 'y'].includes(String(value).trim().toLowerCase());
}

function serializeCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function columnLetter(count: number): string {
  let n = count;
  let result = '';
  while (n > 0) {
    const remainder = (n - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result || 'A';
}

function isValidLeadStatus(value: string | undefined): value is LeadStatus {
  return Boolean(value && (LEAD_STATUSES as readonly string[]).includes(value));
}

function isValidCategory(value: string | undefined): value is OpportunityCategory {
  return Boolean(value && (OPPORTUNITY_CATEGORIES as readonly string[]).includes(value));
}

function isValidPriority(value: string | undefined): value is Priority {
  return Boolean(value && (PRIORITIES as readonly string[]).includes(value));
}

function parseQualification(raw: string | undefined): QualificationResult | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<QualificationResult>;
    if (parsed && typeof parsed.score === 'number' && isValidCategory(parsed.category)) {
      return parsed as QualificationResult;
    }
  } catch {
    // Ignore malformed qualification JSON — the lead remains usable.
  }
  return null;
}

// ── Entity ↔ row mapping ────────────────────────────────────────────────────────
function rowToLead(cells: Record<string, string>): Lead {
  const status = isValidLeadStatus(cells.status) ? cells.status : 'New';
  const category = isValidCategory(cells.opportunity_category) ? cells.opportunity_category : null;
  const priority = isValidPriority(cells.priority) ? cells.priority : null;
  return {
    lead_id: cells.lead_id || '',
    business_name: cells.business_name || '',
    contact_name: emptyToNull(cells.contact_name),
    email: emptyToNull(cells.email)?.toLowerCase() ?? null,
    phone: emptyToNull(cells.phone),
    website: emptyToNull(cells.website),
    country: emptyToNull(cells.country),
    city: emptyToNull(cells.city),
    industry: cells.industry || 'Other',
    source: cells.source || 'Manual',
    place_id: emptyToNull(cells.place_id),
    audit_score: parseNumberOrNull(cells.audit_score),
    opportunity_category: category,
    priority,
    status,
    notes: cells.notes || '',
    created_at: cells.created_at || '',
    updated_at: cells.updated_at || cells.created_at || '',
    last_contacted_at: emptyToNull(cells.last_contacted_at),
    next_followup_at: emptyToNull(cells.next_followup_at),
    opt_out: parseBoolOrNull(cells.opt_out) ?? false,
    assigned_owner: emptyToNull(cells.assigned_owner),
    qualification: parseQualification(cells.qualification_json),
  };
}

function valuesForLead(lead: Lead, headers: string[]): string[] {
  return headers.map((header) => {
    if (header === 'qualification_json') return lead.qualification ? JSON.stringify(lead.qualification) : '';
    const value = (lead as unknown as Record<string, unknown>)[header];
    return serializeCell(value);
  });
}

function rowToEmail(cells: Record<string, string>): EmailDraft {
  const status = (EMAIL_STATUSES as readonly string[]).includes(cells.status) ? (cells.status as EmailDraft['status']) : 'draft';
  return {
    email_id: cells.email_id || '',
    lead_id: emptyToNull(cells.lead_id),
    recipient: (cells.recipient || '').toLowerCase(),
    subject: cells.subject || '',
    body: cells.body || '',
    status,
    gmail_message_id: emptyToNull(cells.gmail_message_id),
    created_at: cells.created_at || '',
    sent_at: emptyToNull(cells.sent_at),
    reply_status: cells.reply_status === 'replied' ? 'replied' : 'none',
    approved_by: emptyToNull(cells.approved_by),
  };
}

function valuesForEmail(email: EmailDraft, headers: string[]): string[] {
  return headers.map((header) => serializeCell((email as unknown as Record<string, unknown>)[header]));
}

function rowToActivity(cells: Record<string, string>): Activity {
  return {
    activity_id: cells.activity_id || '',
    lead_id: emptyToNull(cells.lead_id),
    activity_type: cells.activity_type || 'note',
    description: cells.description || '',
    created_at: cells.created_at || '',
    created_by: cells.created_by || 'system',
  };
}

function valuesForActivity(activity: Activity, headers: string[]): string[] {
  return headers.map((header) => serializeCell((activity as unknown as Record<string, unknown>)[header]));
}

function rowToAudit(cells: Record<string, string>): Audit | null {
  if (!cells.audit_id) return null;
  try {
    const findings = JSON.parse(cells.findings_json || '');
    const recommendations = JSON.parse(cells.recommendations_json || '');
    if (!findings || typeof findings !== 'object' || !recommendations || typeof recommendations !== 'object') return null;
    return {
      audit_id: cells.audit_id,
      lead_id: emptyToNull(cells.lead_id),
      website: cells.website || '',
      http_status: parseNumberOrNull(cells.http_status),
      https_enabled: parseBoolOrNull(cells.https_enabled),
      page_title: emptyToNull(cells.page_title),
      meta_description: emptyToNull(cells.meta_description),
      viewport: parseBoolOrNull(cells.viewport),
      h1_present: parseBoolOrNull(cells.h1_present),
      image_alt_coverage: parseNumberOrNull(cells.image_alt_coverage),
      performance_score: parseNumberOrNull(cells.performance_score),
      accessibility_score: parseNumberOrNull(cells.accessibility_score),
      seo_score: parseNumberOrNull(cells.seo_score),
      overall_score: parseNumberOrNull(cells.overall_score),
      findings,
      recommendations,
      created_at: cells.created_at || '',
    };
  } catch {
    logger.warn('Skipping unreadable audit row', { audit_id: cells.audit_id });
    return null;
  }
}

function valuesForAudit(audit: Audit, headers: string[]): string[] {
  return headers.map((header) => {
    if (header === 'findings_json') return JSON.stringify(audit.findings);
    if (header === 'recommendations_json') return JSON.stringify(audit.recommendations);
    const value = (audit as unknown as Record<string, unknown>)[header];
    return serializeCell(value);
  });
}

function rowToSuppression(cells: Record<string, string>): SuppressionEntry {
  return {
    email: (cells.email || '').toLowerCase(),
    reason: cells.reason || '',
    created_at: cells.created_at || '',
  };
}

function validateRecordId(value: string | undefined): string {
  return value || '';
}

// ── Repository ──────────────────────────────────────────────────────────────────
/**
 * Google Sheets CRM repository.
 *
 * Design notes:
 * - All reads/writes go through the Sheets API v4 using a server-side service account (JWT).
 * - Tabs and headers are created automatically on first use; missing newer columns are appended.
 * - Writes are serialized in a per-instance promise queue and read-modify-write operations re-read
 *   the tab inside the queue. Optimistic checks (`expected`) detect common conflicts.
 * - Google Sheets offers no transactions or row locks. Cross-instance races remain possible in rare
 *   concurrent-write scenarios; see README "Google Sheets database" for guidance.
 */
export class GoogleSheetsRepository implements CrmRepository {
  readonly provider = 'google_sheets' as const;
  private readonly config: SheetsConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly accessTokenProvider?: () => Promise<string>;
  private readonly sleep?: (ms: number) => Promise<void>;
  private readonly random?: () => number;
  private readonly retries: number;
  private readonly baseDelayMs: number;

  private jwt: JWT | null = null;
  private schemaPromise: Promise<void> | null = null;
  private readonly headersByTab = new Map<SheetTabName, string[]>();
  private readonly sheetIds = new Map<string, number>();
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(options: GoogleSheetsRepositoryOptions = {}) {
    const config = options.config ?? getSheetsConfig();
    if (!config.configured) {
      throw configError(
        'Google Sheets is not configured. Set GOOGLE_SHEETS_SPREADSHEET_ID, GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY.',
        'SHEETS_NOT_CONFIGURED',
        { missing: config.missing },
      );
    }
    this.config = config;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.accessTokenProvider = options.accessTokenProvider;
    this.sleep = options.sleep;
    this.random = options.random;
    this.retries = options.retries ?? 4;
    this.baseDelayMs = options.baseDelayMs ?? 300;
  }

  // ── Transport ────────────────────────────────────────────────────────────────
  private async getAccessToken(): Promise<string> {
    try {
      if (this.accessTokenProvider) {
        const token = await this.accessTokenProvider();
        if (!token) throw new Error('Empty access token');
        return token;
      }
      if (!this.jwt) {
        this.jwt = new JWT({
          email: this.config.clientEmail,
          key: this.config.privateKey,
          scopes: [SHEETS_SCOPE],
        });
      }
      const response = await this.jwt.getAccessToken();
      const token = typeof response === 'string' ? response : response?.token;
      if (!token) throw new Error('Google auth library returned no token');
      return token;
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.error('Google service account authentication failed', { error });
      throw configError(
        'Google service account authentication failed. Verify GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY.',
        'SHEETS_AUTH_FAILED',
      );
    }
  }

  private async api<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    options: { body?: unknown } = {},
  ): Promise<T> {
    const url = `${API_BASE}/${encodeURIComponent(this.config.spreadsheetId)}${path}`;
    const run = async (): Promise<T> => {
      const token = await this.getAccessToken();
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        });
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause;
        throw new TypeError(`fetch failed: ${cause ? 'network error' : (error as Error).message}`);
      }

      const text = await response.text();
      let parsed: Record<string, unknown> | null = null;
      if (text) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = null;
        }
      }

      if (!response.ok) {
        const apiError = (parsed as { error?: { message?: string; status?: string } } | null)?.error;
        const message = apiError?.message || `Google Sheets API returned HTTP ${response.status}`;
        const upstreamCode = apiError?.status || '';
        if (response.status === 404) {
          throw configError(
            'Google Sheets spreadsheet was not found. Check GOOGLE_SHEETS_SPREADSHEET_ID and confirm the spreadsheet was shared with the service account.',
            'SHEETS_NOT_FOUND',
          );
        }
        if (response.status === 401) {
          this.jwt = null;
          throw configError(
            'Google Sheets authentication failed. Check the service account credentials in Netlify environment variables.',
            'SHEETS_AUTH_FAILED',
          );
        }
        if (response.status === 403) {
          const lower = message.toLowerCase();
          if (lower.includes('rate limit') || lower.includes('quota') || upstreamCode === 'RESOURCE_EXHAUSTED') {
            throw new UpstreamHttpError(429, message, 'GOOGLE_RATE_LIMIT');
          }
          throw configError(
            'Google Sheets denied access. Share the spreadsheet with the service account email as Editor and enable the Google Sheets API.',
            'SHEETS_ACCESS_DENIED',
          );
        }
        if (response.status === 400 && (upstreamCode === 'RESOURCE_EXHAUSTED' || /quota/i.test(message))) {
          throw new UpstreamHttpError(429, message, 'GOOGLE_RATE_LIMIT');
        }
        throw new UpstreamHttpError(response.status, message, upstreamCode || 'GOOGLE_SHEETS_ERROR');
      }
      return (parsed ?? undefined) as T;
    };

    return withRetry(run, {
      retries: this.retries,
      baseDelayMs: this.baseDelayMs,
      sleep: this.sleep,
      random: this.random,
    });
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(task);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  // ── Schema bootstrap ─────────────────────────────────────────────────────────
  async ping(): Promise<void> {
    await this.ensureSchema();
  }

  private async ensureSchema(): Promise<void> {
    if (!this.schemaPromise) {
      this.schemaPromise = this.initializeSchema().catch((error) => {
        this.schemaPromise = null;
        throw error;
      });
    }
    await this.schemaPromise;
  }

  private async getMeta(): Promise<SpreadsheetMeta> {
    return this.api<SpreadsheetMeta>('GET', '?fields=spreadsheetId,spreadsheetUrl,sheets.properties');
  }

  private async initializeSchema(): Promise<void> {
    let meta = await this.getMeta();
    const existingTitles = new Set(meta.sheets.map((sheet) => sheet.properties.title));
    const missingTabs = SHEET_TAB_NAMES.filter((tab) => !existingTitles.has(tab));

    if (missingTabs.length > 0) {
      try {
        await this.api('POST', ':batchUpdate', {
          body: {
            requests: missingTabs.map((title) => ({ addSheet: { properties: { title } } })),
          },
        });
      } catch (error) {
        // Another instance may have created the tabs concurrently — re-read metadata below.
        if (!(error instanceof UpstreamHttpError) || error.status !== 400) throw error;
      }
      meta = await this.getMeta();
    }

    this.sheetIds.clear();
    for (const sheet of meta.sheets) this.sheetIds.set(sheet.properties.title, sheet.properties.sheetId);

    const ranges = SHEET_TAB_NAMES.map((tab) => `${tab}!A1:ZZ1`);
    const query = ranges.map((range) => `ranges=${encodeURIComponent(range)}`).join('&');
    const headerResponse = await this.api<BatchGetValuesResponse>('GET', `/values:batchGet?${query}`);
    const updates: { range: string; values: string[][] }[] = [];

    SHEET_TAB_NAMES.forEach((tab, index) => {
      const expected = [...SHEET_TABS[tab]] as string[];
      const rawHeader = headerResponse.valueRanges?.[index]?.values?.[0] ?? [];
      let header = rawHeader.map((cell) => String(cell ?? '').trim());
      while (header.length > 0 && header[header.length - 1] === '') header.pop();

      if (header.length === 0) {
        header = expected;
        updates.push({ range: `${tab}!A1`, values: [header] });
      } else {
        const missingColumns = expected.filter((column) => !header.includes(column));
        if (missingColumns.length > 0) {
          header = [...header, ...missingColumns];
          updates.push({ range: `${tab}!A1`, values: [header] });
        }
      }
      this.headersByTab.set(tab, header);
    });

    if (updates.length > 0) {
      await this.api('POST', '/values:batchUpdate', {
        body: { valueInputOption: 'RAW', data: updates },
      });
    }
  }

  private getHeaders(tab: SheetTabName): string[] {
    const headers = this.headersByTab.get(tab);
    if (!headers) throw new AppError(500, 'SHEETS_SCHEMA_NOT_READY', 'Spreadsheet schema was not initialized');
    return headers;
  }

  // ── Raw tab operations ───────────────────────────────────────────────────────
  private async readTab(tab: SheetTabName): Promise<RawRow[]> {
    await this.ensureSchema();
    const headers = this.getHeaders(tab);
    const range = encodeURIComponent(`${tab}!A1:ZZ`);
    const response = await this.api<{ values?: string[][] }>(
      'GET',
      `/values/${range}?valueRenderOption=FORMATTED_VALUE`,
    );
    const rows = response?.values ?? [];
    const result: RawRow[] = [];
    for (let i = 1; i < rows.length; i += 1) {
      const row = rows[i] ?? [];
      if (row.every((cell) => String(cell ?? '').trim() === '')) continue;
      const cells: Record<string, string> = {};
      headers.forEach((header, columnIndex) => {
        cells[header] = row[columnIndex] === undefined || row[columnIndex] === null ? '' : String(row[columnIndex]);
      });
      result.push({ rowNumber: i + 1, cells });
    }
    return result;
  }

  private async appendRows(tab: SheetTabName, rows: string[][]): Promise<void> {
    await this.ensureSchema();
    if (rows.length === 0) return;
    const range = encodeURIComponent(`${tab}!A1`);
    await this.api('POST', `/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
      body: { values: rows },
    });
  }

  private async writeRow(tab: SheetTabName, rowNumber: number, values: string[]): Promise<void> {
    const range = `${tab}!A${rowNumber}:${columnLetter(values.length)}${rowNumber}`;
    await this.api('PUT', `/values/${encodeURIComponent(range)}?valueInputOption=RAW`, {
      body: { values: [values] },
    });
  }

  private async batchWriteRows(tab: SheetTabName, updates: { rowNumber: number; values: string[] }[]): Promise<void> {
    if (updates.length === 0) return;
    const data = updates.map((update) => ({
      range: `${tab}!A${update.rowNumber}:${columnLetter(update.values.length)}${update.rowNumber}`,
      values: [update.values],
    }));
    await this.api('POST', '/values:batchUpdate', {
      body: { valueInputOption: 'RAW', data },
    });
  }

  private async deleteRows(tab: SheetTabName, rowNumbers: number[]): Promise<void> {
    if (rowNumbers.length === 0) return;
    const sheetId = this.sheetIds.get(tab);
    if (sheetId === undefined) throw new AppError(500, 'SHEETS_SCHEMA_NOT_READY', 'Spreadsheet sheet ID is unavailable');
    const requests = [...rowNumbers]
      .sort((a, b) => b - a)
      .map((rowNumber) => ({
        deleteDimension: {
          range: { sheetId, dimension: 'ROWS', startIndex: rowNumber - 1, endIndex: rowNumber },
        },
      }));
    await this.api('POST', ':batchUpdate', { body: { requests } });
  }

  // ── Leads ────────────────────────────────────────────────────────────────────
  async listLeads(): Promise<Lead[]> {
    const rows = await this.readTab('Leads');
    return rows.filter((row) => validateRecordId(row.cells.lead_id)).map((row) => rowToLead(row.cells));
  }

  async getLead(id: string): Promise<Lead | null> {
    const rows = await this.readTab('Leads');
    const row = rows.find((item) => item.cells.lead_id === id);
    return row ? rowToLead(row.cells) : null;
  }

  async createLead(lead: Lead): Promise<Lead> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Leads');
      if (rows.some((row) => row.cells.lead_id === lead.lead_id)) {
        throw conflict('A lead with this ID already exists', 'DUPLICATE_ID');
      }
      const headers = this.getHeaders('Leads');
      await this.appendRows('Leads', [valuesForLead(lead, headers)]);
      return structuredClone(lead);
    });
  }

  async createLeads(leads: Lead[]): Promise<Lead[]> {
    if (leads.length === 0) return [];
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Leads');
      const ids = new Set(rows.map((row) => row.cells.lead_id));
      for (const lead of leads) {
        if (ids.has(lead.lead_id)) throw conflict('A lead with this ID already exists', 'DUPLICATE_ID');
        ids.add(lead.lead_id);
      }
      const headers = this.getHeaders('Leads');
      await this.appendRows('Leads', leads.map((lead) => valuesForLead(lead, headers)));
      return structuredClone(leads);
    });
  }

  async updateLead(id: string, patch: Partial<Lead>, options?: UpdateOptions<Lead>): Promise<Lead> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Leads');
      const row = rows.find((item) => item.cells.lead_id === id);
      if (!row) throw notFound('Lead not found', 'LEAD_NOT_FOUND');
      const current = rowToLead(row.cells);
      if (!matchesExpected(current, options?.expected)) {
        throw conflict('This lead was changed by someone else. Refresh and try again.', 'LEAD_CONFLICT');
      }
      const { lead_id: _ignoredId, created_at: _ignoredCreated, ...safePatch } = patch;
      const next: Lead = {
        ...current,
        ...safePatch,
        lead_id: current.lead_id,
        created_at: current.created_at,
        updated_at: patch.updated_at ?? new Date().toISOString(),
      };
      await this.writeRow('Leads', row.rowNumber, valuesForLead(next, this.getHeaders('Leads')));
      return next;
    });
  }

  async bulkUpdateLeads(ids: string[], patch: Partial<Lead>): Promise<Lead[]> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Leads');
      const idSet = new Set(ids);
      const headers = this.getHeaders('Leads');
      const now = patch.updated_at ?? new Date().toISOString();
      const { lead_id: _ignoredId, created_at: _ignoredCreated, ...safePatch } = patch;
      const updated: Lead[] = [];
      const writes: { rowNumber: number; values: string[] }[] = [];
      for (const row of rows) {
        if (!idSet.has(row.cells.lead_id)) continue;
        const current = rowToLead(row.cells);
        const next: Lead = { ...current, ...safePatch, updated_at: now };
        updated.push(next);
        writes.push({ rowNumber: row.rowNumber, values: valuesForLead(next, headers) });
      }
      await this.batchWriteRows('Leads', writes);
      return updated;
    });
  }

  async deleteLead(id: string): Promise<void> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Leads');
      const row = rows.find((item) => item.cells.lead_id === id);
      if (!row) throw notFound('Lead not found', 'LEAD_NOT_FOUND');
      await this.deleteRows('Leads', [row.rowNumber]);
    });
  }

  // ── Audits ───────────────────────────────────────────────────────────────────
  async listAudits(): Promise<Audit[]> {
    const rows = await this.readTab('Audits');
    return rows
      .map((row) => rowToAudit(row.cells))
      .filter((audit): audit is Audit => audit !== null);
  }

  async getAudit(id: string): Promise<Audit | null> {
    const rows = await this.readTab('Audits');
    const row = rows.find((item) => item.cells.audit_id === id);
    return row ? rowToAudit(row.cells) : null;
  }

  async createAudit(audit: Audit): Promise<Audit> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Audits');
      if (rows.some((row) => row.cells.audit_id === audit.audit_id)) {
        throw conflict('An audit with this ID already exists', 'DUPLICATE_ID');
      }
      await this.appendRows('Audits', [valuesForAudit(audit, this.getHeaders('Audits'))]);
      return structuredClone(audit);
    });
  }

  async attachAuditToLead(auditId: string, leadId: string | null): Promise<Audit> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Audits');
      const row = rows.find((item) => item.cells.audit_id === auditId);
      if (!row) throw notFound('Audit not found', 'AUDIT_NOT_FOUND');
      const current = rowToAudit(row.cells);
      if (!current) throw new AppError(500, 'AUDIT_DATA_CORRUPT', 'Audit record could not be read');
      const next: Audit = { ...current, lead_id: leadId };
      await this.writeRow('Audits', row.rowNumber, valuesForAudit(next, this.getHeaders('Audits')));
      return next;
    });
  }

  // ── Emails ───────────────────────────────────────────────────────────────────
  async listEmails(): Promise<EmailDraft[]> {
    const rows = await this.readTab('Emails');
    return rows.filter((row) => row.cells.email_id).map((row) => rowToEmail(row.cells));
  }

  async getEmail(id: string): Promise<EmailDraft | null> {
    const rows = await this.readTab('Emails');
    const row = rows.find((item) => item.cells.email_id === id);
    return row ? rowToEmail(row.cells) : null;
  }

  async createEmail(email: EmailDraft): Promise<EmailDraft> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Emails');
      if (rows.some((row) => row.cells.email_id === email.email_id)) {
        throw conflict('An email with this ID already exists', 'DUPLICATE_ID');
      }
      await this.appendRows('Emails', [valuesForEmail(email, this.getHeaders('Emails'))]);
      return structuredClone(email);
    });
  }

  async updateEmail(id: string, patch: Partial<EmailDraft>, options?: UpdateOptions<EmailDraft>): Promise<EmailDraft> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Emails');
      const row = rows.find((item) => item.cells.email_id === id);
      if (!row) throw notFound('Email draft not found', 'EMAIL_NOT_FOUND');
      const current = rowToEmail(row.cells);
      if (!matchesExpected(current, options?.expected)) {
        throw conflict('This email draft was changed by someone else. Refresh and try again.', 'EMAIL_CONFLICT');
      }
      const { email_id: _ignoredId, created_at: _ignoredCreated, ...safePatch } = patch;
      const next: EmailDraft = { ...current, ...safePatch, email_id: current.email_id, created_at: current.created_at };
      await this.writeRow('Emails', row.rowNumber, valuesForEmail(next, this.getHeaders('Emails')));
      return next;
    });
  }

  async deleteEmail(id: string): Promise<void> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Emails');
      const matching = rows.filter((row) => row.cells.email_id === id);
      if (matching.length === 0) throw notFound('Email draft not found', 'EMAIL_NOT_FOUND');
      await this.deleteRows('Emails', matching.map((row) => row.rowNumber));
    });
  }

  // ── Activities ───────────────────────────────────────────────────────────────
  async listActivities(): Promise<Activity[]> {
    const rows = await this.readTab('Activities');
    return rows.filter((row) => row.cells.activity_id).map((row) => rowToActivity(row.cells));
  }

  async createActivity(activity: Activity): Promise<Activity> {
    return this.enqueueWrite(async () => {
      await this.appendRows('Activities', [valuesForActivity(activity, this.getHeaders('Activities'))]);
      return structuredClone(activity);
    });
  }

  async createActivities(activities: Activity[]): Promise<Activity[]> {
    if (activities.length === 0) return [];
    return this.enqueueWrite(async () => {
      const headers = this.getHeaders('Activities');
      await this.appendRows('Activities', activities.map((activity) => valuesForActivity(activity, headers)));
      return structuredClone(activities);
    });
  }

  // ── Settings ─────────────────────────────────────────────────────────────────
  async getSettings(): Promise<Record<string, string>> {
    const rows = await this.readTab('Settings');
    const result: Record<string, string> = {};
    for (const row of rows) {
      const key = row.cells.setting_key;
      const value = row.cells.setting_value;
      if (key && value !== undefined && value !== '') result[key] = value;
    }
    return result;
  }

  async setSetting(key: string, value: string): Promise<void> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Settings');
      const existing = rows.find((row) => row.cells.setting_key === key);
      const now = new Date().toISOString();
      if (existing) {
        await this.api('PUT', `/values/${encodeURIComponent(`Settings!B${existing.rowNumber}:C${existing.rowNumber}`)}?valueInputOption=RAW`, {
          body: { values: [[value, now]] },
        });
      } else {
        await this.appendRows('Settings', [[key, value, now]]);
      }
    });
  }

  // ── Suppression ──────────────────────────────────────────────────────────────
  async listSuppression(): Promise<SuppressionEntry[]> {
    const rows = await this.readTab('Suppression');
    return rows.filter((row) => row.cells.email).map((row) => rowToSuppression(row.cells));
  }

  async addSuppression(entry: SuppressionEntry): Promise<void> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Suppression');
      const email = entry.email.trim().toLowerCase();
      const existing = rows.find((row) => row.cells.email.trim().toLowerCase() === email);
      const values = [email, entry.reason, entry.created_at];
      if (existing) {
        await this.writeRow('Suppression', existing.rowNumber, values);
      } else {
        await this.appendRows('Suppression', [values]);
      }
    });
  }

  async removeSuppression(email: string): Promise<boolean> {
    return this.enqueueWrite(async () => {
      const rows = await this.readTab('Suppression');
      const normalized = email.trim().toLowerCase();
      const matching = rows.filter((row) => row.cells.email.trim().toLowerCase() === normalized);
      if (matching.length === 0) return false;
      await this.deleteRows('Suppression', matching.map((row) => row.rowNumber));
      return true;
    });
  }
}
