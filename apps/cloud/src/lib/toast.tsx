import { useEffect, useState } from "react";
import { CheckCircle2, Info, TriangleAlert, X } from "lucide-react";
import { cn } from "./utils";

type ToastKind = "success" | "error" | "info";
interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

const EVENT = "vbase:toast";
let counter = 0;

export function toast(message: string, kind: ToastKind = "info"): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { id: ++counter, kind, message } }));
}

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    const handler = (e: Event) => {
      const item = (e as CustomEvent<ToastItem>).detail;
      setItems((prev) => [...prev.slice(-3), item]);
      window.setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== item.id)), 4500);
    };
    window.addEventListener(EVENT, handler);
    return () => window.removeEventListener(EVENT, handler);
  }, []);
  if (items.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2">
      {items.map((t) => (
        <div
          key={t.id}
          className={cn(
            "pointer-events-auto flex items-start gap-2 rounded-xl border bg-white p-3 text-sm shadow-lg",
            t.kind === "success" && "border-emerald-200",
            t.kind === "error" && "border-red-200",
            t.kind === "info" && "border-slate-200"
          )}
          role="status"
        >
          {t.kind === "success" && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />}
          {t.kind === "error" && <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />}
          {t.kind === "info" && <Info className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />}
          <span className="flex-1 text-slate-700">{t.message}</span>
          <button onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))} className="text-slate-400 hover:text-slate-600" aria-label="Dismiss">
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
