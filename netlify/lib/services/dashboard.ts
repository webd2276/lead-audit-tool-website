import {
  CATEGORY_LABELS,
  LEAD_STATUSES,
  OPPORTUNITY_CATEGORIES,
} from '../../../shared/constants';
import type { DashboardStats, Lead } from '../../../shared/types';
import type { CrmRepository } from '../repository/types';
import { nowIso, sortByDateDesc } from './helpers';

const REPLIED_OR_BEYOND = ['Replied', 'Interested', 'Meeting Scheduled', 'Proposal Sent', 'Won'];
const INTERESTED_OR_BEYOND = ['Interested', 'Meeting Scheduled', 'Proposal Sent', 'Won'];

function pct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Build every dashboard metric from stored CRM records only — no estimated or invented numbers. */
export async function getDashboardStats(repo: CrmRepository, now: Date = new Date()): Promise<DashboardStats> {
  const [leads, audits, emails, activities] = await Promise.all([
    repo.listLeads(),
    repo.listAudits(),
    repo.listEmails(),
    repo.listActivities(),
  ]);

  const byStatus = (status: string) => leads.filter((lead) => lead.status === status).length;
  const byCategory = (category: string) => leads.filter((lead) => lead.opportunity_category === category).length;
  const isQualified = (lead: Lead) => lead.qualification !== null || (lead.opportunity_category !== null && lead.status !== 'New');

  const sentEmails = emails.filter((email) => email.status === 'sent');
  const repliedEmails = emails.filter((email) => email.reply_status === 'replied');
  const interestedLeads = leads.filter((lead) => INTERESTED_OR_BEYOND.includes(lead.status));
  const repliedLeads = leads.filter((lead) => REPLIED_OR_BEYOND.includes(lead.status));
  const contactedLeads = leads.filter((lead) => lead.last_contacted_at !== null || REPLIED_OR_BEYOND.includes(lead.status) || lead.status === 'Contacted');

  // ── Charts ────────────────────────────────────────────────────────────────────
  const days: string[] = [];
  for (let offset = 29; offset >= 0; offset -= 1) {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset));
    days.push(dayKey(day));
  }
  const leadByDay = new Map<string, number>();
  const qualifiedByDay = new Map<string, number>();
  const draftsByDay = new Map<string, number>();
  const sentByDay = new Map<string, number>();
  const repliesByDay = new Map<string, number>();

  for (const lead of leads) {
    const created = parseDate(lead.created_at);
    if (created) leadByDay.set(dayKey(created), (leadByDay.get(dayKey(created)) ?? 0) + 1);
    const qualifiedAt = parseDate(lead.qualification?.scored_at);
    if (qualifiedAt) qualifiedByDay.set(dayKey(qualifiedAt), (qualifiedByDay.get(dayKey(qualifiedAt)) ?? 0) + 1);
  }
  for (const email of emails) {
    const created = parseDate(email.created_at);
    if (created) draftsByDay.set(dayKey(created), (draftsByDay.get(dayKey(created)) ?? 0) + 1);
    const sent = parseDate(email.sent_at);
    if (email.status === 'sent' && sent) {
      sentByDay.set(dayKey(sent), (sentByDay.get(dayKey(sent)) ?? 0) + 1);
      if (email.reply_status === 'replied') repliesByDay.set(dayKey(sent), (repliesByDay.get(dayKey(sent)) ?? 0) + 1);
    }
  }

  const lead_acquisition = days.map((date) => ({
    date,
    leads: leadByDay.get(date) ?? 0,
    qualified: qualifiedByDay.get(date) ?? 0,
  }));
  const outreach_activity = days.map((date) => ({
    date,
    drafts: draftsByDay.get(date) ?? 0,
    sent: sentByDay.get(date) ?? 0,
    replies: repliesByDay.get(date) ?? 0,
  }));

  const status_distribution = LEAD_STATUSES.map((status) => ({ status, count: byStatus(status) }));
  const opportunity_categories = OPPORTUNITY_CATEGORIES.map((category) => ({
    category,
    label: CATEGORY_LABELS[category],
    count: byCategory(category),
  }));

  const months: string[] = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    months.push(monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1))));
  }
  const monthly_conversion = months.map((month) => {
    const monthLeads = leads.filter((lead) => {
      const created = parseDate(lead.created_at);
      return created !== null && monthKey(created) === month;
    });
    const won = monthLeads.filter((lead) => lead.status === 'Won').length;
    return { month, leads: monthLeads.length, won, conversion_rate: pct(won, monthLeads.length) };
  });

  return {
    metrics: {
      total_leads: leads.length,
      new_leads: byStatus('New'),
      qualified_leads: leads.filter(isQualified).length,
      websites_audited: audits.length,
      redesign_opportunities: byCategory('REDESIGN_REQUIRED'),
      ecommerce_opportunities: byCategory('ECOMMERCE_OPPORTUNITY'),
      new_website_opportunities: byCategory('NEW_WEBSITE_OPPORTUNITY'),
      performance_opportunities: byCategory('PERFORMANCE_IMPROVEMENT'),
      email_drafts: emails.filter((email) => email.status === 'draft').length,
      emails_sent: sentEmails.length,
      replies_received: repliedEmails.length,
      interested_prospects: byStatus('Interested'),
      meetings_scheduled: byStatus('Meeting Scheduled'),
      proposals_sent: byStatus('Proposal Sent'),
      won_clients: byStatus('Won'),
      lost_leads: byStatus('Lost'),
    },
    conversion: {
      lead_to_qualified: pct(leads.filter(isQualified).length, leads.length),
      contacted_to_replied: pct(contactedLeads.filter((lead) => REPLIED_OR_BEYOND.includes(lead.status)).length, contactedLeads.length),
      replied_to_interested: pct(interestedLeads.length, repliedLeads.length),
      lead_to_won: pct(byStatus('Won'), leads.length),
      sent_to_reply: pct(repliedEmails.length, sentEmails.length),
      interested_to_won: pct(byStatus('Won'), interestedLeads.length),
    },
    charts: {
      lead_acquisition,
      status_distribution,
      opportunity_categories,
      outreach_activity,
      monthly_conversion,
    },
    recent_activity: sortByDateDesc(activities, (activity) => activity.created_at).slice(0, 12),
    generated_at: nowIso(),
  };
}
