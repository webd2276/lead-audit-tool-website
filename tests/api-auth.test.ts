import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  activities,
  aiEmailGenerate,
  authConfig,
  authLogin,
  authLogout,
  authSession,
  campaigns,
  dashboardStats,
  emails,
  followups,
  gmailAuthUrl,
  gmailSend,
  integrationsStatus,
  leadSearch,
  leadSearchHistory,
  leads,
  leadsExport,
  leadsImport,
  settingsGet,
  settingsUpdate,
  suppression,
} from '../netlify/lib/api/handlers';
import { resetApiRateLimitsForTests } from '../netlify/lib/http';
import { resetLoginRateLimiterForTests } from '../netlify/lib/auth';
import { MemoryRepository } from '../netlify/lib/repository/memory';
import { resetRepositoryForTests, setRepositoryForTests } from '../netlify/lib/repository';
import {
  TEST_ADMIN_EMAIL,
  TEST_ADMIN_PASSWORD,
  apiRequest,
  configureAdminEnv,
  cookieHeaderFromResponse,
  csrfFromResponse,
  expectAppError,
  getSetCookie,
  readEnvelope,
} from './helpers';

let repo: MemoryRepository;
let cookie: string;
let csrf: string;

interface LeadPayload {
  lead: { lead_id: string; business_name: string; status: string; email: string | null; source: string };
}

const validLeadBody = {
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
  notes: 'Warm referral.',
  next_followup_at: null,
  opt_out: false,
  assigned_owner: null,
};

async function login(): Promise<{ cookie: string; csrf: string }> {
  const response = await authLogin(
    apiRequest('/api/auth/login', { method: 'POST', body: { email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASSWORD } }),
  );
  expect(response.status).toBe(200);
  return { cookie: cookieHeaderFromResponse(response), csrf: csrfFromResponse(response) };
}

beforeAll(async () => {
  await configureAdminEnv();
});

beforeEach(async () => {
  await configureAdminEnv();
  repo = new MemoryRepository();
  setRepositoryForTests(repo);
  resetApiRateLimitsForTests();
  resetLoginRateLimiterForTests();
  ({ cookie, csrf } = await login());
});

afterEach(() => {
  resetRepositoryForTests();
});

describe('authentication endpoints', () => {
  it('authConfig is public and reports admin configuration without leaking secrets', async () => {
    const response = await authConfig(apiRequest('/api/auth/config'));
    expect(response.status).toBe(200);
    const payload = await readEnvelope<{ admin_configured: boolean; app_name: string; setup_hint: string | null; has_session_cookie: boolean }>(response);
    expect(payload.success).toBe(true);
    expect(payload.data?.admin_configured).toBe(true);
    expect(payload.data?.setup_hint).toBeNull();
    expect(payload.data?.has_session_cookie).toBe(false);
    expect(JSON.stringify(payload)).not.toContain('scrypt$');
    expect(JSON.stringify(payload)).not.toContain(process.env.AUTH_SESSION_SECRET!);
  });

  it('login sets an HttpOnly session cookie and a script-readable CSRF cookie with matching values', async () => {
    resetApiRateLimitsForTests();
    const response = await authLogin(
      apiRequest('/api/auth/login', { method: 'POST', body: { email: TEST_ADMIN_EMAIL.toUpperCase(), password: TEST_ADMIN_PASSWORD } }),
    );
    expect(response.status).toBe(200);
    const payload = await readEnvelope<{ user: { email: string; role: string }; csrf_token: string; expires_at: string }>(response);
    expect(payload.success).toBe(true);
    expect(payload.data?.user).toEqual({ email: TEST_ADMIN_EMAIL, role: 'admin' });
    expect(payload.data?.csrf_token).toBeTruthy();
    expect(response.headers.get('Cache-Control')).toContain('no-store');

    const sessionCookie = getSetCookie(response, 'dw_session')!;
    const csrfCookie = getSetCookie(response, 'dw_csrf')!;
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('Secure');
    expect(sessionCookie).toContain('SameSite=Lax');
    expect(csrfCookie).not.toContain('HttpOnly');
    expect(csrfCookie).toContain('Secure');
    expect(csrfFromResponse(response)).toBe(payload.data?.csrf_token);
    // The session JWT is never returned in the JSON body.
    expect(JSON.stringify(payload)).not.toContain('eyJ');
    expect(payload.data).not.toHaveProperty('token');
  });

  it('login rejects invalid credentials, malformed bodies and wrong methods with the standard error envelope', async () => {
    const badPassword = await authLogin(
      apiRequest('/api/auth/login', { method: 'POST', body: { email: TEST_ADMIN_EMAIL, password: 'wrong-password' } }),
    );
    expect(badPassword.status).toBe(401);
    const payload = await readEnvelope(badPassword);
    expect(payload).toMatchObject({ success: false, data: null, error: { code: 'INVALID_CREDENTIALS' } });

    const invalidBody = await authLogin(apiRequest('/api/auth/login', { method: 'POST', body: { email: 'not-an-email', password: '' } }));
    expect(invalidBody.status).toBe(400);
    expect((await readEnvelope(invalidBody)).error?.code).toBe('VALIDATION_ERROR');

    const wrongMethod = await authLogin(apiRequest('/api/auth/login', { method: 'GET' }));
    expect(wrongMethod.status).toBe(405);
    expect((await readEnvelope(wrongMethod)).error?.code).toBe('METHOD_NOT_ALLOWED');

    const wrongContentType = await authLogin(
      new Request('https://app.digitalwave.test/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASSWORD }),
      }),
    );
    expect(wrongContentType.status).toBe(415);
    expect((await readEnvelope(wrongContentType)).error?.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('authSession returns the signed-in admin only with a valid session cookie', async () => {
    const unauthenticated = await authSession(apiRequest('/api/auth/session'));
    expect(unauthenticated.status).toBe(401);
    expect((await readEnvelope(unauthenticated)).error?.code).toBe('UNAUTHENTICATED');
    expect(unauthenticated.headers.get('Cache-Control')).toContain('no-store');

    const tampered = await authSession(apiRequest('/api/auth/session', { cookie: 'dw_session=abc.def.ghi' }));
    expect(tampered.status).toBe(401);
    expect((await readEnvelope(tampered)).error?.code).toBe('INVALID_SESSION');

    const ok = await authSession(apiRequest('/api/auth/session', { cookie }));
    expect(ok.status).toBe(200);
    const payload = await readEnvelope<{ user: { email: string }; csrf_token: string }>(ok);
    expect(payload.data?.user.email).toBe(TEST_ADMIN_EMAIL);
    expect(payload.data?.csrf_token).toBe(csrf);
  });

  it('authLogout clears both cookies', async () => {
    const response = await authLogout(apiRequest('/api/auth/logout', { method: 'POST', cookie, csrf }));
    expect(response.status).toBe(200);
    const cleared = response.headers.getSetCookie().filter((value) => value.startsWith('dw_session=') || value.startsWith('dw_csrf='));
    expect(cleared).toHaveLength(2);
    expect(cleared.every((value) => value.includes('Max-Age=0'))).toBe(true);
  });
});

describe('API authorization', () => {
  const protectedHandlers: [string, (req: Request) => Promise<Response>, string][] = [
    ['authSession', authSession, 'GET'],
    ['leads', leads, 'GET'],
    ['leadSearchHistory', leadSearchHistory, 'GET'],
    ['dashboardStats', dashboardStats, 'GET'],
    ['settingsGet', settingsGet, 'GET'],
    ['integrationsStatus', integrationsStatus, 'GET'],
    ['suppression', suppression, 'GET'],
    ['activities', activities, 'GET'],
    ['emails', emails, 'GET'],
    ['followups', followups, 'GET'],
    ['campaigns', campaigns, 'GET'],
  ];

  it.each(protectedHandlers)('%s rejects requests without a session with 401 and no data', async (name, handler, method) => {
    const response = await handler(apiRequest('/api/test', { method }));
    expect(response.status, name).toBe(401);
    const payload = await readEnvelope(response);
    expect(payload).toMatchObject({ success: false, data: null, error: { code: 'UNAUTHENTICATED' } });
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(response.headers.get('Cache-Control')).toContain('no-store');
  });

  it.each(protectedHandlers)('%s accepts a valid session for GET requests', async (_name, handler) => {
    const response = await handler(apiRequest('/api/test', { cookie }));
    expect(response.status).toBeLessThan(500);
    expect(response.status).not.toBe(401);
    const payload = await readEnvelope(response);
    expect(payload).toHaveProperty('success');
    expect(payload).toHaveProperty('data');
    expect(payload).toHaveProperty('error');
  });

  it('leadsExport requires a session and returns CSV (not the JSON envelope) for authorized requests', async () => {
    const unauthenticated = await leadsExport(apiRequest('/api/leads/export'));
    expect(unauthenticated.status).toBe(401);
    expect((await readEnvelope(unauthenticated)).error?.code).toBe('UNAUTHENTICATED');

    const authorized = await leadsExport(apiRequest('/api/leads/export', { cookie }));
    expect(authorized.status).toBe(200);
    expect(authorized.headers.get('Content-Type')).toContain('text/csv');
    expect((await authorized.text()).split('\r\n')[0]).toContain('lead_id,business_name');
  });

  it('rejects cookie-authenticated state-changing requests without a CSRF header', async () => {
    const cases: [string, (req: Request) => Promise<Response>, string, unknown][] = [
      ['leads POST', leads, '/api/leads', validLeadBody],
      ['leadsImport POST', leadsImport, '/api/leads/import', { rows: [validLeadBody] }],
      ['settingsUpdate PUT', settingsUpdate, '/api/settings', {}],
      ['gmailAuthUrl POST', gmailAuthUrl, '/api/gmail/auth-url', {}],
      ['gmailSend POST', gmailSend, '/api/gmail/send', { email_id: 'x', confirm: true }],
      ['campaigns POST', campaigns, '/api/campaigns', {}],
      ['leadSearchHistory DELETE', leadSearchHistory, '/api/lead-search/history', undefined],
    ];
    for (const [name, handler, path, body] of cases) {
      const method = name.endsWith('DELETE') ? 'DELETE' : name.endsWith('PUT') ? 'PUT' : 'POST';
      const response = await handler(apiRequest(path, { method, cookie, body }));
      expect(response.status, name).toBe(403);
      const payload = await readEnvelope(response);
      expect(payload, name).toMatchObject({ success: false, data: null, error: { code: 'CSRF_FAILED' } });
    }
    // Nothing was written by any rejected request.
    expect(await repo.listLeads()).toEqual([]);
  });

  it('rejects a wrong CSRF token or a mismatched CSRF cookie', async () => {
    const wrongHeader = await leads(apiRequest('/api/leads', { method: 'POST', cookie, csrf: 'not-the-right-token', body: validLeadBody }));
    expect(wrongHeader.status).toBe(403);
    expect((await readEnvelope(wrongHeader)).error?.code).toBe('CSRF_FAILED');

    const wrongCookie = await leads(
      apiRequest('/api/leads', { method: 'POST', cookie: `${cookie}; dw_csrf=someone-elses-token`, csrf, body: validLeadBody }),
    );
    expect(wrongCookie.status).toBe(403);
    expect((await readEnvelope(wrongCookie)).error?.code).toBe('CSRF_FAILED');
  });

  it('allows safe GET requests with only the session cookie', async () => {
    const response = await leads(apiRequest('/api/leads', { cookie }));
    expect(response.status).toBe(200);
    const payload = await readEnvelope<{ items: unknown[]; total: number }>(response);
    expect(payload.success).toBe(true);
    expect(payload.data).toMatchObject({ items: [], total: 0 });
  });
});

describe('authenticated lead API flow', () => {
  it('creates, lists, updates and exports leads with the standard envelope', async () => {
    const created = await leads(apiRequest('/api/leads', { method: 'POST', cookie, csrf, body: validLeadBody }));
    expect(created.status).toBe(201);
    const createdPayload = await readEnvelope<LeadPayload>(created);
    expect(createdPayload.success).toBe(true);
    expect(createdPayload.error).toBeNull();
    const leadId = createdPayload.data!.lead.lead_id;
    expect(leadId).toMatch(/^lead_/);
    expect(createdPayload.data!.lead).toMatchObject({
      business_name: 'Bright Smile Dental',
      email: 'jane@brightsmile.test',
      website: 'https://brightsmile.test/',
      status: 'New',
    });

    // Duplicate create returns 409 with structured details.
    const duplicate = await leads(apiRequest('/api/leads', { method: 'POST', cookie, csrf, body: validLeadBody }));
    expect(duplicate.status).toBe(409);
    const duplicatePayload = await readEnvelope<never>(duplicate);
    expect(duplicatePayload.error?.code).toBe('DUPLICATE_LEAD');
    expect((duplicatePayload.error?.details as { existing_lead_id?: string }).existing_lead_id).toBe(leadId);

    // Validation errors list the failing fields.
    const invalid = await leads(apiRequest('/api/leads', { method: 'POST', cookie, csrf, body: { ...validLeadBody, business_name: '', email: 'bad' } }));
    expect(invalid.status).toBe(400);
    const invalidPayload = await readEnvelope(invalid);
    expect(invalidPayload.error?.code).toBe('VALIDATION_ERROR');
    const paths = (invalidPayload.error?.details as { path: string }[]).map((issue) => issue.path);
    expect(paths).toEqual(expect.arrayContaining(['business_name', 'email']));

    // List with query filters.
    const list = await leads(apiRequest('/api/leads?status=New&search=bright&sortBy=business_name&sortDir=asc', { cookie }));
    expect(list.status).toBe(200);
    expect((await readEnvelope<{ items: { lead_id: string }[]; total: number }>(list)).data).toMatchObject({ total: 1 });

    // Detail by id.
    const detail = await leads(apiRequest(`/api/leads?id=${leadId}`, { cookie }));
    expect(detail.status).toBe(200);
    expect((await readEnvelope<{ lead: { lead_id: string }; audits: unknown[]; emails: unknown[]; activities: unknown[] }>(detail)).data?.lead.lead_id).toBe(leadId);

    // Bulk status update.
    const bulk = await leads(apiRequest('/api/leads?bulk=status', { method: 'POST', cookie, csrf, body: { ids: [leadId], status: 'Qualified' } }));
    expect(bulk.status).toBe(200);
    expect((await readEnvelope<{ updated: number }>(bulk)).data?.updated).toBe(1);
    expect((await repo.getLead(leadId))?.status).toBe('Qualified');

    // Export returns CSV, not the JSON envelope.
    const exported = await leadsExport(apiRequest('/api/leads/export', { cookie }));
    expect(exported.status).toBe(200);
    expect(exported.headers.get('Content-Type')).toContain('text/csv');
    expect(exported.headers.get('Content-Disposition')).toContain('attachment; filename="leads-export-');
    const csv = await exported.text();
    expect(csv.split('\r\n')[0]).toContain('lead_id,business_name');
    expect(csv).toContain('Bright Smile Dental');

    // Update by id (PATCH /api/leads/:id is forwarded as leads?id=:id).
    const patch = await leads(
      apiRequest(`/api/leads?id=${leadId}`, { method: 'PATCH', cookie, csrf, body: { phone: '+1 512 555 0199', status: 'Contacted' } }),
    );
    expect(patch.status).toBe(200);
    const patchedPayload = await readEnvelope<LeadPayload>(patch);
    expect(patchedPayload.success).toBe(true);
    expect(patchedPayload.data?.lead).toMatchObject({ status: 'Contacted' });
    expect((await repo.getLead(leadId))?.phone).toBe('+1 512 555 0199');

    // Writes to the collection root without an id are rejected instead of guessing which lead to update.
    const patchNoId = await leads(apiRequest('/api/leads', { method: 'PATCH', cookie, csrf, body: { status: 'Lost' } }));
    expect(patchNoId.status).toBe(400);
    expect((await readEnvelope(patchNoId)).error?.code).toBe('MISSING_ID');

    // Unsupported methods are rejected.
    const unsupported = await leads(apiRequest('/api/leads', { method: 'OPTIONS', cookie, csrf }));
    expect(unsupported.status).toBe(405);
    expect((await readEnvelope(unsupported)).error?.code).toBe('METHOD_NOT_ALLOWED');

    // Delete by id.
    const removed = await leads(apiRequest(`/api/leads?id=${leadId}`, { method: 'DELETE', cookie, csrf }));
    expect(removed.status).toBe(200);
    expect((await readEnvelope<{ deleted: boolean; lead_id: string }>(removed)).data).toEqual({ deleted: true, lead_id: leadId });
    expect(await repo.getLead(leadId)).toBeNull();
  });

  it('imports leads and reports skipped duplicates', async () => {
    const response = await leadsImport(
      apiRequest('/api/leads/import', {
        method: 'POST',
        cookie,
        csrf,
        body: { rows: [validLeadBody, { ...validLeadBody, business_name: 'Copycat Clinic' }, { ...validLeadBody, business_name: 'Lone Star Ortho', email: 'x@lonestar.test', website: 'https://lonestar.test', phone: '+1 512 555 0199' }] },
      }),
    );
    expect(response.status).toBe(200);
    const payload = await readEnvelope<{ imported: number; skipped: number }>(response);
    expect(payload.data).toMatchObject({ imported: 2, skipped: 1 });
  });

  it('updates and validates settings, and integration status reflects missing optional services', async () => {
    const before = await settingsGet(apiRequest('/api/settings', { cookie }));
    expect(before.status).toBe(200);
    const beforePayload = await readEnvelope<{ settings: { agency_name: string; daily_send_limit: number; portfolio_url: string } }>(before);
    expect(beforePayload.data?.settings).toMatchObject({ agency_name: 'DigitalWave', daily_send_limit: 40 });

    const update = await settingsUpdate(
      apiRequest('/api/settings', {
        method: 'PUT',
        cookie,
        csrf,
        body: {
          agency_name: 'DigitalWave Studio',
          portfolio_url: 'https://digitalwavesz.netlify.app/',
          sender_name: 'Alex Morgan',
          reply_to: 'alex@digitalwave.test',
          email_signature: 'Founder, DigitalWave',
          default_followup_days: 4,
          daily_send_limit: 40,
        },
      }),
    );
    expect(update.status).toBe(200);
    const updated = await readEnvelope<{ settings: { agency_name: string; portfolio_url: string; daily_send_limit: number } }>(update);
    expect(updated.data?.settings).toMatchObject({
      agency_name: 'DigitalWave Studio',
      portfolio_url: 'https://digitalwavesz.netlify.app',
      daily_send_limit: 40,
    });

    const invalid = await settingsUpdate(
      apiRequest('/api/settings', {
        method: 'PUT',
        cookie,
        csrf,
        body: { agency_name: '', portfolio_url: 'ftp://bad', sender_name: '', reply_to: 'not-an-email', email_signature: '', default_followup_days: 999, daily_send_limit: 0 },
      }),
    );
    expect(invalid.status).toBe(400);
    expect((await readEnvelope(invalid)).error?.code).toBe('VALIDATION_ERROR');

    const integrations = await integrationsStatus(apiRequest('/api/integrations/status', { cookie }));
    expect(integrations.status).toBe(200);
    const status = await readEnvelope<Record<string, unknown>>(integrations);
    expect(status.success).toBe(true);
    expect(JSON.stringify(status)).not.toMatch(/test-client-secret|test-encryption-key|refresh-token/);
  });

  it('suppression endpoints validate input and block suppressed recipients in the returned list', async () => {
    const created = await suppression(
      apiRequest('/api/suppression', { method: 'POST', cookie, csrf, body: { email: 'Blocked@Example.test', reason: 'Asked to stop' } }),
    );
    expect([200, 201]).toContain(created.status);
    const list = await suppression(apiRequest('/api/suppression', { cookie }));
    const items = (await readEnvelope<{ items?: { email: string }[] } | { email: string }[]>(list)).data;
    const entries = Array.isArray(items) ? items : items?.items ?? [];
    expect(entries.map((entry) => entry.email)).toContain('blocked@example.test');
  });

  it('Gmail send endpoint requires explicit confirmation in the body before any send attempt', async () => {
    const missingConfirm = await gmailSend(apiRequest('/api/gmail/send', { method: 'POST', cookie, csrf, body: { email_id: 'email_x' } }));
    expect(missingConfirm.status).toBe(400);
    expect((await readEnvelope(missingConfirm)).error?.code).toBe('VALIDATION_ERROR');

    const notFound = await gmailSend(apiRequest('/api/gmail/send', { method: 'POST', cookie, csrf, body: { email_id: 'email_missing', confirm: true } }));
    expect(notFound.status).toBe(404);
    expect((await readEnvelope(notFound)).error?.code).toBe('EMAIL_NOT_FOUND');
  });

  it('AI email generation validates the lead id and falls back to deterministic output when AI is disabled', async () => {
    const missing = await aiEmailGenerate(
      apiRequest('/api/ai/email', { method: 'POST', cookie, csrf, body: { lead_id: 'lead_missing', mode: 'full', style: 'professional', email_type: 'initial' } }),
    );
    expect(missing.status).toBe(404);
    expect((await readEnvelope(missing)).error?.code).toBe('LEAD_NOT_FOUND');

    const created = await leads(apiRequest('/api/leads', { method: 'POST', cookie, csrf, body: validLeadBody }));
    const leadId = (await readEnvelope<LeadPayload>(created)).data!.lead.lead_id;
    const generated = await aiEmailGenerate(
      apiRequest('/api/ai/email', {
        method: 'POST',
        cookie,
        csrf,
        body: { lead_id: leadId, mode: 'full', style: 'friendly', email_type: 'initial' },
      }),
    );
    expect(generated.status).toBe(200);
    const payload = await readEnvelope<{ provider: string; subject: string; body: string }>(generated);
    const draft = payload.data;
    expect(payload.success).toBe(true);
    expect(draft).toBeTruthy();
    expect(draft?.provider).toBe('deterministic');
    expect(draft?.subject).toContain('Bright Smile Dental');
    expect(draft?.body).toContain('Hi Jane,');
  });

  it('lead discovery endpoints report missing Google Places configuration as a structured error rather than crashing', async () => {
    const previousProvider = process.env.LEAD_SEARCH_PROVIDER;
    const previousKey = process.env.GOOGLE_PLACES_API_KEY;
    delete process.env.GOOGLE_PLACES_API_KEY;
    process.env.LEAD_SEARCH_PROVIDER = 'google_places';
    try {
      const search = await leadSearch(apiRequest('/api/lead-search?niche=dentists&city=Austin', { cookie }));
      expect(search.status).toBeGreaterThanOrEqual(400);
      const payload = await readEnvelope(search);
      expect(payload.success).toBe(false);
      expect(payload.data).toBeNull();
      expect(payload.error?.code).toBe('PLACES_NOT_CONFIGURED');
    } finally {
      if (previousProvider === undefined) delete process.env.LEAD_SEARCH_PROVIDER;
      else process.env.LEAD_SEARCH_PROVIDER = previousProvider;
      if (previousKey === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
      else process.env.GOOGLE_PLACES_API_KEY = previousKey;
    }

    const history = await leadSearchHistory(apiRequest('/api/lead-search/history', { cookie }));
    expect(history.status).toBe(200);
  });

  it('returns a non-enumerating 404 envelope for unknown lead ids', async () => {
    const response = await leads(apiRequest('/api/leads?id=lead_does_not_exist', { cookie }));
    expect(response.status).toBe(404);
    expect(await readEnvelope(response)).toMatchObject({ success: false, data: null, error: { code: 'LEAD_NOT_FOUND' } });
  });

  it('rate limits abusive authenticated clients with 429 RATE_LIMITED after the global budget is spent', async () => {
    // The global authenticated budget is 900 requests/minute per admin. Exhaust it via the auth-free check helper.
    let response: Response | null = null;
    for (let i = 0; i < 901; i += 1) {
      response = await settingsGet(apiRequest('/api/settings', { cookie }));
      if (response.status === 429) break;
    }
    expect(response?.status).toBe(429);
    const payload = await readEnvelope(response!);
    expect(payload.error?.code).toBe('RATE_LIMITED');
    expect((payload.error?.details as { retry_after_seconds?: number })?.retry_after_seconds).toBeGreaterThan(0);
  });

  it('internal helper: expectAppError is wired correctly for API handlers', async () => {
    await expectAppError(Promise.reject(Object.assign(new Error('x'), { code: 'X', status: 400 })), { code: 'X', status: 400 });
  });
});
