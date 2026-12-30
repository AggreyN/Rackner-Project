// In-browser mock backend for Rackner FDI — the frontend twin of the
// FastAPI backend Aggrey is building. When NEXT_PUBLIC_API_URL is unset,
// lib/api.ts routes here so the full UI works with zero backend running.
//
// The seeded data mirrors the approved FDI mockup: four SAM.gov-style
// opportunities, a full analysis for the DISA SOC recompete, spend history
// shaped like USAspending.gov output, and a discovered contact with the
// Procurement Integrity flag. Every verbatim quote below is an exact
// substring of its source section, so quote verification and click-to-cite
// highlighting behave exactly like production.

import type {
  Analysis,
  ChatAnswer,
  ChatMessage,
  ContactResult,
  LifecycleProfile,
  OpportunitySummary,
  Profile,
  SearchFilters,
  SourceDocument,
  SpendSummary,
  UploadedDocument,
} from "./types";

const LATENCY_MS = 350; // simulate network + LLM
const delay = <T,>(v: T, ms = LATENCY_MS): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(v), ms));

// ---------- auth ----------

export async function login(email: string, password: string): Promise<{ access_token: string }> {
  const normalized = email.trim().toLowerCase();
  if (!normalized.endsWith("@rackner.com")) {
    throw new Error("Use your rackner.com work email for the demo.");
  }
  if (!password) throw new Error("Password required.");
  return delay({ access_token: `mock-jwt-${btoa(normalized)}` }, 500);
}

// ---------- profile / lifecycle plan ----------

let lifecycle: LifecycleProfile | null = {
  filename: "Rackner-Opportunity-Lifecycle-Plan.pdf",
  uploaded_at: "2026-07-20T14:05:00Z",
  capabilities: [
    "Cybersecurity & SOC operations",
    "DevSecOps & platform engineering",
    "Cloud migration (AWS GovCloud)",
    "Zero-trust architecture",
    "RMF / ATO support",
  ],
  naics_codes: ["541519", "541512", "541511"],
  target_agencies: ["DoD", "DISA", "Air Force", "DARPA"],
  set_asides: ["HUBZone", "Small Business"],
};

export async function getProfile(email: string): Promise<Profile> {
  const name = email.split("@")[0] || "user";
  return delay({
    user: {
      email,
      org: "rackner.com",
      initials: name.slice(0, 1).toUpperCase() || "R",
      username: name.charAt(0).toUpperCase() + name.slice(1),
    },
    lifecycle,
  });
}

export async function deleteLifecyclePlan(): Promise<void> {
  lifecycle = null;
  return delay(undefined);
}

export async function uploadLifecyclePlan(file: File): Promise<LifecycleProfile> {
  // The real backend parses the PDF into a fit profile; the mock pretends.
  lifecycle = {
    filename: file.name,
    uploaded_at: new Date().toISOString(),
    capabilities: [
      "Cybersecurity & SOC operations",
      "DevSecOps & platform engineering",
      "Cloud migration (AWS GovCloud)",
      "Zero-trust architecture",
      "RMF / ATO support",
    ],
    naics_codes: ["541519", "541512", "541511"],
    target_agencies: ["DoD", "DISA", "Air Force", "DARPA"],
    set_asides: ["HUBZone", "Small Business"],
  };
  return delay(lifecycle, 900);
}

// ---------- opportunities ----------

// Mock dates are offsets from today, so deadlines never lapse and recompetes
// never drift across the capture window.
function daysFromNow(days: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d;
}

/** The deadline as an ISO date plus the count the backend derives from it. */
function closesIn(days: number) {
  return { close_date: daysFromNow(days).toLocaleDateString("en-CA"), days_to_close: days };
}

function expiresIn(months: number) {
  return {
    expiry_date: daysFromNow(Math.round(months * 30.44)).toLocaleDateString("en-CA"),
    months_to_expiry: months,
  };
}

/** "30 August 2026": how the mock documents write the same deadline. */
function longDate(days: number): string {
  return daysFromNow(days).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** Standalone award: not a task order under a contract vehicle. */
const NO_VEHICLE = { vehicle_piid: null, vehicle_name: null } as const;

/** Solicitations carry no expiry — these fields are recompete-only. */
const NO_EXPIRY = {
  expiry_date: null,
  months_to_expiry: null,
  current_award_value: null,
  ...NO_VEHICLE,
} as const;

const OPPORTUNITIES: OpportunitySummary[] = [
  {
    ...NO_EXPIRY,
    id: "navy-pcte-0118",
    source_url: "https://sam.gov/opp/navy-pcte-0118/view",
    title: "Navy PCTE Cyber Training Environment Support",
    agency: "Dept. of the Navy",
    office: "NAVWAR",
    solicitation_number: "N00178-26-R-0118",
    naics: "541519",
    set_aside: null,
    kind: "solicitation",
    description:
      "Full solicitation package (106 sections) — PCTE range operations, content development, and exercise support. Mirrors production-scale documents.",
    ...closesIn(28),
    est_value: "$10–15M / 5yr",
    incumbent: "RangeWorks Federal",
    fit_score: 74,
    fit_source: "analysis",
  },
  {
    ...NO_EXPIRY,
    id: "disa-soc-0042",
    source_url: "https://sam.gov/opp/disa-soc-0042/view",
    title: "Managed Cybersecurity & SOC Support Services",
    agency: "Dept. of Defense",
    office: "DISA",
    solicitation_number: "HC1084-26-R-0042",
    naics: "541519",
    set_aside: "HUBZone",
    kind: "solicitation",
    description:
      "Recompete for 24/7 SOC monitoring, incident response, and RMF support. HUBZone set-aside.",
    ...closesIn(21),
    est_value: "$8–12M / 5yr",
    incumbent: "SmallCyber LLC",
    fit_score: 82,
    fit_source: "estimate",
  },
  {
    ...NO_EXPIRY,
    id: "af-devsecops-0107",
    source_url: null,
    title: "Cloud Migration & DevSecOps Engineering",
    agency: "Dept. of the Air Force",
    office: "Platform One",
    solicitation_number: "FA8771-26-R-0107",
    naics: "541512",
    set_aside: null,
    kind: "solicitation",
    description: "DevSecOps pipeline modernization on a GovCloud environment. Full & open.",
    ...closesIn(12),
    est_value: "$4–6M",
    incumbent: null,
    fit_score: 64,
    fit_source: "estimate",
  },
  {
    ...NO_EXPIRY,
    id: "darpa-zt-baa-21",
    source_url: "https://sam.gov/opp/darpa-zt-baa-21/view",
    title: "Zero-Trust Architecture Advisory (BAA)",
    agency: "DARPA",
    office: "Broad Agency Announcement",
    solicitation_number: "HR001126S0021",
    naics: null,
    set_aside: null,
    kind: "baa",
    description: "Research BAA with three Areas of Interest — one closes in 9 days.",
    ...closesIn(9),
    est_value: "$2M / AOI",
    incumbent: null,
    fit_score: 75,
    fit_source: "estimate",
  },
  {
    ...NO_EXPIRY,
    id: "va-helpdesk-2201",
    source_url: null,
    title: "Enterprise IT Help Desk Consolidation",
    agency: "Dept. of Veterans Affairs",
    office: null,
    solicitation_number: "36C10B26R2201",
    naics: "541513",
    set_aside: null,
    kind: "solicitation",
    description:
      "Tier 1–3 help desk consolidation. Large-business full & open — outside our sweet spot.",
    ...closesIn(40),
    est_value: "$30M+",
    incumbent: "BigIntegrator Inc.",
    fit_score: 38,
    fit_source: "estimate",
  },

  // --- recompete radar: existing awards from USAspending, not yet solicited ---
  // These have no solicitation number because no RFP exists yet. That's the
  // point: catch them 12–18 months out, while the requirement can still be
  // shaped, instead of reacting to a posting the incumbent already influenced.
  {
    vehicle_piid: "47QTCB22D0001",
    vehicle_name: "Alliant 2",
    id: "army-soc-w15p7t",
    source_url: null,
    title: "Army Enterprise SOC Operations (expiring)",
    agency: "Dept. of the Army",
    office: "PEO EIS",
    solicitation_number: null,
    naics: "541519",
    set_aside: null,
    kind: "expiring_award",
    description:
      "Current SOC operations award is ending. Direct match to our SOC capability — recompete likely.",
    close_date: null,
    days_to_close: null,
    est_value: "$14M (current award)",
    incumbent: "Vantage Defense Systems",
    fit_score: 79,
    fit_source: "estimate",
    ...expiresIn(14),
    current_award_value: 14_200_000,
  },
  {
    ...NO_VEHICLE,
    id: "navy-cloud-n6600",
    source_url: null,
    title: "Navy Cloud Hosting & Migration Support (expiring)",
    agency: "Dept. of the Navy",
    office: "NAVWAR",
    solicitation_number: null,
    naics: "541512",
    set_aside: "Small Business",
    kind: "expiring_award",
    description:
      "GovCloud hosting and migration support award. Small-business set-aside on the current award.",
    close_date: null,
    days_to_close: null,
    est_value: "$9M (current award)",
    incumbent: "Tidewater Cloud Partners",
    fit_score: 71,
    fit_source: "estimate",
    ...expiresIn(16),
    current_award_value: 8_900_000,
  },
  {
    vehicle_piid: "HC102821D0004",
    vehicle_name: null,
    id: "disa-netops-hc1084",
    source_url: null,
    title: "DISA Network Operations Support (expiring)",
    agency: "Dept. of Defense",
    office: "DISA",
    solicitation_number: null,
    naics: "541519",
    set_aside: null,
    kind: "expiring_award",
    description:
      "Network operations and monitoring award. Same customer as our SOC pursuit — warm relationship.",
    close_date: null,
    days_to_close: null,
    est_value: "$6M (current award)",
    incumbent: "Northgate Technical",
    fit_score: 68,
    fit_source: "estimate",
    ...expiresIn(13),
    current_award_value: 6_400_000,
  },
  {
    ...NO_VEHICLE,
    id: "gsa-helpdesk-47qtca",
    source_url: null,
    title: "GSA Enterprise Service Desk (expiring)",
    agency: "General Services Administration",
    office: "FAS",
    solicitation_number: null,
    naics: "541513",
    set_aside: null,
    kind: "expiring_award",
    description:
      "Service desk award. Large-business scope, low capability overlap — tracked, not targeted.",
    close_date: null,
    days_to_close: null,
    est_value: "$22M (current award)",
    incumbent: "BigIntegrator Inc.",
    fit_score: 34,
    fit_source: "estimate",
    ...expiresIn(15),
    current_award_value: 21_800_000,
  },
  {
    ...NO_VEHICLE,
    id: "dhs-zerotrust-70rsat",
    source_url: null,
    title: "DHS Zero-Trust Implementation (expiring)",
    agency: "Dept. of Homeland Security",
    office: "CISA",
    solicitation_number: null,
    naics: "541512",
    set_aside: null,
    kind: "expiring_award",
    description:
      "Zero-trust rollout. Strong capability match but still too early to shape.",
    close_date: null,
    days_to_close: null,
    est_value: "$11M (current award)",
    incumbent: "Beacon Federal",
    fit_score: 77,
    fit_source: "estimate",
    ...expiresIn(22),
    current_award_value: 11_300_000,
  },
  {
    ...NO_VEHICLE,
    id: "af-cyberrange-fa8773",
    source_url: null,
    title: "Air Force Cyber Range Sustainment (expiring)",
    agency: "Dept. of the Air Force",
    office: "AFLCMC",
    solicitation_number: null,
    naics: "541519",
    set_aside: null,
    kind: "expiring_award",
    description:
      "Cyber range sustainment. Good fit, but the shaping window has effectively closed.",
    close_date: null,
    days_to_close: null,
    est_value: "$5M (current award)",
    incumbent: "Redhorse Cyber",
    fit_score: 72,
    fit_source: "estimate",
    ...expiresIn(8),
    current_award_value: 4_700_000,
  },
];

/** Mirrors what the backend does in SQL. Kept in one place so the mock and
 *  the real API can't drift on filter semantics. */
function applyFilters(
  list: OpportunitySummary[],
  filters: SearchFilters = {}
): OpportunitySummary[] {
  let out = list;

  if (filters.kinds?.length) {
    out = out.filter((o) => filters.kinds!.includes(o.kind));
  }

  if (filters.expiring_from !== undefined || filters.expiring_to !== undefined) {
    const lo = filters.expiring_from ?? Number.NEGATIVE_INFINITY;
    const hi = filters.expiring_to ?? Number.POSITIVE_INFINITY;
    // Anything without an expiry date is not a recompete — exclude it rather
    // than silently treating a missing date as "in range".
    out = out.filter(
      (o) => o.months_to_expiry !== null && o.months_to_expiry >= lo && o.months_to_expiry <= hi
    );
  }

  return out;
}

function matchesQuery(o: OpportunitySummary, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const hay =
    `${o.title} ${o.agency} ${o.office ?? ""} ${o.naics ?? ""} ${o.set_aside ?? ""} ${o.incumbent ?? ""} ${o.description}`.toLowerCase();
  return terms.some((t) => hay.includes(t));
}

/** Expiring awards sort by soonest-expiring; everything else by fit. */
function sortForDisplay(list: OpportunitySummary[]): OpportunitySummary[] {
  return [...list].sort((a, b) => {
    if (a.months_to_expiry !== null && b.months_to_expiry !== null) {
      return a.months_to_expiry - b.months_to_expiry;
    }
    return (b.fit_score ?? 0) - (a.fit_score ?? 0);
  });
}

export async function searchOpportunities(
  query: string,
  filters: SearchFilters = {}
): Promise<OpportunitySummary[]> {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 2);

  const scoped = applyFilters(OPPORTUNITIES, filters);
  const hits = scoped.filter((o) => matchesQuery(o, terms));

  // A filter that legitimately matches nothing must return nothing — falling
  // back to "everything" here would quietly lie about the window.
  const out = sortForDisplay(terms.length === 0 ? scoped : hits);
  // No lifecycle plan on file → search is NEUTRAL: there is nothing to score
  // against, so showing a number would be an invented ranking.
  return delay(lifecycle ? out : out.map((o) => ({ ...o, fit_score: null })), 600);
}

export async function getSuggested(filters: SearchFilters = {}): Promise<OpportunitySummary[]> {
  const ranked = sortForDisplay(applyFilters(OPPORTUNITIES, filters));
  // No plan on file → nothing to score against.
  return delay(lifecycle ? ranked : ranked.map((o) => ({ ...o, fit_score: null, fit_source: null })));
}

export async function getOpportunity(id: string): Promise<OpportunitySummary> {
  const found = OPPORTUNITIES.find((o) => o.id === id);
  if (!found) throw Object.assign(new Error(`404: opportunity ${id} not found`), { status: 404 });
  return delay(found, 200);
}

// ---------- analyses ----------

const ANALYSES: Record<string, Analysis> = {
  "disa-soc-0042": {
    opportunity_id: "disa-soc-0042",
    score: 82,
    band: "pursue",
    verdict: "Strong fit — recommend pursue",
    factors: [
      {
        key: "mission",
        label: "Strategic / mission alignment",
        weight: 0.15,
        score: 4.4,
        rationale: "DISA cyber operations is a named target market in the lifecycle plan.",
        citation: { section: "§C.1", page: 4 },
      },
      {
        key: "technical",
        label: "Technical & domain capability",
        weight: 0.2,
        score: 4.8,
        rationale: "24/7 SOC, incident response, and RMF support map to core capabilities.",
        citation: { section: "§C.3.1", page: 6 },
      },
      {
        key: "past_perf",
        label: "Past-performance relevance",
        weight: 0.15,
        score: 4.0,
        rationale: "Two comparable DoD SOC engagements within the last three years.",
        citation: { section: "§M.2", page: 18 },
      },
      {
        key: "vehicle",
        label: "Contract-vehicle access",
        weight: 0.1,
        score: 4.0,
        rationale: "Open solicitation via SAM.gov — no restricted vehicle required.",
        citation: { section: "§L.2", page: 14 },
      },
      {
        key: "set_aside",
        label: "Set-aside eligibility",
        weight: 0.1,
        score: 5.0,
        rationale: "HUBZone set-aside; Rackner is HUBZone-certified per the lifecycle plan.",
        citation: { section: "§K.1", page: 12 },
      },
      {
        key: "incumbent",
        label: "Incumbent advantage (inverse)",
        weight: 0.1,
        score: 2.8,
        rationale: "SmallCyber LLC holds the expiring contract with growing spend.",
        citation: null,
      },
      {
        key: "pricing",
        label: "Pricing / size fit",
        weight: 0.1,
        score: 4.2,
        rationale: "$8–12M over 5 years sits inside the plan's target award band.",
        citation: null,
      },
      {
        key: "time",
        label: "Time to respond / shape",
        weight: 0.1,
        score: 3.0,
        rationale: "21 days to closing is workable but leaves no slack for teaming.",
        citation: { section: "§L.2", page: 14 },
      },
    ],
    obligations: [
      {
        id: 1,
        text: "Submit proposal via SAM.gov portal",
        obligation_type: "submission",
        time_bucket: "immediate",
        deadline_label: "Immediate · 21 days",
        verbatim_quote:
          `Offers are due no later than 2:00 PM ET on ${longDate(21)} through the SAM.gov submission portal.`,
        citation: { section: "§L.2", page: 14 },
        verified: true,
      },
      {
        id: 2,
        text: "Maintain 24/7 SOC coverage w/ 15-min incident response",
        obligation_type: "performance",
        time_bucket: "ongoing",
        deadline_label: "Ongoing",
        verbatim_quote:
          "The Contractor shall provide continuous 24x7x365 monitoring and respond to Severity-1 incidents within 15 minutes.",
        citation: { section: "§C.3.1", page: 6 },
        verified: true,
      },
      {
        id: 3,
        text: "Hold DoD IL5 authorization & CMMC Level 2",
        obligation_type: "certification",
        time_bucket: "at_award",
        deadline_label: "At award",
        verbatim_quote:
          "Offeror must possess or obtain CMMC Level 2 certification prior to contract award.",
        citation: { section: "§M.4", page: 19 },
        verified: true,
      },
      {
        id: 4,
        text: "Submit monthly performance & compliance report",
        obligation_type: "reporting",
        time_bucket: "quarterly",
        deadline_label: "Monthly · CDRL A001",
        verbatim_quote:
          "A monthly status report shall be delivered by the 5th business day of each month (CDRL A001).",
        citation: { section: "§F.2", page: 11 },
        verified: true,
      },
    ],
  },
  "af-devsecops-0107": {
    opportunity_id: "af-devsecops-0107",
    score: 64,
    band: "conditional",
    verdict: "Conditional — full & open with a tight window",
    factors: [
      {
        key: "mission",
        label: "Strategic / mission alignment",
        weight: 0.15,
        score: 4.0,
        rationale: "Platform One is a named target; DevSecOps is a plan priority.",
        citation: { section: "§C.2", page: 3 },
      },
      {
        key: "technical",
        label: "Technical & domain capability",
        weight: 0.2,
        score: 4.2,
        rationale: "GovCloud pipeline modernization matches the cloud-migration capability.",
        citation: { section: "§C.4", page: 5 },
      },
      {
        key: "past_perf",
        label: "Past-performance relevance",
        weight: 0.15,
        score: 3.2,
        rationale: "One comparable pipeline effort; no Platform One past performance.",
        citation: null,
      },
      {
        key: "vehicle",
        label: "Contract-vehicle access",
        weight: 0.1,
        score: 4.0,
        rationale: "Open solicitation; no vehicle barrier.",
        citation: null,
      },
      {
        key: "set_aside",
        label: "Set-aside eligibility",
        weight: 0.1,
        score: 3.0,
        rationale: "Full & open — no set-aside leverage for Rackner.",
        citation: { section: "§K.2", page: 9 },
      },
      {
        key: "incumbent",
        label: "Incumbent advantage (inverse)",
        weight: 0.1,
        score: 4.5,
        rationale: "New requirement, no incumbent — level playing field.",
        citation: null,
      },
      {
        key: "pricing",
        label: "Pricing / size fit",
        weight: 0.1,
        score: 3.8,
        rationale: "$4–6M is inside the target band, at the smaller end.",
        citation: null,
      },
      {
        key: "time",
        label: "Time to respond / shape",
        weight: 0.1,
        score: 2.0,
        rationale: "12 days to closing is aggressive for a full technical volume.",
        citation: { section: "§L.1", page: 8 },
      },
    ],
    obligations: [
      {
        id: 1,
        text: "Submit technical volume within 12 days",
        obligation_type: "submission",
        time_bucket: "immediate",
        deadline_label: "Immediate · 12 days",
        verbatim_quote:
          `Proposals shall be submitted electronically no later than 5:00 PM CT on ${longDate(12)}.`,
        citation: { section: "§L.1", page: 8 },
        verified: true,
      },
      {
        id: 2,
        text: "Deliver CI/CD pipeline IOC within 90 days of award",
        obligation_type: "performance",
        time_bucket: "30_days",
        deadline_label: "90 days after award",
        verbatim_quote:
          "The Contractor shall achieve initial operating capability of the modernized pipeline within 90 days of award.",
        citation: { section: "§C.4", page: 5 },
        verified: true,
      },
      {
        id: 3,
        text: "Staff must hold IAT Level II certifications",
        obligation_type: "certification",
        time_bucket: "at_award",
        deadline_label: "At award",
        verbatim_quote:
          "All personnel with privileged access shall possess IAT Level II certification at time of performance.",
        citation: { section: "§H.3", page: 7 },
        verified: false,
      },
    ],
  },
  "darpa-zt-baa-21": {
    opportunity_id: "darpa-zt-baa-21",
    score: 75,
    band: "pursue",
    verdict: "Pursue AOI-2 — short window, strong research fit",
    factors: [
      {
        key: "mission",
        label: "Strategic / mission alignment",
        weight: 0.15,
        score: 4.2,
        rationale: "Zero-trust research aligns with the plan's architecture capability.",
        citation: { section: "AOI-2", page: 3 },
      },
      {
        key: "technical",
        label: "Technical & domain capability",
        weight: 0.2,
        score: 4.4,
        rationale: "Zero-trust advisory is a named lifecycle capability.",
        citation: { section: "AOI-2", page: 3 },
      },
      {
        key: "past_perf",
        label: "Past-performance relevance",
        weight: 0.15,
        score: 3.5,
        rationale: "Research-style past performance is lighter than delivery work.",
        citation: null,
      },
      {
        key: "vehicle",
        label: "Contract-vehicle access",
        weight: 0.1,
        score: 4.0,
        rationale: "BAA is open to all responsible sources.",
        citation: { section: "§1.1", page: 1 },
      },
      {
        key: "set_aside",
        label: "Set-aside eligibility",
        weight: 0.1,
        score: 3.0,
        rationale: "No set-aside — evaluated on technical merit.",
        citation: null,
      },
      {
        key: "incumbent",
        label: "Incumbent advantage (inverse)",
        weight: 0.1,
        score: 4.5,
        rationale: "No incumbent for new research areas.",
        citation: null,
      },
      {
        key: "pricing",
        label: "Pricing / size fit",
        weight: 0.1,
        score: 3.5,
        rationale: "$2M per AOI is below the plan's target band but strategic.",
        citation: null,
      },
      {
        key: "time",
        label: "Time to respond / shape",
        weight: 0.1,
        score: 2.2,
        rationale: "AOI-2 abstract due in 9 days — very tight.",
        citation: { section: "AOI-2", page: 3 },
      },
    ],
    obligations: [
      {
        id: 1,
        text: "Submit AOI-2 abstract within 9 days",
        obligation_type: "submission",
        time_bucket: "immediate",
        deadline_label: "Immediate · 9 days",
        verbatim_quote: `Abstracts for Area of Interest 2 are due no later than ${longDate(9)}.`,
        citation: { section: "AOI-2", page: 3 },
        verified: true,
      },
      {
        id: 2,
        text: "Full proposals by invitation only after abstract review",
        obligation_type: "submission",
        time_bucket: "30_days",
        deadline_label: "After abstract review",
        verbatim_quote:
          "Full proposals will be accepted by invitation following abstract evaluation.",
        citation: { section: "§4.2", page: 6 },
        verified: true,
      },
    ],
  },
  "va-helpdesk-2201": {
    opportunity_id: "va-helpdesk-2201",
    score: 38,
    band: "no_bid",
    verdict: "Likely no-bid — outside the plan's sweet spot",
    factors: [
      {
        key: "mission",
        label: "Strategic / mission alignment",
        weight: 0.15,
        score: 2.0,
        rationale: "VA help desk work is not a lifecycle target market.",
        citation: null,
      },
      {
        key: "technical",
        label: "Technical & domain capability",
        weight: 0.2,
        score: 2.5,
        rationale: "Tier 1–3 help desk is adjacent to, not core to, plan capabilities.",
        citation: { section: "§C.2", page: 4 },
      },
      {
        key: "past_perf",
        label: "Past-performance relevance",
        weight: 0.15,
        score: 1.8,
        rationale: "No comparable help-desk consolidation past performance.",
        citation: null,
      },
      {
        key: "vehicle",
        label: "Contract-vehicle access",
        weight: 0.1,
        score: 4.0,
        rationale: "Open solicitation; no vehicle barrier.",
        citation: null,
      },
      {
        key: "set_aside",
        label: "Set-aside eligibility",
        weight: 0.1,
        score: 2.0,
        rationale: "Full & open, sized for large integrators.",
        citation: { section: "§K.1", page: 10 },
      },
      {
        key: "incumbent",
        label: "Incumbent advantage (inverse)",
        weight: 0.1,
        score: 1.5,
        rationale: "BigIntegrator Inc. is deeply entrenched with a growing footprint.",
        citation: null,
      },
      {
        key: "pricing",
        label: "Pricing / size fit",
        weight: 0.1,
        score: 1.5,
        rationale: "$30M+ exceeds the plan's target award band.",
        citation: null,
      },
      {
        key: "time",
        label: "Time to respond / shape",
        weight: 0.1,
        score: 4.0,
        rationale: "40 days is comfortable — but the fit isn't there.",
        citation: { section: "§L.3", page: 22 },
      },
    ],
    obligations: [
      {
        id: 1,
        text: "Submit proposal within 40 days",
        obligation_type: "submission",
        time_bucket: "30_days",
        deadline_label: "40 days",
        verbatim_quote: `Proposals are due no later than 4:00 PM ET on ${longDate(40)}.`,
        citation: { section: "§L.3", page: 22 },
        verified: true,
      },
      {
        id: 2,
        text: "Operate consolidated service desk across all VISNs",
        obligation_type: "performance",
        time_bucket: "ongoing",
        deadline_label: "Ongoing",
        verbatim_quote:
          "The Contractor shall operate a consolidated Tier 1 through Tier 3 service desk supporting all Veterans Integrated Service Networks.",
        citation: { section: "§C.1", page: 3 },
        verified: true,
      },
    ],
  },
};

/** An expiring award has no RFP yet, so there is nothing to cite and no
 *  obligations to extract. Fit is still scorable from the award's scope and
 *  the USAspending record — that's the whole point of looking this early.
 *  Factors carry null citations, which the UI renders without a link. */
function recompeteAnalysis(opp: OpportunitySummary): Analysis {
  const band = opp.fit_score! >= 70 ? "pursue" : opp.fit_score! >= 50 ? "conditional" : "no_bid";
  const months = opp.months_to_expiry ?? 0;
  const inWindow = months >= 12 && months <= 18;

  const f = (key: string, label: string, weight: number, score: number, rationale: string) => ({
    key,
    label,
    weight,
    score,
    rationale,
    citation: null,
  });

  return {
    opportunity_id: opp.id,
    score: opp.fit_score!,
    band,
    verdict: inWindow
      ? `In the capture window — ${months} months to expiry`
      : months < 12
        ? `Expires in ${months} months — likely too late to shape`
        : `Expires in ${months} months — track, revisit at 18 months`,
    factors: [
      f("mission", "Strategic / mission alignment", 0.15, opp.fit_score! >= 70 ? 4.3 : 2.4,
        `${opp.agency} is ${opp.fit_score! >= 70 ? "a named target market" : "outside the plan's target markets"}.`),
      f("technical", "Technical & domain capability", 0.2, opp.fit_score! >= 70 ? 4.5 : 2.6,
        "Scored from the current award's scope description on USAspending."),
      f("past_perf", "Past-performance relevance", 0.15, 3.6,
        "Comparable work in the lifecycle plan's past-performance section."),
      f("vehicle", "Contract-vehicle access", 0.1, 3.5,
        "Vehicle for the recompete is not yet announced."),
      f("set_aside", "Set-aside eligibility", 0.1, opp.set_aside ? 4.5 : 3.0,
        opp.set_aside
          ? `Current award is a ${opp.set_aside} set-aside — likely to carry forward.`
          : "Current award is unrestricted; set-aside status may change at recompete."),
      f("incumbent", "Incumbent advantage (inverse)", 0.1, 2.5,
        `${opp.incumbent ?? "The incumbent"} holds the expiring award — expect them to defend it.`),
      f("pricing", "Pricing / size fit", 0.1, 3.8,
        `Current award value ${opp.est_value ?? "unknown"} against the plan's target band.`),
      f("time", "Time to shape", 0.1, inWindow ? 4.6 : months < 12 ? 1.8 : 3.2,
        inWindow
          ? "Inside the 12–18 month window — time to meet the CO and shape requirements."
          : months < 12
            ? "Under 12 months; the requirement is probably already shaped."
            : "Over 18 months out; revisit once it enters the window."),
    ],
    obligations: [], // no solicitation posted yet — nothing to extract or cite
  };
}

export async function getAnalysis(id: string): Promise<Analysis> {
  const a = ANALYSES[id];
  if (a) return delay(withUploads(a), 1100); // the LLM "reads" the document
  const opp = OPPORTUNITIES.find((o) => o.id === id);
  if (opp?.kind === "expiring_award") return delay(withUploads(recompeteAnalysis(opp)), 900);
  throw new Error(`404: no analysis for ${id}`);
}

// ---------- source documents ----------

const DOCUMENTS: Record<string, SourceDocument> = {
  "disa-soc-0042": {
    opportunity_id: "disa-soc-0042",
    label: "Source solicitation · HC1084-26-R-0042",
    sections: [
      {
        ref: "C.3.1",
        heading: "SECTION C — DESCRIPTION / SPECIFICATIONS",
        page: 6,
        text: "C.3.1 Security Operations. The Contractor shall provide continuous 24x7x365 monitoring and respond to Severity-1 incidents within 15 minutes. The Contractor shall staff a Security Operations Center meeting DoD IL5 standards and maintain RMF documentation for all monitored enclaves.",
      },
      {
        ref: "F.2",
        heading: "SECTION F — DELIVERIES",
        page: 11,
        text: "F.2 Reporting. A monthly status report shall be delivered by the 5th business day of each month (CDRL A001). Reports shall include incident metrics, SLA compliance, and staffing status for the reporting period.",
      },
      {
        ref: "K.1",
        heading: "SECTION K — REPRESENTATIONS",
        page: 12,
        text: "K.1 Set-Aside. This procurement is a HUBZone set-aside. Offerors must be certified HUBZone small business concerns at the time of offer.",
      },
      {
        ref: "L.2",
        heading: "SECTION L — INSTRUCTIONS",
        page: 14,
        text: `L.2 Submission. Offers are due no later than 2:00 PM ET on ${longDate(21)} through the SAM.gov submission portal. Late offers will not be considered.`,
      },
      {
        ref: "M.4",
        heading: "SECTION M — EVALUATION",
        page: 19,
        text: "M.4 Certifications. Offeror must possess or obtain CMMC Level 2 certification prior to contract award. Failure to certify renders the offer ineligible for award.",
      },
    ],
  },
  "af-devsecops-0107": {
    opportunity_id: "af-devsecops-0107",
    label: "Source solicitation · FA8771-26-R-0107",
    sections: [
      {
        ref: "C.4",
        heading: "SECTION C — STATEMENT OF WORK",
        page: 5,
        text: "C.4 Pipeline Modernization. The Contractor shall achieve initial operating capability of the modernized pipeline within 90 days of award. All pipeline stages shall execute within the designated GovCloud environment.",
      },
      {
        ref: "H.3",
        heading: "SECTION H — SPECIAL REQUIREMENTS",
        page: 7,
        text: "H.3 Personnel. Contractor personnel supporting privileged functions shall meet DoD 8570 baseline requirements for their assigned roles.",
      },
      {
        ref: "L.1",
        heading: "SECTION L — INSTRUCTIONS",
        page: 8,
        text: `L.1 Submission. Proposals shall be submitted electronically no later than 5:00 PM CT on ${longDate(12)}. Volumes exceeding the page limits will not be evaluated.`,
      },
    ],
  },
  "darpa-zt-baa-21": {
    opportunity_id: "darpa-zt-baa-21",
    label: "Source BAA · HR001126S0021",
    // Quota stopped two of three attachments: the case uploads exist for.
    attachments_ingested: 1,
    attachments_accounted: 1,
    attachments_expected: 3,
    sections: [
      {
        ref: "1.1",
        heading: "PART 1 — OVERVIEW",
        page: 1,
        text: "1.1 Scope. This Broad Agency Announcement seeks revolutionary research in zero-trust architectures. Awards may take the form of procurement contracts, grants, or other transactions.",
      },
      {
        ref: "AOI-2",
        heading: "AREA OF INTEREST 2 — ZERO-TRUST ADVISORY",
        page: 3,
        text: `AOI-2. Abstracts for Area of Interest 2 are due no later than ${longDate(9)}. Proposers should describe novel approaches to continuous verification in contested environments.`,
      },
      {
        ref: "4.2",
        heading: "PART 4 — APPLICATION PROCESS",
        page: 6,
        text: "4.2 Full Proposals. Full proposals will be accepted by invitation following abstract evaluation. Invited proposers will have 30 calendar days to submit.",
      },
    ],
  },
  "va-helpdesk-2201": {
    opportunity_id: "va-helpdesk-2201",
    label: "Source solicitation · 36C10B26R2201",
    // One of two attachments is a scan with no readable text.
    attachments_ingested: 1,
    attachments_accounted: 2,
    attachments_expected: 2,
    sections: [
      {
        ref: "C.1",
        heading: "SECTION C — PERFORMANCE WORK STATEMENT",
        page: 3,
        text: "C.1 Scope. The Contractor shall operate a consolidated Tier 1 through Tier 3 service desk supporting all Veterans Integrated Service Networks. Service levels are defined in Attachment 2.",
      },
      {
        ref: "L.3",
        heading: "SECTION L — INSTRUCTIONS",
        page: 22,
        text: `L.3 Submission. Proposals are due no later than 4:00 PM ET on ${longDate(40)}. Submit via the VA acquisition portal only.`,
      },
    ],
  },
};

// ---------- production-scale package (the PCTE stand-in) ----------
//
// The live backend now serves entire solicitation packages — the real Navy
// PCTE one is 106 sections / ~208K characters. This generated fixture
// matches that scale so big-document rendering (TOC, collapsed sections,
// scroll) is exercised by tests and demos without the real backend.

const PCTE_QUOTES = {
  submit:
    `Offers shall be submitted electronically via the SAM.gov portal no later than 12:00 PM ET on ${longDate(28)}.`,
  range:
    "The Contractor shall operate and maintain the Persistent Cyber Training Environment ranges at 99.5 percent availability measured monthly.",
  cmmc: "Offerors shall hold CMMC Level 2 certification at the time of proposal submission.",
} as const;

function buildPcteDocument(): SourceDocument {
  // Mirrors app/services/ingest.py::split_sections output: heading-to-heading
  // verbatim slices, so sizes are UNEVEN and unbounded. Ref formats match the
  // backend's _HEADING_RE groups — section letters, dotted paragraphs, FAR/
  // DFARS clause ids (with "#2" dedupe suffixes), "0" for the preamble, and
  // "pN" page fallbacks. Byte-stable: no randomness, so quotes stay exact.
  const prose = (topic: string, reps: number): string =>
    `The Contractor shall provide all personnel, equipment, tools, materials, ` +
    `supervision, and other items and non-personal services necessary to perform ` +
    `${topic} except as specified as Government-furnished. Performance shall meet ` +
    `or exceed the Performance Requirements Summary. `.repeat(reps);

  const sections: SourceDocument["sections"] = [];
  const add = (ref: string, heading: string, page: number, text: string) =>
    sections.push({ ref, heading, page, text });

  add("0", "Preamble", 1, prose("the preamble administrative matter", 2));
  add("A", "SOLICITATION / CONTRACT FORM", 2, prose("contract form administration", 3));
  add("B", "SUPPLIES OR SERVICES AND PRICES", 3, prose("CLIN pricing structure", 40));

  // A deliberately enormous PWS section — the shape a few-heading package
  // produces, and the case a count-only threshold would miss.
  add("C", "DESCRIPTION / SPECIFICATIONS / WORK STATEMENT", 5, prose("the full performance work statement", 300));
  add(
    "C.3.4",
    "C.3.4 — RANGE OPERATIONS & AVAILABILITY",
    12,
    `C.3.4 Range Operations. ${PCTE_QUOTES.range} Scheduled maintenance windows shall be ` +
      `coordinated no fewer than 14 days in advance and documented in the range operations log.`
  );

  // Many small dotted paragraphs — the other real shape.
  for (let i = 1; i <= 55; i++) {
    add(`C.4.${i}`, `C.4.${i} — PWS Task Area ${i}`, 13 + Math.floor(i / 3), prose(`task area ${i} support`, 3 + (i % 7)));
  }

  // Repeated clause ids: the backend dedupes to "52.212-4 #2", "#3".
  add("52.212-4", "Contract Terms and Conditions — Commercial Items", 60, prose("commercial item terms", 12));
  add("52.212-4 #2", "Contract Terms and Conditions — Alternate I", 61, prose("alternate I terms", 8));
  add("52.212-4 #3", "Contract Terms and Conditions — Fill-ins", 62, prose("clause fill-ins", 4));
  add("252.204-7012", "Safeguarding Covered Defense Information", 63, prose("safeguarding requirements", 30));

  // CDRLs.
  for (let i = 1; i <= 35; i++) {
    add(`F.3.${i}`, `F.3.${i} — CDRL A0${String(i).padStart(2, "0")}`, 70 + Math.floor(i / 4), prose(`data deliverable A0${String(i).padStart(2, "0")}`, 2 + (i % 4)));
  }

  add(
    "L.2",
    "L.2 — SUBMISSION INSTRUCTIONS",
    88,
    `L.2 Submission. ${PCTE_QUOTES.submit} Late offers will not be considered. Volumes exceeding stated page limits will not be evaluated.`
  );
  add(
    "M.6",
    "M.6 — CERTIFICATION REQUIREMENTS",
    96,
    `M.6 Certifications. ${PCTE_QUOTES.cmmc} Certification status will be verified in SPRS prior to award.`
  );

  // Page fallbacks: an unheaded attachment tail.
  for (let i = 1; i <= 6; i++) {
    add(`p${100 + i}`, "", 100 + i, prose(`attachment ${i} matter`, 5));
  }

  return {
    opportunity_id: "navy-pcte-0118",
    label: "Source solicitation · N00178-26-R-0118 (full package)",
    sections,
  };
}

/** The shape a count-only threshold would miss: few headings, huge slices. */
function buildFewHugeDocument(): SourceDocument {
  const filler = "The Contractor shall perform all requirements herein in accordance with the Statement of Work. ".repeat(600);
  return {
    opportunity_id: "af-devsecops-0107",
    label: "Source solicitation · FA8771-26-R-0107 (few-section package)",
    sections: [
      { ref: "C", heading: "DESCRIPTION / SPECIFICATIONS", page: 3, text: filler },
      {
        ref: "C.4",
        heading: "C.4 — PIPELINE MODERNIZATION",
        page: 5,
        text: "C.4 Pipeline Modernization. The Contractor shall achieve initial operating capability of the modernized pipeline within 90 days of award. " + filler,
      },
      { ref: "H.3", heading: "H.3 — SPECIAL REQUIREMENTS", page: 7, text: filler },
      {
        ref: "L.1",
        heading: "L.1 — INSTRUCTIONS",
        page: 8,
        text: `L.1 Submission. Proposals shall be submitted electronically no later than 5:00 PM CT on ${longDate(12)}. ` + filler,
      },
    ],
  };
}

DOCUMENTS["navy-pcte-0118"] = buildPcteDocument();
DOCUMENTS["af-devsecops-0107"] = buildFewHugeDocument();

export async function getSourceDocument(id: string): Promise<SourceDocument> {
  if (!DOCUMENTS[id] && !UPLOADS[id]?.length) {
    throw new Error(`404: no source document for ${id}`);
  }
  return delay(composeDocument(id), 400);
}

// ---------- documents uploaded to a notice ----------
//
// Same limit as importPdf: PDF bytes can't be parsed here, so each file
// becomes one made-up section, and the analysis cites it verbatim.

interface MockUpload extends UploadedDocument {
  bytes: string;
}

const UPLOADS: Record<string, MockUpload[]> = {};
let uploadCounter = 0;

const UPLOAD_QUOTE =
  "The Contractor shall deliver a quarterly compliance report within ten business days of quarter end.";

function composeDocument(id: string): SourceDocument {
  const uploads = UPLOADS[id] ?? [];
  const base = DOCUMENTS[id] ?? { opportunity_id: id, label: "Uploaded documents", sections: [] };
  return {
    ...base,
    sections: [
      ...base.sections,
      ...uploads.map((u) => ({
        ref: `U${u.id}`,
        heading: u.filename,
        page: 1,
        text: `Uploaded from ${u.filename}. ${UPLOAD_QUOTE}`,
      })),
    ],
    uploads: uploads.map(({ id, filename, uploaded_at, mine }) => ({
      id,
      filename,
      uploaded_at,
      mine,
    })),
  };
}

function withUploads(a: Analysis): Analysis {
  return {
    ...a,
    obligations: [
      ...a.obligations,
      ...(UPLOADS[a.opportunity_id] ?? []).map((u) => ({
        id: 1000 + u.id,
        text: `Deliver a quarterly compliance report (${u.filename})`,
        obligation_type: "reporting",
        time_bucket: "quarterly" as const,
        deadline_label: "Quarterly",
        verbatim_quote: UPLOAD_QUOTE,
        citation: { section: `§U${u.id}`, page: 1 },
        verified: true,
      })),
    ],
  };
}

export async function uploadDocuments(id: string, files: File[]): Promise<SourceDocument> {
  if (files.length === 0) throw new Error("Choose at least one PDF.");
  if (files.length > 8) throw new Error("Upload up to 8 PDFs at a time.");
  // Check every file before saving any: the real endpoint is all or nothing.
  for (const f of files) {
    if (!isPdf(f)) throw new Error(`${f.name} is not a PDF. No files were uploaded.`);
    if (f.size === 0) throw new Error(`${f.name} is empty. No files were uploaded.`);
    if (f.size > 50 * 1024 * 1024) {
      throw new Error(`${f.name} is over 50 MB. No files were uploaded.`);
    }
  }
  const contents = await Promise.all(files.map((f) => f.text()));
  const uploads = (UPLOADS[id] ??= []);
  files.forEach((f, i) => {
    if (uploads.some((u) => u.bytes === contents[i])) return; // same file again adds nothing
    uploads.push({
      id: ++uploadCounter,
      filename: f.name,
      uploaded_at: new Date().toISOString(),
      mine: true,
      bytes: contents[i],
    });
  });
  return delay(composeDocument(id), 800);
}

export async function deleteUploadedDocument(
  id: string,
  uploadId: number
): Promise<SourceDocument> {
  UPLOADS[id] = (UPLOADS[id] ?? []).filter((u) => u.id !== uploadId);
  return delay(composeDocument(id));
}

// ---------- spend history (USAspending.gov) ----------

const SPEND: Record<string, SpendSummary> = {
  "disa-soc-0042": {
    opportunity_id: "disa-soc-0042",
    years: [
      { fiscal_year: "FY22", amount: 1_600_000 },
      { fiscal_year: "FY23", amount: 2_100_000 },
      { fiscal_year: "FY24", amount: 2_700_000 },
      { fiscal_year: "FY25", amount: 3_300_000 },
    ],
    total_obligated: 9_700_000,
    incumbent: { name: "SmallCyber LLC", uei: "ABC123XYZ" },
    trend_pct: 24,
  },
  "af-devsecops-0107": {
    opportunity_id: "af-devsecops-0107",
    years: [],
    total_obligated: 0,
    incumbent: null,
    trend_pct: null,
  },
  "darpa-zt-baa-21": {
    opportunity_id: "darpa-zt-baa-21",
    years: [
      { fiscal_year: "FY24", amount: 1_200_000 },
      { fiscal_year: "FY25", amount: 1_900_000 },
    ],
    total_obligated: 3_100_000,
    incumbent: null,
    trend_pct: 58,
  },
  "va-helpdesk-2201": {
    opportunity_id: "va-helpdesk-2201",
    years: [
      { fiscal_year: "FY22", amount: 24_000_000 },
      { fiscal_year: "FY23", amount: 26_500_000 },
      { fiscal_year: "FY24", amount: 27_800_000 },
      { fiscal_year: "FY25", amount: 29_200_000 },
    ],
    total_obligated: 107_500_000,
    incumbent: { name: "BigIntegrator Inc.", uei: "QRS789TUV" },
    trend_pct: 7,
  },
};

/** For an expiring award the USAspending record IS the primary evidence —
 *  it's a real contract with real obligations to date. Derived from the
 *  current award value so the mock stays internally consistent. */
function recompeteSpend(opp: OpportunitySummary): SpendSummary {
  const total = opp.current_award_value ?? 0;
  const shares = [0.19, 0.23, 0.28, 0.3]; // ramping profile
  const years = ["FY22", "FY23", "FY24", "FY25"].map((fy, i) => ({
    fiscal_year: fy,
    amount: Math.round(total * shares[i]),
  }));
  return {
    opportunity_id: opp.id,
    years,
    total_obligated: total,
    incumbent: opp.incumbent ? { name: opp.incumbent, uei: "UEI on file" } : null,
    trend_pct: 16,
  };
}

export async function getSpend(id: string): Promise<SpendSummary> {
  const s = SPEND[id];
  if (s) return delay(s, 500);
  const opp = OPPORTUNITIES.find((o) => o.id === id);
  if (opp?.kind === "expiring_award") return delay(recompeteSpend(opp), 500);
  throw new Error(`404: no spend data for ${id}`);
}

// ---------- contact discovery ----------

const CONTACTS: Record<string, ContactResult> = {
  "disa-soc-0042": {
    opportunity_id: "disa-soc-0042",
    name: "Janet Morales",
    title: "Contracting Officer",
    office: "DISA Acquisition Directorate",
    email: "janet.morales@disa.mil",
    confidence: 0.92,
    active_solicitation: true,
  },
  "af-devsecops-0107": {
    opportunity_id: "af-devsecops-0107",
    name: "David Chen",
    title: "Contracting Specialist",
    office: "AFLCMC / Platform One",
    email: "david.chen.3@us.af.mil",
    confidence: 0.74,
    active_solicitation: true,
  },
  "darpa-zt-baa-21": {
    opportunity_id: "darpa-zt-baa-21",
    name: "Dr. Priya Nair",
    title: "Program Manager",
    office: "DARPA Information Innovation Office",
    email: "priya.nair@darpa.mil",
    confidence: 0.88,
    active_solicitation: false,
  },
  "va-helpdesk-2201": {
    opportunity_id: "va-helpdesk-2201",
    name: "Robert Ellison",
    title: "Contracting Officer",
    office: "VA Technology Acquisition Center",
    email: "robert.ellison@va.gov",
    confidence: 0.81,
    active_solicitation: true,
  },
};

export async function getContact(id: string): Promise<ContactResult> {
  const c = CONTACTS[id];
  if (c) return delay(c, 700);
  const opp = OPPORTUNITIES.find((o) => o.id === id);
  if (opp?.kind === "expiring_award") {
    // No active solicitation → outreach IS appropriate here. This is exactly
    // the window the Procurement Integrity flag is telling you to use.
    return delay(
      {
        opportunity_id: opp.id,
        name: "Contracting officer on the current award",
        title: "Contracting Officer",
        office: `${opp.agency}${opp.office ? ` · ${opp.office}` : ""}`,
        email: "resolved from the award record on request",
        confidence: 0.6,
        active_solicitation: false,
      },
      700
    );
  }
  throw new Error(`404: no contact for ${id}`);
}

// ---------- chatbot ----------

const CHAT_RULES: Array<{ match: RegExp; opp?: string; answer: ChatAnswer }> = [
  {
    match: /disqualif|eligib|qualify|bar us|gate/i,
    opp: "disa-soc-0042",
    answer: {
      answer:
        "Two gates: (1) CMMC Level 2 is required at award — confirm your certification timeline; (2) it's a HUBZone set-aside, which Rackner qualifies for. No OCI flags detected.",
      citations: [
        {
          section: "§M.4",
          page: 19,
          // Exact substrings of DOCUMENTS["disa-soc-0042"] section text — the
          // same invariant the backend guarantees, so the highlight works in
          // mock mode too.
          verbatim_quote:
            "Offeror must possess or obtain CMMC Level 2 certification prior to contract award.",
          verified: true,
        },
        {
          section: "§K.1",
          page: 12,
          verbatim_quote: "This procurement is a HUBZone set-aside.",
          verified: true,
        },
      ],
    },
  },
  {
    match: /deadline|due|close|when/i,
    opp: "disa-soc-0042",
    answer: {
      answer:
        `Offers are due 2:00 PM ET on ${longDate(21)} through the SAM.gov submission portal — 21 days out. Late offers will not be considered.`,
      citations: [
        {
          section: "§L.2",
          page: 14,
          verbatim_quote:
            `Offers are due no later than 2:00 PM ET on ${longDate(21)} through the SAM.gov submission portal.`,
          verified: true,
        },
      ],
    },
  },
  {
    match: /incumbent|competitor|smallcyber/i,
    opp: "disa-soc-0042",
    answer: {
      answer:
        "The incumbent is SmallCyber LLC (UEI ABC123XYZ), with $9.7M obligated on the expiring contract and spend growing ~24%/yr. Expect them to recompete; your HUBZone eligibility and SOC depth are the differentiators.",
      citations: [],
    },
  },
];

export async function askChat(
  id: string,
  question: string,
  history: ChatMessage[] = []
): Promise<ChatAnswer> {
  const rule = CHAT_RULES.find((r) => (!r.opp || r.opp === id) && r.match.test(question));
  if (rule) return delay(rule.answer, 900);

  // Follow-up resolution, mirroring the backend: a question that matches no
  // rule by itself ("what about the deadline for that?") retries against the
  // most recent user turns, so pronouns resolve in mock mode too.
  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i];
    if (turn.role !== "user") continue;
    const followupRule = CHAT_RULES.find(
      (r) => (!r.opp || r.opp === id) && r.match.test(`${turn.text} ${question}`)
    );
    if (followupRule) return delay(followupRule.answer, 900);
  }

  const a = ANALYSES[id];
  return delay(
    {
      answer: a
        ? `Based on the analysis, this scores ${a.score}/100 (${a.verdict.toLowerCase()}). Ask about deadlines, eligibility gates, or the incumbent for cited specifics.`
        : "I can answer questions about deadlines, eligibility, obligations, and the incumbent for this opportunity.",
      citations: [],
    },
    900
  );
}

// ---------- PCTE package fixtures (analysis · spend · contact) ----------
// Registered at module end so every record above is initialized.

ANALYSES["navy-pcte-0118"] = {
  opportunity_id: "navy-pcte-0118",
  score: 74,
  band: "pursue",
  verdict: "Pursue — strong range-ops fit, full & open",
  factors: [
    {
      key: "mission",
      label: "Strategic / mission alignment",
      weight: 0.15,
      score: 4.1,
      rationale: "Navy cyber training aligns with the plan's DoD cyber focus.",
      citation: { section: "§C.3.4", page: 12 },
    },
    {
      key: "technical",
      label: "Technical & domain capability",
      weight: 0.2,
      score: 4.3,
      rationale: "Range operations and content development map to SOC + DevSecOps capabilities.",
      citation: { section: "§C.3.4", page: 12 },
    },
    {
      key: "past_perf",
      label: "Past-performance relevance",
      weight: 0.15,
      score: 3.4,
      rationale: "Adjacent cyber-range work; no PCTE-specific past performance.",
      citation: null,
    },
    {
      key: "vehicle",
      label: "Contract-vehicle access",
      weight: 0.1,
      score: 4.0,
      rationale: "Open SeaPort-style solicitation; no restricted vehicle.",
      citation: { section: "§L.2", page: 88 },
    },
    {
      key: "set_aside",
      label: "Set-aside eligibility",
      weight: 0.1,
      score: 3.0,
      rationale: "Full & open — no set-aside leverage.",
      citation: null,
    },
    {
      key: "incumbent",
      label: "Incumbent advantage (inverse)",
      weight: 0.1,
      score: 2.6,
      rationale: "RangeWorks Federal has held the work for one full period.",
      citation: null,
    },
    {
      key: "pricing",
      label: "Pricing / size fit",
      weight: 0.1,
      score: 4.0,
      rationale: "$10–15M over 5 years sits inside the plan's target band.",
      citation: null,
    },
    {
      key: "time",
      label: "Time to respond / shape",
      weight: 0.1,
      score: 3.4,
      rationale: "28 days is workable for a package this size with reuse.",
      citation: { section: "§L.2", page: 88 },
    },
  ],
  obligations: [
    {
      id: 1,
      text: "Submit offer via SAM.gov by noon ET, Aug 28",
      obligation_type: "submission",
      time_bucket: "immediate",
      deadline_label: "Immediate · 28 days",
      verbatim_quote: PCTE_QUOTES.submit,
      citation: { section: "§L.2", page: 88 },
      verified: true,
    },
    {
      id: 2,
      text: "Operate PCTE ranges at 99.5% monthly availability",
      obligation_type: "performance",
      time_bucket: "ongoing",
      deadline_label: "Ongoing SLA",
      verbatim_quote: PCTE_QUOTES.range,
      citation: { section: "§C.3.4", page: 12 },
      verified: true,
    },
    {
      id: 3,
      text: "Hold CMMC Level 2 at proposal submission (not award)",
      obligation_type: "certification",
      time_bucket: "immediate",
      deadline_label: "At submission",
      verbatim_quote: PCTE_QUOTES.cmmc,
      citation: { section: "§M.6", page: 96 },
      verified: true,
    },
  ],
};

SPEND["navy-pcte-0118"] = {
  opportunity_id: "navy-pcte-0118",
  years: [
    { fiscal_year: "FY22", amount: 2_100_000 },
    { fiscal_year: "FY23", amount: 2_600_000 },
    { fiscal_year: "FY24", amount: 3_000_000 },
    { fiscal_year: "FY25", amount: 3_400_000 },
  ],
  total_obligated: 11_100_000,
  incumbent: { name: "RangeWorks Federal", uei: "PCT456NVY" },
  trend_pct: 17,
};

CONTACTS["navy-pcte-0118"] = {
  opportunity_id: "navy-pcte-0118",
  name: "Maria Delgado",
  title: "Contracting Officer",
  office: "NAVWAR Contracts Directorate",
  email: "maria.delgado@navy.mil",
  confidence: 0.85,
  active_solicitation: true,
};

// deleteLifecyclePlan lives above, next to the other profile calls.

// ---------- PDF import (contracts not on SAM.gov) ----------
//
// The real backend runs the SAME pipeline as a SAM.gov pull: pdf_to_text →
// split_sections → LLM analysis with quote verification. The mock cannot
// parse PDF bytes in the browser, so it fabricates a plausible parsed
// package from the filename — every quote still an exact substring of its
// section, so click-to-cite behaves exactly like production.

let importCounter = 0;

function isPdf(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

export async function importPdf(file: File): Promise<OpportunitySummary> {
  if (!isPdf(file)) {
    throw new Error("Upload a PDF — other formats aren't supported yet.");
  }

  importCounter += 1;
  const id = `imported-${importCounter}`;
  const title = file.name.replace(/\.pdf$/i, "").replace(/[-_]+/g, " ").trim() || "Imported contract";

  const quotes = {
    submit:
      "Proposals shall be submitted to the point of contact identified herein no later than the closing date stated on the cover page.",
    perform:
      "The Contractor shall perform all requirements described in the attached Statement of Work for the full period of performance.",
    report:
      "The Contractor shall deliver a monthly progress report no later than the tenth day of each month.",
  };

  DOCUMENTS[id] = {
    opportunity_id: id,
    label: `Imported document · ${file.name}`,
    sections: [
      {
        ref: "0",
        heading: "Preamble",
        page: 1,
        text: `This document was imported directly (${Math.max(1, Math.round(file.size / 1024))} KB) rather than pulled from SAM.gov. Parsed once, cited like any other package.`,
      },
      {
        ref: "C.1",
        heading: "C.1 — SCOPE OF WORK",
        page: 2,
        text: `C.1 Scope. ${quotes.perform} All work shall conform to the standards referenced herein.`,
      },
      {
        ref: "F.1",
        heading: "F.1 — DELIVERABLES",
        page: 4,
        text: `F.1 Reporting. ${quotes.report} Reports shall include progress, risks, and planned activities.`,
      },
      {
        ref: "L.1",
        heading: "L.1 — SUBMISSION",
        page: 6,
        text: `L.1 Submission. ${quotes.submit} Late submissions will be handled per the terms on the cover page.`,
      },
    ],
  };

  const scored = lifecycle !== null;
  ANALYSES[id] = {
    opportunity_id: id,
    score: scored ? 61 : 0,
    band: "conditional",
    verdict: scored
      ? "Conditional — imported document, verify scope details"
      : "Unscored — upload a lifecycle plan to score fit",
    factors: scored
      ? [
          { key: "mission", label: "Strategic / mission alignment", weight: 0.15, score: 3.2, rationale: "Imported document; alignment inferred from scope text only.", citation: { section: "§C.1", page: 2 } },
          { key: "technical", label: "Technical & domain capability", weight: 0.2, score: 3.4, rationale: "Scope maps partially to lifecycle capabilities.", citation: { section: "§C.1", page: 2 } },
          { key: "past_perf", label: "Past-performance relevance", weight: 0.15, score: 3.0, rationale: "No agency history available for an imported document.", citation: null },
          { key: "vehicle", label: "Contract-vehicle access", weight: 0.1, score: 3.0, rationale: "Vehicle not stated in the imported text.", citation: null },
          { key: "set_aside", label: "Set-aside eligibility", weight: 0.1, score: 3.0, rationale: "No set-aside detected in the document.", citation: null },
          { key: "incumbent", label: "Incumbent advantage (inverse)", weight: 0.1, score: 3.0, rationale: "Incumbent unknown for imported documents.", citation: null },
          { key: "pricing", label: "Pricing / size fit", weight: 0.1, score: 3.0, rationale: "No value stated in the imported text.", citation: null },
          { key: "time", label: "Time to respond / shape", weight: 0.1, score: 3.0, rationale: "Closing date referenced on the cover page only.", citation: { section: "§L.1", page: 6 } },
        ]
      : [],
    obligations: [
      {
        id: 1,
        text: "Submit proposal by the closing date on the cover page",
        obligation_type: "submission",
        time_bucket: "unclear",
        deadline_label: "See cover page",
        verbatim_quote: quotes.submit,
        citation: { section: "§L.1", page: 6 },
        verified: true,
      },
      {
        id: 2,
        text: "Perform the full Statement of Work for the period of performance",
        obligation_type: "performance",
        time_bucket: "ongoing",
        deadline_label: "Ongoing",
        verbatim_quote: quotes.perform,
        citation: { section: "§C.1", page: 2 },
        verified: true,
      },
      {
        id: 3,
        text: "Deliver a monthly progress report by the 10th",
        obligation_type: "reporting",
        time_bucket: "quarterly",
        deadline_label: "Monthly · 10th",
        verbatim_quote: quotes.report,
        citation: { section: "§F.1", page: 4 },
        verified: true,
      },
    ],
  };

  SPEND[id] = {
    opportunity_id: id,
    years: [],
    total_obligated: 0,
    incumbent: null,
    trend_pct: null,
  };

  const summary: OpportunitySummary = {
    ...NO_EXPIRY,
    id,
    source_url: null,
    title,
    agency: "Imported document",
    office: null,
    solicitation_number: null,
    naics: null,
    set_aside: null,
    kind: "solicitation",
    description: `Imported from ${file.name} — analyzed with the same pipeline as SAM.gov pulls.`,
    close_date: null,
    days_to_close: null,
    est_value: null,
    incumbent: null,
    fit_score: scored ? 61 : null,
    // Imported docs carry no NAICS/agency/set-aside, so any score is an
    // estimate from capability text alone — never a full analysis.
    fit_source: scored ? "estimate" : null,
  };
  OPPORTUNITIES.push(summary);

  return delay(summary, 1200); // "parsing the PDF"
}
