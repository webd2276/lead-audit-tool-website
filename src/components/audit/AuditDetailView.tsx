import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  CircleSlash,
  ExternalLink,
  Gauge,
  Globe2,
  Info,
  Lightbulb,
  MinusCircle,
  ShieldAlert,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import type { Audit, AuditCheck, CheckStatus } from '../../../shared/types';
import { Badge, Card, CardContent, CardHeader, CardTitle, ErrorState, ProgressBar, Skeleton } from '@/components/ui/primitives';
import { cn, formatBytes, formatDateTime, scoreColorClass, scoreStroke } from '@/lib/utils';

const STATUS_META: Record<CheckStatus, { label: string; tone: 'emerald' | 'amber' | 'rose' | 'slate'; icon: React.ComponentType<{ className?: string }> }> = {
  pass: { label: 'Pass', tone: 'emerald', icon: CheckCircle2 },
  warn: { label: 'Warning', tone: 'amber', icon: AlertTriangle },
  fail: { label: 'Fail', tone: 'rose', icon: CircleSlash },
  info: { label: 'Info', tone: 'slate', icon: Info },
};

const SOURCE_LABEL: Record<string, { label: string; tone: 'emerald' | 'amber' | 'slate' | 'indigo' }> = {
  measured: { label: 'Measured (PageSpeed)', tone: 'emerald' },
  observed: { label: 'Observed (HTML)', tone: 'indigo' },
  heuristic: { label: 'Heuristic', tone: 'amber' },
};

export function ScoreRing({ score, size = 96, stroke = 8, label }: { score: number | null; size?: number; stroke?: number; label?: string }) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const value = score === null ? 0 : Math.max(0, Math.min(100, score));
  return (
    <div className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="#e2e8f0" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={scoreStroke(score)}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference - (circumference * value) / 100}
          style={{ transition: 'stroke-dashoffset 600ms ease' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className={cn('font-semibold leading-none tracking-tight', size >= 96 ? 'text-2xl' : 'text-base', scoreColorClass(score))}>{score ?? '—'}</span>
        {label ? <span className="mt-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-400">{label}</span> : null}
      </div>
    </div>
  );
}

function CheckRow({ check }: { check: AuditCheck }) {
  const meta = STATUS_META[check.status];
  const Icon = meta.icon;
  const source = SOURCE_LABEL[check.source] ?? { label: check.source, tone: 'slate' as const };
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', check.status === 'pass' ? 'text-emerald-500' : check.status === 'warn' ? 'text-amber-500' : check.status === 'fail' ? 'text-rose-500' : 'text-slate-400')} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[13px] font-medium text-slate-800">{check.label}</span>
          <Badge tone={source.tone} className="px-1.5 py-0 text-[10px]">{source.label}</Badge>
          {check.severity !== 'info' && check.status !== 'pass' ? (
            <Badge tone={check.severity === 'critical' || check.severity === 'high' ? 'rose' : check.severity === 'medium' ? 'amber' : 'slate'} className="px-1.5 py-0 text-[10px]">{check.severity}</Badge>
          ) : null}
        </div>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">{check.evidence}</p>
        {check.recommendation ? (
          <p className="mt-1.5 flex items-start gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs leading-relaxed text-slate-600">
            <Lightbulb className="mt-0.5 h-3 w-3 shrink-0 text-amber-500" />
            <span>{check.recommendation}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function AuditDetailView({ audit, onAttach }: { audit: Audit; onAttach?: () => void }) {
  const f = audit.findings;
  const ps = f.pagespeed;
  const grouped = f.categories.map((category) => ({
    category,
    checks: f.checks.filter((check) => check.category === category.key),
  }));
  const critical = f.checks.filter((check) => check.status === 'fail' || check.status === 'warn');

  return (
    <div className="space-y-6">
      {/* Score header */}
      <div className="flex flex-col gap-5 rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-indigo-50/40 p-5 sm:flex-row sm:items-center">
        <ScoreRing score={f.overall_score} size={112} stroke={9} label={`Grade ${f.grade}`} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <a href={f.final_url || audit.website} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1.5 truncate text-[15px] font-semibold text-slate-900 hover:text-indigo-600">
              <Globe2 className="h-4 w-4 shrink-0 text-slate-400" />
              <span className="truncate">{audit.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            </a>
            {f.fetch_ok ? (
              <Badge tone="emerald"><CheckCircle2 className="h-3 w-3" /> Fetched{f.http_status ? ` · HTTP ${f.http_status}` : ''}</Badge>
            ) : (
              <Badge tone="rose"><ShieldAlert className="h-3 w-3" /> Fetch failed</Badge>
            )}
            {f.https_enabled === true ? <Badge tone="emerald">HTTPS</Badge> : f.https_enabled === false ? <Badge tone="amber">No HTTPS</Badge> : null}
          </div>
          <div className="mt-2 grid gap-x-5 gap-y-1 text-xs text-slate-500 sm:grid-cols-2">
            <span>Audited {formatDateTime(audit.created_at)}</span>
            <span>Response time {f.response_time_ms !== null ? `${f.response_time_ms} ms` : '—'}</span>
            <span>Page size {formatBytes(f.page_size_bytes)}{f.body_truncated ? ' (truncated)' : ''}</span>
            <span>Redirects {f.redirect_chain.length}</span>
          </div>
          {!f.fetch_ok && f.fetch_error ? (
            <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-700">{f.fetch_error}</p>
          ) : null}
          {onAttach ? (
            <button type="button" onClick={onAttach} className="mt-3 text-xs font-medium text-indigo-600 hover:underline">
              Change linked lead
            </button>
          ) : null}
        </div>
      </div>

      {/* Important separation of measured vs observed */}
      <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-relaxed text-slate-600">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
        <span>{f.scoring_method}</span>
      </div>

      {/* Category cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {f.categories.map((category) => (
          <Card key={category.key} className="p-4 shadow-none">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-slate-800">{category.label}</span>
              <span className={cn('text-base font-semibold', scoreColorClass(category.score))}>{category.score}</span>
            </div>
            <ProgressBar value={category.score} className="mt-2 h-1.5" />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500">Weight {Math.round(category.weight * 100)}%</span>
              <Badge tone={category.source === 'measured' ? 'emerald' : category.source === 'blended' ? 'indigo' : 'amber'} className="px-1.5 py-0 text-[10px]">
                {category.source === 'measured' ? 'Measured' : category.source === 'blended' ? 'Blended' : 'HTML checks'}
              </Badge>
            </div>
            <p className="mt-2 text-[11.5px] leading-relaxed text-slate-500">{category.summary}</p>
          </Card>
        ))}
      </div>

      {/* PageSpeed */}
      <Card>
        <CardHeader className="flex-row items-center justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-[15px]"><Gauge className="h-4 w-4 text-indigo-600" /> Measured performance — Google PageSpeed Insights</CardTitle>
            <p className="mt-1 text-xs text-slate-500">Mobile lab data. These numbers are measured by Lighthouse, not estimated by this tool.</p>
          </div>
          <Badge tone={ps.available ? 'emerald' : 'slate'}>{ps.available ? 'Measured data' : 'Unavailable'}</Badge>
        </CardHeader>
        <CardContent>
          {ps.available ? (
            <>
              <div className="grid gap-3 sm:grid-cols-4">
                {(
                  [
                    ['Performance', ps.scores.performance],
                    ['Accessibility', ps.scores.accessibility],
                    ['Best practices', ps.scores.best_practices],
                    ['SEO', ps.scores.seo],
                  ] as const
                ).map(([label, score]) => (
                  <div key={label} className="rounded-xl border border-slate-100 bg-slate-50/60 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-500">{label}</span>
                      <span className={cn('text-lg font-semibold', scoreColorClass(score))}>{score ?? '—'}</span>
                    </div>
                    <ProgressBar value={score ?? 0} className="mt-2 h-1.5" />
                  </div>
                ))}
              </div>
              {ps.metrics.length > 0 ? (
                <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {ps.metrics.map((metric) => (
                    <div key={metric.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2">
                      <span className="text-xs text-slate-500">{metric.label}</span>
                      <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                        {metric.display_value}
                        {metric.rating ? (
                          <span className={cn('h-1.5 w-1.5 rounded-full', metric.rating === 'good' ? 'bg-emerald-500' : metric.rating === 'needs-improvement' ? 'bg-amber-500' : metric.rating === 'poor' ? 'bg-rose-500' : 'bg-slate-300')} />
                        ) : null}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
              <p className="mt-3 text-[11px] text-slate-400">
                Fetched {formatDateTime(ps.fetched_at)} for {ps.final_url || audit.website}
                {ps.error ? ` · Note: ${ps.error}` : ''}
              </p>
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-5 text-center">
              <p className="text-[13px] font-medium text-slate-700">No measured PageSpeed data for this audit</p>
              <p className="mx-auto mt-1 max-w-xl text-xs leading-relaxed text-slate-500">
                {ps.configured === false
                  ? 'PAGESPEED_API_KEY is not configured on the server, so measured lab metrics were not requested. All other findings come from directly observing the website HTML.'
                  : ps.error || 'PageSpeed Insights did not return data for this URL. Deterministic HTML checks still apply.'}
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Recommendations */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[15px]"><Sparkles className="h-4 w-4 text-indigo-600" /> Priority actions</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {audit.recommendations.priorities.length === 0 ? (
              <p className="text-sm text-slate-500">No priority actions were generated for this page.</p>
            ) : (
              audit.recommendations.priorities.map((priority) => (
                <div key={priority.rank} className="rounded-xl border border-slate-100 bg-slate-50/50 p-3.5">
                  <div className="flex items-start gap-2.5">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-[11px] font-semibold text-white">{priority.rank}</span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold text-slate-900">{priority.title}</div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500">{priority.why}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <Badge tone="indigo" className="px-1.5 py-0 text-[10px]">{priority.service}</Badge>
                        <Badge tone={priority.impact === 'High' ? 'rose' : priority.impact === 'Medium' ? 'amber' : 'slate'} className="px-1.5 py-0 text-[10px]">Impact: {priority.impact}</Badge>
                        <Badge tone="slate" className="px-1.5 py-0 text-[10px]">Effort: {priority.effort}</Badge>
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
            {audit.recommendations.suggested_services.length > 0 ? (
              <div className="border-t border-slate-100 pt-3">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Suggested services</div>
                <div className="flex flex-wrap gap-1.5">
                  {audit.recommendations.suggested_services.map((service) => (
                    <Badge key={service} tone="blue">{service}</Badge>
                  ))}
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[15px]"><AlertTriangle className="h-4 w-4 text-amber-500" /> Findings needing attention ({critical.length})</CardTitle>
          </CardHeader>
          <CardContent className="max-h-[420px] overflow-y-auto p-0 scrollbar-thin">
            {critical.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">No failed or warning checks were recorded.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {critical.map((check) => <CheckRow key={check.id} check={check} />)}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Raw observations */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-[15px]"><Smartphone className="h-4 w-4 text-slate-400" /> Observed page facts</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-x-8 gap-y-3 text-[13px] sm:grid-cols-2">
          {(
            [
              ['Page title', f.title ? `${f.title} (${f.title_length} chars)` : 'Not found'],
              ['Meta description', f.meta_description ? `${f.meta_description} (${f.meta_description_length} chars)` : 'Not found'],
              ['H1 heading', f.h1_present ? `${f.h1_text || 'Present'} (${f.h1_count} H1${f.h1_count === 1 ? '' : 's'})` : 'Not found'],
              ['Mobile viewport', f.viewport === true ? `Present${f.viewport_content ? ` — ${f.viewport_content}` : ''}` : f.viewport === false ? 'Missing' : 'Unknown'],
              ['Canonical URL', f.canonical_url || 'Not set'],
              ['Robots meta', f.robots_meta || 'Not set'],
              ['Language', f.accessibility.lang || 'Not declared'],
              ['Images', f.images_total !== null ? `${f.images_total} total · ${f.images_missing_alt ?? 0} missing alt · ${f.image_alt_coverage ?? 0}% coverage` : 'No data'],
              ['Social tags', `${f.social.present_count}/${f.social.total} present (OG title, description, image, Twitter card)`],
              ['Forms', `${f.accessibility.forms_total} total · ${f.accessibility.forms_unlabeled} with unlabeled inputs`],
              ['Links', `${f.nav.internal_links} internal · ${f.nav.external_links} external · ${f.accessibility.empty_links} empty`],
              ['E-commerce signals', f.ecommerce.signals.length ? f.ecommerce.signals.join(', ') : 'None detected'],
              ['Design observations', `${f.design.tables} table(s) · ${f.design.legacy_tags} legacy tag(s) · ${f.design.font_tags} <font> tag(s) · ${f.design.marquee_tags} marquee(s)`],
              ['Contact visibility', `${f.contact.has_contact_link ? 'Contact link' : 'No contact link'} · ${f.contact.has_contact_form ? 'form found' : 'no form'}${f.contact.emails.length ? ` · ${f.contact.emails.length} email(s) visible` : ''}`],
            ] as [string, string][]
          ).map(([label, value]) => (
            <div key={label} className="flex flex-col gap-0.5 border-b border-slate-50 pb-2.5">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</span>
              <span className="break-words text-slate-700">{value}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* All checks */}
      <Card>
        <CardHeader>
          <CardTitle className="text-[15px]">All checks by category</CardTitle>
          <p className="text-xs text-slate-500">Every check shows whether it is measured, directly observed, or a heuristic.</p>
        </CardHeader>
        <CardContent className="space-y-5">
          {grouped.map(({ category, checks }) => (
            <div key={category.key}>
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-[13px] font-semibold text-slate-800">{category.label}</h4>
                <span className={cn('text-xs font-semibold', scoreColorClass(category.score))}>{category.score}/100</span>
              </div>
              <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-100">
                {checks.length === 0 ? (
                  <div className="flex items-center gap-2 px-4 py-3 text-xs text-slate-400"><MinusCircle className="h-3.5 w-3.5" /> No checks available for this category.</div>
                ) : (
                  checks.map((check) => <CheckRow key={check.id} check={check} />)
                )}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export function AuditDetailLoader({ auditId, leadHref = true }: { auditId: string; leadHref?: boolean }) {
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['audit', auditId],
    queryFn: () => apiFetch<{ audit: Audit }>(`/audits/${encodeURIComponent(auditId)}`),
  });
  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-24 w-full" />
        <div className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((index) => <Skeleton key={index} className="h-28 w-full" />)}</div>
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }
  if (isError || !data) return <ErrorState message={errorMessage(error)} onRetry={() => void refetch()} />;
  const audit = data.audit;
  return (
    <div className="space-y-4">
      {leadHref && audit.lead_id ? (
        <div className="flex items-center justify-between rounded-xl border border-indigo-100 bg-indigo-50/60 px-3.5 py-2.5 text-xs text-indigo-800">
          <span>This audit is linked to a lead in your CRM.</span>
          <Link to={`/leads?lead=${encodeURIComponent(audit.lead_id)}`} className="font-semibold hover:underline">Open lead →</Link>
        </div>
      ) : null}
      <AuditDetailView audit={audit} />
    </div>
  );
}
