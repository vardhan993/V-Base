import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "@/lib/api";
import type { PublicConfig } from "@/lib/types";
import { BitsLogo } from "@/components/layout";

function personalizeLegalBody(body: string, contactEmail: string): string {
  let text = String(body || "");
  if (!contactEmail) return text;
  text = text.replaceAll("the support email shown in the application or your workspace Support page", contactEmail);
  text = text.replaceAll("through the support email shown in the application", `by email at ${contactEmail}`);
  text = text.replaceAll("using the support email shown in the application", `by email at ${contactEmail}`);
  text = text.replaceAll("the support email shown in the application", contactEmail);
  return text;
}

export function LegalPage() {
  const { doc } = useParams();
  const [config, setConfig] = useState<PublicConfig | null>(null);
  useEffect(() => {
    api.get<{ config: PublicConfig }>("/public/config").then((r) => setConfig(r.config)).catch(() => undefined);
  }, []);
  const legal = config?.legal?.[doc || ""];
  const entity = config?.legalEntity;
  const contactEmail = String(entity?.contactEmail || config?.supportEmail || "").trim();
  const entityName = String(entity?.entityName || config?.companyName || "").trim();
  const entityLines = [
    [entityName, entity?.entityType ? `(${entity.entityType})` : ""].filter(Boolean).join(" "),
    entity?.registrationNumber ? `Registration number: ${entity.registrationNumber}` : "",
    entity?.address ? String(entity.address).trim() : "",
    entity?.jurisdiction ? `Governing law / jurisdiction: ${entity.jurisdiction}` : "",
  ].filter(Boolean);
  const body = legal ? personalizeLegalBody(legal.body, contactEmail) : "";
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
            <p className="mt-2 text-xs text-slate-400">
              Last updated: {legal.updatedAt || "—"}
              {contactEmail ? <> · Legal contact: <a className="font-semibold text-indigo-700 hover:underline" href={`mailto:${contactEmail}`}>{contactEmail}</a></> : null}
            </p>
            {(entityLines.length > 0 || contactEmail) && (
              <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                <p className="font-bold uppercase tracking-wide text-slate-500">Legal entity and contact</p>
                {entityLines.map((line, i) => <p key={i} className="mt-1">{line}</p>)}
                {contactEmail && (
                  <p className="mt-1">Legal contact: <a className="font-semibold text-indigo-700 hover:underline" href={`mailto:${contactEmail}`}>{contactEmail}</a></p>
                )}
              </div>
            )}
            <div className="mt-8 whitespace-pre-wrap text-sm leading-relaxed text-slate-600">{body}</div>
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
