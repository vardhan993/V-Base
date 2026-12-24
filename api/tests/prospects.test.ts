import { describe, expect, it } from "vitest";
import { buildProspectDocs, contactFromPrivate, projectPublicProspect } from "../src/lib/prospects";
import { DEFAULT_CONFIG } from "../src/lib/config";
import { assertIdempotencyKey } from "../src/lib/credits";
import { toCsv } from "../src/routes/export";

const PRIVATE_FIELDS = ["fullName", "email", "phone", "linkedinUrl"];

describe("prospect document separation", () => {
  const built = buildProspectDocs({
    fullName: "Kunal Sharma",
    email: "kunal@acme.com",
    phone: "+91 98765 12345",
    linkedinUrl: "https://linkedin.com/in/kunal-sharma",
    title: "CTO",
    company: "Acme",
    domain: "acme.com",
    industry: "Software",
    city: "Pune",
    country: "India",
    tags: "saas, founder",
    source: "import",
  });

  it("keeps every protected field out of the public document", () => {
    const serialized = JSON.stringify(built.publicDoc);
    for (const field of PRIVATE_FIELDS) expect(built.publicDoc[field]).toBeUndefined();
    expect(serialized).not.toContain("kunal@acme.com");
    expect(serialized).not.toContain("98765 12345");
    expect(serialized).not.toContain("kunal-sharma");
    expect(serialized).not.toContain("Kunal Sharma");
  });

  it("stores masked previews in the public document", () => {
    expect(built.publicDoc.maskedName).toBe("K**** S*****");
    expect(built.publicDoc.emailMasked).toBe("k****@acme.com");
    expect(String(built.publicDoc.phoneMasked)).toContain("+91 XXXXX");
    expect(String(built.publicDoc.linkedinMasked)).toMatch(/^linkedin\.com\/in\/k\*+$/);
    expect(built.publicDoc.hasEmail).toBe(true);
    expect(built.publicDoc.hasPhone).toBe(true);
    expect(built.publicDoc.hasLinkedIn).toBe(true);
  });

  it("produces a deterministic ID for the same email", () => {
    const again = buildProspectDocs({ fullName: "Kunal Sharma", email: "kunal@acme.com" });
    expect(again.prospectId).toBe(built.prospectId);
  });

  it("projects only allowlisted fields to clients", () => {
    const projected = projectPublicProspect("p1", { ...built.publicDoc, internalSecret: "x", tokens: ["kunal"] }, DEFAULT_CONFIG);
    expect(JSON.stringify(projected)).not.toContain("internalSecret");
    expect(JSON.stringify(projected)).not.toContain("tokens");
    expect(projected.unlockCost).toBe(DEFAULT_CONFIG.unlockCost);
  });

  it("applies category cost overrides from platform config", () => {
    const config = { ...DEFAULT_CONFIG, unlockCost: 5, categoryCosts: { premium: 12 } };
    expect(projectPublicProspect("p1", { ...built.publicDoc, category: "premium" }, config).unlockCost).toBe(12);
    expect(projectPublicProspect("p1", { ...built.publicDoc, category: "default" }, config).unlockCost).toBe(5);
  });

  it("returns full contact only from the private document", () => {
    const contact = contactFromPrivate(built.privateDoc);
    expect(contact.fullName).toBe("Kunal Sharma");
    expect(contact.email).toBe("kunal@acme.com");
    expect(contact.phone).toBe("+91 98765 12345");
    expect(contact.linkedinUrl).toContain("kunal-sharma");
  });
});

describe("unlock idempotency key validation", () => {
  it("accepts valid keys", () => {
    expect(assertIdempotencyKey("unlock-1234-abc")).toBe("unlock-1234-abc");
  });
  it("rejects missing or weak keys", () => {
    expect(() => assertIdempotencyKey("")).toThrow();
    expect(() => assertIdempotencyKey("short")).toThrow();
    expect(() => assertIdempotencyKey("bad key with spaces")).toThrow();
  });
});

describe("CSV export escaping", () => {
  it("escapes commas, quotes and newlines", () => {
    const csv = toCsv([{ name: 'Acme, "Inc"', notes: "line1\nline2", tags: ["a", "b"] }]);
    expect(csv).toContain('"Acme, ""Inc"""');
    expect(csv).toContain('"line1\nline2"');
    expect(csv.startsWith("\uFEFF")).toBe(true);
  });
});
