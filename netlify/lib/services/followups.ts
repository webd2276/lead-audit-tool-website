import type { FollowupListQuery, FollowupUpdateInput } from '../../../shared/schemas';
import type { FollowupBucket, FollowupItem, FollowupsResult, Lead } from '../../../shared/types';
import { notFound, unprocessable } from '../errors';
import type { CrmRepository } from '../repository/types';
import { addDays, logActivity, sortByDateDesc } from './helpers';
import { getAppSettings } from './settings';

const CLOSED_STATUSES = new Set(['Won', 'Lost']);

function bucketFor(nextFollowupAt: string | null, now: Date): FollowupBucket {
  if (!nextFollowupAt) return 'unscheduled';
  const due = new Date(nextFollowupAt);
  if (Number.isNaN(due.getTime())) return 'unscheduled';
  const startOfToday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const endOfToday = startOfToday + 24 * 3600 * 1000;
  const dueTime = due.getTime();
  if (dueTime < startOfToday) return 'overdue';
  if (dueTime < endOfToday) return 'today';
  return 'upcoming';
}

export function followupBucketFor(nextFollowupAt: string | null, now: Date = new Date()): FollowupBucket {
  return bucketFor(nextFollowupAt, now);
}

/**
 * Build the follow-up queue. Overdue / today / upcoming follow-ups come from next_followup_at on
 * open leads; "unscheduled" lists contacted-but-unanswered open leads with no follow-up date.
 * Closed leads (Won/Lost) never appear.
 */
export async function listFollowups(
  repo: CrmRepository,
  query: FollowupListQuery,
  now: Date = new Date(),
): Promise<FollowupsResult> {
  const [leads, activities] = await Promise.all([repo.listLeads(), repo.listActivities()]);
  const latestActivity = new Map<string, FollowupItem['last_activity']>();
  for (const activity of sortByDateDesc(activities, (item) => item.created_at)) {
    if (activity.lead_id && !latestActivity.has(activity.lead_id)) {
      latestActivity.set(activity.lead_id, {
        activity_type: activity.activity_type,
        description: activity.description,
        created_at: activity.created_at,
      });
    }
  }

  const search = query.search.trim().toLowerCase();
  const fromTime = query.from ? new Date(query.from).getTime() : null;
  const toTime = query.to ? new Date(query.to).getTime() : null;
  const items: FollowupItem[] = [];
  const counts = { overdue: 0, today: 0, upcoming: 0, unscheduled: 0 };

  for (const lead of leads) {
    if (CLOSED_STATUSES.has(lead.status)) continue;
    const bucket = bucketFor(lead.next_followup_at, now);
    // Unscheduled list is about leads that have been contacted and are waiting on a reply.
    const unscheduledEligible = bucket === 'unscheduled' && ['Contacted', 'Replied'].includes(lead.status);
    if (bucket === 'unscheduled' && !unscheduledEligible) continue;
    if (search) {
      const haystack = [lead.business_name, lead.contact_name, lead.email, lead.city, lead.country, lead.assigned_owner]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(search)) continue;
    }
    if (fromTime !== null || toTime !== null) {
      if (!lead.next_followup_at) continue;
      const due = new Date(lead.next_followup_at).getTime();
      if (fromTime !== null && due < fromTime) continue;
      if (toTime !== null && due > toTime) continue;
    }
    counts[bucket] += 1;
    if (query.view !== 'all' && query.view !== bucket) continue;
    items.push({
      lead_id: lead.lead_id,
      business_name: lead.business_name,
      contact_name: lead.contact_name,
      email: lead.email,
      status: lead.status,
      opportunity_category: lead.opportunity_category,
      priority: lead.priority,
      next_followup_at: lead.next_followup_at,
      last_contacted_at: lead.last_contacted_at,
      bucket,
      last_activity: latestActivity.get(lead.lead_id) ?? null,
    });
  }

  const bucketOrder: Record<FollowupBucket, number> = { overdue: 0, today: 1, upcoming: 2, unscheduled: 3 };
  items.sort((a, b) => {
    const bucketDiff = bucketOrder[a.bucket] - bucketOrder[b.bucket];
    if (bucketDiff !== 0) return bucketDiff;
    const aTime = a.next_followup_at ? new Date(a.next_followup_at).getTime() : Number.MAX_SAFE_INTEGER;
    const bTime = b.next_followup_at ? new Date(b.next_followup_at).getTime() : Number.MAX_SAFE_INTEGER;
    if (aTime !== bTime) return aTime - bTime;
    return a.business_name.localeCompare(b.business_name);
  });

  return { items, counts, generated_at: now.toISOString() };
}

export async function updateFollowup(
  repo: CrmRepository,
  leadId: string,
  input: FollowupUpdateInput,
  actor: string,
  now: Date = new Date(),
): Promise<Lead> {
  const lead = await repo.getLead(leadId);
  if (!lead) throw notFound('Lead not found', 'LEAD_NOT_FOUND');
  if (CLOSED_STATUSES.has(lead.status)) {
    throw unprocessable('Closed leads (Won/Lost) do not have active follow-ups. Reopen the lead first.', 'LEAD_CLOSED');
  }

  let patch: Partial<Lead>;
  let description: string;
  switch (input.action) {
    case 'complete': {
      // Completing a follow-up schedules the next check-in using the configured default interval.
      // This only records a date; nothing is ever sent automatically.
      const settings = await getAppSettings(repo);
      const next = addDays(now, settings.default_followup_days).toISOString();
      patch = { next_followup_at: next };
      description = `Follow-up completed for ${lead.business_name}; next follow-up scheduled in ${settings.default_followup_days} day(s) for ${next.slice(0, 10)}.`;
      break;
    }
    case 'cancel': {
      patch = { next_followup_at: null };
      description = `Follow-up cancelled for ${lead.business_name}; the next follow-up date was cleared.`;
      break;
    }
    case 'snooze': {
      const next = addDays(now, input.days).toISOString();
      patch = { next_followup_at: next };
      description = `Follow-up for ${lead.business_name} snoozed ${input.days} day(s) to ${next.slice(0, 10)}.`;
      break;
    }
    case 'reschedule': {
      const requested = new Date(input.next_followup_at);
      if (Number.isNaN(requested.getTime())) throw unprocessable('Enter a valid follow-up date.', 'INVALID_FOLLOWUP_DATE');
      patch = { next_followup_at: requested.toISOString() };
      description = `Follow-up for ${lead.business_name} rescheduled to ${requested.toISOString().slice(0, 10)}.`;
      break;
    }
    default:
      throw unprocessable('Unsupported follow-up action.', 'INVALID_FOLLOWUP_ACTION');
  }

  const updated = await repo.updateLead(leadId, patch, { expected: { updated_at: lead.updated_at } });
  await logActivity(repo, {
    lead_id: leadId,
    activity_type: 'followup_updated',
    description,
    created_by: actor,
  });
  return updated;
}
