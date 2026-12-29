// Content script: floating V-Base capture control.
// Injected programmatically (chrome.scripting) only where host permission is granted.
// Renders in a shadow root to avoid interfering with page styles/content.

/// <reference types="chrome" />

import { isAuthenticated } from "../shared/auth";
import { api } from "../shared/api";
import { enqueueCapture } from "../shared/offlineQueue";
import type { CapturedProspect } from "../shared/types";

declare global {
  interface Window { __vbaseFloatingLoaded?: boolean; }
}

if (window.__vbaseFloatingLoaded) {
  // already loaded; do not register another listener or UI instance
} else {
  window.__vbaseFloatingLoaded = true;
  void initFloating();

  // Register the capture message listener only once per page load.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "VBASE_CAPTURE") {
      try {
        const data = extract();
        sendResponse({ ok: true, data });
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
      return true;
    }
    if (msg && msg.type === "VBASE_PING") {
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });
}

function meta(name: string): string {
  const el = document.querySelector(`meta[name="${name}"], meta[property="${name}"]`);
  return (el?.getAttribute("content") || "").trim();
}

function extractEmails(s: string): string[] {
  const re = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
  return Array.from(new Set(s.match(re) || []));
}

function extractPhones(s: string): string[] {
  const re = /(\+?\d[\d\s().-]{7,}\d)/g;
  const m = s.match(re) || [];
  return Array.from(new Set(m.map((x) => x.trim()).filter((x) => x.replace(/\D/g, "").length >= 7)));
}

function isLinkedIn(): boolean {
  return /linkedin\.com/.test(location.hostname);
}

function linkedInExtract(): Partial<CapturedProspect> {
  const out: Partial<CapturedProspect> = {};
  const nameEl = document.querySelector("h1");
  if (nameEl) out.fullName = nameEl.textContent?.trim();
  const subtitle = document.querySelector(".text-body-medium, .pv-text-details__left-panel .text-body-medium");
  if (subtitle) out.title = subtitle.textContent?.trim();
  const exp = document.querySelector(".experience-section, section#experience");
  if (exp) {
    const companyEl = exp.querySelector("span.t-14, .pv-entity__secondary-title");
    if (companyEl) out.company = companyEl.textContent?.trim();
  }
  const loc = document.querySelector(".text-body-small.inline.t-black--light, .pv-text-details__left-panel .text-body-small");
  if (loc) out.location = loc.textContent?.trim();
  out.linkedinUrl = location.href.split("?")[0];
  return out;
}

function genericExtract(): Partial<CapturedProspect> {
  const out: Partial<CapturedProspect> = {};
  const h1 = document.querySelector("h1");
  if (h1) out.fullName = h1.textContent?.trim().slice(0, 120);
  const ogSite = meta("og:site_name");
  if (ogSite) out.company = ogSite;
  const titleTag = document.title || "";
  if (!out.company && titleTag.includes(" - ")) {
    const parts = titleTag.split(" - ");
    out.company = parts[parts.length - 1]?.trim();
  }
  out.website = location.origin;
  const bodyText = (document.body?.innerText || "").slice(0, 20000);
  const emails = extractEmails(bodyText);
  if (emails.length) out.email = emails[0];
  const phones = extractPhones(bodyText);
  if (phones.length) out.phone = phones[0];
  out.description = meta("description") || meta("og:description");
  const liLink = Array.from(document.querySelectorAll("a[href*='linkedin.com']")).map((a) => (a as HTMLAnchorElement).href).find((h) => /linkedin\.com\/(company|in)\//.test(h));
  if (liLink) {
    if (/linkedin\.com\/in\//.test(liLink)) out.linkedinUrl = liLink;
    else out.companyLinkedinUrl = liLink;
  }
  return out;
}

function extract(): CapturedProspect {
  const base: Partial<CapturedProspect> = isLinkedIn() ? linkedInExtract() : genericExtract();
  const out: CapturedProspect = {
    sourceUrl: location.href,
    capturedAt: new Date().toISOString(),
    ...base,
  };
  for (const k of Object.keys(out) as (keyof CapturedProspect)[]) {
    if (out[k] === "" || out[k] === undefined) delete (out as any)[k];
  }
  return out;
}

async function initFloating() {
  const data = extract();
  const eligible = !!(data.fullName || data.company || data.email || data.phone);
  if (!eligible) return;

  const host = document.createElement("div");
  host.id = "vbase-floating-root";
  host.style.all = "initial";
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = `
    .vb-root { all: initial; }
    .vb-btn {
      position: fixed; right: 16px; bottom: 16px; width: 44px; height: 44px;
      border-radius: 50%; border: none; cursor: pointer; z-index: 2147483647;
      background: linear-gradient(135deg, #06b6d4, #6366f1); color: #fff;
      font-weight: 700; font-size: 16px; box-shadow: 0 4px 12px rgba(0,0,0,.35);
      font-family: system-ui, sans-serif;
    }
    .vb-panel {
      position: fixed; right: 16px; bottom: 70px; width: 320px; max-height: 70vh;
      overflow: auto; z-index: 2147483647; background: #0f172a; color: #e2e8f0;
      border: 1px solid #334155; border-radius: 12px; box-shadow: 0 8px 24px rgba(0,0,0,.45);
      padding: 12px; font-family: system-ui, sans-serif; font-size: 12px;
    }
    .vb-title { font-size: 13px; font-weight: 700; margin-bottom: 8px; background: linear-gradient(90deg,#22d3ee,#818cf8); -webkit-background-clip:text; background-clip:text; color: transparent; }
    .vb-row { display: flex; justify-content: space-between; gap: 8px; margin: 4px 0; }
    .vb-label { color: #94a3b8; }
    .vb-value { color: #e2e8f0; text-align: right; word-break: break-word; max-width: 180px; }
    .vb-badge { display: inline-block; padding: 2px 6px; border-radius: 6px; font-size: 11px; margin: 2px 0; }
    .vb-amber { background: #78350f; color: #fde68a; }
    .vb-green { background: #14532d; color: #bbf7d0; }
    .vb-red { background: #7f1d1d; color: #fecaca; }
    .vb-actions { display: flex; gap: 6px; margin-top: 10px; flex-wrap: wrap; }
    .vb-btn2 { flex: 1; min-width: 80px; padding: 6px 8px; border-radius: 8px; border: 1px solid #475569; background: #1e293b; color: #e2e8f0; cursor: pointer; font-size: 11px; }
    .vb-btn2.primary { background: #4f46e5; border-color: #4f46e5; }
    .vb-btn2:disabled { opacity: .6; cursor: default; }
    .vb-msg { margin-top: 8px; color: #22d3ee; font-size: 11px; }
    .vb-close { position: absolute; top: 6px; right: 8px; background: transparent; border: none; color: #94a3b8; cursor: pointer; font-size: 14px; }
  `;
  shadow.appendChild(style);

  const root = document.createElement("div");
  root.className = "vb-root";
  shadow.appendChild(root);

  let open = false;
  let authed = false;
  let dup: any = null;
  let crmMatch: any = null;
  let msg = "";
  let loading = false;

  try { authed = await isAuthenticated(); } catch { authed = false; }

  async function checkMatches() {
    if (!authed) return;
    try {
      if (data.company) {
        const search = await api.get<{ prospects: any[] }>(`/prospects?company=${encodeURIComponent(data.company)}&pageSize=5`);
        const found = (search.prospects || []).find((p: any) => String(p.company || "").toLowerCase() === String(data.company || "").toLowerCase());
        if (found) dup = found;
      }
    } catch {}
    try {
      const q = data.fullName || data.email || "";
      if (q) {
        const r = await api.get<{ items: any[] }>(`/crm/contacts?q=${encodeURIComponent(q)}&pageSize=5`);
        const found = (r.items || []).find((c: any) => (data.fullName && String(c.fullName || "").toLowerCase() === String(data.fullName).toLowerCase()) || (data.email && c.email === data.email));
        if (found) crmMatch = found;
      }
    } catch {}
  }

  if (authed) void checkMatches();

  function field(label: string, value?: string) {
    if (!value) return "";
    return `<div class="vb-row"><span class="vb-label">${label}</span><span class="vb-value">${escapeHtml(value)}</span></div>`;
  }

  function escapeHtml(s: string) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  async function saveToCrm() {
    if (!authed) { msg = "Sign in via the extension popup first."; render(); return; }
    loading = true; render();
    try {
      const body = {
        fullName: data.fullName || "Unnamed prospect",
        title: data.title || "",
        company: data.company || "",
        email: data.email || "",
        phone: data.phone || "",
        linkedinUrl: data.linkedinUrl || "",
        industry: data.industry || "",
        city: data.location || "",
        source: "Chrome extension capture",
        tags: [],
      };
      const r = await api.post<{ id: string; item: any }>("/crm/contacts", body);
      msg = `Saved to CRM: ${r.id}`;
    } catch (e: any) {
      if (!navigator.onLine || e?.status === 0) {
        const stored = await chrome.storage.local.get(["vbase:user", "vbase:org"]);
        const userId = (stored["vbase:user"] as any)?.uid || "";
        const orgId = (stored["vbase:org"] as any)?.id || "";
        await enqueueCapture(data, userId, orgId);
        msg = "Saved to offline queue. It will sync when online.";
      } else if (e?.code === "DUPLICATE") {
        crmMatch = e.details?.duplicate || crmMatch;
        msg = "Duplicate detected in CRM.";
      } else {
        msg = e?.message || "Save failed";
      }
    } finally {
      loading = false;
      render();
    }
  }

  async function enrich() {
    await chrome.storage.local.set({ "vbase:lastCapture": data });
    chrome.runtime.sendMessage({ type: "VBASE_OPEN_SIDE_PANEL" });
    msg = "Opened side panel.";
    render();
  }

  async function verify() {
    if (!authed) { msg = "Sign in first."; render(); return; }
    loading = true; render();
    const parts: string[] = [];
    try {
      if (data.email) {
        const r = await api.post<any>("/verify/email", { email: data.email });
        parts.push(`Email: ${r?.valid ? "valid" : "invalid"}`);
      }
      if (data.phone) {
        const r = await api.post<any>("/verify/phone", { phone: data.phone });
        parts.push(`Phone: ${r?.valid ? "valid" : "invalid"}`);
      }
      msg = parts.join(" · ") || "Nothing to verify.";
    } catch (e: any) {
      msg = e?.message || "Verify failed";
    } finally {
      loading = false;
      render();
    }
  }

  function render() {
    root.innerHTML = "";
    const btn = document.createElement("button");
    btn.className = "vb-btn";
    btn.textContent = "V";
    btn.title = "V-Base capture";
    btn.addEventListener("click", () => { open = !open; render(); });
    root.appendChild(btn);

    if (!open) return;

    const panel = document.createElement("div");
    panel.className = "vb-panel";

    const close = document.createElement("button");
    close.className = "vb-close";
    close.textContent = "×";
    close.addEventListener("click", () => { open = false; render(); });
    panel.appendChild(close);

    const title = document.createElement("div");
    title.className = "vb-title";
    title.textContent = "V-Base capture";
    panel.appendChild(title);

    panel.insertAdjacentHTML("beforeend", field("Name", data.fullName));
    panel.insertAdjacentHTML("beforeend", field("Title", data.title));
    panel.insertAdjacentHTML("beforeend", field("Company", data.company));
    panel.insertAdjacentHTML("beforeend", field("Email", data.email));
    panel.insertAdjacentHTML("beforeend", field("Phone", data.phone));
    panel.insertAdjacentHTML("beforeend", field("LinkedIn", data.linkedinUrl));
    panel.insertAdjacentHTML("beforeend", field("Location", data.location));
    panel.insertAdjacentHTML("beforeend", field("Source", data.sourceUrl));

    if (dup) {
      const b = document.createElement("div");
      b.className = "vb-badge vb-amber";
      b.textContent = `Possible duplicate prospect: ${dup.maskedName || dup.id} at ${dup.company || ""}`;
      panel.appendChild(b);
    }
    if (crmMatch) {
      const b = document.createElement("div");
      b.className = "vb-badge vb-amber";
      b.textContent = `CRM match: ${crmMatch.fullName || crmMatch.id}`;
      panel.appendChild(b);
    }
    if (dup === null && crmMatch === null && authed) {
      const b = document.createElement("div");
      b.className = "vb-badge vb-green";
      b.textContent = "No duplicate detected";
      panel.appendChild(b);
    }
    if (!authed) {
      const b = document.createElement("div");
      b.className = "vb-badge vb-red";
      b.textContent = "Not signed in. Use the extension popup.";
      panel.appendChild(b);
    }

    const actions = document.createElement("div");
    actions.className = "vb-actions";
    const saveBtn = document.createElement("button");
    saveBtn.className = "vb-btn2 primary";
    saveBtn.textContent = loading ? "Working..." : "Save to CRM";
    saveBtn.disabled = loading;
    saveBtn.addEventListener("click", saveToCrm);
    actions.appendChild(saveBtn);

    const enrichBtn = document.createElement("button");
    enrichBtn.className = "vb-btn2";
    enrichBtn.textContent = "Enrich";
    enrichBtn.addEventListener("click", enrich);
    actions.appendChild(enrichBtn);

    const verifyBtn = document.createElement("button");
    verifyBtn.className = "vb-btn2";
    verifyBtn.textContent = "Verify";
    verifyBtn.disabled = loading;
    verifyBtn.addEventListener("click", verify);
    actions.appendChild(verifyBtn);
    panel.appendChild(actions);

    if (msg) {
      const m = document.createElement("div");
      m.className = "vb-msg";
      m.textContent = msg;
      panel.appendChild(m);
    }

    root.appendChild(panel);
  }

  render();
}

