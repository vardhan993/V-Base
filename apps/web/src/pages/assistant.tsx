import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { toast } from "@/lib/store";
import { IconSend } from "@/lib/icons";

interface Msg {
  role: "user" | "assistant";
  content: string;
  ts: number;
}

const STORAGE_KEY = "vbase_openai_key";

function loadKey(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function AssistantPage() {
  const [messages, setMessages] = useState<Msg[]>([
    {
      role: "assistant",
      content:
        "Hi! I am your V-Base assistant. I can count records, show top leads, search, create reminders/tasks, and check data quality. Type 'help' to see all commands. You can also paste an OpenAI API key in settings for free-form chat.",
      ts: Date.now(),
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [apiKey, setApiKey] = useState(loadKey());
  const [showSettings, setShowSettings] = useState(false);
  const [draftKey, setDraftKey] = useState(loadKey());
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight);
  }, [messages]);

  const push = (m: Msg) => setMessages((prev) => [...prev, m]);

  async function runCommand(text: string): Promise<string | null> {
    const t = text.trim().toLowerCase();

    if (t === "help" || t === "?") {
      return [
        "Commands I understand:",
        "- count contacts / count leads / count companies",
        "- top leads",
        "- search <name>",
        "- remind me to <title>  (or: create task <title>)",
        "- data quality",
        "- help",
        "",
        "With an OpenAI key in settings, you can also ask free-form questions.",
      ].join("\n");
    }

    if (t.includes("count contact")) {
      const res = await api.get<{ total: number }>("/contacts", { params: { page_size: 1 } });
      return `You have ${res?.total ?? 0} contacts.`;
    }
    if (t.includes("count lead")) {
      const res = await api.get<{ total: number }>("/leads", { params: { page_size: 1 } });
      return `You have ${res?.total ?? 0} leads.`;
    }
    if (t.includes("count compan")) {
      const res = await api.get<{ total: number }>("/companies", { params: { page_size: 1 } });
      return `You have ${res?.total ?? 0} companies.`;
    }

    if (t.includes("top lead") || t.includes("best lead")) {
      const res = await api.get<{ items: any[] }>("/leads", {
        params: { sort: "lead_score", order: "desc", page_size: 5 },
      });
      const items = res?.items || [];
      if (items.length === 0) return "No leads yet.";
      return (
        "Top leads:\n" +
        items
          .map((l, i) => `${i + 1}. ${l.full_name || l.company_name || "Unnamed"} — score ${l.lead_score}`)
          .join("\n")
      );
    }

    if (t.includes("data quality") || t === "quality") {
      try {
        const q = await api.get<any>("/quality/summary");
        const c = q?.contacts || {};
        return [
          "Data quality:",
          `Contacts: ${c.total ?? 0} total, ${c.with_email ?? 0} with email, ${c.with_phone ?? 0} with phone.`,
          `Invalid emails: ${c.invalid_email ?? 0}, missing phone: ${c.missing_phone ?? 0}, stale: ${c.stale ?? 0}.`,
        ].join("\n");
      } catch {
        return "Could not load data quality. You may need admin access.";
      }
    }

    const remindMatch = t.match(/(?:remind me to|create task|add task|new task)\s+(.+)/);
    if (remindMatch) {
      const title = remindMatch[1].trim();
      if (!title) return "Please give the reminder a title.";
      try {
        await api.post("/tasks", { title });
        return `Created a reminder: "${title}".`;
      } catch (e: any) {
        return e?.data?.detail || "Could not create the reminder.";
      }
    }

    const searchMatch = t.match(/(?:search|find)\s+(.+)/);
    if (searchMatch) {
      const q = searchMatch[1].trim();
      if (!q) return "What should I search for?";
      try {
        const [contacts, leads] = await Promise.all([
          api.get<{ items: any[] }>("/contacts", { params: { search: q, page_size: 5 } }).catch(() => ({ items: [] })),
          api.get<{ items: any[] }>("/leads", { params: { search: q, page_size: 5 } }).catch(() => ({ items: [] })),
        ]);
        const c = contacts?.items || [];
        const l = leads?.items || [];
        if (c.length === 0 && l.length === 0) return `No contacts or leads found for "${q}".`;
        const lines: string[] = [];
        if (c.length) {
          lines.push("Contacts:");
          c.forEach((x) => lines.push(`- ${x.full_name || x.email || x.id}`));
        }
        if (l.length) {
          lines.push("Leads:");
          l.forEach((x) => lines.push(`- ${x.full_name || x.company_name || x.id}`));
        }
        return lines.join("\n");
      } catch {
        return "Search failed.";
      }
    }

    return null;
  }

  async function callLlm(text: string): Promise<string | null> {
    if (!apiKey) return null;
    try {
      // Small CRM snapshot for context.
      const [leadsRes, contactsRes] = await Promise.all([
        api.get<{ total: number; items: any[] }>("/leads", { params: { sort: "lead_score", order: "desc", page_size: 5 } }).catch(() => ({ total: 0, items: [] })),
        api.get<{ total: number }>("/contacts", { params: { page_size: 1 } }).catch(() => ({ total: 0 })),
      ]);
      const context = `CRM snapshot: ${contactsRes.total} contacts, ${leadsRes.total} leads. Top leads: ${(leadsRes.items || [])
        .map((l) => `${l.full_name || l.company_name || "Unnamed"} (score ${l.lead_score})`)
        .join(", ")}.`;
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [
            { role: "system", content: `You are a helpful CRM assistant for V-Base. ${context} Answer briefly.` },
            ...messages.slice(-8).map((m) => ({ role: m.role, content: m.content })),
            { role: "user", content: text },
          ],
          temperature: 0.4,
        }),
      });
      if (!res.ok) {
        const err = await res.text();
        return `LLM error: ${res.status} ${err.slice(0, 200)}`;
      }
      const data = await res.json();
      return data?.choices?.[0]?.message?.content?.trim() || "No response.";
    } catch (e: any) {
      return `LLM request failed: ${e?.message || "unknown error"}`;
    }
  }

  async function send() {
    const text = input.trim();
    if (!text || loading) return;
    setInput("");
    push({ role: "user", content: text, ts: Date.now() });
    setLoading(true);
    try {
      let reply: string | null = await runCommand(text);
      if (reply === null && apiKey) {
        reply = await callLlm(text);
      }
      if (reply === null) {
        reply =
          "I did not understand that. Type 'help' to see what I can do. You can also add an OpenAI key in settings for free-form chat.";
      }
      push({ role: "assistant", content: reply, ts: Date.now() });
    } finally {
      setLoading(false);
    }
  }

  function saveKey() {
    try {
      localStorage.setItem(STORAGE_KEY, draftKey.trim());
    } catch {
      /* ignore */
    }
    setApiKey(draftKey.trim());
    setShowSettings(false);
    toast(draftKey.trim() ? "API key saved" : "API key cleared", "success");
  }

  return (
    <div className="flex h-[calc(100dvh-8rem)] flex-col gap-3">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">AI Assistant</h1>
          <p className="text-sm text-[var(--vbase-slate500)]">
            Ask about your CRM data, create reminders, or chat with an LLM.
          </p>
        </div>
        <button className="vbase-btn-secondary text-xs" onClick={() => setShowSettings((s) => !s)}>
          Settings
        </button>
      </div>

      {showSettings && (
        <div className="vbase-card rounded-2xl p-4">
          <div className="text-sm font-semibold text-[var(--vbase-slate900)]">OpenAI API key (optional)</div>
          <p className="mt-1 text-xs text-[var(--vbase-slate500)]">
            Stored in this browser only. Used for free-form chat. Leave empty for command-only mode.
          </p>
          <div className="mt-3 flex gap-2">
            <input
              type="password"
              value={draftKey}
              onChange={(e) => setDraftKey(e.target.value)}
              placeholder="sk-..."
              className="vbase-input flex-1"
            />
            <button className="vbase-btn-primary text-xs" onClick={saveKey}>
              Save
            </button>
          </div>
        </div>
      )}

      <div ref={scrollRef} className="vbase-card flex-1 overflow-auto rounded-2xl p-4">
        <div className="flex flex-col gap-3">
          {messages.map((m, i) => (
            <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2 text-sm ${
                  m.role === "user"
                    ? "bg-[var(--vbase-indigo)] text-white"
                    : "bg-[var(--vbase-bg-alt)] text-[var(--vbase-slate800)]"
                }`}
              >
                {m.content}
              </div>
            </div>
          ))}
          {loading && (
            <div className="flex justify-start">
              <div className="rounded-2xl bg-[var(--vbase-bg-alt)] px-4 py-2 text-sm text-[var(--vbase-slate500)]">
                Thinking…
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="Ask or command…"
          className="vbase-input flex-1"
          disabled={loading}
        />
        <button className="vbase-btn-primary" onClick={send} disabled={loading || !input.trim()}>
          <IconSend className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
