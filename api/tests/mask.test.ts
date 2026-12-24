import { describe, expect, it } from "vitest";
import { maskEmail, maskLinkedIn, maskName, maskPhone, tokenize, completenessScore } from "../src/lib/mask";

describe("masking", () => {
  it("masks names with first letter only", () => {
    expect(maskName("Kunal Sharma")).toBe("K**** S*****");
    expect(maskName("Ada Lovelace")).toBe("A** L*******");
    expect(maskName("")).toBe("");
  });

  it("masks emails and keeps the domain", () => {
    expect(maskEmail("john@company.com")).toBe("j****@company.com");
    expect(maskEmail("not-an-email")).toBe("*****");
  });

  it("masks phones and keeps country code and last five digits", () => {
    expect(maskPhone("+91 98765 12345")).toBe("+91 XXXXX 12345");
    expect(maskPhone("+1 415 555 2671")).toBe("+1 XXXXX 52671");
    expect(/XXXXX/.test(maskPhone("123"))).toBe(true);
  });

  it("masks LinkedIn URLs", () => {
    expect(maskLinkedIn("https://www.linkedin.com/in/kunal-sharma/")).toBe("linkedin.com/in/k***********");
    expect(maskLinkedIn("")).toBe("");
  });

  it("tokenizes search terms", () => {
    const tokens = tokenize("Kunal Sharma", "CTO at Acme");
    expect(tokens).toContain("kunal");
    expect(tokens).toContain("acme");
    expect(tokens).not.toContain("");
  });

  it("computes completeness between 0 and 100", () => {
    expect(completenessScore({})).toBe(0);
    expect(completenessScore({ title: "CTO", email: "a@b.com", company: "Acme", industry: "SaaS", city: "Pune", country: "India", phone: "1", linkedinUrl: "x" })).toBe(100);
  });
});
