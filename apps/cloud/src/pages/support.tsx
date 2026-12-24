import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, LifeBuoy, Mail, MessageSquare, Plus, Send } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Select, Skeleton, Textarea, statusTone } from "@/components/ui";
import type { Ticket, TicketMessage } from "@/lib/types";
import { formatDate, TICKET_CATEGORIES, TICKET_STATUSES } from "@/lib/utils";

export function SupportPage() {
  const { me } = useAuth();
  const navigate = useNavigate();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ subject: "", category: TICKET_CATEGORIES[0], priority: "normal", message: "" });
  const [busy, setBusy] = useState(false);
  const [faq, setFaq] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    api
      .get<{ tickets: Ticket[] }>("/support/tickets")
      .then((r) => { setTickets(r.tickets || []); setError(""); })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load tickets."))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await api.post<{ id: string }>("/support/tickets", form);
      toast("Support ticket created.", "success");
      setOpen(false);
      setForm({ subject: "", category: TICKET_CATEGORIES[0], priority: "normal", message: "" });
      navigate(`/app/support/${res.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create the ticket.", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Support"
        subtitle="Help Center, guides and support tickets for your workspace."
        actions={
          <>
            <Button variant="outline" onClick={() => setFaq(true)}><LifeBuoy className="h-4 w-4" /> Help Center</Button>
            <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> New ticket</Button>
          </>
        }
      />
      {error && <Alert tone="error" className="mb-4">{error}</Alert>}
      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Support channel</p>
          <p className="mt-1 text-sm text-slate-700">In-app tickets with status tracking and replies.</p>
          {me?.platform.supportEmail ? (
            <a href={`mailto:${me.platform.supportEmail}`} className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-600"><Mail className="h-4 w-4" /> {me.platform.supportEmail}</a>
          ) : (
            <p className="mt-1 text-xs text-slate-400">Email contact is configured by the platform administrator.</p>
          )}
        </Card>
        <Card className="p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Ticket categories</p>
          <p className="mt-1 text-sm text-slate-700">Account access · Credits & unlocks · Prospect data · Imports & exports · CRM · Billing · Technical · Feature requests</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Response statuses</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">{TICKET_STATUSES.map((s) => <Badge key={s} tone={statusTone(s)}>{s}</Badge>)}</div>
        </Card>
      </div>

      {loading && tickets.length === 0 ? (
        <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : tickets.length === 0 ? (
        <EmptyState
          icon={<MessageSquare className="h-5 w-5" />}
          title="No support tickets yet"
          body="Need help with login, credits, prospect data, imports, CRM or billing? Submit a ticket and track it here."
          action={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> New ticket</Button>}
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="px-4 py-3">Subject</th><th className="px-4 py-3">Category</th><th className="px-4 py-3">Priority</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Updated</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tickets.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3">
                      <Link to={`/app/support/${t.id}`} className="font-semibold text-indigo-700 hover:underline">{t.subject}</Link>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{t.category}</td>
                    <td className="px-4 py-3"><Badge tone={t.priority === "urgent" || t.priority === "high" ? "red" : "slate"}>{t.priority}</Badge></td>
                    <td className="px-4 py-3"><Badge tone={statusTone(t.status)}>{t.status}</Badge></td>
                    <td className="px-4 py-3 text-slate-500">{formatDate(t.updatedAt, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Submit a support ticket"
        description="Our team replies inside the ticket. You get an in-app notification."
        wide
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={!form.subject.trim() || form.message.trim().length < 10} onClick={() => void submit()}><Send className="h-4 w-4" /> Submit ticket</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Subject" required>
            <Input value={form.subject} onChange={(e) => setForm((f) => ({ ...f, subject: e.target.value }))} placeholder="Short summary of the issue" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Category" required>
              <Select value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}>
                {TICKET_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </Field>
            <Field label="Priority">
              <Select value={form.priority} onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))}>
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </Select>
            </Field>
          </div>
          <Field label="Describe the issue" required hint="At least 10 characters. Do not include passwords or full card numbers.">
            <Textarea rows={5} value={form.message} onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))} placeholder="What happened? What did you expect?" />
          </Field>
        </div>
      </Modal>

      <Modal open={faq} onOpenChange={setFaq} title="Help Center" wide>
        <div className="space-y-3 text-sm">
          {[
            ["Getting started", "Create an account, verify your email, complete onboarding as the workspace owner, then open Discover. Starter credits are applied when the administrator configures them."],
            ["Masked previews", "Prospect cards show masked names, emails, phones and LinkedIn links. Protected details are kept on the server until a successful unlock."],
            ["Credits and unlocking", "Each unlock costs the credit amount shown on the card. One workspace pays once per prospect; all authorized members can then see the unlocked contact. Re-opening never charges again."],
            ["Why an unlock failed", "Check the credit balance on the Credits page. If your balance is too low, request a plan; the administrator adds credits after verifying payment."],
            ["CRM", "Add unlocked contacts to CRM, manage companies, move leads through statuses, drag deals on the pipeline board and schedule follow-up tasks."],
            ["Exports and backups", "Open Settings → Backup & export. Download a full JSON backup and CSV files, and store them securely outside V-Base."],
            ["Privacy and data deletion", "Settings → Account & data explains workspace closure, account deletion and the 30-day retention window."],
          ].map(([q, a]) => (
            <details key={q} className="rounded-xl border border-slate-200 p-3">
              <summary className="cursor-pointer text-sm font-semibold text-slate-800">{q}</summary>
              <p className="mt-2 text-sm text-slate-500">{a}</p>
            </details>
          ))}
        </div>
      </Modal>
    </div>
  );
}

export function SupportTicketPage() {
  const { ticketId } = useParams();
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [messages, setMessages] = useState<TicketMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [supportEmail, setSupportEmail] = useState("");

  const load = useCallback(() => {
    if (!ticketId) return;
    setLoading(true);
    api
      .get<{ ticket: Ticket; messages: TicketMessage[]; supportEmail?: string }>(`/support/tickets/${ticketId}`)
      .then((r) => {
        setTicket(r.ticket);
        setMessages(r.messages || []);
        setSupportEmail(r.supportEmail || "");
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the ticket."))
      .finally(() => setLoading(false));
  }, [ticketId]);

  useEffect(() => {
    load();
  }, [load]);

  const send = async () => {
    if (!reply.trim() || !ticketId) return;
    setBusy(true);
    try {
      await api.post(`/support/tickets/${ticketId}/messages`, { body: reply.trim() });
      setReply("");
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not send the reply.", "error");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !ticket) return <Skeleton className="h-64" />;

  return (
    <div>
      <Link to="/app/support" className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-indigo-700">
        <ArrowLeft className="h-4 w-4" /> Back to support
      </Link>
      {error && <Alert tone="error">{error}</Alert>}
      {ticket && (
        <>
          <PageHeader
            title={ticket.subject}
            subtitle={`${ticket.category} · Priority ${ticket.priority} · Created ${formatDate(ticket.createdAt, true)}`}
            actions={<Badge tone={statusTone(ticket.status)}>{ticket.status}</Badge>}
          />
          {ticket.resolution && <Alert tone="success" title="Resolution note" className="mb-4">{ticket.resolution}</Alert>}
          <Card className="mb-4 p-4">
            <div className="space-y-4">
              {messages.map((m) => (
                <div key={m.id} className={`rounded-xl p-3 text-sm ${m.authorType === "admin" ? "bg-indigo-50" : "bg-slate-50"}`}>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-700">{m.authorType === "admin" ? "V-Base Support" : m.authorName || "You"}</span>
                    <span className="text-slate-400">{formatDate(m.createdAt, true)}</span>
                  </div>
                  <p className="whitespace-pre-wrap text-slate-700">{m.body}</p>
                </div>
              ))}
            </div>
          </Card>
          {ticket.status === "Closed" ? (
            <Alert tone="info">This ticket is closed. Open a new ticket if you still need help.</Alert>
          ) : (
            <Card className="p-4">
              <Field label="Reply to support" required>
                <Textarea rows={4} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Add more details or answer the support team…" />
              </Field>
              <div className="mt-3 flex items-center justify-between">
                <span className="text-xs text-slate-400">
                  {supportEmail ? <>Urgent? Email <a className="font-semibold text-indigo-600" href={`mailto:${supportEmail}`}>{supportEmail}</a></> : "Replies appear here and in your notifications."}
                </span>
                <Button loading={busy} disabled={!reply.trim()} onClick={() => void send()}><Send className="h-4 w-4" /> Send reply</Button>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
