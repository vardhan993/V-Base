import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Alert, PageLoader } from "@/components/ui";
import { AppLayout } from "@/components/layout";
import { useAuth } from "@/lib/auth";
import { firebaseConfigured } from "@/lib/firebase";
import { api } from "@/lib/api";
import { applyFestivalTheme } from "@/lib/festivalThemes";

const LandingPage = lazy(() => import("@/pages/landing").then((m) => ({ default: m.LandingPage })));
const PricingPage = lazy(() => import("@/pages/pricing").then((m) => ({ default: m.PricingPage })));
const LegalPage = lazy(() => import("@/pages/legal").then((m) => ({ default: m.LegalPage })));
const HelpPage = lazy(() => import("@/pages/help").then((m) => ({ default: m.HelpPage })));
const LoginPage = lazy(() => import("@/pages/auth").then((m) => ({ default: m.LoginPage })));
const SignupPage = lazy(() => import("@/pages/auth").then((m) => ({ default: m.SignupPage })));
const ForgotPasswordPage = lazy(() => import("@/pages/auth").then((m) => ({ default: m.ForgotPasswordPage })));
const InvitePage = lazy(() => import("@/pages/auth").then((m) => ({ default: m.InvitePage })));
const VerifyEmailPage = lazy(() => import("@/pages/auth").then((m) => ({ default: m.VerifyEmailPage })));
const OnboardingPage = lazy(() => import("@/pages/onboarding").then((m) => ({ default: m.OnboardingPage })));
const DashboardPage = lazy(() => import("@/pages/dashboard").then((m) => ({ default: m.DashboardPage })));
const ProspectsPage = lazy(() => import("@/pages/prospects").then((m) => ({ default: m.ProspectsPage })));
const UnlockedPage = lazy(() => import("@/pages/unlocked").then((m) => ({ default: m.UnlockedPage })));
const CrmListPage = lazy(() => import("@/pages/crm").then((m) => ({ default: m.CrmListPage })));
const PipelinePage = lazy(() => import("@/pages/crm").then((m) => ({ default: m.PipelinePage })));
const CrmToolsPage = lazy(() => import("@/pages/crm-tools").then((m) => ({ default: m.CrmToolsPage })));
const GlobalSearchPage = lazy(() => import("@/pages/search").then((m) => ({ default: m.GlobalSearchPage })));
const CreditsPage = lazy(() => import("@/pages/credits").then((m) => ({ default: m.CreditsPage })));
const TeamPage = lazy(() => import("@/pages/team").then((m) => ({ default: m.TeamPage })));
const SettingsPage = lazy(() => import("@/pages/settings").then((m) => ({ default: m.SettingsPage })));
const SupportPage = lazy(() => import("@/pages/support").then((m) => ({ default: m.SupportPage })));
const SupportTicketPage = lazy(() => import("@/pages/support").then((m) => ({ default: m.SupportTicketPage })));
const AdminPage = lazy(() => import("@/pages/admin").then((m) => ({ default: m.AdminPage })));
const AdminReferralPage = lazy(() => import("@/pages/admin-referrals").then((m) => ({ default: m.AdminReferralPage })));
const PartnerPage = lazy(() => import("@/pages/partner").then((m) => ({ default: m.PartnerPage })));
const EnrichPage = lazy(() => import("@/pages/enrich").then((m) => ({ default: m.EnrichPage })));
const ImportPage = lazy(() => import("@/pages/import").then((m) => ({ default: m.ImportPage })));
const AiAgentPage = lazy(() => import("@/pages/ai-agent").then((m) => ({ default: m.AiAgentPage })));
const IntegrationsPage = lazy(() => import("@/pages/integrations").then((m) => ({ default: m.IntegrationsPage })));

function ConfiguredOnly({ children }: { children: ReactNode }) {
  if (firebaseConfigured) return <>{children}</>;
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <div className="max-w-lg">
        <Alert tone="warning" title="Firebase configuration is missing">
          Set VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID and VITE_FIREBASE_APP_ID in apps/cloud/.env, then restart the dev
          server or rebuild.
        </Alert>
      </div>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { firebaseUser, loading } = useAuth();
  const location = useLocation();
  if (loading) return <PageLoader label="Checking your session…" />;
  if (!firebaseUser) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

function RequireVerified({ children }: { children: ReactNode }) {
  const { firebaseUser, me, loading } = useAuth();
  const location = useLocation();
  if (loading) return <PageLoader />;
  if (!firebaseUser) return <Navigate to="/login" replace />;
  if (me && !me.user.emailVerified && !firebaseUser.emailVerified) {
    return <Navigate to={`/verify-email?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  }
  return <>{children}</>;
}

function RequireWorkspace({ children }: { children: ReactNode }) {
  const { me, loading, meError, logout } = useAuth();
  if (loading) return <PageLoader label="Loading your workspace…" />;
  if (!me && meError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="w-full max-w-lg space-y-4">
          <Alert tone="error" title="Could not open your workspace">
            {meError}
          </Alert>
          <div className="flex gap-2">
            <button
              onClick={() => window.location.reload()}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Try again
            </button>
            <button
              onClick={async () => {
                await logout();
                window.location.assign("/login");
              }}
              className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!me) return <PageLoader label="Loading your workspace…" />;
  if (!me.org) return <Navigate to="/onboarding" replace />;
  return <>{children}</>;
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  if (loading || !me) return <PageLoader />;
  if (!me.isPlatformAdmin) return <Navigate to="/app" replace />;
  return <>{children}</>;
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function FestivalThemeSync() {
  useEffect(() => {
    let cancelled = false;
    api
      .get<{ config: { festivalTheme?: { themeId?: string; bannerText?: string } } }>("/public/config")
      .then((r) => {
        if (!cancelled) applyFestivalTheme(r.config.festivalTheme?.themeId, r.config.festivalTheme?.bannerText);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return null;
}

export function App() {
  return (
    <Suspense fallback={<PageLoader />}>
      <FestivalThemeSync />
      <ScrollToTop />
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/pricing" element={<PricingPage />} />
        <Route path="/legal/:doc" element={<LegalPage />} />
        <Route path="/help" element={<HelpPage />} />
        <Route path="/login" element={<ConfiguredOnly><LoginPage /></ConfiguredOnly>} />
        <Route path="/signup" element={<ConfiguredOnly><SignupPage /></ConfiguredOnly>} />
        <Route path="/register" element={<ConfiguredOnly><SignupPage /></ConfiguredOnly>} />
        <Route path="/forgot-password" element={<ConfiguredOnly><ForgotPasswordPage /></ConfiguredOnly>} />
        <Route path="/verify-email" element={<ConfiguredOnly><VerifyEmailPage /></ConfiguredOnly>} />
        <Route path="/invite/:orgId/:inviteId" element={<ConfiguredOnly><InvitePage /></ConfiguredOnly>} />

        <Route path="/onboarding" element={<ConfiguredOnly><RequireAuth><OnboardingPage /></RequireAuth></ConfiguredOnly>} />
        <Route
          path="/partner"
          element={
            <ConfiguredOnly>
              <RequireAuth>
                <RequireVerified>
                  <PartnerPage />
                </RequireVerified>
              </RequireAuth>
            </ConfiguredOnly>
          }
        />

        <Route
          path="/app"
          element={
            <ConfiguredOnly>
              <RequireAuth>
                <RequireVerified>
                  <RequireWorkspace>
                    <AppLayout />
                  </RequireWorkspace>
                </RequireVerified>
              </RequireAuth>
            </ConfiguredOnly>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="prospects" element={<ProspectsPage />} />
          <Route path="unlocked" element={<UnlockedPage />} />
          <Route path="contacts" element={<CrmListPage key="contacts" collection="contacts" />} />
          <Route path="companies" element={<CrmListPage key="companies" collection="companies" />} />
          <Route path="leads" element={<CrmListPage key="leads" collection="leads" />} />
          <Route path="opportunities" element={<CrmListPage key="opportunities" collection="opportunities" />} />
          <Route path="tasks" element={<CrmListPage key="tasks" collection="tasks" />} />
          <Route path="activities" element={<CrmListPage key="activities" collection="activities" />} />
          <Route path="products" element={<CrmListPage key="products" collection="products" />} />
          <Route path="quotes" element={<CrmListPage key="quotes" collection="quotes" />} />
          <Route path="campaigns" element={<CrmListPage key="campaigns" collection="campaigns" />} />
          <Route path="sequences" element={<CrmListPage key="sequences" collection="sequences" />} />
          <Route path="enrich" element={<EnrichPage />} />
          <Route path="import" element={<ImportPage />} />
          <Route path="ai-agent" element={<AiAgentPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="crm-tools" element={<CrmToolsPage />} />
          <Route path="search" element={<GlobalSearchPage />} />
          <Route path="pipeline" element={<PipelinePage />} />
          <Route path="credits" element={<CreditsPage />} />
          <Route path="team" element={<TeamPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="support" element={<SupportPage />} />
          <Route path="support/:ticketId" element={<SupportTicketPage />} />
        </Route>

        <Route
          path="/admin"
          element={
            <ConfiguredOnly>
              <RequireAuth>
                <RequireAdmin>
                  <AppLayout />
                </RequireAdmin>
              </RequireAuth>
            </ConfiguredOnly>
          }
        >
          <Route index element={<AdminPage />} />
          <Route path="referrals" element={<AdminReferralPage />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
