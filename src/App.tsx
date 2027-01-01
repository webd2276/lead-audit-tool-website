import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { AppShell } from '@/components/layout/AppShell';
import { Spinner } from '@/components/ui/primitives';
import LoginPage from '@/pages/LoginPage';
import OverviewPage from '@/pages/OverviewPage';
import FindLeadsPage from '@/pages/FindLeadsPage';
import AuditsPage from '@/pages/AuditsPage';
import LeadsPage from '@/pages/LeadsPage';
import EmailStudioPage from '@/pages/EmailStudioPage';
import CampaignsPage from '@/pages/CampaignsPage';
import FollowupsPage from '@/pages/FollowupsPage';
import IntegrationsPage from '@/pages/IntegrationsPage';
import SettingsPage from '@/pages/SettingsPage';

function FullScreenLoader() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50">
      <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white shadow-card">
        <Spinner />
      </div>
      <p className="text-sm text-slate-500">Loading your workspace…</p>
    </div>
  );
}

export default function App() {
  const { session, loading } = useAuth();

  if (loading) return <FullScreenLoader />;
  if (!session) return <LoginPage />;

  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/find-leads" element={<FindLeadsPage />} />
        <Route path="/audits" element={<AuditsPage />} />
        <Route path="/leads" element={<LeadsPage />} />
        <Route path="/email" element={<EmailStudioPage />} />
        <Route path="/campaigns" element={<CampaignsPage />} />
        <Route path="/followups" element={<FollowupsPage />} />
        <Route path="/integrations" element={<IntegrationsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
