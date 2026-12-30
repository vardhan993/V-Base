import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  Building2,
  Coins,
  Download,
  LifeBuoy,
  Package,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Users,
} from "lucide-react";
import { api, downloadAndSave } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { createRequestGate, useDebouncedValue } from "@/lib/useDebouncedValue";
import { CURRENCIES } from "@/lib/currency";
import { FESTIVAL_THEMES, applyFestivalTheme } from "@/lib/festivalThemes";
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
  Select,
  StatCard,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  statusTone,
  buttonClasses,
} from "@/components/ui";
import type { EnrichField, EnrichFieldPrices, EnrichmentConfig, FieldPrices, FreePlanConfig, PackageDef, PublicConfig, TicketMessage } from "@/lib/types";
import { formatDate, formatMoney, TICKET_STATUSES } from "@/lib/utils";

interface AdminOrg {
  id: string;
  name: string;
  status: string;
  planId: string;
  ownerId: string;
  ownerEmail: string;
  creditBalance: number;
  seatLimit: number;
  exportAllowed: boolean;
  bulkUnlockAllowed: boolean;
  supportLevel: string;
  usage: { day: string; searches: number; unlocks: number; exports: number };
  createdAt: string;
}

interface AdminOverview {
  stats: {
    orgs: number;
    orgsActive: number;
    orgsSuspended: number;
    users: number;
    platformAdmins: number;
    partners: number;
    transactions: number;
    searches: number;
    unlocks: number;
    creditsConsumed: number;
    creditsIssued: number;
    revenueRecorded: number;
    tickets: number;
    openTickets: number;
    pendingWithdrawals?: number;
    approvedPartnerLeads?: number;
    retainedCredits?: number;
    partnerCommissionUnits?: number;
    freePlanUsers?: number;
    paidPlanUsers?: number;
  };
  orgs: AdminOrg[];
  config: PublicConfig;
  admins: Array<{ uid: string; email: string; role: string; active: boolean; note?: string; createdAt?: string }>;
  deletionRequests: Array<Record<string, unknown>>;
  creditRequests: Array<Record<string, unknown>>;
  recentAudit: Array<Record<string, unknown>>;
  recentTransactions: Array<Record<string, unknown>>;
}

interface AdminHealth {
  status: string;
  checks: Array<{ name: string; status: string; detail: string; latencyMs?: number }>;
  checkedAt: string;
  checkedBy: string;
  responseMs: number;
}

interface OrgDetail {
  org: Record<string, unknown> & { id: string };
  wallet: { balance: number; purchased: number; consumed: number; promotional: number; granted: number };
  members: Array<{ uid: string; email: string; name: string; role: string; status: string }>;
  ledger: Array<Record<string, unknown>>;
  tickets: Array<{ id: string; subject: string; status: string }>;
  grants: Array<{ uid: string; expiresAt: string; reason: string }>;
}

interface AdminConfig extends PublicConfig {
  fieldPrices: FieldPrices;
  freePlan: FreePlanConfig;
  enrichment: EnrichmentConfig;
  categoryCosts: Record<string, number>;
  starterPlanId: string;
  searchLimitPerDay: number;
  unlockLimitPerDay: number;
  exportLimitPerDay: number;
  bulkUnlockMax: number;
  maxPageSize: number;
}

interface AdminTicket {
  id: string;
  orgId: string;
  orgName?: string;
  subject: string;
  status: string;
  priority: string;
  category: string;
  createdAt: string;
  updatedAt: string;
  resolution?: string;
}

const ENRICH_PRICING_FIELDS: Array<[EnrichField, string]> = [
  ["email", "Business email"],
  ["phone", "Business phone"],
  ["linkedin", "LinkedIn profile"],
  ["website", "Company website"],
  ["company", "Company"],
  ["jobTitle", "Job title"],
  ["location", "Location"],
  ["industry", "Industry"],
  ["companySize", "Company size"],
];

function normalizeEnrichment(input: EnrichmentConfig | undefined): EnrichmentConfig {
  const prices = (input?.fieldPrices || {}) as Partial<EnrichFieldPrices>;
  const fieldPrices = {} as EnrichFieldPrices;
  for (const [key] of ENRICH_PRICING_FIELDS) {
    const value = Number(prices[key]);
    fieldPrices[key] = Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
  }
  return {
    fieldPrices,
    verificationPolicy: input?.verificationPolicy === "verified_only" ? "verified_only" : "format_valid",
  };
}

const EMPTY_PACKAGE: PackageDef = {
  id: "",
  name: "",
  price: 0,
  currency: "INR",
  credits: 0,
  validityDays: 365,
  seats: 1,
  exportAllowed: false,
  bulkUnlockAllowed: false,
  supportLevel: "Email support",
  extraCreditPrice: 0,
  features: [],
  popular: false,
  active: true,
};

function packageToForm(p: PackageDef) {
  return {
    id: p.id,
    name: p.name,
    price: String(p.price),
    currency: p.currency,
    credits: String(p.credits),
    validityDays: String(p.validityDays),
    seats: String(p.seats),
    exportAllowed: p.exportAllowed,
    bulkUnlockAllowed: p.bulkUnlockAllowed,
    supportLevel: p.supportLevel,
    extraCreditPrice: String(p.extraCreditPrice),
    features: p.features.join("\n"),
    popular: Boolean(p.popular),
    active: p.active !== false,
  };
}

export function AdminPage() {
  const { me, refreshMe } = useAuth();
  const [tab, setTab] = useState("overview");
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [config, setConfig] = useState<AdminConfig | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const [orgSearch, setOrgSearch] = useState("");
  const [selectedOrg, setSelectedOrg] = useState<OrgDetail | null>(null);
  const [orgDetailOpen, setOrgDetailOpen] = useState(false);

  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjust, setAdjust] = useState({ orgId: "", action: "grant", credits: "10", reason: "", paymentReference: "", verifiedPayment: false, amountPaid: "" });
  const [busy, setBusy] = useState(false);

  const [pkgOpen, setPkgOpen] = useState(false);
  const [pkgForm, setPkgForm] = useState(packageToForm(EMPTY_PACKAGE));

  const [tickets, setTickets] = useState<AdminTicket[]>([]);
  const [ticketStatus, setTicketStatus] = useState("");
  const [ticketOpen, setTicketOpen] = useState(false);
  const [ticketDetail, setTicketDetail] = useState<{ ticket: AdminTicket; messages: TicketMessage[] } | null>(null);
  const [ticketReply, setTicketReply] = useState("");
  const [ticketNewStatus, setTicketNewStatus] = useState("In Progress");
  const [ticketResolution, setTicketResolution] = useState("");
  const [ticketPriority, setTicketPriority] = useState("normal");

  const [admins, setAdmins] = useState<Array<{ uid: string; email: string; role?: string; active: boolean; note?: string; createdAt?: string }>>([]);
  const [newAdminEmail, setNewAdminEmail] = useState("");
  const [newAdminNote, setNewAdminNote] = useState("");
  const [newAdminRole] = useState<"admin">("admin");

  const [users, setUsers] = useState<Array<Record<string, unknown>>>([]);
  const [userSearch, setUserSearch] = useState("");

  const [health, setHealth] = useState<AdminHealth | null>(null);
  const [transactions, setTransactions] = useState<Array<Record<string, unknown>>>([]);
  const [txSearch, setTxSearch] = useState("");
  const [txType, setTxType] = useState("");
  const [txStatus, setTxStatus] = useState("");
  const [selectedTx, setSelectedTx] = useState<Record<string, unknown> | null>(null);
  const [txOpen, setTxOpen] = useState(false);
  const [auditSearch, setAuditSearch] = useState("");
  const debouncedUserSearch = useDebouncedValue(userSearch, 300);
  const debouncedTxSearch = useDebouncedValue(txSearch, 300);
  const debouncedOrgSearch = useDebouncedValue(orgSearch, 200);
  const debouncedAuditSearch = useDebouncedValue(auditSearch, 200);
  const usersGate = useRef(createRequestGate()).current;
  const transactionsGate = useRef(createRequestGate()).current;
  const [orgDataCollection, setOrgDataCollection] = useState("contacts");
  const [orgData, setOrgData] = useState<Array<Record<string, unknown>>>([]);
  const [orgDataNext, setOrgDataNext] = useState<string | null>(null);
  const [orgDataLoading, setOrgDataLoading] = useState(false);

  const [creditRequests, setCreditRequests] = useState<Array<Record<string, unknown>>>([]);
  const [payOpen, setPayOpen] = useState(false);
  const [payForm, setPayForm] = useState<{ id: string; reference: string; amount: string }>({ id: "", reference: "", amount: "" });

  const [analytics, setAnalytics] = useState<Record<string, unknown> | null>(null);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [deletionRequests, setDeletionRequests] = useState<Array<Record<string, unknown>>>([]);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purgeName, setPurgeName] = useState("");

  const loadOverview = useCallback(() => {
    setLoading(true);
    api
      .get<AdminOverview>("/admin/overview")
      .then(async (res) => {
        setOverview(res);
        setCreditRequests(res.creditRequests || []);
        setDeletionRequests(res.deletionRequests || []);
        const cfg = await api.get<{ config: AdminConfig }>("/admin/config");
        setConfig(cfg.config);
        api.get<AdminHealth>("/admin/health").then(setHealth).catch(() => undefined);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the admin center."))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const loadTickets = useCallback(() => {
    api
      .get<{ tickets: AdminTicket[] }>(`/admin/tickets${ticketStatus ? `?status=${encodeURIComponent(ticketStatus)}` : ""}`)
      .then((r) => setTickets(r.tickets || []))
      .catch((e) => toast(e instanceof Error ? e.message : "Could not load tickets.", "error"));
  }, [ticketStatus]);

  useEffect(() => {
    if (tab === "tickets") loadTickets();
  }, [tab, loadTickets]);

  const loadAdmins = useCallback(() => {
    api.get<{ admins: Array<{ uid: string; email: string; role?: string; active: boolean; note?: string; createdAt?: string }> }>("/admin/admins").then((r) => setAdmins(r.admins || [])).catch(() => undefined);
  }, []);

  const loadUsers = useCallback(() => {
    const requestId = usersGate.next();
    api
      .get<{ users: Array<Record<string, unknown>> }>(`/admin/users?q=${encodeURIComponent(debouncedUserSearch)}`)
      .then((r) => {
        if (usersGate.isCurrent(requestId)) setUsers(r.users || []);
      })
      .catch(() => undefined);
  }, [debouncedUserSearch, usersGate]);

  const loadAnalytics = useCallback(() => {
    api.get<Record<string, unknown>>("/admin/analytics").then(setAnalytics).catch(() => undefined);
    api.get<{ logs: Array<Record<string, unknown>> }>("/admin/audit").then((r) => setAuditLogs(r.logs || [])).catch(() => undefined);
  }, []);

  const loadTransactions = useCallback(() => {
    const params = new URLSearchParams();
    if (debouncedTxSearch.trim()) params.set("q", debouncedTxSearch.trim());
    if (txType) params.set("type", txType);
    if (txStatus) params.set("status", txStatus);
    const requestId = transactionsGate.next();
    api
      .get<{ transactions: Array<Record<string, unknown>> }>(`/admin/transactions${params.toString() ? `?${params.toString()}` : ""}`)
      .then((r) => {
        if (transactionsGate.isCurrent(requestId)) setTransactions(r.transactions || []);
      })
      .catch((e) => {
        if (transactionsGate.isCurrent(requestId)) toast(e instanceof Error ? e.message : "Could not load transactions.", "error");
      });
  }, [debouncedTxSearch, txType, txStatus, transactionsGate]);

  useEffect(() => {
    if (tab === "team") { loadAdmins(); loadUsers(); }
    if (tab === "audit") loadAnalytics();
    if (tab === "analytics") loadAnalytics();
    if (tab === "transactions") loadTransactions();
    if (tab === "health") api.get<AdminHealth>("/admin/health").then(setHealth).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, loadAdmins, loadUsers, loadAnalytics, loadTransactions]);

  const loadOrgData = async (orgId: string, collection: string, pageToken?: string) => {
    setOrgDataLoading(true);
    try {
      const params = new URLSearchParams({ collection, pageSize: "50" });
      if (pageToken) params.set("pageToken", pageToken);
      const res = await api.get<{ records: Array<Record<string, unknown>>; nextPageToken?: string | null }>(`/admin/orgs/${orgId}/data?${params.toString()}`);
      setOrgData((prev) => (pageToken ? [...prev, ...(res.records || [])] : res.records || []));
      setOrgDataNext(res.nextPageToken || null);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load workspace data.", "error");
    } finally {
      setOrgDataLoading(false);
    }
  };

  const openOrg = async (orgId: string) => {
    try {
      const detail = await api.get<OrgDetail>(`/admin/orgs/${orgId}`);
      setSelectedOrg(detail);
      setOrgDetailOpen(true);
      setOrgDataCollection("contacts");
      setOrgData([]);
      setOrgDataNext(null);
      await loadOrgData(orgId, "contacts");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load the organization.", "error");
    }
  };

  const patchOrg = async (orgId: string, body: Record<string, unknown>, message = "Organization updated.") => {
    try {
      await api.patch(`/admin/orgs/${orgId}`, body);
      toast(message, "success");
      loadOverview();
      if (orgDetailOpen) await openOrg(orgId);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Update failed.", "error");
    }
  };

  const updateMember = async (orgId: string, uid: string, body: Record<string, unknown>) => {
    try {
      await api.patch(`/admin/orgs/${orgId}/members/${uid}`, body);
      toast("Workspace member updated.", "success");
      await openOrg(orgId);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Member update failed.", "error");
    }
  };

  const submitAdjust = async () => {
    setBusy(true);
    try {
      const res = await api.post<{ balance: number }>("/admin/credits/adjust", {
        orgId: adjust.orgId,
        action: adjust.action,
        credits: Number(adjust.credits),
        reason: adjust.reason.trim(),
        paymentReference: adjust.paymentReference.trim(),
        verifiedPayment: adjust.verifiedPayment,
        amountPaid: Number(adjust.amountPaid || 0),
      });
      toast(`Credits adjusted. New balance: ${res.balance}.`, "success");
      setAdjustOpen(false);
      setAdjust({ ...adjust, credits: "10", reason: "", paymentReference: "", verifiedPayment: false, amountPaid: "" });
      loadOverview();
      if (orgDetailOpen && selectedOrg) await openOrg(selectedOrg.org.id);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Adjustment failed.", "error");
    } finally {
      setBusy(false);
    }
  };

  const reverseEntry = async (orgId: string, ledgerId: string) => {
    const reason = window.prompt("Reason for reversing this ledger entry:");
    if (!reason) return;
    try {
      await api.post("/admin/credits/reverse", { orgId, ledgerId, reason });
      toast("Entry reversed.", "success");
      await openOrg(orgId);
      loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Reversal failed.", "error");
    }
  };

  const grantSupport = async (orgId: string) => {
    const reason = window.prompt("Reason for support access (recorded in the audit log):");
    if (!reason) return;
    try {
      await api.post(`/admin/orgs/${orgId}/support-grants`, { reason, minutes: 30 });
      sessionStorage.setItem("vbase:support-org", orgId);
      await refreshMe();
      toast("Support access granted for 30 minutes. Opening the workspace.", "success");
      window.location.assign("/app");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not grant support access.", "error");
    }
  };

  const purgeOrg = async () => {
    if (!selectedOrg) return;
    setBusy(true);
    try {
      const res = await api.post<{ deletedDocs: number }>(`/admin/orgs/${selectedOrg.org.id}/purge`, { confirmName: purgeName, confirmDelete: true });
      toast(`Workspace purged (${res.deletedDocs} documents deleted).`, "success");
      setPurgeOpen(false);
      setOrgDetailOpen(false);
      setSelectedOrg(null);
      loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Purge failed.", "error");
    } finally {
      setBusy(false);
    }
  };

  const saveConfig = async () => {
    if (!config) return;
    setBusy(true);
    try {
      const payload = {
        companyName: config.companyName,
        supportEmail: config.supportEmail,
        supportHours: config.supportHours,
        supportNote: config.supportNote,
        unlockCost: Number(config.unlockCost),
        fieldPrices: {
          fullName: Number(config.fieldPrices?.fullName ?? 0),
          email: Number(config.fieldPrices?.email ?? 0),
          phone: Number(config.fieldPrices?.phone ?? 0),
          linkedin: Number(config.fieldPrices?.linkedin ?? 0),
        },
        enrichment: normalizeEnrichment(config.enrichment),
        freePlan: {
          enabled: config.freePlan?.enabled !== false,
          monthlyCredits: Number(config.freePlan.monthlyCredits ?? 0),
          seats: Number(config.freePlan.seats ?? 0),
          savedLeads: Number(config.freePlan.savedLeads ?? 0),
          searchLimitPerDay: Number(config.freePlan.searchLimitPerDay ?? 0),
          unlockLimitPerDay: Number(config.freePlan.unlockLimitPerDay ?? 0),
          maxWorkspaces: Number(config.freePlan.maxWorkspaces ?? 0),
        },
        starterCredits: Number(config.freePlan.monthlyCredits),
        starterPlanId: config.starterPlanId,
        searchLimitPerDay: Number(config.searchLimitPerDay),
        unlockLimitPerDay: Number(config.unlockLimitPerDay),
        exportLimitPerDay: Number(config.exportLimitPerDay),
        bulkUnlockMax: Number(config.bulkUnlockMax),
        maxPageSize: Number(config.maxPageSize),
        modules: config.modules,
        maintenance: config.maintenance,
        announcements: config.announcements,
        legal: config.legal,
        legalEntity: {
          entityName: String(config.legalEntity?.entityName || "").trim(),
          entityType: String(config.legalEntity?.entityType || "").trim(),
          registrationNumber: String(config.legalEntity?.registrationNumber || "").trim(),
          address: String(config.legalEntity?.address || "").trim(),
          contactEmail: String(config.legalEntity?.contactEmail || "").trim(),
          jurisdiction: String(config.legalEntity?.jurisdiction || "").trim(),
        },
        packages: config.packages,
        festivalTheme: config.festivalTheme || { themeId: "default", bannerText: "" },
      };
      const res = await api.put<{ config: AdminConfig }>("/admin/config", payload);
      setConfig(res.config);
      applyFestivalTheme(res.config.festivalTheme?.themeId, res.config.festivalTheme?.bannerText);
      toast("Configuration saved.", "success");
      loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save configuration.", "error");
    } finally {
      setBusy(false);
    }
  };

  const savePackage = async () => {
    setBusy(true);
    try {
      const body = {
        id: pkgForm.id.trim().toLowerCase(),
        name: pkgForm.name.trim(),
        price: Number(pkgForm.price),
        currency: pkgForm.currency.trim() || "INR",
        credits: Number(pkgForm.credits),
        validityDays: Number(pkgForm.validityDays),
        seats: Number(pkgForm.seats),
        exportAllowed: pkgForm.exportAllowed,
        bulkUnlockAllowed: pkgForm.bulkUnlockAllowed,
        supportLevel: pkgForm.supportLevel.trim() || "Email support",
        extraCreditPrice: Number(pkgForm.extraCreditPrice),
        features: pkgForm.features.split("\n").map((s) => s.trim()).filter(Boolean),
        popular: pkgForm.popular,
        active: pkgForm.active,
      };
      const partnerCreditInr = Number(config?.referral?.creditToInrPaise ?? 500) / 100;
      const minPricePerCredit = Math.ceil((partnerCreditInr + 0.01) * 100) / 100;
      const minExtra = Math.max(1, minPricePerCredit, body.credits > 0 ? Math.ceil(body.price / body.credits) : 1);
      if (body.credits > 0 && body.price / body.credits < minPricePerCredit) {
        toast(`Plan price per credit must be at least ${minPricePerCredit} after partner commission limits. Raise the price or reduce credits.`, "error");
        setBusy(false);
        return;
      }
      if (!Number.isFinite(body.extraCreditPrice) || body.extraCreditPrice < minExtra) {
        toast(`Extra credit price must be at least ${minExtra} to keep every sale profitable after partner commissions.`, "error");
        setBusy(false);
        return;
      }
      const exists = config?.packages.some((p) => p.id === body.id);
      if (exists) await api.put(`/admin/packages/${body.id}`, body);
      else await api.post("/admin/packages", body);
      toast("Package saved.", "success");
      setPkgOpen(false);
      loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save the package.", "error");
    } finally {
      setBusy(false);
    }
  };

  const archivePackage = async (id: string) => {
    if (!window.confirm(`Archive package ${id}? Existing customers keep their current plan.`)) return;
    try {
      await api.del(`/admin/packages/${id}`);
      toast("Package archived.", "success");
      loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not archive the package.", "error");
    }
  };

  const openTicket = async (t: AdminTicket) => {
    try {
      const res = await api.get<{ ticket: AdminTicket; messages: TicketMessage[] }>(`/admin/tickets/${t.id}?orgId=${encodeURIComponent(t.orgId)}`);
      setTicketDetail(res);
      setTicketReply("");
      setTicketNewStatus(res.ticket.status === "Open" ? "In Progress" : res.ticket.status);
      setTicketResolution(res.ticket.resolution || "");
      setTicketPriority(res.ticket.priority || "normal");
      setTicketOpen(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load the ticket.", "error");
    }
  };

  const replyTicket = async () => {
    if (!ticketDetail) return;
    setBusy(true);
    try {
      await api.post(`/admin/tickets/${ticketDetail.ticket.id}/reply`, {
        orgId: ticketDetail.ticket.orgId,
        body: ticketReply.trim(),
        status: ticketNewStatus,
        resolution: ticketResolution.trim(),
      });
      if (ticketResolution.trim() || ticketPriority !== ticketDetail.ticket.priority) {
        await api.patch(`/admin/tickets/${ticketDetail.ticket.id}`, {
          orgId: ticketDetail.ticket.orgId,
          status: ticketNewStatus,
          priority: ticketPriority,
          resolution: ticketResolution.trim(),
        });
      }
      toast("Reply sent.", "success");
      setTicketOpen(false);
      loadTickets();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not reply.", "error");
    } finally {
      setBusy(false);
    }
  };

  const markPaid = async () => {
    setBusy(true);
    try {
      await api.patch(`/admin/credits/requests/${payForm.id}`, {
        status: "paid",
        paymentReference: payForm.reference.trim(),
        amountPaid: Number(payForm.amount || 0),
      });
      toast("Payment recorded and credits added.", "success");
      setPayOpen(false);
      loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not mark as paid.", "error");
    } finally {
      setBusy(false);
    }
  };

  const cancelRequest = async (id: string) => {
    if (!window.confirm("Cancel this credit request?")) return;
    try {
      await api.patch(`/admin/credits/requests/${id}`, { status: "cancelled" });
      toast("Request cancelled.", "success");
      loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not cancel.", "error");
    }
  };

  const addAdmin = async () => {
    try {
      await api.post("/admin/admins", { email: newAdminEmail.trim(), note: newAdminNote.trim(), role: newAdminRole });
      toast("Platform administrator granted. Only the original owner is Super Admin.", "success");
      setNewAdminEmail("");
      setNewAdminNote("");
      loadAdmins();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not grant admin access.", "error");
    }
  };

  const revokeAdmin = async (uid: string) => {
    if (!window.confirm("Remove this platform administrator?")) return;
    try {
      await api.del(`/admin/admins/${uid}`);
      toast("Administrator removed.", "success");
      loadAdmins();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not remove admin.", "error");
    }
  };

  const toggleUser = async (uid: string, status: string) => {
    try {
      await api.patch(`/admin/users/${uid}`, { status: status === "active" ? "disabled" : "active" });
      toast("User updated.", "success");
      loadUsers();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update the user.", "error");
    }
  };

  const completeDeletion = async (id: string, status: "completed" | "rejected") => {
    try {
      await api.patch(`/admin/deletion-requests/${id}`, { status });
      toast(`Deletion request ${status}.`, "success");
      loadOverview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update the request.", "error");
    }
  };

  if (loading && !overview) {
    return <PageHeader title="Super Admin" subtitle="Loading platform data…" />;
  }

  const stats = overview?.stats;
  const filteredOrgs = (overview?.orgs || []).filter((o) => !debouncedOrgSearch || `${o.name} ${o.id} ${o.ownerEmail}`.toLowerCase().includes(debouncedOrgSearch.toLowerCase()));
  const filteredAuditLogs = auditLogs.filter((a) =>
    !debouncedAuditSearch.trim() || `${a.action || ""} ${a.actorEmail || ""} ${a.target || ""} ${JSON.stringify(a.meta || {})}`.toLowerCase().includes(debouncedAuditSearch.trim().toLowerCase())
  );

  return (
    <div>
      <PageHeader
        title={me?.isPlatformOwner ? "Platform owner control center" : "Super Admin control center"}
        subtitle="Complete platform view: customers, data, credits, transactions, health, access, support and audit. Access is server-enforced."
        actions={
          <>
            <Link to="/admin/referrals" className={buttonClasses("primary")}><Users className="h-4 w-4" /> Referral & earnings center</Link>
            <Button variant="outline" onClick={() => loadOverview()}><RefreshCw className="h-4 w-4" /> Refresh</Button>
            <Button variant="outline" onClick={async () => { try { await downloadAndSave("/admin/export", "vbase-platform-config.json"); toast("Platform configuration exported.", "success"); } catch (e) { toast(e instanceof Error ? e.message : "Export failed.", "error"); } }}>
              <Download className="h-4 w-4" /> Export config
            </Button>
          </>
        }
      />
      {error && <Alert tone="error" className="mb-4">{error}</Alert>}
      {config?.maintenance.enabled && <Alert tone="warning" className="mb-4" title="Maintenance mode is enabled">{config.maintenance.message || "Customer workspace actions are blocked."}</Alert>}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="health">App health</TabsTrigger>
          <TabsTrigger value="transactions">Transactions</TabsTrigger>
          <TabsTrigger value="customers">Customers</TabsTrigger>
          <TabsTrigger value="credit-requests">Credit requests ({creditRequests.filter((r) => r.status === "pending").length})</TabsTrigger>
          <TabsTrigger value="tickets">Support tickets</TabsTrigger>
          <TabsTrigger value="config">Configuration & packages</TabsTrigger>
          <TabsTrigger value="analytics">Analytics</TabsTrigger>
          <TabsTrigger value="team">Admins & users</TabsTrigger>
          <TabsTrigger value="audit">Audit & deletions</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Registered users" value={stats?.users ?? 0} icon={<Users className="h-4 w-4" />} />
            <StatCard label="Active organizations" value={`${stats?.orgsActive ?? 0} / ${stats?.orgs ?? 0}`} icon={<Building2 className="h-4 w-4" />} />
            <StatCard label="Prospect searches" value={(stats?.searches ?? 0).toLocaleString()} icon={<Search className="h-4 w-4" />} />
            <StatCard label="Prospect unlocks" value={(stats?.unlocks ?? 0).toLocaleString()} icon={<Activity className="h-4 w-4" />} />
            <StatCard label="Credits consumed" value={(stats?.creditsConsumed ?? 0).toLocaleString()} icon={<Coins className="h-4 w-4" />} />
            <StatCard label="Credits issued" value={(stats?.creditsIssued ?? 0).toLocaleString()} hint="Starter, promotional, grants and verified purchases" icon={<Coins className="h-4 w-4" />} />
            <StatCard label="Verified payments recorded" value={formatMoney(stats?.revenueRecorded ?? 0, "INR")} hint="Only verified purchase entries. Manual grants are never counted as revenue." icon={<Shield className="h-4 w-4" />} />
            <StatCard label="Open support tickets" value={stats?.openTickets ?? 0} hint={`${stats?.tickets ?? 0} tickets in total`} icon={<LifeBuoy className="h-4 w-4" />} />
            <StatCard label="Suspended organizations" value={stats?.orgsSuspended ?? 0} icon={<Building2 className="h-4 w-4" />} />
            <StatCard label="Platform admins" value={stats?.platformAdmins ?? 0} icon={<Shield className="h-4 w-4" />} />
            <StatCard label="Referral partners" value={stats?.partners ?? 0} icon={<Users className="h-4 w-4" />} />
            <StatCard label="Financial transactions" value={(stats?.transactions ?? 0).toLocaleString()} icon={<Coins className="h-4 w-4" />} />
            <StatCard label="Approved partner leads" value={stats?.approvedPartnerLeads ?? 0} icon={<Users className="h-4 w-4" />} />
            <StatCard label="Platform retained credits" value={(stats?.retainedCredits ?? 0).toLocaleString()} hint="V-Base share after contributor commissions" icon={<Coins className="h-4 w-4" />} />
            <StatCard label="Partner commissions" value={(stats?.partnerCommissionUnits ?? 0).toLocaleString()} hint="Credit units allocated to contributors" icon={<Coins className="h-4 w-4" />} />
            <StatCard label="Pending withdrawals" value={stats?.pendingWithdrawals ?? 0} hint="Partner payout requests awaiting review" icon={<Shield className="h-4 w-4" />} />
            <StatCard label="Free plan users" value={stats?.freePlanUsers ?? 0} icon={<Users className="h-4 w-4" />} />
            <StatCard label="Paid plan users" value={stats?.paidPlanUsers ?? 0} icon={<Users className="h-4 w-4" />} />
          </div>
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="text-base font-bold text-slate-900">Recent platform activity</h2>
              {overview?.recentAudit.length === 0 ? <p className="mt-3 text-sm text-slate-400">No platform audit entries yet.</p> : (
                <ul className="mt-3 divide-y divide-slate-100">
                  {overview?.recentAudit.slice(0, 10).map((a) => (
                    <li key={String(a.id)} className="flex items-center justify-between gap-2 py-2 text-sm">
                      <span className="font-medium text-slate-800">{String(a.action)}</span>
                      <span className="text-xs text-slate-400">{String(a.actorEmail || "")} · {formatDate(a.createdAt, true)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="p-5">
              <h2 className="flex items-center justify-between gap-2 text-base font-bold text-slate-900">
                <span>Application health</span>
                <Badge tone={health?.status === "healthy" ? "green" : health?.status === "degraded" ? "amber" : "red"}>{health?.status || "checking"}</Badge>
              </h2>
              {health ? (
                <ul className="mt-3 space-y-2 text-sm">
                  {health.checks.map((check) => (
                    <li key={check.name} className="flex items-start justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2">
                      <span>
                        <span className="font-medium text-slate-800">{check.name}</span>
                        <span className="mt-0.5 block text-xs text-slate-500">{check.detail}</span>
                      </span>
                      <Badge tone={check.status === "ok" ? "green" : check.status === "warn" ? "amber" : "red"}>{check.status}</Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-sm text-slate-400">Health checks are loading.</p>
              )}
              {health && <p className="mt-3 text-xs text-slate-400">Checked {formatDate(health.checkedAt, true)} · {health.responseMs} ms</p>}
            </Card>
            <Card className="p-5">
              <h2 className="text-base font-bold text-slate-900">Current configuration</h2>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-xs uppercase text-slate-400">Unlock all fields</dt><dd className="font-bold">{config?.unlockCost} credits</dd></div>
                <div><dt className="text-xs uppercase text-slate-400">Field prices</dt><dd className="font-bold">Name {config?.fieldPrices?.fullName ?? 0} · Email {config?.fieldPrices?.email ?? 0} · Phone {config?.fieldPrices?.phone ?? 0} · LinkedIn {config?.fieldPrices?.linkedin ?? 0}</dd></div>
                <div><dt className="text-xs uppercase text-slate-400">Free plan</dt><dd className="font-bold">{config?.freePlan?.monthlyCredits} credits/mo · {config?.freePlan?.seats} seats</dd></div>
                <div><dt className="text-xs uppercase text-slate-400">Search limit / day</dt><dd className="font-bold">{config?.searchLimitPerDay}</dd></div>
                <div><dt className="text-xs uppercase text-slate-400">Unlock limit / day</dt><dd className="font-bold">{config?.unlockLimitPerDay}</dd></div>
                <div><dt className="text-xs uppercase text-slate-400">Export limit / day</dt><dd className="font-bold">{config?.exportLimitPerDay}</dd></div>
                <div><dt className="text-xs uppercase text-slate-400">Support email</dt><dd className="break-all font-semibold">{config?.supportEmail || "Not set"}</dd></div>
              </dl>
              <p className="mt-3 text-xs text-slate-400">Change these values in Configuration. Modules: {Object.entries(config?.modules || {}).map(([k, v]) => `${k}:${v ? "on" : "off"}`).join(" · ")}</p>
            </Card>
            <Card className="p-5">
              <h2 className="text-base font-bold text-slate-900">Recent transactions</h2>
              {overview?.recentTransactions.length === 0 ? <p className="mt-3 text-sm text-slate-400">No transactions recorded yet.</p> : (
                <ul className="mt-3 divide-y divide-slate-100">
                  {overview?.recentTransactions.slice(0, 8).map((t) => (
                    <li key={String(t.id)} className="flex items-center justify-between gap-2 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-slate-800">{String(t.type || "transaction")} · {String(t.reason || t.id)}</span>
                        <span className="text-xs text-slate-400">{String(t.orgId || t.partnerId || t.userId || "platform")} · {formatDate(t.createdAt, true)}</span>
                      </span>
                      <span className="text-right text-xs font-semibold text-slate-700">{Number(t.creditsDeducted || 0) > 0 ? `-${Number(t.creditsDeducted || 0)} credits` : formatMoney(Number(t.amountPaise || 0) / 100, String(t.currency || "INR"))}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="health">
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">Application health</h2>
                <p className="mt-1 text-xs text-slate-500">Live checks from the Worker API and its dependencies.</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => api.get<AdminHealth>("/admin/health").then(setHealth).catch(() => undefined)}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>
            </div>
            {!health ? <p className="mt-4 text-sm text-slate-400">Loading health checks…</p> : (
              <>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Badge tone={health.status === "healthy" ? "green" : health.status === "degraded" ? "amber" : "red"}>{health.status}</Badge>
                  <span className="text-xs text-slate-500">Checked {formatDate(health.checkedAt, true)} · {health.responseMs} ms · by {health.checkedBy}</span>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  {health.checks.map((check) => (
                    <div key={check.name} className="rounded-xl border border-slate-200 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-slate-800">{check.name}</p>
                        <Badge tone={check.status === "ok" ? "green" : check.status === "warn" ? "amber" : "red"}>{check.status}</Badge>
                      </div>
                      <p className="mt-2 text-sm text-slate-500">{check.detail}</p>
                      {check.latencyMs !== undefined && <p className="mt-1 text-xs text-slate-400">{check.latencyMs} ms</p>}
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="transactions">
          <Card className="mb-4 p-3">
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="relative sm:col-span-2">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input value={txSearch} onChange={(e) => setTxSearch(e.target.value)} placeholder="Search transaction ID, workspace, user, partner or reason…" className="pl-9" />
              </div>
              <div className="flex gap-2">
                <Select value={txType} onChange={(e) => setTxType(e.target.value)} className="w-auto">
                  <option value="">All types</option>
                  {["contact_unlock", "admin_grant", "admin_adjustment", "purchase", "refund", "reversal", "withdrawal_payment", "commission"].map((t) => <option key={t} value={t}>{t}</option>)}
                </Select>
                <Select value={txStatus} onChange={(e) => setTxStatus(e.target.value)} className="w-auto">
                  <option value="">All statuses</option>
                  {["completed", "pending", "approved", "paid", "reversed", "failed"].map((s) => <option key={s} value={s}>{s}</option>)}
                </Select>
                <Button variant="outline" size="sm" onClick={() => loadTransactions()}><RefreshCw className="h-3.5 w-3.5" /></Button>
              </div>
            </div>
          </Card>
          {transactions.length === 0 ? (
            <EmptyState icon={<Coins className="h-5 w-5" />} title="No transactions match" body="Transactions appear here when credits, unlocks, purchases, reversals or withdrawals are recorded." />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-4 py-3">Transaction</th><th className="px-4 py-3">Type</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Workspace</th><th className="px-4 py-3">Credits</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3">Created</th><th className="px-4 py-3 text-right">Actions</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {transactions.map((t) => (
                      <tr key={String(t.id)}>
                        <td className="px-4 py-3">
                          <p className="font-mono text-xs font-semibold text-slate-800">{String(t.id || "")}</p>
                          <p className="max-w-[260px] truncate text-xs text-slate-500">{String(t.reason || "")}</p>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">{String(t.type || "")}</td>
                        <td className="px-4 py-3"><Badge tone={statusTone(String(t.status || ""))}>{String(t.status || "")}</Badge></td>
                        <td className="px-4 py-3 text-xs text-slate-500">{String(t.orgId || t.partnerId || t.userId || "platform")}</td>
                        <td className="px-4 py-3 text-xs font-semibold">{Number(t.creditsDeducted || 0) > 0 ? `-${Number(t.creditsDeducted || 0)}` : `+${Number(t.creditsAdded || 0)}`}</td>
                        <td className="px-4 py-3 text-xs">{formatMoney(Number(t.amountPaise || 0) / 100, String(t.currency || "INR"))}</td>
                        <td className="px-4 py-3 text-xs text-slate-500">{formatDate(t.createdAt, true)}</td>
                        <td className="px-4 py-3 text-right"><Button size="sm" variant="outline" onClick={() => { setSelectedTx(t); setTxOpen(true); }}>Details</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="customers">
          <Card className="mb-4 p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input value={orgSearch} onChange={(e) => setOrgSearch(e.target.value)} placeholder="Search customers by name, ID or owner email…" className="pl-9" />
            </div>
          </Card>
          {filteredOrgs.length === 0 ? (
            <EmptyState icon={<Building2 className="h-5 w-5" />} title="No customer organizations yet" body="Organizations appear here when customers complete onboarding." />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-4 py-3">Organization</th><th className="px-4 py-3">Plan</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Credits</th><th className="px-4 py-3">Usage today</th><th className="px-4 py-3">Created</th><th className="px-4 py-3 text-right">Actions</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredOrgs.map((o) => (
                      <tr key={o.id}>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-800">{o.name}</p>
                          <p className="text-xs text-slate-400">{o.ownerEmail || o.ownerId}</p>
                        </td>
                        <td className="px-4 py-3 capitalize">{o.planId}</td>
                        <td className="px-4 py-3"><Badge tone={statusTone(o.status)}>{o.status}</Badge></td>
                        <td className="px-4 py-3 font-bold">{Number(o.creditBalance || 0).toLocaleString()}</td>
                        <td className="px-4 py-3 text-xs text-slate-500">{o.usage?.searches || 0} searches · {o.usage?.unlocks || 0} unlocks · {o.usage?.exports || 0} exports</td>
                        <td className="px-4 py-3 text-slate-500">{formatDate(o.createdAt)}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <div className="inline-flex flex-wrap justify-end gap-1">
                            <Button size="sm" variant="outline" onClick={() => void openOrg(o.id)}>Details</Button>
                            <Button size="sm" variant="outline" onClick={() => { setAdjust({ ...adjust, orgId: o.id }); setAdjustOpen(true); }}>Credits</Button>
                            <Button size="sm" variant={o.status === "active" ? "destructive" : "primary"} onClick={() => void patchOrg(o.id, { status: o.status === "active" ? "suspended" : "active" }, o.status === "active" ? "Organization suspended." : "Organization reactivated.")}>
                              {o.status === "active" ? "Suspend" : "Reactivate"}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="credit-requests">
          {creditRequests.length === 0 ? (
            <EmptyState icon={<Coins className="h-5 w-5" />} title="No pending credit requests" body="When customers request a plan, it appears here for manual payment verification." />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-4 py-3">Requested</th><th className="px-4 py-3">Organization</th><th className="px-4 py-3">Package</th><th className="px-4 py-3">Credits</th><th className="px-4 py-3">Price</th><th className="px-4 py-3">Note</th><th className="px-4 py-3 text-right">Actions</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {creditRequests.map((r) => (
                      <tr key={String(r.id)}>
                        <td className="px-4 py-3 text-slate-500">{formatDate(r.createdAt, true)}</td>
                        <td className="px-4 py-3 font-medium text-slate-800">{String(r.orgName || r.orgId)}</td>
                        <td className="px-4 py-3">{String(r.packageName || r.packageId)}</td>
                        <td className="px-4 py-3">{Number(r.credits || 0).toLocaleString()}</td>
                        <td className="px-4 py-3">{formatMoney(Number(r.price || 0), String(r.currency || "INR"))}</td>
                        <td className="max-w-[200px] truncate px-4 py-3 text-xs text-slate-500">{String(r.note || "—")}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          {r.status === "pending" ? (
                            <div className="inline-flex gap-1">
                              <Button size="sm" onClick={() => { setPayForm({ id: String(r.id), reference: "", amount: String(r.price || "") }); setPayOpen(true); }}>Mark paid</Button>
                              <Button size="sm" variant="outline" onClick={() => void cancelRequest(String(r.id))}>Cancel</Button>
                            </div>
                          ) : (
                            <Badge tone={statusTone(String(r.status))}>{String(r.status)}</Badge>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="tickets">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Select value={ticketStatus} onChange={(e) => setTicketStatus(e.target.value)} className="w-auto">
              <option value="">All statuses</option>
              {TICKET_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
            <Button variant="outline" size="sm" onClick={() => loadTickets()}><RefreshCw className="h-3.5 w-3.5" /> Refresh</Button>
          </div>
          {tickets.length === 0 ? (
            <EmptyState icon={<LifeBuoy className="h-5 w-5" />} title="No support tickets" body="Customer tickets appear here with status, priority and history." />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-4 py-3">Subject</th><th className="px-4 py-3">Organization</th><th className="px-4 py-3">Category</th><th className="px-4 py-3">Priority</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Updated</th><th className="px-4 py-3 text-right">Open</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {tickets.map((t) => (
                      <tr key={t.id}>
                        <td className="px-4 py-3 font-semibold text-slate-800">{t.subject}</td>
                        <td className="px-4 py-3 text-slate-600">{t.orgName || t.orgId}</td>
                        <td className="px-4 py-3 text-slate-600">{t.category}</td>
                        <td className="px-4 py-3"><Badge tone={t.priority === "urgent" || t.priority === "high" ? "red" : "slate"}>{t.priority}</Badge></td>
                        <td className="px-4 py-3"><Badge tone={statusTone(t.status)}>{t.status}</Badge></td>
                        <td className="px-4 py-3 text-slate-500">{formatDate(t.updatedAt, true)}</td>
                        <td className="px-4 py-3 text-right"><Button size="sm" variant="outline" onClick={() => void openTicket(t)}>Open</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="config">
          {config && (
            <div className="space-y-6">
              <Card className="p-5">
                <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><Settings className="h-4 w-4 text-indigo-600" /> Platform settings</h2>
                <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <Field label="Platform / company name"><Input value={config.companyName} onChange={(e) => setConfig({ ...config, companyName: e.target.value })} /></Field>
                  <Field label="Support email" hint="Leave empty if you have no support email yet."><Input value={config.supportEmail} onChange={(e) => setConfig({ ...config, supportEmail: e.target.value })} placeholder="support@yourcompany.com" /></Field>
                  <Field label="Support hours"><Input value={config.supportHours} onChange={(e) => setConfig({ ...config, supportHours: e.target.value })} placeholder="Mon–Fri, 9:00–18:00 IST" /></Field>
                  <Field label="Support note"><Input value={config.supportNote} onChange={(e) => setConfig({ ...config, supportNote: e.target.value })} /></Field>
                  <Field label="Unlock all fields cost (credits)" hint="Legacy full-prospect unlock price. Field-level unlock uses the prices below."><Input type="number" min={0} value={config.unlockCost} onChange={(e) => setConfig({ ...config, unlockCost: Number(e.target.value) })} /></Field>
                  <Field label="Starter plan (when Free plan is off)"><Select value={config.starterPlanId} onChange={(e) => setConfig({ ...config, starterPlanId: e.target.value })}>{config.packages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
                  <Field label="Search limit per day"><Input type="number" min={1} value={config.searchLimitPerDay} onChange={(e) => setConfig({ ...config, searchLimitPerDay: Number(e.target.value) })} /></Field>
                  <Field label="Unlock limit per day"><Input type="number" min={1} value={config.unlockLimitPerDay} onChange={(e) => setConfig({ ...config, unlockLimitPerDay: Number(e.target.value) })} /></Field>
                  <Field label="Export limit per day"><Input type="number" min={1} value={config.exportLimitPerDay} onChange={(e) => setConfig({ ...config, exportLimitPerDay: Number(e.target.value) })} /></Field>
                  <Field label="Bulk unlock maximum"><Input type="number" min={1} max={100} value={config.bulkUnlockMax} onChange={(e) => setConfig({ ...config, bulkUnlockMax: Number(e.target.value) })} /></Field>
                  <Field label="Max page size"><Input type="number" min={1} max={100} value={config.maxPageSize} onChange={(e) => setConfig({ ...config, maxPageSize: Number(e.target.value) })} /></Field>
                </div>
                <div className="mt-5 grid gap-4 lg:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 p-4">
                    <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Field-by-field unlock prices (credits)</p>
                    <p className="mt-1 text-xs text-slate-400">Each field is priced separately. Contributor commission is calculated on each field unlock transaction.</p>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      {([["fullName", "Contact full name"], ["email", "Business email"], ["phone", "Phone number"], ["linkedin", "LinkedIn profile"]] as const).map(([key, label]) => (
                        <Field key={key} label={label}>
                          <Input
                            type="number"
                            min={0}
                            value={config.fieldPrices?.[key] ?? 0}
                            onChange={(e) => setConfig({ ...config, fieldPrices: { ...config.fieldPrices, [key]: Number(e.target.value) } })}
                          />
                        </Field>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-4">
                    <label className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                      <input
                        type="checkbox"
                        checked={config.freePlan?.enabled !== false}
                        onChange={(e) => setConfig({ ...config, freePlan: { ...config.freePlan, enabled: e.target.checked } })}
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                      />
                      Free plan enabled
                    </label>
                    <p className="mt-1 text-xs text-slate-400">Controls the configurable Free plan limits for new and existing free workspaces. The free allowance resets each month.</p>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <Field label="Monthly credits" hint="Free wallet allowance each month and at workspace creation. One allowance per account."><Input type="number" min={0} value={config.freePlan.monthlyCredits} onChange={(e) => setConfig({ ...config, freePlan: { ...config.freePlan, monthlyCredits: Number(e.target.value) } })} /></Field>
                      <Field label="Maximum free workspaces" hint="Cap on active free workspaces that get the free allowance. Extra free accounts get no free credits."><Input type="number" min={0} value={config.freePlan.maxWorkspaces ?? 0} onChange={(e) => setConfig({ ...config, freePlan: { ...config.freePlan, maxWorkspaces: Number(e.target.value) } })} /></Field>
                      <Field label="Team seats"><Input type="number" min={1} value={config.freePlan.seats} onChange={(e) => setConfig({ ...config, freePlan: { ...config.freePlan, seats: Number(e.target.value) } })} /></Field>
                      <Field label="Saved leads"><Input type="number" min={0} value={config.freePlan.savedLeads} onChange={(e) => setConfig({ ...config, freePlan: { ...config.freePlan, savedLeads: Number(e.target.value) } })} /></Field>
                      <Field label="Searches per day"><Input type="number" min={1} value={config.freePlan.searchLimitPerDay} onChange={(e) => setConfig({ ...config, freePlan: { ...config.freePlan, searchLimitPerDay: Number(e.target.value) } })} /></Field>
                      <Field label="Unlocks per day"><Input type="number" min={1} value={config.freePlan.unlockLimitPerDay} onChange={(e) => setConfig({ ...config, freePlan: { ...config.freePlan, unlockLimitPerDay: Number(e.target.value) } })} /></Field>
                    </div>
                  </div>
                </div>
                <div className="mt-5 rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500">CRM Enrich field prices (credits) and verification policy</p>
                  <p className="mt-1 text-xs text-slate-400">Credits charged per enriched field. Preview estimates and CSV jobs use these prices. Verification policy controls when an enriched field is chargeable.</p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {ENRICH_PRICING_FIELDS.map(([key, label]) => (
                      <Field key={key} label={label}>
                        <Input
                          type="number"
                          min={0}
                          value={config.enrichment?.fieldPrices?.[key] ?? 0}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              enrichment: {
                                fieldPrices: { ...(config.enrichment?.fieldPrices ?? ({} as EnrichFieldPrices)), [key]: Number(e.target.value) } as EnrichFieldPrices,
                                verificationPolicy: config.enrichment?.verificationPolicy || "format_valid",
                              },
                            })
                          }
                        />
                      </Field>
                    ))}
                  </div>
                  <div className="mt-4 max-w-md">
                    <Field
                      label="Verification policy"
                      hint="Format valid charges for any format-checked value. Verified only charges only when the value matches existing workspace data exactly; format-only matches are returned uncharged."
                    >
                      <Select
                        value={config.enrichment?.verificationPolicy || "format_valid"}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            enrichment: {
                              fieldPrices: { ...(config.enrichment?.fieldPrices ?? ({} as EnrichFieldPrices)) } as EnrichFieldPrices,
                              verificationPolicy: e.target.value === "verified_only" ? "verified_only" : "format_valid",
                            },
                          })
                        }
                      >
                        <option value="format_valid">Format valid (default)</option>
                        <option value="verified_only">Verified only</option>
                      </Select>
                    </Field>
                  </div>
                </div>
                <div className="mt-5">
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Modules</p>
                  <div className="mt-2 flex flex-wrap gap-3">
                    {Object.entries(config.modules).map(([key, value]) => (
                      <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm capitalize">
                        <input type="checkbox" checked={value} onChange={(e) => setConfig({ ...config, modules: { ...config.modules, [key]: e.target.checked } })} className="h-4 w-4 rounded border-slate-300 text-indigo-600" />
                        {key}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="mt-5 grid gap-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 p-4">
                    <label className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                      <input type="checkbox" checked={config.maintenance.enabled} onChange={(e) => setConfig({ ...config, maintenance: { ...config.maintenance, enabled: e.target.checked } })} className="h-4 w-4 rounded border-slate-300 text-indigo-600" />
                      Maintenance mode
                    </label>
                    <Textarea rows={2} className="mt-2" value={config.maintenance.message} onChange={(e) => setConfig({ ...config, maintenance: { ...config.maintenance, message: e.target.value } })} placeholder="Maintenance notice shown to customers" />
                  </div>
                  <div className="rounded-xl border border-slate-200 p-4">
                    <p className="text-sm font-semibold text-slate-800">Announcements</p>
                    <div className="mt-2 space-y-2">
                      {config.announcements.map((a, i) => (
                        <div key={a.id || i} className="flex items-start gap-2 rounded-lg bg-slate-50 p-2 text-xs">
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-slate-800">{a.title}</p>
                            <p className="truncate text-slate-500">{a.body}</p>
                          </div>
                          <button onClick={() => setConfig({ ...config, announcements: config.announcements.map((x, j) => (j === i ? { ...x, active: !x.active } : x)) })} className="font-semibold text-indigo-600">{a.active ? "Active" : "Hidden"}</button>
                          <button onClick={() => setConfig({ ...config, announcements: config.announcements.filter((_, j) => j !== i) })} className="font-semibold text-red-600">Remove</button>
                        </div>
                      ))}
                      <Button size="sm" variant="outline" onClick={() => setConfig({ ...config, announcements: [...config.announcements, { id: `ann-${Date.now()}`, title: "New announcement", body: "Write your message here.", level: "info", active: true, createdAt: new Date().toISOString() }] })}>Add announcement</Button>
                    </div>
                  </div>
                </div>
                <div className="mt-5 rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Legal entity and contact</p>
                  <p className="mt-1 text-xs text-slate-400">These details appear on every legal page (Privacy, Terms, Acceptable Use, Refund and Data Handling) and replace the generic support text.</p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <Field label="Legal entity name">
                      <Input value={config.legalEntity?.entityName || ""} onChange={(e) => setConfig({ ...config, legalEntity: { ...(config.legalEntity || { entityName: "", entityType: "", registrationNumber: "", address: "", contactEmail: "", jurisdiction: "" }), entityName: e.target.value } })} placeholder="Example: V-Base Technologies Private Limited" />
                    </Field>
                    <Field label="Entity type">
                      <Input value={config.legalEntity?.entityType || ""} onChange={(e) => setConfig({ ...config, legalEntity: { ...(config.legalEntity || { entityName: "", entityType: "", registrationNumber: "", address: "", contactEmail: "", jurisdiction: "" }), entityType: e.target.value } })} placeholder="Private Limited, LLP, Proprietorship" />
                    </Field>
                    <Field label="Registration number" hint="CIN, GSTIN, LLPIN or other registration ID.">
                      <Input value={config.legalEntity?.registrationNumber || ""} onChange={(e) => setConfig({ ...config, legalEntity: { ...(config.legalEntity || { entityName: "", entityType: "", registrationNumber: "", address: "", contactEmail: "", jurisdiction: "" }), registrationNumber: e.target.value } })} placeholder="Optional" />
                    </Field>
                    <Field label="Legal contact email" hint="Shown on legal pages for privacy, refund and data requests.">
                      <Input type="email" value={config.legalEntity?.contactEmail || ""} onChange={(e) => setConfig({ ...config, legalEntity: { ...(config.legalEntity || { entityName: "", entityType: "", registrationNumber: "", address: "", contactEmail: "", jurisdiction: "" }), contactEmail: e.target.value } })} placeholder="legal@yourcompany.com" />
                    </Field>
                    <Field label="Governing law / jurisdiction">
                      <Input value={config.legalEntity?.jurisdiction || ""} onChange={(e) => setConfig({ ...config, legalEntity: { ...(config.legalEntity || { entityName: "", entityType: "", registrationNumber: "", address: "", contactEmail: "", jurisdiction: "" }), jurisdiction: e.target.value } })} placeholder="India" />
                    </Field>
                    <div className="sm:col-span-2 lg:col-span-1">
                      <Field label="Registered address">
                        <Textarea rows={2} value={config.legalEntity?.address || ""} onChange={(e) => setConfig({ ...config, legalEntity: { ...(config.legalEntity || { entityName: "", entityType: "", registrationNumber: "", address: "", contactEmail: "", jurisdiction: "" }), address: e.target.value } })} placeholder="Street, city, state, postal code, country" />
                      </Field>
                    </div>
                  </div>
                </div>
                <div className="mt-5 rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Festival and major-day theme</p>
                  <p className="mt-1 text-xs text-slate-500">Pick a theme to change the app accent, background glow, and top banner for all users. Choose “Default” to return to the normal theme.</p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <Field label="Active theme">
                      <Select
                        value={config.festivalTheme?.themeId || "default"}
                        onChange={(e) => {
                          const next = { ...(config.festivalTheme || { themeId: "default", bannerText: "" }), themeId: e.target.value };
                          setConfig({ ...config, festivalTheme: next });
                          applyFestivalTheme(next.themeId, next.bannerText);
                        }}
                      >
                        {FESTIVAL_THEMES.map((theme) => (
                          <option key={theme.id} value={theme.id}>
                            {theme.emoji ? `${theme.emoji} ` : ""}{theme.name}{theme.date ? ` — ${theme.date}` : ""}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Banner text (optional)">
                      <Input
                        value={config.festivalTheme?.bannerText || ""}
                        onChange={(e) => {
                          const next = { ...(config.festivalTheme || { themeId: "default", bannerText: "" }), bannerText: e.target.value };
                          setConfig({ ...config, festivalTheme: next });
                        }}
                        placeholder="Example: Happy Diwali from V-Base"
                      />
                    </Field>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-500">
                    <span>Current: <strong className="text-slate-700">{FESTIVAL_THEMES.find((t) => t.id === (config.festivalTheme?.themeId || "default"))?.name || "Default"}</strong></span>
                    <span>· {FESTIVAL_THEMES.length - 1} festival and major-day themes available</span>
                  </div>
                </div>
                <div className="mt-5">
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Legal content (editable templates — have them reviewed before launch)</p>
                  <div className="mt-2 grid gap-4 lg:grid-cols-2">
                    {Object.entries(config.legal).map(([key, doc]) => (
                      <div key={key} className="rounded-xl border border-slate-200 p-3">
                        <p className="text-sm font-semibold capitalize text-slate-800">{doc.title} <span className="text-xs font-normal text-slate-400">({key})</span></p>
                        <Textarea rows={4} className="mt-2 text-xs" value={doc.body} onChange={(e) => setConfig({ ...config, legal: { ...config.legal, [key]: { ...doc, body: e.target.value, updatedAt: new Date().toISOString().slice(0, 10) } } })} />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="mt-5">
                  <Button loading={busy} onClick={() => void saveConfig()}>Save configuration</Button>
                </div>
              </Card>

              <Card className="p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><Package className="h-4 w-4 text-indigo-600" /> Credit packages</h2>
                  <Button size="sm" onClick={() => { setPkgForm(packageToForm(EMPTY_PACKAGE)); setPkgOpen(true); }}>New package</Button>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {config.packages.map((p) => (
                    <div key={p.id} className="rounded-xl border border-slate-200 p-4 text-sm">
                      <div className="flex items-center justify-between">
                        <p className="font-bold text-slate-900">{p.name} <span className="text-xs font-normal text-slate-400">({p.id})</span></p>
                        {p.active === false ? <Badge tone="red">Archived</Badge> : p.popular ? <Badge tone="indigo">Popular</Badge> : null}
                      </div>
                      <p className="mt-1 text-lg font-black">{formatMoney(p.price, p.currency)}</p>
                      <p className="text-xs text-slate-500">{p.credits.toLocaleString()} credits · {p.seats} seats · {p.validityDays} days · extra credit {formatMoney(p.extraCreditPrice, p.currency)}</p>
                      <div className="mt-2 flex gap-2">
                        <Button size="sm" variant="outline" onClick={() => { setPkgForm(packageToForm(p)); setPkgOpen(true); }}>Edit</Button>
                        {p.active !== false && <Button size="sm" variant="outline" onClick={() => void archivePackage(p.id)}>Archive</Button>}
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          )}
        </TabsContent>

        <TabsContent value="analytics">
          {!analytics ? <p className="text-sm text-slate-400">Loading analytics…</p> : (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <StatCard label="Searches today (all orgs)" value={Number((analytics.totals as Record<string, number>)?.searchesToday || 0)} />
                <StatCard label="Unlocks today (all orgs)" value={Number((analytics.totals as Record<string, number>)?.unlocksToday || 0)} />
                <StatCard label="Exports today (all orgs)" value={Number((analytics.totals as Record<string, number>)?.exportsToday || 0)} />
              </div>
              <Card className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                      <tr><th className="px-4 py-3">Organization</th><th className="px-4 py-3">Plan</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Balance</th><th className="px-4 py-3">Searches today</th><th className="px-4 py-3">Unlocks today</th><th className="px-4 py-3">Exports today</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(analytics.orgUsage as Array<{ orgId: string; name: string; planId: string; status: string; creditBalance: number; usage: { searches?: number; unlocks?: number; exports?: number } }> || []).map((o) => (
                        <tr key={o.orgId}>
                          <td className="px-4 py-3 font-medium text-slate-800">{o.name}</td>
                          <td className="px-4 py-3 capitalize">{o.planId}</td>
                          <td className="px-4 py-3"><Badge tone={statusTone(o.status)}>{o.status}</Badge></td>
                          <td className="px-4 py-3">{Number(o.creditBalance || 0).toLocaleString()}</td>
                          <td className="px-4 py-3">{o.usage?.searches || 0}</td>
                          <td className="px-4 py-3">{o.usage?.unlocks || 0}</td>
                          <td className="px-4 py-3">{o.usage?.exports || 0}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {(analytics.orgUsage as unknown[])?.length === 0 && <p className="p-6 text-center text-sm text-slate-400">No organization usage yet.</p>}
              </Card>
              <Alert tone="info">Usage limits are enforced per workspace per day. When a customer hits a limit, the API returns a clear limit message instead of failing silently.</Alert>
            </div>
          )}
        </TabsContent>

        <TabsContent value="team">
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><Shield className="h-4 w-4 text-indigo-600" /> Platform administrators</h2>
              <p className="mt-1 text-xs text-slate-500">There is exactly one Super Admin: the original platform owner. You can grant platform administrator access to a user who has already signed in once. Access is checked on the server from the platform_admins collection, never by email.</p>
              <div className="mt-4 space-y-2">
                {admins.map((a) => (
                  <div key={a.uid} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    <div>
                      <p className="flex flex-wrap items-center gap-1.5 font-medium text-slate-800">{a.email} {a.role === "owner" && <Badge tone="indigo">Owner</Badge>} {a.uid === me?.user.uid && <Badge tone="indigo">You</Badge>}</p>
                      <p className="text-xs text-slate-400">{a.active ? "Active" : "Revoked"} {a.note ? `· ${a.note}` : ""} · {formatDate(a.createdAt)}</p>
                    </div>
                    {a.active && a.uid !== me?.user.uid && me?.isPlatformOwner && <Button size="sm" variant="outline" onClick={() => void revokeAdmin(a.uid)}>Revoke</Button>}
                  </div>
                ))}
              </div>
              {me?.isPlatformOwner ? (
                <>
                  <div className="mt-4 grid gap-2 sm:grid-cols-2">
                    <Input value={newAdminEmail} onChange={(e) => setNewAdminEmail(e.target.value)} placeholder="user@example.com" />
                    <Input value={newAdminNote} onChange={(e) => setNewAdminNote(e.target.value)} placeholder="Note (optional)" />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Select value={newAdminRole} disabled className="w-auto">
                      <option value="admin">Platform admin (no Super Admin)</option>
                    </Select>
                    <Button size="sm" disabled={!newAdminEmail.trim()} onClick={() => void addAdmin()}>Grant access</Button>
                  </div>
                </>
              ) : (
                <p className="mt-4 rounded-lg bg-slate-50 p-3 text-xs text-slate-500">Only a platform owner can grant or revoke platform administrator access.</p>
              )}
            </Card>
            <Card className="p-5">
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><Users className="h-4 w-4 text-indigo-600" /> Users</h2>
              <div className="mt-3 flex gap-2">
                <Input value={userSearch} onChange={(e) => setUserSearch(e.target.value)} placeholder="Search users by email or name" />
                <Button variant="outline" onClick={() => loadUsers()}>Search</Button>
              </div>
              <div className="mt-3 max-h-80 space-y-2 overflow-y-auto">
                {users.map((u) => (
                  <div key={String(u.uid)} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-1.5 truncate font-medium text-slate-800">{String(u.email || "")} {u.isPlatformOwner ? <Badge tone="indigo">Owner</Badge> : u.isPlatformAdmin ? <Badge tone="indigo">Admin</Badge> : null}</p>
                      <p className="text-xs text-slate-400">{String(u.name || "")} · {String(u.status || "active")} · org {String(u.orgId || "none")}</p>
                    </div>
                    <Button size="sm" variant="outline" disabled={u.uid === me?.user.uid} onClick={() => void toggleUser(String(u.uid), String(u.status || "active"))}>{String(u.status) === "active" ? "Disable" : "Enable"}</Button>
                  </div>
                ))}
                {users.length === 0 && <p className="text-sm text-slate-400">No users match.</p>}
              </div>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="audit">
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="text-base font-bold text-slate-900">Deletion requests</h2>
              <p className="mt-1 text-xs text-slate-500">Account deletion disables the user immediately. Workspace closure keeps data for 30 days, then requires a purge.</p>
              <div className="mt-3 space-y-2">
                {deletionRequests.length === 0 && <p className="text-sm text-slate-400">No deletion requests.</p>}
                {deletionRequests.map((r) => (
                  <div key={String(r.id)} className="rounded-lg border border-slate-200 p-3 text-sm">
                    <p className="font-semibold text-slate-800">{String(r.kind)} · {String(r.name || r.email || r.id)} <Badge tone={statusTone(String(r.status))}>{String(r.status)}</Badge></p>
                    <p className="mt-1 text-xs text-slate-500">Requested {formatDate(r.requestedAt)} · scheduled {formatDate(r.scheduledFor)}</p>
                    <p className="mt-1 text-xs text-slate-400">{String(r.retentionNote || "")}</p>
                    {r.status === "pending" && (
                      <div className="mt-2 flex gap-2">
                        {r.kind === "user" && <Button size="sm" onClick={() => void completeDeletion(String(r.id), "completed")}>Complete deletion</Button>}
                        {r.kind === "org" && <span className="text-xs text-slate-500">Open Customers → Details and purge the workspace to complete.</span>}
                        <Button size="sm" variant="outline" onClick={() => void completeDeletion(String(r.id), "rejected")}>Reject</Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </Card>
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900">Platform audit log</h2>
                <Input value={auditSearch} onChange={(e) => setAuditSearch(e.target.value)} placeholder="Search action, actor or target" className="w-auto" />
              </div>
              <div className="mt-3 max-h-96 space-y-1.5 overflow-y-auto text-xs">
                {filteredAuditLogs.length === 0 && <p className="text-sm text-slate-400">No matching entries.</p>}
                {filteredAuditLogs.map((a) => (
                  <div key={String(a.id)} className="rounded-lg bg-slate-50 px-3 py-2">
                    <span className="font-semibold text-slate-800">{String(a.action)}</span> · {String(a.actorEmail || "")} {a.target ? `→ ${String(a.target)}` : ""} · <span className="text-slate-400">{formatDate(a.createdAt, true)}</span>
                    {Boolean(a.meta) && <pre className="mt-1 overflow-x-auto whitespace-pre-wrap text-[10px] text-slate-500">{String(JSON.stringify(a.meta))}</pre>}
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* Org detail modal */}
      <Modal open={orgDetailOpen} onOpenChange={setOrgDetailOpen} title={selectedOrg ? String(selectedOrg.org.name || "Workspace") : "Workspace"} description={selectedOrg ? `ID: ${selectedOrg.org.id}` : ""} wide>
        {selectedOrg && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg bg-slate-50 p-2"><p className="text-[11px] text-slate-400">Balance</p><p className="font-bold">{selectedOrg.wallet.balance}</p></div>
              <div className="rounded-lg bg-slate-50 p-2"><p className="text-[11px] text-slate-400">Purchased</p><p className="font-bold">{selectedOrg.wallet.purchased}</p></div>
              <div className="rounded-lg bg-slate-50 p-2"><p className="text-[11px] text-slate-400">Consumed</p><p className="font-bold">{selectedOrg.wallet.consumed}</p></div>
              <div className="rounded-lg bg-slate-50 p-2"><p className="text-[11px] text-slate-400">Granted / promo</p><p className="font-bold">{selectedOrg.wallet.granted} / {selectedOrg.wallet.promotional}</p></div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Plan">
                <Select value={String(selectedOrg.org.planId || "")} onChange={(e) => void patchOrg(selectedOrg.org.id, { planId: e.target.value })}>
                  {(config?.packages || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
              <Field label="Seat limit">
                <Input type="number" defaultValue={Number(selectedOrg.org.seatLimit || 1)} onBlur={(e) => { if (Number(e.target.value) !== Number(selectedOrg.org.seatLimit)) void patchOrg(selectedOrg.org.id, { seatLimit: Number(e.target.value) }); }} />
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => void patchOrg(selectedOrg.org.id, { exportAllowed: !selectedOrg.org.exportAllowed })}>Exports: {selectedOrg.org.exportAllowed ? "on" : "off"}</Button>
              <Button size="sm" variant="outline" onClick={() => void patchOrg(selectedOrg.org.id, { bulkUnlockAllowed: !selectedOrg.org.bulkUnlockAllowed })}>Bulk unlock: {selectedOrg.org.bulkUnlockAllowed ? "on" : "off"}</Button>
              <Button size="sm" variant="outline" onClick={() => { setAdjust({ ...adjust, orgId: selectedOrg.org.id }); setAdjustOpen(true); }}>Adjust credits</Button>
              <Button size="sm" variant="outline" onClick={() => void grantSupport(selectedOrg.org.id)}>Support access (30 min)</Button>
              <Button size="sm" variant="destructive" onClick={() => { setPurgeName(""); setPurgeOpen(true); }}>Purge workspace</Button>
            </div>
            <div>
              <p className="mb-1 font-bold text-slate-800">Members and access</p>
              <div className="space-y-1.5">
                {selectedOrg.members.map((m) => {
                  const isOwner = m.uid === String(selectedOrg.org.ownerId || "");
                  return (
                    <div key={m.uid} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-800">{m.email} {isOwner && <Badge tone="indigo">Workspace owner</Badge>}</p>
                        <p className="text-slate-400">{m.name || ""} · {m.status}</p>
                      </div>
                      <div className="flex items-center gap-1">
                        <Select value={m.role} disabled={isOwner} onChange={(e) => void updateMember(selectedOrg.org.id, m.uid, { role: e.target.value })} className="w-auto text-xs">
                          {["admin", "manager", "sales", "viewer"].map((role) => <option key={role} value={role}>{role}</option>)}
                        </Select>
                        <Button size="sm" variant={m.status === "active" ? "destructive" : "outline"} disabled={isOwner} onClick={() => void updateMember(selectedOrg.org.id, m.uid, { status: m.status === "active" ? "suspended" : "active" })}>
                          {m.status === "active" ? "Suspend" : "Activate"}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div>
              <p className="mb-1 font-bold text-slate-800">Recent ledger</p>
              <div className="max-h-56 space-y-1 overflow-y-auto">
                {selectedOrg.ledger.map((l) => (
                  <div key={String(l.id)} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-xs">
                    <span className="min-w-0 truncate text-slate-600"><Badge>{String(l.type)}</Badge> {String(l.reason)} · {formatDate(l.createdAt, true)}</span>
                    <span className="flex items-center gap-2">
                      <span className="font-bold">{(l.type === "unlock" || l.type === "admin_adjustment") ? "−" : "+"}{String(l.credits)}</span>
                      <button className="font-semibold text-indigo-600" onClick={() => void reverseEntry(selectedOrg.org.id, String(l.id))}>Reverse</button>
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold text-slate-800">Workspace data</p>
                <div className="flex items-center gap-2">
                  <Select
                    value={orgDataCollection}
                    onChange={(e) => {
                      const next = e.target.value;
                      setOrgDataCollection(next);
                      setOrgData([]);
                      setOrgDataNext(null);
                      void loadOrgData(selectedOrg.org.id, next);
                    }}
                    className="w-auto"
                  >
                    {["contacts", "companies", "leads", "opportunities", "tasks", "activities", "products", "quotes", "campaigns", "sequences", "unlocks"].map((c) => <option key={c} value={c}>{c}</option>)}
                  </Select>
                  <Button size="sm" variant="outline" disabled={orgDataLoading} onClick={() => void loadOrgData(selectedOrg.org.id, orgDataCollection)}>Refresh</Button>
                </div>
              </div>
              <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2">
                {orgDataLoading && orgData.length === 0 && <p className="p-2 text-xs text-slate-400">Loading workspace data…</p>}
                {!orgDataLoading && orgData.length === 0 && <p className="p-2 text-xs text-slate-400">No records in this collection.</p>}
                {orgData.map((record, index) => (
                  <details key={String(record.id || index)} className="rounded-lg bg-white px-3 py-2 text-xs">
                    <summary className="cursor-pointer font-semibold text-slate-700">
                      {String(record.fullName || record.name || record.title || record.email || record.prospectId || record.id || `Record ${index + 1}`)}
                    </summary>
                    <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all text-[10px] text-slate-500">{JSON.stringify(record, null, 2)}</pre>
                  </details>
                ))}
              </div>
              {orgDataNext && (
                <Button size="sm" variant="outline" className="mt-2" disabled={orgDataLoading} onClick={() => void loadOrgData(selectedOrg.org.id, orgDataCollection, orgDataNext)}>Load more</Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Adjust credits modal */}
      <Modal
        open={adjustOpen}
        onOpenChange={setAdjustOpen}
        title="Credit adjustment"
        description="Every adjustment requires a reason and is written to the immutable ledger and audit log."
        footer={
          <>
            <Button variant="outline" onClick={() => setAdjustOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={!adjust.orgId || !adjust.reason.trim() || Number(adjust.credits) <= 0} onClick={() => void submitAdjust()}>Apply adjustment</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Organization ID" required><Input value={adjust.orgId} onChange={(e) => setAdjust({ ...adjust, orgId: e.target.value })} placeholder="org_…" /></Field>
          <Field label="Action">
            <Select value={adjust.action} onChange={(e) => setAdjust({ ...adjust, action: e.target.value })}>
              <option value="grant">Grant credits (admin)</option>
              <option value="promotional">Promotional credits</option>
              <option value="deduct">Deduct credits</option>
              <option value="refund">Refund credits</option>
              <option value="purchase">Verified purchase (counts as recorded revenue)</option>
            </Select>
          </Field>
          <Field label="Credits" required><Input type="number" min={1} value={adjust.credits} onChange={(e) => setAdjust({ ...adjust, credits: e.target.value })} /></Field>
          <Field label="Reason" required><Input value={adjust.reason} onChange={(e) => setAdjust({ ...adjust, reason: e.target.value })} placeholder="e.g. Payment received via bank transfer" /></Field>
          {(adjust.action === "purchase" || adjust.action === "refund" || adjust.verifiedPayment) && (
            <>
              <Field label="Payment reference" required hint="Invoice number, UTR or transaction ID."><Input value={adjust.paymentReference} onChange={(e) => setAdjust({ ...adjust, paymentReference: e.target.value })} /></Field>
              <Field label="Amount paid (recorded revenue)"><Input type="number" min={0} value={adjust.amountPaid} onChange={(e) => setAdjust({ ...adjust, amountPaid: e.target.value })} /></Field>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={adjust.verifiedPayment} onChange={(e) => setAdjust({ ...adjust, verifiedPayment: e.target.checked })} className="h-4 w-4 rounded border-slate-300 text-indigo-600" />
                I verified this payment outside V-Base. Count it as recorded revenue.
              </label>
            </>
          )}
          <Alert tone="info">Manual grants and promotional credits are never counted as revenue. Only verified purchase entries with a payment reference increase recorded revenue.</Alert>
        </div>
      </Modal>

      {/* Package modal */}
      <Modal
        open={pkgOpen}
        onOpenChange={setPkgOpen}
        title={config?.packages.some((p) => p.id === pkgForm.id) ? "Edit package" : "New package"}
        wide
        footer={
          <>
            <Button variant="outline" onClick={() => setPkgOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={!pkgForm.id.trim() || !pkgForm.name.trim()} onClick={() => void savePackage()}>Save package</Button>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Package ID" required hint="Lowercase letters, numbers and dashes."><Input value={pkgForm.id} disabled={Boolean(config?.packages.some((p) => p.id === pkgForm.id))} onChange={(e) => setPkgForm({ ...pkgForm, id: e.target.value })} placeholder="growth-plus" /></Field>
          <Field label="Name" required><Input value={pkgForm.name} onChange={(e) => setPkgForm({ ...pkgForm, name: e.target.value })} placeholder="Growth Plus" /></Field>
          <Field label="Price" required><Input type="number" min={0} value={pkgForm.price} onChange={(e) => setPkgForm({ ...pkgForm, price: e.target.value })} /></Field>
          <Field label="Currency">
            <Select value={pkgForm.currency} onChange={(e) => setPkgForm({ ...pkgForm, currency: e.target.value })}>
              {!CURRENCIES.some((c) => c.code === pkgForm.currency) && <option value={pkgForm.currency}>{pkgForm.currency}</option>}
              {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.label}</option>)}
            </Select>
          </Field>
          <Field label="Credits" required><Input type="number" min={0} value={pkgForm.credits} onChange={(e) => setPkgForm({ ...pkgForm, credits: e.target.value })} /></Field>
          <Field label="Validity (days)"><Input type="number" min={1} value={pkgForm.validityDays} onChange={(e) => setPkgForm({ ...pkgForm, validityDays: e.target.value })} /></Field>
          <Field label="User seats"><Input type="number" min={1} value={pkgForm.seats} onChange={(e) => setPkgForm({ ...pkgForm, seats: e.target.value })} /></Field>
          <Field label="Extra credit price" hint="Price per extra credit. Must be at least price ÷ credits so every sale stays profitable."><Input type="number" min={1} value={pkgForm.extraCreditPrice} onChange={(e) => setPkgForm({ ...pkgForm, extraCreditPrice: e.target.value })} /></Field>
          <Field label="Support level"><Input value={pkgForm.supportLevel} onChange={(e) => setPkgForm({ ...pkgForm, supportLevel: e.target.value })} /></Field>
          <div className="flex flex-wrap items-center gap-4 pt-6 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={pkgForm.exportAllowed} onChange={(e) => setPkgForm({ ...pkgForm, exportAllowed: e.target.checked })} className="h-4 w-4" /> Exports</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={pkgForm.bulkUnlockAllowed} onChange={(e) => setPkgForm({ ...pkgForm, bulkUnlockAllowed: e.target.checked })} className="h-4 w-4" /> Bulk unlock</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={pkgForm.popular} onChange={(e) => setPkgForm({ ...pkgForm, popular: e.target.checked })} className="h-4 w-4" /> Popular</label>
          </div>
          <div className="sm:col-span-2">
            <Field label="Features (one per line)"><Textarea rows={4} value={pkgForm.features} onChange={(e) => setPkgForm({ ...pkgForm, features: e.target.value })} /></Field>
          </div>
        </div>
      </Modal>

      {/* Ticket reply modal */}
      <Modal open={ticketOpen} onOpenChange={setTicketOpen} title={ticketDetail?.ticket.subject || "Ticket"} description={ticketDetail ? `${ticketDetail.ticket.orgName || ""} · ${ticketDetail.ticket.category}` : ""} wide>
        {ticketDetail && (
          <div className="space-y-4">
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {ticketDetail.messages.map((m) => (
                <div key={m.id} className={`rounded-xl p-3 text-sm ${m.authorType === "admin" ? "bg-indigo-50" : "bg-slate-50"}`}>
                  <p className="mb-1 text-xs font-bold text-slate-600">{m.authorType === "admin" ? "V-Base Support" : m.authorName} · {formatDate(m.createdAt, true)}</p>
                  <p className="whitespace-pre-wrap text-slate-700">{m.body}</p>
                </div>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Set status">
                <Select value={ticketNewStatus} onChange={(e) => setTicketNewStatus(e.target.value)}>
                  {TICKET_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </Select>
              </Field>
              <Field label="Set priority">
                <Select value={ticketPriority} onChange={(e) => setTicketPriority(e.target.value)}>
                  {["low", "normal", "high", "urgent"].map((s) => <option key={s} value={s}>{s}</option>)}
                </Select>
              </Field>
            </div>
            <Field label="Resolution note (optional, shown to the customer)">
              <Input value={ticketResolution} onChange={(e) => setTicketResolution(e.target.value)} />
            </Field>
            <Field label="Reply" required>
              <Textarea rows={3} value={ticketReply} onChange={(e) => setTicketReply(e.target.value)} placeholder="Write a reply to the customer…" />
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setTicketOpen(false)}>Close</Button>
              <Button loading={busy} disabled={!ticketReply.trim()} onClick={() => void replyTicket()}>Send reply</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Mark paid modal */}
      <Modal
        open={payOpen}
        onOpenChange={setPayOpen}
        title="Confirm verified payment"
        description="Credits are applied only after you record the verified payment reference."
        footer={
          <>
            <Button variant="outline" onClick={() => setPayOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={!payForm.reference.trim()} onClick={() => void markPaid()}>Confirm payment & add credits</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Payment reference" required hint="Invoice number, UTR, transaction ID or receipt number."><Input value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} /></Field>
          <Field label="Amount received"><Input type="number" min={0} value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} /></Field>
          <Alert tone="info">This records a verified purchase in the ledger and counts the amount as recorded revenue. Package requests activate the requested plan. Extra credit requests add credits only and keep the current plan.</Alert>
        </div>
      </Modal>

      {/* Transaction detail modal */}
      <Modal
        open={txOpen}
        onOpenChange={setTxOpen}
        title="Transaction details"
        description={selectedTx ? String(selectedTx.id || "") : ""}
        wide
        footer={<Button variant="outline" onClick={() => setTxOpen(false)}>Close</Button>}
      >
        {selectedTx && (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg bg-slate-50 p-2"><p className="text-[11px] text-slate-400">Type</p><p className="font-bold">{String(selectedTx.type || "")}</p></div>
              <div className="rounded-lg bg-slate-50 p-2"><p className="text-[11px] text-slate-400">Status</p><p className="font-bold">{String(selectedTx.status || "")}</p></div>
              <div className="rounded-lg bg-slate-50 p-2"><p className="text-[11px] text-slate-400">Workspace</p><p className="truncate font-bold">{String(selectedTx.orgId || "platform")}</p></div>
              <div className="rounded-lg bg-slate-50 p-2"><p className="text-[11px] text-slate-400">Created</p><p className="font-bold">{formatDate(selectedTx.createdAt, true)}</p></div>
            </div>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-slate-950 p-4 text-xs text-slate-100">{JSON.stringify(selectedTx, null, 2)}</pre>
          </div>
        )}
      </Modal>

      {/* Purge modal */}
      <Modal
        open={purgeOpen}
        onOpenChange={setPurgeOpen}
        title="Permanently purge workspace"
        description="This deletes every workspace document: CRM records, unlocks, ledger, members, tickets and audit log. It cannot be undone."
        footer={
          <>
            <Button variant="outline" onClick={() => setPurgeOpen(false)}>Cancel</Button>
            <Button variant="destructive" loading={busy} disabled={!selectedOrg || purgeName.trim() !== String(selectedOrg?.org.name || "")} onClick={() => void purgeOrg()}>Purge permanently</Button>
          </>
        }
      >
        <Field label={`Type “${selectedOrg?.org.name || ""}” to confirm`} required>
          <Input value={purgeName} onChange={(e) => setPurgeName(e.target.value)} />
        </Field>
      </Modal>
    </div>
  );
}
