import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowRight, CheckCircle2, Coins, CreditCard, Download, Gift, ReceiptText, Send, Wallet } from "lucide-react";
import { api, downloadAndSave } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Skeleton, StatCard, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, statusTone } from "@/components/ui";
import type { LedgerEntry, PackageDef, Wallet as WalletType } from "@/lib/types";
import { formatDate, formatMoney, creditLabel, planExtraFeatures } from "@/lib/utils";

interface CreditsResponse {
  wallet: WalletType;
  unlockCost: number;
  fieldPrices: Record<string, number>;
  freePlan: { enabled: boolean; monthlyCredits: number; seats: number; savedLeads: number; searchLimitPerDay: number; unlockLimitPerDay: number };
  isFreePlan: boolean;
  monthlyResetAt: string;
  monthlyCreditsGranted: number;
  freePlanPeriod?: string;
  lowBalanceThreshold: number;
  packages: PackageDef[];
  recentLedger: LedgerEntry[];
  planId: string;
  exportAllowed: boolean;
  bulkUnlockAllowed: boolean;
  paymentMode: string;
  supportEmail: string;
}

interface CreditRequest {
  id: string;
  packageId: string;
  packageName: string;
  credits: number;
  price: number;
  currency: string;
  status: string;
  kind?: string;
  paymentReference?: string;
  note?: string;
  createdAt: string;
}

export function CreditsPage() {
  const { me, refreshMe } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || "wallet";
  const [data, setData] = useState<CreditsResponse | null>(null);
  const [requests, setRequests] = useState<CreditRequest[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [nextToken, setNextToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [requestPkg, setRequestPkg] = useState<PackageDef | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [extraQty, setExtraQty] = useState("10");
  const [extraBusy, setExtraBusy] = useState(false);
  const canRequest = me?.role === "owner" || me?.role === "admin";
  const canLedger = me?.role === "owner" || me?.role === "admin" || me?.role === "manager";

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([
      api.get<CreditsResponse>("/credits"),
      api.get<{ requests: CreditRequest[] }>("/credits/requests").catch(() => ({ requests: [] })),
      api.get<{ entries: LedgerEntry[]; nextPageToken: string | null }>("/credits/ledger").catch(() => ({ entries: [], nextPageToken: null })),
    ])
      .then(([c, r, l]) => {
        setData(c);
        setRequests(r.requests || []);
        setLedger(l.entries || []);
        setNextToken(l.nextPageToken);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the wallet."))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const loadMoreLedger = async () => {
    if (!nextToken) return;
    try {
      const res = await api.get<{ entries: LedgerEntry[]; nextPageToken: string | null }>(`/credits/ledger?pageToken=${encodeURIComponent(nextToken)}`);
      setLedger((prev) => [...prev, ...(res.entries || [])]);
      setNextToken(res.nextPageToken);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load more entries.", "error");
    }
  };

  const submitRequest = async () => {
    if (!requestPkg) return;
    setBusy(true);
    try {
      const res = await api.post<{ id: string; message: string }>("/credits/requests", { packageId: requestPkg.id, note });
      toast(res.message || "Credit request submitted.", "success");
      setRequestPkg(null);
      setNote("");
      await refreshMe();
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not submit the request.", "error");
    } finally {
      setBusy(false);
    }
  };

  const submitExtraCredits = async () => {
    const planPkg = data?.packages.find((p) => p.id === data.planId);
    if (!planPkg) return;
    const qty = Math.round(Number(extraQty));
    if (!Number.isFinite(qty) || qty < 1) {
      toast("Enter a whole number of extra credits.", "error");
      return;
    }
    setExtraBusy(true);
    try {
      const res = await api.post<{ id: string; message: string }>("/credits/requests", { packageId: planPkg.id, extraCredits: qty });
      toast(res.message || "Extra credit request submitted.", "success");
      setExtraQty("10");
      await refreshMe();
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not submit the extra credit request.", "error");
    } finally {
      setExtraBusy(false);
    }
  };

  const exportLedger = async (format: "csv" | "json") => {
    try {
      await downloadAndSave(`/export?type=credit_ledger&format=${format}`, `vbase-credit-ledger.${format}`);
      toast("Ledger export downloaded.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Export failed.", "error");
    }
  };

  if (loading && !data) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24" />)}
      </div>
    );
  }

  const wallet = data?.wallet;
  const low = wallet ? wallet.balance < (data?.lowBalanceThreshold || 10) : false;
  const currentPkg = data?.packages.find((p) => p.id === data.planId) || null;
  const extraQtyNum = Math.max(1, Math.round(Number(extraQty) || 0));

  return (
    <div>
      <PageHeader
        title="Credits & plans"
        subtitle="Prepaid credits power prospect unlocks. Every change is recorded in an immutable ledger."
        actions={
          canRequest && data?.packages?.[0] ? (
            <Button onClick={() => setRequestPkg(data.packages.find((p) => p.popular) || data.packages[0])}>
              <CreditCard className="h-4 w-4" /> Request credits
            </Button>
          ) : null
        }
      />
      {error && <Alert tone="error" className="mb-4">{error}</Alert>}
      {low && (
        <Alert tone="warning" className="mb-4" title="Low credit balance">
          <span className="flex flex-wrap items-center gap-2">
            <AlertTriangle className="h-4 w-4" /> You have {wallet?.balance} credits. Unlocking a prospect costs {data?.unlockCost} credits.
            <button className="font-semibold underline" onClick={() => setParams({ tab: "packages" })}>View plans</button>
          </span>
        </Alert>
      )}

      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v })}>
        <TabsList>
          <TabsTrigger value="wallet">Wallet</TabsTrigger>
          <TabsTrigger value="packages">Plans & packages</TabsTrigger>
          <TabsTrigger value="requests">Requests</TabsTrigger>
          <TabsTrigger value="ledger">Transaction history</TabsTrigger>
        </TabsList>

        <TabsContent value="wallet">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Available credits" value={(wallet?.balance ?? 0).toLocaleString()} hint={`Unlock cost: ${data?.unlockCost} credits`} icon={<Wallet className="h-4 w-4" />} />
            <StatCard label="Total purchased" value={(wallet?.purchased ?? 0).toLocaleString()} hint="From verified payments" icon={<CreditCard className="h-4 w-4" />} />
            <StatCard label="Credits consumed" value={(wallet?.consumed ?? 0).toLocaleString()} hint="Unlocks and deductions" icon={<Coins className="h-4 w-4" />} />
            <StatCard label="Promotional + granted" value={((wallet?.promotional ?? 0) + (wallet?.granted ?? 0)).toLocaleString()} hint={`Starter/promotional ${wallet?.promotional ?? 0} · admin granted ${wallet?.granted ?? 0}`} icon={<Gift className="h-4 w-4" />} />
          </div>
          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <Card className="p-5 lg:col-span-2">
              <h2 className="text-base font-bold text-slate-900">Recent transactions</h2>
              {ledger.length === 0 ? (
                <p className="mt-3 text-sm text-slate-400">No transactions yet.</p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-100">
                  {ledger.slice(0, 6).map((e) => (
                    <li key={e.id || e.reference} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-800">{e.reason || e.type}</p>
                        <p className="text-xs text-slate-400">{formatDate(e.createdAt, true)} · ref {e.reference.slice(0, 18)}</p>
                      </div>
                      <span className={(e.type === "unlock" || e.type === "admin_adjustment") ? "font-bold text-red-600" : "font-bold text-emerald-600"}>
                        {(e.type === "unlock" || e.type === "admin_adjustment") ? "−" : "+"}{e.credits}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <button onClick={() => setParams({ tab: "ledger" })} className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600">
                View full history <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </Card>
            <Card className="p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900">Current plan</h2>
                {data?.isFreePlan && <Badge tone="green">Free plan</Badge>}
              </div>
              <p className="mt-2 text-2xl font-black capitalize text-indigo-700">{data?.planId || me?.org?.planId}</p>
              {data?.isFreePlan && data.freePlan && (
                <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-3 text-xs text-indigo-900">
                  <p className="font-semibold">Free plan usage</p>
                  <p className="mt-1">Remaining free credits: <strong>{wallet?.balance ?? 0}</strong> of {data.freePlan.monthlyCredits} monthly</p>
                  <p className="mt-0.5">Monthly reset: {formatDate(data.monthlyResetAt)}</p>
                  <p className="mt-0.5">Daily limits: {data.freePlan.searchLimitPerDay} searches · {data.freePlan.unlockLimitPerDay} unlocks</p>
                  <button className="mt-2 font-bold underline" onClick={() => setParams({ tab: "packages" })}>Compare upgrade options</button>
                </div>
              )}
              <ul className="mt-4 space-y-2 text-sm text-slate-600">
                <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> {data?.exportAllowed || me?.org?.exportAllowed ? "CSV / JSON exports" : "Exports not included"}</li>
                <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> {data?.bulkUnlockAllowed || me?.org?.bulkUnlockAllowed ? "Bulk unlock" : "Bulk unlock not included"}</li>
                <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> {me?.org?.seatLimit} user seats</li>
              </ul>
              {data?.fieldPrices && (
                <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                  <p className="font-bold uppercase tracking-wide text-slate-500">Field unlock pricing</p>
                  <ul className="mt-2 space-y-1.5 text-slate-600">
                    <li className="flex justify-between"><span>Contact full name</span><strong>{creditLabel(data.fieldPrices.fullName)}</strong></li>
                    <li className="flex justify-between"><span>Business email</span><strong>{creditLabel(data.fieldPrices.email)}</strong></li>
                    <li className="flex justify-between"><span>Phone number</span><strong>{creditLabel(data.fieldPrices.phone)}</strong></li>
                    <li className="flex justify-between"><span>LinkedIn profile</span><strong>{creditLabel(data.fieldPrices.linkedin)}</strong></li>
                  </ul>
                </div>
              )}
              <p className="mt-4 rounded-lg bg-slate-50 p-3 text-xs text-slate-500">
                Payment mode: manual verification. Online payment is not enabled yet. Credits are added only after an administrator verifies payment and
                records a payment reference.
              </p>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="packages">
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {data?.packages.map((p) => (
              <Card key={p.id} className={p.popular ? "flex flex-col border-2 border-indigo-600 p-6" : "flex flex-col p-6"}>
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">{p.name}</h3>
                  {p.popular && <Badge tone="indigo">Most popular</Badge>}
                  {p.id === data.planId && <Badge tone="green">Current plan</Badge>}
                </div>
                <p className="mt-2 text-3xl font-black text-slate-900">{formatMoney(p.price, p.currency)}</p>
                <p className="mt-1 text-xs text-slate-400">+ taxes · credits valid {p.validityDays} days</p>
                <ul className="mt-4 flex-1 space-y-2 text-sm text-slate-600">
                  <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> {p.credits.toLocaleString()} credits</li>
                  <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> {p.seats} user seats</li>
                  <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> Extra credits: {formatMoney(p.extraCreditPrice, p.currency)} each</li>
                  <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> {p.exportAllowed ? "Exports included" : "No exports"}</li>
                  <li className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> {p.supportLevel}</li>
                  {planExtraFeatures(p).map((f) => <li key={f} className="flex gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> {f}</li>)}
                </ul>
                <Button className="mt-5 w-full" variant={p.popular ? "primary" : "outline"} disabled={!canRequest} onClick={() => setRequestPkg(p)}>
                  {canRequest ? "Request this plan" : "Ask a workspace admin"}
                </Button>
              </Card>
            ))}
          </div>
          {currentPkg && !data?.isFreePlan && (
            <Card className="mt-5 p-5">
              <h3 className="text-sm font-bold text-slate-900">Extra credits for {currentPkg.name}</h3>
              <p className="mt-1 text-xs text-slate-500">
                Your plan includes {currentPkg.credits.toLocaleString()} credits. Add extra credits at {formatMoney(currentPkg.extraCreditPrice, currentPkg.currency)} each. Extra credits are added after manual payment verification and do not change your plan.
              </p>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <Field label="Extra credits">
                  <Input type="number" min={1} step={1} value={extraQty} onChange={(e) => setExtraQty(e.target.value)} className="w-32" />
                </Field>
                <p className="pb-2 text-sm font-semibold text-slate-800">
                  Total: {formatMoney(extraQtyNum * currentPkg.extraCreditPrice, currentPkg.currency)} + applicable taxes
                </p>
                <Button loading={extraBusy} disabled={!canRequest} onClick={() => void submitExtraCredits()}>
                  <CreditCard className="h-4 w-4" /> Request extra credits
                </Button>
              </div>
              {!canRequest && <p className="mt-2 text-xs text-slate-400">Only workspace owners and administrators can request extra credits.</p>}
            </Card>
          )}
          <Card className="mt-5 p-5">
            <h3 className="text-sm font-bold text-slate-900">Free plan vs paid plans</h3>
            <div className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
              {data?.freePlan && (
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="font-semibold text-slate-700">Free plan</p>
                  <p className="mt-1 text-slate-500">
                    {data.freePlan.monthlyCredits} credits / month · {data.freePlan.seats} seats · {data.freePlan.searchLimitPerDay} searches and {data.freePlan.unlockLimitPerDay} unlocks per day · free credits reset each month.
                  </p>
                </div>
              )}
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3">
                <p className="font-semibold text-indigo-900">Paid plans</p>
                <p className="mt-1 text-indigo-800">More credits, more seats, CSV/JSON exports, bulk unlock, priority support.</p>
              </div>
              {data?.fieldPrices && (
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="font-semibold text-slate-700">Field pricing</p>
                  <p className="mt-1 text-slate-500">Name {creditLabel(data.fieldPrices.fullName)} · Email {creditLabel(data.fieldPrices.email)} · Phone {creditLabel(data.fieldPrices.phone)} · LinkedIn {creditLabel(data.fieldPrices.linkedin)}.</p>
                </div>
              )}
            </div>
            <button className="mt-3 text-xs font-semibold text-indigo-600 underline" onClick={() => setParams({ tab: "packages" })}>{data?.isFreePlan ? "Choose an upgrade" : "Request more credits"}</button>
          </Card>
          <p className="mt-4 text-xs text-slate-400">Plan prices and credit amounts are set by the platform administrator. Extra credit price by plan: {data?.packages.map((p) => `${p.name}: ${formatMoney(p.extraCreditPrice, p.currency)} each`).join(" · ")}.</p>
        </TabsContent>

        <TabsContent value="requests">
          {requests.length === 0 ? (
            <EmptyState icon={<ReceiptText className="h-5 w-5" />} title="No credit requests yet" body="Request a plan to start the manual payment confirmation process." />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-4 py-3">Requested</th><th className="px-4 py-3">Plan</th><th className="px-4 py-3">Credits</th><th className="px-4 py-3">Price</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Payment ref</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {requests.map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-3 text-slate-600">{formatDate(r.createdAt, true)}</td>
                        <td className="px-4 py-3 font-medium text-slate-800">{r.packageName}</td>
                        <td className="px-4 py-3">{Number(r.credits).toLocaleString()}</td>
                        <td className="px-4 py-3">{formatMoney(r.price, r.currency)}</td>
                        <td className="px-4 py-3"><Badge tone={statusTone(r.status)}>{r.status}</Badge></td>
                        <td className="px-4 py-3 text-slate-500">{r.paymentReference || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="ledger">
          {!canLedger ? (
            <Alert tone="warning">Your role cannot view the credit ledger. Ask a workspace owner, administrator or manager.</Alert>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap justify-end gap-2">
                <Button variant="outline" size="sm" disabled={!me?.org?.exportAllowed} onClick={() => void exportLedger("csv")}><Download className="h-4 w-4" /> CSV</Button>
                <Button variant="outline" size="sm" disabled={!me?.org?.exportAllowed} onClick={() => void exportLedger("json")}><Download className="h-4 w-4" /> JSON</Button>
              </div>
              <Card className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                      <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Type</th><th className="px-4 py-3">Reason</th><th className="px-4 py-3">Reference</th><th className="px-4 py-3 text-right">Credits</th><th className="px-4 py-3 text-right">Balance before → after</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {ledger.map((e) => {
                        const out = e.type === "unlock" || e.type === "admin_adjustment" || (e.type === "reversal" && e.newBalance < e.previousBalance);
                        return (
                          <tr key={e.id || `${e.reference}-${e.createdAt}`}>
                            <td className="whitespace-nowrap px-4 py-3 text-slate-500">{formatDate(e.createdAt, true)}</td>
                            <td className="px-4 py-3"><Badge tone={out ? "amber" : "green"}>{e.type}</Badge></td>
                            <td className="max-w-[260px] px-4 py-3 text-slate-700">{e.reason}</td>
                            <td className="max-w-[180px] truncate px-4 py-3 font-mono text-[11px] text-slate-400">{e.paymentReference || e.reference}</td>
                            <td className={`px-4 py-3 text-right font-bold ${out ? "text-red-600" : "text-emerald-600"}`}>{out ? "−" : "+"}{e.credits}</td>
                            <td className="whitespace-nowrap px-4 py-3 text-right text-slate-500">{e.previousBalance} → {e.newBalance}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {ledger.length === 0 && <p className="p-6 text-center text-sm text-slate-400">No ledger entries yet.</p>}
                {nextToken && (
                  <div className="border-t border-slate-100 p-3 text-center">
                    <Button variant="outline" size="sm" onClick={() => void loadMoreLedger()}>Load more</Button>
                  </div>
                )}
              </Card>
            </>
          )}
        </TabsContent>
      </Tabs>

      <Modal
        open={Boolean(requestPkg)}
        onOpenChange={(o) => !o && setRequestPkg(null)}
        title={requestPkg ? `Request ${requestPkg.name}` : "Request credits"}
        description="This creates a credit request. No payment is taken online."
        footer={
          <>
            <Button variant="outline" onClick={() => setRequestPkg(null)}>Cancel</Button>
            <Button loading={busy} onClick={() => void submitRequest()}><Send className="h-4 w-4" /> Submit request</Button>
          </>
        }
      >
        {requestPkg && (
          <div className="space-y-4">
            <div className="rounded-xl bg-slate-50 p-4 text-sm">
              <p className="font-semibold text-slate-900">{requestPkg.name} — {formatMoney(requestPkg.price, requestPkg.currency)}</p>
              <p className="mt-1 text-slate-500">{requestPkg.credits.toLocaleString()} credits · {requestPkg.seats} seats · valid {requestPkg.validityDays} days</p>
            </div>
            <Alert tone="info">
              After you submit, the platform administrator contacts you to confirm payment. Credits and plan access are applied manually only after the
              payment is verified and a payment reference is recorded.
            </Alert>
            <Field label="Note for the administrator (optional)">
              <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Billing contact, purchase order number, questions…" />
            </Field>
          </div>
        )}
      </Modal>
    </div>
  );
}
