import { describe, expect, it } from "vitest";
import {
  buildExistingIndex,
  enrichRecord,
  existingDuplicateReason,
  guessMapping,
  normalizeRows,
  recordDuplicateKeys,
  validateInput,
  type EnrichContext,
} from "../src/lib/enrich";
import { parseBuyerQuery, parsedBuyerToQuery } from "../src/lib/nlp";
import { validateEmailFormat, validatePhoneFormat } from "../src/lib/verify";

const context: EnrichContext = {
  contacts: [
    {
      fullName: "Asha Rao",
      email: "asha@acme.example",
      phone: "+91 98765 43210",
      title: "Head of Sales",
      company: "Acme Cloud",
      linkedinUrl: "https://linkedin.com/in/asharao",
    },
  ],
  leads: [],
  companies: [{ name: "Acme Cloud", domain: "acme.example", website: "acme.example", industry: "SaaS", size: "51-200", city: "Bengaluru", country: "India" }],
  prospects: [
    {
      id: "p1",
      company: "Beta Labs",
      domain: "beta.example",
      industry: "Fintech",
      companySize: "11-50",
      city: "Mumbai",
      country: "India",
      emailMasked: "r***@beta.example",
      phoneMasked: "+91 XXXXX 11111",
      hasEmail: true,
    },
  ],
  unlocked: [
    {
      prospectId: "p1",
      fields: { email: false, phone: true, linkedin: false, fullName: false },
      privateData: { fullName: "Ravi Shah", email: "ravi@beta.example", phone: "+91 90000 11111", linkedinUrl: "https://linkedin.com/in/ravishah", company: "Beta Labs", domain: "beta.example" },
    },
  ],
};

describe("CSV mapping and validation", () => {
  it("guesses mapping from common headers", () => {
    const mapping = guessMapping(["First Name", "Last Name", "Company Name", "Business Email", "Phone Number", "LinkedIn URL", "Job Title", "Country", "City", "Industry", "Website"]);
    expect(mapping.firstName).toBe("First Name");
    expect(mapping.lastName).toBe("Last Name");
    expect(mapping.company).toBe("Company Name");
    expect(mapping.email).toBe("Business Email");
    expect(mapping.phone).toBe("Phone Number");
    expect(mapping.linkedinUrl).toBe("LinkedIn URL");
    expect(mapping.jobTitle).toBe("Job Title");
    expect(mapping.country).toBe("Country");
    expect(mapping.city).toBe("City");
    expect(mapping.industry).toBe("Industry");
    expect(mapping.website).toBe("Website");
  });

  it("normalizes rows, derives full name and domain, and validates identity", () => {
    const mapping = guessMapping(["First name", "Last name", "Email", "Website"]);
    const rows = normalizeRows(
      [
        { "First name": "Asha", "Last name": "Rao", Email: "Asha@Acme.example", Website: "https://www.acme.example/about" },
        { "First name": "", "Last name": "", Email: "not-an-email", Website: "" },
      ],
      mapping
    );
    expect(rows[0].fullName).toBe("Asha Rao");
    expect(rows[0].email).toBe("asha@acme.example");
    expect(rows[0].domain).toBe("acme.example");
    expect(validateInput(rows[0]).valid).toBe(true);
    expect(validateInput(rows[1]).valid).toBe(false);
    expect(validateInput(rows[1]).errors.join(" ")).toContain("Business email format is invalid");
  });

  it("detects duplicate rows and existing CRM duplicates", () => {
    const row = normalizeRows(
      [{ Name: "Asha Rao", Email: "asha@acme.example", Phone: "+91 98765 43210", Company: "Acme Cloud" }],
      { fullName: "Name", email: "Email", phone: "Phone", company: "Company" }
    )[0];
    expect(recordDuplicateKeys(row)).toContain("email:asha@acme.example");
    const index = buildExistingIndex(context.contacts, context.leads, context.companies);
    expect(existingDuplicateReason(row, index)).toContain("existing contact with this email");
    const unknown = normalizeRows([{ Name: "New Person", Email: "new@other.example", Company: "Other Co" }], { fullName: "Name", email: "Email", company: "Company" })[0];
    expect(existingDuplicateReason(unknown, index)).toBe("");
  });
});

describe("field enrichment and charging", () => {
  const base = normalizeRows(
    [{ Name: "Asha Rao", Company: "Acme Cloud", Website: "acme.example" }],
    { fullName: "Name", company: "Company", website: "Website" }
  )[0];

  it("enriches only missing fields from authorised workspace data", () => {
    const result = enrichRecord(base, context, ["email", "phone", "linkedin", "industry", "companySize", "location"], false);
    expect(result.email?.status).toBe("enriched");
    expect(result.email?.value).toBe("asha@acme.example");
    expect(result.email?.chargeable).toBe(true);
    expect(result.email?.source).toBe("workspace_crm");
    expect(result.phone?.value).toBe("+91 98765 43210");
    expect(result.linkedin?.value).toContain("linkedin.com/in/asharao");
    expect(result.industry?.value).toBe("SaaS");
    expect(result.companySize?.value).toBe("51-200");
    expect(result.location?.value).toBe("Bengaluru, India");
  });

  it("keeps uploaded values unless overwrite is enabled", () => {
    const row = normalizeRows(
      [{ Name: "Asha Rao", Email: "old@acme.example", Company: "Acme Cloud" }],
      { fullName: "Name", email: "Email", company: "Company" }
    )[0];
    const kept = enrichRecord(row, context, ["email"], false);
    expect(kept.email?.status).toBe("already_present");
    expect(kept.email?.chargeable).toBe(false);
    const replaced = enrichRecord(row, context, ["email"], true);
    expect(replaced.email?.status).toBe("enriched");
    expect(replaced.email?.value).toBe("asha@acme.example");
  });

  it("does not expose masked public prospect contact fields", () => {
    const row = normalizeRows([{ Company: "Beta Labs", Website: "beta.example" }], { company: "Company", website: "Website" })[0];
    const result = enrichRecord(row, context, ["email", "phone", "linkedin", "industry"], false);
    // Email is not unlocked for this prospect, so it must not be returned.
    expect(result.email?.status).toBe("not_found");
    expect(result.email?.chargeable).toBe(false);
    // Phone is unlocked and can be enriched.
    expect(result.phone?.status).toBe("enriched");
    expect(result.phone?.value).toBe("+91 90000 11111");
    expect(result.linkedin?.status).toBe("not_found");
    expect(result.industry?.value).toBe("Fintech");
  });

  it("marks not-found fields as non-chargeable so credits are refunded", () => {
    const row = normalizeRows([{ Name: "Nobody", Company: "Unknown Co", Email: "nobody@unknown.example" }], { fullName: "Name", company: "Company", email: "Email" })[0];
    const result = enrichRecord(row, context, ["email", "phone", "linkedin"], true);
    for (const f of ["email", "phone", "linkedin"] as const) {
      expect(result[f]?.status).toBe("not_found");
      expect(result[f]?.chargeable).toBe(false);
    }
  });
});

describe("verification labels", () => {
  it("labels email syntax as valid format and never as mailbox verified", () => {
    const good = validateEmailFormat("founder@company.example");
    expect(good.status).toBe("valid_format");
    expect(good.label).toBe("Valid format");
    expect(good.mailboxVerified).toBe(false);
    const disposable = validateEmailFormat("test@mailinator.com");
    expect(disposable.status).toBe("risky");
    const role = validateEmailFormat("sales@company.example");
    expect(role.status).toBe("risky");
    const bad = validateEmailFormat("bad@@example");
    expect(bad.status).toBe("invalid");
  });

  it("checks phone format and country code without claiming activity", () => {
    const good = validatePhoneFormat("+91 98765 43210");
    expect(good.status).toBe("valid_format");
    expect(good.countryCode).toBe("91");
    expect(good.validFormat).toBe(true);
    const bad = validatePhoneFormat("123");
    expect(bad.status).toBe("invalid");
    const noCountry = validatePhoneFormat("9876543210");
    expect(noCountry.status).toBe("valid_format");
    expect(noCountry.countryCode).toBe("");
  });
});

describe("natural-language buyer parser", () => {
  it("parses the example buyer description into structured filters and honest unsupported items", () => {
    const parsed = parseBuyerQuery("Find SaaS companies in the United States with 50-500 employees, using Salesforce, and identify their CEOs, CTOs and Heads of Sales");
    expect(parsed.engine).toBe("rule_based");
    expect(parsed.filters.industry).toBe("SaaS");
    expect(parsed.filters.country).toBe("United States");
    expect(parsed.titles).toEqual(expect.arrayContaining(["CEO", "CTO", "Head of Sales"]));
    expect(parsed.tokensAny).toEqual(expect.arrayContaining(["ceo", "cto", "sales"]));
    expect(parsed.employeeRange).toEqual({ min: 50, max: 500 });
    expect(parsed.technologies).toContain("salesforce");
    expect(parsed.unsupported.join(" ")).toContain("Employee count");
    expect(parsed.unsupported.join(" ")).toContain("Salesforce");
    const query = parsedBuyerToQuery(parsed);
    expect(query).toContain("industry=SaaS");
    expect(query).toContain("country=United+States");
    expect(query).toContain("tokensAny=");
  });

  it("parses city, country and contact availability", () => {
    const parsed = parseBuyerQuery("Fintech companies in Mumbai with phone available");
    expect(parsed.filters.industry).toBe("Fintech");
    expect(parsed.filters.city).toBe("Mumbai");
    expect(parsed.filters.hasPhone).toBe(true);
  });
});
