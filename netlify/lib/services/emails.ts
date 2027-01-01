import type { EmailDraftCreateInput, EmailDraftUpdateInput, EmailListQuery } from '../../../shared/schemas';
import type { EmailDraft } from '../../../shared/types';
import { badRequest, conflict, notFound, tooManyRequests, unprocessable } from '../errors';
import type { CrmRepository } from '../repository/types';
import { getGmailStatus, sendGmailMessage, gmailSenderOptions } from './gmail';
import { addDays, logActivity, newId, nowIso } from './helpers';
import { getAppSettings } from './settings';

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function startOfUtcDay(date: Date): string {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString();
}

export async function listEmails(
  repo: CrmRepository,
  query: EmailListQuery,
): Promise<{ items: EmailDraft[]; total: number; page: number; pageSize: number; totalPages: number }> {
  const all = await repo.listEmails();
  const search = query.search.trim().toLowerCase();
  const filtered = all
    .filter((email) => {
      if (query.status && email.status !== query.status) return false;
      if (query.lead_id && email.lead_id !== query.lead_id) return false;
      if (!search) return true;
      return [email.recipient, email.subject, email.body, email.lead_id, email.email_id]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(search);
    })
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(query.page, totalPages);
  const start = (page - 1) * query.pageSize;
  return { items: filtered.slice(start, start + query.pageSize), total, page, pageSize: query.pageSize, totalPages };
}

export async function getEmail(repo: CrmRepository, emailId: string): Promise<EmailDraft> {
  const email = await repo.getEmail(emailId);
  if (!email) throw notFound('Email not found', 'EMAIL_NOT_FOUND');
  return email;
}

export async function createEmailDraft(repo: CrmRepository, input: EmailDraftCreateInput, actor: string): Promise<EmailDraft> {
  let leadId = input.lead_id ?? null;
  if (leadId) {
    const lead = await repo.getLead(leadId);
    if (!lead) throw notFound('The selected lead no longer exists.', 'LEAD_NOT_FOUND');
  } else {
    leadId = null;
  }
  const draft: EmailDraft = {
    email_id: newId('email'),
    lead_id: leadId,
    recipient: normalizeEmail(input.recipient),
    subject: input.subject.trim(),
    body: input.body.trim(),
    status: 'draft',
    gmail_message_id: null,
    created_at: nowIso(),
    sent_at: null,
    reply_status: 'none',
    approved_by: null,
  };
  const created = await repo.createEmail(draft);
  await logActivity(repo, {
    lead_id: leadId,
    activity_type: 'email_drafted',
    description: `Email draft created for ${created.recipient}: "${created.subject}".`,
    created_by: actor,
  });
  return created;
}

export async function updateEmailDraft(
  repo: CrmRepository,
  emailId: string,
  input: EmailDraftUpdateInput,
  actor: string,
): Promise<EmailDraft> {
  const current = await getEmail(repo, emailId);
  if (current.status === 'sent' || current.status === 'sending') {
    throw conflict(
      current.status === 'sent'
        ? 'This email has already been sent and can no longer be edited.'
        : 'This email is currently being sent and cannot be edited.',
      'EMAIL_NOT_EDITABLE',
    );
  }
  if (current.status === 'failed' && input.status === 'approved') {
    // Re-approval after a failure is allowed; the send endpoint retries failed emails explicitly.
  }

  const patch: Partial<EmailDraft> = {};
  let contentChanged = false;
  if (input.recipient !== undefined) {
    const recipient = normalizeEmail(input.recipient);
    if (recipient !== current.recipient) {
      patch.recipient = recipient;
      contentChanged = true;
    }
  }
  if (input.subject !== undefined && input.subject.trim() !== current.subject) {
    patch.subject = input.subject.trim();
    contentChanged = true;
  }
  if (input.body !== undefined && input.body.trim() !== current.body) {
    patch.body = input.body.trim();
    contentChanged = true;
  }

  let approvedNow = false;
  if (input.status === 'approved') {
    if (contentChanged || current.status !== 'approved' || current.approved_by !== actor) approvedNow = true;
    patch.status = 'approved';
    if (approvedNow) patch.approved_by = actor;
  } else if (input.status === 'draft') {
    patch.status = 'draft';
    patch.approved_by = null;
  } else if (contentChanged) {
    // Editing content of an approved draft requires re-approval before it can be sent.
    patch.status = 'draft';
    patch.approved_by = null;
  }

  if (Object.keys(patch).length === 0) return current;
  // Optimistic guard: ensure the draft was not sent between our read and write.
  const updated = await repo.updateEmail(emailId, patch, { expected: { status: current.status } });

  if (approvedNow && updated.status === 'approved') {
    await logActivity(repo, {
      lead_id: updated.lead_id,
      activity_type: 'email_approved',
      description: `Email approved for sending to ${updated.recipient}: "${updated.subject}".`,
      created_by: actor,
    });
  } else if (contentChanged && updated.status === 'draft' && current.status === 'approved') {
    await logActivity(repo, {
      lead_id: updated.lead_id,
      activity_type: 'email_edited',
      description: `Approved email to ${updated.recipient} was edited; approval was reset and the draft must be reviewed again.`,
      created_by: actor,
    });
  }
  return updated;
}

export async function deleteEmailDraft(repo: CrmRepository, emailId: string, actor: string): Promise<void> {
  const current = await getEmail(repo, emailId);
  if (current.status === 'sent' || current.status === 'sending') {
    throw conflict('Sent or in-flight emails cannot be deleted.', 'EMAIL_NOT_DELETABLE');
  }
  await repo.deleteEmail(emailId);
  await logActivity(repo, {
    lead_id: current.lead_id,
    activity_type: 'email_deleted',
    description: `Email ${current.status} to ${current.recipient} ("${current.subject}") was deleted before sending.`,
    created_by: actor,
  });
}

export interface SendEmailResult {
  email: EmailDraft;
  lead_status_updated: boolean;
}

/**
 * Send an approved draft through Gmail. Order of checks is deliberate:
 * explicit confirmation → state machine → suppression → Gmail connection → daily limit →
 * duplicate-send protection → optimistic "sending" claim → Gmail API → final state update.
 */
export async function sendEmailDraft(
  repo: CrmRepository,
  input: { email_id: string; confirm: boolean },
  actor: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SendEmailResult> {
  if (input.confirm !== true) {
    throw badRequest('Explicit confirmation is required before an email can be sent.', 'SEND_CONFIRMATION_REQUIRED');
  }
  const email = await getEmail(repo, input.email_id);

  if (email.status === 'sent') throw conflict('This email has already been sent. Duplicate sends are blocked.', 'EMAIL_ALREADY_SENT');
  if (email.status === 'sending') throw conflict('This email is already being sent. Wait for it to finish.', 'EMAIL_SENDING_IN_PROGRESS');
  if (email.status === 'draft') {
    throw unprocessable('Approve the email draft before sending it.', 'EMAIL_NOT_APPROVED');
  }
  if (email.status !== 'approved' && email.status !== 'failed') {
    throw unprocessable('This email cannot be sent in its current state.', 'EMAIL_NOT_SENDABLE');
  }
  const recipient = normalizeEmail(email.recipient);

  // Suppression list and lead opt-out.
  const suppression = await repo.listSuppression();
  if (suppression.some((entry) => normalizeEmail(entry.email) === recipient)) {
    throw conflict(`${recipient} is on the suppression list. Remove them from the list only if you have a legitimate reason to contact them again.`, 'RECIPIENT_SUPPRESSED');
  }
  let lead = email.lead_id ? await repo.getLead(email.lead_id) : null;
  if (email.lead_id && !lead) {
    throw unprocessable('The lead linked to this email no longer exists. Create a new draft or unlink the lead.', 'LEAD_NOT_FOUND');
  }
  if (lead?.opt_out) {
    throw conflict('This lead is marked as opted out. Remove the opt-out flag only if they asked to be contacted again.', 'LEAD_OPTED_OUT');
  }

  // Gmail must be connected and allowed to send.
  const status = await getGmailStatus(repo);
  if (!status.configured) {
    throw unprocessable(`Gmail is not configured. Missing: ${status.missing_config.join(', ') || 'configuration'}.`, 'GMAIL_NOT_CONFIGURED');
  }
  if (!status.connected) {
    throw unprocessable(status.invalid ? 'The Gmail connection is invalid. Reconnect the account in Integrations.' : 'Gmail is not connected. Connect an account in Integrations first.', 'GMAIL_NOT_CONNECTED');
  }
  if (!status.can_send) {
    throw unprocessable('The connected Gmail account lacks send permission. Reconnect it and grant send access.', 'GMAIL_SEND_SCOPE_MISSING');
  }

  // Daily send limit (counts everything already sent today in UTC + anything currently in flight).
  const settings = await getAppSettings(repo);
  const allEmails = await repo.listEmails();
  const todayStart = startOfUtcDay(new Date());
  const sentToday = allEmails.filter((item) => item.sent_at && item.sent_at >= todayStart && item.status === 'sent').length;
  const inFlight = allEmails.filter((item) => item.status === 'sending' && item.email_id !== email.email_id).length;
  if (sentToday + inFlight >= settings.daily_send_limit) {
    throw tooManyRequests(
      `Daily send limit reached (${settings.daily_send_limit} emails). Raise the limit in Settings or continue tomorrow.`,
      'DAILY_SEND_LIMIT_REACHED',
      { daily_send_limit: settings.daily_send_limit, sent_today: sentToday },
    );
  }

  // Duplicate-send protection: identical sent content to the same recipient, or another send in flight to the same lead.
  const bodyKey = email.body.trim().replace(/\s+/g, ' ');
  const duplicate = allEmails.find((item) => {
    if (item.email_id === email.email_id) return false;
    if (item.status === 'sending' && ((email.lead_id && item.lead_id === email.lead_id) || normalizeEmail(item.recipient) === recipient)) return true;
    if (item.status !== 'sent') return false;
    if (normalizeEmail(item.recipient) !== recipient) return false;
    const sameSubject = item.subject.trim().toLowerCase() === email.subject.trim().toLowerCase();
    const sameBody = item.body.trim().replace(/\s+/g, ' ') === bodyKey;
    return sameSubject && sameBody;
  });
  if (duplicate) {
    throw conflict(
      duplicate.status === 'sending'
        ? 'Another email to this lead or recipient is already being sent.'
        : 'An identical email has already been sent to this recipient. Duplicate sends are blocked.',
      duplicate.status === 'sending' ? 'EMAIL_SENDING_IN_PROGRESS' : 'DUPLICATE_EMAIL_SENT',
    );
  }

  // Claim the draft with an optimistic status transition so concurrent requests cannot both send.
  let claimed: EmailDraft;
  try {
    claimed = await repo.updateEmail(
      email.email_id,
      { status: 'sending', recipient, approved_by: email.approved_by ?? actor },
      { expected: { status: email.status } },
    );
  } catch {
    throw conflict('This email was changed or sent by another request. Refresh and check its status.', 'EMAIL_SEND_CLAIM_FAILED');
  }

  try {
    const senderOptions = await gmailSenderOptions(repo);
    const sent = await sendGmailMessage(
      repo,
      { to: claimed.recipient, subject: claimed.subject, body: claimed.body, fromName: senderOptions.fromName, replyTo: senderOptions.replyTo },
      fetchImpl,
    );
    const sentAt = nowIso();
    const finalEmail = await repo.updateEmail(
      claimed.email_id,
      { status: 'sent', gmail_message_id: sent.id, sent_at: sentAt, reply_status: 'none' },
      { expected: { status: 'sending' } },
    );

    let leadStatusUpdated = false;
    if (lead) {
      const leadPatch: Partial<typeof lead> = { last_contacted_at: sentAt };
      if (lead.status === 'New' || lead.status === 'Qualified') {
        leadPatch.status = 'Contacted';
        leadStatusUpdated = true;
      }
      if (!lead.next_followup_at && lead.status !== 'Won' && lead.status !== 'Lost') {
        leadPatch.next_followup_at = addDays(new Date(sentAt), settings.default_followup_days).toISOString();
      }
      try {
        lead = await repo.updateLead(lead.lead_id, leadPatch, { expected: { updated_at: lead.updated_at } });
      } catch {
        // If the lead changed concurrently, still record the email outcome; retry without the version check.
        try {
          lead = await repo.updateLead(lead.lead_id, leadPatch);
        } catch {
          // Lead updates are best-effort; the email is already sent and recorded.
        }
      }
    }

    await logActivity(repo, {
      lead_id: claimed.lead_id,
      activity_type: 'email_sent',
      description: `Email sent via Gmail from ${sent.from} to ${claimed.recipient}: "${claimed.subject}" (Gmail message ${sent.id}).${leadStatusUpdated ? ' Lead status moved to Contacted.' : ''}`,
      created_by: actor,
    });
    return { email: finalEmail, lead_status_updated: leadStatusUpdated };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The Gmail send failed.';
    await repo
      .updateEmail(claimed.email_id, { status: 'failed' }, { expected: { status: 'sending' } })
      .catch(async () => {
        await repo.updateEmail(claimed.email_id, { status: 'failed' }).catch(() => undefined);
      });
    await logActivity(repo, {
      lead_id: claimed.lead_id,
      activity_type: 'email_failed',
      description: `Sending email to ${claimed.recipient} failed: ${message}`,
      created_by: actor,
    }).catch(() => undefined);
    throw error;
  }
}
