// Rule-based natural-language buyer query parser.
// This is deterministic text parsing, not a hosted AI model. It converts a
// description into structured filters and clearly lists anything the current
// V-Base data cannot filter.

export interface BuyerFilters {
  q?: string;
  industry?: string;
  country?: string;
  state?: string;
  city?: string;
  company?: string;
  domain?: string;
  seniority?: string;
  department?: string;
  hasEmail?: boolean;
  hasPhone?: boolean;
  hasLinkedIn?: boolean;
}

export interface ParsedBuyerQuery {
  engine: "rule_based";
  filters: BuyerFilters;
  titles: string[];
  tokensAny: string[];
  employeeRange: { min: number; max: number } | null;
  technologies: string[];
  unsupported: string[];
  notes: string[];
  summary: string;
}

const COUNTRY_ALIASES: Array<[RegExp, string]> = [
  [/\b(united states of america|united states|usa|u\.s\.a\.?|u\.s\.)\b/i, "United States"],
  [/\b(united kingdom|uk|u\.k\.|britain|england)\b/i, "United Kingdom"],
  [/\b(india)\b/i, "India"],
  [/\b(canada)\b/i, "Canada"],
  [/\b(australia)\b/i, "Australia"],
  [/\b(germany)\b/i, "Germany"],
  [/\b(france)\b/i, "France"],
  [/\b(singapore)\b/i, "Singapore"],
  [/\b(united arab emirates|uae)\b/i, "United Arab Emirates"],
  [/\b(saudi arabia)\b/i, "Saudi Arabia"],
  [/\b(netherlands)\b/i, "Netherlands"],
  [/\b(ireland)\b/i, "Ireland"],
  [/\b(israel)\b/i, "Israel"],
  [/\b(japan)\b/i, "Japan"],
  [/\b(brazil)\b/i, "Brazil"],
  [/\b(south africa)\b/i, "South Africa"],
  [/\b(new zealand)\b/i, "New Zealand"],
  [/\b(switzerland)\b/i, "Switzerland"],
  [/\b(sweden)\b/i, "Sweden"],
  [/\b(spain)\b/i, "Spain"],
  [/\b(italy)\b/i, "Italy"],
];

const STATE_NAMES = [
  "california",
  "new york",
  "texas",
  "florida",
  "washington",
  "illinois",
  "massachusetts",
  "georgia",
  "colorado",
  "arizona",
  "new jersey",
  "pennsylvania",
  "ohio",
  "michigan",
  "virginia",
  "north carolina",
  "oregon",
  "utah",
  "minnesota",
  "tennessee",
  "maryland",
  "karnataka",
  "maharashtra",
  "telangana",
  "tamil nadu",
  "delhi",
  "gujarat",
  "west bengal",
  "kerala",
  "uttar pradesh",
  "haryana",
];

const CITY_NAMES = [
  "bengaluru",
  "bangalore",
  "mumbai",
  "new delhi",
  "delhi",
  "hyderabad",
  "chennai",
  "pune",
  "kolkata",
  "ahmedabad",
  "gurugram",
  "gurgaon",
  "noida",
  "san francisco",
  "new york city",
  "london",
  "dubai",
  "singapore",
  "toronto",
  "sydney",
  "austin",
  "seattle",
  "chicago",
  "los angeles",
  "boston",
  "berlin",
  "amsterdam",
  "paris",
];

const INDUSTRY_ALIASES: Array<[RegExp, string]> = [
  [/\bsaas\b/i, "SaaS"],
  [/\bsoftware (companies|company|firms?|businesses?)\b|\bsoftware\b/i, "Software"],
  [/\bfintech\b|\bfinancial technology\b/i, "Fintech"],
  [/\bhealth ?tech\b|\bhealthcare\b|\bhealth care\b/i, "Healthcare"],
  [/\be-?commerce\b/i, "E-commerce"],
  [/\bed ?tech\b|\beducation technology\b/i, "EdTech"],
  [/\bmanufacturing\b/i, "Manufacturing"],
  [/\breal estate\b/i, "Real Estate"],
  [/\binsurance\b/i, "Insurance"],
  [/\blogistics\b|\bsupply chain\b/i, "Logistics"],
  [/\bmarketing agencies\b|\badvertising\b/i, "Marketing"],
  [/\bconsulting\b/i, "Consulting"],
  [/\bit services\b|\binformation technology\b/i, "IT Services"],
  [/\bbiotech\b|\bbiotechnology\b|\bpharma\b/i, "Pharmaceuticals"],
  [/\btelecom\b|\btelecommunications\b/i, "Telecommunications"],
  [/\benergy\b|\brenewables?\b/i, "Energy"],
  [/\bretail\b/i, "Retail"],
  [/\bmedia\b|\bentertainment\b/i, "Media"],
];

const TITLE_ALIASES: Array<[RegExp, string]> = [
  [/\b(ceos?|chief executive officers?)\b/i, "CEO"],
  [/\b(ctos?|chief technology officers?)\b/i, "CTO"],
  [/\b(cios?|chief information officers?)\b/i, "CIO"],
  [/\b(cmos?|chief marketing officers?)\b/i, "CMO"],
  [/\b(cfos?|chief financial officers?)\b/i, "CFO"],
  [/\b(coos?|chief operating officers?)\b/i, "COO"],
  [/\b(co-?founders?|founders?)\b/i, "Founder"],
  [/\b(heads? of sales|vp of sales|vice presidents? of sales|sales directors?|sales leaders?)\b/i, "Head of Sales"],
  [/\b(heads? of marketing|vp of marketing|cMOs? of marketing)\b/i, "Head of Marketing"],
  [/\b(heads? of engineering|vp of engineering|engineering managers?)\b/i, "Head of Engineering"],
  [/\b(product managers?)\b/i, "Product Manager"],
  [/\b(software developers?|software engineers?|developers?|engineers?)\b/i, "Software Engineer"],
  [/\b(hr managers?|human resources|recruiters?)\b/i, "HR Manager"],
  [/\b(chief [a-z ]+ officers?)\b/i, "Chief Officer"],
  [/\b(vice presidents?|\bvps?\b)\b/i, "VP"],
  [/\b(directors?)\b/i, "Director"],
];

const TECH_WORDS = [
  "salesforce",
  "hubspot",
  "pipedrive",
  "zoho",
  "marketo",
  "mailchimp",
  "aws",
  "azure",
  "google cloud",
  "gcp",
  "shopify",
  "stripe",
  "snowflake",
  "databricks",
  "slack",
  "zoom",
  "jira",
  "servicenow",
  "workday",
  "sap",
  "oracle",
  "microsoft 365",
  "google workspace",
  "zapier",
  "outreach",
  "salesloft",
];

function tokenFromTitle(title: string): string {
  const map: Record<string, string> = {
    CEO: "ceo",
    CTO: "cto",
    CIO: "cio",
    CMO: "cmo",
    CFO: "cfo",
    COO: "coo",
    Founder: "founder",
    "Head of Sales": "sales",
    "Head of Marketing": "marketing",
    "Head of Engineering": "engineering",
    "Product Manager": "product",
    "Software Engineer": "engineer",
    "HR Manager": "hr",
    "Chief Officer": "chief",
    VP: "vp",
    Director: "director",
  };
  return map[title] || title.toLowerCase();
}

export function parseBuyerQuery(input: string): ParsedBuyerQuery {
  const text = String(input || "").trim().slice(0, 1200);
  const filters: BuyerFilters = {};
  const notes: string[] = [];
  const unsupported: string[] = [];

  const country = COUNTRY_ALIASES.find(([re]) => re.test(text))?.[1];
  if (country) filters.country = country;

  const lowerText = text.toLowerCase();
  const city = CITY_NAMES.find((c) => new RegExp(`\\b${c.replace(/\s+/g, "\\s+")}\\b`, "i").test(lowerText));
  if (city) {
    filters.city = city.replace(/\b\w/g, (c) => c.toUpperCase());
    if (city === "new york city") filters.city = "New York";
    if (city === "bangalore") filters.city = "Bengaluru";
  }
  const state = STATE_NAMES.find((s) => new RegExp(`\\b${s.replace(/\s+/g, "\\s+")}\\b`, "i").test(lowerText));
  if (state) filters.state = state.replace(/\b\w/g, (c) => c.toUpperCase());

  const industry = INDUSTRY_ALIASES.find(([re]) => re.test(text))?.[1];
  if (industry) filters.industry = industry;

  const titles: string[] = [];
  for (const [re, label] of TITLE_ALIASES) {
    if (re.test(text) && !titles.includes(label)) titles.push(label);
  }

  const employeeMatch = text.match(/\b(\d[\d,]*)\s*(?:-|–|—|to)\s*(\d[\d,]*)\s*(?:employees?|people|staff|workers?|seats?)?\b/i);
  let employeeRange: { min: number; max: number } | null = null;
  if (employeeMatch) {
    const min = Number(employeeMatch[1].replace(/,/g, ""));
    const max = Number(employeeMatch[2].replace(/,/g, ""));
    if (Number.isFinite(min) && Number.isFinite(max) && min <= max) {
      employeeRange = { min, max };
      unsupported.push("Employee count range: the current prospect index stores company size as text and cannot filter by a numeric range.");
    }
  }

  const technologies = TECH_WORDS.filter((t) => new RegExp(`\\b${t.replace(/\s+/g, "\\s+")}\\b`, "i").test(text));
  if (technologies.length > 0) {
    const prettyTech = technologies.map((t) => t.replace(/\b\w/g, (c) => c.toUpperCase()));
    unsupported.push(`Technology stack (${prettyTech.join(", ")}): no technology data or filter is available in the current V-Base index.`);
  }

  if (/\b(revenue|arr|turnover|valuation|funding)\b/i.test(text) && /\$|\d/.test(text)) {
    unsupported.push("Revenue or funding range: no reliable revenue data is stored in the current V-Base index.");
  }

  if (/\b(hiring|job openings?|vacancies|recruiting)\b/i.test(text)) {
    unsupported.push("Hiring activity: no hiring signal source is connected.");
  }

  if (/\b(with|having|has|get|find|include).{0,25}\b(e-?mail|emails)\b/i.test(text) || /\bemail available\b/i.test(text)) filters.hasEmail = true;
  if (/\b(with|having|has|get|find|include).{0,25}\b(phone|mobile|telephone)\b/i.test(text) || /\bphone available\b/i.test(text)) filters.hasPhone = true;
  if (/\blinkedin\b/i.test(text) && /\b(with|having|has|get|find|include)\b/i.test(text)) filters.hasLinkedIn = true;

  const tokensAny = Array.from(new Set(titles.map(tokenFromTitle).filter(Boolean))).slice(0, 8);

  const parts: string[] = [];
  if (filters.industry) parts.push(`industry ${filters.industry}`);
  if (filters.country) parts.push(`country ${filters.country}`);
  if (filters.state && !filters.city) parts.push(`state ${filters.state}`);
  if (filters.city) parts.push(`city ${filters.city}`);
  if (filters.company) parts.push(`company ${filters.company}`);
  if (titles.length) parts.push(`roles ${titles.join(", ")}`);
  if (employeeRange) parts.push(`employees ${employeeRange.min}-${employeeRange.max} (not filterable)`);
  if (filters.hasEmail) parts.push("has email");
  if (filters.hasPhone) parts.push("has phone");
  if (filters.hasLinkedIn) parts.push("has LinkedIn");
  if (!parts.length) notes.push("Add an industry, country, city or role to make the search narrower.");
  notes.push("Parsed with rule-based text matching. No external AI model is configured.");

  return {
    engine: "rule_based",
    filters,
    titles,
    tokensAny,
    employeeRange,
    technologies,
    unsupported,
    notes,
    summary: parts.length ? `Structured filters: ${parts.join("; ")}.` : "No structured filters detected yet.",
  };
}

// Builds the query string for the existing masked prospect search.
export function parsedBuyerToQuery(parsed: ParsedBuyerQuery): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(parsed.filters)) {
    if (value === undefined || value === "" || value === false) continue;
    qs.set(key, String(value));
  }
  if (parsed.tokensAny.length) qs.set("tokensAny", parsed.tokensAny.join(","));
  return qs.toString();
}
