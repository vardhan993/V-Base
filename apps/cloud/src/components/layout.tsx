import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Bell,
  Bot,
  Building2,
  Check,
  ChevronDown,
  Clock,
  CreditCard,
  Database,
  FileText,
  Kanban,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  LogOut,
  Mail,
  Megaphone,
  Menu,
  Package,
  Plug,
  Search,
  Settings,
  Shield,
  Sparkles,
  Target,
  TrendingUp,
  Unlock,
  Upload,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { useI18n, type I18nKey } from "@/lib/i18n";
import { cn, formatDate, planLabel, ROLE_LABELS } from "@/lib/utils";
import { Badge, CurrencySwitcher, LanguageSwitcher, ThemeToggle, buttonClasses } from "./ui";
import { CommandPalette } from "./command-palette";
import { toast } from "@/lib/toast";

interface NavItem {
  to: string;
  labelKey: I18nKey;
  icon: React.ReactNode;
  end?: boolean;
}

const MAIN_NAV: NavItem[] = [
  { to: "/app", labelKey: "nav.dashboard", icon: <LayoutDashboard className="h-4 w-4" />, end: true },
  { to: "/app/prospects", labelKey: "nav.discover", icon: <Search className="h-4 w-4" /> },
  { to: "/app/unlocked", labelKey: "nav.unlocked", icon: <Unlock className="h-4 w-4" /> },
  { to: "/app/ai-agent", labelKey: "nav.aiAgent", icon: <Bot className="h-4 w-4" /> },
];

const CRM_NAV: NavItem[] = [
  { to: "/app/contacts", labelKey: "nav.contacts", icon: <Users className="h-4 w-4" /> },
  { to: "/app/companies", labelKey: "nav.companies", icon: <Building2 className="h-4 w-4" /> },
  { to: "/app/leads", labelKey: "nav.leads", icon: <Target className="h-4 w-4" /> },
  { to: "/app/opportunities", labelKey: "nav.deals", icon: <Target className="h-4 w-4" /> },
  { to: "/app/pipeline", labelKey: "nav.pipeline", icon: <Kanban className="h-4 w-4" /> },
  { to: "/app/tasks", labelKey: "nav.tasks", icon: <ListChecks className="h-4 w-4" /> },
  { to: "/app/activities", labelKey: "nav.activities", icon: <Clock className="h-4 w-4" /> },
  { to: "/app/enrich", labelKey: "nav.enrich", icon: <Database className="h-4 w-4" /> },
  { to: "/app/import", labelKey: "nav.import", icon: <Upload className="h-4 w-4" /> },
  { to: "/app/crm-tools", labelKey: "nav.crmTools", icon: <TrendingUp className="h-4 w-4" /> },
  { to: "/app/search", labelKey: "nav.advancedSearch", icon: <Search className="h-4 w-4" /> },
  { to: "/app/products", labelKey: "nav.products", icon: <Package className="h-4 w-4" /> },
  { to: "/app/quotes", labelKey: "nav.quotes", icon: <FileText className="h-4 w-4" /> },
  { to: "/app/campaigns", labelKey: "nav.campaigns", icon: <Megaphone className="h-4 w-4" /> },
  { to: "/app/sequences", labelKey: "nav.sequences", icon: <Mail className="h-4 w-4" /> },
];

const WORKSPACE_NAV: NavItem[] = [
  { to: "/app/credits", labelKey: "nav.credits", icon: <Wallet className="h-4 w-4" /> },
  { to: "/app/integrations", labelKey: "nav.integrations", icon: <Plug className="h-4 w-4" /> },
  { to: "/app/team", labelKey: "nav.team", icon: <UserPlus className="h-4 w-4" /> },
  { to: "/app/support", labelKey: "nav.support", icon: <LifeBuoy className="h-4 w-4" /> },
  { to: "/app/settings", labelKey: "nav.settings", icon: <Settings className="h-4 w-4" /> },
];

function BitsLogo() {
  return (
    <div className="flex shrink-0 items-center gap-2.5">
      <span className="relative flex h-9 w-9 items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-blue-500 via-sky-400 to-violet-500 text-sm font-black text-white shadow-[0_0_24px_-4px_rgba(56,189,248,0.8)]">
        V
        <span className="absolute inset-0 bg-gradient-to-tr from-transparent via-white/25 to-transparent" aria-hidden />
      </span>
      <div className="leading-none">
        <span className="whitespace-nowrap text-base font-black tracking-tight text-slate-900">
          V-Base<span className="ai-gradient-text">.</span>
        </span>
        <span className="hidden text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-400 sm:block">Discover. Unlock. Convert.</span>
      </div>
    </div>
  );
}

function NotificationsBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const load = () => {
    api
      .get<{ notifications: Array<Record<string, unknown>> }>("/notifications")
      .then((r) => setItems(r.notifications || []))
      .catch(() => undefined);
  };
  const unread = items.filter((n) => !n.read).length;
  useEffect(() => {
    load();
  }, []);
  return (
    <div className="relative">
      <button
        onClick={() => {
          setOpen((o) => !o);
          if (!open) load();
        }}
        className="relative rounded-xl border border-transparent p-2 text-slate-500 transition-colors hover:border-slate-200 hover:text-indigo-500"
        aria-label="Notifications"
      >
        <Bell className="h-4 w-4" />
        {unread > 0 && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-500 ring-2 ring-slate-50" />}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="glass-panel absolute right-0 z-40 mt-2 w-80 rounded-2xl p-2 shadow-2xl">
            <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Notifications</p>
            <div className="max-h-80 overflow-y-auto">
              {items.length === 0 && <p className="px-2 py-4 text-sm text-slate-400">No notifications yet.</p>}
              {items.map((n) => (
                <button
                  key={String(n.id)}
                  onClick={async () => {
                    if (!n.read) {
                      await api.post(`/notifications/${String(n.id)}/read`).catch(() => undefined);
                      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
                    }
                    if (n.link) window.location.assign(String(n.link));
                    setOpen(false);
                  }}
                  className={cn("block w-full rounded-xl px-2 py-2 text-left hover:bg-slate-100/70", !n.read && "bg-indigo-50/60")}
                >
                  <p className="text-sm font-semibold text-slate-800">{String(n.title || "")}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{String(n.body || "")}</p>
                  <p className="mt-1 text-[10px] text-slate-400">{formatDate(n.createdAt, true)}</p>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// Super Admin account switcher: switches between platform overview and any
// organisation. Every switch is audited on the server.
function SuperAdminSwitcher() {
  const { me, refreshMe } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [orgs, setOrgs] = useState<Array<{ id: string; name: string; planId?: string; status?: string }>>([]);
  const activeOrgId = (() => {
    try {
      return sessionStorage.getItem("vbase:support-org") || "";
    } catch {
      return "";
    }
  })();

  useEffect(() => {
    if (!open) return;
    api
      .get<{ orgs: Array<{ id: string; name: string; planId?: string; status?: string }> }>("/admin/orgs")
      .then((r) => setOrgs(r.orgs || []))
      .catch(() => undefined);
  }, [open]);

  if (!me?.isPlatformOwner) return null;

  const switchTo = async (orgId: string | null) => {
    try {
      await api.post("/admin/view-as", { orgId });
      if (orgId) sessionStorage.setItem("vbase:support-org", orgId);
      else sessionStorage.removeItem("vbase:support-org");
      setOpen(false);
      await refreshMe();
      toast(orgId ? `Viewing as ${orgs.find((o) => o.id === orgId)?.name || "organisation"}. Every action is audited.` : "Returned to Super Admin overview.", "success");
      navigate(orgId ? "/app" : "/admin");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not switch account.", "error");
    }
  };

  const activeName = activeOrgId ? orgs.find((o) => o.id === activeOrgId)?.name : "";

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 rounded-xl border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-xs font-bold text-violet-700 transition-colors hover:border-violet-400"
        aria-label="Super Admin account switcher"
      >
        <Shield className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">{activeOrgId ? "Viewing org" : "Super Admin"}</span>
        <ChevronDown className="h-3 w-3" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="glass-panel absolute right-0 z-40 mt-2 max-h-[70vh] w-80 overflow-y-auto rounded-2xl p-2 shadow-2xl">
            <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Super Admin account switcher</p>
            <button
              onClick={() => void switchTo(null)}
              className={cn(
                "flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-sm hover:bg-slate-100/70",
                !activeOrgId && "bg-indigo-50 text-indigo-700"
              )}
            >
              <LayoutDashboard className="h-4 w-4" />
              <span className="flex-1 font-semibold">Platform overview</span>
              {!activeOrgId && <Badge tone="indigo">Active</Badge>}
            </button>
            <p className="mt-2 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Organisations ({orgs.length})</p>
            {orgs.length === 0 && <p className="px-2 py-3 text-xs text-slate-400">No organisations loaded.</p>}
            {orgs.map((o) => (
              <button
                key={o.id}
                onClick={() => void switchTo(o.id)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-sm hover:bg-slate-100/70",
                  activeOrgId === o.id && "bg-indigo-50 text-indigo-700"
                )}
              >
                <Building2 className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{o.name}</span>
                  <span className="block text-[10px] text-slate-400">{planLabel(o.planId || "")} · {o.status || "active"}</span>
                </span>
                {activeOrgId === o.id && <Badge tone="indigo">Viewing</Badge>}
              </button>
            ))}
            {activeOrgId && (
              <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1.5 text-[10px] text-amber-700">
                Active view: {activeName || activeOrgId}. Switch back to platform overview to leave the organisation.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function AppLayout() {
  const { me, logout, refreshMe } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [userMenu, setUserMenu] = useState(false);
  const [dismissedAnnouncement, setDismissedAnnouncement] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
    setUserMenu(false);
  }, [location.pathname]);

  if (!me?.org) return <Outlet />;
  const balance = me.wallet?.balance ?? me.org.creditBalance ?? 0;
  const role = me.role || "viewer";
  const unlimitedCredits = Boolean(me.unlimitedCredits);
  const lowBalance = !unlimitedCredits && balance < Math.max(10, (me.platform.unlockCost || 5) * 3);
  const activeAnnouncement = me.platform.announcements.find((a) => a.active && a.id !== dismissedAnnouncement);
  const isViewingAsOwner = Boolean(me.isPlatformOwner && me.member?.supportAccess);
  const canViewCredits = role === "owner" || role === "admin" || role === "manager";

  const renderNav = (items: NavItem[], title?: string) => (
    <div className="space-y-0.5">
      {title && <p className="px-3 pb-1.5 pt-4 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">{title}</p>}
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          className={({ isActive }) =>
            cn(
              "group flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-all",
              isActive
                ? "bg-indigo-50 text-indigo-700 shadow-[inset_2px_0_0_0_#38bdf8]"
                : "text-slate-500 hover:bg-slate-100/70 hover:text-slate-900"
            )
          }
        >
          <span className="transition-colors group-hover:text-indigo-500">{item.icon}</span>
          {t(item.labelKey)}
        </NavLink>
      ))}
    </div>
  );

  const exitViewAs = async () => {
    try {
      await api.post("/admin/view-as", { orgId: null });
    } catch {
      // best effort audit; still clear the client context
    }
    sessionStorage.removeItem("vbase:support-org");
    await refreshMe();
    navigate("/admin");
  };

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center justify-between px-5">
        <NavLink to="/app" aria-label="V-Base dashboard">
          <BitsLogo />
        </NavLink>
        <button className="rounded-lg p-1 text-slate-400 lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Close menu">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="mx-4 mb-2 rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
        <p className="truncate text-sm font-semibold text-slate-900">{me.org.name}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <Badge tone="indigo">{planLabel(me.org.planId)}</Badge>
          <span className="text-[11px] text-slate-500">{ROLE_LABELS[role]}</span>
          {isViewingAsOwner && <Badge tone="amber">Super Admin view</Badge>}
        </div>
      </div>
      <nav className="flex-1 overflow-y-auto px-3 pb-6">
        {renderNav(MAIN_NAV)}
        {me.platform.modules.crm !== false && renderNav(CRM_NAV.filter((i) => i.to !== "/app/enrich" || role !== "viewer"), t("nav.crm"))}
        {renderNav(WORKSPACE_NAV.filter((i) => (i.to !== "/app/integrations" || role === "owner" || role === "admin") && (i.to !== "/app/credits" || canViewCredits)), t("nav.workspace"))}
        {me.isPlatformAdmin &&
          renderNav(
            [
              { to: "/admin", labelKey: "nav.superAdmin", icon: <Shield className="h-4 w-4" />, end: true },
              { to: "/admin/referrals", labelKey: "nav.referralCenter", icon: <Users className="h-4 w-4" /> },
            ],
            t("nav.platform")
          )}
      </nav>
      <div className="border-t border-slate-200 p-4">
        <div className={cn("rounded-2xl p-3", lowBalance ? "bg-amber-50" : "ai-pill")}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Credits</span>
            {unlimitedCredits ? <Badge tone="indigo">Owner</Badge> : lowBalance && <Badge tone="amber">Low</Badge>}
          </div>
          <p className="mt-1 text-xl font-black text-slate-900">{unlimitedCredits ? "Unlimited" : balance.toLocaleString()}</p>
          {canViewCredits ? (
            <NavLink to="/app/credits" className={buttonClasses("primary", "sm", "mt-2 w-full")}>
              <CreditCard className="h-3.5 w-3.5" /> {unlimitedCredits ? t("common.viewPlans") : t("common.addCredits")}
            </NavLink>
          ) : (
            <p className="mt-2 text-xs text-slate-500">Credits are managed by your workspace admin.</p>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-slate-200 bg-white/70 backdrop-blur-xl lg:block">{sidebar}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-slate-200 bg-white shadow-2xl">{sidebar}</aside>
        </div>
      )}
      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white/70 px-4 backdrop-blur-xl sm:px-6">
          <div className="flex flex-1 items-center gap-3">
            <button className="rounded-xl p-2 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
              <Menu className="h-5 w-5" />
            </button>
            <button
              onClick={() => setPaletteOpen(true)}
              className="flex max-w-md flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-sm text-slate-400 transition-colors hover:border-indigo-400 hover:bg-white"
            >
              <Search className="h-4 w-4" />
              <span className="hidden sm:inline">{t("common.search")}</span>
              <span className="sm:hidden">Search…</span>
              <kbd className="ml-auto hidden rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-400 md:inline">Ctrl K</kbd>
            </button>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2.5">
            <SuperAdminSwitcher />
            {canViewCredits && (
              <NavLink
                to="/app/credits"
                className="hidden items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 transition-colors hover:border-indigo-400 sm:flex"
              >
                <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                {unlimitedCredits ? "Unlimited credits" : `${balance.toLocaleString()} credits`}
              </NavLink>
            )}
            <CurrencySwitcher className="hidden lg:block" />
            <LanguageSwitcher className="hidden md:block" />
            <ThemeToggle className="inline-flex" />
            <NotificationsBell />
            <div className="relative">
              <button onClick={() => setUserMenu((o) => !o)} className="flex items-center gap-2 rounded-xl p-1.5 hover:bg-slate-100" aria-label="Account menu">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-violet-500 text-xs font-bold text-white">
                  {(me.user.name || me.user.email || "U").slice(0, 1).toUpperCase()}
                </span>
                <ChevronDown className="hidden h-3.5 w-3.5 text-slate-400 sm:block" />
              </button>
              {userMenu && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setUserMenu(false)} />
                  <div className="glass-panel absolute right-0 z-40 mt-2 w-64 rounded-2xl p-2 shadow-2xl">
                    <div className="border-b border-slate-200 px-3 py-2">
                      <p className="truncate text-sm font-semibold text-slate-900">{me.user.name}</p>
                      <p className="truncate text-xs text-slate-500">{me.user.email}</p>
                      {me.isPlatformOwner && <Badge tone="indigo" className="mt-1">Super Admin · Platform owner</Badge>}
                      {!me.isPlatformOwner && me.isPlatformAdmin && <Badge tone="indigo" className="mt-1">Platform admin</Badge>}
                      {!me.user.emailVerified && <Badge tone="amber" className="mt-1">Email not verified</Badge>}
                    </div>
                    <div className="space-y-2 px-3 py-2 md:hidden">
                      <LanguageSwitcher className="w-full" />
                    </div>
                    <div className="space-y-2 px-3 py-2 lg:hidden">
                      <CurrencySwitcher className="w-full" />
                    </div>
                    <div className="flex items-center justify-between gap-2 px-3 py-2 md:hidden">
                      <span className="text-xs font-semibold text-slate-500">Theme</span>
                      <ThemeToggle />
                    </div>
                    {me.partner && (
                      <NavLink to="/partner" className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-indigo-700 hover:bg-indigo-50" onClick={() => setUserMenu(false)}>
                        <Users className="h-4 w-4" /> {t("nav.partnerDashboard")}
                      </NavLink>
                    )}
                    <button
                      onClick={async () => {
                        setUserMenu(false);
                        await refreshMe();
                        toast("Profile refreshed", "success");
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-slate-700 hover:bg-slate-100/70"
                    >
                      <Check className="h-4 w-4" /> {t("common.refresh")}
                    </button>
                    <button
                      onClick={async () => {
                        sessionStorage.removeItem("vbase:support-org");
                        await logout();
                        navigate("/");
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-red-600 hover:bg-red-50"
                    >
                      <LogOut className="h-4 w-4" /> {t("common.signOut")}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>
        {me.member?.supportAccess && (
          <div className="flex flex-wrap items-center justify-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-800 sm:px-6">
            <span>
              {isViewingAsOwner ? "Super Admin view" : "Support access"} active for {me.org.name}. Every action is recorded in the workspace audit log.
            </span>
            <button className="rounded-lg border border-amber-300 px-2.5 py-1 text-[11px] font-semibold hover:bg-amber-100" onClick={() => void exitViewAs()}>
              Return to Super Admin
            </button>
          </div>
        )}
        {activeAnnouncement && (
          <div className="flex items-start justify-between gap-3 border-b border-indigo-200 bg-indigo-50 px-4 py-2 text-sm text-indigo-900 sm:px-6">
            <p>
              <span className="font-semibold">{activeAnnouncement.title}:</span> {activeAnnouncement.body}
            </p>
            <button onClick={() => setDismissedAnnouncement(activeAnnouncement.id)} aria-label="Dismiss announcement" className="text-indigo-500 hover:text-indigo-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {lowBalance && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 sm:px-6">
            <p>Low credit balance ({balance}). Unlocking a prospect costs from {me.platform.fieldPrices?.fullName ?? me.platform.unlockCost} credits per field.</p>
            {canViewCredits && (
              <NavLink to="/app/credits" className="font-semibold underline">
                {t("common.viewPlans")}
              </NavLink>
            )}
          </div>
        )}
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:py-8">
          <Outlet />
        </main>
      </div>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}

export { BitsLogo };
