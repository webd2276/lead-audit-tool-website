import { beforeEach, describe, expect, it } from 'vitest';
import type { LeadCreateInput, LeadListQuery, LeadUpdateInput } from '../shared/schemas';
import { LEAD_EXPORT_HEADERS } from '../shared/csv';
import { MemoryRepository } from '../netlify/lib/repository/memory';
import {
  buildLeadKeys,
  bulkUpdateLeadStatus,
  createLead,
  deleteLead,
  exportLeadsCsv,
  findDuplicateLead,
  getLeadDetail,
  importLeads,
  listLeads,
  normalizeDomainForMatch,
  normalizeNameForMatch,
  normalizePhoneForMatch,
  sanitizeCsvCell,
  updateLead,
} from '../netlify/lib/services/leads';
import { addSuppression } from '../netlify/lib/services/suppression';
import { expectAppError } from './helpers';

const ACTOR = 'admin@digitalwave.test';

function leadInput(overrides: Partial<LeadCreateInput> = {}): LeadCreateInput {
  return {
    business_name: 'Bright Smile Dental',
    contact_name: 'Dr. Jane Lee',
    email: 'jane@brightsmile.test',
    phone: '+1 512 555 0100',
    website: 'https://brightsmile.test',
    country: 'United States',
    city: 'Austin',
    industry: 'Dental Clinics',
    source: 'Manual',
    place_id: null,
    priority: 'High',
    status: 'New',
    notes: 'Warm referral from a current client.',
    next_followup_at: null,
    opt_out: false,
    assigned_owner: null,
    ...overrides,
  };
}

function listQuery(overrides: Partial<LeadListQuery> = {}): LeadListQuery {
  return {
    page: 1,
    pageSize: 25,
    search: '',
    sortBy: 'created_at',
    sortDir: 'desc',
    ...overrides,
  };
}

describe('lead normalization helpers', () => {
  it('normalizes names, domains and phone numbers for duplicate matching', () => {
    expect(normalizeNameForMatch('Smith & Sons  Dental, LLC')).toBe('smith and sons dental llc');
    expect(normalizeDomainForMatch('https://www.BrightSmile.test/about?x=1')).toBe('brightsmile.test');
    expect(normalizeDomainForMatch('brightsmile.test')).toBe('brightsmile.test');
    expect(normalizeDomainForMatch('not a url')).toBe('');
    expect(normalizePhoneForMatch('+1 (512) 555-0100')).toBe('5125550100');
    expect(normalizePhoneForMatch('555-0100')).toBe('5550100');
    expect(normalizePhoneForMatch('123')).toBe('');
  });

  it('builds ordered identity keys with the strongest identifiers first', () => {
    const keys = buildLeadKeys({
      place_id: 'ChIJ123',
      website: 'https://www.brightsmile.test',
      email: 'Jane@BrightSmile.test',
      phone: '+1 512 555 0100',
      business_name: 'Bright Smile Dental',
      city: 'Austin',
    });
    expect([...keys.keys()]).toEqual([
      'place:ChIJ123',
      'domain:brightsmile.test',
      'email:jane@brightsmile.test',
      'phone:5125550100',
      'name:bright smile dental|city:austin',
    ]);
    expect(buildLeadKeys({ business_name: 'X' }).size).toBe(0);
  });
});

describe('createLead', () => {
  let repo: MemoryRepository;

  beforeEach(() => {
    repo = new MemoryRepository();
  });

  it('creates a normalized lead, assigns the actor as owner and records an activity', async () => {
    const created = await createLead(repo, leadInput(), ACTOR);
    expect(created.lead_id).toMatch(/^lead_/);
    expect(created.business_name).toBe('Bright Smile Dental');
    expect(created.email).toBe('jane@brightsmile.test');
    expect(created.assigned_owner).toBe(ACTOR);
    expect(created.audit_score).toBeNull();
    expect(created.opportunity_category).toBeNull();
    expect(created.qualification).toBeNull();
    expect(created.status).toBe('New');
    expect(created.created_at).toBe(created.updated_at);

    const activities = await repo.listActivities();
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({ lead_id: created.lead_id, activity_type: 'lead_created', created_by: ACTOR });
  });

  it('keeps an explicit assigned owner and normalizes whitespace and casing', async () => {
    const created = await createLead(
      repo,
      leadInput({ business_name: '  Bright   Smile   Dental  ', email: 'Jane@BrightSmile.TEST', assigned_owner: 'sales@digitalwave.test' }),
      ACTOR,
    );
    expect(created.business_name).toBe('Bright Smile Dental');
    expect(created.email).toBe('jane@brightsmile.test');
    expect(created.assigned_owner).toBe('sales@digitalwave.test');
  });

  it('rejects duplicates matched by place ID, domain, email, phone and name+city with DUPLICATE_LEAD', async () => {
    const original = await createLead(repo, leadInput(), ACTOR);

    const cases: { input: Partial<LeadCreateInput>; matchedOn: string }[] = [
      { input: { business_name: 'Totally Different Name', email: 'other@x.test', phone: null, website: null, place_id: 'ChIJ-abc' }, matchedOn: 'Google Place ID' },
      { input: { business_name: 'Another Name', email: 'other@x.test', phone: null, website: 'http://www.brightsmile.test/contact' }, matchedOn: 'website domain' },
      { input: { business_name: 'Another Name', email: 'JANE@brightsmile.test', phone: null, website: null }, matchedOn: 'email address' },
      { input: { business_name: 'Another Name', email: null, phone: '(512) 555-0100', website: null }, matchedOn: 'phone number' },
      { input: { business_name: 'Bright Smile Dental', email: null, phone: null, website: null, city: 'austin' }, matchedOn: 'business name and city' },
    ];

    // First add the place id to the stored lead so the place-ID case has something to match.
    await repo.updateLead(original.lead_id, { place_id: 'ChIJ-abc' });

    for (const testCase of cases) {
      const error = await expectAppError(createLead(repo, leadInput(testCase.input), ACTOR), {
        code: 'DUPLICATE_LEAD',
        status: 409,
      });
      expect(error.message).toContain('Bright Smile Dental');
      const details = (error as unknown as { details?: Record<string, unknown> }).details;
      expect(details?.existing_lead_id).toBe(original.lead_id);
      expect(details?.matched_on).toBe(testCase.matchedOn);
    }
    expect(await repo.listLeads()).toHaveLength(1);
  });

  it('allows leads that only share a business name in different cities', async () => {
    await createLead(repo, leadInput(), ACTOR);
    const second = await createLead(
      repo,
      leadInput({ city: 'Dallas', email: 'dallas@brightsmile.test', phone: null, website: null, place_id: null }),
      ACTOR,
    );
    expect(second.lead_id).not.toBe('lead_test_1');
    expect(await repo.listLeads()).toHaveLength(2);
  });

  it('adds an opt-out lead email to the suppression list immediately', async () => {
    const created = await createLead(repo, leadInput({ opt_out: true, email: 'OptOut@Example.test' }), ACTOR);
    expect(created.opt_out).toBe(true);
    const suppression = await repo.listSuppression();
    expect(suppression).toHaveLength(1);
    expect(suppression[0]).toMatchObject({ email: 'optout@example.test', reason: 'Lead marked opt-out in CRM' });
  });
});

describe('updateLead', () => {
  let repo: MemoryRepository;
  let leadId: string;

  beforeEach(async () => {
    repo = new MemoryRepository();
    const created = await createLead(repo, leadInput(), ACTOR);
    leadId = created.lead_id;
  });

  it('updates fields, logs an activity and returns the same record when nothing changed', async () => {
    const updated = await updateLead(
      repo,
      leadId,
      { status: 'Qualified', notes: 'Booked a discovery call.', priority: 'Medium', industry: 'Dental Clinics' },
      ACTOR,
    );
    expect(updated.status).toBe('Qualified');
    expect(updated.notes).toBe('Booked a discovery call.');
    expect(updated.priority).toBe('Medium');
    expect(updated.updated_at >= updated.created_at).toBe(true);

    const activities = await repo.listActivities();
    const types = activities.map((activity) => activity.activity_type).sort();
    expect(types).toEqual(['lead_created', 'lead_updated', 'status_changed']);
    expect(activities.find((activity) => activity.activity_type === 'status_changed')?.description).toContain('New to Qualified');

    const unchanged = await updateLead(repo, leadId, { status: 'Qualified' }, ACTOR);
    expect(unchanged.updated_at).toBe(updated.updated_at);
    expect(await repo.listActivities()).toHaveLength(3);
  });

  it('rejects a stale optimistic concurrency token with LEAD_CONFLICT', async () => {
    await expectAppError(updateLead(repo, leadId, { notes: 'x' }, ACTOR, '2020-01-01T00:00:00.000Z'), {
      code: 'LEAD_CONFLICT',
      status: 409,
    });
  });

  it('returns LEAD_NOT_FOUND for unknown ids', async () => {
    await expectAppError(updateLead(repo, 'lead_missing', { notes: 'x' }, ACTOR), { code: 'LEAD_NOT_FOUND', status: 404 });
  });

  it('clears the follow-up date when a lead is marked Won or Lost', async () => {
    const future = '2026-04-01T09:00:00.000Z';
    await updateLead(repo, leadId, { next_followup_at: future }, ACTOR);
    const lost = await updateLead(repo, leadId, { status: 'Lost' }, ACTOR);
    expect(lost.next_followup_at).toBeNull();
  });

  it('refuses to edit a lead into a duplicate of another lead', async () => {
    const other = await createLead(
      repo,
      leadInput({ business_name: 'Lone Star Orthodontics', email: 'hello@lonestar.test', phone: '+1 512 555 0199', website: 'https://lonestar.test' }),
      ACTOR,
    );
    await expectAppError(updateLead(repo, other.lead_id, { website: 'https://www.brightsmile.test' }, ACTOR), {
      code: 'DUPLICATE_LEAD',
      status: 409,
    });
    await expectAppError(updateLead(repo, other.lead_id, { phone: '512.555.0100' }, ACTOR), {
      code: 'DUPLICATE_LEAD',
      status: 409,
    });
    // Updating the lead's own fields must never collide with itself.
    const selfUpdate = await updateLead(repo, other.lead_id, { website: 'https://lonestar.test/home', notes: 'ok' }, ACTOR);
    expect(selfUpdate.website).toBe('https://lonestar.test/home');
  });

  it('adds a suppression entry when a lead is marked opted out', async () => {
    const updated = await updateLead(repo, leadId, { opt_out: true }, ACTOR);
    expect(updated.opt_out).toBe(true);
    const suppression = await repo.listSuppression();
    expect(suppression.map((entry) => entry.email)).toContain('jane@brightsmile.test');
  });

  it('marks the latest sent email as replied when a lead moves to a reply-or-later status', async () => {
    const sentAt = new Date().toISOString();
    await repo.createEmail({
      email_id: 'email_sent_1',
      lead_id: leadId,
      recipient: 'jane@brightsmile.test',
      subject: 'Quick note',
      body: 'Hello',
      status: 'sent',
      gmail_message_id: 'gmail-1',
      created_at: sentAt,
      sent_at: sentAt,
      reply_status: 'none',
      approved_by: ACTOR,
    });
    await updateLead(repo, leadId, { status: 'Replied' }, ACTOR);
    const [email] = await repo.listEmails();
    expect(email.reply_status).toBe('replied');
  });
});

describe('importLeads, bulk updates, deletion and CSV export', () => {
  let repo: MemoryRepository;

  beforeEach(async () => {
    repo = new MemoryRepository();
    await createLead(repo, leadInput(), ACTOR);
  });

  it('imports new rows while skipping duplicates of existing leads and duplicates within the batch', async () => {
    const result = await importLeads(
      repo,
      {
        source: 'CSV Import',
        rows: [
          leadInput({ email: 'dup@other.test', phone: null, website: 'https://brightsmile.test', business_name: 'Copycat Clinic' }),
          leadInput({ business_name: 'Lone Star Orthodontics', email: 'hello@lonestar.test', phone: null, website: 'https://lonestar.test' }),
          leadInput({ business_name: 'Lone Star Orthodontics', city: 'Austin', email: 'second@lonestar.test', phone: null, website: null }),
          leadInput({ business_name: 'Austin Pet Care', email: 'care@austinpet.test', phone: '+1 512 555 0177', website: 'https://austinpet.test', city: 'Austin' }),
        ],
      },
      ACTOR,
    );
    expect(result.imported).toBe(2);
    expect(result.skipped).toBe(2);
    expect(result.imported_leads.map((lead) => lead.business_name)).toEqual(['Lone Star Orthodontics', 'Austin Pet Care']);
    expect(result.imported_leads.every((lead) => lead.source === 'CSV Import')).toBe(true);
    expect(result.skipped_rows[0]).toMatchObject({ row: 2, business_name: 'Copycat Clinic', reason: 'Duplicate matched on website domain' });
    expect(result.skipped_rows[1]).toMatchObject({ row: 4, business_name: 'Lone Star Orthodontics', reason: 'Duplicate matched on business name and city' });
    expect(await repo.listLeads()).toHaveLength(3);
  });

  it('returns zero imports without writing leads when every row is a duplicate', async () => {
    const result = await importLeads(
      repo,
      { rows: [leadInput({ email: 'jane@brightsmile.test', website: null, phone: null, business_name: 'Different' })] },
      ACTOR,
    );
    expect(result).toMatchObject({ imported: 0, skipped: 1, imported_leads: [] });
    expect(await repo.listLeads()).toHaveLength(1);
  });

  it('registers suppression entries for imported opt-out rows', async () => {
    const result = await importLeads(
      repo,
      { rows: [leadInput({ business_name: 'Do Not Contact Co', email: 'dnc@example.test', phone: null, website: null, opt_out: true })] },
      ACTOR,
    );
    expect(result.imported).toBe(1);
    expect((await repo.listSuppression()).map((entry) => entry.email)).toEqual(['dnc@example.test']);
  });

  it('bulk updates statuses for existing ids and clears follow-ups for Won/Lost', async () => {
    const second = await createLead(
      repo,
      leadInput({ business_name: 'Lone Star Orthodontics', email: 'hello@lonestar.test', phone: null, website: 'https://lonestar.test' }),
      ACTOR,
    );
    const third = await createLead(
      repo,
      leadInput({ business_name: 'Austin Pet Care', email: 'care@austinpet.test', phone: null, website: 'https://austinpet.test' }),
      ACTOR,
    );
    const [first] = await repo.listLeads();
    await updateLead(repo, first.lead_id, { next_followup_at: '2026-04-01T09:00:00.000Z' }, ACTOR);

    const updated = await bulkUpdateLeadStatus(repo, [first.lead_id, second.lead_id, 'lead_missing'], 'Won', ACTOR);
    expect(updated).toHaveLength(2);
    expect(updated.every((lead) => lead.status === 'Won' && lead.next_followup_at === null)).toBe(true);
    expect((await repo.getLead(third.lead_id))?.status).toBe('New');

    await expectAppError(bulkUpdateLeadStatus(repo, ['lead_missing'], 'Lost', ACTOR), { code: 'LEAD_NOT_FOUND', status: 404 });
  });

  it('deletes a lead and keeps a deletion activity entry', async () => {
    const [lead] = await repo.listLeads();
    await deleteLead(repo, lead.lead_id, ACTOR);
    expect(await repo.getLead(lead.lead_id)).toBeNull();
    const deletion = (await repo.listActivities()).find((activity) => activity.activity_type === 'lead_deleted');
    expect(deletion?.description).toContain('Bright Smile Dental');
    await expectAppError(deleteLead(repo, lead.lead_id, ACTOR), { code: 'LEAD_NOT_FOUND', status: 404 });
  });

  it('filters, searches, sorts and paginates leads with per-status counts', async () => {
    await createLead(
      repo,
      leadInput({ business_name: 'Lone Star Orthodontics', email: 'hello@lonestar.test', phone: null, website: 'https://lonestar.test', city: 'Dallas', industry: 'Orthodontics', status: 'Qualified' }),
      ACTOR,
    );
    await createLead(
      repo,
      leadInput({ business_name: 'Austin Pet Care', email: 'care@austinpet.test', phone: null, website: 'https://austinpet.test', city: 'Austin', industry: 'Veterinary', status: 'Contacted' }),
      ACTOR,
    );
    // Audit scores are written by the audit/qualification pipeline, so seed one directly.
    await repo.updateLead((await repo.listLeads())[0].lead_id, { audit_score: 42 });

    const all = await listLeads(repo, listQuery());
    expect(all.total).toBe(3);
    expect(all.statusCounts).toMatchObject({ New: 1, Qualified: 1, Contacted: 1, Won: 0, Lost: 0 });

    const search = await listLeads(repo, listQuery({ search: 'orthodontics' }));
    expect(search.items.map((lead) => lead.business_name)).toEqual(['Lone Star Orthodontics']);

    const combinedFilter = await listLeads(repo, listQuery({ status: 'New', industry: 'Dental Clinics' }));
    expect(combinedFilter.items).toHaveLength(1);
    // Status counts ignore the active status filter but respect other filters.
    expect(combinedFilter.statusCounts?.Qualified).toBe(0);
    expect(combinedFilter.statusCounts?.New).toBe(1);

    const sortedByScore = await listLeads(repo, listQuery({ sortBy: 'audit_score', sortDir: 'asc' }));
    expect(sortedByScore.items[sortedByScore.items.length - 1].audit_score).toBeNull();
    expect(sortedByScore.items[0].audit_score).toBe(42);

    const paginated = await listLeads(repo, listQuery({ page: 2, pageSize: 2 }));
    expect(paginated.items).toHaveLength(1);
    expect(paginated.totalPages).toBe(2);

    const detail = await getLeadDetail(repo, search.items[0].lead_id);
    expect(detail.lead.business_name).toBe('Lone Star Orthodontics');
    expect(detail.activities.length).toBeGreaterThan(0);
  });

  it('neutralises spreadsheet formula injection in CSV exports', async () => {
    expect(sanitizeCsvCell('=HYPERLINK("http://evil.test")')).toBe('\'=HYPERLINK("http://evil.test")');
    expect(sanitizeCsvCell('+1 512')).toBe("'+1 512");
    expect(sanitizeCsvCell('-2+3')).toBe("'-2+3");
    expect(sanitizeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(sanitizeCsvCell('Plain text')).toBe('Plain text');
    expect(sanitizeCsvCell(null)).toBe('');

    await createLead(
      repo,
      leadInput({ business_name: '=cmd|calc', email: 'formula@example.test', phone: null, website: null, city: 'Austin' }),
      ACTOR,
    );
    const csv = await exportLeadsCsv(repo, listQuery());
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(LEAD_EXPORT_HEADERS.join(','));
    expect(csv).toContain("'=cmd|calc");
    expect(csv).not.toMatch(/(^|,)=cmd\|calc/m);
    expect(csv).toContain('Bright Smile Dental');
  });

  it('keeps suppression entries unique and case-insensitive', async () => {
    await addSuppression(repo, { email: 'Blocked@Example.test', reason: 'Asked to stop' }, ACTOR);
    await addSuppression(repo, { email: 'blocked@example.test', reason: 'Hard bounce' }, ACTOR);
    const entries = await repo.listSuppression();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ email: 'blocked@example.test', reason: 'Hard bounce' });
  });
});

describe('findDuplicateLead', () => {
  it('never reports a lead as a duplicate of itself when excluded', async () => {
    const repo = new MemoryRepository();
    const created = await createLead(repo, leadInput(), ACTOR);
    const existing = await repo.listLeads();
    expect(findDuplicateLead(created, existing, created.lead_id)).toBeNull();
    expect(findDuplicateLead({ ...created, lead_id: undefined }, existing)?.lead.lead_id).toBe(created.lead_id);
  });
});
