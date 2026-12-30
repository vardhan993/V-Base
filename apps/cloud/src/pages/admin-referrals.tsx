import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowLeft,
  Banknote,
  Coins,
  Download,
  IndianRupee,
  LifeBuoy,
  ListChecks,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Snowflake,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { api, downloadAndSave } from "@/lib/api";
import { toast } from "@/lib/toast";
import { createRequestGate, useDebouncedValue } from "@/lib/useDebouncedValue";
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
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
  creditsToUnits,
  formatBps,
  formatPaiseToInr,
  formatUnits,
  inrToPaise,
  leadStatusLabel,
  partnerStatusTone,
  paiseToInrInput,
  percentToBps,
  txTypeLabel,
  unitsToCreditsInput,
} from "@/lib/referral";

interface OverviewStats {
  partnersTotal: number;
  partnersActive: number;
  partnersPending: number;
  partnersSuspended: number;
  partnersRejected: number;
  totalSubmittedLeads: number;
  pendingReviewLeads: number;
  approvedLeads: number;
  rejectedLeads: number;
  duplicateLeads: number;
  suspendedLeads: number;
  flaggedLeads: number;
  totalContactUnlocks: number;
  totalCreditsBurned: number;
  grossContributorCommissionsUnits: number;
  reversedCommissionsUnits: number;
  netContributorCommissionsUnits: number;
  totalPlatformRetainedUnits: number;
  pendingEarningsUnits: number;
  approvedEarningsUnits: number;
  availableEarningsUnits: number;
  paidUnits: number;
  reversedUnits: number;
  withdrawalRequestsPending: number;
  withdrawalRequestsTotal: number;
  totalPaidWithdrawalsPaise: number;
  pendingWithdrawalsPaise: number;
}

interface AdminConfigResponse {
  companyName: string;
  supportEmail: string;
  supportHours: string;
  referral: ReferralConfig;
  [key: string]: unknown;
}

interface PartnerRow extends Record<string, unknown> {
  id: string;
  name: string;
  email: string;
  partnerCode: string;
  status: string;
  tier: string;
  appliedAt: string;
  stats: Record<string, number>;
  wallet: Record<string, number | string | boolean>;
  payout?: Record<string, unknown> | null;
  eligibleTier?: string;
}

interface LeadRow extends Record<string, unknown> {
  id: string;
  status: string;
  companyName: string;
  contactName: string;
  email: string;
  contributorName?: string;
  contributorId?: string;
  submittedAt: string;
  unlocks?: number;
  earningsUnits?: number;
  flagged?: boolean;
}

interface WithdrawalRow extends Record<string, unknown> {
  id: string;
  partnerId: string;
  partnerName?: string;
  partnerCode?: string;
  amountPaise: number;
  status: string;
  requestedAt: string;
  payoutSummary?: Record<string, unknown> | null;
  paymentReference?: string;
  paidAt?: string;
}

interface CommissionRow extends Record<string, unknown> {
  id: string;
  partnerId: string;
  partnerName?: string;
  partnerCode?: string;
  commissionStatus?: string;
  commissionUnits?: number;
  creditsDeducted?: number;
  commissionRateBps?: number;
  partnerEarningsUnits?: number;
  createdAt: string;
}

interface ConfigForm {
  enabled: boolean;
  approvalRequired: boolean;
  allowFractional: boolean;
  defaultPct: string;
  minCredits: string;
  maxCredits: string;
  inrPerCredit: string;
  minWithdrawalInr: string;
  notice: string;
  categoryRates: Array<{ category: string; pct: string }>;
  tiers: Array<{ id: string; name: string; minApprovedLeads: string; minUnlocks: string; pct: string }>;
}

function formFromConfig(ref: ReferralConfig): ConfigForm {
  return {
    enabled: ref.enabled,
    approvalRequired: ref.commissionApprovalRequired,
    allowFractional: ref.allowFractionalCredits,
    defaultPct: String(ref.defaultCommissionBps / 100),
    minCredits: unitsToCreditsInput(ref.minCommissionUnits),
    maxCredits: ref.maxCommissionUnits === null ? "" : unitsToCreditsInput(ref.maxCommissionUnits),
    inrPerCredit: paiseToInrInput(ref.creditToInrPaise),
    minWithdrawalInr: paiseToInrInput(ref.minWithdrawalPaise),
    notice: ref.dataSourceNotice,
    categoryRates: Object.entries(ref.categoryRates || {}).map(([category, bps]) => ({ category, pct: String(bps / 100) })),
    tiers: ref.tiers.map((t) => ({
      id: t.id,
      name: t.name,
      minApprovedLeads: String(t.minApprovedLeads),
      minUnlocks: String(t.minUnlocks),
      pct: String(t.commissionBps / 100),
    })),
  };
}

export function AdminReferralPage() {
  const [tab, setTab] = useState("overview");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [overview, setOverview] = useState<{ stats: OverviewStats; referral: ReferralConfig; recentAudit: Array<Record<string, unknown>> } | null>(null);
  const [, setConfig] = useState<AdminConfigResponse | null>(null);
  const [configForm, setConfigForm] = useState<ConfigForm | null>(null);

  const [partners, setPartners] = useState<PartnerRow[]>([]);
  const [partnerSearch, setPartnerSearch] = useState("");
  const [partnerStatus, setPartnerStatus] = useState("");
  const [partnerDetail, setPartnerDetail] = useState<Record<string, unknown> | null>(null);
  const [partnerDetailOpen, setPartnerDetailOpen] = useState(false);

  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [leadSearch, setLeadSearch] = useState("");
  const [leadStatus, setLeadStatus] = useState("");
  const [leadDetail, setLeadDetail] = useState<Record<string, unknown> | null>(null);
  const [leadModalOpen, setLeadModalOpen] = useState(false);

  const [commissions, setCommissions] = useState<CommissionRow[]>([]);
  const [commissionFilter, setCommissionFilter] = useState("pending");

  const [withdrawals, setWithdrawals] = useState<WithdrawalRow[]>([]);
  const [withdrawalStatus, setWithdrawalStatus] = useState("");
  const [withdrawalDetail, setWithdrawalDetail] = useState<Record<string, unknown> | null>(null);
  const [withdrawalModalOpen, setWithdrawalModalOpen] = useState(false);

  const [analytics, setAnalytics] = useState<Record<string, unknown> | null>(null);
  const [customerRows, setCustomerRows] = useState<Array<Record<string, unknown>>>([]);
  const [customerSummary, setCustomerSummary] = useState<Record<string, unknown> | null>(null);
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerStatus, setCustomerStatus] = useState("");
  const debouncedPartnerSearch = useDebouncedValue(partnerSearch, 300);
  const debouncedLeadSearch = useDebouncedValue(leadSearch, 300);
  const debouncedCustomerSearch = useDebouncedValue(customerSearch, 300);
  const partnersGate = useRef(createRequestGate()).current;
  const leadsGate = useRef(createRequestGate()).current;
  const customersGate = useRef(createRequestGate()).current;

  const [tickets, setTickets] = useState<Array<Record<string, unknown>>>([]);
  const [ticketDetail, setTicketDetail] = useState<{ ticket: Record<string, unknown>; messages: Array<Record<string, unknown>> } | null>(null);
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [ticketReply, setTicketReply] = useState("");
  const [ticketStatus, setTicketStatus] = useState("in_progress");

  const [payoutFull, setPayoutFull] = useState<Record<string, unknown> | null>(null);
  const [payoutModalOpen, setPayoutModalOpen] = useState(false);

  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustForm, setAdjustForm] = useState({ partnerId: "", action: "grant", credits: "", reason: "" });

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [ov, cfg] = await Promise.all([
        api.get<{ stats: OverviewStats; referral: ReferralConfig; recentAudit: Array<Record<string, unknown>> }>("/admin/referrals/overview"),
        api.get<{ config: AdminConfigResponse }>("/admin/config"),
      ]);
      setOverview(ov);
      setConfig(cfg.config);
      setConfigForm(formFromConfig(cfg.config.referral));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the referral control center.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadPartners = useCallback(async () => {
    const requestId = partnersGate.next();
    try {
      const params = new URLSearchParams();
      if (debouncedPartnerSearch.trim()) params.set("q", debouncedPartnerSearch.trim());
      if (partnerStatus) params.set("status", partnerStatus);
      const res = await api.get<{ partners: PartnerRow[] }>(`/admin/partners${params.toString() ? `?${params.toString()}` : ""}`);
      if (partnersGate.isCurrent(requestId)) setPartners(res.partners || []);
    } catch (err) {
      if (partnersGate.isCurrent(requestId)) toast(err instanceof Error ? err.message : "Could not load partners.", "error");
    }
  }, [debouncedPartnerSearch, partnerStatus, partnersGate]);

  const loadLeads = useCallback(async () => {
    const requestId = leadsGate.next();
    try {
      const params = new URLSearchParams();
      if (debouncedLeadSearch.trim()) params.set("q", debouncedLeadSearch.trim());
      if (leadStatus) params.set("status", leadStatus);
      const res = await api.get<{ leads: LeadRow[] }>(`/admin/partner-leads${params.toString() ? `?${params.toString()}` : ""}`);
      if (leadsGate.isCurrent(requestId)) setLeads(res.leads || []);
    } catch (err) {
      if (leadsGate.isCurrent(requestId)) toast(err instanceof Error ? err.message : "Could not load leads.", "error");
    }
  }, [debouncedLeadSearch, leadStatus, leadsGate]);

  const loadCommissions = useCallback(async () => {
    try {
      const params = commissionFilter ? `?status=${encodeURIComponent(commissionFilter)}` : "";
      const res = await api.get<{ commissions: CommissionRow[] }>(`/admin/commissions${params}`);
      setCommissions(res.commissions || []);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load commissions.", "error");
    }
  }, [commissionFilter]);

  const loadWithdrawals = useCallback(async () => {
    try {
      const res = await api.get<{ withdrawals: WithdrawalRow[] }>(`/admin/withdrawals${withdrawalStatus ? `?status=${encodeURIComponent(withdrawalStatus)}` : ""}`);
      setWithdrawals(res.withdrawals || []);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load withdrawals.", "error");
    }
  }, [withdrawalStatus]);

  const loadAnalytics = useCallback(async () => {
    try {
      const res = await api.get<Record<string, unknown>>("/admin/referrals/analytics");
      setAnalytics(res);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load analytics.", "error");
    }
  }, []);

  const loadCustomers = useCallback(async () => {
    const requestId = customersGate.next();
    try {
      const params = new URLSearchParams();
      if (debouncedCustomerSearch.trim()) params.set("q", debouncedCustomerSearch.trim());
      if (customerStatus) params.set("status", customerStatus);
      const [rows, summary] = await Promise.all([
        api.get<{ customers: Array<Record<string, unknown>> }>(`/admin/referrals/customers${params.toString() ? `?${params.toString()}` : ""}`),
        api.get<Record<string, unknown>>("/admin/referrals/customer-summary"),
      ]);
      if (!customersGate.isCurrent(requestId)) return;
      setCustomerRows(rows.customers || []);
      setCustomerSummary(summary);
    } catch (err) {
      if (customersGate.isCurrent(requestId)) toast(err instanceof Error ? err.message : "Could not load referred customers.", "error");
    }
  }, [debouncedCustomerSearch, customerStatus, customersGate]);

  const loadTickets = useCallback(async () => {
    try {
      const res = await api.get<{ tickets: Array<Record<string, unknown>> }>("/admin/partner-tickets");
      setTickets(res.tickets || []);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load tickets.", "error");
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (tab === "partners") void loadPartners();
    if (tab === "leads") void loadLeads();
    if (tab === "commissions") void loadCommissions();
    if (tab === "withdrawals") void loadWithdrawals();
    if (tab === "analytics") void loadAnalytics();
    if (tab === "customers") void loadCustomers();
    if (tab === "tickets") void loadTickets();
  }, [tab, loadPartners, loadLeads, loadCommissions, loadWithdrawals, loadAnalytics, loadCustomers, loadTickets]);

  const refreshAll = async () => {
    await loadOverview();
    if (tab === "partners") await loadPartners();
    if (tab === "leads") await loadLeads();
    if (tab === "commissions") await loadCommissions();
    if (tab === "withdrawals") await loadWithdrawals();
    if (tab === "analytics") await loadAnalytics();
    if (tab === "customers") await loadCustomers();
    if (tab === "tickets") await loadTickets();
  };

  const exportCsv = async (type: string) => {
    try {
      await downloadAndSave(`/admin/referrals/export?type=${type}`, `vbase-referrals-${type}.csv`);
      toast("Export downloaded.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Export failed.", "error");
    }
  };

  const openPartner = async (id: string) => {
    try {
      const res = await api.get<Record<string, unknown>>(`/admin/partners/${id}`);
      setPartnerDetail(res);
      setPartnerDetailOpen(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load partner.", "error");
    }
  };

  const editPartnerProfile = async (partner: Record<string, unknown>) => {
    const name = window.prompt("Corrected partner display name (leave unchanged to keep):", String(partner.name || ""));
    if (name === null) return;
    const code = window.prompt("Corrected public partner code (3-24 letters, numbers, - or _):", String(partner.partnerCode || ""));
    if (code === null) return;
    setBusy(true);
    try {
      const body: Record<string, string> = {};
      if (name.trim() && name.trim() !== String(partner.name || "")) body.name = name.trim();
      if (code.trim() && code.trim() !== String(partner.partnerCode || "")) body.partnerCode = code.trim();
      if (Object.keys(body).length === 0) {
        toast("No profile changes entered.", "info");
        return;
      }
      await api.patch(`/admin/partners/${String(partner.id)}/profile`, body);
      toast("Partner display profile corrected. Internal IDs and financial history are unchanged.", "success");
      await openPartner(String(partner.id));
      await loadOverview();
      await loadPartners();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update partner profile.", "error");
    } finally {
      setBusy(false);
    }
  };

  const changePartnerStatus = async (id: string, status: "active" | "rejected" | "suspended") => {
    let reason = "";
    if (status === "rejected" || status === "suspended") {
      const value = window.prompt(`${status === "rejected" ? "Reason for rejection" : "Reason for suspension"}:`);
      if (value === null) return;
      reason = value.trim();
      if (reason.length < 3) {
        toast("Enter a reason with at least 3 characters.", "error");
        return;
      }
    }
    setBusy(true);
    try {
      await api.patch(`/admin/partners/${id}/status`, { status, reason });
      toast(`Partner status changed to ${status}.`, "success");
      await loadOverview();
      await loadPartners();
      if (partnerDetailOpen && partnerDetail?.partner && (partnerDetail.partner as { id?: string }).id === id) await openPartner(id);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not change partner status.", "error");
    } finally {
      setBusy(false);
    }
  };

  const changeTier = async (id: string, tier: string) => {
    const reason = window.prompt("Reason for the tier change (optional):") || "";
    setBusy(true);
    try {
      await api.patch(`/admin/partners/${id}/tier`, { tier, reason });
      toast("Partner tier updated for future eligible unlocks.", "success");
      await openPartner(id);
      await loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update tier.", "error");
    } finally {
      setBusy(false);
    }
  };

  const toggleFreeze = async (partner: Record<string, unknown>, frozen: boolean) => {
    const reason = window.prompt(`${frozen ? "Reason for freezing the wallet" : "Reason for unfreezing the wallet"}:`);
    if (reason === null) return;
    if (reason.trim().length < 3) {
      toast("Enter a reason with at least 3 characters.", "error");
      return;
    }
    setBusy(true);
    try {
      await api.post(`/admin/partners/${String(partner.id)}/wallet/freeze`, { frozen, reason: reason.trim() });
      toast(frozen ? "Partner wallet frozen." : "Partner wallet unfrozen.", "success");
      await openPartner(String(partner.id));
      await loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update wallet freeze.", "error");
    } finally {
      setBusy(false);
    }
  };

  const submitAdjust = async () => {
    const units = creditsToUnits(adjustForm.credits);
    if (!Number.isFinite(units) || units <= 0) {
      toast("Enter a positive credit amount with up to 2 decimals.", "error");
      return;
    }
    if (adjustForm.reason.trim().length < 3) {
      toast("Enter a reason with at least 3 characters.", "error");
      return;
    }
    setBusy(true);
    try {
      await api.post(`/admin/partners/${adjustForm.partnerId}/wallet/adjust`, {
        action: adjustForm.action,
        units,
        reason: adjustForm.reason.trim(),
      });
      toast("Partner wallet adjusted with an audit entry.", "success");
      setAdjustOpen(false);
      setAdjustForm({ partnerId: "", action: "grant", credits: "", reason: "" });
      if (partnerDetailOpen && partnerDetail?.partner) await openPartner(String((partnerDetail.partner as { id?: string }).id || ""));
      await loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Adjustment failed.", "error");
    } finally {
      setBusy(false);
    }
  };

  const approveCommission = async (partnerId: string, entryId: string) => {
    setBusy(true);
    try {
      await api.post(`/admin/partners/${partnerId}/commissions/${entryId}/approve`, { reason: "Approved in referral control center" });
      toast("Commission approved.", "success");
      await loadCommissions();
      await loadOverview();
      if (partnerDetailOpen) await openPartner(partnerId);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not approve commission.", "error");
    } finally {
      setBusy(false);
    }
  };

  const viewPartnerPayout = async (id: string) => {
    try {
      const res = await api.get<{ configured: boolean; payout: Record<string, unknown> | null }>(`/admin/partners/${id}/payout`);
      setPayoutFull({ partnerId: id, ...(res.payout || {}), configured: res.configured });
      setPayoutModalOpen(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load payout details.", "error");
    }
  };

  const openLead = async (id: string) => {
    try {
      const res = await api.get<Record<string, unknown>>(`/admin/partner-leads/${id}`);
      setLeadDetail(res);
      setLeadModalOpen(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load lead.", "error");
    }
  };

  const changeLeadStatus = async (id: string, status: string, presetReason = "") => {
    let reason = presetReason;
    if (!reason && ["rejected", "suspended", "duplicate", "under_review"].includes(status)) {
      const value = window.prompt(`Reason for marking this lead ${leadStatusLabel(status).toLowerCase()}:`);
      if (value === null) return;
      reason = value.trim();
    }
    setBusy(true);
    try {
      await api.patch(`/admin/partner-leads/${id}`, { status, reason });
      toast(`Lead status changed to ${leadStatusLabel(status)}.`, "success");
      await loadLeads();
      await loadOverview();
      if (leadModalOpen) await openLead(id);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update lead.", "info");
      await loadLeads();
      await loadOverview();
      if (leadModalOpen) await openLead(id).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const openWithdrawal = async (id: string) => {
    try {
      const res = await api.get<Record<string, unknown>>(`/admin/withdrawals/${id}`);
      setWithdrawalDetail(res);
      setWithdrawalModalOpen(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load withdrawal.", "error");
    }
  };

  const updateWithdrawal = async (id: string, status: string) => {
    let paymentReference = "";
    let reason = "";
    if (status === "paid") {
      const ref = window.prompt("Payment reference (bank/UPI transaction reference):");
      if (!ref || ref.trim().length < 2) {
        toast("A payment reference is required to mark a withdrawal paid.", "error");
        return;
      }
      paymentReference = ref.trim();
    }
    if (["rejected", "failed"].includes(status)) {
      const value = window.prompt("Reason:");
      if (value === null) return;
      reason = value.trim();
      if (reason.length < 3) {
        toast("Enter a reason with at least 3 characters.", "error");
        return;
      }
    }
    setBusy(true);
    try {
      await api.patch(`/admin/withdrawals/${id}`, { status, reason, paymentReference });
      toast(`Withdrawal marked ${status}.`, "success");
      await loadWithdrawals();
      await loadOverview();
      if (withdrawalModalOpen) await openWithdrawal(id);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update withdrawal.", "error");
    } finally {
      setBusy(false);
    }
  };

  const correctAttribution = async (orgId: string, currentPartnerId: string) => {
    const partnerId = window.prompt("New partner ID (leave blank to remove attribution):", currentPartnerId || "");
    if (partnerId === null) return;
    const reason = window.prompt("Reason for attribution correction:");
    if (!reason || reason.trim().length < 3) {
      toast("A reason with at least 3 characters is required.", "error");
      return;
    }
    setBusy(true);
    try {
      await api.patch(`/admin/referrals/attribution/${orgId}`, { partnerId: partnerId.trim() || null, reason: reason.trim() });
      toast("Attribution corrected with audit entry.", "success");
      await loadCustomers();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not correct attribution.", "error");
    } finally {
      setBusy(false);
    }
  };

  const openTicket = async (id: string) => {
    try {
      const res = await api.get<{ ticket: Record<string, unknown>; messages: Array<Record<string, unknown>> }>(`/admin/partner-tickets/${id}`);
      setTicketDetail(res);
      setTicketReply("");
      setTicketStatus(String(res.ticket.status || "in_progress") === "open" ? "in_progress" : String(res.ticket.status || "in_progress"));
      setTicketModalOpen(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load ticket.", "error");
    }
  };

  const replyTicket = async () => {
    if (!ticketDetail) return;
    setBusy(true);
    try {
      await api.post(`/admin/partner-tickets/${String(ticketDetail.ticket.id)}/reply`, { body: ticketReply.trim(), status: ticketStatus });
      toast("Reply sent.", "success");
      await openTicket(String(ticketDetail.ticket.id));
      await loadTickets();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not reply.", "error");
    } finally {
      setBusy(false);
    }
  };

  const saveConfig = async () => {
    if (!configForm) return;
    const defaultBps = percentToBps(configForm.defaultPct);
    const minUnits = creditsToUnits(configForm.minCredits || "0");
    const maxUnits = configForm.maxCredits.trim() === "" ? null : creditsToUnits(configForm.maxCredits);
    const creditToInrPaise = inrToPaise(configForm.inrPerCredit);
    const minWithdrawalPaise = inrToPaise(configForm.minWithdrawalInr);
    if (![defaultBps, minUnits, creditToInrPaise, minWithdrawalPaise].every(Number.isFinite) || (maxUnits !== null && !Number.isFinite(maxUnits))) {
      toast("Check the commission, credit and INR numeric fields.", "error");
      return;
    }
    if (defaultBps < 0 || defaultBps > 5000 || minUnits < 0 || creditToInrPaise <= 0 || minWithdrawalPaise < 0) {
      toast("Commission must be between 0% and 50% so every referred sale stays profitable.", "error");
      return;
    }
    if (creditToInrPaise > 500) {
      toast("Credit-to-INR value must be INR 5 or less per credit so every plan and extra credit stays profitable after partner commissions.", "error");
      return;
    }
    const categoryRates: Record<string, number> = {};
    for (const row of configForm.categoryRates) {
      const key = row.category.trim();
      if (!key) continue;
      const bps = percentToBps(row.pct);
      if (!Number.isFinite(bps) || bps < 0 || bps > 5000) {
        toast(`Commission for category ${key} must be between 0% and 50%.`, "error");
        return;
      }
      categoryRates[key] = bps;
    }
    const tiers: PartnerTierDef[] = [];
    for (const row of configForm.tiers) {
      const id = row.id.trim().toLowerCase();
      const name = row.name.trim();
      const bps = percentToBps(row.pct);
      const minApprovedLeads = Number(row.minApprovedLeads);
      const minUnlocks = Number(row.minUnlocks);
      if (!id || !name || !Number.isFinite(bps) || bps < 0 || bps > 5000 || !Number.isInteger(minApprovedLeads) || minApprovedLeads < 0 || !Number.isInteger(minUnlocks) || minUnlocks < 0) {
        toast("Check the tier fields. Commission must be 0-50% and requirements must be whole numbers.", "error");
        return;
      }
      tiers.push({ id, name, minApprovedLeads, minUnlocks, commissionBps: bps });
    }
    if (tiers.length === 0) {
      toast("Add at least one partner tier.", "error");
      return;
    }
    setBusy(true);
    try {
      const res = await api.put<{ config: AdminConfigResponse }>("/admin/config", {
        referral: {
          enabled: configForm.enabled,
          defaultCommissionBps: defaultBps,
          tiers,
          categoryRates,
          minCommissionUnits: minUnits,
          maxCommissionUnits: maxUnits,
          allowFractionalCredits: configForm.allowFractional,
          creditToInrPaise,
          minWithdrawalPaise,
          commissionApprovalRequired: configForm.approvalRequired,
          dataSourceNotice: configForm.notice.trim(),
        },
      });
      setConfig(res.config);
      setConfigForm(formFromConfig(res.config.referral));
      toast("Referral configuration saved. New rates apply only to future eligible unlocks.", "success");
      await loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save referral configuration.", "error");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !overview) return <PageLoader label="Loading referral control center…" />;
  if (!overview || !configForm) {
    return <Alert tone="error" title="Referral control center unavailable">{error || "Could not load the referral control center."}</Alert>;
  }

  const stats = overview.stats;
  const selectedPartner = partnerDetail ? (partnerDetail.partner as PartnerRow & { payout?: Record<string, unknown> | null }) : null;
  const selectedDetailLedger = (partnerDetail?.ledger as Array<Record<string, unknown>>) || [];
  const approvalRefs = new Set(selectedDetailLedger.filter((e) => e.type === "commission_approval").map((e) => String(e.relatedId || "")));
  const reversalRefs = new Set(selectedDetailLedger.filter((e) => e.type === "reversal" && e.reverses).map((e) => String(e.reverses || "")));
  const pendingComms = selectedDetailLedger.filter(
    (e) => e.type === "contributor_commission" && e.status !== "approved" && !approvalRefs.has(String(e.id)) && !reversalRefs.has(String(e.id))
  );

  return (
    <div className="min-h-screen bg-slate-50 pb-10">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:py-8">
        <div className="mb-2">
          <Link to="/admin" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Super Admin
          </Link>
        </div>
        <PageHeader
          title="Referral & Earnings Control Center"
          subtitle="Manage partners, lead review, attribution, commissions, wallets, withdrawals and financial reports."
          actions={
            <>
              <Button variant="outline" size="sm" onClick={() => exportCsv("partners")}><Download className="h-4 w-4" /> Partners CSV</Button>
              <Button variant="outline" size="sm" onClick={() => exportCsv("leads")}><Download className="h-4 w-4" /> Leads CSV</Button>
              <Button variant="outline" size="sm" onClick={() => exportCsv("commissions")}><Download className="h-4 w-4" /> Commissions CSV</Button>
              <Button size="sm" onClick={refreshAll} loading={busy}><RefreshCw className="h-4 w-4" /> Refresh</Button>
            </>
          }
        />

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="w-full overflow-x-auto">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="partners">Partners</TabsTrigger>
            <TabsTrigger value="leads">Lead review</TabsTrigger>
            <TabsTrigger value="commissions">Commissions</TabsTrigger>
            <TabsTrigger value="withdrawals">Withdrawals</TabsTrigger>
            <TabsTrigger value="analytics">Analytics & reports</TabsTrigger>
            <TabsTrigger value="customers">Referred customers</TabsTrigger>
            <TabsTrigger value="config">Commission & tiers</TabsTrigger>
            <TabsTrigger value="tickets">Support tickets</TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard label="Total partners" value={stats.partnersTotal} hint={`${stats.partnersActive} active · ${stats.partnersSuspended} suspended`} icon={<Users className="h-4 w-4" />} />
              <StatCard label="Pending partner approvals" value={stats.partnersPending} hint="Approve before publishing leads" icon={<ShieldAlert className="h-4 w-4" />} />
              <StatCard label="Submitted leads" value={stats.totalSubmittedLeads} hint={`${stats.approvedLeads} approved · ${stats.pendingReviewLeads} waiting review`} icon={<ListChecks className="h-4 w-4" />} />
              <StatCard label="Total contact unlocks" value={stats.totalContactUnlocks} hint={`${stats.totalCreditsBurned} credits burned`} icon={<TrendingUp className="h-4 w-4" />} />
              <StatCard label="Contributor commissions" value={`${formatUnits(stats.netContributorCommissionsUnits)} cr`} hint={`Gross ${formatUnits(stats.grossContributorCommissionsUnits)} · Reversed ${formatUnits(stats.reversedCommissionsUnits)}`} icon={<Coins className="h-4 w-4" />} />
              <StatCard label="Platform retained credits" value={`${formatUnits(stats.totalPlatformRetainedUnits)} cr`} hint="Net of commission reversals" icon={<Wallet className="h-4 w-4" />} />
              <StatCard label="Pending earnings" value={`${formatUnits(stats.pendingEarningsUnits)} cr`} hint="Awaiting admin commission approval" icon={<IndianRupee className="h-4 w-4" />} />
              <StatCard label="Withdrawal requests" value={stats.withdrawalRequestsPending} hint={`${formatPaiseToInr(stats.totalPaidWithdrawalsPaise)} already paid`} icon={<Banknote className="h-4 w-4" />} />
            </div>
            <div className="mt-4 grid gap-4 lg:grid-cols-3">
              <Card className="p-5 lg:col-span-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">Queue summary</h2>
                  <Button size="sm" variant="outline" onClick={() => setTab("partners")}>Open partners</Button>
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                  <div className="rounded-xl bg-amber-50 p-3"><p className="text-[11px] font-semibold uppercase text-amber-700">Pending partners</p><p className="mt-1 text-2xl font-black text-amber-900">{stats.partnersPending}</p></div>
                  <div className="rounded-xl bg-indigo-50 p-3"><p className="text-[11px] font-semibold uppercase text-indigo-700">Leads in review</p><p className="mt-1 text-2xl font-black text-indigo-900">{stats.pendingReviewLeads}</p></div>
                  <div className="rounded-xl bg-red-50 p-3"><p className="text-[11px] font-semibold uppercase text-red-700">Flagged leads</p><p className="mt-1 text-2xl font-black text-red-900">{stats.flaggedLeads}</p></div>
                  <div className="rounded-xl bg-emerald-50 p-3"><p className="text-[11px] font-semibold uppercase text-emerald-700">Available earnings</p><p className="mt-1 text-2xl font-black text-emerald-900">{formatUnits(stats.availableEarningsUnits)} cr</p></div>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => { setTab("leads"); setLeadStatus(""); }}>Review leads</Button>
                  <Button size="sm" variant="outline" onClick={() => { setTab("commissions"); setCommissionFilter("pending"); }}>Approve commissions</Button>
                  <Button size="sm" variant="outline" onClick={() => { setTab("withdrawals"); setWithdrawalStatus("pending"); }}>Process withdrawals</Button>
                  <Button size="sm" variant="outline" onClick={() => setTab("analytics")}>Open analytics</Button>
                </div>
                <div className="mt-5">
                  <h3 className="text-sm font-bold text-slate-800">Recent referral audit events</h3>
                  {overview.recentAudit.length === 0 ? (
                    <p className="mt-2 text-sm text-slate-500">No referral audit events yet.</p>
                  ) : (
                    <div className="mt-2 max-h-72 space-y-2 overflow-y-auto">
                      {overview.recentAudit.map((a) => (
                        <div key={String(a.id)} className="rounded-xl border border-slate-200 p-3 text-xs">
                          <p className="font-semibold text-slate-800">{String(a.action)}</p>
                          <p className="text-slate-500">{String(a.actorEmail || "")} · {formatDate(a.createdAt, true)} · target {String(a.target || "—")}</p>
                          {Boolean(a.meta) && Object.keys(a.meta as Record<string, unknown>).length > 0 && (
                            <p className="mt-1 break-words font-mono text-[10px] text-slate-400">{String(JSON.stringify(a.meta))}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Card>
              <Card className="p-5">
                <h2 className="text-base font-bold text-slate-900">Current referral configuration</h2>
                <div className="mt-3 space-y-2 text-sm text-slate-600">
                  <p className="flex justify-between gap-3"><span>Program</span><Badge tone={overview.referral.enabled ? "green" : "red"}>{overview.referral.enabled ? "Enabled" : "Disabled"}</Badge></p>
                  <p className="flex justify-between gap-3"><span>Default commission</span><strong>{formatBps(overview.referral.defaultCommissionBps)}</strong></p>
                  <p className="flex justify-between gap-3"><span>Approval required</span><strong>{overview.referral.commissionApprovalRequired ? "Yes" : "No (auto)"}</strong></p>
                  <p className="flex justify-between gap-3"><span>Fractional credits</span><strong>{overview.referral.allowFractionalCredits ? "Supported" : "Whole credits"}</strong></p>
                  <p className="flex justify-between gap-3"><span>Credit to INR</span><strong>{formatPaiseToInr(overview.referral.creditToInrPaise)}</strong></p>
                  <p className="flex justify-between gap-3"><span>Minimum withdrawal</span><strong>{formatPaiseToInr(overview.referral.minWithdrawalPaise)}</strong></p>
                  <p className="flex justify-between gap-3"><span>Tiers</span><strong>{overview.referral.tiers.length}</strong></p>
                </div>
                <div className="mt-4 space-y-2">
                  {overview.referral.tiers.map((t) => (
                    <div key={t.id} className="rounded-lg bg-slate-50 p-2 text-xs">
                      <span className="font-semibold text-slate-800">{t.name}</span> · {formatBps(t.commissionBps)} · {t.minApprovedLeads} approved leads · {t.minUnlocks} unlocks
                    </div>
                  ))}
                </div>
                <div className="mt-4 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
                  Payment mode stays manual. No fake payment success, no automatic bank/UPI payout, and no billing activation.
                </div>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="partners">
            <Card className="p-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Referral partners</h2>
                  <p className="mt-1 text-xs text-slate-500">Approve, reject, suspend and reactivate partners. Review wallets, payout details, leads and commissions.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                    <Input value={partnerSearch} onChange={(e) => setPartnerSearch(e.target.value)} className="w-52 pl-9" placeholder="Search partners…" />
                  </div>
                  <Select value={partnerStatus} onChange={(e) => setPartnerStatus(e.target.value)} className="w-40">
                    <option value="">All statuses</option>
                    <option value="pending">Pending</option>
                    <option value="active">Active</option>
                    <option value="suspended">Suspended</option>
                    <option value="rejected">Rejected</option>
                  </Select>
                  <Button size="sm" variant="outline" onClick={() => void loadPartners()}>Apply</Button>
                </div>
              </div>
              <div className="mt-4 overflow-x-auto">
                {partners.length === 0 ? (
                  <EmptyState icon={<Users className="h-5 w-5" />} title="No partners found" body="Partner applications appear here for approval." />
                ) : (
                  <table className="w-full min-w-[1050px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                        <th className="py-2 pr-3">Partner</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">Tier</th>
                        <th className="py-2 pr-3">Leads</th>
                        <th className="py-2 pr-3 text-right">Unlocks</th>
                        <th className="py-2 pr-3 text-right">Pending</th>
                        <th className="py-2 pr-3 text-right">Available</th>
                        <th className="py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {partners.map((p) => (
                        <tr key={p.id} className="border-b border-slate-100 align-top">
                          <td className="py-3 pr-3">
                            <p className="font-semibold text-slate-900">{p.name}</p>
                            <p className="text-xs text-slate-500">{p.email}</p>
                            <p className="mt-0.5 text-[11px] text-slate-400">{p.partnerCode} · applied {formatDate(p.appliedAt)}</p>
                          </td>
                          <td className="py-3 pr-3"><Badge tone={partnerStatusTone(p.status) as "green" | "amber" | "red" | "slate" | "indigo"}>{p.status}</Badge></td>
                          <td className="py-3 pr-3 text-xs">
                            <p className="font-semibold text-slate-800 capitalize">{p.tier}</p>
                            {p.eligibleTier && p.eligibleTier !== p.tier && <Badge tone="amber" className="mt-1">Eligible: {p.eligibleTier}</Badge>}
                          </td>
                          <td className="py-3 pr-3 text-xs">{Number(p.stats?.approvedLeads || 0)} approved / {Number(p.stats?.totalLeads || 0)} total</td>
                          <td className="py-3 pr-3 text-right font-semibold">{Number(p.stats?.totalUnlocks || 0)}</td>
                          <td className="py-3 pr-3 text-right text-xs">{formatUnits(Number(p.wallet?.pendingUnits || 0))} cr</td>
                          <td className="py-3 pr-3 text-right text-xs font-semibold text-emerald-700">{formatPaiseToInr(Number(p.wallet?.availablePaise || 0))}</td>
                          <td className="py-3 text-right">
                            <div className="flex flex-wrap justify-end gap-1">
                              <Button size="sm" variant="outline" onClick={() => void openPartner(p.id)}>View</Button>
                              {p.status === "pending" && <Button size="sm" onClick={() => void changePartnerStatus(p.id, "active")} disabled={busy}>Approve</Button>}
                              {p.status === "pending" && <Button size="sm" variant="ghost" onClick={() => void changePartnerStatus(p.id, "rejected")} disabled={busy}>Reject</Button>}
                              {p.status === "active" && <Button size="sm" variant="ghost" onClick={() => void changePartnerStatus(p.id, "suspended")} disabled={busy}>Suspend</Button>}
                              {(p.status === "suspended" || p.status === "rejected") && <Button size="sm" onClick={() => void changePartnerStatus(p.id, "active")} disabled={busy}>Reactivate</Button>}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </Card>
          </TabsContent>

          <TabsContent value="leads">
            <Card className="p-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Lead review and publishing</h2>
                  <p className="mt-1 text-xs text-slate-500">Review source declarations, duplicate checks and contributor attribution before publishing. Approved leads keep the original contributor forever.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                    <Input value={leadSearch} onChange={(e) => setLeadSearch(e.target.value)} className="w-52 pl-9" placeholder="Search leads…" />
                  </div>
                  <Select value={leadStatus} onChange={(e) => setLeadStatus(e.target.value)} className="w-40">
                    <option value="">All statuses</option>
                    <option value="submitted">Submitted</option>
                    <option value="under_review">Under Review</option>
                    <option value="approved">Approved</option>
                    <option value="rejected">Rejected</option>
                    <option value="duplicate">Duplicate</option>
                    <option value="suspended">Suspended</option>
                  </Select>
                  <Button size="sm" variant="outline" onClick={() => void loadLeads()}>Apply</Button>
                </div>
              </div>
              <div className="mt-4 overflow-x-auto">
                {leads.length === 0 ? (
                  <EmptyState icon={<ListChecks className="h-5 w-5" />} title="No partner leads found" body="Partners submit leads here for review and approval." />
                ) : (
                  <table className="w-full min-w-[1050px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                        <th className="py-2 pr-3">Company / contact</th>
                        <th className="py-2 pr-3">Contributor</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">Flags</th>
                        <th className="py-2 pr-3 text-right">Unlocks</th>
                        <th className="py-2 pr-3 text-right">Earnings</th>
                        <th className="py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {leads.map((l) => (
                        <tr key={l.id} className="border-b border-slate-100 align-top">
                          <td className="py-3 pr-3">
                            <p className="font-semibold text-slate-900">{l.companyName}</p>
                            <p className="text-xs text-slate-500">{l.contactName} · {l.email}</p>
                            <p className="text-[11px] text-slate-400">Submitted {formatDate(l.submittedAt)}</p>
                          </td>
                          <td className="py-3 pr-3 text-xs">{l.contributorName || "—"}<span className="block font-mono text-[10px] text-slate-400">{l.contributorId || ""}</span></td>
                          <td className="py-3 pr-3">
                            <Badge tone={partnerStatusTone(l.status) as "green" | "amber" | "red" | "slate" | "indigo"}>{leadStatusLabel(l.status)}</Badge>
                            {Boolean(l.flagged) && <Badge tone="red" className="ml-1">Flagged</Badge>}
                          </td>
                          <td className="py-3 pr-3 max-w-[180px] text-[11px] text-slate-500">{l.duplicateOf ? `Duplicate of ${String(l.duplicateOf).slice(0, 12)}` : l.statusReason ? String(l.statusReason).slice(0, 80) : "—"}</td>
                          <td className="py-3 pr-3 text-right font-semibold">{Number(l.unlocks || 0)}</td>
                          <td className="py-3 pr-3 text-right text-xs">{formatUnits(l.earningsUnits)} cr</td>
                          <td className="py-3 text-right">
                            <div className="flex flex-wrap justify-end gap-1">
                              <Button size="sm" variant="outline" onClick={() => void openLead(l.id)}>Review</Button>
                              {(l.status === "submitted" || l.status === "under_review") && <Button size="sm" disabled={busy} onClick={() => void changeLeadStatus(l.id, "approved", "Approved by administrator")}>Approve</Button>}
                              {l.status === "submitted" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void changeLeadStatus(l.id, "under_review")}>Start review</Button>}
                              {(l.status === "submitted" || l.status === "under_review") && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void changeLeadStatus(l.id, "rejected")}>Reject</Button>}
                              {l.status === "approved" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void changeLeadStatus(l.id, "suspended")}>Suspend</Button>}
                              {l.status === "suspended" && <Button size="sm" disabled={busy} onClick={() => void changeLeadStatus(l.id, "approved", "Reactivated by administrator")}>Reactivate</Button>}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </Card>
          </TabsContent>

          <TabsContent value="commissions">
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Commission approval queue</h2>
                  <p className="mt-1 text-xs text-slate-500">Commissions are created only by a paid unlock. Approving moves pending earnings to approved earnings. Historical entries are never rewritten.</p>
                </div>
                <Select value={commissionFilter} onChange={(e) => setCommissionFilter(e.target.value)} className="w-44">
                  <option value="pending">Pending</option>
                  <option value="approved">Approved</option>
                  <option value="reversed">Reversed</option>
                  <option value="">All</option>
                </Select>
              </div>
              <div className="mt-4 overflow-x-auto">
                {commissions.length === 0 ? (
                  <EmptyState icon={<Coins className="h-5 w-5" />} title="No commissions in this view" body="Commission entries appear after a customer successfully unlocks a partner lead." />
                ) : (
                  <table className="w-full min-w-[950px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Partner</th>
                        <th className="py-2 pr-3">Lead / unlock</th>
                        <th className="py-2 pr-3 text-right">Credits charged</th>
                        <th className="py-2 pr-3 text-right">Rate</th>
                        <th className="py-2 pr-3 text-right">Commission</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {commissions.map((c) => {
                        const st = String(c.commissionStatus || "pending");
                        return (
                          <tr key={`${c.partnerId}_${c.id}`} className="border-b border-slate-100">
                            <td className="py-2 pr-3 text-xs text-slate-500">{formatDate(c.createdAt, true)}</td>
                            <td className="py-2 pr-3"><p className="font-medium text-slate-800">{c.partnerName}</p><p className="text-[11px] text-slate-400">{c.partnerCode}</p></td>
                            <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">{String(c.leadId || "").slice(0, 14)}</td>
                            <td className="py-2 pr-3 text-right">{Number(c.creditsDeducted || 0)}</td>
                            <td className="py-2 pr-3 text-right text-xs">{formatBps(Number(c.commissionRateBps || 0))}</td>
                            <td className="py-2 pr-3 text-right font-semibold">{formatUnits(Number(c.commissionUnits || 0))} cr</td>
                            <td className="py-2 pr-3"><Badge tone={partnerStatusTone(st) as "green" | "amber" | "red" | "slate" | "indigo"}>{st}</Badge></td>
                            <td className="py-2 text-right">
                              {st === "pending" && <Button size="sm" disabled={busy} onClick={() => void approveCommission(c.partnerId, c.id)}>Approve</Button>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </Card>
          </TabsContent>

          <TabsContent value="withdrawals">
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Withdrawal requests</h2>
                  <p className="mt-1 text-xs text-slate-500">Review payout details, approve or reject requests, record payment references and mark paid. V-Base does not perform automatic bank or UPI payouts.</p>
                </div>
                <div className="flex gap-2">
                  <Select value={withdrawalStatus} onChange={(e) => setWithdrawalStatus(e.target.value)} className="w-40">
                    <option value="">All statuses</option>
                    <option value="pending">Pending</option>
                    <option value="approved">Approved</option>
                    <option value="rejected">Rejected</option>
                    <option value="paid">Paid</option>
                    <option value="failed">Failed</option>
                  </Select>
                  <Button size="sm" variant="outline" onClick={() => void loadWithdrawals()}>Apply</Button>
                  <Button size="sm" variant="outline" onClick={() => exportCsv("withdrawals")}><Download className="h-4 w-4" /> CSV</Button>
                </div>
              </div>
              <div className="mt-4 overflow-x-auto">
                {withdrawals.length === 0 ? (
                  <EmptyState icon={<Banknote className="h-5 w-5" />} title="No withdrawal requests" body="Partner withdrawal requests appear here for manual review and payment." />
                ) : (
                  <table className="w-full min-w-[950px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                        <th className="py-2 pr-3">Requested</th>
                        <th className="py-2 pr-3">Partner</th>
                        <th className="py-2 pr-3 text-right">Amount</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">Payment reference</th>
                        <th className="py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {withdrawals.map((wd) => (
                        <tr key={wd.id} className="border-b border-slate-100">
                          <td className="py-3 pr-3 text-xs text-slate-500">{formatDate(wd.requestedAt, true)}</td>
                          <td className="py-3 pr-3"><p className="font-medium text-slate-800">{wd.partnerName || wd.partnerId}</p><p className="text-[11px] text-slate-400">{wd.partnerCode}</p></td>
                          <td className="py-3 pr-3 text-right font-semibold">{formatPaiseToInr(wd.amountPaise)}</td>
                          <td className="py-3 pr-3"><Badge tone={partnerStatusTone(wd.status) as "green" | "amber" | "red" | "slate" | "indigo"}>{wd.status}</Badge></td>
                          <td className="py-3 pr-3 text-xs">{wd.paymentReference || "—"}</td>
                          <td className="py-3 text-right">
                            <div className="flex flex-wrap justify-end gap-1">
                              <Button size="sm" variant="outline" onClick={() => void openWithdrawal(wd.id)}>View</Button>
                              {wd.status === "pending" && <Button size="sm" disabled={busy} onClick={() => void updateWithdrawal(wd.id, "approved")}>Approve</Button>}
                              {wd.status === "pending" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void updateWithdrawal(wd.id, "rejected")}>Reject</Button>}
                              {wd.status === "approved" && <Button size="sm" disabled={busy} onClick={() => void updateWithdrawal(wd.id, "paid")}>Mark paid</Button>}
                              {wd.status === "approved" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void updateWithdrawal(wd.id, "failed")}>Mark failed</Button>}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </Card>
          </TabsContent>

          <TabsContent value="analytics">
            <div className="mb-4 flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => exportCsv("partners")}><Download className="h-4 w-4" /> Partners</Button>
              <Button size="sm" variant="outline" onClick={() => exportCsv("commissions")}><Download className="h-4 w-4" /> Commissions</Button>
              <Button size="sm" variant="outline" onClick={() => exportCsv("monthly")}><Download className="h-4 w-4" /> Monthly report</Button>
              <Button size="sm" variant="outline" onClick={() => exportCsv("withdrawals")}><Download className="h-4 w-4" /> Withdrawals</Button>
            </div>
            {!analytics ? (
              <PageLoader label="Loading analytics…" />
            ) : (
              <>
                {(() => {
                  const s = (analytics.summary || {}) as Record<string, number>;
                  const byMonth = (analytics.earningsByMonth || []) as Array<{ month: string; earningsUnits: number; platformRetainedUnits: number; unlocks: number }>;
                  const maxMonth = Math.max(1, ...byMonth.map((m) => Math.abs(m.earningsUnits)));
                  return (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <StatCard label="Unlock conversion rate" value={`${s.unlockConversionRatePercent ?? 0}%`} hint={`${s.leadsWithUnlock ?? 0} of ${s.approvedLeads ?? 0} approved leads unlocked`} />
                        <StatCard label="Commission cost" value={formatUnits(s.netCommissionUnits || 0)} hint={`${s.commissionCostPercent ?? 0}% of burned credits`} />
                        <StatCard label="Platform retained" value={`${formatUnits(s.platformRetainedUnits || 0)} cr`} hint="Net of reversals" />
                        <StatCard label="Total unlocks" value={s.totalUnlocks ?? 0} hint={`${s.totalCreditsBurned ?? 0} credits burned`} />
                      </div>
                      <div className="mt-4 grid gap-4 lg:grid-cols-2">
                        <Card className="p-5">
                          <h3 className="text-sm font-bold text-slate-900">Earnings by month</h3>
                          {byMonth.length === 0 ? <p className="mt-3 text-sm text-slate-500">No commission data yet.</p> : (
                            <div className="mt-3 space-y-2">
                              {byMonth.map((m) => (
                                <div key={m.month} className="flex items-center gap-3 text-xs">
                                  <span className="w-16 font-mono text-slate-500">{m.month}</span>
                                  <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-indigo-500" style={{ width: `${Math.max(2, Math.min(100, (Math.abs(m.earningsUnits) / maxMonth) * 100))}%` }} /></div>
                                  <span className="w-24 text-right font-semibold">{formatUnits(m.earningsUnits)} cr</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </Card>
                        <Card className="p-5">
                          <h3 className="text-sm font-bold text-slate-900">Earnings by industry</h3>
                          {((analytics.earningsByIndustry as Array<Record<string, unknown>>) || []).length === 0 ? <p className="mt-3 text-sm text-slate-500">No industry data yet.</p> : (
                            <div className="mt-3 space-y-1 text-xs">
                              {((analytics.earningsByIndustry as Array<Record<string, unknown>>) || []).slice(0, 10).map((row) => (
                                <div key={String(row.industry)} className="flex justify-between rounded-lg bg-slate-50 px-2 py-1.5"><span>{String(row.industry)}</span><span className="font-semibold">{formatUnits(Number(row.earningsUnits || 0))} cr · {Number(row.unlocks || 0)} unlocks</span></div>
                              ))}
                            </div>
                          )}
                          <h3 className="mt-4 text-sm font-bold text-slate-900">Earnings by country</h3>
                          {((analytics.earningsByCountry as Array<Record<string, unknown>>) || []).length === 0 ? <p className="mt-2 text-sm text-slate-500">No country data yet.</p> : (
                            <div className="mt-2 space-y-1 text-xs">
                              {((analytics.earningsByCountry as Array<Record<string, unknown>>) || []).slice(0, 10).map((row) => (
                                <div key={String(row.country)} className="flex justify-between rounded-lg bg-slate-50 px-2 py-1.5"><span>{String(row.country)}</span><span className="font-semibold">{formatUnits(Number(row.earningsUnits || 0))} cr · {Number(row.unlocks || 0)} unlocks</span></div>
                              ))}
                            </div>
                          )}
                        </Card>
                      </div>
                      <div className="mt-4 grid gap-4 lg:grid-cols-2">
                        <Card className="p-5">
                          <h3 className="text-sm font-bold text-slate-900">Highest earning partners</h3>
                          {((analytics.highestEarningPartners as Array<Record<string, unknown>>) || []).length === 0 ? <p className="mt-3 text-sm text-slate-500">No partner earnings yet.</p> : (
                            <table className="mt-2 w-full text-left text-xs">
                              <thead><tr className="border-b text-slate-500"><th className="py-1">Partner</th><th className="py-1 text-right">Unlocks</th><th className="py-1 text-right">Net earnings</th></tr></thead>
                              <tbody>{((analytics.highestEarningPartners as Array<Record<string, unknown>>) || []).map((p) => (
                                <tr key={String(p.partnerId)} className="border-b border-slate-100"><td className="py-1.5 font-medium">{String(p.name)} <span className="text-slate-400">({String(p.partnerCode)})</span></td><td className="py-1.5 text-right">{Number(p.totalUnlocks || 0)}</td><td className="py-1.5 text-right font-semibold">{formatUnits(Number(p.netCommissionUnits || 0))} cr</td></tr>
                              ))}</tbody>
                            </table>
                          )}
                        </Card>
                        <Card className="p-5">
                          <h3 className="text-sm font-bold text-slate-900">Most frequently unlocked leads</h3>
                          {((analytics.mostUnlockedLeads as Array<Record<string, unknown>>) || []).length === 0 ? <p className="mt-3 text-sm text-slate-500">No approved partner leads yet.</p> : (
                            <table className="mt-2 w-full text-left text-xs">
                              <thead><tr className="border-b text-slate-500"><th className="py-1">Company</th><th className="py-1">Partner</th><th className="py-1 text-right">Unlocks</th></tr></thead>
                              <tbody>{((analytics.mostUnlockedLeads as Array<Record<string, unknown>>) || []).map((l) => (
                                <tr key={String(l.leadId)} className="border-b border-slate-100"><td className="py-1.5 font-medium">{String(l.companyName)}</td><td className="py-1.5 text-slate-500">{String(l.partnerName || "—")}</td><td className="py-1.5 text-right font-semibold">{Number(l.unlocks || 0)}</td></tr>
                              ))}</tbody>
                            </table>
                          )}
                          <h3 className="mt-4 text-sm font-bold text-slate-900">Zero-unlock leads</h3>
                          {((analytics.zeroUnlockLeads as Array<Record<string, unknown>>) || []).length === 0 ? <p className="mt-2 text-xs text-slate-500">All approved leads have at least one unlock.</p> : (
                            <div className="mt-2 max-h-40 space-y-1 overflow-y-auto text-xs">
                              {((analytics.zeroUnlockLeads as Array<Record<string, unknown>>) || []).slice(0, 30).map((l) => (
                                <div key={String(l.leadId)} className="flex justify-between rounded bg-slate-50 px-2 py-1"><span>{String(l.companyName)}</span><span className="text-slate-400">{String(l.partnerName || "")}</span></div>
                              ))}
                            </div>
                          )}
                        </Card>
                      </div>
                    </>
                  );
                })()}
              </>
            )}
          </TabsContent>

          <TabsContent value="config">
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Commission engine and partner tiers</h2>
                  <p className="mt-1 text-xs text-slate-500">Changes apply only to future eligible unlocks. Historical commission entries and all ledger transactions stay unchanged.</p>
                </div>
                <Button loading={busy} onClick={() => void saveConfig()}><Settings className="h-4 w-4" /> Save configuration</Button>
              </div>
              <div className="mt-5 flex flex-wrap gap-4 rounded-xl bg-slate-50 p-4 text-sm">
                <label className="flex items-center gap-2"><input type="checkbox" checked={configForm.enabled} onChange={(e) => setConfigForm((f) => (f ? { ...f, enabled: e.target.checked } : f))} className="h-4 w-4" /> Referral program enabled</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={configForm.approvalRequired} onChange={(e) => setConfigForm((f) => (f ? { ...f, approvalRequired: e.target.checked } : f))} className="h-4 w-4" /> Commission approval required</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={configForm.allowFractional} onChange={(e) => setConfigForm((f) => (f ? { ...f, allowFractional: e.target.checked } : f))} className="h-4 w-4" /> Allow fractional credits</label>
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <Field label="Default commission (%)" required hint="Example: 20 means 20% of paid unlock credits.">
                  <Input inputMode="decimal" value={configForm.defaultPct} onChange={(e) => setConfigForm((f) => (f ? { ...f, defaultPct: e.target.value } : f))} />
                </Field>
                <Field label="Minimum commission (credits)" hint="0 = no minimum. Stored in 1/100 credit units.">
                  <Input inputMode="decimal" value={configForm.minCredits} onChange={(e) => setConfigForm((f) => (f ? { ...f, minCredits: e.target.value } : f))} />
                </Field>
                <Field label="Maximum commission (credits)" hint="Leave blank for no maximum. Never exceeds credits paid.">
                  <Input inputMode="decimal" value={configForm.maxCredits} onChange={(e) => setConfigForm((f) => (f ? { ...f, maxCredits: e.target.value } : f))} />
                </Field>
                <Field label="Credit-to-INR value (INR per credit)" required hint="Used to convert approved earnings into withdrawal balance. Maximum INR 5 per credit so plans and extra credits stay profitable.">
                  <Input inputMode="decimal" value={configForm.inrPerCredit} onChange={(e) => setConfigForm((f) => (f ? { ...f, inrPerCredit: e.target.value } : f))} />
                </Field>
                <Field label="Minimum withdrawal (INR)" required>
                  <Input inputMode="decimal" value={configForm.minWithdrawalInr} onChange={(e) => setConfigForm((f) => (f ? { ...f, minWithdrawalInr: e.target.value } : f))} />
                </Field>
              </div>
              <div className="mt-5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">Category commission rates</h3>
                  <Button size="sm" variant="outline" onClick={() => setConfigForm((f) => (f ? { ...f, categoryRates: [...f.categoryRates, { category: "", pct: "20" }] } : f))}>Add category rate</Button>
                </div>
                {configForm.categoryRates.length === 0 && <p className="mt-2 text-xs text-slate-500">No category overrides. Tier or default rates apply.</p>}
                <div className="mt-2 space-y-2">
                  {configForm.categoryRates.map((row, idx) => (
                    <div key={idx} className="flex flex-wrap items-center gap-2">
                      <Input className="w-48" placeholder="Lead category (matches category/industry)" value={row.category} onChange={(e) => setConfigForm((f) => (f ? { ...f, categoryRates: f.categoryRates.map((r, i) => (i === idx ? { ...r, category: e.target.value } : r)) } : f))} />
                      <Input className="w-28" inputMode="decimal" placeholder="Rate %" value={row.pct} onChange={(e) => setConfigForm((f) => (f ? { ...f, categoryRates: f.categoryRates.map((r, i) => (i === idx ? { ...r, pct: e.target.value } : r)) } : f))} />
                      <Button size="sm" variant="ghost" onClick={() => setConfigForm((f) => (f ? { ...f, categoryRates: f.categoryRates.filter((_, i) => i !== idx) } : f))}>Remove</Button>
                    </div>
                  ))}
                </div>
              </div>
              <div className="mt-5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">Partner tiers</h3>
                  <Button size="sm" variant="outline" onClick={() => setConfigForm((f) => (f ? { ...f, tiers: [...f.tiers, { id: "", name: "", minApprovedLeads: "0", minUnlocks: "0", pct: "20" }] } : f))}>Add tier</Button>
                </div>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-xs">
                    <thead><tr className="border-b text-slate-500"><th className="py-1 pr-2">Tier ID</th><th className="py-1 pr-2">Tier name</th><th className="py-1 pr-2">Min approved leads</th><th className="py-1 pr-2">Min unlocks</th><th className="py-1 pr-2">Commission %</th><th className="py-1" /></tr></thead>
                    <tbody>
                      {configForm.tiers.map((t, idx) => (
                        <tr key={idx} className="border-b border-slate-100">
                          <td className="py-1 pr-2"><Input className="w-28" value={t.id} onChange={(e) => setConfigForm((f) => (f ? { ...f, tiers: f.tiers.map((r, i) => (i === idx ? { ...r, id: e.target.value } : r)) } : f))} /></td>
                          <td className="py-1 pr-2"><Input className="w-32" value={t.name} onChange={(e) => setConfigForm((f) => (f ? { ...f, tiers: f.tiers.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)) } : f))} /></td>
                          <td className="py-1 pr-2"><Input className="w-24" inputMode="numeric" value={t.minApprovedLeads} onChange={(e) => setConfigForm((f) => (f ? { ...f, tiers: f.tiers.map((r, i) => (i === idx ? { ...r, minApprovedLeads: e.target.value } : r)) } : f))} /></td>
                          <td className="py-1 pr-2"><Input className="w-24" inputMode="numeric" value={t.minUnlocks} onChange={(e) => setConfigForm((f) => (f ? { ...f, tiers: f.tiers.map((r, i) => (i === idx ? { ...r, minUnlocks: e.target.value } : r)) } : f))} /></td>
                          <td className="py-1 pr-2"><Input className="w-24" inputMode="decimal" value={t.pct} onChange={(e) => setConfigForm((f) => (f ? { ...f, tiers: f.tiers.map((r, i) => (i === idx ? { ...r, pct: e.target.value } : r)) } : f))} /></td>
                          <td className="py-1 text-right"><Button size="sm" variant="ghost" disabled={configForm.tiers.length <= 1} onClick={() => setConfigForm((f) => (f ? { ...f, tiers: f.tiers.filter((_, i) => i !== idx) } : f))}>Remove</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="mt-5">
                <Field label="Data source and privacy notice (shown to partners)">
                  <Textarea rows={4} value={configForm.notice} onChange={(e) => setConfigForm((f) => (f ? { ...f, notice: e.target.value } : f))} />
                </Field>
              </div>
              <Alert tone="info" className="mt-4">
                Reversal rule: when an unlock is refunded or reversed, its contributor commission is reversed from pending or available approved earnings. If the commission is already reserved in a withdrawal or paid, the reversal is blocked until the withdrawal is resolved, so balances never go negative.
              </Alert>
            </Card>
          </TabsContent>

          <TabsContent value="customers">
            <Card className="p-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Referred customers</h2>
                  <p className="mt-1 text-xs text-slate-500">Customer-referral attribution, recurring status and commission totals. Attribution corrections are audited.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Input value={customerSearch} onChange={(e) => setCustomerSearch(e.target.value)} className="w-52" placeholder="Search customers…" />
                  <Select value={customerStatus} onChange={(e) => setCustomerStatus(e.target.value)} className="w-44">
                    <option value="">All statuses</option>
                    <option value="registered">Registered</option>
                    <option value="free">Free plan</option>
                    <option value="paid">Paid</option>
                    <option value="active_subscription">Active subscription</option>
                    <option value="expired">Expired</option>
                    <option value="cancelled">Cancelled</option>
                  </Select>
                  <Button size="sm" variant="outline" onClick={() => void loadCustomers()}>Apply</Button>
                </div>
              </div>
              {customerSummary && (
                <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <StatCard label="Referred customers" value={Number(customerSummary.referredCustomers || 0)} hint={`${Number(customerSummary.paidCustomers || 0)} paid`} />
                  <StatCard label="Active subscriptions" value={Number(customerSummary.activeSubscriptions || 0)} hint={`${Number(customerSummary.expiredSubscriptions || 0)} expired · ${Number(customerSummary.cancelledSubscriptions || 0)} cancelled`} />
                  <StatCard label="Total renewals" value={Number(customerSummary.totalRenewals || 0)} hint="Recurring commissions" />
                  <StatCard label="Net commission" value={`${formatUnits(Number(customerSummary.netCommissionUnits || 0))} cr`} hint={`Pending ${formatUnits(Number(customerSummary.pendingCommissionUnits || 0))} · Approved ${formatUnits(Number(customerSummary.approvedCommissionUnits || 0))}`} />
                  <StatCard label="Liabilities" value={`${formatUnits(Number(customerSummary.liabilitiesUnits || 0))} cr`} hint="Pending + approved" />
                </div>
              )}
              <div className="mt-4 overflow-x-auto">
                {customerRows.length === 0 ? (
                  <EmptyState icon={<Users className="h-5 w-5" />} title="No referred customers" body="Customers attributed to a partner appear here." />
                ) : (
                  <table className="w-full min-w-[1000px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                        <th className="py-2 pr-3">Customer</th>
                        <th className="py-2 pr-3">Partner</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3 text-right">Renewals</th>
                        <th className="py-2 pr-3 text-right">Gross</th>
                        <th className="py-2 pr-3 text-right">Reversed</th>
                        <th className="py-2 pr-3 text-right">Net</th>
                        <th className="py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {customerRows.map((r) => {
                        const c = (r.commissions as Record<string, number>) || {};
                        return (
                          <tr key={String(r.orgId)} className="border-b border-slate-100">
                            <td className="py-2 pr-3">
                              <p className="font-medium text-slate-800">{String(r.orgName || r.orgId)}</p>
                              <p className="text-[11px] text-slate-400">{String(r.orgId)} · {String(r.referralAttributedAt || "").slice(0, 10)}</p>
                            </td>
                            <td className="py-2 pr-3 text-xs">{String(r.partnerName || "—")}<span className="block font-mono text-[10px] text-slate-400">{String(r.partnerCode || "")}</span></td>
                            <td className="py-2 pr-3"><Badge tone="slate">{String(r.referralStatus || "")}</Badge></td>
                            <td className="py-2 pr-3 text-right">{Number(r.renewalCount || 0)}</td>
                            <td className="py-2 pr-3 text-right">{formatUnits(Number(c.gross || 0))} cr</td>
                            <td className="py-2 pr-3 text-right">{formatUnits(Number(c.reversed || 0))} cr</td>
                            <td className="py-2 pr-3 text-right font-semibold">{formatUnits(Number(r.netCommissionUnits || 0))} cr</td>
                            <td className="py-2 text-right">
                              <Button size="sm" variant="outline" disabled={busy} onClick={() => void correctAttribution(String(r.orgId), String(r.referredByPartnerId || ""))}>Correct</Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </Card>
          </TabsContent>

          <TabsContent value="tickets">
            <Card className="p-5">
              <h2 className="text-base font-bold text-slate-900">Partner support tickets</h2>
              {tickets.length === 0 ? (
                <div className="mt-4"><EmptyState icon={<LifeBuoy className="h-5 w-5" />} title="No partner tickets" body="Partner support requests appear here." /></div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-sm">
                    <thead><tr className="border-b text-[11px] uppercase tracking-wide text-slate-500"><th className="py-2 pr-3">Subject</th><th className="py-2 pr-3">Partner</th><th className="py-2 pr-3">Status</th><th className="py-2 pr-3">Updated</th><th className="py-2 text-right">Action</th></tr></thead>
                    <tbody>
                      {tickets.map((t) => (
                        <tr key={String(t.id)} className="border-b border-slate-100">
                          <td className="py-2 pr-3 font-medium text-slate-800">{String(t.subject)}</td>
                          <td className="py-2 pr-3 text-xs">{String(t.partnerName || "")}<span className="block text-slate-400">{String(t.partnerEmail || "")}</span></td>
                          <td className="py-2 pr-3"><Badge tone={t.status === "closed" ? "slate" : t.status === "open" ? "amber" : "indigo"}>{String(t.status).replace("_", " ")}</Badge></td>
                          <td className="py-2 pr-3 text-xs text-slate-500">{formatDate(t.updatedAt, true)}</td>
                          <td className="py-2 text-right"><Button size="sm" variant="outline" onClick={() => void openTicket(String(t.id))}>Open</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      {/* Partner detail modal */}
      <Modal
        open={partnerDetailOpen}
        onOpenChange={setPartnerDetailOpen}
        title={selectedPartner ? `Partner: ${selectedPartner.name}` : "Partner detail"}
        description={selectedPartner ? `${selectedPartner.partnerCode} · ${selectedPartner.email} · Status: ${selectedPartner.status}` : undefined}
        wide
      >
        {selectedPartner && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={partnerStatusTone(selectedPartner.status) as "green" | "amber" | "red" | "slate" | "indigo"}>{selectedPartner.status}</Badge>
              {selectedPartner.status === "pending" && <Button size="sm" disabled={busy} onClick={() => void changePartnerStatus(selectedPartner.id, "active")}>Approve partner</Button>}
              {selectedPartner.status === "pending" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void changePartnerStatus(selectedPartner.id, "rejected")}>Reject</Button>}
              {selectedPartner.status === "active" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void changePartnerStatus(selectedPartner.id, "suspended")}>Suspend partner</Button>}
              {(selectedPartner.status === "suspended" || selectedPartner.status === "rejected") && <Button size="sm" disabled={busy} onClick={() => void changePartnerStatus(selectedPartner.id, "active")}>Reactivate</Button>}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void toggleFreeze(selectedPartner, !Boolean((partnerDetail?.wallet as Record<string, unknown>)?.frozen))}>
                <Snowflake className="h-3.5 w-3.5" /> {Boolean((partnerDetail?.wallet as Record<string, unknown>)?.frozen) ? "Unfreeze wallet" : "Freeze wallet"}
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void editPartnerProfile(selectedPartner as unknown as Record<string, unknown>)}>Correct name / code</Button>
              <Button size="sm" variant="outline" onClick={() => void viewPartnerPayout(selectedPartner.id)}>View payout details</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => { setAdjustForm({ partnerId: selectedPartner.id, action: "grant", credits: "", reason: "" }); setAdjustOpen(true); }}>Adjust wallet</Button>
            </div>
            {Boolean(selectedPartner.statusReason) && <Alert tone="warning">{String(selectedPartner.statusReason)}</Alert>}
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl bg-slate-50 p-3 text-xs"><p className="font-semibold text-slate-500">Pending earnings</p><p className="mt-1 text-lg font-black">{formatUnits(Number((partnerDetail?.wallet as Record<string, unknown>)?.pendingUnits || 0))} cr</p></div>
              <div className="rounded-xl bg-slate-50 p-3 text-xs"><p className="font-semibold text-slate-500">Approved earnings</p><p className="mt-1 text-lg font-black">{formatUnits(Number((partnerDetail?.wallet as Record<string, unknown>)?.approvedUnits || 0))} cr</p></div>
              <div className="rounded-xl bg-slate-50 p-3 text-xs"><p className="font-semibold text-slate-500">Available withdrawal</p><p className="mt-1 text-lg font-black">{formatPaiseToInr(Number((partnerDetail?.wallet as Record<string, unknown>)?.availablePaise || 0))}</p></div>
            </div>
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 p-3 text-xs">
              <span className="font-semibold text-slate-600">Tier:</span>
              <Select defaultValue={selectedPartner.tier} onChange={(e) => void changeTier(selectedPartner.id, e.target.value)} className="w-40">
                {configForm.tiers.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.pct}%)</option>)}
              </Select>
              {selectedPartner.eligibleTier && selectedPartner.eligibleTier !== selectedPartner.tier && <span className="text-amber-700">Meets requirements for {selectedPartner.eligibleTier} (admin review only).</span>}
              <span className="text-slate-400">Tier rate applies only to future eligible unlocks.</span>
            </div>
            {pendingComms.length > 0 && (
              <div>
                <h3 className="text-sm font-bold text-slate-900">Pending commission approvals</h3>
                <div className="mt-2 space-y-2">
                  {pendingComms.map((c) => (
                    <div key={String(c.id)} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/50 p-3 text-xs">
                      <span>Lead <span className="font-mono">{String(c.leadId || "").slice(0, 14)}</span> · {formatUnits(Number(c.commissionUnits || 0))} cr · {formatBps(Number(c.commissionRateBps || 0))}</span>
                      <Button size="sm" disabled={busy} onClick={() => void approveCommission(selectedPartner.id, String(c.id))}>Approve commission</Button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div>
              <h3 className="text-sm font-bold text-slate-900">Partner leads</h3>
              {((partnerDetail?.leads as Array<Record<string, unknown>>) || []).length === 0 ? <p className="mt-2 text-xs text-slate-500">No leads submitted.</p> : (
                <div className="mt-2 max-h-48 overflow-y-auto space-y-1 text-xs">
                  {((partnerDetail?.leads as Array<Record<string, unknown>>) || []).map((l) => (
                    <button key={String(l.id)} onClick={() => { setPartnerDetailOpen(false); void openLead(String(l.id)); }} className="flex w-full items-center justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-left hover:bg-indigo-50">
                      <span className="font-medium text-slate-800">{String(l.companyName)}</span>
                      <span className="text-slate-500">{leadStatusLabel(String(l.status))}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Ledger transactions</h3>
              {selectedDetailLedger.length === 0 ? <p className="mt-2 text-xs text-slate-500">No wallet ledger entries.</p> : (
                <div className="mt-2 max-h-52 overflow-auto">
                  <table className="w-full min-w-[640px] text-left text-[11px]">
                    <thead><tr className="border-b text-slate-500"><th className="py-1">Date</th><th className="py-1">Type</th><th className="py-1">Status</th><th className="py-1 text-right">Credits charged</th><th className="py-1 text-right">Commission</th><th className="py-1 text-right">Partner earnings</th><th className="py-1 text-right">Platform retained</th></tr></thead>
                    <tbody>
                      {selectedDetailLedger.map((e) => (
                        <tr key={String(e.id)} className="border-b border-slate-100">
                          <td className="py-1">{formatDate(e.createdAt, true)}</td>
                          <td className="py-1">{txTypeLabel(String(e.type))}</td>
                          <td className="py-1">{String(e.status)}</td>
                          <td className="py-1 text-right">{Number(e.creditsDeducted || 0)}</td>
                          <td className="py-1 text-right">{e.commissionUnits ? `${formatUnits(Number(e.commissionUnits))} cr` : "—"}</td>
                          <td className="py-1 text-right font-semibold">{formatUnits(Number(e.partnerEarningsUnits || 0))} cr</td>
                          <td className="py-1 text-right">{formatUnits(Number(e.platformRetainedUnits || 0))} cr</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            {selectedPartner.payout && (
              <div className="rounded-xl bg-slate-50 p-3 text-xs">
                <p className="font-semibold text-slate-700">Masked payout details</p>
                <p className="mt-1 font-mono text-slate-500">{JSON.stringify(selectedPartner.payout)}</p>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Lead detail modal */}
      <Modal open={leadModalOpen} onOpenChange={setLeadModalOpen} title="Lead review" description={leadDetail ? `Lead ID: ${String((leadDetail.lead as Record<string, unknown>)?.id || "")}` : undefined} wide>
        {leadDetail && (() => {
          const l = (leadDetail.lead || {}) as Record<string, unknown>;
          const partner = (leadDetail.partner || {}) as Record<string, unknown> | null;
          const attribution = (leadDetail.attribution || {}) as Record<string, unknown> | null;
          const contact = (leadDetail.privateContact || {}) as Record<string, unknown> | null;
          return (
            <div className="space-y-4 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={partnerStatusTone(String(l.status)) as "green" | "amber" | "red" | "slate" | "indigo"}>{leadStatusLabel(String(l.status))}</Badge>
                {Boolean(l.flagged) && <Badge tone="red">Reported: {String(l.flagReason || "")}</Badge>}
                {["submitted", "under_review"].includes(String(l.status)) && <Button size="sm" disabled={busy} onClick={() => void changeLeadStatus(String(l.id), "approved", "Approved by administrator")}>Approve and publish</Button>}
                {String(l.status) === "submitted" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void changeLeadStatus(String(l.id), "under_review")}>Start review</Button>}
                {["submitted", "under_review"].includes(String(l.status)) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void changeLeadStatus(String(l.id), "rejected")}>Reject</Button>}
                {["submitted", "under_review"].includes(String(l.status)) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void changeLeadStatus(String(l.id), "duplicate")}>Mark duplicate</Button>}
                {String(l.status) === "approved" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void changeLeadStatus(String(l.id), "suspended")}>Suspend lead</Button>}
                {String(l.status) === "suspended" && <Button size="sm" disabled={busy} onClick={() => void changeLeadStatus(String(l.id), "approved", "Reactivated by administrator")}>Reactivate lead</Button>}
              </div>
              {String(l.duplicateOf || "") && <Alert tone="warning">Duplicate match: {String(l.duplicateOf)}. {String(l.statusReason || "")}</Alert>}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl bg-slate-50 p-3 text-xs">
                  <p className="font-semibold text-slate-700">Company</p>
                  <p className="mt-1 text-slate-900">{String(l.companyName || "")}</p>
                  <p className="text-slate-500">{String(l.website || "")} · {String(l.industry || "")} · {String(l.companySize || "")}</p>
                  <p className="text-slate-500">{[l.city, l.state, l.country].filter(Boolean).join(", ")}</p>
                  <p className="mt-2 text-slate-600">{String(l.description || "")}</p>
                  <p className="mt-2 text-slate-500">Source: {String(l.source || "")}</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 text-xs">
                  <p className="font-semibold text-slate-700">Contact and declarations</p>
                  <p className="mt-1 text-slate-900">{String(l.contactName || "")} · {String(l.jobTitle || "")}</p>
                  <p className="text-slate-600">{String(l.email || "")} · {String(l.phone || "")}</p>
                  <p className="break-all text-slate-500">{String(l.linkedinUrl || "")}</p>
                  <p className="mt-2 text-emerald-700">Declarations: {String(l.dataSourceDeclaration)} / {String(l.privacyNoticeAcknowledged)} / {String(l.prohibitedDataConfirmed)}</p>
                  <p className="text-slate-400">Declared at {formatDate(l.declaredAt, true)}</p>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 p-3 text-xs">
                  <p className="font-semibold text-slate-700">Contributor and attribution</p>
                  <p className="mt-1">{partner ? `${String(partner.name)} (${String(partner.partnerCode)})` : String(l.contributorName || l.contributorId || "—")}</p>
                  <p className="text-slate-500">{String(l.contributorEmail || "")}</p>
                  <p className="mt-1 font-mono text-[10px] text-slate-400">Contributor ID: {String(l.contributorId || "")}</p>
                  {attribution && (
                    <div className="mt-2 rounded bg-emerald-50 p-2 text-emerald-800">
                      Immutable attribution locked: partner {String(attribution.partnerId)} · approved {formatDate(attribution.approvedAt, true)} · status {String(attribution.status)}
                    </div>
                  )}
                </div>
                <div className="rounded-xl border border-slate-200 p-3 text-xs">
                  <p className="font-semibold text-slate-700">Published contact data</p>
                  {contact ? (
                    <>
                      <p className="mt-1">{String(contact.fullName || "")} · {String(contact.email || "")} · {String(contact.phone || "")}</p>
                      <p className="break-all text-slate-500">{String(contact.linkedinUrl || "")}</p>
                      <p className="mt-1 text-slate-400">Prospect ID: {String(l.prospectId || "")}</p>
                    </>
                  ) : (
                    <p className="mt-1 text-slate-500">Not published yet.</p>
                  )}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 text-xs">
                <p className="font-semibold text-slate-700">Status history</p>
                <div className="mt-1 space-y-1">
                  {((l.statusHistory as Array<Record<string, unknown>>) || []).map((h, i) => (
                    <p key={i} className="text-slate-500">{String(h.status)} · {formatDate(h.at, true)} · {String(h.by || "")} {h.reason ? `· ${String(h.reason)}` : ""}</p>
                  ))}
                </div>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Withdrawal detail modal */}
      <Modal open={withdrawalModalOpen} onOpenChange={setWithdrawalModalOpen} title="Withdrawal request" description={withdrawalDetail ? `Withdrawal ID: ${String((withdrawalDetail.withdrawal as Record<string, unknown>)?.id || "")}` : undefined} wide>
        {withdrawalDetail && (() => {
          const wd = (withdrawalDetail.withdrawal || {}) as Record<string, unknown>;
          const payout = (withdrawalDetail.payout || {}) as Record<string, unknown> | null;
          const actions = (
            <div className="flex flex-wrap gap-2">
              {String(wd.status) === "pending" && <Button size="sm" disabled={busy} onClick={() => void updateWithdrawal(String(wd.id), "approved")}>Approve</Button>}
              {String(wd.status) === "pending" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void updateWithdrawal(String(wd.id), "rejected")}>Reject</Button>}
              {String(wd.status) === "approved" && <Button size="sm" disabled={busy} onClick={() => void updateWithdrawal(String(wd.id), "paid")}>Mark paid</Button>}
              {String(wd.status) === "approved" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void updateWithdrawal(String(wd.id), "failed")}>Mark failed</Button>}
            </div>
          );
          return (
            <div className="space-y-4 text-sm">
              {actions}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl bg-slate-50 p-3 text-xs">
                  <p className="font-semibold text-slate-700">Request</p>
                  <p className="mt-1">Partner: {String(wd.partnerName || wd.partnerId || "")}</p>
                  <p>Amount: <strong>{formatPaiseToInr(Number(wd.amountPaise || 0))}</strong></p>
                  <p>Reserved units: {String(wd.reservedUnits || 0)}</p>
                  <p>Status: <Badge tone={partnerStatusTone(String(wd.status)) as "green" | "amber" | "red" | "slate" | "indigo"}>{String(wd.status)}</Badge></p>
                  <p className="mt-1">Requested: {formatDate(wd.requestedAt, true)}</p>
                  {String(wd.paymentReference || "") && <p>Payment reference: {String(wd.paymentReference)}</p>}
                  {String(wd.paidAt || "") && <p>Paid at: {formatDate(wd.paidAt, true)}</p>}
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3 text-xs">
                  <p className="font-semibold text-amber-900">Full payout details (authorized admin only)</p>
                  {payout ? (
                    <div className="mt-1 space-y-0.5 text-slate-800">
                      <p>Method: {String(payout.method || "")}</p>
                      <p>Account holder: {String(payout.accountHolderName || "")}</p>
                      {String(payout.method) === "upi" ? <p className="font-mono">UPI: {String(payout.upiId || "")}</p> : (
                        <>
                          <p>Bank: {String(payout.bankName || "")}</p>
                          <p className="font-mono">Account: {String(payout.accountNumber || "")}</p>
                          <p className="font-mono">IFSC: {String(payout.ifsc || "")}</p>
                        </>
                      )}
                    </div>
                  ) : <p className="mt-1 text-slate-500">No payout snapshot.</p>}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 text-xs">
                <p className="font-semibold text-slate-700">Status history</p>
                <div className="mt-1 space-y-1">
                  {((wd.statusHistory as Array<Record<string, unknown>>) || []).map((h, i) => (
                    <p key={i} className="text-slate-500">{String(h.status)} · {formatDate(h.at, true)} · {String(h.by || "")} {h.reason ? `· ${String(h.reason)}` : ""} {h.paymentReference ? `· ref ${String(h.paymentReference)}` : ""}</p>
                  ))}
                </div>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Payout detail modal */}
      <Modal open={payoutModalOpen} onOpenChange={setPayoutModalOpen} title="Partner payout details" description="Visible only to authorized administrators.">
        {payoutFull && (
          <div className="space-y-2 text-sm">
            {!payoutFull.configured ? <Alert tone="info">No payout details saved.</Alert> : (
              <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 text-xs">
                <p>Method: {String(payoutFull.method || "")}</p>
                <p>Account holder: {String(payoutFull.accountHolderName || "")}</p>
                {String(payoutFull.method) === "upi" ? <p className="font-mono">UPI: {String(payoutFull.upiId || "")}</p> : (
                  <>
                    <p>Bank: {String(payoutFull.bankName || "")}</p>
                    <p className="font-mono">Account: {String(payoutFull.accountNumber || "")}</p>
                    <p className="font-mono">IFSC: {String(payoutFull.ifsc || "")}</p>
                  </>
                )}
                <p>Updated: {formatDate(payoutFull.updatedAt, true)}</p>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Wallet adjust modal */}
      <Modal
        open={adjustOpen}
        onOpenChange={setAdjustOpen}
        title="Adjust partner wallet"
        description="Every adjustment requires a reason and is recorded as an immutable ledger entry and audit event. Historical transactions are never edited."
        footer={
          <>
            <Button variant="outline" onClick={() => setAdjustOpen(false)}>Cancel</Button>
            <Button loading={busy} onClick={() => void submitAdjust()}>Apply adjustment</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Action">
            <Select value={adjustForm.action} onChange={(e) => setAdjustForm((f) => ({ ...f, action: e.target.value }))}>
              <option value="grant">Grant credits (add to approved earnings)</option>
              <option value="deduct">Deduct credits (from available balance)</option>
            </Select>
          </Field>
          <Field label="Credits" required hint="Up to 2 decimals. Example: 0.5 = 50 smallest units.">
            <Input inputMode="decimal" value={adjustForm.credits} onChange={(e) => setAdjustForm((f) => ({ ...f, credits: e.target.value }))} placeholder="1" />
          </Field>
          <Field label="Reason" required>
            <Textarea rows={3} value={adjustForm.reason} onChange={(e) => setAdjustForm((f) => ({ ...f, reason: e.target.value }))} placeholder="Mandatory audit reason" />
          </Field>
        </div>
      </Modal>

      {/* Partner ticket modal */}
      <Modal open={ticketModalOpen} onOpenChange={setTicketModalOpen} title={String(ticketDetail?.ticket.subject || "Partner ticket")} description={`Partner: ${String(ticketDetail?.ticket.partnerName || "")}`} wide>
        <div className="space-y-3">
          {(ticketDetail?.messages || []).map((m) => (
            <div key={String(m.id)} className={`rounded-xl p-3 text-sm ${m.authorType === "admin" ? "bg-indigo-50" : "bg-slate-50"}`}>
              <p className="text-xs font-semibold text-slate-600">{String(m.authorName || m.authorType)} · {formatDate(m.createdAt, true)}</p>
              <p className="mt-1 whitespace-pre-wrap text-slate-800">{String(m.body || "")}</p>
            </div>
          ))}
          <div className="space-y-2 border-t border-slate-100 pt-3">
            <Textarea rows={3} value={ticketReply} onChange={(e) => setTicketReply(e.target.value)} placeholder="Reply to partner…" />
            <div className="flex flex-wrap items-center gap-2">
              <Select value={ticketStatus} onChange={(e) => setTicketStatus(e.target.value)} className="w-44">
                <option value="open">Open</option>
                <option value="in_progress">In progress</option>
                <option value="closed">Closed</option>
              </Select>
              <Button loading={busy} disabled={!ticketReply.trim()} onClick={() => void replyTicket()}>Send reply</Button>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}


