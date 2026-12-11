import { useCallback, useEffect, useState } from "react";
import { IconExternalLink, IconFileText, IconLoader2, IconPlus, IconTrash2 } from "@/lib/icons";
import { api, apiBase, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { formatDate, formatMoney, Product, Quote, QuoteLine } from "@/lib/crm-api";

type Tab = "quotes" | "products";

export function CrmCatalogPage() {
  const [tab, setTab] = useState<Tab>("quotes");
  const [products, setProducts] = useState<Product[]>([]);
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [deals, setDeals] = useState<{ id: number; name: string; currency: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [composerOpen, setComposerOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [productList, quoteList, dealList] = await Promise.all([
        api.get<{ items: Product[] }>("/products"),
        api.get<{ items: Quote[] }>("/quotes"),
        api.get<{ items: { id: number; name: string; currency: string }[] }>("/opportunities", { params: { page_size: 100, status: "open" } }),
      ]);
      setProducts(productList.items);
      setQuotes(quoteList.items);
      setDeals(dealList.items.map((d) => ({ id: d.id, name: d.name, currency: d.currency })));
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const advance = async (quote: Quote, status: string) => {
    try {
      await api.post(`/quotes/${quote.id}/status`, { status });
      toast(`Quote ${quote.quote_number} marked ${status}`, "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Products &amp; Quotes</h1>
          <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
            Internal price summaries — not contracts, invoices or payment requests.
          </p>
        </div>
        <button onClick={() => setComposerOpen(true)} className="vbase-btn-primary flex items-center gap-1.5"><IconPlus className="h-4 w-4" /> New quote</button>
      </header>

      <div className="flex gap-1 border-b border-[var(--vbase-border)]">
        {(["quotes", "products"] as Tab[]).map((value) => (
          <button
            key={value}
            onClick={() => setTab(value)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium capitalize ${tab === value ? "border-[var(--vbase-indigo)] text-[var(--vbase-indigo)]" : "border-transparent text-[var(--vbase-slate500)]"}`}
          >
            {value}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex h-48 items-center justify-center text-sm text-[var(--vbase-slate500)]"><IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Loading…</div>
      ) : tab === "products" ? (
        <ProductPanel products={products} onChange={load} />
      ) : (
        <div className="vbase-card overflow-x-auto">
          <table className="w-full border-collapse text-sm vbase-table-fluid">
            <thead className="bg-[var(--vbase-bg-alt)] text-left text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">
              <tr>
                <th className="px-3 py-2 font-medium">Quote</th>
                <th className="px-3 py-2 font-medium">Account</th>
                <th className="hidden px-3 py-2 font-medium md:table-cell">Deal</th>
                <th className="px-3 py-2 font-medium">Total</th>
                <th className="hidden px-3 py-2 font-medium md:table-cell">Valid until</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--vbase-border)]">
              {quotes.map((quote) => (
                <tr key={quote.id} className="hover:bg-[var(--vbase-bg-alt)]/60">
                  <td className="px-3 py-2 font-medium">{quote.quote_number}</td>
                  <td className="px-3 py-2 text-[var(--vbase-slate600)]">{quote.account_name || "—"}</td>
                  <td className="hidden px-3 py-2 text-[var(--vbase-slate600)] md:table-cell">{quote.opportunity_name || "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatMoney(quote.total, quote.currency)}</td>
                  <td className="hidden px-3 py-2 md:table-cell">{formatDate(quote.valid_until)}</td>
                  <td className="px-3 py-2 capitalize">{quote.status}</td>
                  <td className="px-3 py-2">
                    <div className="flex items-center justify-end gap-1">
                      {quote.status === "draft" && <button onClick={() => advance(quote, "sent")} className="vbase-btn-ghost text-xs">Mark sent</button>}
                      {quote.status === "sent" && (
                        <>
                          <button onClick={() => advance(quote, "accepted")} className="vbase-btn-ghost text-xs">Accepted</button>
                          <button onClick={() => advance(quote, "declined")} className="vbase-btn-ghost text-xs">Declined</button>
                        </>
                      )}
                      <a href={`${apiBase}/quotes/${quote.id}/print`} target="_blank" rel="noreferrer" className="vbase-btn-ghost flex items-center gap-1 text-xs" title="Open printable summary">
                        <IconExternalLink className="h-3.5 w-3.5" /> Print
                      </a>
                    </div>
                  </td>
                </tr>
              ))}
              {!quotes.length && <tr><td colSpan={7} className="px-3 py-10 text-center text-sm text-[var(--vbase-slate400)]">No quotes yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {composerOpen && (
        <QuoteComposer
          products={products}
          deals={deals}
          onClose={() => setComposerOpen(false)}
          onSaved={() => { setComposerOpen(false); load(); }}
        />
      )}
    </div>
  );
}

function ProductPanel({ products, onChange }: { products: Product[]; onChange: () => void }) {
  const [name, setName] = useState("");
  const [price, setPrice] = useState("0");
  const [tax, setTax] = useState("0");
  const [currency, setCurrency] = useState("INR");
  const [sku, setSku] = useState("");
  const [saving, setSaving] = useState(false);

  const create = async () => {
    if (!name.trim()) {
      toast("Product name is required", "error");
      return;
    }
    setSaving(true);
    try {
      await api.post("/products", { name: name.trim(), unit_price: Number(price) || 0, tax_rate: Number(tax) || 0, currency, sku: sku || undefined });
      toast("Product added", "success");
      setName("");
      setPrice("0");
      setSku("");
      onChange();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (product: Product) => {
    if (!window.confirm(`Delete or archive “${product.name}”?`)) return;
    try {
      await api.delete(`/products/${product.id}`);
      onChange();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <section className="vbase-card p-4 lg:col-span-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><IconFileText className="h-4 w-4 text-[var(--vbase-indigo)]" /> Catalog</h2>
        <table className="mt-3 w-full border-collapse text-sm vbase-table-fluid">
          <thead className="text-left text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">
            <tr>
              <th className="py-1.5 font-medium">Name</th>
              <th className="hidden py-1.5 font-medium md:table-cell">SKU</th>
              <th className="py-1.5 font-medium">Price</th>
              <th className="hidden py-1.5 font-medium md:table-cell">Tax</th>
              <th className="py-1.5 font-medium">Active</th>
              <th className="py-1.5 font-medium"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--vbase-border)]">
            {products.map((product) => (
              <tr key={product.id}>
                <td className="py-2">{product.name}</td>
                <td className="hidden py-2 text-xs text-[var(--vbase-slate500)] md:table-cell">{product.sku || "—"}</td>
                <td className="py-2 tabular-nums">{formatMoney(product.unit_price, product.currency)}</td>
                <td className="hidden py-2 md:table-cell">{product.tax_rate}%</td>
                <td className="py-2">{product.is_active ? "Yes" : "Archived"}</td>
                <td className="py-2 text-right">
                  <button onClick={() => remove(product)} aria-label={`Remove ${product.name}`} className="vbase-btn vbase-btn-icon-sm vbase-btn-danger-soft"><IconTrash2 className="h-3.5 w-3.5" /></button>
                </td>
              </tr>
            ))}
            {!products.length && <tr><td colSpan={6} className="py-8 text-center text-xs text-[var(--vbase-slate400)]">No products yet.</td></tr>}
          </tbody>
        </table>
      </section>
      <section className="vbase-card h-fit p-4">
        <h2 className="text-sm font-semibold">Add product</h2>
        <div className="mt-3 space-y-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Product or service" className="vbase-input" />
          <input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="SKU (optional)" className="vbase-input" />
          <div className="grid grid-cols-2 gap-2">
            <input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="Unit price" className="vbase-input" />
            <input value={tax} onChange={(e) => setTax(e.target.value)} inputMode="decimal" placeholder="Tax %" className="vbase-input" />
          </div>
          <select value={currency} onChange={(e) => setCurrency(e.target.value)} className="vbase-select">
            {["INR", "USD", "EUR", "GBP", "AED", "SGD"].map((code) => <option key={code}>{code}</option>)}
          </select>
          <button onClick={create} disabled={saving} className="vbase-btn-primary w-full">{saving ? "Adding…" : "Add product"}</button>
        </div>
      </section>
    </div>
  );
}

function QuoteComposer({
  products,
  deals,
  onClose,
  onSaved,
}: {
  products: Product[];
  deals: { id: number; name: string; currency: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [opportunityId, setOpportunityId] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [validUntil, setValidUntil] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<QuoteLine[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const addLine = (productId?: number) => {
    const product = products.find((p) => p.id === productId);
    setLines((current) => [
      ...current,
      {
        id: -Date.now(),
        product_id: product?.id ?? null,
        description: product?.name || "",
        quantity: 1,
        unit_price: product?.unit_price ?? 0,
        discount_pct: 0,
        tax_rate: product?.tax_rate ?? 0,
        line_total: 0,
      },
    ]);
  };

  const update = (id: number, patch: Partial<QuoteLine>) => {
    setLines((current) => current.map((line) => (line.id === id ? { ...line, ...patch } : line)));
  };

  const save = async () => {
    if (!lines.length || lines.some((line) => !line.description.trim())) {
      toast("Every line needs a description", "error");
      return;
    }
    setSaving(true);
    try {
      await api.post("/quotes", {
        opportunity_id: opportunityId ? Number(opportunityId) : undefined,
        currency,
        valid_until: validUntil || undefined,
        notes: notes || undefined,
        items: lines.map((line) => ({
          product_id: line.product_id || undefined,
          description: line.description,
          quantity: line.quantity,
          unit_price: line.unit_price,
          discount_pct: line.discount_pct,
          tax_rate: line.tax_rate,
        })),
      });
      toast("Quote created", "success");
      onSaved();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-10" role="dialog" aria-modal="true" aria-labelledby="quote-title">
      <div className="w-full max-w-3xl rounded-xl border border-[var(--vbase-border)] bg-[var(--vbase-bg)] p-5 shadow-xl">
        <h2 id="quote-title" className="text-base font-semibold">New quote</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Opportunity
            <select value={opportunityId} onChange={(e) => setOpportunityId(e.target.value)} className="vbase-select">
              <option value="">None</option>
              {deals.map((deal) => <option key={deal.id} value={deal.id}>{deal.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Currency
            <select value={currency} onChange={(e) => setCurrency(e.target.value)} className="vbase-select">
              {["INR", "USD", "EUR", "GBP", "AED", "SGD"].map((code) => <option key={code}>{code}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Valid until
            <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} className="vbase-input" />
          </label>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-sm vbase-table-fluid">
            <thead className="text-left text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">
              <tr>{["Description", "Qty", "Unit price", "Disc %", "Tax %", ""].map((h) => <th key={h} className="px-1 py-1 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.id}>
                  <td className="px-1 py-1"><input value={line.description} onChange={(e) => update(line.id, { description: e.target.value })} className="vbase-input h-8 min-w-[160px] text-xs" /></td>
                  <td className="px-1 py-1"><input value={line.quantity} onChange={(e) => update(line.id, { quantity: Number(e.target.value) || 0 })} className="vbase-input h-8 w-16 text-xs" /></td>
                  <td className="px-1 py-1"><input value={line.unit_price} onChange={(e) => update(line.id, { unit_price: Number(e.target.value) || 0 })} className="vbase-input h-8 w-24 text-xs" /></td>
                  <td className="px-1 py-1"><input value={line.discount_pct} onChange={(e) => update(line.id, { discount_pct: Number(e.target.value) || 0 })} className="vbase-input h-8 w-16 text-xs" /></td>
                  <td className="px-1 py-1"><input value={line.tax_rate} onChange={(e) => update(line.id, { tax_rate: Number(e.target.value) || 0 })} className="vbase-input h-8 w-16 text-xs" /></td>
                  <td className="px-1 py-1"><button onClick={() => setLines((current) => current.filter((l) => l.id !== line.id))} aria-label="Remove line" className="vbase-btn-ghost p-1"><IconTrash2 className="h-3.5 w-3.5" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button onClick={() => addLine()} className="vbase-btn-secondary text-xs">+ Blank line</button>
          {products.slice(0, 6).map((product) => (
            <button key={product.id} onClick={() => addLine(product.id)} className="vbase-btn-ghost text-xs">+ {product.name}</button>
          ))}
        </div>

        <div className="mt-3">
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Notes shown on the printable summary" className="vbase-input" />
        </div>
        <p className="mt-2 text-[11px] text-[var(--vbase-slate500)]">
          Totals are calculated on the server with exact decimal arithmetic. The printable document is an internal price summary, not a contract.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="vbase-btn-ghost">Cancel</button>
          <button onClick={save} disabled={saving} className="vbase-btn-primary">{saving ? "Creating…" : "Create quote"}</button>
        </div>
      </div>
    </div>
  );
}
