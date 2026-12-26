import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Bell,
  Building2,
  Check,
  ChevronDown,
  Clock,
  CreditCard,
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
  Search,
  Settings,
  Shield,
  Sparkles,
  Target,
  TrendingUp,
  Unlock,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { cn, formatDate, planLabel, ROLE_LABELS } from "@/lib/utils";
import { Badge, buttonClasses } from "./ui";
import { CommandPalette } from "./command-palette";
import { toast } from "@/lib/toast";

interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
  end?: boolean;
}

const MAIN_NAV: NavItem[] = [
  { to: "/app", label: "Dashboard", icon: <LayoutDashboard className="h-4 w-4" />, end: true },
  { to: "/app/prospects", label: "Discover", icon: <Search className="h-4 w-4" /> },
  { to: "/app/unlocked", label: "Unlocked", icon: <Unlock className="h-4 w-4" /> },
];

const CRM_NAV: NavItem[] = [
  { to: "/app/contacts", label: "Contacts", icon: <Users className="h-4 w-4" /> },
  { to: "/app/companies", label: "Companies", icon: <Building2 className="h-4 w-4" /> },
  { to: "/app/leads", label: "Leads", icon: <Target className="h-4 w-4" /> },
  { to: "/app/opportunities", label: "Deals", icon: <Target className="h-4 w-4" /> },
  { to: "/app/pipeline", label: "Pipeline", icon: <Kanban className="h-4 w-4" /> },
  { to: "/app/tasks", label: "Tasks", icon: <ListChecks className="h-4 w-4" /> },
  { to: "/app/activities", label: "Activities", icon: <Clock className="h-4 w-4" /> },
  { to: "/app/crm-tools", label: "CRM tools", icon: <TrendingUp className="h-4 w-4" /> },
  { to: "/app/search", label: "Advanced search", icon: <Search className="h-4 w-4" /> },
  { to: "/app/products", label: "Products", icon: <Package className="h-4 w-4" /> },
  { to: "/app/quotes", label: "Quotes", icon: <FileText className="h-4 w-4" /> },
  { to: "/app/campaigns", label: "Campaigns", icon: <Megaphone className="h-4 w-4" /> },
  { to: "/app/sequences", label: "Sequences", icon: <Mail className="h-4 w-4" /> },
];

const WORKSPACE_NAV: NavItem[] = [
  { to: "/app/credits", label: "Credits & plans", icon: <Wallet className="h-4 w-4" /> },
  { to: "/app/team", label: "Team", icon: <UserPlus className="h-4 w-4" /> },
  { to: "/app/support", label: "Support", icon: <LifeBuoy className="h-4 w-4" /> },
  { to: "/app/settings", label: "Settings", icon: <Settings className="h-4 w-4" /> },
];

function BitsLogo() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-sm font-black text-white">V</span>
      <div className="leading-none">
        <span className="text-base font-black tracking-tight text-slate-900">
          V-Base<span className="text-indigo-600">.</span>
        </span>
        <span className="block text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-400">Discover. Unlock. Convert.</span>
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
        className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        aria-label="Notifications"
      >
        <Bell className="h-4 w-4" />
        {unread > 0 && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-500" />}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-40 mt-2 w-80 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
            <p className="px-2 py-1 text-xs font-bold uppercase tracking-wide text-slate-400">Notifications</p>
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
                  className={cn("block w-full rounded-lg px-2 py-2 text-left hover:bg-slate-50", !n.read && "bg-indigo-50/50")}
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

export function AppLayout() {
  const { me, logout, refreshMe } = useAuth();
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
              "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
              isActive ? "bg-indigo-50 text-indigo-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            )
          }
        >
          {item.icon}
          {item.label}
        </NavLink>
      ))}
    </div>
  );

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
      <div className="mx-4 mb-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
        <p className="truncate text-sm font-semibold text-slate-900">{me.org.name}</p>
        <div className="mt-1 flex items-center gap-2">
          <Badge tone="indigo">{planLabel(me.org.planId)}</Badge>
          <span className="text-[11px] text-slate-500">{ROLE_LABELS[role]}</span>
        </div>
      </div>
      <nav className="flex-1 overflow-y-auto px-3 pb-6">
        {renderNav(MAIN_NAV)}
        {me.platform.modules.crm !== false && renderNav(CRM_NAV, "CRM")}
        {renderNav(WORKSPACE_NAV, "Workspace")}
        {me.isPlatformAdmin && renderNav([
          { to: "/admin", label: "Super Admin", icon: <Shield className="h-4 w-4" />, end: true },
          { to: "/admin/referrals", label: "Referral center", icon: <Users className="h-4 w-4" /> },
        ], "Platform")}
      </nav>
      <div className="border-t border-slate-200 p-4">
        <div className={cn("rounded-xl p-3", lowBalance ? "bg-amber-50" : "bg-indigo-50/70")}>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Credits</span>
            {unlimitedCredits ? <Badge tone="indigo">Owner</Badge> : lowBalance && <Badge tone="amber">Low</Badge>}
          </div>
          <p className="mt-1 text-xl font-black text-slate-900">{unlimitedCredits ? "Unlimited" : balance.toLocaleString()}</p>
          <NavLink to="/app/credits" className={buttonClasses("primary", "sm", "mt-2 w-full")}>
            <CreditCard className="h-3.5 w-3.5" /> {unlimitedCredits ? "View plans" : "Add credits"}
          </NavLink>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-slate-200 bg-white lg:block">{sidebar}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-white shadow-2xl">{sidebar}</aside>
        </div>
      )}
      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur sm:px-6">
          <div className="flex flex-1 items-center gap-3">
            <button className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
              <Menu className="h-5 w-5" />
            </button>
            <button
              onClick={() => setPaletteOpen(true)}
              className="flex max-w-md flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-400 hover:border-indigo-300 hover:bg-white"
            >
              <Search className="h-4 w-4" />
              <span className="hidden sm:inline">Search prospects, contacts, pages…</span>
              <span className="sm:hidden">Search…</span>
              <kbd className="ml-auto hidden rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-400 md:inline">Ctrl K</kbd>
            </button>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-3">
            <NavLink to="/app/credits" className="hidden items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:border-indigo-300 sm:flex">
              <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
              {unlimitedCredits ? "Unlimited credits" : `${balance.toLocaleString()} credits`}
            </NavLink>
            <NotificationsBell />
            <div className="relative">
              <button onClick={() => setUserMenu((o) => !o)} className="flex items-center gap-2 rounded-lg p-1.5 hover:bg-slate-100" aria-label="Account menu">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100 text-xs font-bold text-indigo-700">
                  {(me.user.name || me.user.email || "U").slice(0, 1).toUpperCase()}
                </span>
                <ChevronDown className="hidden h-3.5 w-3.5 text-slate-400 sm:block" />
              </button>
              {userMenu && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setUserMenu(false)} />
                  <div className="absolute right-0 z-40 mt-2 w-64 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
                    <div className="border-b border-slate-100 px-3 py-2">
                      <p className="truncate text-sm font-semibold text-slate-900">{me.user.name}</p>
                      <p className="truncate text-xs text-slate-500">{me.user.email}</p>
                      {me.isPlatformOwner && <Badge tone="indigo" className="mt-1">Platform owner</Badge>}
                      {!me.user.emailVerified && <Badge tone="amber" className="mt-1">Email not verified</Badge>}
                    </div>
                    {me.partner && (
                      <NavLink to="/partner" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-indigo-700 hover:bg-indigo-50" onClick={() => setUserMenu(false)}>
                        <Users className="h-4 w-4" /> Partner dashboard
                      </NavLink>
                    )}
                    <button
                      onClick={async () => {
                        setUserMenu(false);
                        await refreshMe();
                        toast("Profile refreshed", "success");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
                    >
                      <Check className="h-4 w-4" /> Refresh access
                    </button>
                    <button
                      onClick={async () => {
                        await logout();
                        navigate("/");
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-red-50"
                    >
                      <LogOut className="h-4 w-4" /> Sign out
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>
        {me.member?.supportAccess && (
          <div className="flex items-center justify-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-800 sm:px-6">
            <span>Support access active for {me.org.name}. Every action is recorded in the workspace audit log.</span>
            <button
              className="rounded-md border border-amber-300 px-2 py-0.5 text-[11px] hover:bg-amber-100"
              onClick={async () => {
                sessionStorage.removeItem("vbase:support-org");
                await refreshMe();
                navigate("/admin");
              }}
            >
              Exit support access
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
            <p>Low credit balance ({balance}). Unlocking a prospect costs {me.platform.unlockCost} credits.</p>
            <NavLink to="/app/credits" className="font-semibold underline">
              View plans
            </NavLink>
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
