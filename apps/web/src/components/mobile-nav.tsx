import { Link, useLocation } from "react-router-dom";
import { useSidebarStore } from "@/lib/store";
import { IconSparkles, IconUsers, IconFileSpreadsheet } from "@/lib/icons";

/**
 * Bottom tab bar for phones.
 *
 * V-Base is used on a phone first, and reaching the main screens from the
 * off-canvas drawer took two taps. The tabs keep the four daily screens one
 * tap away; everything else stays in the drawer behind "More".
 */
const LEFT_TABS = [
  { to: "/ai", label: "AI CRM", icon: IconSparkles },
  { to: "/leads", label: "Leads", icon: IconSparkles },
];

const RIGHT_TABS = [
  { to: "/contacts", label: "Contacts", icon: IconUsers },
  { to: "/import", label: "Import", icon: IconFileSpreadsheet },
];

export function MobileNav() {
  const location = useLocation();
  const setMobileOpen = useSidebarStore((s) => s.setMobileOpen);

  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--vbase-border)] bg-[var(--vbase-bg)]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      <div className="mx-auto flex max-w-md items-stretch justify-between px-1">
        {LEFT_TABS.map((tab) => (
          <TabLink key={tab.to} {...tab} active={isActive(location.pathname, tab.to)} />
        ))}
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          aria-label="More screens"
          className="flex flex-1 flex-col items-center gap-0.5 px-1 py-2 text-[10px] font-medium text-[var(--vbase-slate500)] active:bg-[var(--vbase-muted-bg)]"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4 6h16M4 12h16M4 18h16" />
          </svg>
          <span>More</span>
        </button>
        {RIGHT_TABS.map((tab) => (
          <TabLink key={tab.to} {...tab} active={isActive(location.pathname, tab.to)} />
        ))}
      </div>
    </nav>
  );
}

function isActive(pathname: string, to: string) {
  return pathname === to || pathname.startsWith(`${to}/`);
}

function TabLink({
  to,
  label,
  icon: Icon,
  active,
}: {
  to: string;
  label: string;
  icon: any;
  active: boolean;
}) {
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={`flex flex-1 flex-col items-center gap-0.5 px-1 py-2 text-[10px] font-medium active:bg-[var(--vbase-muted-bg)] ${
        active ? "text-[var(--vbase-indigo)]" : "text-[var(--vbase-slate500)]"
      }`}
    >
      <Icon className="h-[22px] w-[22px]" />
      <span>{label}</span>
    </Link>
  );
}
