import type { SuppressionCreateInput } from '../../../shared/schemas';
import type { SuppressionEntry } from '../../../shared/types';
import { notFound } from '../errors';
import type { CrmRepository } from '../repository/types';
import { logActivity, nowIso, sortByDateDesc } from './helpers';

export async function listSuppression(repo: CrmRepository): Promise<SuppressionEntry[]> {
  const entries = await repo.listSuppression();
  return sortByDateDesc(entries, (entry) => entry.created_at);
}

export async function addSuppression(repo: CrmRepository, input: SuppressionCreateInput, actor: string): Promise<SuppressionEntry> {
  const email = input.email.trim().toLowerCase();
  const existing = await repo.listSuppression();
  const already = existing.find((entry) => entry.email.toLowerCase() === email);
  const entry: SuppressionEntry = {
    email,
    reason: input.reason.trim(),
    created_at: already?.created_at ?? nowIso(),
  };
  await repo.addSuppression(entry);
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'suppression_added',
    description: already
      ? `Suppression entry for ${email} updated: "${entry.reason}" (was "${already.reason}").`
      : `${email} added to the suppression list: "${entry.reason}". All future sends to this address are blocked.`,
    created_by: actor,
  });
  return entry;
}

export async function removeSuppression(repo: CrmRepository, emailRaw: string, actor: string): Promise<void> {
  const email = decodeURIComponent(emailRaw || '').trim().toLowerCase();
  if (!email) throw notFound('Suppression entry not found', 'SUPPRESSION_NOT_FOUND');
  const removed = await repo.removeSuppression(email);
  if (!removed) throw notFound('Suppression entry not found', 'SUPPRESSION_NOT_FOUND');
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'suppression_removed',
    description: `${email} was removed from the suppression list.`,
    created_by: actor,
  });
}
