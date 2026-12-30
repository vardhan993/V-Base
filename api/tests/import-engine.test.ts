import { describe, expect, it } from "vitest";
import {
  buildMappedRecord,
  csvCell,
  detectDelimiter,
  errorReportCsv,
  isUnsafeFileName,
  parseDelimited,
  parseImportFile,
  parseJsonRows,
  rowKey,
  safeFileName,
  suggestMapping,
} from "../src/lib/importEngine";

describe("import file parsing", () => {
  it("handles quoted commas, newlines and unicode", () => {
    const csv = 'Full Name,Email,Notes\n"Sharma, Priya",PRIYA@Example.com,"Line one\nLine two"\n"José Álvarez",jose@example.com,ok';
    const rows = parseDelimited(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]["Full Name"]).toBe("Sharma, Priya");
    expect(rows[0]["Notes"]).toBe("Line one\nLine two");
    expect(rows[1]["Full Name"]).toBe("José Álvarez");
  });

  it("detects semicolon and tab delimiters", () => {
    expect(detectDelimiter("Name;Email;Phone")).toBe(";");
    expect(detectDelimiter("Name\tEmail\tPhone")).toBe("\t");
    const rows = parseDelimited("Name;Country\nAsha;India", ";");
    expect(rows[0].Country).toBe("India");
    expect(parseImportFile("contacts.tsv", "Name\tEmail\nAsha\tasha@example.com")[0].Email).toBe("asha@example.com");
  });

  it("makes duplicate headers safe", () => {
    const rows = parseDelimited("Email,Email,Name\nA,B,C");
    expect(rows[0]["Email"]).toBe("A");
    expect(rows[0]["Email (2)"]).toBe("B");
  });

  it("parses JSON arrays and wrapped records", () => {
    expect(parseJsonRows('[{"name":"A"}]')).toHaveLength(1);
    expect(parseJsonRows('{"records":[{"name":"B"}]}')[0].name).toBe("B");
    expect(() => parseJsonRows("{bad")).toThrow();
  });
});

describe("column mapping and normalisation", () => {
  it("maps common contact headers", () => {
    const mapping = suggestMapping(["Full Name", "Email Address", "Mobile", "LinkedIn URL", "Company", "Website", "Job Title", "Country", "State", "City", "Industry", "Employees", "Revenue"], "contacts");
    expect(mapping.fullName).toBe("Full Name");
    expect(mapping.email).toBe("Email Address");
    expect(mapping.phone).toBe("Mobile");
    expect(mapping.linkedinUrl).toBe("LinkedIn URL");
    expect(mapping.company).toBe("Company");
    expect(mapping.title).toBe("Job Title");
    expect(mapping.country).toBe("Country");
    expect(mapping.city).toBe("City");
    expect(mapping.industry).toBe("Industry");
  });

  it("derives contact name from first and last name and flags bad email", () => {
    const raw = { __rowNumber: 2, "First Name": "Asha", "Last Name": "Rao", "Email Address": "BAD", "Mobile": "+91 98765 43210", Tags: "vip; india" };
    const called = buildMappedRecord(raw, { firstName: "First Name", lastName: "Last Name", email: "Email Address", phone: "Mobile", tags: "Tags" }, "contacts");
    expect(called.doc.fullName).toBe("Asha Rao");
    expect(called.doc.email).toBe("bad");
    expect(called.errors.some((e) => e.category === "invalid_email")).toBe(true);
    expect(called.doc.tags).toEqual(["vip", "india"]);
    expect(called.doc.leadStatus).toBe("New");
  });

  it("normalises company websites and domains", () => {
    const { doc, errors } = buildMappedRecord(
      { __rowNumber: 3, Company: "Acme Pvt Ltd", Website: "https://www.Acme.com/about" },
      { name: "Company", website: "Website" },
      "companies"
    );
    expect(errors).toHaveLength(0);
    expect(doc.domain).toBe("acme.com");
  });

  it("builds stable duplicate keys", () => {
    const a = rowKey("contacts", { email: "A@Example.com" });
    const b = rowKey("contacts", { email: "a@example.com" });
    expect(a).toBe(b);
    expect(rowKey("companies", { domain: "https://www.acme.com" })).toBe(rowKey("companies", { domain: "acme.com" }));
  });
});

describe("import security helpers", () => {
  it("blocks unsafe filenames and sanitises safe names", () => {
    expect(isUnsafeFileName("../secret.csv")).toBe(true);
    expect(isUnsafeFileName("folder/file.csv")).toBe(true);
    expect(safeFileName('bad\nname.csv')).toBe("badname.csv");
  });

  it("prevents CSV formula injection in error reports", () => {
    expect(csvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(csvCell("+91 98765")).toBe("'+91 98765");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    const csv = errorReportCsv([
      { rowNumber: 2, field: "email", category: "invalid_email", message: "Bad email", originalValue: "=cmd", suggestedCorrection: "" },
    ]);
    expect(csv.split("\n")[1]).toContain("'=cmd");
  });
});
