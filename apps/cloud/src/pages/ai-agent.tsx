import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Bot, Search, Send, Sparkles, TerminalSquare } from "lucide-react";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, PageHeader, Textarea } from "@/components/ui";
import { buttonClasses } from "@/components/ui";

interface ParsedResponse {
  engine: string;
  filters: Record<string, string | boolean | undefined>;
  titles: string[];
  tokensAny: string[];
  employeeRange: { min: number; max: number } | null;
  technologies: string[];
  unsupported: string[];
  notes: string[];
  summary: string;
  query: string;
  preview: { total: number; fallback: boolean; sample: Array<{ id: string; maskedName: string; title: string; company: string; industry: string; city: string; country: string }> };
}

interface AgentAction {
  label: string;
  href: string;
}
interface AgentResponse {
  engine: string;
  intent: string;
  reply: string;
  data: Record<string, unknown>;
  suggestions: string[];
  actions: AgentAction[];
  requiresApproval: boolean;
  providerConfigured: boolean;
  creditSpendAuthorised: boolean;
  creditSpendNotice: string;
  outboundNotice: string;
}
interface AgentMessage {
  role: "user" | "agent";
  text: string;
  response?: AgentResponse;
}

const BUYER_EXAMPLES = [
  "SaaS companies in the United States with 50-500 employees, using Salesforce, and identify their CEOs, CTOs and Heads of Sales",
  "Fintech companies in India with founders and heads of sales",
  "Healthcare companies in London with emails available",
];
const AGENT_PROMPTS = [
  "Find SaaS companies in India with CEOs and CTOs",
  "Summarise my sales pipeline",
  "Show which leads need follow-up today",
  "How do I enrich a CSV?",
];

function FilterBadges({ parsed }: { parsed: ParsedResponse }) {
  const entries = Object.entries(parsed.filters).filter(([, v]) => v !== undefined && v !== "" && v !== false);
  return (
    <div className="flex flex-wrap gap-1.5">
      {entries.length === 0 && <span className="text-xs text-slate-400">No structured filters yet.</span>}
      {entries.map(([k, v]) => (
        <Badge key={k} tone="indigo">{k}: {String(v)}</Badge>
      ))}
      {parsed.tokensAny.length > 0 && <Badge tone="blue">role tokens: {parsed.tokensAny.join(", ")}</Badge>}
    </div>
  );
}

export function AiAgentPage() {
  const [buyerText, setBuyerText] = useState("");
  const [buyerBusy, setBuyerBusy] = useState(false);
  const [parsed, setParsed] = useState<ParsedResponse | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [agentText, setAgentText] = useState("");
  const [agentBusy, setAgentBusy] = useState(false);

  const parseBuyer = async (e?: FormEvent) => {
    e?.preventDefault();
    const description = buyerText.trim();
    if (!description) return;
    setBuyerBusy(true);
    try {
      const res = await api.post<ParsedResponse>("/ai/parse-buyer", { description });
      setParsed(res);
      toast(`${res.preview.total} masked prospects match these filters.`, "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not parse the buyer description.", "error");
    } finally {
      setBuyerBusy(false);
    }
  };

  const sendAgent = async (text?: string) => {
    const message = (text ?? agentText).trim();
    if (!message) return;
    setMessages((prev) => [...prev, { role: "user", text: message }]);
    setAgentText("");
    setAgentBusy(true);
    try {
      const res = await api.post<AgentResponse>("/ai/agent", { message });
      setMessages((prev) => [...prev, { role: "agent", text: res.reply, response: res }]);
    } catch (err) {
      const textErr = err instanceof Error ? err.message : "The assistant could not answer.";
      setMessages((prev) => [...prev, { role: "agent", text: textErr }]);
    } finally {
      setAgentBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="V-Base AI Agent"
        subtitle="Describe your ideal buyer and turn it into structured prospect filters. Use the agent to summarise pipeline, list follow-ups due today and guide enrichment."
      />
      <Alert tone="info" className="mb-5" title="Rule-based assistant">
        No external AI provider is configured. Parsing and answers use deterministic rules and your real workspace data. The assistant never spends credits, never sends messages and never reveals masked contact fields.
      </Alert>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2">
            <span className="ai-pill flex h-9 w-9 items-center justify-center rounded-xl text-indigo-500"><Sparkles className="h-4 w-4" /></span>
            <div>
              <h2 className="text-sm font-bold text-slate-900">AI Prospecting</h2>
              <p className="text-xs text-slate-500">Natural language to structured filters</p>
            </div>
          </div>
          <form onSubmit={parseBuyer} className="space-y-3">
            <Textarea
              value={buyerText}
              onChange={(e) => setBuyerText(e.target.value)}
              rows={4}
              placeholder='Find SaaS companies in the United States with 50–500 employees, using Salesforce, and identify their CEOs, CTOs and Heads of Sales.'
            />
            <div className="flex flex-wrap gap-1.5">
              {BUYER_EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => setBuyerText(ex)}
                  className="rounded-full border border-slate-200 px-2.5 py-1 text-left text-[10px] text-slate-500 hover:border-indigo-300 hover:text-indigo-700"
                >
                  {ex.slice(0, 52)}…
                </button>
              ))}
            </div>
            <Button type="submit" loading={buyerBusy} disabled={!buyerText.trim()}>
              <Search className="h-4 w-4" /> Parse buyer and preview matches
            </Button>
          </form>

          {parsed && (
            <div className="mt-4 space-y-3 rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
              <div>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">Structured filters</p>
                <FilterBadges parsed={parsed} />
              </div>
              <p className="text-xs text-slate-600">{parsed.summary}</p>
              {parsed.unsupported.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
                  <p className="font-semibold">Not filterable with current data</p>
                  {parsed.unsupported.map((u) => <p key={u} className="mt-1">• {u}</p>)}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-bold text-slate-900">{parsed.preview.total} masked prospects match</p>
                <Link to={`/app/prospects${parsed.query ? `?${parsed.query}` : ""}`} className={buttonClasses("primary", "sm")}>
                  Open in Discover
                </Link>
              </div>
              {parsed.preview.sample.length > 0 && (
                <div className="space-y-1.5">
                  {parsed.preview.sample.map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-2 rounded-xl bg-white/80 px-3 py-2 text-xs">
                      <span className="min-w-0">
                        <span className="block font-semibold text-slate-800">{p.maskedName || "Masked prospect"}</span>
                        <span className="block truncate text-slate-500">{[p.title, p.company, [p.city, p.country].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</span>
                      </span>
                      <Badge>locked</Badge>
                    </div>
                  ))}
                </div>
              )}
              <p className="text-[10px] text-slate-400">{parsed.notes.join(" ")}</p>
            </div>
          )}
        </Card>

        <Card className="flex flex-col p-5">
          <div className="mb-3 flex items-center gap-2">
            <span className="ai-pill flex h-9 w-9 items-center justify-center rounded-xl text-indigo-500"><Bot className="h-4 w-4" /></span>
            <div>
              <h2 className="text-sm font-bold text-slate-900">V-Base AI Sales Agent</h2>
              <p className="text-xs text-slate-500">Buyer discovery, follow-ups and pipeline summaries</p>
            </div>
          </div>
          <div className="mb-3 flex flex-wrap gap-1.5">
            {AGENT_PROMPTS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => void sendAgent(p)}
                className="rounded-full border border-slate-200 px-2.5 py-1 text-[10px] font-semibold text-slate-600 hover:border-indigo-300 hover:text-indigo-700"
              >
                {p}
              </button>
            ))}
          </div>
          <div className="mb-3 min-h-[220px] flex-1 space-y-3 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50/60 p-3">
            {messages.length === 0 && (
              <p className="py-10 text-center text-xs text-slate-400">Ask the agent to find prospects, summarise your pipeline or show follow-ups due today.</p>
            )}
            {messages.map((m, i) => (
              <div key={i} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
                <div className={m.role === "user" ? "max-w-[85%] rounded-2xl bg-indigo-600 px-3 py-2 text-xs font-medium text-white" : "max-w-full space-y-2 rounded-2xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700"}>
                  <p className="whitespace-pre-wrap">{m.text}</p>
                  {m.response?.requiresApproval && (
                    <p className="rounded-lg bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700">Requires your confirmation. Nothing was charged or sent.</p>
                  )}
                  {m.response && m.response.actions?.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {m.response.actions.map((a) => (
                        <Link key={a.href} to={a.href} className={buttonClasses("outline", "sm")}>{a.label}</Link>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {agentBusy && <p className="text-xs text-slate-400">Thinking with workspace data…</p>}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendAgent();
            }}
            className="flex items-end gap-2"
          >
            <Textarea
              value={agentText}
              onChange={(e) => setAgentText(e.target.value)}
              rows={2}
              placeholder="Ask: Find CTOs at SaaS companies in India…"
              className="flex-1"
            />
            <Button type="submit" loading={agentBusy} disabled={!agentText.trim()} aria-label="Send message">
              <Send className="h-4 w-4" />
            </Button>
          </form>
          <p className="mt-2 flex items-center gap-1 text-[10px] text-slate-400"><TerminalSquare className="h-3 w-3" /> Engine: rule-based · External AI provider: not configured · Credit spend: never automatic</p>
        </Card>
      </div>
    </div>
  );
}
