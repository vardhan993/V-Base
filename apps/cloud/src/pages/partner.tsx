import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Coins,
  Download,
  Flag,
  IndianRupee,
  LifeBuoy,
  ListChecks,
  LogOut,
  Plus,
  Send,
  ShieldCheck,
  TrendingUp,
  Upload,
  Users,
  Wallet,
} from "lucide-react";
import { api, ApiError, downloadAndSave } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { BitsLogo } from "@/components/layout";
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  PageLoader,
  Select,
  StatCard,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@/components/ui";
import { formatDate } from "@/lib/utils";
import type { ReferralConfig, PartnerTierDef } from "@/lib/types";
import {
  formatBps,
  formatPaiseToInr,
  formatUnits,
  formatUnitsInr,
  inrToPaise,
  leadStatusLabel,
  partnerStatusTone,
  txTypeLabel,
} from "@/lib/referral";

interface PartnerInfo {
  id: string;
  partnerCode: string;
  name: string;
  email: string;
  phone: string;
  companyName: string;
  country: string;
  city: string;
  status: string;
  tier: string;
  tierName: string;
  statusReason: string;
  appliedAt: string;
  reviewedAt: string | null;
}

interface PartnerWallet {
  pendingUnits: number;
  approvedUnits: number;
  reservedUnits: number;
  availableUnits: number;
  lifetimeUnits: number;
  paidUnits: number;
  reversedUnits: number;
  paidPaise: number;
  frozen: boolean;
  frozenReason: string;
  pendingPaise: number;
  approvedPaise: number;
  availablePaise: number;
  lifetimePaise: number;
  reversedPaise: number;
}

interface PartnerLead {
  id: string;
  companyName: string;
  website: string;
  industry: string;
  companySize: string;
  country: string;
  state: string;
  city: string;
  contactName: string;
  jobTitle: string;
  email: string;
  phone: string;
  linkedinUrl: string;
  source: string;
  description: string;
  category: string;
  status: string;
  statusReason?: string;
  duplicateOf?: string;
  prospectId?: string;
  flagged?: boolean;
  flagReason?: string;
  submittedAt: string;
  approvedAt?: string;
  unlocks: number;
  earningsUnits: number;
}

interface PartnerLedgerEntry {
  id: string;
  type: string;
  status: string;
  leadId?: string;
  unlockId?: string;
  creditsDeducted?: number;
  commissionRateBps?: number;
  commissionUnits?: number;
  partnerEarningsUnits?: number;
  currency?: string;
  conversionRatePaisePerCredit?: number;
  amountPaise?: number;
  reason?: string;
  relatedId?: string;
  createdAt: string;
}

interface PartnerWithdrawal {
  id: string;
  amountPaise: number;
  reservedUnits: number;
  status: string;
  payoutSummary: Record<string, unknown> | null;
  requestedAt: string;
  reviewedAt: string | null;
  paymentReference: string;
  paidAt: string | null;
}

interface PayoutSummary {
  method: string;
  accountHolderName: string;
  bankName?: string;
  accountNumberMasked?: string;
  ifscMasked?: string;
  upiIdMasked?: string;
}

interface TierInfo {
  current: PartnerTierDef | null;
  eligibleTier: string;
  eligibleUpgrade: boolean;
  tiers: Array<PartnerTierDef & { eligible: boolean; current: boolean }>;
  requirements: { minApprovedLeads: number; minUnlocks: number; commissionBps: number } | null;
}

interface PartnerDashboard {
  partner: PartnerInfo;
  wallet: PartnerWallet;
  stats: {
    totalLeads: number;
    approvedLeads: number;
    pendingLeads: number;
    rejectedLeads: number;
    duplicateLeads: number;
    suspendedLeads: number;
    totalUnlocks: number;
    pendingCommissionUnits: number;
    approvedCommissionUnits: number;
  };
  tier: TierInfo;
  referral: ReferralConfig;
  leads: PartnerLead[];
  ledger: PartnerLedgerEntry[];
  withdrawals: PartnerWithdrawal[];
  payout: PayoutSummary | null;
  payoutConfigured: boolean;
  monthly: Array<{ month: string; earningsUnits: number }>;
}

const EMPTY_LEAD = {
  companyName: "",
  website: "",
  industry: "",
  companySize: "",
  country: "",
  state: "",
  city: "",
  contactName: "",
  jobTitle: "",
  email: "",
  phone: "",
  linkedinUrl: "",
  source: "",
  description: "",
  category: "",
};

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

const CSV_FIELD_ALIASES: Record<string, string> = {
  companyname: "companyName",
  company: "companyName",
  website: "website",
  domain: "website",
  industry: "industry",
  companysize: "companySize",
  size: "companySize",
  country: "country",
  state: "state",
  city: "city",
  contactname: "contactName",
  fullname: "contactName",
  name: "contactName",
  jobtitle: "jobTitle",
  title: "jobTitle",
  email: "email",
  businessemail: "email",
  phone: "phone",
  businessphone: "phone",
  linkedin: "linkedinUrl",
  linkedinurl: "linkedinUrl",
  linkedinprofile: "linkedinUrl",
  source: "source",
  sourceofinformation: "source",
  description: "description",
  category: "category",
};

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function csvRowsToRecords(rows: string[][]): Array<Record<string, string>> {
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => CSV_FIELD_ALIASES[normalizeHeader(h)] || normalizeHeader(h));
  return rows.slice(1).map((cells) => {
    const rec: Record<string, string> = {};
    headers.forEach((h, i) => {
      if (h && cells[i] !== undefined) rec[h] = cells[i].trim();
    });
    return rec;
  });
}

// ---------------------------------------------------------------------------
// Registration / onboarding form
// ---------------------------------------------------------------------------

function RegistrationForm({
  initialName,
  notice,
  onDone,
  onCancel,
}: {
  initialName: string;
  notice: string;
  onDone: () => Promise<void> | void;
  onCancel?: () => void;
}) {
  const [form, setForm] = useState({ name: initialName, phone: "", companyName: "", country: "", city: "" });
  const [terms, setTerms] = useState(false);
  const [source, setSource] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key: keyof typeof form) => (e: ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!terms || !source || !privacy) {
      setError("Please confirm all three declarations before submitting.");
      return;
    }
    setBusy(true);
    try {
      await api.post("/partner/register", {
        ...form,
        acceptPartnerTerms: true,
        dataSourceDeclaration: true,
        privacyNoticeAcknowledged: true,
      });
      toast("Partner application submitted. An administrator will review it.", "success");
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit the partner application.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" required>
          <Input required value={form.name} onChange={set("name")} placeholder="Your name" />
        </Field>
        <Field label="Phone" required>
          <Input required value={form.phone} onChange={set("phone")} placeholder="+91 98765 43210" />
        </Field>
        <Field label="Company / business name">
          <Input value={form.companyName} onChange={set("companyName")} placeholder="Independent contributor or company" />
        </Field>
        <Field label="Country">
          <Input value={form.country} onChange={set("country")} placeholder="India" />
        </Field>
        <Field label="City">
          <Input value={form.city} onChange={set("city")} placeholder="City" />
        </Field>
      </div>
      <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 p-4 text-xs leading-relaxed text-indigo-900">
        <p className="font-semibold">Data source and privacy notice</p>
        <p className="mt-1">{notice}</p>
      </div>
      <div className="space-y-2 text-sm text-slate-700">
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} className="mt-1 h-4 w-4 rounded border-slate-300" />
          <span>I accept the V-Base partner terms and the commission, approval and reversal rules.</span>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={source} onChange={(e) => setSource(e.target.checked)} className="mt-1 h-4 w-4 rounded border-slate-300" />
          <span>I will submit only business contact data collected lawfully for business purposes, with a truthful source.</span>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={privacy} onChange={(e) => setPrivacy(e.target.checked)} className="mt-1 h-4 w-4 rounded border-slate-300" />
          <span>I have read the privacy notice and will not submit stolen, unlawfully obtained, misleading, personal or prohibited data.</span>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy}>
          <ShieldCheck className="h-4 w-4" /> Submit partner application
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Partner dashboard
// ---------------------------------------------------------------------------

export function PartnerPage() {
  const { me, refreshMe, logout } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<PartnerDashboard | null>(null);
  const [needsRegistration, setNeedsRegistration] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("overview");
  const [publicNotice, setPublicNotice] = useState("");
  const [showReapply, setShowReapply] = useState(false);
  const [busy, setBusy] = useState(false);

  const [leadOpen, setLeadOpen] = useState(false);
  const [leadForm, setLeadForm] = useState({ ...EMPTY_LEAD });
  const [leadDecl, setLeadDecl] = useState({ source: false, privacy: false, prohibited: false });
  const fileRef = useRef<HTMLInputElement>(null);
  const [leadFilter, setLeadFilter] = useState("");

  const [flagLead, setFlagLead] = useState<PartnerLead | null>(null);
  const [flagReason, setFlagReason] = useState("");

  const [withdrawAmount, setWithdrawAmount] = useState("");

  const [payoutForm, setPayoutForm] = useState({
    method: "bank",
    accountHolderName: "",
    bankName: "",
    accountNumber: "",
    ifsc: "",
    upiId: "",
  });

  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketMessage, setTicketMessage] = useState("");
  const [tickets, setTickets] = useState<Array<Record<string, unknown>>>([]);
  const [ticketDetail, setTicketDetail] = useState<{ ticket: Record<string, unknown>; messages: Array<Record<string, unknown>> } | null>(null);
  const [ticketReply, setTicketReply] = useState("");
  const [ticketModalOpen, setTicketModalOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.get<PartnerDashboard>("/partner/me");
      setData(res);
      setNeedsRegistration(false);
      return res;
    } catch (err) {
      if (err instanceof ApiError && err.code === "PARTNER_NOT_FOUND") {
        setNeedsRegistration(true);
        setData(null);
        return null;
      }
      setError(err instanceof Error ? err.message : "Could not load the partner dashboard.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    api
      .get<{ config: { referral?: ReferralConfig } }>("/public/config")
      .then((r) => setPublicNotice(r.config?.referral?.dataSourceNotice || ""))
      .catch(() => undefined);
  }, [load]);

  useEffect(() => {
    if (tab === "support") {
      api.get<{ tickets: Array<Record<string, unknown>> }>("/partner/tickets").then((r) => setTickets(r.tickets || [])).catch(() => undefined);
    }
  }, [tab, data?.partner.id]);

  const refresh = async () => {
    const res = await load();
    if (res) await refreshMe();
  };

  const exportCsv = async (type: string) => {
    try {
      await downloadAndSave(`/partner/export?type=${type}`, `vbase-partner-${type}.csv`);
      toast("Export downloaded.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Export failed.", "error");
    }
  };

  const submitLead = async () => {
    if (!leadDecl.source || !leadDecl.privacy || !leadDecl.prohibited) {
      toast("Confirm all declarations before submitting a lead.", "error");
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<{ duplicate: boolean; message: string }>("/partner/leads", {
        ...leadForm,
        contributorId: data?.partner.id || "",
        dataSourceDeclaration: true,
        privacyNoticeAcknowledged: true,
        prohibitedDataConfirmed: true,
      });
      toast(res.message, res.duplicate ? "info" : "success");
      setLeadOpen(false);
      setLeadForm({ ...EMPTY_LEAD });
      setLeadDecl({ source: false, privacy: false, prohibited: false });
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not submit the lead.", "error");
    } finally {
      setBusy(false);
    }
  };

  const onCsvSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !data) return;
    if (!window.confirm(`Import leads from ${file.name}? You confirm the data-source, privacy and prohibited-data declarations for every row.`)) return;
    try {
      const text = await file.text();
      const rows = csvRowsToRecords(parseCsv(text));
      if (rows.length === 0) {
        toast("The CSV file has no data rows. Use the template headers.", "error");
        return;
      }
      if (rows.length > 200) {
        toast("Import at most 200 rows at a time. Split the file and try again.", "error");
        return;
      }
      setBusy(true);
      const res = await api.post<{ total: number; submitted: number; duplicates: number; failed: number }>("/partner/leads/bulk", {
        records: rows,
        dataSourceDeclaration: true,
        privacyNoticeAcknowledged: true,
        prohibitedDataConfirmed: true,
      });
      toast(`Imported ${res.submitted} leads. Duplicates: ${res.duplicates}. Failed: ${res.failed}.`, res.failed ? "info" : "success");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "CSV import failed.", "error");
    } finally {
      setBusy(false);
    }
  };

  const submitFlag = async () => {
    if (!flagLead) return;
    setBusy(true);
    try {
      await api.post(`/partner/leads/${flagLead.id}/flag`, { reason: flagReason.trim() });
      toast("Lead reported to the review team.", "success");
      setFlagLead(null);
      setFlagReason("");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not report the lead.", "error");
    } finally {
      setBusy(false);
    }
  };

  const requestWithdrawal = async (e: FormEvent) => {
    e.preventDefault();
    const paise = inrToPaise(withdrawAmount);
    if (!Number.isFinite(paise) || paise <= 0) {
      toast("Enter a valid INR amount with up to 2 decimals.", "error");
      return;
    }
    setBusy(true);
    try {
      await api.post("/partner/withdrawals", { amountPaise: paise });
      toast("Withdrawal request submitted for review.", "success");
      setWithdrawAmount("");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not request a withdrawal.", "error");
    } finally {
      setBusy(false);
    }
  };

  const savePayout = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.put("/partner/payout", payoutForm);
      toast("Payout details saved securely.", "success");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save payout details.", "error");
    } finally {
      setBusy(false);
    }
  };

  const createTicket = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post("/partner/tickets", { subject: ticketSubject.trim(), message: ticketMessage.trim() });
      toast("Support ticket created.", "success");
      setTicketSubject("");
      setTicketMessage("");
      const res = await api.get<{ tickets: Array<Record<string, unknown>> }>("/partner/tickets");
      setTickets(res.tickets || []);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create the ticket.", "error");
    } finally {
      setBusy(false);
    }
  };

  const openTicket = async (id: string) => {
    try {
      const res = await api.get<{ ticket: Record<string, unknown>; messages: Array<Record<string, unknown>> }>(`/partner/tickets/${id}`);
      setTicketDetail(res);
      setTicketReply("");
      setTicketModalOpen(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load the ticket.", "error");
    }
  };

  const replyTicket = async () => {
    if (!ticketDetail) return;
    setBusy(true);
    try {
      await api.post(`/partner/tickets/${String(ticketDetail.ticket.id)}/messages`, { body: ticketReply.trim() });
      const res = await api.get<{ ticket: Record<string, unknown>; messages: Array<Record<string, unknown>> }>(`/partner/tickets/${String(ticketDetail.ticket.id)}`);
      setTicketDetail(res);
      setTicketReply("");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not send the reply.", "error");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data && !needsRegistration) return <PageLoader label="Loading partner dashboard…" />;

  if (needsRegistration) {
    return (
      <div className="min-h-screen bg-slate-50">
        <header className="border-b border-slate-200 bg-white px-4 py-4 sm:px-8">
          <div className="mx-auto flex max-w-4xl items-center justify-between">
            <BitsLogo />
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <span className="hidden sm:inline">{me?.user.email}</span>
              <Button variant="ghost" size="sm" onClick={async () => { await logout(); navigate("/"); }}>
                <LogOut className="h-4 w-4" /> Sign out
              </Button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-4xl px-4 py-10 sm:px-8">
          <div className="mb-6">
            <Badge tone="indigo">Referral Partner Program</Badge>
            <h1 className="mt-3 text-3xl font-black tracking-tight text-slate-900">Become a Lead Contributor</h1>
            <p className="mt-2 max-w-2xl text-sm text-slate-600">
              Submit verified business leads, track every unlock, and earn a share when a paying customer unlocks the protected contact details. An administrator must approve your partner account before your leads can be published.
            </p>
          </div>
          <Card className="p-6">
            {error && <Alert tone="error" className="mb-4">{error}</Alert>}
            <RegistrationForm initialName={me?.user.name || ""} notice={publicNotice} onDone={async () => { await refresh(); }} />
          </Card>
        </main>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <Alert tone="error" title="Partner dashboard unavailable">{error || "Could not load the partner dashboard."}</Alert>
      </div>
    );
  }

  const p = data.partner;
  const w = data.wallet;
  const ref = data.referral;
  const isActive = p.status === "active";
  const filteredLeads = leadFilter ? data.leads.filter((l) => l.status === leadFilter) : data.leads;
  const maxMonthly = Math.max(1, ...data.monthly.map((m) => Math.abs(m.earningsUnits)));
  const filteredTickets = tickets;

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <BitsLogo />
            <Badge tone="indigo" className="hidden sm:inline-flex">Partner Dashboard</Badge>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden text-right text-xs text-slate-500 md:block">
              <span className="block font-semibold text-slate-800">{p.name}</span>
              {p.email}
            </span>
            <Button variant="ghost" size="sm" onClick={async () => { await logout(); navigate("/"); }}>
              <LogOut className="h-4 w-4" /> <span className="hidden sm:inline">Sign out</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:py-8">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-600">Referral Partner</p>
            <h1 className="mt-1 text-2xl font-black tracking-tight text-slate-900">Welcome, {p.name}</h1>
            <p className="mt-1 text-sm text-slate-500">
              Partner ID <span className="font-mono font-semibold text-slate-700">{p.partnerCode}</span> · Contributor ID <span className="font-mono font-semibold text-slate-700">{p.id}</span>
              {" · "}
              <Badge tone={partnerStatusTone(p.status) as "green" | "amber" | "red" | "slate" | "indigo"}>{p.status}</Badge>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => exportCsv("leads")}>
              <Download className="h-4 w-4" /> Leads CSV
            </Button>
            <Button variant="outline" size="sm" onClick={() => exportCsv("earnings")}>
              <Download className="h-4 w-4" /> Earnings CSV
            </Button>
          </div>
        </div>

        {p.status === "pending" && (
          <Alert tone="warning" className="mb-5" title="Application pending approval">
            Your partner application is waiting for administrator review. You can complete your payout details now. Lead submission and withdrawals open after approval.
          </Alert>
        )}
        {p.status === "rejected" && (
          <Alert tone="error" className="mb-5" title="Application not approved">
            <p>{p.statusReason || "An administrator did not approve this partner application."}</p>
            <div className="mt-3">
              {showReapply ? (
                <Card className="mt-2 p-4">
                  <RegistrationForm initialName={p.name} notice={ref.dataSourceNotice} onDone={async () => { setShowReapply(false); await refresh(); }} onCancel={() => setShowReapply(false)} />
                </Card>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setShowReapply(true)}>Update and resubmit application</Button>
              )}
            </div>
          </Alert>
        )}
        {p.status === "suspended" && (
          <Alert tone="error" className="mb-5" title="Partner account suspended">
            {p.statusReason || "Your partner account is suspended. Contact support for a review."}
          </Alert>
        )}

        <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <StatCard label="Total lifetime earnings" value={formatUnits(w.lifetimeUnits)} hint={`${formatPaiseToInr(w.lifetimePaise)} at current rate`} icon={<TrendingUp className="h-4 w-4" />} />
          <StatCard label="Pending earnings" value={formatUnits(w.pendingUnits)} hint={formatPaiseToInr(w.pendingPaise)} icon={<Coins className="h-4 w-4" />} />
          <StatCard label="Approved earnings" value={formatUnits(w.approvedUnits)} hint={formatPaiseToInr(w.approvedPaise)} icon={<CheckCircle2 className="h-4 w-4" />} />
          <StatCard label="Available withdrawal" value={formatPaiseToInr(w.availablePaise)} hint={`${formatUnits(w.availableUnits)} credits available`} icon={<Wallet className="h-4 w-4" />} />
          <StatCard label="Already paid" value={formatPaiseToInr(w.paidPaise)} hint={`${formatUnits(w.paidUnits)} credits`} icon={<Banknote className="h-4 w-4" />} />
          <StatCard label="Reversed earnings" value={formatUnits(w.reversedUnits)} hint={`${formatUnits(w.reversedUnits)} credits`} icon={<AlertTriangle className="h-4 w-4" />} />
        </div>

        {w.frozen && (
          <Alert tone="error" className="mb-5" title="Wallet frozen">
            Withdrawals are paused{w.frozenReason ? `: ${w.frozenReason}` : "."} Contact support.
          </Alert>
        )}

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="w-full overflow-x-auto">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="leads">My leads</TabsTrigger>
            <TabsTrigger value="earnings">Earnings</TabsTrigger>
            <TabsTrigger value="withdrawals">Withdrawals</TabsTrigger>
            <TabsTrigger value="payout">Payout details</TabsTrigger>
            <TabsTrigger value="support">Support</TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="p-5 lg:col-span-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">Performance overview</h2>
                  <Badge tone="indigo">Tier: {p.tierName}</Badge>
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl bg-slate-50 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Contributed leads</p>
                    <p className="mt-1 text-2xl font-black text-slate-900">{data.stats.totalLeads}</p>
                  </div>
                  <div className="rounded-xl bg-emerald-50/70 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">Approved leads</p>
                    <p className="mt-1 text-2xl font-black text-emerald-900">{data.stats.approvedLeads}</p>
                  </div>
                  <div className="rounded-xl bg-indigo-50/70 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-700">Successful unlocks</p>
                    <p className="mt-1 text-2xl font-black text-indigo-900">{data.stats.totalUnlocks}</p>
                  </div>
                  <div className="rounded-xl bg-amber-50/70 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-700">Pending approval</p>
                    <p className="mt-1 text-2xl font-black text-amber-900">{data.stats.pendingLeads}</p>
                  </div>
                </div>
                <div className="mt-5">
                  <h3 className="text-sm font-bold text-slate-800">Monthly earnings</h3>
                  {data.monthly.length === 0 ? (
                    <p className="mt-2 text-sm text-slate-500">No earnings yet. Commission is created only after a customer pays credits to unlock one of your approved leads.</p>
                  ) : (
                    <div className="mt-3 space-y-2">
                      {data.monthly.slice(-12).map((m) => (
                        <div key={m.month} className="flex items-center gap-3 text-xs">
                          <span className="w-16 shrink-0 font-mono text-slate-500">{m.month}</span>
                          <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
                            <div
                              className={`h-full rounded-full ${m.earningsUnits < 0 ? "bg-red-400" : "bg-indigo-500"}`}
                              style={{ width: `${Math.max(2, Math.min(100, (Math.abs(m.earningsUnits) / maxMonthly) * 100))}%` }}
                            />
                          </div>
                          <span className="w-20 shrink-0 text-right font-semibold text-slate-700">{formatUnits(m.earningsUnits)} cr</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                  Default commission is <strong>{formatBps(ref.defaultCommissionBps)}</strong> of paid unlock credits. Fractional credits: {ref.allowFractionalCredits ? "supported" : "rounded down to whole credits"}. Approval rule: {ref.commissionApprovalRequired ? "administrator approval required" : "auto-approved"}. Commission is calculated only on successful paid unlocks confirmed by the server. Uploading, submitting, approving, listing or previewing a lead never generates earnings.
                </div>
              </Card>

              <Card className="p-5">
                <h2 className="text-base font-bold text-slate-900">Tier and requirements</h2>
                <p className="mt-1 text-xs text-slate-500">Tiers are assigned by an administrator. Unverified activity never promotes a partner.</p>
                <div className="mt-4 space-y-2">
                  {data.tier.tiers.map((t) => (
                    <div key={t.id} className={`rounded-xl border p-3 text-sm ${t.current ? "border-indigo-300 bg-indigo-50/60" : "border-slate-200"}`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{t.name}</span>
                        <span className="text-xs font-semibold text-indigo-700">{formatBps(t.commissionBps)}</span>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {t.minApprovedLeads} approved leads · {t.minUnlocks} unlocks
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {t.current && <Badge tone="indigo">Current tier</Badge>}
                        {t.eligible && !t.current && <Badge tone="green">Eligible</Badge>}
                        {t.id === data.tier.eligibleTier && !t.current && <Badge tone="amber">Admin review suggested</Badge>}
                      </div>
                    </div>
                  ))}
                </div>
                {data.tier.eligibleUpgrade && (
                  <p className="mt-3 text-xs text-slate-500">You meet the configured requirements for a higher tier. Ask support to review your tier assignment.</p>
                )}
                <div className="mt-4 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                  <p><strong>Credit-to-INR rate:</strong> 1 credit = {formatPaiseToInr(ref.creditToInrPaise)}</p>
                  <p className="mt-1"><strong>Minimum withdrawal:</strong> {formatPaiseToInr(ref.minWithdrawalPaise)}</p>
                  <p className="mt-1"><strong>Data policy:</strong> {ref.dataSourceNotice}</p>
                </div>
              </Card>
            </div>
            <Card className="mt-4 p-5">
              <h2 className="text-base font-bold text-slate-900">Recent activity</h2>
              {data.ledger.length === 0 ? (
                <EmptyState icon={<ListChecks className="h-5 w-5" />} title="No earnings activity yet" body="Approved leads appear in customer search. Commission appears here only after a paid unlock." />
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[720px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Type</th>
                        <th className="py-2 pr-3">Lead</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3 text-right">Earnings (credits)</th>
                        <th className="py-2 text-right">INR</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.ledger.slice(0, 12).map((e) => (
                        <tr key={e.id} className="border-b border-slate-100">
                          <td className="py-2 pr-3 text-xs text-slate-500">{formatDate(e.createdAt, true)}</td>
                          <td className="py-2 pr-3">{txTypeLabel(e.type)}</td>
                          <td className="py-2 pr-3 font-mono text-xs text-slate-500">{e.leadId ? e.leadId.slice(0, 14) : "—"}</td>
                          <td className="py-2 pr-3"><Badge tone={partnerStatusTone(String(e.status)) as "green" | "amber" | "red" | "slate" | "indigo"}>{e.status}</Badge></td>
                          <td className="py-2 pr-3 text-right font-semibold text-slate-800">{formatUnits(e.partnerEarningsUnits)}</td>
                          <td className="py-2 text-right text-xs text-slate-500">{formatPaiseToInr((Number(e.amountPaise) || 0) || Math.floor(((Number(e.partnerEarningsUnits) || 0) * ref.creditToInrPaise) / 100))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </TabsContent>

          <TabsContent value="leads">
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">My submitted leads</h2>
                  <p className="mt-1 text-xs text-slate-500">Each approved lead keeps your original contributor attribution. Duplicate, rejected and suspended leads do not earn commission.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={!isActive || busy}>
                    <Upload className="h-4 w-4" /> Import CSV
                  </Button>
                  <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={onCsvSelected} />
                  <Button size="sm" onClick={() => setLeadOpen(true)} disabled={!isActive}>
                    <Plus className="h-4 w-4" /> Submit lead
                  </Button>
                </div>
              </div>
              {!isActive && <Alert tone="warning" className="mt-4">Lead submission opens after an administrator approves your partner account.</Alert>}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Select value={leadFilter} onChange={(e) => setLeadFilter(e.target.value)} className="w-48">
                  <option value="">All statuses</option>
                  <option value="submitted">Submitted</option>
                  <option value="under_review">Under Review</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                  <option value="duplicate">Duplicate</option>
                  <option value="suspended">Suspended</option>
                </Select>
                <span className="text-xs text-slate-500">{filteredLeads.length} of {data.leads.length} leads</span>
              </div>
              {filteredLeads.length === 0 ? (
                <div className="mt-4">
                  <EmptyState icon={<Users className="h-5 w-5" />} title="No leads yet" body="Submit a lead individually or import a CSV file. Include a truthful source of information for every row." />
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[920px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                        <th className="py-2 pr-3">Company / contact</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">Submitted</th>
                        <th className="py-2 pr-3 text-right">Unlocks</th>
                        <th className="py-2 pr-3 text-right">Earnings</th>
                        <th className="py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredLeads.map((l) => (
                        <tr key={l.id} className="border-b border-slate-100 align-top">
                          <td className="py-3 pr-3">
                            <p className="font-semibold text-slate-900">{l.companyName}</p>
                            <p className="text-xs text-slate-500">{l.contactName} · {l.jobTitle || "—"}</p>
                            <p className="text-[11px] text-slate-400">{l.email}{l.phone ? ` · ${l.phone}` : ""}</p>
                            {l.flagged && <Badge tone="amber" className="mt-1">Reported for review</Badge>}
                          </td>
                          <td className="py-3 pr-3">
                            <Badge tone={partnerStatusTone(l.status) as "green" | "amber" | "red" | "slate" | "indigo"}>{leadStatusLabel(l.status)}</Badge>
                            {l.statusReason && <p className="mt-1 max-w-[220px] text-[11px] text-slate-400">{l.statusReason}</p>}
                          </td>
                          <td className="py-3 pr-3 text-xs text-slate-500">{formatDate(l.submittedAt)}</td>
                          <td className="py-3 pr-3 text-right font-semibold">{l.unlocks}</td>
                          <td className="py-3 pr-3 text-right">
                            <span className="font-semibold text-slate-800">{formatUnits(l.earningsUnits)} credits</span>
                            <span className="block text-xs text-slate-400">{formatUnitsInr(l.earningsUnits, ref.creditToInrPaise)}</span>
                          </td>
                          <td className="py-3 text-right">
                            <Button size="sm" variant="ghost" onClick={() => { setFlagLead(l); setFlagReason(""); }}>
                              <Flag className="h-3.5 w-3.5" /> Report
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="mt-4 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
                CSV headers: companyName, website, industry, companySize, country, state, city, contactName, jobTitle, email, phone, linkedinUrl, source, description, category. Maximum 200 rows per import.
              </div>
            </Card>
          </TabsContent>

          <TabsContent value="earnings">
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-bold text-slate-900">Earnings history</h2>
                <Button size="sm" variant="outline" onClick={() => exportCsv("earnings")}><Download className="h-4 w-4" /> Export CSV</Button>
              </div>
              <div className="mt-4 overflow-x-auto">
                {data.ledger.length === 0 ? (
                  <EmptyState icon={<Coins className="h-5 w-5" />} title="No earnings transactions" body="Commission entries appear only after a successful paid unlock of your approved lead." />
                ) : (
                  <table className="w-full min-w-[900px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Type</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">Lead / unlock</th>
                        <th className="py-2 pr-3 text-right">Rate</th>
                        <th className="py-2 pr-3 text-right">Commission</th>
                        <th className="py-2 pr-3 text-right">Your earnings</th>
                        <th className="py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.ledger.map((e) => (
                        <tr key={e.id} className="border-b border-slate-100 align-top">
                          <td className="py-2 pr-3 text-xs text-slate-500">{formatDate(e.createdAt, true)}</td>
                          <td className="py-2 pr-3">
                            <p className="font-medium text-slate-800">{txTypeLabel(e.type)}</p>
                            {e.reason && <p className="max-w-[220px] text-[11px] text-slate-400">{e.reason}</p>}
                          </td>
                          <td className="py-2 pr-3"><Badge tone={partnerStatusTone(String(e.status)) as "green" | "amber" | "red" | "slate" | "indigo"}>{e.status}</Badge></td>
                          <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">{e.leadId || e.relatedId || "—"}</td>
                          <td className="py-2 pr-3 text-right text-xs">{e.commissionRateBps ? formatBps(e.commissionRateBps) : "—"}</td>
                          <td className="py-2 pr-3 text-right text-xs">{e.commissionUnits ? `${formatUnits(e.commissionUnits)} cr` : "—"}</td>
                          <td className="py-2 pr-3 text-right font-semibold text-slate-800">{formatUnits(e.partnerEarningsUnits)}</td>
                          <td className="py-2 text-right text-xs text-slate-500">
                            {e.amountPaise ? formatPaiseToInr(e.amountPaise) : formatPaiseToInr(Math.floor(((Number(e.partnerEarningsUnits) || 0) * ref.creditToInrPaise) / 100))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </Card>
          </TabsContent>

          <TabsContent value="withdrawals">
            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="p-5">
                <h2 className="text-base font-bold text-slate-900">Request a withdrawal</h2>
                <p className="mt-1 text-xs text-slate-500">Withdrawals are reviewed and paid manually by the V-Base team. No automatic bank or UPI payout is claimed.</p>
                <div className="mt-4 space-y-2 rounded-xl bg-slate-50 p-3 text-sm">
                  <div className="flex justify-between"><span className="text-slate-500">Available</span><strong>{formatPaiseToInr(w.availablePaise)}</strong></div>
                  <div className="flex justify-between"><span className="text-slate-500">Minimum</span><strong>{formatPaiseToInr(ref.minWithdrawalPaise)}</strong></div>
                  <div className="flex justify-between"><span className="text-slate-500">Conversion</span><strong>1 credit = {formatPaiseToInr(ref.creditToInrPaise)}</strong></div>
                </div>
                {!data.payoutConfigured && <Alert tone="warning" className="mt-3">Save your payout details before requesting a withdrawal.</Alert>}
                {!isActive && <Alert tone="warning" className="mt-3">Withdrawals open after partner approval.</Alert>}
                <form onSubmit={requestWithdrawal} className="mt-4 space-y-3">
                  <Field label="Amount (INR)" required hint="Enter an amount up to your available withdrawal balance.">
                    <Input inputMode="decimal" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} placeholder="500.00" />
                  </Field>
                  <Button type="submit" className="w-full" loading={busy} disabled={!isActive || w.frozen || !data.payoutConfigured || w.availablePaise <= 0}>
                    <IndianRupee className="h-4 w-4" /> Request withdrawal
                  </Button>
                </form>
              </Card>
              <Card className="p-5 lg:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-slate-900">Withdrawal history</h2>
                  <Button size="sm" variant="outline" onClick={() => exportCsv("withdrawals")}><Download className="h-4 w-4" /> Export CSV</Button>
                </div>
                {data.withdrawals.length === 0 ? (
                  <div className="mt-4">
                    <EmptyState icon={<Banknote className="h-5 w-5" />} title="No withdrawal requests" body="Request a withdrawal after your approved earnings reach the minimum threshold." />
                  </div>
                ) : (
                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full min-w-[600px] text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                          <th className="py-2 pr-3">Requested</th>
                          <th className="py-2 pr-3 text-right">Amount</th>
                          <th className="py-2 pr-3">Status</th>
                          <th className="py-2 pr-3">Payment reference</th>
                          <th className="py-2">Paid at</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.withdrawals.map((wd) => (
                          <tr key={wd.id} className="border-b border-slate-100">
                            <td className="py-2 pr-3 text-xs text-slate-500">{formatDate(wd.requestedAt, true)}</td>
                            <td className="py-2 pr-3 text-right font-semibold">{formatPaiseToInr(wd.amountPaise)}</td>
                            <td className="py-2 pr-3"><Badge tone={partnerStatusTone(wd.status) as "green" | "amber" | "red" | "slate" | "indigo"}>{wd.status}</Badge></td>
                            <td className="py-2 pr-3 text-xs">{wd.paymentReference || "—"}</td>
                            <td className="py-2 text-xs text-slate-500">{wd.paidAt ? formatDate(wd.paidAt, true) : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="payout">
            <div className="grid gap-4 lg:grid-cols-2">
              <Card className="p-5">
                <h2 className="text-base font-bold text-slate-900">Saved payout details</h2>
                <p className="mt-1 text-xs text-slate-500">Only masked details are shown here. Full payout details are visible only to authorized finance administrators when processing a withdrawal.</p>
                {data.payout ? (
                  <div className="mt-4 space-y-1 rounded-xl bg-slate-50 p-4 text-sm">
                    <p className="font-semibold text-slate-900">{data.payout.accountHolderName}</p>
                    <p className="text-slate-600 capitalize">Method: {data.payout.method === "upi" ? "UPI" : "Bank transfer"}</p>
                    {data.payout.method === "upi" ? (
                      <p className="font-mono text-slate-700">UPI: {data.payout.upiIdMasked}</p>
                    ) : (
                      <>
                        <p className="text-slate-700">{data.payout.bankName}</p>
                        <p className="font-mono text-slate-700">Account: {data.payout.accountNumberMasked}</p>
                        <p className="font-mono text-slate-500">IFSC: {data.payout.ifscMasked}</p>
                      </>
                    )}
                  </div>
                ) : (
                  <Alert tone="info" className="mt-4">No payout details saved yet. Add them before requesting a withdrawal.</Alert>
                )}
              </Card>
              <Card className="p-5">
                <h2 className="text-base font-bold text-slate-900">Update payout details</h2>
                <form onSubmit={savePayout} className="mt-4 space-y-3">
                  <Field label="Payout method" required>
                    <Select value={payoutForm.method} onChange={(e) => setPayoutForm((f) => ({ ...f, method: e.target.value }))}>
                      <option value="bank">Bank transfer</option>
                      <option value="upi">UPI</option>
                    </Select>
                  </Field>
                  <Field label="Account holder name" required>
                    <Input required value={payoutForm.accountHolderName} onChange={(e) => setPayoutForm((f) => ({ ...f, accountHolderName: e.target.value }))} />
                  </Field>
                  {payoutForm.method === "bank" ? (
                    <>
                      <Field label="Bank name" required>
                        <Input required value={payoutForm.bankName} onChange={(e) => setPayoutForm((f) => ({ ...f, bankName: e.target.value }))} />
                      </Field>
                      <Field label="Account number" required>
                        <Input required inputMode="numeric" value={payoutForm.accountNumber} onChange={(e) => setPayoutForm((f) => ({ ...f, accountNumber: e.target.value }))} />
                      </Field>
                      <Field label="IFSC code" required>
                        <Input required value={payoutForm.ifsc} onChange={(e) => setPayoutForm((f) => ({ ...f, ifsc: e.target.value.toUpperCase() }))} placeholder="HDFC0001234" />
                      </Field>
                    </>
                  ) : (
                    <Field label="UPI ID" required>
                      <Input required value={payoutForm.upiId} onChange={(e) => setPayoutForm((f) => ({ ...f, upiId: e.target.value }))} placeholder="name@bank" />
                    </Field>
                  )}
                  <Button type="submit" loading={busy}>
                    Save payout details
                  </Button>
                </form>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="support">
            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="p-5">
                <h2 className="text-base font-bold text-slate-900">Raise a support ticket</h2>
                <form onSubmit={createTicket} className="mt-4 space-y-3">
                  <Field label="Subject" required>
                    <Input required value={ticketSubject} onChange={(e) => setTicketSubject(e.target.value)} placeholder="Lead review question" />
                  </Field>
                  <Field label="Message" required>
                    <Textarea required rows={4} value={ticketMessage} onChange={(e) => setTicketMessage(e.target.value)} />
                  </Field>
                  <Button type="submit" loading={busy}><LifeBuoy className="h-4 w-4" /> Create ticket</Button>
                </form>
              </Card>
              <Card className="p-5 lg:col-span-2">
                <h2 className="text-base font-bold text-slate-900">My tickets</h2>
                {filteredTickets.length === 0 ? (
                  <div className="mt-4"><EmptyState icon={<LifeBuoy className="h-5 w-5" />} title="No support tickets" body="Ask about lead review, commissions, tiers or withdrawals." /></div>
                ) : (
                  <div className="mt-4 space-y-2">
                    {filteredTickets.map((t) => (
                      <button key={String(t.id)} onClick={() => openTicket(String(t.id))} className="block w-full rounded-xl border border-slate-200 p-3 text-left hover:border-indigo-300 hover:bg-indigo-50/40">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-semibold text-slate-900">{String(t.subject)}</p>
                          <Badge tone={t.status === "closed" ? "slate" : "indigo"}>{String(t.status).replace("_", " ")}</Badge>
                        </div>
                        <p className="mt-1 text-xs text-slate-400">{formatDate(t.updatedAt, true)}</p>
                      </button>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </TabsContent>
        </Tabs>
      </main>

      <Modal
        open={leadOpen}
        onOpenChange={setLeadOpen}
        title="Submit a business lead"
        description={`Contributor ID: ${p.id} · Submission date: ${formatDate(new Date().toISOString())}`}
        wide
        footer={
          <>
            <Button variant="outline" onClick={() => setLeadOpen(false)}>Cancel</Button>
            <Button loading={busy} onClick={submitLead} disabled={!leadDecl.source || !leadDecl.privacy || !leadDecl.prohibited}>
              <Send className="h-4 w-4" /> Submit lead for review
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Alert tone="info">{ref.dataSourceNotice}</Alert>
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              ["companyName", "Company name", true],
              ["website", "Website", false],
              ["industry", "Industry", false],
              ["companySize", "Company size", false],
              ["country", "Country", false],
              ["state", "State", false],
              ["city", "City", false],
              ["contactName", "Contact person name", true],
              ["jobTitle", "Job title", false],
              ["email", "Business email", true],
              ["phone", "Business phone", false],
              ["linkedinUrl", "LinkedIn profile", false],
              ["source", "Source of information", true],
              ["category", "Lead category (optional)", false],
            ] as Array<[keyof typeof EMPTY_LEAD, string, boolean]>).map(([key, label, required]) => (
              <Field key={key} label={label} required={required}>
                <Input
                  type={key === "email" ? "email" : "text"}
                  required={required}
                  value={leadForm[key]}
                  onChange={(e) => setLeadForm((f) => ({ ...f, [key]: e.target.value }))}
                  placeholder={key === "source" ? "e.g. Public company directory, referral, event" : ""}
                />
              </Field>
            ))}
          </div>
          <Field label="Lead description">
            <Textarea rows={3} value={leadForm.description} onChange={(e) => setLeadForm((f) => ({ ...f, description: e.target.value }))} />
          </Field>
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={leadDecl.source} onChange={(e) => setLeadDecl((d) => ({ ...d, source: e.target.checked }))} className="mt-0.5 h-4 w-4" />
              <span>I declare that I collected this information lawfully and the source above is truthful.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={leadDecl.privacy} onChange={(e) => setLeadDecl((d) => ({ ...d, privacy: e.target.checked }))} className="mt-0.5 h-4 w-4" />
              <span>I have read the privacy notice and understand how V-Base uses this lead data.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={leadDecl.prohibited} onChange={(e) => setLeadDecl((d) => ({ ...d, prohibited: e.target.checked }))} className="mt-0.5 h-4 w-4" />
              <span>This lead does not contain stolen, unlawfully obtained, misleading, personal or prohibited data.</span>
            </label>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(flagLead)}
        onOpenChange={(open) => { if (!open) setFlagLead(null); }}
        title="Report a lead for review"
        description="Ask the V-Base review team to check this lead. Suspicious or incorrect leads can be suspended."
        footer={
          <>
            <Button variant="outline" onClick={() => setFlagLead(null)}>Cancel</Button>
            <Button loading={busy} disabled={flagReason.trim().length < 3} onClick={submitFlag}>Send report</Button>
          </>
        }
      >
        <Field label="Reason" required>
          <Textarea rows={3} value={flagReason} onChange={(e) => setFlagReason(e.target.value)} placeholder="Explain what needs review." />
        </Field>
      </Modal>

      <Modal
        open={ticketModalOpen}
        onOpenChange={setTicketModalOpen}
        title={String(ticketDetail?.ticket.subject || "Support ticket")}
        description={`Status: ${String(ticketDetail?.ticket.status || "").replace("_", " ")}`}
        wide
      >
        <div className="space-y-3">
          {(ticketDetail?.messages || []).map((m) => (
            <div key={String(m.id)} className={`rounded-xl p-3 text-sm ${m.authorType === "admin" ? "bg-indigo-50" : "bg-slate-50"}`}>
              <p className="text-xs font-semibold text-slate-600">{String(m.authorName || m.authorType)} · {formatDate(m.createdAt, true)}</p>
              <p className="mt-1 whitespace-pre-wrap text-slate-800">{String(m.body || "")}</p>
            </div>
          ))}
          {ticketDetail?.ticket.status !== "closed" && (
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <Textarea rows={3} value={ticketReply} onChange={(e) => setTicketReply(e.target.value)} placeholder="Write a reply…" />
              <Button loading={busy} disabled={!ticketReply.trim()} onClick={replyTicket}>Send reply</Button>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}


