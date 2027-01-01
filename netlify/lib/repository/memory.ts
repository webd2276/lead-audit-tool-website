import type { Activity, Audit, EmailDraft, Lead, SuppressionEntry } from '../../../shared/types';
import { conflict, notFound } from '../errors';
import type { CrmRepository, UpdateOptions } from './types';

export interface RepositoryData {
  leads: Lead[];
  audits: Audit[];
  emails: EmailDraft[];
  activities: Activity[];
  settings: Record<string, string>;
  suppression: SuppressionEntry[];
}

export function emptyRepositoryData(): RepositoryData {
  return { leads: [], audits: [], emails: [], activities: [], settings: {}, suppression: [] };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function matchesExpected<T extends object>(current: T, expected?: Partial<T>): boolean {
  if (!expected) return true;
  return Object.entries(expected).every(([key, value]) => {
    const currentValue = (current as Record<string, unknown>)[key] ?? null;
    return Object.is(currentValue, value ?? null);
  });
}

/**
 * In-memory repository with a serialized write queue. Also serves as the base for the local JSON
 * repository, which overrides the persistence hooks. Google Sheets uses the same queue approach.
 */
export class MemoryRepository implements CrmRepository {
  readonly provider: 'memory' | 'local_json' | 'google_sheets' = 'memory';
  protected data: RepositoryData;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(initial?: Partial<RepositoryData>) {
    this.data = { ...emptyRepositoryData(), ...initial };
  }

  // Persistence hooks (overridden by LocalJsonRepository)
  protected async ready(): Promise<void> {}
  protected async persist(): Promise<void> {}

  protected enqueueWrite<T>(task: () => Promise<T> | T): Promise<T> {
    const run = this.writeQueue.then(async () => {
      await this.ready();
      return task();
    });
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async ping(): Promise<void> {
    await this.ready();
  }

  // ── Leads ────────────────────────────────────────────────────────────────────
  async listLeads(): Promise<Lead[]> {
    await this.ready();
    return clone(this.data.leads);
  }

  async getLead(id: string): Promise<Lead | null> {
    await this.ready();
    const lead = this.data.leads.find((item) => item.lead_id === id);
    return lead ? clone(lead) : null;
  }

  async createLead(lead: Lead): Promise<Lead> {
    return this.enqueueWrite(async () => {
      if (this.data.leads.some((item) => item.lead_id === lead.lead_id)) {
        throw conflict('A lead with this ID already exists', 'DUPLICATE_ID');
      }
      const record = clone(lead);
      this.data.leads.push(record);
      await this.persist();
      return clone(record);
    });
  }

  async createLeads(leads: Lead[]): Promise<Lead[]> {
    return this.enqueueWrite(async () => {
      const existing = new Set(this.data.leads.map((item) => item.lead_id));
      for (const lead of leads) {
        if (existing.has(lead.lead_id)) throw conflict('A lead with this ID already exists', 'DUPLICATE_ID');
        existing.add(lead.lead_id);
      }
      const records = leads.map((lead) => clone(lead));
      this.data.leads.push(...records);
      await this.persist();
      return clone(records);
    });
  }

  async updateLead(id: string, patch: Partial<Lead>, options?: UpdateOptions<Lead>): Promise<Lead> {
    return this.enqueueWrite(async () => {
      const index = this.data.leads.findIndex((item) => item.lead_id === id);
      if (index === -1) throw notFound('Lead not found', 'LEAD_NOT_FOUND');
      const current = this.data.leads[index];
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
      this.data.leads[index] = next;
      await this.persist();
      return clone(next);
    });
  }

  async bulkUpdateLeads(ids: string[], patch: Partial<Lead>): Promise<Lead[]> {
    return this.enqueueWrite(async () => {
      const idSet = new Set(ids);
      const now = patch.updated_at ?? new Date().toISOString();
      const updated: Lead[] = [];
      const { lead_id: _ignoredId, created_at: _ignoredCreated, ...safePatch } = patch;
      this.data.leads = this.data.leads.map((lead) => {
        if (!idSet.has(lead.lead_id)) return lead;
        const next = { ...lead, ...safePatch, updated_at: now };
        updated.push(next);
        return next;
      });
      await this.persist();
      return clone(updated);
    });
  }

  async deleteLead(id: string): Promise<void> {
    return this.enqueueWrite(async () => {
      const before = this.data.leads.length;
      this.data.leads = this.data.leads.filter((item) => item.lead_id !== id);
      if (this.data.leads.length === before) throw notFound('Lead not found', 'LEAD_NOT_FOUND');
      await this.persist();
    });
  }

  // ── Audits ───────────────────────────────────────────────────────────────────
  async listAudits(): Promise<Audit[]> {
    await this.ready();
    return clone(this.data.audits);
  }

  async getAudit(id: string): Promise<Audit | null> {
    await this.ready();
    const audit = this.data.audits.find((item) => item.audit_id === id);
    return audit ? clone(audit) : null;
  }

  async createAudit(audit: Audit): Promise<Audit> {
    return this.enqueueWrite(async () => {
      if (this.data.audits.some((item) => item.audit_id === audit.audit_id)) {
        throw conflict('An audit with this ID already exists', 'DUPLICATE_ID');
      }
      const record = clone(audit);
      this.data.audits.push(record);
      await this.persist();
      return clone(record);
    });
  }

  async attachAuditToLead(auditId: string, leadId: string | null): Promise<Audit> {
    return this.enqueueWrite(async () => {
      const index = this.data.audits.findIndex((item) => item.audit_id === auditId);
      if (index === -1) throw notFound('Audit not found', 'AUDIT_NOT_FOUND');
      const next: Audit = { ...this.data.audits[index], lead_id: leadId };
      this.data.audits[index] = next;
      await this.persist();
      return clone(next);
    });
  }

  // ── Emails ───────────────────────────────────────────────────────────────────
  async listEmails(): Promise<EmailDraft[]> {
    await this.ready();
    return clone(this.data.emails);
  }

  async getEmail(id: string): Promise<EmailDraft | null> {
    await this.ready();
    const email = this.data.emails.find((item) => item.email_id === id);
    return email ? clone(email) : null;
  }

  async createEmail(email: EmailDraft): Promise<EmailDraft> {
    return this.enqueueWrite(async () => {
      if (this.data.emails.some((item) => item.email_id === email.email_id)) {
        throw conflict('An email with this ID already exists', 'DUPLICATE_ID');
      }
      const record = clone(email);
      this.data.emails.push(record);
      await this.persist();
      return clone(record);
    });
  }

  async updateEmail(id: string, patch: Partial<EmailDraft>, options?: UpdateOptions<EmailDraft>): Promise<EmailDraft> {
    return this.enqueueWrite(async () => {
      const index = this.data.emails.findIndex((item) => item.email_id === id);
      if (index === -1) throw notFound('Email draft not found', 'EMAIL_NOT_FOUND');
      const current = this.data.emails[index];
      if (!matchesExpected(current, options?.expected)) {
        throw conflict('This email draft was changed by someone else. Refresh and try again.', 'EMAIL_CONFLICT');
      }
      const { email_id: _ignoredId, created_at: _ignoredCreated, ...safePatch } = patch;
      const next: EmailDraft = { ...current, ...safePatch, email_id: current.email_id, created_at: current.created_at };
      this.data.emails[index] = next;
      await this.persist();
      return clone(next);
    });
  }

  async deleteEmail(id: string): Promise<void> {
    return this.enqueueWrite(async () => {
      const before = this.data.emails.length;
      this.data.emails = this.data.emails.filter((item) => item.email_id !== id);
      if (this.data.emails.length === before) throw notFound('Email draft not found', 'EMAIL_NOT_FOUND');
      await this.persist();
    });
  }

  // ── Activities ───────────────────────────────────────────────────────────────
  async listActivities(): Promise<Activity[]> {
    await this.ready();
    return clone(this.data.activities);
  }

  async createActivity(activity: Activity): Promise<Activity> {
    return this.enqueueWrite(async () => {
      const record = clone(activity);
      this.data.activities.push(record);
      await this.persist();
      return clone(record);
    });
  }

  async createActivities(activities: Activity[]): Promise<Activity[]> {
    return this.enqueueWrite(async () => {
      const records = activities.map((activity) => clone(activity));
      this.data.activities.push(...records);
      await this.persist();
      return clone(records);
    });
  }

  // ── Settings ─────────────────────────────────────────────────────────────────
  async getSettings(): Promise<Record<string, string>> {
    await this.ready();
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.data.settings)) {
      if (typeof value === 'string' && value !== '') result[key] = value;
    }
    return result;
  }

  async setSetting(key: string, value: string): Promise<void> {
    return this.enqueueWrite(async () => {
      if (value === '') delete this.data.settings[key];
      else this.data.settings[key] = value;
      await this.persist();
    });
  }

  // ── Suppression ──────────────────────────────────────────────────────────────
  async listSuppression(): Promise<SuppressionEntry[]> {
    await this.ready();
    return clone(this.data.suppression);
  }

  async addSuppression(entry: SuppressionEntry): Promise<void> {
    return this.enqueueWrite(async () => {
      const email = entry.email.trim().toLowerCase();
      const existingIndex = this.data.suppression.findIndex((item) => item.email.toLowerCase() === email);
      if (existingIndex !== -1) {
        this.data.suppression[existingIndex] = { ...entry, email };
      } else {
        this.data.suppression.push({ ...entry, email });
      }
      await this.persist();
    });
  }

  async removeSuppression(email: string): Promise<boolean> {
    return this.enqueueWrite(async () => {
      const normalized = email.trim().toLowerCase();
      const before = this.data.suppression.length;
      this.data.suppression = this.data.suppression.filter((item) => item.email.toLowerCase() !== normalized);
      const removed = this.data.suppression.length !== before;
      if (removed) await this.persist();
      return removed;
    });
  }
}
