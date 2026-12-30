import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Check, Phone, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import type { PublicConfig } from "@/lib/types";
import { formatMoney, cn, creditLabel, planExtraFeatures } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { BitsLogo } from "@/components/layout";
import { CurrencySwitcher } from "@/components/ui";
import { useCurrency } from "@/lib/currency";

export function PricingPage() {
  const { me } = useAuth();
  const { formatPrice, convertedPrice, currency } = useCurrency();
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.get<{ config: PublicConfig }>("/public/config").then((r) => setConfig(r.config)).catch((e) => setError(e.message || "Could not load plans."));
  }, []);
  const signedIn = Boolean(me);
  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link to="/"><BitsLogo /></Link>
          <div className="flex items-center gap-2 text-sm font-semibold sm:gap-3">
            <CurrencySwitcher className="hidden sm:block" />
            <Link to="/help" className="hidden whitespace-nowrap text-slate-600 hover:text-indigo-700 sm:inline">Help Center</Link>
            <Link to={signedIn ? "/app" : "/login"} className="whitespace-nowrap rounded-lg bg-indigo-600 px-3 py-2 text-white hover:bg-indigo-700 sm:px-4">{signedIn ? "Open workspace" : "Log in"}</Link>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-indigo-600">Pricing and Plans</p>
          <h1 className="mt-2 text-4xl font-black tracking-tight text-slate-900">Simple credit packages. Full CRM included.</h1>
          <p className="mt-3 text-slate-500">
            Every plan includes prospect discovery, masked previews, the credit wallet and the complete CRM. Credit packages are set by the platform
            administrator and can change.
          </p>
          {config?.freePlan && (
            <p className="ai-pill mx-auto mt-4 w-fit rounded-full px-3.5 py-1.5 text-xs font-semibold text-indigo-700">
              Free plan: {config.freePlan.monthlyCredits} credits every month · {config.freePlan.seats} seats · basic CRM · no card needed
            </p>
          )}
        </div>
        {error && <p className="mt-8 text-center text-sm text-red-600">{error}</p>}
        {config && (
          <>
            <p className="mt-4 text-center text-xs text-slate-400">Display currency: {currency}. Converted prices are indicative only. The administrator confirms the final amount before credit allocation.</p>
            <div className="mt-12 grid gap-6 lg:grid-cols-3">
              {config.freePlan && config.freePlan.enabled !== false && (
                <div className="glass-panel flex flex-col rounded-2xl border-emerald-200/60 p-7">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">Free plan</h2>
                    <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">Free</span>
                  </div>
                  <p className="mt-3 text-4xl font-black text-slate-900">{formatPrice(0, "INR")}</p>
                  <p className="mt-1 text-xs text-slate-400">No payment details required</p>
                  <ul className="mt-5 flex-1 space-y-2 text-sm text-slate-600">
                    <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> {config.freePlan.monthlyCredits} free credits every month, reset each month</li>
                    <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> {config.freePlan.seats} user seats</li>
                    <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> {config.freePlan.searchLimitPerDay} searches and {config.freePlan.unlockLimitPerDay} unlocks per day</li>
                    <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> {config.freePlan.savedLeads} saved leads</li>
                    <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> Basic CRM and upgrade prompts at limits</li>
                  </ul>
                  <Link to={signedIn ? "/app/credits" : "/signup"} className="mt-6 rounded-xl border border-slate-300 px-4 py-3 text-center text-sm font-semibold text-slate-800 hover:border-indigo-400">
                    {signedIn ? "Open workspace" : "Start Free"}
                  </Link>
                </div>
              )}
              {config.packages.map((p) => (
                <div key={p.id} className={cn("flex flex-col rounded-2xl border bg-white p-7 shadow-sm", p.popular ? "border-2 border-indigo-600 shadow-xl shadow-indigo-600/10" : "border-slate-200")}>
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">{p.name}</h2>
                    {p.popular && <span className="rounded-full bg-indigo-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">Most popular</span>}
                  </div>
                  <p className="mt-3 text-4xl font-black text-slate-900">{formatPrice(p.price, p.currency)}</p>
                  <p className="mt-1 text-xs text-slate-400">
                    {convertedPrice(p.price, p.currency) ? `Indicative conversion from ${formatMoney(p.price, p.currency)} · ` : ""}+ applicable taxes · credit validity {p.validityDays} days
                  </p>
                  <dl className="mt-5 grid grid-cols-2 gap-3 text-sm">
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[11px] uppercase text-slate-400">Credits</dt><dd className="font-bold text-slate-900">{p.credits.toLocaleString()}</dd></div>
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[11px] uppercase text-slate-400">User seats</dt><dd className="font-bold text-slate-900">{p.seats}</dd></div>
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[11px] uppercase text-slate-400">Extra credit (each)</dt><dd className="font-bold text-slate-900">{formatPrice(p.extraCreditPrice, p.currency)}</dd></div>
                    <div className="rounded-lg bg-slate-50 p-3"><dt className="text-[11px] uppercase text-slate-400">Exports</dt><dd className="font-bold text-slate-900">{p.exportAllowed ? "Included" : "Not included"}</dd></div>
                  </dl>
                  <ul className="mt-5 flex-1 space-y-2 text-sm text-slate-600">
                    <li className="flex gap-2"><Phone className="h-4 w-4 text-emerald-500" /> {p.supportLevel}</li>
                    <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> Bulk unlock: {p.bulkUnlockAllowed ? "included" : "not included"}</li>
                    {planExtraFeatures(p).map((f) => (
                      <li key={f} className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> {f}</li>
                    ))}
                  </ul>
                  <Link to={signedIn ? "/app/credits" : "/signup"} className={cn("mt-6 rounded-xl px-4 py-3 text-center text-sm font-semibold", p.popular ? "bg-indigo-600 text-white hover:bg-indigo-700" : "border border-slate-300 text-slate-800 hover:bg-slate-50")}>
                    {signedIn ? "Request this plan" : "Start Free"}
                  </Link>
                </div>
              ))}
            </div>

            <div className="mt-12 grid gap-6 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-white p-6">
                <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><RefreshCw className="h-4 w-4 text-indigo-600" /> Plan comparison</h2>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="text-slate-400">
                      <tr>
                        <th className="py-2 pr-3 font-semibold">Plan</th>
                        <th className="py-2 pr-3 font-semibold">Credits</th>
                        <th className="py-2 pr-3 font-semibold">Seats</th>
                        <th className="py-2 pr-3 font-semibold">Exports</th>
                        <th className="py-2 pr-3 font-semibold">Bulk</th>
                        <th className="py-2 font-semibold">Support</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-700">
                      {config.freePlan && config.freePlan.enabled !== false && (
                        <tr>
                          <td className="py-2 pr-3 font-semibold">Free</td>
                          <td className="py-2 pr-3">{config.freePlan.monthlyCredits.toLocaleString()}/mo</td>
                          <td className="py-2 pr-3">{config.freePlan.seats}</td>
                          <td className="py-2 pr-3">No</td>
                          <td className="py-2 pr-3">No</td>
                          <td className="py-2">—</td>
                        </tr>
                      )}
                      {config.packages.map((p) => (
                        <tr key={p.id}>
                          <td className="py-2 pr-3 font-semibold">{p.name}</td>
                          <td className="py-2 pr-3">{p.credits.toLocaleString()}</td>
                          <td className="py-2 pr-3">{p.seats}</td>
                          <td className="py-2 pr-3">{p.exportAllowed ? "Yes" : "No"}</td>
                          <td className="py-2 pr-3">{p.bulkUnlockAllowed ? "Yes" : "No"}</td>
                          <td className="py-2">{p.supportLevel}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-6">
                <h2 className="text-base font-bold text-slate-900">How payment works today</h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-500">
                  Online payment is <strong>not enabled yet</strong>. Submit a plan request from your workspace; the V-Base administrator confirms the
                  payment details with you, verifies the payment, and allocates credits manually with a payment reference in your ledger.
                </p>
                <ul className="mt-4 space-y-2 text-sm text-slate-600">
                  <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> Every credit change appears in your immutable ledger.</li>
                  <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> Credits are never added from a browser success message.</li>
                  {config.fieldPrices && (
                    <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> Contact fields are priced separately: name {creditLabel(config.fieldPrices.fullName)}, email {creditLabel(config.fieldPrices.email)}, phone {creditLabel(config.fieldPrices.phone)}, LinkedIn {creditLabel(config.fieldPrices.linkedin)}.</li>
                  )}
                  <li className="flex gap-2"><Check className="h-4 w-4 text-emerald-500" /> Each field unlock is one atomic transaction and is never charged twice to the same workspace.</li>
                </ul>
                <Link to={signedIn ? "/app/credits" : "/signup"} className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-700">
                  {signedIn ? "Go to credits wallet" : "Create a workspace"} <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
