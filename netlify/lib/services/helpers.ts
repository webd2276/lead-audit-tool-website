import crypto from 'node:crypto';
import type { Activity } from '../../../shared/types';
import type { CrmRepository } from '../repository/types';

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function addDays(date: Date | string, days: number): Date {
  const base = typeof date === 'string' ? new Date(date) : new Date(date.getTime());
  base.setUTCDate(base.getUTCDate() + days);
  return base;
}

export function sortByDateDesc<T>(items: T[], getDate: (item: T) => string | null | undefined): T[] {
  return [...items].sort((a, b) => {
    const aTime = getDate(a) ? new Date(getDate(a) as string).getTime() : 0;
    const bTime = getDate(b) ? new Date(getDate(b) as string).getTime() : 0;
    return bTime - aTime;
  });
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function logActivity(
  repo: CrmRepository,
  input: { lead_id?: string | null; activity_type: string; description: string; created_by: string },
): Promise<Activity> {
  return repo.createActivity({
    activity_id: newId('act'),
    lead_id: input.lead_id ?? null,
    activity_type: input.activity_type,
    description: input.description.slice(0, 2000),
    created_at: nowIso(),
    created_by: input.created_by,
  });
}

export function truncate(text: string, max = 160): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}
