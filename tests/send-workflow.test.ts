import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lead } from '../shared/types';
import type { GmailTokenRecord } from '../netlify/lib/services/gmail';
import { MemoryRepository } from '../netlify/lib/repository/memory';
import {
  createEmailDraft,
  deleteEmailDraft,
  getEmail,
  sendEmailDraft,
  updateEmailDraft,
} from '../netlify/lib/services/emails';
import {
  GMAIL_SCOPES,
  buildGmailAuthUrl,
  getGmailStatus,
  readGmailTokenRecord,
  storeGmailTokenForTests,
} from '../netlify/lib/services/gmail';
import { addSuppression } from '../netlify/lib/services/suppression';
import { applyBaseEnv, expectAppError } from './helpers';
import { makeLead } from './fixtures';

const ACTOR = 'admin@digitalwave.test';

function tokenRecord(overrides: Partial<GmailTokenRecord> = {}): GmailTokenRecord {
  return {
    refresh_token: '1//refresh-token-secret',
    access_token: 'ya29.test-access-token',
    access_token_expires_at: Date.now() + 60 * 60 * 1000,
    email: 'agency@digitalwave.test',
    scopes: [...GMAIL_SCOPES],
    connected_at: '2026-03-01T10:00:00.000Z',
    connected_by: ACTOR,
    invalid: false,
    invalid_reason: null,
    ...overrides,
  };
}

interface Harness {
  repo: MemoryRepository;
  lead: Lead;
}

async function setup(options: { connected?: boolean; token?: Partial<GmailTokenRecord>; lead?: Partial<Lead> } = {}): Promise<Harness> {
  const lead = makeLead(options.lead);
  const repo = new MemoryRepository({
    leads: [lead],
    audits: [],
    emails: [],
    activities: [],
    settings: {},
    suppression: [],
  });
  if (options.connected !== false) {
    await storeGmailTokenForTests(repo, tokenRecord(options.token));
  }
  return { repo, lead };
}

async function approvedDraft(
  repo: MemoryRepository,
  overrides: { recipient?: string; subject?: string; body?: string; lead_id?: string | null } = {},
): Promise<string> {
  const draft = await createEmailDraft(
    repo,
    {
      lead_id: overrides.lead_id === undefined ? 'lead_test_1' : overrides.lead_id,
      recipient: overrides.recipient ?? 'jane@brightsmile.test',
      subject: overrides.subject ?? 'A quick note about your website',
      body: overrides.body ?? 'Hello Jane,\n\nWe noticed a few things on your website.\n\nBest,\nAlex',
    },
    ACTOR,
  );
  const approved = await updateEmailDraft(repo, draft.email_id, { status: 'approved' }, ACTOR);
  expect(approved.status).toBe('approved');
  return approved.email_id;
}

type FetchStub = ReturnType<typeof vi.fn>;

function gmailFetchSuccess(id = 'gmail-msg-123'): FetchStub {
  return vi.fn(async () =>
    new Response(JSON.stringify({ id, threadId: 'thread-1', labelIds: ['SENT'] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

function decodeRawBody(fetchStub: FetchStub): string {
  const [, init] = fetchStub.mock.calls[0] as unknown as [string, RequestInit];
  const payload = JSON.parse(String(init.body)) as { raw: string };
  return Buffer.from(payload.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

describe('Gmail connection status and authorization URL', () => {
  beforeEach(() => {
    applyBaseEnv();
  });

  it('reports configured but disconnected before a token exists', async () => {
    const { repo } = await setup({ connected: false });
    const status = await getGmailStatus(repo);
    expect(status).toMatchObject({
      configured: true,
      connected: false,
      can_send: false,
      can_read_replies: false,
      email: null,
      missing_config: [],
    });
  });

  it('reports the connected account and scopes without exposing tokens', async () => {
    const { repo } = await setup();
    const status = await getGmailStatus(repo);
    expect(status).toMatchObject({
      configured: true,
      connected: true,
      can_send: true,
      can_read_replies: true,
      email: 'agency@digitalwave.test',
      has_refresh_token: true,
      invalid: false,
    });
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain('refresh-token-secret');
    expect(serialized).not.toContain('ya29.test-access-token');
  });

  it('stores the Gmail token encrypted in settings, never in plaintext', async () => {
    const { repo } = await setup();
    const settings = await repo.getSettings();
    expect(settings['integration.gmail_oauth_token']).toBeTruthy();
    expect(settings['integration.gmail_oauth_token']).not.toContain('refresh-token-secret');
    expect(settings['integration.gmail_oauth_token']).not.toContain('agency@digitalwave.test');
    const record = await readGmailTokenRecord(repo);
    expect(record?.refresh_token).toBe('1//refresh-token-secret');
    expect(record?.email).toBe('agency@digitalwave.test');
  });

  it('flags missing read or send scopes and invalid tokens as unable to send', async () => {
    const readOnly = await setup({ token: { scopes: ['https://www.googleapis.com/auth/gmail.readonly'] } });
    const readStatus = await getGmailStatus(readOnly.repo);
    expect(readStatus).toMatchObject({ connected: true, can_send: false, can_read_replies: true });

    const invalid = await setup({ token: { invalid: true, invalid_reason: 'invalid_grant' } });
    expect(await getGmailStatus(invalid.repo)).toMatchObject({ connected: false, can_send: false, invalid: true });
  });

  it('reports missing configuration without throwing', async () => {
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    const { repo } = await setup({ connected: false });
    const status = await getGmailStatus(repo);
    expect(status.configured).toBe(false);
    expect(status.connected).toBe(false);
    expect(status.missing_config).toEqual(expect.arrayContaining(['GOOGLE_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY']));
  });

  it('builds a Google authorization URL requesting only gmail.send and gmail.readonly with offline access and state', async () => {
    const result = await buildGmailAuthUrl(ACTOR);
    const url = new URL(result.url);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe('test-client-id.apps.googleusercontent.com');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.digitalwave.test/api/gmail/callback');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe(
      'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly',
    );
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe(result.state);
    expect(url.searchParams.get('state')).not.toBe(result.nonce);
    expect(result.redirect_uri).toBe('https://app.digitalwave.test/api/gmail/callback');
    expect(result.url).not.toContain('test-client-secret');
  });

  it('refuses to build an authorization URL when Gmail configuration is incomplete', async () => {
    delete process.env.TOKEN_ENCRYPTION_KEY;
    await expectAppError(buildGmailAuthUrl(ACTOR), { code: 'GMAIL_NOT_CONFIGURED', status: 503 });
  });
});

describe('email draft lifecycle', () => {
  beforeEach(() => {
    applyBaseEnv();
  });

  it('creates drafts in review state with normalized recipient and no approval', async () => {
    const { repo } = await setup();
    const draft = await createEmailDraft(repo, { lead_id: 'lead_test_1', recipient: '  Jane@BrightSmile.TEST ', subject: ' Hello ', body: ' Body ' }, ACTOR);
    expect(draft).toMatchObject({
      lead_id: 'lead_test_1',
      recipient: 'jane@brightsmile.test',
      subject: 'Hello',
      body: 'Body',
      status: 'draft',
      approved_by: null,
      gmail_message_id: null,
      sent_at: null,
      reply_status: 'none',
    });
    expect(draft.email_id).toMatch(/^email_/);
  });

  it('rejects drafts linked to a missing lead', async () => {
    const { repo } = await setup();
    await expectAppError(
      createEmailDraft(repo, { lead_id: 'lead_missing', recipient: 'x@example.test', subject: 'Hi', body: 'Body' }, ACTOR),
      { code: 'LEAD_NOT_FOUND', status: 404 },
    );
  });

  it('approving sets approver; editing approved content resets to draft and requires re-approval', async () => {
    const { repo } = await setup();
    const draft = await createEmailDraft(repo, { lead_id: 'lead_test_1', recipient: 'jane@brightsmile.test', subject: 'Subject', body: 'Body' }, ACTOR);

    const approved = await updateEmailDraft(repo, draft.email_id, { status: 'approved' }, ACTOR);
    expect(approved.status).toBe('approved');
    expect(approved.approved_by).toBe(ACTOR);

    const edited = await updateEmailDraft(repo, draft.email_id, { body: 'Edited body' }, ACTOR);
    expect(edited.status).toBe('draft');
    expect(edited.approved_by).toBeNull();
    expect(edited.body).toBe('Edited body');

    const reapproved = await updateEmailDraft(repo, draft.email_id, { status: 'approved' }, ACTOR);
    expect(reapproved.status).toBe('approved');
    expect(reapproved.approved_by).toBe(ACTOR);

    // Editing and approving in a single request keeps the new content approved.
    const combined = await updateEmailDraft(repo, draft.email_id, { subject: 'New subject', status: 'approved' }, ACTOR);
    expect(combined.status).toBe('approved');
    expect(combined.subject).toBe('New subject');

    const activityTypes = (await repo.listActivities()).map((activity) => activity.activity_type);
    expect(activityTypes.filter((type) => type === 'email_approved').length).toBeGreaterThanOrEqual(3);
    expect(activityTypes).toContain('email_edited');
  });

  it('does not allow deleting sent or in-flight emails, but allows deleting drafts', async () => {
    const { repo } = await setup();
    const draft = await createEmailDraft(repo, { lead_id: 'lead_test_1', recipient: 'jane@brightsmile.test', subject: 'S', body: 'B' }, ACTOR);
    await deleteEmailDraft(repo, draft.email_id, ACTOR);
    await expectAppError(getEmail(repo, draft.email_id), { code: 'EMAIL_NOT_FOUND', status: 404 });

    await repo.createEmail({
      email_id: 'email_sent',
      lead_id: 'lead_test_1',
      recipient: 'jane@brightsmile.test',
      subject: 'S',
      body: 'B',
      status: 'sent',
      gmail_message_id: 'm1',
      created_at: '2026-03-01T10:00:00.000Z',
      sent_at: '2026-03-01T10:00:00.000Z',
      reply_status: 'none',
      approved_by: ACTOR,
    });
    await expectAppError(deleteEmailDraft(repo, 'email_sent', ACTOR), { code: 'EMAIL_NOT_DELETABLE', status: 409 });
    await expectAppError(updateEmailDraft(repo, 'email_sent', { subject: 'Changed' }, ACTOR), { code: 'EMAIL_NOT_EDITABLE', status: 409 });
  });
});

describe('sendEmailDraft safeguards', () => {
  beforeEach(() => {
    applyBaseEnv();
  });

  it('requires explicit confirmation before anything else happens', async () => {
    const { repo } = await setup();
    const emailId = await approvedDraft(repo);
    const fetchStub = gmailFetchSuccess();
    await expectAppError(
      sendEmailDraft(repo, { email_id: emailId, confirm: false as unknown as true }, ACTOR, fetchStub as unknown as typeof fetch),
      { code: 'SEND_CONFIRMATION_REQUIRED', status: 400 },
    );
    expect(fetchStub).not.toHaveBeenCalled();
    expect((await getEmail(repo, emailId)).status).toBe('approved');
  });

  it('refuses to send a draft that has not been approved', async () => {
    const { repo } = await setup();
    const draft = await createEmailDraft(repo, { lead_id: 'lead_test_1', recipient: 'jane@brightsmile.test', subject: 'S', body: 'B' }, ACTOR);
    const fetchStub = gmailFetchSuccess();
    await expectAppError(sendEmailDraft(repo, { email_id: draft.email_id, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch), {
      code: 'EMAIL_NOT_APPROVED',
      status: 422,
    });
    expect(fetchStub).not.toHaveBeenCalled();
    expect((await getEmail(repo, draft.email_id)).status).toBe('draft');
  });

  it('sends an approved draft through Gmail, records the message id, and does not include Bcc or hidden recipients', async () => {
    const { repo } = await setup();
    const emailId = await approvedDraft(repo, {
      subject: 'Quick website note for Bright Smile Dental',
      body: 'Hello Jane,\n\nOne observation about your site.\n\nBest,\nAlex',
    });
    const fetchStub = gmailFetchSuccess('gmail-msg-abc');
    const result = await sendEmailDraft(repo, { email_id: emailId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch);

    expect(fetchStub).toHaveBeenCalledTimes(1);
    const [url, init] = fetchStub.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer ya29.test-access-token');

    const raw = decodeRawBody(fetchStub);
    expect(raw).toMatch(/^From: .*<agency@digitalwave\.test>\r\n/);
    expect(raw).toContain('\r\nTo: jane@brightsmile.test\r\n');
    expect(raw).toContain('\r\nSubject: Quick website note for Bright Smile Dental\r\n');
    expect(raw).toMatch(/Content-Type: text\/plain; charset="UTF-8"/);
    const bodyPart = raw.split('\r\n\r\n')[1].replace(/\r\n/g, '');
    expect(Buffer.from(bodyPart, 'base64').toString('utf8')).toContain('One observation about your site.');

    expect(result.lead_status_updated).toBe(true);
    expect(result.email).toMatchObject({
      email_id: emailId,
      status: 'sent',
      gmail_message_id: 'gmail-msg-abc',
      reply_status: 'none',
    });
    expect(result.email.sent_at).toBeTruthy();

    const lead = await repo.getLead('lead_test_1');
    expect(lead?.status).toBe('Contacted');
    expect(lead?.last_contacted_at).toBe(result.email.sent_at);
    expect(lead?.next_followup_at).toBeTruthy();
    expect(new Date(lead!.next_followup_at!).getTime()).toBeGreaterThan(Date.now());

    const sentActivity = (await repo.listActivities()).find((activity) => activity.activity_type === 'email_sent');
    expect(sentActivity?.description).toContain('gmail-msg-abc');
    expect(sentActivity?.description).toContain('Lead status moved to Contacted');
  });

  it('blocks a second send of an already-sent email', async () => {
    const { repo } = await setup();
    const emailId = await approvedDraft(repo);
    const fetchStub = gmailFetchSuccess();
    await sendEmailDraft(repo, { email_id: emailId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch);
    await expectAppError(sendEmailDraft(repo, { email_id: emailId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch), {
      code: 'EMAIL_ALREADY_SENT',
      status: 409,
    });
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it('blocks identical content already sent to the same recipient (duplicate-send prevention)', async () => {
    const { repo } = await setup();
    const firstId = await approvedDraft(repo, { subject: 'Same subject', body: 'Same body text' });
    const fetchStub = gmailFetchSuccess();
    await sendEmailDraft(repo, { email_id: firstId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch);

    const secondId = await approvedDraft(repo, { subject: 'Same subject', body: 'Same   body\ntext' });
    await expectAppError(sendEmailDraft(repo, { email_id: secondId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch), {
      code: 'DUPLICATE_EMAIL_SENT',
      status: 409,
    });
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect((await getEmail(repo, secondId)).status).toBe('approved');

    // Different content to the same recipient is allowed.
    const thirdId = await approvedDraft(repo, { subject: 'A different follow-up', body: 'New content' });
    const ok = await sendEmailDraft(repo, { email_id: thirdId, confirm: true }, ACTOR, gmailFetchSuccess('gmail-msg-2') as unknown as typeof fetch);
    expect(ok.email.status).toBe('sent');
  });

  it('blocks a send while another email to the same lead is in flight', async () => {
    const { repo } = await setup();
    await repo.createEmail({
      email_id: 'email_inflight',
      lead_id: 'lead_test_1',
      recipient: 'other@brightsmile.test',
      subject: 'In flight',
      body: 'Sending now',
      status: 'sending',
      gmail_message_id: null,
      created_at: '2026-03-01T10:00:00.000Z',
      sent_at: null,
      reply_status: 'none',
      approved_by: ACTOR,
    });
    const emailId = await approvedDraft(repo);
    const fetchStub = gmailFetchSuccess();
    await expectAppError(sendEmailDraft(repo, { email_id: emailId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch), {
      code: 'EMAIL_SENDING_IN_PROGRESS',
      status: 409,
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('blocks suppressed recipients and opted-out leads', async () => {
    const { repo } = await setup();
    const emailId = await approvedDraft(repo);
    await addSuppression(repo, { email: 'JANE@brightsmile.test', reason: 'Asked to stop' }, ACTOR);
    const fetchStub = gmailFetchSuccess();
    await expectAppError(sendEmailDraft(repo, { email_id: emailId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch), {
      code: 'RECIPIENT_SUPPRESSED',
      status: 409,
    });
    expect(fetchStub).not.toHaveBeenCalled();

    const second = await setup();
    const secondEmailId = await approvedDraft(second.repo);
    await second.repo.updateLead('lead_test_1', { opt_out: true });
    await expectAppError(sendEmailDraft(second.repo, { email_id: secondEmailId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch), {
      code: 'LEAD_OPTED_OUT',
      status: 409,
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('refuses to send when Gmail is not connected, not configured, or missing the send scope', async () => {
    const fetchStub = gmailFetchSuccess();

    const disconnected = await setup({ connected: false });
    const draftA = await approvedDraft(disconnected.repo);
    await expectAppError(
      sendEmailDraft(disconnected.repo, { email_id: draftA, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch),
      { code: 'GMAIL_NOT_CONNECTED', status: 422 },
    );

    const noSendScope = await setup({ token: { scopes: ['https://www.googleapis.com/auth/gmail.readonly'] } });
    const draftB = await approvedDraft(noSendScope.repo);
    await expectAppError(
      sendEmailDraft(noSendScope.repo, { email_id: draftB, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch),
      { code: 'GMAIL_SEND_SCOPE_MISSING', status: 422 },
    );

    const notConfigured = await setup({ connected: false });
    delete process.env.GOOGLE_CLIENT_ID;
    const draftC = await approvedDraft(notConfigured.repo);
    await expectAppError(
      sendEmailDraft(notConfigured.repo, { email_id: draftC, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch),
      { code: 'GMAIL_NOT_CONFIGURED', status: 422 },
    );
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('blocks sends once the daily limit is reached', async () => {
    const { repo } = await setup();
    await repo.setSetting('app.daily_send_limit', '1');
    const firstId = await approvedDraft(repo, { subject: 'First', body: 'First body' });
    const fetchStub = gmailFetchSuccess();
    await sendEmailDraft(repo, { email_id: firstId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch);

    const secondId = await approvedDraft(repo, { subject: 'Second', body: 'Second body' });
    const error = await expectAppError(
      sendEmailDraft(repo, { email_id: secondId, confirm: true }, ACTOR, fetchStub as unknown as typeof fetch),
      { code: 'DAILY_SEND_LIMIT_REACHED', status: 429 },
    );
    expect(error.message).toContain('Daily send limit reached (1 emails)');
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect((await getEmail(repo, secondId)).status).toBe('approved');
  });

  it('marks the email failed and keeps it retryable when Gmail rejects the send', async () => {
    const { repo } = await setup();
    const emailId = await approvedDraft(repo);
    const failing = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'Backend Error' } }), { status: 503, headers: { 'Content-Type': 'application/json' } }),
    );
    const error = await expectAppError(
      sendEmailDraft(repo, { email_id: emailId, confirm: true }, ACTOR, failing as unknown as typeof fetch),
      { code: 'GMAIL_SEND_FAILED' },
    );
    expect(error.message).toContain('Backend Error');
    const failed = await getEmail(repo, emailId);
    expect(failed.status).toBe('failed');
    expect(failed.sent_at).toBeNull();
    expect(failed.gmail_message_id).toBeNull();
    expect((await repo.listActivities()).some((activity) => activity.activity_type === 'email_failed')).toBe(true);
    // The lead must not be marked as contacted when the send fails.
    const lead = await repo.getLead('lead_test_1');
    expect(lead?.status).toBe('New');
    expect(lead?.last_contacted_at).toBeNull();

    // Explicit retry of a failed email is allowed once Gmail recovers.
    const retry = await sendEmailDraft(repo, { email_id: emailId, confirm: true }, ACTOR, gmailFetchSuccess('gmail-msg-retry') as unknown as typeof fetch);
    expect(retry.email.status).toBe('sent');
    expect(retry.email.gmail_message_id).toBe('gmail-msg-retry');
  });

  it('handles Gmail 401 by clearing the cached access token and failing the email', async () => {
    const { repo } = await setup();
    const emailId = await approvedDraft(repo);
    const unauthorized = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid Credentials' } }), { status: 401, headers: { 'Content-Type': 'application/json' } }),
    );
    await expectAppError(
      sendEmailDraft(repo, { email_id: emailId, confirm: true }, ACTOR, unauthorized as unknown as typeof fetch),
      { code: 'GMAIL_UNAUTHORIZED', status: 502 },
    );
    expect((await getEmail(repo, emailId)).status).toBe('failed');
    const record = await readGmailTokenRecord(repo);
    expect(record?.access_token).toBeNull();
    expect(record?.refresh_token).toBe('1//refresh-token-secret');
  });

  it('handles network errors from Gmail without leaving the email stuck in sending', async () => {
    const { repo } = await setup();
    const emailId = await approvedDraft(repo);
    const networkDown = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expectAppError(
      sendEmailDraft(repo, { email_id: emailId, confirm: true }, ACTOR, networkDown as unknown as typeof fetch),
      { code: 'GMAIL_SEND_UNREACHABLE', status: 502 },
    );
    expect((await getEmail(repo, emailId)).status).toBe('failed');
  });
});
