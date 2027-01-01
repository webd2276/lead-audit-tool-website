import type {
  Activity,
  Audit,
  EmailDraft,
  Lead,
  SuppressionEntry,
} from '../../../shared/types';

export interface UpdateOptions<T> {
  /** Fail with a 409 conflict if any of these fields differ from the latest stored record. */
  expected?: Partial<T>;
}

export interface CrmRepository {
  readonly provider: 'google_sheets' | 'local_json' | 'memory';
  ping(): Promise<void>;

  listLeads(): Promise<Lead[]>;
  getLead(id: string): Promise<Lead | null>;
  createLead(lead: Lead): Promise<Lead>;
  createLeads(leads: Lead[]): Promise<Lead[]>;
  updateLead(id: string, patch: Partial<Lead>, options?: UpdateOptions<Lead>): Promise<Lead>;
  bulkUpdateLeads(ids: string[], patch: Partial<Lead>): Promise<Lead[]>;
  deleteLead(id: string): Promise<void>;

  listAudits(): Promise<Audit[]>;
  getAudit(id: string): Promise<Audit | null>;
  createAudit(audit: Audit): Promise<Audit>;
  attachAuditToLead(auditId: string, leadId: string | null): Promise<Audit>;

  listEmails(): Promise<EmailDraft[]>;
  getEmail(id: string): Promise<EmailDraft | null>;
  createEmail(email: EmailDraft): Promise<EmailDraft>;
  updateEmail(id: string, patch: Partial<EmailDraft>, options?: UpdateOptions<EmailDraft>): Promise<EmailDraft>;
  deleteEmail(id: string): Promise<void>;

  listActivities(): Promise<Activity[]>;
  createActivity(activity: Activity): Promise<Activity>;
  createActivities(activities: Activity[]): Promise<Activity[]>;

  /** Raw setting values. Blank values are treated as absent. */
  getSettings(): Promise<Record<string, string>>;
  setSetting(key: string, value: string): Promise<void>;

  listSuppression(): Promise<SuppressionEntry[]>;
  addSuppression(entry: SuppressionEntry): Promise<void>;
  removeSuppression(email: string): Promise<boolean>;
}
