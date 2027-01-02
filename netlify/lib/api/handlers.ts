import {
  activityListQuerySchema,
  auditAttachSchema,
  auditListQuerySchema,
  campaignCreateSchema,
  campaignUpdateSchema,
  emailDraftCreateSchema,
  emailDraftUpdateSchema,
  emailListQuerySchema,
  followupListQuerySchema,
  followupUpdateSchema,
  gmailSendSchema,
  generateEmailSchema,
  leadBulkStatusSchema,
  leadCreateSchema,
  leadImportSchema,
  leadListQuerySchema,
  leadSearchQuerySchema,
  leadUpdateSchema,
  loginSchema,
  qualifySchema,
  settingsUpdateSchema,
  suppressionCreateSchema,
  websiteAuditSchema,
} from '../../../shared/schemas';
import type { Lead, SearchHistoryEntry } from '../../../shared/types';
import {
  buildClearOAuthStateCookie,
  buildClearSessionCookieHeaders,
  buildOAuthStateCookie,
  buildSessionCookieHeaders,
  buildSessionInfo,
  getClientIp,
  loginWithPassword,
  OAUTH_STATE_COOKIE,
  parseCookies,
  requireSession,
} from '../auth';
import { getAdminConfig, getEnvironmentName, getProductName } from '../config';
import { badRequest, isAppError, notFound } from '../errors';
import { verifyOAuthState } from '../gmail/oauth-state';
import {
  errorToResponse,
  enforceRateLimit,
  ok,
  queryObject,
  readJson,
  requireMethod,
  withAuth,
  withPublic,
  withPublicRaw,
} from '../http';
import { logger } from '../logger';
import { getRepository } from '../repository';
import type { CrmRepository } from '../repository/types';
import { getAudit, attachAuditToLead, listAudits, runAndSaveAudit } from '../services/audits';
import { createCampaign, deleteCampaign, getCampaign, listCampaigns, updateCampaign } from '../services/campaigns';
import { getDashboardStats } from '../services/dashboard';
import { generateEmail, generateSubjects } from '../services/email-generator';
import { createEmailDraft, deleteEmailDraft, getEmail, listEmails, sendEmailDraft, updateEmailDraft } from '../services/emails';
import { listFollowups, updateFollowup } from '../services/followups';
import {
  buildGmailAuthUrl,
  completeGmailOAuth,
  disconnectGmail,
  getGmailStatus,
  syncGmailReplies,
} from '../services/gmail';
import { logActivity } from '../services/helpers';
import { getIntegrationStatus } from '../services/integrations';
import {
  bulkUpdateLeadStatus,
  createLead,
  deleteLead,
  exportLeadsCsv,
  getLeadDetail,
  importLeads,
  listLeads,
  updateLead,
} from '../services/leads';
import { searchLeads } from '../services/lead-search';
import { clearSearchHistory, listSearchHistory } from '../services/places';
import { qualifyLead } from '../services/qualification';
import { getAppSettings, updateAppSettings } from '../services/settings';
import { addSuppression, listSuppression, removeSuppression } from '../services/suppression';

type Handler = (req: Request) => Promise<Response>;

const SETUP_INSTRUCTIONS = [
  'Set ADMIN_EMAIL, ADMIN_PASSWORD_HASH (npm run admin:hash -- "your-password") and AUTH_SESSION_SECRET (32+ random characters) in the environment.',
  'Configure the database: Google Sheets credentials for production, or run npm run setup:local for local development.',
  'Restart the server (or redeploy on Netlify) so the new environment variables take effect.',
];

function cleanQuery(url: URL): Record<string, string> {
  const raw = queryObject(url);
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === '' || value === 'undefined' || value === 'null') continue;
    result[key] = value;
  }
  return result;
}

function requireId(url: URL, name = 'id'): string {
  const id = (url.searchParams.get(name) || '').trim();
  if (!id) throw badRequest(`Missing "${name}" parameter.`, 'MISSING_ID');
  return id;
}

async function safeRepo(): Promise<CrmRepository | null> {
  try {
    return getRepository();
  } catch {
    return null;
  }
}

// ── Auth ────────────────────────────────────────────────────────────────────────
export const authLogin: Handler = withPublic(async ({ req }) => {
  requireMethod(req, ['POST']);
  const input = await readJson(req, loginSchema);
  const session = await loginWithPassword(input.email, input.password, getClientIp(req));
  const info = buildSessionInfo({ email: input.email.trim().toLowerCase(), csrf: session.csrf, expiresAt: session.expiresAt });
  const headers = new Headers();
  for (const cookie of buildSessionCookieHeaders(req, session)) headers.append('Set-Cookie', cookie);
  const repo = await safeRepo();
  if (repo) {
    await logActivity(repo, {
      lead_id: null,
      activity_type: 'admin_login',
      description: `Admin ${info.user.email} signed in.`,
      created_by: info.user.email,
    }).catch(() => undefined);
  }
  return ok(info, 200, headers);
});

export const authLogout: Handler = withPublic(async ({ req }) => {
  requireMethod(req, ['POST']);
  const headers = new Headers();
  for (const cookie of buildClearSessionCookieHeaders(req)) headers.append('Set-Cookie', cookie);
  return ok({ logged_out: true }, 200, headers);
});

export const authSession: Handler = withAuth(async ({ session }) => {
  return ok(
    buildSessionInfo({
      email: session.email,
      csrf: session.csrf,
      expiresAt: session.expiresAt,
    }),
  );
});

export const authConfig: Handler = withPublic(async ({ req }) => {
  requireMethod(req, ['GET']);
  const admin = getAdminConfig();
  const session = parseCookies(req).dw_session;
  return ok({
    app_name: getProductName(),
    environment: getEnvironmentName(),
    admin_configured: admin.configured,
    setup_hint: admin.configured ? null : admin.issue || `Missing: ${admin.missing.join(', ')}`,
    has_session_cookie: Boolean(session),
  });
});

// ── Leads ───────────────────────────────────────────────────────────────────────
export const leads: Handler = withAuth(async ({ req, session, url }) => {
  const method = requireMethod(req, ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
  const repo = getRepository();
  const id = url.searchParams.get('id');
  const bulk = url.searchParams.get('bulk');

  if (method === 'GET') {
    if (id) return ok(await getLeadDetail(repo, id));
    const query = leadListQuerySchema.parse(cleanQuery(url));
    return ok(await listLeads(repo, query));
  }
  if (method === 'PATCH' || method === 'PUT') {
    const leadId = requireId(url);
    const input = leadUpdateSchema.parse(await readJson(req, leadUpdateSchema));
    const lead = await updateLead(repo, leadId, input, session.email);
    return ok({ lead });
  }
  if (method === 'DELETE') {
    const leadId = requireId(url);
    enforceRateLimit('leads-delete', session.email, 60, 60_000);
    await deleteLead(repo, leadId, session.email);
    return ok({ deleted: true, lead_id: leadId });
  }
  if (bulk) {
    const input = leadBulkStatusSchema.parse(await readJson(req, leadBulkStatusSchema));
    enforceRateLimit('leads-bulk', session.email, 30, 60_000);
    const updated = await bulkUpdateLeadStatus(repo, input.ids, input.status, session.email);
    return ok({ updated: updated.length, leads: updated });
  }
  const input = leadCreateSchema.parse(await readJson(req, leadCreateSchema));
  const lead = await createLead(repo, input, session.email);
  return ok({ lead }, 201);
});

export const leadsImport: Handler = withAuth(
  async ({ req, session }) => {
    requireMethod(req, ['POST']);
    const input = leadImportSchema.parse(await readJson(req, leadImportSchema, { maxBytes: 2 * 1024 * 1024 }));
    const result = await importLeads(getRepository(), input, session.email);
    return ok(result, 200);
  },
  { rateLimit: { scope: 'leads-import', limit: 12, windowMs: 60_000 } },
);

export const leadsExport: Handler = withAuth(async ({ req, url }) => {
  requireMethod(req, ['GET']);
  const query = leadListQuerySchema.parse(cleanQuery(url));
  const csv = await exportLeadsCsv(getRepository(), query);
  const filename = `leads-export-${new Date().toISOString().slice(0, 10)}.csv`;
  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

// ── Lead discovery (Google Places or free OpenStreetMap) ────────────────────────
export const leadSearch: Handler = withAuth(
  async ({ req, session, url }) => {
    requireMethod(req, ['GET']);
    const query = leadSearchQuerySchema.parse(cleanQuery(url));
    const result = await searchLeads(getRepository(), query, session.email);
    return ok(result);
  },
  { rateLimit: { scope: 'lead-search', limit: 30, windowMs: 60_000 } },
);

export const leadSearchHistory: Handler = withAuth(async ({ req, url, session }) => {
  const method = requireMethod(req, ['GET', 'DELETE']);
  const repo = getRepository();
  if (method === 'DELETE') {
    await clearSearchHistory(repo, session.email);
    return ok({ cleared: true });
  }
  void url;
  const entries: SearchHistoryEntry[] = await listSearchHistory(repo);
  return ok({ items: entries });
});

// ── Audits ──────────────────────────────────────────────────────────────────────
export const websiteAudit: Handler = withAuth(
  async ({ req, session }) => {
    requireMethod(req, ['POST']);
    const input = websiteAuditSchema.parse(await readJson(req, websiteAuditSchema));
    const audit = await runAndSaveAudit(getRepository(), input.url, input.lead_id ?? null, session.email);
    return ok({ audit }, 201);
  },
  { rateLimit: { scope: 'website-audit', limit: 20, windowMs: 60_000 } },
);

export const audits: Handler = withAuth(async ({ req, session, url }) => {
  const method = requireMethod(req, ['GET', 'PATCH', 'PUT']);
  const repo = getRepository();
  const id = url.searchParams.get('id');
  if (method === 'GET') {
    if (id) return ok({ audit: await getAudit(repo, id) });
    const query = auditListQuerySchema.parse(cleanQuery(url));
    return ok(await listAudits(repo, query));
  }
  const auditId = requireId(url);
  const input = auditAttachSchema.parse(await readJson(req, auditAttachSchema));
  const audit = await attachAuditToLead(repo, auditId, input.lead_id, session.email);
  return ok({ audit });
});

// ── AI: qualification & email generation ────────────────────────────────────────
export const aiQualify: Handler = withAuth(
  async ({ req, session }) => {
    requireMethod(req, ['POST']);
    const input = qualifySchema.parse(await readJson(req, qualifySchema));
    const result = await qualifyLead(getRepository(), input, session.email);
    return ok(result);
  },
  { rateLimit: { scope: 'ai-qualify', limit: 40, windowMs: 60_000 } },
);

export const aiEmailGenerate: Handler = withAuth(
  async ({ req, session, url }) => {
    requireMethod(req, ['POST']);
    const input = generateEmailSchema.parse(await readJson(req, generateEmailSchema));
    void url;
    const repo = getRepository();
    const lead = await repo.getLead(input.lead_id);
    if (!lead) throw notFound('The selected lead no longer exists.', 'LEAD_NOT_FOUND');
    const { resolveAuditForLead } = await import('../services/audits');
    const audit = await resolveAuditForLead(repo, lead, input.audit_id ?? null);
    if (input.mode === 'subjects') {
      return ok(await generateSubjects(repo, { lead, audit }));
    }
    const generated = await generateEmail(repo, {
      lead,
      audit,
      style: input.style,
      email_type: input.email_type,
      additional_context: input.additional_context,
    });
    return ok(generated);
  },
  { rateLimit: { scope: 'ai-email', limit: 40, windowMs: 60_000 } },
);

// ── Emails & Gmail sending ──────────────────────────────────────────────────────
export const emails: Handler = withAuth(async ({ req, session, url }) => {
  const method = requireMethod(req, ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
  const repo = getRepository();
  const id = url.searchParams.get('id');
  if (method === 'GET') {
    if (id) return ok({ email: await getEmail(repo, id) });
    const query = emailListQuerySchema.parse(cleanQuery(url));
    return ok(await listEmails(repo, query));
  }
  if (method === 'POST') {
    const input = emailDraftCreateSchema.parse(await readJson(req, emailDraftCreateSchema));
    const email = await createEmailDraft(repo, input, session.email);
    return ok({ email }, 201);
  }
  const emailId = requireId(url);
  if (method === 'DELETE') {
    await deleteEmailDraft(repo, emailId, session.email);
    return ok({ deleted: true, email_id: emailId });
  }
  const input = emailDraftUpdateSchema.parse(await readJson(req, emailDraftUpdateSchema));
  const email = await updateEmailDraft(repo, emailId, input, session.email);
  return ok({ email });
});

export const gmailSend: Handler = withAuth(
  async ({ req, session }) => {
    requireMethod(req, ['POST']);
    const input = gmailSendSchema.parse(await readJson(req, gmailSendSchema));
    const result = await sendEmailDraft(getRepository(), { email_id: input.email_id, confirm: input.confirm === true }, session.email);
    return ok(result);
  },
  { rateLimit: { scope: 'gmail-send', limit: 30, windowMs: 60_000 } },
);

// ── Follow-ups ──────────────────────────────────────────────────────────────────
export const followups: Handler = withAuth(async ({ req, session, url }) => {
  const method = requireMethod(req, ['GET', 'PATCH', 'PUT']);
  const repo = getRepository();
  const id = url.searchParams.get('id');
  if (method === 'GET') {
    const query = followupListQuerySchema.parse(cleanQuery(url));
    const result = await listFollowups(repo, query);
    if (id) {
      const item = result.items.find((entry) => entry.lead_id === id);
      if (!item) throw notFound('No active follow-up found for this lead.', 'FOLLOWUP_NOT_FOUND');
      return ok({ item, counts: result.counts });
    }
    return ok(result);
  }
  const leadId = requireId(url);
  const input = followupUpdateSchema.parse(await readJson(req, followupUpdateSchema));
  const lead = await updateFollowup(repo, leadId, input, session.email);
  return ok({ lead });
});

// ── Campaigns ───────────────────────────────────────────────────────────────────
export const campaigns: Handler = withAuth(async ({ req, session, url }) => {
  const method = requireMethod(req, ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
  const repo = getRepository();
  const id = url.searchParams.get('id');
  if (method === 'GET') {
    if (id) return ok({ campaign: await getCampaign(repo, id) });
    return ok({ items: await listCampaigns(repo) });
  }
  if (method === 'POST') {
    const input = campaignCreateSchema.parse(await readJson(req, campaignCreateSchema));
    const campaign = await createCampaign(repo, input, session.email);
    return ok({ campaign }, 201);
  }
  const campaignId = requireId(url);
  if (method === 'DELETE') {
    await deleteCampaign(repo, campaignId, session.email);
    return ok({ deleted: true, campaign_id: campaignId });
  }
  const input = campaignUpdateSchema.parse(await readJson(req, campaignUpdateSchema));
  const campaign = await updateCampaign(repo, campaignId, input, session.email);
  return ok({ campaign });
});

// ── Dashboard / settings / suppression / activities / integrations ─────────────
export const dashboardStats: Handler = withAuth(async ({ req, url }) => {
  requireMethod(req, ['GET']);
  void url;
  return ok(await getDashboardStats(getRepository()));
});

export const settingsGet: Handler = withAuth(async ({ req }) => {
  requireMethod(req, ['GET']);
  return ok({ settings: await getAppSettings(getRepository()) });
});

export const settingsUpdate: Handler = withAuth(async ({ req, session }) => {
  const method = requireMethod(req, ['PUT', 'POST']);
  void method;
  const input = settingsUpdateSchema.parse(await readJson(req, settingsUpdateSchema));
  const repo = getRepository();
  const before = await getAppSettings(repo);
  const settings = await updateAppSettings(repo, input, session.email);
  const changed = (Object.keys(settings) as (keyof typeof settings)[]).filter((key) => before[key] !== settings[key]);
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'settings_updated',
    description: changed.length ? `Settings updated: ${changed.join(', ')}.` : 'Settings saved (no values changed).',
    created_by: session.email,
  });
  return ok({ settings });
});

export const suppression: Handler = withAuth(async ({ req, session, url }) => {
  const method = requireMethod(req, ['GET', 'POST', 'DELETE']);
  const repo = getRepository();
  if (method === 'GET') return ok({ items: await listSuppression(repo) });
  if (method === 'POST') {
    const input = suppressionCreateSchema.parse(await readJson(req, suppressionCreateSchema));
    const entry = await addSuppression(repo, input, session.email);
    return ok({ entry }, 201);
  }
  const email = (url.searchParams.get('email') || '').trim();
  if (!email) throw badRequest('Provide the email to remove as ?email=...', 'MISSING_EMAIL');
  enforceRateLimit('suppression-delete', session.email, 60, 60_000);
  await removeSuppression(repo, email, session.email);
  return ok({ removed: true, email: email.toLowerCase() });
});

export const activities: Handler = withAuth(async ({ req, url }) => {
  requireMethod(req, ['GET']);
  const query = activityListQuerySchema.parse(cleanQuery(url));
  const all = await getRepository().listActivities();
  const filtered = all
    .filter((activity) => {
      if (query.lead_id && activity.lead_id !== query.lead_id) return false;
      if (query.activity_type && activity.activity_type !== query.activity_type) return false;
      return true;
    })
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, query.limit);
  return ok({ items: filtered, total: filtered.length });
});

export const integrationsStatus: Handler = withAuth(async ({ req }) => {
  requireMethod(req, ['GET']);
  return ok(await getIntegrationStatus(getRepository()));
});

// ── Gmail OAuth connection management ───────────────────────────────────────────
export const gmailAuthUrl: Handler = withAuth(async ({ req, session }) => {
  requireMethod(req, ['POST', 'GET']);
  const result = await buildGmailAuthUrl(session.email);
  // Store the same nonce in an HttpOnly cookie so the callback can prove this browser started the flow.
  const cookie = buildOAuthStateCookie(req, result.nonce, 630);
  return ok({ url: result.url, expires_at: result.expires_at, redirect_uri: result.redirect_uri }, 200, { 'Set-Cookie': cookie });
});

export const gmailOAuthCallback: Handler = withPublicRaw(async ({ req, url }) => {
  requireMethod(req, ['GET']);
  const base = '/integrations';
  const redirect = (params: Record<string, string>, extraCookies: string[] = []) => {
    const target = `${base}?${new URLSearchParams(params).toString()}`;
    const headers = new Headers({ Location: target, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    for (const cookie of [...extraCookies, buildClearOAuthStateCookie(req)]) headers.append('Set-Cookie', cookie);
    return new Response(null, { status: 302, headers });
  };

  const error = url.searchParams.get('error');
  if (error) {
    logger.info('Gmail OAuth was not granted', { error });
    return redirect({ gmail: 'error', reason: error === 'access_denied' ? 'access_denied' : 'google_error' });
  }
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) return redirect({ gmail: 'error', reason: 'missing_code' });

  try {
    const session = await requireSession(req);
    const nonce = parseCookies(req)[OAUTH_STATE_COOKIE] || '';
    await verifyOAuthState(state, nonce, session.email);
    const result = await completeGmailOAuth(getRepository(), { code, actor: session.email });
    logger.info('Gmail account connected', { email: result.email, by: session.email });
    return redirect({ gmail: 'connected' });
  } catch (caught) {
    if (isAppError(caught)) {
      const reason = caught.code === 'UNAUTHENTICATED' || caught.code === 'SESSION_EXPIRED' || caught.code === 'INVALID_SESSION'
        ? 'session_expired'
        : caught.code;
      logger.warn('Gmail OAuth callback failed', { code: caught.code });
      return redirect({ gmail: 'error', reason });
    }
    logger.error('Gmail OAuth callback error', { error: caught });
    return redirect({ gmail: 'error', reason: 'oauth_failed' });
  }
});

export const gmailStatus: Handler = withAuth(async ({ req }) => {
  requireMethod(req, ['GET']);
  return ok(await getGmailStatus(getRepository()));
});

export const gmailDisconnect: Handler = withAuth(async ({ req, session }) => {
  requireMethod(req, ['POST']);
  const result = await disconnectGmail(getRepository(), session.email, { revoke: false });
  return ok({ disconnected: true, ...result });
});

export const gmailRevoke: Handler = withAuth(async ({ req, session }) => {
  requireMethod(req, ['POST']);
  const result = await disconnectGmail(getRepository(), session.email, { revoke: true });
  return ok({ disconnected: true, ...result });
});

export const gmailSyncReplies: Handler = withAuth(
  async ({ req, session }) => {
    requireMethod(req, ['POST']);
    const result = await syncGmailReplies(getRepository(), session.email);
    return ok(result);
  },
  { rateLimit: { scope: 'gmail-sync', limit: 10, windowMs: 60_000 } },
);

// ── Error handling used by the dev server for unknown routes ────────────────────
export function notFoundHandler(): Response {
  return errorToResponse(notFound('API route not found.', 'ROUTE_NOT_FOUND'));
}

export function methodNotAllowedResponse(): Response {
  return errorToResponse(badRequest('Method not allowed.', 'METHOD_NOT_ALLOWED'));
}
