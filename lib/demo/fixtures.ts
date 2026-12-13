import type { EvidenceItem } from "@/lib/ai/reviewer";
import type { ReviewRecord } from "@/components/submissions/review-card";
import type { AttachmentData, SubmissionDetailData } from "@/components/submissions/submission-detail-view";
import type { IssueSeverity, ReviewVerdict } from "@prisma/client";

// Hand-written, fictional data for the public /demo. Nothing here came from a
// model, a customer, or a database. Verdicts and statuses follow the same
// rules the real pipeline applies (see __tests__/fixtures.test.ts).
//
// Timestamps are noon UTC so dates read the same in every common timezone.

export type DemoSubmission = SubmissionDetailData & { attachments: AttachmentData[] };

export const FEATURED_SUBMISSION_ID = "maple-street-adu";

const JURISDICTION = "Cedar Hollow, CA (fictional)";

const at = (day: string) => new Date(`${day}T12:00:00Z`);

function file(fileName: string, sizeBytes: number, documentLabel: string | null): AttachmentData {
  return {
    id: fileName.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    fileName,
    mimeType: "application/pdf",
    sizeBytes,
    documentLabel,
    href: null,
  };
}

const snapshot = (files: AttachmentData[]): string[] =>
  files.map(({ fileName, mimeType, sizeBytes, documentLabel }) =>
    JSON.stringify({ fileName, mimeType, sizeBytes, documentLabel })
  );

type DemoIssue = {
  severity: IssueSeverity;
  category: string;
  description: string;
  evidence: EvidenceItem[];
  remediation?: {
    type: "UPLOAD_DOCUMENT" | "REVISE_DOCUMENT" | "PROVIDE_INFORMATION";
    action: string;
    target?: string;
  };
};

function review(
  submissionId: string,
  profileId: string,
  r: {
    revisionNumber: number;
    verdict: ReviewVerdict;
    date: string;
    summary: string;
    files: AttachmentData[];
    missingDocs: string[];
    issues: DemoIssue[];
  }
): ReviewRecord {
  const id = `${submissionId}-r${r.revisionNumber}`;
  return {
    id,
    revisionNumber: r.revisionNumber,
    verdict: r.verdict,
    summary: r.summary,
    missingDocs: r.missingDocs,
    snapshotArtifacts: snapshot(r.files),
    modelVersion: null,
    promptVersion: null,
    reviewProfileId: profileId,
    reviewProfileVersion: "v1",
    createdAt: at(r.date),
    rulePacks: [],
    issues: r.issues.map((issue, i) => ({
      id: `${id}-i${i + 1}`,
      severity: issue.severity,
      category: issue.category,
      description: issue.description,
      codeReference: null,
      evidence: issue.evidence,
      remediationActionType: issue.remediation?.type ?? null,
      remediationAction: issue.remediation?.action ?? null,
      remediationTarget: issue.remediation?.target ?? null,
    })),
  };
}

const excerpt = (id: string, label: string, value: string): EvidenceItem => ({
  id: `excerpt:${id}`,
  type: "DOCUMENT_EXCERPT",
  label,
  value,
});
const scopeFact = (id: string, label: string, value: string): EvidenceItem => ({
  id: `scope:${id}`,
  type: "SCOPE_FACT",
  label,
  value,
});
const requirement = (id: string, label: string): EvidenceItem => ({
  id: `doc:${id}`,
  type: "DOCUMENT_REQUIREMENT",
  label,
  value: "Not found in the attached documents",
});

const UNRESOLVED = {
  resolvedJurisdictionId: null,
  resolutionStatus: "UNRESOLVED" as const,
  resolutionSource: null,
  applicabilityFacts: [],
};

// ---------------------------------------------------------------------------
// 1. ADU — Likely Reject, then Conditional. The featured example.
// ---------------------------------------------------------------------------

const ADU_SITE_PLAN = "Dimensioned site plan showing property lines, setbacks, and both structures";
const ADU_ENERGY = "Energy compliance forms (Title 24 or local equivalent)";
const ADU_UTILITY = "Utility service capacity documentation";

const aduUnchangedFiles = [
  file("Floor Plans.pdf", 1_887_436, "Floor plans with dimensions and room labels"),
  file("Elevations.pdf", 945_152, "Elevations for all sides"),
  file("Structural Worksheet.pdf", 612_400, "Structural calculations or prescriptive compliance worksheet"),
  file("Single-Line Diagram.pdf", 388_120, "Electrical single-line diagram"),
];
const aduRev1Files = [file("Site Plan - Rev A.pdf", 2_201_472, ADU_SITE_PLAN), ...aduUnchangedFiles];
const aduRev2Files = [
  file("Site Plan - Rev B.pdf", 2_264_900, ADU_SITE_PLAN),
  ...aduUnchangedFiles,
  file("Energy Compliance Forms.pdf", 534_016, ADU_ENERGY),
];

const adu: DemoSubmission = {
  ...UNRESOLVED,
  id: FEATURED_SUBMISSION_ID,
  title: "Maple Street Backyard ADU",
  address: "100 Maple Street, Cedar Hollow, CA",
  jurisdiction: JURISDICTION,
  permitType: "BUILDING",
  projectType: "ADU",
  scopeOfWork:
    "Build a 600 sq ft detached accessory dwelling unit in the rear yard of an existing single-family home. Concrete slab foundation with prefabricated wall panels. Includes a kitchen, bathroom, living area, and one bedroom, with separate electrical and water connections.",
  reviewContext: "The rear setback was questioned at an early counter visit. Please check it closely.",
  status: "REVIEWED",
  createdAt: at("2026-06-08"),
  updatedAt: at("2026-06-24"),
  attachments: aduRev2Files,
  reviews: [
    review(FEATURED_SUBMISSION_ID, "building-adu", {
      revisionNumber: 2,
      verdict: "CONDITIONAL",
      date: "2026-06-24",
      summary:
        "The resubmittal fixes the critical setback conflict: the revised site plan moves the unit to 4.5 ft from the rear property line. The energy compliance forms are now included. Utility capacity documentation is still missing, the south elevation is still unlabeled, and moving the unit left one site plan dimension out of date.",
      files: aduRev2Files,
      missingDocs: [ADU_UTILITY],
      issues: [
        {
          severity: "MAJOR",
          category: "Utility Service",
          description:
            "Water and sewer service capacity documentation for the added unit is still not provided. The project adds a separate water connection.",
          evidence: [
            requirement("utility", ADU_UTILITY),
            scopeFact("utility", "Scope of work", "Separate electrical and water connections"),
          ],
          remediation: {
            type: "UPLOAD_DOCUMENT",
            action: "Request a capacity letter from the water and sewer provider and attach it.",
            target: ADU_UTILITY,
          },
        },
        {
          severity: "MINOR",
          category: "Elevations",
          description: "South elevation drawing is still not labeled with a compass direction.",
          evidence: [excerpt("adu-elev-2", "Elevations · Page 2", "Elevation D. Scale 1/4 in = 1 ft")],
          remediation: {
            type: "REVISE_DOCUMENT",
            action: "Label Elevation D as the south elevation.",
          },
        },
        {
          severity: "MINOR",
          category: "Site Plan Dimensions",
          description:
            "The walkway width was not updated when the unit moved, so the rear yard dimensions no longer add up.",
          evidence: [
            excerpt("adu-site-b", "Site Plan - Rev B · Page 1", "ADU to rear property line: 4 ft 6 in. Walkway: 6 ft"),
          ],
          remediation: {
            type: "REVISE_DOCUMENT",
            action: "Update the walkway dimension on the revised site plan.",
          },
        },
      ],
    }),
    review(FEATURED_SUBMISSION_ID, "building-adu", {
      revisionNumber: 1,
      verdict: "LIKELY_REJECT",
      date: "2026-06-10",
      summary:
        "The application is not ready to submit. The site plan places the unit 3 ft from the rear property line, while the project data on the same sheet calls for at least 4 ft. Energy compliance forms and utility capacity documentation are also missing.",
      files: aduRev1Files,
      missingDocs: [ADU_ENERGY, ADU_UTILITY],
      issues: [
        {
          severity: "CRITICAL",
          category: "Setbacks",
          description:
            "The site plan shows a 3 ft rear setback, but the project data table on the same sheet lists a 4 ft minimum. The design conflicts with its own stated requirement.",
          evidence: [
            excerpt("adu-site-a1", "Site Plan - Rev A · Page 1", "ADU to rear property line: 3 ft 0 in"),
            excerpt("adu-site-a2", "Site Plan - Rev A · Page 1", "Project data: minimum rear setback 4 ft"),
          ],
          remediation: {
            type: "REVISE_DOCUMENT",
            action: "Move the unit to meet the stated minimum, then update the site plan.",
          },
        },
        {
          severity: "MAJOR",
          category: "Energy Compliance",
          description: "Energy compliance forms for the new conditioned space are not included in the submittal.",
          evidence: [requirement("energy", ADU_ENERGY)],
          remediation: {
            type: "UPLOAD_DOCUMENT",
            action: "Attach the completed forms for the new unit.",
            target: ADU_ENERGY,
          },
        },
        {
          severity: "MAJOR",
          category: "Utility Service",
          description: "Water and sewer service capacity documentation for the added unit has not been provided.",
          evidence: [
            requirement("utility", ADU_UTILITY),
            scopeFact("utility", "Scope of work", "Separate electrical and water connections"),
          ],
          remediation: {
            type: "UPLOAD_DOCUMENT",
            action: "Request a capacity letter from the water and sewer provider and attach it.",
            target: ADU_UTILITY,
          },
        },
        {
          severity: "MINOR",
          category: "Elevations",
          description: "South elevation drawing is not labeled with a compass direction.",
          evidence: [excerpt("adu-elev-1", "Elevations · Page 2", "Elevation D. Scale 1/4 in = 1 ft")],
          remediation: {
            type: "REVISE_DOCUMENT",
            action: "Label Elevation D as the south elevation.",
          },
        },
      ],
    }),
  ],
};

// ---------------------------------------------------------------------------
// 2. Kitchen remodel — Conditional, then Likely Approve
// ---------------------------------------------------------------------------

const REMODEL_STRUCTURAL = "Structural notes or calculations for load-bearing changes";
const REMODEL_PLUMBING = "Plumbing diagram (if fixture or line changes)";

const remodelRev1Files = [
  file("Kitchen Floor Plan.pdf", 1_245_184, "Floor plan showing existing and proposed layout with dimensions"),
  file("Kitchen Electrical Plan.pdf", 718_848, "Electrical plan (if panel or circuit changes)"),
];
const remodelRev2Files = [
  ...remodelRev1Files,
  file("Wall Framing Notes.pdf", 284_672, REMODEL_STRUCTURAL),
  file("Plumbing Diagram.pdf", 462_848, REMODEL_PLUMBING),
];

const remodelVentilation: DemoIssue = {
  severity: "MINOR",
  category: "Ventilation",
  description: "The exhaust fan airflow rating is not specified on the kitchen floor plan.",
  evidence: [excerpt("kitchen-fan", "Kitchen Floor Plan · Page 1", "New range hood, vent to exterior")],
  remediation: {
    type: "PROVIDE_INFORMATION",
    action: "Add the fan model and airflow rating to the floor plan.",
  },
};

const remodel: DemoSubmission = {
  ...UNRESOLVED,
  id: "juniper-kitchen-remodel",
  title: "Juniper Avenue Kitchen Remodel",
  address: "220 Juniper Avenue, Cedar Hollow, CA",
  jurisdiction: JURISDICTION,
  permitType: "BUILDING",
  projectType: "REMODEL",
  scopeOfWork:
    "Full kitchen remodel. Remove the non-load-bearing wall between the kitchen and dining room, relocate the sink and dishwasher, install new cabinets and countertops, add a 40 A range circuit, and install an exhaust fan vented to the exterior. No exterior changes.",
  reviewContext: null,
  status: "REVIEWED",
  createdAt: at("2026-05-18"),
  updatedAt: at("2026-06-02"),
  attachments: remodelRev2Files,
  reviews: [
    review("juniper-kitchen-remodel", "building-remodel-addition", {
      revisionNumber: 2,
      verdict: "LIKELY_APPROVE",
      date: "2026-06-02",
      summary:
        "The added framing notes confirm the wall is non-load-bearing, and the plumbing diagram covers the relocated sink and dishwasher. One small detail remains: the exhaust fan rating is not shown on the plan.",
      files: remodelRev2Files,
      missingDocs: [],
      issues: [remodelVentilation],
    }),
    review("juniper-kitchen-remodel", "building-remodel-addition", {
      revisionNumber: 1,
      verdict: "CONDITIONAL",
      date: "2026-05-20",
      summary:
        "The floor plan and electrical plan are clear and complete. Two documents are needed before submitting: notes confirming the wall is non-load-bearing, and a plumbing diagram for the relocated fixtures.",
      files: remodelRev1Files,
      missingDocs: [REMODEL_STRUCTURAL, REMODEL_PLUMBING],
      issues: [
        {
          severity: "MAJOR",
          category: "Wall Removal",
          description:
            "The scope describes the wall being removed as non-load-bearing, but nothing in the submittal confirms it.",
          evidence: [
            scopeFact("wall", "Scope of work", "Remove the non-load-bearing wall"),
            requirement("framing", REMODEL_STRUCTURAL),
          ],
          remediation: {
            type: "UPLOAD_DOCUMENT",
            action: "Attach framing notes from the designer or engineer that confirm the wall type.",
            target: REMODEL_STRUCTURAL,
          },
        },
        {
          severity: "MAJOR",
          category: "Plumbing",
          description: "The sink and dishwasher are being relocated, but no plumbing diagram is included.",
          evidence: [
            scopeFact("fixtures", "Scope of work", "Relocate the sink and dishwasher"),
            requirement("plumbing", REMODEL_PLUMBING),
          ],
          remediation: {
            type: "UPLOAD_DOCUMENT",
            action: "Attach a diagram showing the new supply and drain routing.",
            target: REMODEL_PLUMBING,
          },
        },
        remodelVentilation,
      ],
    }),
  ],
};

// ---------------------------------------------------------------------------
// 3. Electrical panel upgrade — Likely Reject
// ---------------------------------------------------------------------------

const ELECTRICAL_PLAN = "Electrical plan showing circuit routing and device locations";

const electricalFiles = [
  file("Panel Single-Line Diagram.pdf", 512_000, "Single-line electrical diagram"),
  file("Panel Schedule.pdf", 307_200, "Panel schedule with load calculations"),
];

const electrical: DemoSubmission = {
  ...UNRESOLVED,
  id: "harbor-panel-upgrade",
  title: "Harbor Lane Panel Upgrade",
  address: "35 Harbor Lane, Cedar Hollow, CA",
  jurisdiction: JURISDICTION,
  permitType: "ELECTRICAL",
  projectType: "OTHER",
  scopeOfWork:
    "Upgrade the existing 100 A service to 200 A to support electric vehicle charging and a future kitchen remodel. Replace the main panel, meter base, and service entrance conductors.",
  reviewContext: null,
  status: "NEEDS_REVISION",
  createdAt: at("2026-06-15"),
  updatedAt: at("2026-06-17"),
  attachments: electricalFiles,
  reviews: [
    review("harbor-panel-upgrade", "electrical", {
      revisionNumber: 1,
      verdict: "LIKELY_REJECT",
      date: "2026-06-17",
      summary:
        "The panel schedule adds up to more load than the proposed service can carry, so the design needs to change before submitting. An electrical plan showing circuit routing is also missing.",
      files: electricalFiles,
      missingDocs: [ELECTRICAL_PLAN],
      issues: [
        {
          severity: "CRITICAL",
          category: "Load Calculation",
          description:
            "The panel schedule totals 212 A of calculated load, which exceeds the 200 A service proposed in the scope of work.",
          evidence: [
            excerpt("panel-load", "Panel Schedule · Page 1", "Total calculated load: 212 A"),
            scopeFact("service", "Scope of work", "Upgrade the existing 100 A service to 200 A"),
          ],
          remediation: {
            type: "REVISE_DOCUMENT",
            action: "Recheck the load calculation, then reduce the load or propose a larger service.",
          },
        },
        {
          severity: "MAJOR",
          category: "Circuit Routing",
          description: "No electrical plan shows where the vehicle charging circuit runs or where devices are located.",
          evidence: [requirement("electrical-plan", ELECTRICAL_PLAN)],
          remediation: {
            type: "UPLOAD_DOCUMENT",
            action: "Attach a plan that shows the charger, panel, and circuit route.",
            target: ELECTRICAL_PLAN,
          },
        },
        {
          severity: "MINOR",
          category: "Grounding",
          description: "The single-line diagram does not show where the grounding electrode is located.",
          evidence: [excerpt("grounding", "Panel Single-Line Diagram · Page 1", "Ground: see field conditions")],
          remediation: {
            type: "REVISE_DOCUMENT",
            action: "Mark the grounding electrode location on the diagram.",
          },
        },
      ],
    }),
  ],
};

// ---------------------------------------------------------------------------
// 4. New house — Likely Reject
// ---------------------------------------------------------------------------

const HOUSE_STRUCTURAL = "Structural drawings and calculations";
const HOUSE_SOILS = "Soils or geotechnical report";
const HOUSE_ENERGY = "Energy compliance forms";
const HOUSE_TRADES = "Electrical, plumbing, and mechanical plans or deferred submittal letters";

const houseFiles = [
  file("Architectural Plan Set.pdf", 8_912_896, "Full architectural plan set (site, floor plans, elevations, sections)"),
  file("Grading and Drainage Plan.pdf", 2_096_128, "Grading and drainage plan"),
];

const house: DemoSubmission = {
  ...UNRESOLVED,
  id: "ridgeview-new-home",
  title: "Ridgeview New Home",
  address: "8 Ridgeview Court, Cedar Hollow, CA",
  jurisdiction: JURISDICTION,
  permitType: "BUILDING",
  projectType: "NEW_CONSTRUCTION",
  scopeOfWork:
    "Build a 3,200 sq ft single-family home on a vacant sloped lot. Three stories, wood frame, with an attached two-car garage.",
  reviewContext: "This is an early check. We want to know what is missing before we pay for the full engineering set.",
  status: "NEEDS_REVISION",
  createdAt: at("2026-06-18"),
  updatedAt: at("2026-06-20"),
  attachments: houseFiles,
  reviews: [
    review("ridgeview-new-home", "building-new-construction", {
      revisionNumber: 1,
      verdict: "LIKELY_REJECT",
      date: "2026-06-20",
      summary:
        "The architectural and grading plans are a good start, but the package is incomplete. Structural drawings, a soils report, energy forms, and trade plans are all missing, so the design cannot be fully checked yet.",
      files: houseFiles,
      missingDocs: [HOUSE_STRUCTURAL, HOUSE_SOILS, HOUSE_ENERGY, HOUSE_TRADES],
      issues: [
        {
          severity: "CRITICAL",
          category: "Structural Design",
          description:
            "No structural drawings or calculations are included for a three-story wood-frame house, so the framing and lateral design cannot be checked.",
          evidence: [
            requirement("structural", HOUSE_STRUCTURAL),
            scopeFact("stories", "Scope of work", "Three stories, wood frame"),
          ],
          remediation: {
            type: "UPLOAD_DOCUMENT",
            action: "Attach the engineer's drawings and calculations.",
            target: HOUSE_STRUCTURAL,
          },
        },
        {
          severity: "MAJOR",
          category: "Soils Report",
          description: "The lot is sloped and the grading plan refers to a soils report that is not attached.",
          evidence: [
            excerpt("grading-soils", "Grading and Drainage Plan · Page 1", "Retaining wall design per soils report"),
            requirement("soils", HOUSE_SOILS),
          ],
          remediation: {
            type: "UPLOAD_DOCUMENT",
            action: "Attach the report the grading plan refers to.",
            target: HOUSE_SOILS,
          },
        },
        {
          severity: "MAJOR",
          category: "Energy Compliance",
          description: "Energy compliance forms are not included for the new house.",
          evidence: [requirement("energy", HOUSE_ENERGY)],
          remediation: {
            type: "UPLOAD_DOCUMENT",
            action: "Attach the completed forms for the proposed design.",
            target: HOUSE_ENERGY,
          },
        },
        {
          severity: "MINOR",
          category: "Trade Plans",
          description: "Electrical, plumbing, and mechanical plans are neither attached nor noted as deferred.",
          evidence: [requirement("trades", HOUSE_TRADES)],
          remediation: {
            type: "PROVIDE_INFORMATION",
            action: "Attach the trade plans, or add a letter stating they will follow later.",
          },
        },
      ],
    }),
  ],
};

// ---------------------------------------------------------------------------
// 5. Bathroom plumbing — draft, not reviewed yet
// ---------------------------------------------------------------------------

const plumbing: DemoSubmission = {
  ...UNRESOLVED,
  id: "alder-bathroom-plumbing",
  title: "Alder Court Bathroom Plumbing",
  address: "14 Alder Court, Cedar Hollow, CA",
  jurisdiction: JURISDICTION,
  permitType: "PLUMBING",
  projectType: "REMODEL",
  scopeOfWork:
    "Relocate the shower and toilet in the main bathroom, add a second sink, and replace the water heater with a tankless unit vented to the exterior. Drain lines will be rerouted through the crawl space.",
  reviewContext: null,
  status: "DRAFT",
  createdAt: at("2026-06-22"),
  updatedAt: at("2026-06-22"),
  attachments: [
    file("Fixture Schedule.pdf", 198_656, "Fixture schedule"),
    file("Bathroom Sketch.pdf", 843_776, null),
  ],
  reviews: [],
};

export const DEMO_SUBMISSIONS: readonly DemoSubmission[] = [adu, remodel, electrical, house, plumbing];
