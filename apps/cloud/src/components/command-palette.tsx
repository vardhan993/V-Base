import { useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Building2, Clock, CreditCard, LifeBuoy, Search, Settings, Users, Wallet } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

interface Suggestion {
  id: string;
  label: string;
  company?: string;
}

interface PaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CommandPalette({ open, onOpenChange }: PaletteProps) {
  const navigate = useNavigate();
  const { me } = useAuth();
  const canViewCredits = me?.role === "owner" || me?.role === "admin" || me?.role === "manager";
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands = useMemo(() => {
    const base = [
      { label: "Dashboard", to: "/app", icon: <Clock className="h-4 w-4" /> },
      { label: "Discover prospects", to: "/app/prospects", icon: <Search className="h-4 w-4" /> },
      { label: "Unlocked prospects", to: "/app/unlocked", icon: <Users className="h-4 w-4" /> },
      { label: "Contacts", to: "/app/contacts", icon: <Users className="h-4 w-4" /> },
      { label: "Companies", to: "/app/companies", icon: <Building2 className="h-4 w-4" /> },
      { label: "Leads", to: "/app/leads", icon: <ArrowRight className="h-4 w-4" /> },
      { label: "Pipeline", to: "/app/pipeline", icon: <ArrowRight className="h-4 w-4" /> },
      { label: "Tasks", to: "/app/tasks", icon: <Clock className="h-4 w-4" /> },
      ...(canViewCredits ? [
        { label: "Credits wallet", to: "/app/credits", icon: <Wallet className="h-4 w-4" /> },
        { label: "Plans and pricing", to: "/app/credits?tab=packages", icon: <CreditCard className="h-4 w-4" /> },
      ] : []),
      { label: "Support", to: "/app/support", icon: <LifeBuoy className="h-4 w-4" /> },
      { label: "Settings", to: "/app/settings", icon: <Settings className="h-4 w-4" /> },
    ];
    if (me?.isPlatformAdmin) base.push({ label: "Super Admin center", to: "/admin", icon: <Settings className="h-4 w-4" /> });
    return base.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()));
  }, [query, me?.isPlatformAdmin, canViewCredits]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSuggestions([]);
    setActive(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open || query.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .get<{ suggestions: Suggestion[] }>(`/prospects/suggest?q=${encodeURIComponent(query.trim())}`, controller.signal)
        .then((res) => setSuggestions(res.suggestions || []))
        .catch(() => undefined);
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, open]);

  const go = (to: string) => {
    onOpenChange(false);
    navigate(to);
  };

  const submitSearch = () => {
    const q = query.trim();
    if (!q) return;
    go(`/app/prospects?q=${encodeURIComponent(q)}`);
  };

  const flat: Array<{ key: string; label: string; sub?: string; onSelect: () => void; icon?: React.ReactNode }> = [
    ...commands.map((c) => ({ key: `cmd-${c.to}-${c.label}`, label: c.label, onSelect: () => go(c.to), icon: c.icon })),
    ...suggestions.map((s) => ({
      key: `sug-${s.id}`,
      label: s.label,
      sub: "Masked prospect",
      icon: <Search className="h-4 w-4" />,
      onSelect: () => go(`/app/prospects?open=${encodeURIComponent(s.id)}`),
    })),
  ];
  if (query.trim()) {
    flat.unshift({ key: "search-all", label: `Search prospects for “${query.trim()}”`, icon: <ArrowRight className="h-4 w-4" />, onSelect: submitSearch });
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-[12vh] z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl focus:outline-none">
          <Dialog.Title className="sr-only">Quick search and commands</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-slate-100 px-4">
            <Search className="h-4 w-4 text-slate-400" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive((a) => Math.min(flat.length - 1, a + 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((a) => Math.max(0, a - 1));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  (flat[active] || flat[0])?.onSelect();
                }
              }}
              placeholder="Search prospects, contacts, pages…"
              className="w-full bg-transparent py-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
            />
            <kbd className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">ESC</kbd>
          </div>
          <div className="max-h-[50vh] overflow-y-auto p-2">
            {flat.length === 0 && <p className="px-3 py-6 text-center text-sm text-slate-400">No matches. Press Enter to search prospects.</p>}
            {flat.map((item, i) => (
              <button
                key={item.key}
                onMouseEnter={() => setActive(i)}
                onClick={item.onSelect}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm",
                  i === active ? "bg-indigo-50 text-indigo-800" : "text-slate-700 hover:bg-slate-50"
                )}
              >
                <span className="text-slate-400">{item.icon}</span>
                <span className="flex-1 truncate">{item.label}</span>
                {item.sub && <span className="text-[10px] uppercase tracking-wide text-slate-400">{item.sub}</span>}
              </button>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
