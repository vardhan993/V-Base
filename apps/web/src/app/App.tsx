import { lazy, Suspense, useEffect, useState } from "react";
import { HashRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { ThemeProvider } from "@/lib/theme";
import { useAuthStore, useSidebarStore } from "@/lib/store";
import { api } from "@/lib/api";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";
import { CommandPalette } from "@/components/command-palette";
import { MobileNav } from "@/components/mobile-nav";
import { ToastStack } from "@/components/toast-stack";
import { Toaster } from "@/components/ui/toaster";
import { Loader2 } from "lucide-react";

// Every page is code-split: initial load ships only the shell, auth pages and
// the route you land on; the rest are fetched on first navigation.
const LoginPage = lazy(() => import("@/pages/login").then((m) => ({ default: m.LoginPage })));
const SignupPage = lazy(() => import("@/pages/signup").then((m) => ({ default: m.SignupPage })));
const ForgotPasswordPage = lazy(() =>
  import("@/pages/forgot-password").then((m) => ({ default: m.ForgotPasswordPage }))
);
const ResetPasswordPage = lazy(() =>
  import("@/pages/reset-password").then((m) => ({ default: m.ResetPasswordPage }))
);
const DashboardPage = lazy(() => import("@/pages/dashboard").then((m) => ({ default: m.DashboardPage })));
const PipelinePage = lazy(() => import("@/pages/pipeline").then((m) => ({ default: m.PipelinePage })));
const TasksPage = lazy(() => import("@/pages/tasks").then((m) => ({ default: m.TasksPage })));
const CompaniesPage = lazy(() => import("@/pages/companies").then((m) => ({ default: m.CompaniesPage })));
const CompanyDetailPage = lazy(() => import("@/pages/company").then((m) => ({ default: m.CompanyDetailPage })));
const ContactsListPage = lazy(() => import("@/pages/contacts").then((m) => ({ default: m.ContactPage })));
const ContactDetailPage = lazy(() => import("@/pages/contact").then((m) => ({ default: m.ContactPage })));
const ContactEditPage = lazy(() => import("@/pages/contact-edit").then((m) => ({ default: m.ContactEditPage })));
const ContactNewPage = lazy(() => import("@/pages/contact-new").then((m) => ({ default: m.ContactNewPage })));
const CompanyNewPage = lazy(() => import("@/pages/company-new").then((m) => ({ default: m.CompanyNewPage })));
const CompanyEditPage = lazy(() => import("@/pages/company-edit").then((m) => ({ default: m.CompanyEditPage })));
const LeadsPage = lazy(() => import("@/pages/leads").then((m) => ({ default: m.LeadsPage })));
const LeadNewPage = lazy(() => import("@/pages/lead-new").then((m) => ({ default: m.LeadNewPage })));
const LeadDetailPage = lazy(() => import("@/pages/lead").then((m) => ({ default: m.LeadDetailPage })));
const LeadEditPage = lazy(() => import("@/pages/lead-edit").then((m) => ({ default: m.LeadEditPage })));
const AllRecordsPage = lazy(() => import("@/pages/all-records").then((m) => ({ default: m.AllRecordsPage })));
const ListsPage = lazy(() => import("@/pages/lists").then((m) => ({ default: m.ListsPage })));
const TagsPage = lazy(() => import("@/pages/tags").then((m) => ({ default: m.TagsPage })));
const SavedSearchesPage = lazy(() => import("@/pages/saved-searches").then((m) => ({ default: m.SavedSearchesPage })));
const SavedViewsPage = lazy(() => import("@/pages/saved-views").then((m) => ({ default: m.SavedViewsPage })));
const CustomFieldsPage = lazy(() => import("@/pages/custom-fields").then((m) => ({ default: m.CustomFieldsPage })));
const BackupPage = lazy(() => import("@/pages/backup").then((m) => ({ default: m.BackupPage })));
const ImportPage = lazy(() => import("@/pages/import").then((m) => ({ default: m.ImportPage })));
const DuplicatesPage = lazy(() => import("@/pages/duplicates").then((m) => ({ default: m.DuplicatesPage })));
const DataQualityPage = lazy(() => import("@/pages/data-quality").then((m) => ({ default: m.DataQualityPage })));
const AnalyticsPage = lazy(() => import("@/pages/analytics").then((m) => ({ default: m.AnalyticsPage })));
const ActivityPage = lazy(() => import("@/pages/activity").then((m) => ({ default: m.ActivityPage })));
const CampaignsPage = lazy(() => import("@/pages/campaigns").then((m) => ({ default: m.CampaignsPage })));
const SequencesPage = lazy(() => import("@/pages/sequences").then((m) => ({ default: m.SequencesPage })));
const SettingsPage = lazy(() => import("@/pages/settings").then((m) => ({ default: m.SettingsPage })));
const BillingPage = lazy(() => import("@/pages/billing").then((m) => ({ default: m.BillingPage })));
const CrmOverviewPage = lazy(() => import("@/pages/crm-overview").then((m) => ({ default: m.CrmOverviewPage })));
const CrmOpportunitiesPage = lazy(() => import("@/pages/crm-opportunities").then((m) => ({ default: m.CrmOpportunitiesPage })));
const CrmOpportunityDetailPage = lazy(() => import("@/pages/crm-opportunity").then((m) => ({ default: m.CrmOpportunityDetailPage })));
const ActivitiesPage = lazy(() => import("@/pages/activities").then((m) => ({ default: m.ActivitiesPage })));
const CrmCatalogPage = lazy(() => import("@/pages/crm-catalog").then((m) => ({ default: m.CrmCatalogPage })));
const AutomationPage = lazy(() => import("@/pages/automation").then((m) => ({ default: m.AutomationPage })));
const CrmReportsPage = lazy(() => import("@/pages/crm-reports").then((m) => ({ default: m.CrmReportsPage })));
const SegmentsPage = lazy(() => import("@/pages/segments").then((m) => ({ default: m.SegmentsPage })));
const TeamPage = lazy(() => import("@/pages/team").then((m) => ({ default: m.TeamPage })));
const LeadScoringPage = lazy(() => import("@/pages/lead-scoring").then((m) => ({ default: m.LeadScoringPage })));
const AiCrmPage = lazy(() => import("@/pages/ai-crm").then((m) => ({ default: m.AiCrmPage })));
const AssistantPage = lazy(() => import("@/pages/assistant").then((m) => ({ default: m.AssistantPage })));
const AdvancedSearchPage = lazy(() => import("@/pages/search").then((m) => ({ default: m.AdvancedSearchPage })));
const OpportunityImportPage = lazy(() => import("@/pages/opportunity-import").then((m) => ({ default: m.OpportunityImportPage })));
const Layout = lazy(() => import("@/components/layout").then((m) => ({ default: m.Layout })));
// Public marketing pages: readable signed-out, skip the app shell entirely.
const LandingPage = lazy(() => import("@/pages/landing").then((m) => ({ default: m.LandingPage })));
const PrivacyPage = lazy(() => import("@/pages/landing-legal").then((m) => ({ default: m.PrivacyPage })));
const TermsPage = lazy(() => import("@/pages/landing-legal").then((m) => ({ default: m.TermsPage })));

/**
 * Operator-only screen. Hiding the page is convenience, not the control: every
 * admin endpoint checks the role on the server, so typing the URL changes
 * nothing for a non-administrator.
 */
function AdminOnly({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user);
  if (!user?.is_superuser) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

function AuthLoader({ children }: { children:React.ReactNode }) {
  const { user, loading, setUser, setToken, setLoading } = useAuthStore();
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const tryLoad = async () => {
      try {
        const data = await api.get<{ id:number; email:string; username:string; full_name:string | null; is_active:boolean; is_superuser:boolean }>("/auth/me");
        setUser(data);
        setToken("session");
      } catch {
        setUser(null);
        setToken(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    tryLoad();
    return () => { cancelled = true; };
  }, [setUser, setToken, setLoading]);

  useEffect(() => {
    if (!loading) setChecked(true);
  }, [loading, setChecked]);

  if (!checked) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function PublicPage({ fallback, children }: { fallback: React.ReactNode; children: React.ReactNode }) {
  // Landing and legal pages are visible signed-out, so no auth gate — only a
  // Suspense boundary. The `-m-6` inside page components cancels the shell's
  // `p-6` so the hero and footer can render edge-to-edge.
  return <Suspense fallback={fallback}>{children}</Suspense>;
}

function LoadingScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--vbase-bg)]">
      <div className="flex flex-col items-center gap-3 text-[var(--vbase-slate500)]">
        <Loader2 className="h-8 w-8 animate-spin text-[var(--vbase-indigo)]" />
        <span className="text-sm font-medium">Loading V-Base</span>
      </div>
    </div>
  );
}

function AppShell() {
  const location = useLocation();
  const { collapsed } = useSidebarStore();
  // Public surfaces render edge-to-edge: no sidebar, topbar or command palette.
  // "/" (the landing page) is matched exactly so the app keeps its sidebar at
  // every in-app route.
  const isPublicRoute =
    ["/login", "/signup", "/landing", "/privacy", "/terms", "/forgot-password", "/reset-password"].some((p) =>
      location.pathname.startsWith(p)
    ) || location.pathname === "/";

  return (
    <div className="flex h-[100dvh] bg-[var(--vbase-bg)]">
      {!isPublicRoute && <Sidebar />}
      <div
        className={`flex min-w-0 flex-1 flex-col transition-all duration-200 md:ml-[224px] ${
          collapsed ? "md:ml-[68px]" : ""
        }`}
      >
        {!isPublicRoute && <Topbar />}
        {/* Phones reserve room for the bottom tab bar so the last card is
            never hidden behind it. The reserve must hold at every width where
            the bar shows (below md), so the wider padding below only changes
            the sides and the top. */}
        <main className="min-w-0 flex-1 overflow-auto p-3 pb-[calc(4.5rem+env(safe-area-inset-bottom))] sm:px-6 sm:pt-6 md:pb-6">
          <Routes>
            {/* Public: marketing landing + legal pages. */}
            <Route path="/" element={<PublicPage fallback={<LoadingScreen />}><LandingPage /></PublicPage>} />
            <Route path="/landing" element={<PublicPage fallback={<LoadingScreen />}><LandingPage /></PublicPage>} />
            <Route path="/privacy" element={<PublicPage fallback={<LoadingScreen />}><PrivacyPage /></PublicPage>} />
            <Route path="/terms" element={<PublicPage fallback={<LoadingScreen />}><TermsPage /></PublicPage>} />
            <Route
              element={
                <AuthLoader>
                  <Suspense fallback={<LoadingScreen />}>
                    <Layout />
                  </Suspense>
                </AuthLoader>
              }
            >
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/pipeline" element={<PipelinePage />} />
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/leads" element={<LeadsPage />} />
              <Route path="/leads/new" element={<LeadNewPage />} />
              <Route path="/leads/:id" element={<LeadDetailPage />} />
              <Route path="/leads/:id/edit" element={<LeadEditPage />} />
              <Route path="/companies" element={<CompaniesPage />} />
              <Route path="/companies/new" element={<CompanyNewPage />} />
              <Route path="/companies/:id" element={<CompanyDetailPage />} />
              <Route path="/companies/:id/edit" element={<CompanyEditPage />} />
              <Route path="/contacts" element={<ContactsListPage />} />
              <Route path="/contacts/new" element={<ContactNewPage />} />
              <Route path="/contacts/:id" element={<ContactDetailPage />} />
              <Route path="/contacts/:id/edit" element={<ContactEditPage />} />
              <Route path="/all-records" element={<AllRecordsPage />} />
  <Route path="/lists" element={<ListsPage />} />
  <Route path="/tags" element={<TagsPage />} />
  <Route path="/campaigns" element={<CampaignsPage />} />
              <Route path="/saved-searches" element={<SavedSearchesPage />} />
              <Route path="/saved-views" element={<SavedViewsPage />} />
              <Route path="/custom-fields" element={<CustomFieldsPage />} />
              <Route
                path="/backup"
                element={
                  <AdminOnly>
                    <BackupPage />
                  </AdminOnly>
                }
              />
              <Route path="/import" element={<ImportPage />} />
              <Route path="/duplicates" element={<DuplicatesPage />} />
              <Route path="/data-quality" element={<DataQualityPage />} />
              <Route path="/analytics" element={<AnalyticsPage />} />
              <Route path="/sequences" element={<SequencesPage />} />
              <Route path="/activity" element={<ActivityPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/billing" element={<BillingPage />} />
              <Route path="/crm" element={<CrmOverviewPage />} />
              <Route path="/crm/opportunities" element={<CrmOpportunitiesPage />} />
              <Route path="/crm/opportunities/import" element={<OpportunityImportPage />} />
              <Route path="/crm/opportunities/:id" element={<CrmOpportunityDetailPage />} />
              <Route path="/search" element={<AdvancedSearchPage />} />
              <Route path="/crm/products" element={<CrmCatalogPage />} />
              <Route path="/crm/quotes" element={<CrmCatalogPage />} />
              <Route path="/crm/automation" element={<AutomationPage />} />
              <Route path="/crm/reports" element={<CrmReportsPage />} />
              <Route path="/crm/segments" element={<SegmentsPage />} />
              <Route path="/crm/team" element={<TeamPage />} />
                            <Route path="/crm/scoring" element={
                <AdminOnly>
                  <LeadScoringPage />
                </AdminOnly>
              } />
              <Route path="/ai" element={<AiCrmPage />} />
              <Route path="/assistant" element={<AssistantPage />} />

              <Route path="/activities" element={<ActivitiesPage />} />
            </Route>
            <Route
              path="/login"
              element={
                <Suspense fallback={<LoadingScreen />}>
                  <LoginPage />
                </Suspense>
              }
            />
            <Route
              path="/signup"
              element={
                <Suspense fallback={<LoadingScreen />}>
                  <SignupPage />
                </Suspense>
              }
            />
            <Route
              path="/forgot-password"
              element={
                <Suspense fallback={<LoadingScreen />}>
                  <ForgotPasswordPage />
                </Suspense>
              }
            />
            <Route
              path="/reset-password"
              element={
                <Suspense fallback={<LoadingScreen />}>
                  <ResetPasswordPage />
                </Suspense>
              }
            />
          </Routes>
        </main>
      </div>
      {!isPublicRoute && <MobileNav />}
      {!isPublicRoute && <CommandPalette />}
      {!isPublicRoute && <ToastStack />}
      <Toaster />
    </div>
  );
}

export function App() {
  return (
    <HashRouter>
      <ThemeProvider>
        <AppShell />
      </ThemeProvider>
    </HashRouter>
  );
}
