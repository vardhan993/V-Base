import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "@/lib/api";
import type { PublicConfig } from "@/lib/types";
import { BitsLogo } from "@/components/layout";

export function LegalPage() {
  const { doc } = useParams();
  const [config, setConfig] = useState<PublicConfig | null>(null);
  useEffect(() => {
    api.get<{ config: PublicConfig }>("/public/config").then((r) => setConfig(r.config)).catch(() => undefined);
  }, []);
  const legal = config?.legal?.[doc || ""];
  return (
    <div className="min-h-screen bg-white">
      <header className="border-b border-slate-200">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
          <Link to="/"><BitsLogo /></Link>
          <Link to="/" className="text-sm font-semibold text-indigo-700">Back to home</Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        {!config ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : !legal ? (
          <p className="text-sm text-slate-500">This document was not found.</p>
        ) : (
          <article>
            <p className="text-xs font-bold uppercase tracking-widest text-indigo-600">Legal</p>
            <h1 className="mt-2 text-3xl font-black text-slate-900">{legal.title}</h1>
            <p className="mt-2 text-xs text-slate-400">Last updated: {legal.updatedAt || "—"}. Template text — have it reviewed for your jurisdiction before launch.</p>
            <div className="mt-8 whitespace-pre-wrap text-sm leading-relaxed text-slate-600">{legal.body}</div>
          </article>
        )}
        <div className="mt-10 flex flex-wrap gap-3 border-t border-slate-100 pt-6 text-xs text-slate-400">
          <Link to="/legal/privacy" className="hover:text-indigo-700">Privacy</Link>
          <Link to="/legal/terms" className="hover:text-indigo-700">Terms</Link>
          <Link to="/legal/acceptableUse" className="hover:text-indigo-700">Acceptable use</Link>
          <Link to="/legal/refund" className="hover:text-indigo-700">Refund</Link>
          <Link to="/legal/dataHandling" className="hover:text-indigo-700">Data handling</Link>
        </div>
      </main>
    </div>
  );
}
