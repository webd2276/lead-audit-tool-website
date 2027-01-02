import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle,
  BrainCircuit,
  CheckCircle2,
  Database,
  ExternalLink,
  Gauge,
  Globe2,
  KeyRound,
  Link2,
  Lock,
  Mail,
  Plug,
  RefreshCw,
  ShieldCheck,
  Unlink,
  XCircle,
} from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import { formatDateTime, formatRelative } from '@/lib/utils';
import type { IntegrationStatus } from '../../shared/types';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, ErrorState, PageHeader, Skeleton } from '@/components/ui/primitives';
import { ConfirmDialog } from '@/components/ui/overlays';

function StatusRow({ ok, label, value, hint }: { ok: boolean | null; label: string; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-3">
      <span className="mt-0.5 shrink-0">
        {ok === true ? <CheckCircle2 className="h-[18px] w-[18px] text-emerald-500" /> : ok === false ? <XCircle className="h-[18px] w-[18px] text-slate-300" /> : <AlertTriangle className="h-[18px] w-[18px] text-amber-500" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-semibold text-slate-900">{label}</span>
          <span className="text-[13px] text-slate-600">{value}</span>
        </div>
        {hint ? <div className="mt-1 text-xs leading-relaxed text-slate-500">{hint}</div> : null}
      </div>
    </div>
  );
}

function IntegrationCard({
  icon: Icon,
  title,
  description,
  status,
  action,
  children,
  tone = 'slate',
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  status: { label: string; tone: 'emerald' | 'amber' | 'slate' | 'rose' | 'indigo' };
  action?: React.ReactNode;
  children?: React.ReactNode;
  tone?: 'indigo' | 'blue' | 'emerald' | 'violet' | 'slate' | 'amber';
}) {
  const tones: Record<string, string> = {
    indigo: 'bg-indigo-50 text-indigo-600',
    blue: 'bg-blue-50 text-blue-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    violet: 'bg-violet-50 text-violet-600',
    slate: 'bg-slate-100 text-slate-600',
    amber: 'bg-amber-50 text-amber-600',
  };
  return (
    <Card className="flex flex-col">
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tones[tone]}`}><Icon className="h-[18px] w-[18px]" /></span>
          <div>
            <CardTitle>{title}</CardTitle>
            <CardDescription className="mt-0.5">{description}</CardDescription>
          </div>
        </div>
        <Badge tone={status.tone} className="shrink-0">{status.label}</Badge>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col">
        <div className="flex-1 divide-y divide-slate-100">{children}</div>
        {action ? <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">{action}</div> : null}
      </CardContent>
    </Card>
  );
}

export default function IntegrationsPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [disconnectOpen, setDisconnectOpen] = React.useState(false);
  const [revokeOpen, setRevokeOpen] = React.useState(false);
  const notifiedRef = React.useRef(false);

  const statusQuery = useQuery({
    queryKey: ['integrations-status'],
    queryFn: () => apiFetch<IntegrationStatus>('/integrations/status'),
  });

  // Handle OAuth callback result query params.
  React.useEffect(() => {
    const gmail = searchParams.get('gmail');
    if (!gmail) return;
    if (!notifiedRef.current) {
      notifiedRef.current = true;
      if (gmail === 'connected') toast.success('Gmail connected. You can now send approved emails from Email Studio.');
      else {
        const reason = searchParams.get('reason') || 'unknown';
        const messages: Record<string, string> = {
          access_denied: 'Google access was denied. Gmail was not connected.',
          session_expired: 'Your admin session expired before Google redirected back. Sign in again and retry.',
          missing_code: 'Google did not return an authorization code. Please try connecting again.',
          invalid_state: 'The OAuth security check failed (state mismatch or expired). Please try connecting again.',
          state_mismatch: 'The OAuth browser check failed. Please start the connection again from this page.',
        };
        toast.error(messages[reason] || `Gmail connection failed (${reason}). Please try again.`, { duration: 7000 });
      }
    }
    const next = new URLSearchParams(searchParams);
    next.delete('gmail');
    next.delete('reason');
    setSearchParams(next, { replace: true });
    void queryClient.invalidateQueries({ queryKey: ['integrations-status'] });
    void queryClient.invalidateQueries({ queryKey: ['gmail-status'] });
  }, [searchParams, setSearchParams, queryClient]);

  const connect = useMutation({
    mutationFn: () => apiFetch<{ url: string }>('/gmail/connect', { method: 'POST' }),
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
    onError: (error) => toast.error(errorMessage(error), { duration: 7000 }),
  });

  const sync = useMutation({
    mutationFn: () => apiFetch<{ checked: number; replies_found: number }>('/gmail/sync-replies', { method: 'POST' }),
    onSuccess: (result) => {
      toast.success(`Reply sync complete: checked ${result.checked} sent message${result.checked === 1 ? '' : 's'}, found ${result.replies_found} new repl${result.replies_found === 1 ? 'y' : 'ies'}.`);
      void queryClient.invalidateQueries({ queryKey: ['integrations-status'] });
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['followups'] });
    },
    onError: (error) => toast.error(errorMessage(error), { duration: 7000 }),
  });

  const disconnect = useMutation({
    mutationFn: (revoke: boolean) => apiFetch(revoke ? '/gmail/revoke' : '/gmail/disconnect', { method: 'POST' }),
    onSuccess: (_data, revoke) => {
      toast.success(revoke ? 'Gmail disconnected and Google access revoked.' : 'Gmail disconnected. The stored token was deleted.');
      setDisconnectOpen(false);
      setRevokeOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['integrations-status'] });
      void queryClient.invalidateQueries({ queryKey: ['gmail-status'] });
    },
    onError: (error) => { setDisconnectOpen(false); setRevokeOpen(false); toast.error(errorMessage(error)); },
  });

  const data = statusQuery.data;
  const gmail = data?.gmail;
  const gmailConnected = Boolean(gmail?.connected);

  if (statusQuery.isLoading) {
    return (
      <div className="space-y-6">
        <PageHeader eyebrow="Configuration" title="Integrations" description="Connect the services that power discovery, audits, AI drafting and Gmail outreach." />
        <div className="grid gap-5 lg:grid-cols-2">{[0, 1, 2, 3, 4].map((index) => <Skeleton key={index} className="h-60 w-full" />)}</div>
      </div>
    );
  }
  if (statusQuery.isError || !data) {
    return <Card><ErrorState message={errorMessage(statusQuery.error)} onRetry={() => void statusQuery.refetch()} /></Card>;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Configuration"
        title="Integrations"
        description="Connect the services that power lead discovery, website audits, AI drafting and Gmail outreach. Secrets live only in server-side environment variables."
        actions={<Button variant="outline" onClick={() => void statusQuery.refetch()}><RefreshCw className={statusQuery.isFetching ? 'animate-spin' : ''} /> Refresh status</Button>}
      />

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Gmail */}
        <IntegrationCard
          icon={Mail}
          tone="indigo"
          title="Gmail outreach"
          description="Send approved emails from your own Google account and detect replies."
          status={
            gmailConnected && gmail?.can_send
              ? { label: 'Connected', tone: 'emerald' }
              : gmailConnected
                ? { label: 'Needs attention', tone: 'amber' }
                : gmail?.configured
                  ? { label: 'Not connected', tone: 'slate' }
                  : { label: 'Not configured', tone: 'slate' }
          }
          action={
            <>
              {gmailConnected ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => sync.mutate()} loading={sync.isPending}><RefreshCw /> Sync replies</Button>
                  <Button variant="outline" size="sm" onClick={() => setDisconnectOpen(true)}><Unlink /> Disconnect</Button>
                  <Button variant="destructive-outline" size="sm" onClick={() => setRevokeOpen(true)}>Revoke access</Button>
                </>
              ) : (
                <Button variant="gradient" size="sm" onClick={() => connect.mutate()} loading={connect.isPending} disabled={!gmail?.configured}>
                  <Link2 /> {gmail?.configured ? 'Connect Gmail account' : 'Configure Gmail first'}
                </Button>
              )}
            </>
          }
        >
          {!gmail?.configured ? (
            <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-800">
              <div className="font-semibold text-amber-900">Gmail OAuth is not configured</div>
              <p className="mt-1">Add these server environment variables to enable connecting a Google account:</p>
              <ul className="mt-2 space-y-1 font-mono text-[11px]">{gmail?.missing_config.map((item) => <li key={item}>• {item}</li>)}</ul>
              <p className="mt-2">Then set the authorised redirect URI in Google Cloud to the callback URL shown in the README and restart/redeploy.</p>
            </div>
          ) : null}
          <StatusRow ok={gmailConnected} label="Account" value={gmail?.email || 'No Google account connected'} hint={gmailConnected ? `Connected ${formatDateTime(gmail?.connected_at)}${gmail?.connected_by ? ` by ${gmail.connected_by}` : ''}` : 'OAuth 2.0 authorization code flow with signed, single-use state and an HttpOnly browser nonce cookie.'} />
          <StatusRow
            ok={gmail?.can_send ?? false}
            label="Send permission"
            value={gmail?.can_send ? 'gmail.send granted' : 'Not granted'}
            hint="Requested scopes: gmail.send and gmail.readonly only."
          />
          <StatusRow
            ok={gmail?.can_read_replies ?? false}
            label="Reply detection"
            value={gmail?.can_read_replies ? 'gmail.readonly granted' : 'Not granted'}
            hint={
              gmail?.last_reply_sync_at
                ? `Last sync ${formatRelative(gmail.last_reply_sync_at)}: checked ${gmail.last_reply_sync_result?.checked ?? 0}, new replies ${gmail.last_reply_sync_result?.replies_found ?? 0}.`
                : 'Reply sync inspects Gmail threads of sent messages and moves leads that reply to Replied.'
            }
          />
          <StatusRow
            ok={gmail?.connected ? !gmail.invalid : null}
            label="Token health"
            value={gmail?.connected ? (gmail.invalid ? 'Invalid or missing refresh token' : 'Refresh token stored encrypted') : 'No token stored'}
            hint="Tokens are encrypted at rest with AES-256-GCM (TOKEN_ENCRYPTION_KEY) and are never exposed to the browser, logs or Sheets."
          />
        </IntegrationCard>

        {/* Google Sheets database */}
        <IntegrationCard
          icon={Database}
          tone="emerald"
          title="Google Sheets CRM database"
          description="Primary production data store for leads, audits, emails, activities, settings and suppression."
          status={
            data.database.configured && data.database.connected
              ? { label: 'Connected', tone: 'emerald' }
              : data.database.configured
                ? { label: 'Check connection', tone: 'amber' }
                : { label: 'Not configured', tone: 'slate' }
          }
          action={
            data.database.spreadsheet_url ? (
              <a href={data.database.spreadsheet_url} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-700 shadow-sm hover:bg-slate-50">
                <ExternalLink className="h-4 w-4" /> Open spreadsheet
              </a>
            ) : undefined
          }
        >
          <StatusRow
            ok={data.database.configured && data.database.connected}
            label="Provider"
            value={data.database.provider === 'google_sheets' ? 'Google Sheets (service account)' : data.database.provider === 'local_json' ? 'Local JSON file (development only)' : 'Not configured'}
            hint={data.database.message}
          />
          {data.database.missing_config.length > 0 ? (
            <div className="my-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              <span className="font-semibold">Missing configuration:</span>
              <ul className="mt-1 space-y-0.5 font-mono text-[11px]">{data.database.missing_config.map((item) => <li key={item}>• {item}</li>)}</ul>
            </div>
          ) : null}
          <StatusRow ok={true} label="Tabs" value="Leads · Audits · Emails · Activities · Settings · Suppression" hint="Tabs and headers are created automatically the first time the repository is used." />
          <StatusRow ok={true} label="Local JSON guard" value="Refused on hosted runtimes" hint="Local JSON storage only works in local development. Netlify deployments require DATABASE_PROVIDER=google." />
        </IntegrationCard>

        {/* Lead discovery (free OpenStreetMap or Google Places) */}
        <IntegrationCard
          icon={Globe2}
          tone="blue"
          title="Lead discovery"
          description="Discover local businesses by niche, category, name and location. Works free with OpenStreetMap (no API key) or with Google Places when a key is configured."
          status={
            data.lead_discovery.configured
              ? { label: data.lead_discovery.provider === 'openstreetmap' ? 'Free · OpenStreetMap' : 'Google Places', tone: 'emerald' }
              : { label: 'Not configured', tone: 'slate' }
          }
        >
          <StatusRow
            ok={data.lead_discovery.configured}
            label="Active provider"
            value={data.lead_discovery.provider_label}
            hint={data.lead_discovery.message}
          />
          <StatusRow
            ok={true}
            label="Free option"
            value="OpenStreetMap — no API key or billing"
            hint="Leave GOOGLE_PLACES_API_KEY empty (or set LEAD_SEARCH_PROVIDER=osm) to use the free OpenStreetMap provider automatically. Set LEAD_SEARCH_PROVIDER=google_places to require Google Places."
          />
          {!data.lead_discovery.configured ? (
            <div className="my-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">
              Google Places was explicitly selected (<code className="rounded bg-white px-1 py-0.5 font-mono text-[11px]">LEAD_SEARCH_PROVIDER=google_places</code>) but <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px]">GOOGLE_PLACES_API_KEY</code> is missing. Add the key, or remove the provider override / set it to <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px]">osm</code> to use the free source.
            </div>
          ) : null}
          <StatusRow
            ok={true}
            label="Source endpoint"
            value={data.lead_discovery.provider === 'openstreetmap' ? 'nominatim.openstreetmap.org + overpass-api.de' : 'places.googleapis.com/v1/places:searchText'}
            hint={
              data.lead_discovery.provider === 'openstreetmap'
                ? 'Free OpenStreetMap geocoding and Overpass POI search. Community data — listings vary by city and may be incomplete.'
                : 'Official Text Search (New) endpoint with an explicit field mask and pageToken pagination (up to 60 results per search).'
            }
          />
        </IntegrationCard>

        {/* PageSpeed */}
        <IntegrationCard
          icon={Gauge}
          tone="amber"
          title="Google PageSpeed Insights"
          description="Measured, real-world mobile lab metrics blended transparently with deterministic HTML checks."
          status={data.pagespeed.configured ? { label: 'Configured', tone: 'emerald' } : { label: 'Optional — not set', tone: 'amber' }}
        >
          <StatusRow
            ok={data.pagespeed.configured}
            label="API key"
            value={data.pagespeed.configured ? 'PAGESPEED_API_KEY is set' : 'PAGESPEED_API_KEY not set'}
            hint={data.pagespeed.message}
          />
          <StatusRow ok={true} label="Honest reporting" value="Measured vs. observed vs. heuristic" hint="If PageSpeed is unavailable or fails, audits never invent performance values — the measured scores are shown as unavailable and only real observations are scored." />
        </IntegrationCard>

        {/* AI */}
        <IntegrationCard
          icon={BrainCircuit}
          tone="violet"
          title="AI provider (optional)"
          description="OpenAI-compatible APIs or Ollama for qualification refinement and email drafting."
          status={data.ai.configured ? { label: `AI active · ${data.ai.provider}`, tone: 'emerald' } : { label: 'Deterministic mode', tone: 'slate' }}
        >
          <StatusRow
            ok={data.ai.configured}
            label="Mode"
            value={data.ai.configured ? `${data.ai.provider}${data.ai.model ? ` · ${data.ai.model}` : ''}` : 'Deterministic fallback active'}
            hint={data.ai.message}
          />
          <StatusRow ok={true} label="No invented facts" value="Grounded prompts + validation" hint="AI output is validated against stored CRM and audit facts. Qualification changes are clamped to ±15 points around the deterministic baseline, and emails introducing unsupported scores or links are rejected." />
          <div className="my-3 rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
            Optional variables: <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px]">AI_PROVIDER</code> (openai-compatible | ollama), <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px]">AI_MODEL</code>, <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px]">AI_API_KEY</code>, <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px]">AI_BASE_URL</code>. For Ollama on a public endpoint use HTTPS.
          </div>
        </IntegrationCard>

        {/* Admin & security */}
        <IntegrationCard
          icon={ShieldCheck}
          tone="slate"
          title="Admin access & encryption"
          description="Private single-admin workspace protected by scrypt, signed cookies and CSRF tokens."
          status={data.admin.configured && data.encryption.configured ? { label: 'Secured', tone: 'emerald' } : { label: 'Action needed', tone: 'amber' }}
        >
          <StatusRow ok={data.admin.configured} label="Admin account" value={data.admin.email || 'Not configured'} hint="ADMIN_EMAIL + ADMIN_PASSWORD_HASH (generate with npm run admin:hash). There is no default or hardcoded password." />
          <StatusRow ok={data.encryption.configured} label="Token encryption" value={data.encryption.configured ? 'AES-256-GCM key configured' : 'TOKEN_ENCRYPTION_KEY missing or invalid'} hint={data.encryption.message} />
          <StatusRow ok={true} label="Environment" value={data.app.environment} hint={`${data.app.name} · Portfolio link: ${data.app.portfolio_url}`} />
          <StatusRow ok={true} label="Session security" value="HttpOnly · Secure (HTTPS) · SameSite=Lax" hint="Sessions expire automatically and every non-GET API request requires the matching X-CSRF-Token header." />
        </IntegrationCard>
      </div>

      <div className="flex items-start gap-2.5 rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-xs leading-relaxed text-slate-500">
        <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
        <span>
          <strong className="text-slate-700">Where secrets live:</strong> API keys, OAuth client secrets, the admin password hash, the session secret and the token encryption key are configured as server-side environment variables (Netlify site configuration or local <code className="rounded bg-slate-100 px-1 font-mono">.env.local</code>). They are never stored in the browser, committed to the repository or written to Google Sheets. The Gmail OAuth refresh token is stored encrypted in the Settings tab and can be removed at any time with Disconnect or Revoke.
        </span>
      </div>

      <ConfirmDialog
        open={disconnectOpen}
        onOpenChange={setDisconnectOpen}
        title="Disconnect Gmail?"
        description="The encrypted token is deleted from your workspace. You can reconnect at any time. Existing sent-email records stay in your CRM."
        confirmLabel="Disconnect"
        tone="danger"
        loading={disconnect.isPending}
        onConfirm={() => disconnect.mutate(false)}
      />
      <ConfirmDialog
        open={revokeOpen}
        onOpenChange={setRevokeOpen}
        title="Disconnect and revoke Google access?"
        description="The token is deleted AND revoked with Google, so this app loses access until you connect again. Use this if you are rotating accounts or retiring the workspace."
        confirmLabel="Revoke access"
        tone="danger"
        loading={disconnect.isPending}
        onConfirm={() => disconnect.mutate(true)}
      />
    </div>
  );
}
