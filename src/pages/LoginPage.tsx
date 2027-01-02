import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye, EyeOff, Lock, Mail, ShieldCheck, Sparkles, Radar, GaugeCircle } from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext';
import { Button, Card, Field, Input } from '@/components/ui/primitives';

interface AuthConfig {
  app_name: string;
  environment: string;
  admin_configured: boolean;
  setup_hint: string | null;
}

export default function LoginPage() {
  const { login } = useAuth();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const { data: config } = useQuery({
    queryKey: ['auth-config'],
    queryFn: () => apiFetch<AuthConfig>('/auth/config'),
    retry: false,
  });

  const adminConfigured = config?.admin_configured !== false;

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      await login(email, password);
    } catch (caught) {
      setError(errorMessage(caught));
      setSubmitting(false);
    }
  }

  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[1.05fr_1fr]">
      {/* Brand panel */}
      <div className="relative hidden overflow-hidden bg-navy-900 lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute -left-24 -top-24 h-96 w-96 rounded-full bg-indigo-600/30 blur-3xl" />
          <div className="absolute -bottom-32 right-0 h-[28rem] w-[28rem] rounded-full bg-blue-500/20 blur-3xl" />
          <div
            className="absolute inset-0 opacity-[0.07]"
            style={{
              backgroundImage:
                'linear-gradient(to right, white 1px, transparent 1px), linear-gradient(to bottom, white 1px, transparent 1px)',
              backgroundSize: '48px 48px',
              maskImage: 'radial-gradient(ellipse at center, black 30%, transparent 75%)',
            }}
          />
        </div>
        <div className="relative flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-blue-500 shadow-lg shadow-indigo-950/40">
            <Radar className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="text-[15px] font-semibold tracking-tight text-white">DigitalWave</div>
            <div className="text-[11px] font-medium uppercase tracking-[0.18em] text-indigo-300">Prospect AI</div>
          </div>
        </div>

        <div className="relative max-w-lg">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-indigo-200 backdrop-blur">
            <Sparkles className="h-3.5 w-3.5" />
            Private agency workspace
          </div>
          <h1 className="text-balance text-4xl font-semibold leading-[1.15] tracking-tight text-white">
            Find the right prospects. Prove the opportunity. Send with confidence.
          </h1>
          <p className="mt-5 max-w-md text-[15px] leading-relaxed text-slate-300">
            DigitalWave Prospect AI turns real website observations and public business listings into qualified opportunities,
            evidence-backed outreach and a clean CRM pipeline.
          </p>

          <div className="mt-10 grid gap-4">
            {[
              { icon: Radar, title: 'Discover local prospects', copy: 'Discover local businesses by niche, city and website status — free OpenStreetMap source included.' },
              { icon: GaugeCircle, title: 'Audit real websites', copy: 'Measured PageSpeed metrics separated from deterministic checks.' },
              { icon: ShieldCheck, title: 'Human-approved sending', copy: 'Draft, review, approve and confirm every single email.' },
            ].map(({ icon: Icon, title, copy }) => (
              <div key={title} className="flex items-start gap-3.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-indigo-300">
                  <Icon className="h-4.5 w-4.5" />
                </div>
                <div>
                  <div className="text-sm font-medium text-white">{title}</div>
                  <div className="mt-0.5 text-[13px] leading-relaxed text-slate-400">{copy}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <p className="relative text-xs text-slate-500">Â© {new Date().getFullYear()} DigitalWave. Internal tool â€” authorized access only.</p>
      </div>

      {/* Form panel */}
      <div className="flex items-center justify-center px-5 py-12 sm:px-10">
        <div className="w-full max-w-[400px]">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-blue-600 shadow-md">
              <Radar className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="text-[15px] font-semibold tracking-tight text-slate-900">DigitalWave</div>
              <div className="text-[11px] font-medium uppercase tracking-[0.18em] text-indigo-600">Prospect AI</div>
            </div>
          </div>

          <div className="mb-7">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-indigo-100 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-indigo-700">
              <Lock className="h-3 w-3" /> Admin sign in
            </div>
            <h2 className="mt-4 text-2xl font-semibold tracking-tight text-slate-900">Welcome back</h2>
            <p className="mt-1.5 text-sm text-slate-500">Sign in with the administrator account configured for this workspace.</p>
          </div>

          {!adminConfigured ? (
            <div className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <div className="font-semibold">Admin login is not configured yet</div>
              <p className="mt-1 leading-relaxed text-amber-800">{config?.setup_hint || 'Set ADMIN_EMAIL, ADMIN_PASSWORD_HASH and AUTH_SESSION_SECRET, then restart the server.'}</p>
              <p className="mt-2 text-xs leading-relaxed text-amber-700">
                Local quick start: <code className="rounded bg-amber-100 px-1 py-0.5 font-mono">npm run setup:local</code>
              </p>
            </div>
          ) : null}

          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            <Field label="Admin email" htmlFor="email" required>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  id="email"
                  type="email"
                  autoComplete="username"
                  required
                  placeholder="you@agency.com"
                  className="pl-9"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
            </Field>
            <Field label="Password" htmlFor="password" required>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  placeholder="Enter your password"
                  className="pl-9 pr-10"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </Field>

            {error ? (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700">
                {error}
              </div>
            ) : null}

            <Button type="submit" variant="gradient" size="lg" className="mt-2 w-full" loading={submitting} disabled={!adminConfigured}>
              {submitting ? 'Signing inâ€¦' : 'Sign in to workspace'}
            </Button>
          </form>

          <Card className="mt-7 border-slate-200/80 bg-slate-50/60 p-4 shadow-none">
            <div className="flex items-start gap-3">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
              <p className="text-xs leading-relaxed text-slate-500">
                Sessions use signed HttpOnly cookies with CSRF protection, login rate limiting and scrypt password hashing.
                Credentials are never stored in the browser.
              </p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
