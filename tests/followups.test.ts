import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../netlify/lib/repository/memory';
import { listFollowups, updateFollowup } from '../netlify/lib/services/followups';
import { defaultAppSettings, updateAppSettings } from '../netlify/lib/services/settings';
import { makeLead } from './fixtures';
import { expectAppError } from './helpers';

const ACTOR = 'admin@digitalwave.test';
const NOW = new Date('2026-03-10T10:00:00.000Z');

describe('follow-ups', () => {
  let repo: MemoryRepository;

  beforeEach(() => {
    repo = new MemoryRepository({
      leads: [
        makeLead({ lead_id: 'lead_overdue', business_name: 'Overdue Co', status: 'Contacted', next_followup_at: '2026-03-08T09:00:00.000Z' }),
        makeLead({ lead_id: 'lead_today', business_name: 'Today Co', email: 'today@example.test', status: 'Qualified', next_followup_at: '2026-03-10T18:00:00.000Z' }),
        makeLead({ lead_id: 'lead_upcoming', business_name: 'Upcoming Co', email: 'up@example.test', status: 'Interested', next_followup_at: '2026-03-14T09:00:00.000Z' }),
        makeLead({ lead_id: 'lead_unscheduled_contacted', business_name: 'Waiting Co', email: 'wait@example.test', status: 'Contacted', next_followup_at: null }),
        makeLead({ lead_id: 'lead_unscheduled_replied', business_name: 'Replied Co', email: 'reply@example.test', status: 'Replied', next_followup_at: null }),
        makeLead({ lead_id: 'lead_new', business_name: 'Brand New Co', email: 'new@example.test', status: 'New', next_followup_at: null }),
        makeLead({ lead_id: 'lead_won', business_name: 'Won Co', email: 'won@example.test', status: 'Won', next_followup_at: '2026-03-01T09:00:00.000Z' }),
        makeLead({ lead_id: 'lead_lost', business_name: 'Lost Co', email: 'lost@example.test', status: 'Lost', next_followup_at: null }),
      ],
    });
  });

  it('buckets open leads by next follow-up date and lists only contacted/waiting leads as unscheduled', async () => {
    const all = await listFollowups(repo, { view: 'all', search: '' }, NOW);
    expect(all.counts).toEqual({ overdue: 1, today: 1, upcoming: 1, unscheduled: 2 });
    const ids = all.items.map((item) => item.lead_id);
    expect(ids).toContain('lead_overdue');
    expect(ids).toContain('lead_today');
    expect(ids).toContain('lead_upcoming');
    expect(ids).toContain('lead_unscheduled_contacted');
    expect(ids).toContain('lead_unscheduled_replied');
    // New leads without a date are not follow-ups; closed leads never appear.
    expect(ids).not.toContain('lead_new');
    expect(ids).not.toContain('lead_won');
    expect(ids).not.toContain('lead_lost');
    // Overdue first.
    expect(all.items[0].lead_id).toBe('lead_overdue');
    expect(all.items[0].bucket).toBe('overdue');

    const unscheduled = await listFollowups(repo, { view: 'unscheduled', search: '' }, NOW);
    expect(unscheduled.items.map((item) => item.lead_id).sort()).toEqual(['lead_unscheduled_contacted', 'lead_unscheduled_replied']);
    // Counts always describe the whole queue, not just the selected view.
    expect(unscheduled.counts.overdue).toBe(1);
  });

  it('completing a follow-up schedules the next one using the default interval', async () => {
    await updateAppSettings(repo, { ...defaultAppSettings(), default_followup_days: 5 }, ACTOR);
    const lead = await updateFollowup(repo, 'lead_overdue', { action: 'complete' }, ACTOR, NOW);
    expect(lead.next_followup_at).toBe('2026-03-15T10:00:00.000Z');
    const activities = await repo.listActivities();
    expect(activities.some((activity) => activity.activity_type === 'followup_updated' && activity.lead_id === 'lead_overdue' && activity.description.includes('next follow-up scheduled'))).toBe(true);
  });

  it('cancel clears the follow-up date, snooze moves it from now, and reschedule stores the requested date', async () => {
    const cancelled = await updateFollowup(repo, 'lead_overdue', { action: 'cancel' }, ACTOR, NOW);
    expect(cancelled.next_followup_at).toBeNull();

    const snoozed = await updateFollowup(repo, 'lead_today', { action: 'snooze', days: 3 }, ACTOR, NOW);
    expect(snoozed.next_followup_at).toBe('2026-03-13T10:00:00.000Z');

    const rescheduled = await updateFollowup(repo, 'lead_upcoming', { action: 'reschedule', next_followup_at: '2026-04-02T15:30:00.000Z' }, ACTOR, NOW);
    expect(rescheduled.next_followup_at).toBe('2026-04-02T15:30:00.000Z');
  });

  it('rejects follow-up changes for closed or unknown leads', async () => {
    await expectAppError(updateFollowup(repo, 'lead_won', { action: 'complete' }, ACTOR, NOW), { code: 'LEAD_CLOSED', status: 422 });
    await expectAppError(updateFollowup(repo, 'lead_missing', { action: 'cancel' }, ACTOR, NOW), { code: 'LEAD_NOT_FOUND', status: 404 });
  });
});
