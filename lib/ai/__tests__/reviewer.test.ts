import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  PROMPT_VERSION,
  buildSystemPrompt,
  buildUserMessage,
  buildReviewInput,
  buildEvidenceCatalog,
  validateAndNormalize,
  ReviewParseError,
} from "../reviewer";
import type { ReviewInput, ReviewInputSubmission } from "../reviewer";
import type { ReviewProfile } from "../review-profiles";

// ---------------------------------------------------------------------------
// runReview() — parse-failure diagnostics (mocked Anthropic client only, no
// live/network calls). We mock the @anthropic-ai/sdk module's default export
// so `new Anthropic()` inside reviewer.ts returns a controllable stub whose
// messages.create() resolves with whatever content/stop_reason/usage a given
// test wants to exercise.
// ---------------------------------------------------------------------------

const { mockCreate, mockConstruct } = vi.hoisted(() => ({ mockCreate: vi.fn(), mockConstruct: vi.fn() }));

vi.mock("@anthropic-ai/sdk", () => ({
  default: class MockAnthropic {
    messages = { create: mockCreate };
    constructor(options?: unknown) {
      mockConstruct(options);
    }
  },
}));

const { runReview } = await import("../reviewer");

function mockResponse(overrides: {
  text: string;
  stop_reason?: string | null;
  usage?: { output_tokens: number } | null;
}) {
  return {
    content: [{ type: "text", text: overrides.text }],
    stop_reason: overrides.stop_reason ?? "end_turn",
    usage: overrides.usage === null ? undefined : overrides.usage ?? { output_tokens: 123 },
  };
}

const TEST_INPUT: ReviewInput = {
  title: "New single-family home",
  address: "123 Main St",
  jurisdiction: "Example County",
  permitType: "BUILDING",
  projectType: "NEW_CONSTRUCTION",
  scopeOfWork: "Construct a new single-family residence.",
  reviewContext: null,
  artifacts: [],
  profile: {
    id: "building-new-construction",
    displayName: "New Construction Building Permit",
    reviewerGuidance: "Verify full plan set completeness.",
    requiredDocuments: [],
    focusAreas: ["Plan completeness"],
  },
};

const VALID_PAYLOAD = {
  verdict: "LIKELY_APPROVE",
  summary: "Looks fine.",
  missingDocs: [],
  issues: [],
};

beforeEach(() => {
  mockCreate.mockReset();
});

describe("runReview — Anthropic client", () => {
  // Every send goes through the job's own retry, which checks first that the
  // workspace isn't being deleted (lib/jobs/process-review-job.ts)
  it("turns off the SDK's own retries", async () => {
    mockCreate.mockResolvedValue(mockResponse({ text: JSON.stringify(VALID_PAYLOAD) }));
    await runReview(TEST_INPUT);
    expect(mockConstruct).toHaveBeenCalledWith({ maxRetries: 0 });
  });
});

describe("runReview — successful parse is unaffected", () => {
  it("returns the expected ReviewResult shape for valid JSON, with no diagnostic-error fields anywhere", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({ text: JSON.stringify(VALID_PAYLOAD), stop_reason: "end_turn" })
    );

    const result = await runReview(TEST_INPUT);

    expect(result).toEqual({
      verdict: "LIKELY_APPROVE",
      summary: "Looks fine.",
      missingDocs: [],
      issues: [],
      rawPayload: VALID_PAYLOAD,
    });
    expect(Object.keys(result).sort()).toEqual(
      ["issues", "missingDocs", "rawPayload", "summary", "verdict"].sort()
    );
  });
});

describe("runReview — malformed-JSON parse-failure diagnostics", () => {
  it("throws a ReviewParseError including stopReason when the mocked response provides one", async () => {
    mockCreate.mockResolvedValue(mockResponse({ text: "{not valid json", stop_reason: "max_tokens" }));

    await expect(runReview(TEST_INPUT)).rejects.toMatchObject({
      diagnostics: expect.objectContaining({ stopReason: "max_tokens" }),
    });
  });

  it("includes charLength matching the actual raw response length", async () => {
    const raw = "{not valid json";
    mockCreate.mockResolvedValue(mockResponse({ text: raw }));

    await expect(runReview(TEST_INPUT)).rejects.toMatchObject({
      diagnostics: expect.objectContaining({ charLength: raw.length }),
    });
  });

  it("includes outputTokens when the mocked response includes usage.output_tokens", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({ text: "{not valid json", usage: { output_tokens: 4096 } })
    );

    await expect(runReview(TEST_INPUT)).rejects.toMatchObject({
      diagnostics: expect.objectContaining({ outputTokens: 4096 }),
    });
  });

  it("does not throw when the mocked response has no usage info — outputTokens is null", async () => {
    mockCreate.mockResolvedValue(mockResponse({ text: "{not valid json", usage: null }));

    let caught: unknown;
    try {
      await runReview(TEST_INPUT);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(ReviewParseError);
    expect((caught as ReviewParseError).diagnostics.outputTokens).toBeNull();
  });

  it("bounds the preview so a mocked long malformed response never exceeds the chosen cap", async () => {
    const raw = `{"foo": "${"x".repeat(5000)}`;
    mockCreate.mockResolvedValue(mockResponse({ text: raw }));

    try {
      await runReview(TEST_INPUT);
      throw new Error("expected runReview to reject");
    } catch (e) {
      const err = e as ReviewParseError;
      expect(err.diagnostics.preview.length).toBeLessThanOrEqual(1800);
    }
  });

  it("marks previewTruncated true and the preview length capped when the raw malformed response exceeds the bound", async () => {
    const raw = `{"foo": "${"x".repeat(5000)}`;
    mockCreate.mockResolvedValue(mockResponse({ text: raw }));

    try {
      await runReview(TEST_INPUT);
      throw new Error("expected runReview to reject");
    } catch (e) {
      const err = e as ReviewParseError;
      expect(err.diagnostics.previewTruncated).toBe(true);
      expect(err.diagnostics.preview.length).toBe(1800);
      expect(err.diagnostics.preview).toBe(raw.slice(0, 1800));
    }
  });

  it("preserves a SHORT malformed response in full in the preview, with no false truncated marker", async () => {
    const raw = "{not valid json";
    mockCreate.mockResolvedValue(mockResponse({ text: raw }));

    try {
      await runReview(TEST_INPUT);
      throw new Error("expected runReview to reject");
    } catch (e) {
      const err = e as ReviewParseError;
      expect(err.diagnostics.previewTruncated).toBe(false);
      expect(err.diagnostics.preview).toBe(raw);
    }
  });
});

describe("runReview — resolved evidence", () => {
  it("resolves a single evidenceRef to the matching EvidenceItem from this call's catalog", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "LIKELY_APPROVE",
          summary: "Looks fine.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Scope",
              description: "Something to verify.",
              codeReference: null,
              evidenceRefs: ["scope:scopeOfWork"],
            },
          ],
        }),
      })
    );

    const result = await runReview(TEST_INPUT);

    expect(result.issues[0].evidence).toEqual([
      {
        id: "scope:scopeOfWork",
        type: "SCOPE_FACT",
        label: "Scope of work",
        value: TEST_INPUT.scopeOfWork,
      },
    ]);
  });

  it("resolves multiple evidenceRefs to multiple EvidenceItems, in evidenceRefs order (not catalog order)", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "LIKELY_APPROVE",
          summary: "Looks fine.",
          missingDocs: [],
          issues: [
            {
              severity: "MINOR",
              category: "Scope",
              description: "Two facts cited.",
              codeReference: null,
              // Deliberately out of catalog order (catalog order is
              // title, address, jurisdiction, ...) to prove resolution
              // follows evidenceRefs order, not catalog order.
              evidenceRefs: ["scope:jurisdiction", "scope:title"],
            },
          ],
        }),
      })
    );

    const result = await runReview(TEST_INPUT);

    expect(result.issues[0].evidence).toEqual([
      { id: "scope:jurisdiction", type: "SCOPE_FACT", label: "Jurisdiction", value: TEST_INPUT.jurisdiction },
      { id: "scope:title", type: "SCOPE_FACT", label: "Project title", value: TEST_INPUT.title },
    ]);
  });

  it("resolved evidence contains only server-catalog data — a stray free-form field on the model's issue is not reflected in evidence", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "LIKELY_APPROVE",
          summary: "Looks fine.",
          missingDocs: [],
          issues: [
            {
              severity: "MINOR",
              category: "Scope",
              description: "Fact cited.",
              codeReference: null,
              evidenceRefs: ["scope:scopeOfWork"],
              // Model-provided free text that is not part of the schema —
              // must never leak into resolved evidence label/value.
              evidenceLabels: ["Totally fabricated citation text"],
            },
          ],
        }),
      })
    );

    const result = await runReview(TEST_INPUT);

    expect(result.issues[0].evidence).toEqual([
      {
        id: "scope:scopeOfWork",
        type: "SCOPE_FACT",
        label: "Scope of work",
        value: TEST_INPUT.scopeOfWork,
      },
    ]);
  });

  it("an issue with no issues in the result has no evidence to resolve (empty issues array unaffected)", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({ text: JSON.stringify(VALID_PAYLOAD) })
    );

    const result = await runReview(TEST_INPUT);
    expect(result.issues).toEqual([]);
  });
});

const TEST_PROFILE: ReviewProfile = {
  id: "building-adu",
  displayName: "ADU Building Permit",
  reviewerGuidance:
    "Verify compliance with state ADU preemption provisions: setback reductions, height allowances, and owner-occupancy rules where applicable.",
  requiredDocuments: [
    "Dimensioned site plan showing property lines, setbacks, and both structures",
    "Floor plans with dimensions and room labels",
  ],
  focusAreas: ["Setback compliance", "Fire separation from main dwelling"],
};

function prompt(): string {
  return buildSystemPrompt("Example County", "BUILDING", TEST_PROFILE);
}

// ---------------------------------------------------------------------------

describe("PROMPT_VERSION", () => {
  it("is v9-remediation (v8-jurisdiction-rules + structured issue remediation guidance)", () => {
    expect(PROMPT_VERSION).toBe("v9-remediation");
  });
});

describe("buildSystemPrompt / buildUserMessage — no reviewChecks contract", () => {
  it("does not mention reviewChecks anywhere in the system prompt", () => {
    expect(prompt()).not.toContain("reviewChecks");
  });

  it("does not mention reviewChecks anywhere in the user message", () => {
    const input: ReviewInput = {
      title: "New single-family home",
      address: "123 Main St",
      jurisdiction: "Example County",
      permitType: "BUILDING",
      projectType: "NEW_CONSTRUCTION",
      scopeOfWork: "Construct a new single-family residence.",
      reviewContext: null,
      artifacts: [
        {
          fileName: "full-plans.pdf",
          mimeType: "application/pdf",
          sizeBytes: 500_000,
          documentLabel: "Full architectural plan set (site, floor plans, elevations, sections)",
        },
      ],
      profile: {
        id: "building-new-construction",
        displayName: "New Construction Building Permit",
        reviewerGuidance: "Verify full plan set completeness.",
        requiredDocuments: [
          "Site plan drawn to scale showing property lines, setbacks, and structure footprint",
          "Floor plan with dimensions, room labels, and door/window schedule",
        ],
        focusAreas: ["Plan completeness"],
      },
    };

    expect(buildUserMessage(input)).not.toContain("reviewChecks");
  });
});

describe("buildSystemPrompt — severity calibration block", () => {
  it("caps unverifiable attached-document uncertainty at MINOR (verbatim v7r text)", () => {
    expect(prompt()).toContain(
      "If a required document is confirmed attached but you cannot verify whether its contents are sufficient (you only have the document's label, filename, type, and size — never its contents), do not treat that unverifiable uncertainty alone as a MAJOR or CRITICAL issue. You may raise it as a MINOR issue, describing what should be confirmed against the actual document at review, but it may never be escalated above MINOR on the basis of this uncertainty alone — unless a specific fact already stated in the scope of work, title, address, jurisdiction, or artifact list, not merely the general topic being relevant, establishes that the requirement is actually unmet, in which case raise it as an issue at the severity the established deficiency warrants."
    );
  });

  it("includes the unchanged calibration guidance for genuinely missing documents", () => {
    expect(prompt()).toContain(
      "If a required document is genuinely absent (already listed in missingDocs), classify the underlying compliance concern it would otherwise resolve as MAJOR, not CRITICAL, unless the scope of work independently establishes a specific code violation on facts already known. A missing document is ordinarily correctable through the normal revision/resubmission process, not grounds for automatic rejection by itself."
    );
  });

  it("caps unsupported hypothetical code-requirement conditions at MINOR, including the anti-loophole 'must verify' phrasing sentence", () => {
    expect(prompt()).toContain(
      'Do not raise an issue as MAJOR or CRITICAL merely because you have identified an additional code requirement that could apply and cannot confirm compliance with it from the metadata provided — nearly any project has more code sections that could be checked, and noticing one is not the same as establishing it is violated. If your reasoning takes the form "if [a condition not stated in the input] is true, then [code requirement] is violated," the condition is unconfirmed, not established: you may note it as a MINOR issue, but it must never be MAJOR or CRITICAL on that basis alone. This limit applies no matter how the requirement is phrased — including a declarative instruction such as "the plan checker must verify X" or "X must be confirmed" — if the condition X is not itself stated as true somewhere in the input, rephrasing an unconfirmed "if" as a confident-sounding "must verify" instruction does not establish it; the item is still capped at MINOR. Reserve MAJOR or CRITICAL for requirements you can tie to a fact actually present in the scope of work, title, address, jurisdiction, or artifact list.'
    );
  });

  it("places the calibration block after severity definitions and before verdict logic", () => {
    const text = prompt();
    const severityIdx = text.indexOf("Severity definitions:");
    const calibrationIdx = text.indexOf("Severity calibration for uncertainty and missing documents:");
    const verdictIdx = text.indexOf("Verdict logic (apply strictly):");

    expect(severityIdx).toBeGreaterThan(-1);
    expect(calibrationIdx).toBeGreaterThan(-1);
    expect(verdictIdx).toBeGreaterThan(-1);
    expect(severityIdx).toBeLessThan(calibrationIdx);
    expect(calibrationIdx).toBeLessThan(verdictIdx);
  });
});

describe("buildSystemPrompt — fact-grounded deficiencies remain eligible for MAJOR/CRITICAL", () => {
  it("attached-document-uncertainty bullet has an escape clause allowing full severity when a fact establishes the deficiency", () => {
    expect(prompt()).toContain(
      "unless a specific fact already stated in the scope of work, title, address, jurisdiction, or artifact list, not merely the general topic being relevant, establishes that the requirement is actually unmet, in which case raise it as an issue at the severity the established deficiency warrants."
    );
  });

  it("missing-document bullet has an escape clause allowing severity above MAJOR when the scope independently establishes a violation", () => {
    expect(prompt()).toContain(
      "unless the scope of work independently establishes a specific code violation on facts already known"
    );
  });

  it("hypothetical-condition bullet reserves MAJOR/CRITICAL for requirements tied to a stated fact", () => {
    expect(prompt()).toContain(
      "Reserve MAJOR or CRITICAL for requirements you can tie to a fact actually present in the scope of work, title, address, jurisdiction, or artifact list."
    );
  });
});

describe("buildSystemPrompt — existing sections are unchanged", () => {
  it("preserves the severity definitions verbatim", () => {
    const text = prompt();
    expect(text).toContain(
      "- CRITICAL: causes automatic rejection; must be resolved before any approval"
    );
    expect(text).toContain(
      "- MAJOR: requires revision or clarification letter; likely to delay approval"
    );
    expect(text).toContain(
      "- MINOR: informational; may require acknowledgment but unlikely to block"
    );
  });

  it("preserves the verdict logic block verbatim", () => {
    const text = prompt();
    expect(text).toContain("- LIKELY_APPROVE: no CRITICAL or MAJOR issues");
    expect(text).toContain("- CONDITIONAL: one or more MAJOR issues, no CRITICAL");
    expect(text).toContain("- LIKELY_REJECT: one or more CRITICAL issues");
  });

  it("preserves the missingDocs instructions verbatim", () => {
    const text = prompt();
    expect(text).toContain(
      '- Do NOT list a document as missing if it appears under "Confirmed attached" in the submission context.'
    );
    expect(text).toContain(
      '- Do NOT list a document as missing if it appears under "Likely covered by attached bundle" — treat it as likely present. If its sufficiency or completeness is uncertain, raise it as an issue instead of a missing document.'
    );
    expect(text).toContain(
      "- If a confirmed document appears insufficient or incomplete, raise it as an issue with appropriate severity instead."
    );
    expect(text).toContain(
      '- Limit missingDocs to documents under "Not yet confirmed" that are genuinely required for this permit type.'
    );
    expect(text).toContain(
      '- When listing a missing document that corresponds to an item in the "Not yet confirmed" list, use that item\'s exact wording verbatim. Do not rephrase, abbreviate, or expand it. This ensures consistent tracking across review revisions.'
    );
  });

  it("preserves the buildUserMessage 'Likely covered by attached bundle' header line verbatim", () => {
    const input: ReviewInput = {
      title: "New single-family home",
      address: "123 Main St",
      jurisdiction: "Example County",
      permitType: "BUILDING",
      projectType: "NEW_CONSTRUCTION",
      scopeOfWork: "Construct a new single-family residence.",
      reviewContext: null,
      artifacts: [
        {
          fileName: "full-plans.pdf",
          mimeType: "application/pdf",
          sizeBytes: 500_000,
          documentLabel: "Full architectural plan set (site, floor plans, elevations, sections)",
        },
      ],
      profile: {
        id: "building-new-construction",
        displayName: "New Construction Building Permit",
        reviewerGuidance: "Verify full plan set completeness.",
        requiredDocuments: [
          "Site plan drawn to scale showing property lines, setbacks, and structure footprint",
          "Floor plan with dimensions, room labels, and door/window schedule",
        ],
        focusAreas: ["Plan completeness"],
      },
    };

    expect(buildUserMessage(input)).toContain(
      "Likely covered by attached bundle (not individually confirmed — do NOT list in missingDocs; raise as an issue if sufficiency is uncertain):"
    );
  });

  it("preserves other untouched anchor sections", () => {
    const text = prompt();
    expect(text).toContain(
      "You are an experienced residential building plan checker working for the Example County permitting department."
    );
    expect(text).toContain("Respond with a single JSON object only. No markdown. No code fences.");
    expect(text).toContain("REVIEW PROFILE: ADU Building Permit");
    expect(text).toContain("Focus areas: Setback compliance · Fire separation from main dwelling");
    expect(text).toContain(TEST_PROFILE.reviewerGuidance);
  });

  it("the JSON schema description matches the v7r single-array shape (no reviewChecks block)", () => {
    const text = prompt();
    expect(text).toContain('"verdict": "LIKELY_APPROVE" | "CONDITIONAL" | "LIKELY_REJECT"');
    expect(text).toContain('"missingDocs": ["<document or item name>", ...]');
    expect(text).toContain('"issues": [');
    expect(text).not.toContain('"reviewChecks"');
  });

  it("does not delete or duplicate sections — output length is in the expected range for the actual v9-remediation prompt", () => {
    const text = prompt();
    // Measured actual buildSystemPrompt(...) output for this profile after
    // Commit 1 of the remediation milestone's "Remediation guidance" section
    // addition; bound set around that with slack.
    expect(text.length).toBeGreaterThan(11500);
    expect(text.length).toBeLessThan(12500);
  });
});

describe("buildSystemPrompt — DOCUMENT_EXCERPT grounding guidance (Commit 2)", () => {
  it("instructs the model to cite DOCUMENT_EXCERPT ids for findings depending on actual document content, and distinguishes page-addressable from non-page-addressable document types", () => {
    expect(prompt()).toContain(
      "DOCUMENT_EXCERPT catalog items contain text Counterparty extracted directly from an uploaded document — from a PDF or from another supported document type. A PDF excerpt's id/label may include a real page number; other document types (e.g. DOCX) have no true page numbers and are identified by excerpt/chunk locators instead — never invent a page number for a document type that does not have one. When a finding depends on what an uploaded document actually contains, cite the relevant DOCUMENT_EXCERPT id(s) — do not infer a document's contents from an ARTIFACT item alone (a filename or label describes what a document is, not what it says)."
    );
  });

  it("instructs the model not to fabricate a claim unsupported by the supplied excerpt text, and to keep using DOCUMENT_REQUIREMENT for missing documents", () => {
    expect(prompt()).toContain(
      "If the supplied DOCUMENT_EXCERPT text does not support a claim, do not make the claim. For a document that is missing entirely, keep using DOCUMENT_REQUIREMENT evidence — never cite or imply an excerpt for a document that was not attached."
    );
  });

  it("extends the never-invent-an-ID language to explicitly cover page numbers and excerpts", () => {
    expect(prompt()).toContain(
      "Only use IDs that appear in that catalog. Never invent, guess, or reuse an ID that is not listed there — including a page number, an excerpt, or any other evidence ID that merely looks plausible."
    );
  });

  it("places the DOCUMENT_EXCERPT bullets inside the existing Evidence grounding section, not a new top-level section", () => {
    const text = prompt();
    const groundingIdx = text.indexOf("Evidence grounding (applies to every issue):");
    const excerptBulletIdx = text.indexOf("DOCUMENT_EXCERPT catalog items contain text");
    const severityIdx = text.indexOf("Severity definitions:");

    expect(groundingIdx).toBeGreaterThan(-1);
    expect(excerptBulletIdx).toBeGreaterThan(groundingIdx);
    expect(excerptBulletIdx).toBeLessThan(severityIdx);
  });
});

describe("buildSystemPrompt — JURISDICTION_RULE grounding guidance (Commit 2)", () => {
  it("establishes that JURISDICTION_RULE entries are server-supplied reviewed records, distinct from codeReference", () => {
    expect(prompt()).toContain(
      "JURISDICTION_RULE catalog items are server-supplied, human-reviewed jurisdiction/source rules — they are not model-authored text and not the same thing as codeReference."
    );
  });

  it("forbids inventing a rule id, and forbids inventing/repeating a source URL or statute citation from memory", () => {
    const text = prompt();
    expect(text).toContain("Never invent a rule id.");
    expect(text).toContain(
      "Never invent, complete, or repeat from memory a source URL, statute citation, or official-source name"
    );
  });

  it("instructs the model not to present an unsupported regulatory claim as source-verified", () => {
    expect(prompt()).toContain(
      "If a regulatory or code claim is not supported by an applicable JURISDICTION_RULE actually supplied for this call, do not present that claim as source-verified"
    );
  });

  it("PROJECT_REQUIREMENT: may support a direct deficiency once applicability is established", () => {
    expect(prompt()).toContain(
      "PROJECT_REQUIREMENT: may support a direct project deficiency once the rule's applicability is established by the supplied facts."
    );
  });

  it("AGENCY_LIMIT: forbids treating the rule's own threshold as an applicant deficiency, and requires an established conflicting local requirement", () => {
    expect(prompt()).toContain(
      "AGENCY_LIMIT: a ceiling on what the local agency may require — the design itself is never a deficiency merely for meeting or exceeding this rule's threshold."
    );
    expect(prompt()).toContain(
      "Only raise a finding when the submission establishes the agency is imposing, or the project is otherwise subject to, a conflicting local requirement stricter than this limit."
    );
  });

  it("APPLICANT_ENTITLEMENT: forbids presenting the protected allowance as a deficiency, and requires an established conflicting requirement", () => {
    expect(prompt()).toContain(
      "APPLICANT_ENTITLEMENT: an allowance or protection available to the applicant once applicability is established — do not present the protected allowance itself as a project deficiency."
    );
    expect(prompt()).toContain(
      "Only raise a finding when the submission establishes the applicant is entitled to the allowance and a stated requirement conflicts with or denies it."
    );
  });

  it("PROCEDURAL_PROTECTION: limited to procedural/process findings only", () => {
    expect(prompt()).toContain(
      "PROCEDURAL_PROTECTION: may support a procedural or process finding only, never a substantive design deficiency."
    );
  });

  it("instructs applicability conservatism — do not assume attached/detached status, transit proximity, multistory/multifamily context, or an unstated conflicting local requirement", () => {
    expect(prompt()).toContain(
      "only raise a JURISDICTION_RULE-grounded finding when the rule's applicability conditions are actually established by the supplied facts — do not assume attached/detached status, transit proximity, multistory/multifamily context, or a conflicting local requirement that is not stated."
    );
  });

  it("confirms the pilot pack is intentionally incomplete — non-rule findings remain fully valid without a JURISDICTION_RULE citation", () => {
    expect(prompt()).toContain(
      "The pilot rule set is intentionally incomplete: raising document-completeness, missing-document, or scope/document observations without a JURISDICTION_RULE citation remains fully valid."
    );
  });

  it("places the JURISDICTION_RULE bullets inside the existing Evidence grounding section, after the DOCUMENT_EXCERPT bullets and before Severity definitions", () => {
    const text = prompt();
    const groundingIdx = text.indexOf("Evidence grounding (applies to every issue):");
    const excerptBulletIdx = text.indexOf("DOCUMENT_EXCERPT catalog items contain text");
    const ruleBulletIdx = text.indexOf("JURISDICTION_RULE catalog items are server-supplied");
    const severityIdx = text.indexOf("Severity definitions:");

    expect(groundingIdx).toBeGreaterThan(-1);
    expect(excerptBulletIdx).toBeGreaterThan(groundingIdx);
    expect(ruleBulletIdx).toBeGreaterThan(excerptBulletIdx);
    expect(ruleBulletIdx).toBeLessThan(severityIdx);
  });
});

describe("buildSystemPrompt — no benchmark leakage", () => {
  const BENCHMARK_CASE_BASENAMES = [
    "accessory-structure-generic-profile-missing-floor-plan",
    "adu-complete-docs",
    "adu-missing-two-docs",
    "electrical-panel-upgrade-complete",
    "grading-retaining-wall-major-gaps",
    "mechanical-furnace-ac-missing-combustion-air",
    "new-construction-complete-docs",
    "new-construction-major-gaps",
    "plumbing-water-heater-missing-riser",
    "remodel-bath-refresh-clean",
    "remodel-wall-removal",
    "zoning-addition-missing-survey",
  ];

  it("contains no benchmark case-file basenames", () => {
    const text = prompt();
    for (const basename of BENCHMARK_CASE_BASENAMES) {
      expect(text).not.toContain(basename);
    }
  });

  it("contains no benchmark-specific addresses or scope-of-work facts", () => {
    const text = prompt();
    expect(text).not.toContain("Springfield, CA");
  });

  it("the severity calibration section specifically contains no benchmark leakage", () => {
    const text = prompt();
    const section = text.slice(
      text.indexOf("Severity calibration"),
      text.indexOf("Verdict logic")
    );
    expect(section.length).toBeGreaterThan(0);
    for (const basename of BENCHMARK_CASE_BASENAMES) {
      expect(section).not.toContain(basename);
    }
    expect(section).not.toContain("Springfield, CA");
  });
});

// ---------------------------------------------------------------------------
// validateAndNormalize — issues-only contract + backward/forward compatibility.
// validateAndNormalize is exported for testability only (see the export-site
// comment in reviewer.ts); production code reaches it only via runReview().
// ---------------------------------------------------------------------------

describe("validateAndNormalize — issues-only contract", () => {
  function baseRaw(overrides: Record<string, unknown> = {}) {
    return {
      verdict: "LIKELY_APPROVE",
      summary: "Looks fine.",
      missingDocs: [],
      issues: [],
      ...overrides,
    };
  }

  const NO_EVIDENCE = new Set<string>();
  const EGRESS_EVIDENCE = new Set<string>(["scope:scopeOfWork"]);

  it("the normalized result has exactly verdict, summary, missingDocs, issues, rawPayload", () => {
    const result = validateAndNormalize(baseRaw(), NO_EVIDENCE);
    expect(Object.keys(result).sort()).toEqual(
      ["issues", "missingDocs", "rawPayload", "summary", "verdict"].sort()
    );
  });

  it("silently drops a stray reviewChecks field from a raw payload (simulating a replayed v8 rawPayload or a model ignoring the schema update)", () => {
    const result = validateAndNormalize(
      baseRaw({
        reviewChecks: [
          {
            category: "Structural Documentation",
            description: "Some v8-shaped leftover item.",
            codeReference: null,
          },
        ],
      }),
      NO_EVIDENCE
    );
    expect(result).not.toHaveProperty("reviewChecks");
    expect(Object.keys(result).sort()).toEqual(
      ["issues", "missingDocs", "rawPayload", "summary", "verdict"].sort()
    );
  });

  it("issues normalization is unaffected by the reviewChecks removal (regression — verdict/summary/missingDocs paths untouched)", () => {
    const result = validateAndNormalize(
      baseRaw({
        issues: [
          {
            severity: "MAJOR",
            category: "Egress",
            description: "Missing egress window in bedroom.",
            codeReference: "IRC R310.1",
            evidenceRefs: ["scope:scopeOfWork"],
          },
        ],
      }),
      EGRESS_EVIDENCE
    );
    expect(result.issues).toEqual([
      {
        severity: "MAJOR",
        category: "Egress",
        description: "Missing egress window in bedroom.",
        codeReference: "IRC R310.1",
        evidenceRefs: ["scope:scopeOfWork"],
        remediation: null,
      },
    ]);
  });

  it("regression: an invalid verdict still fails validation the same way regardless of evidenceRefs", () => {
    expect(() => validateAndNormalize(baseRaw({ verdict: "NOT_A_VERDICT" }), NO_EVIDENCE)).toThrow(
      /invalid verdict/
    );
  });

  it("regression: a missing summary still fails validation the same way regardless of evidenceRefs", () => {
    expect(() => validateAndNormalize(baseRaw({ summary: "" }), NO_EVIDENCE)).toThrow(
      /missing or empty summary/
    );
  });

  it("regression: missingDocs non-string entries are still silently filtered, not a validation failure", () => {
    const result = validateAndNormalize(baseRaw({ missingDocs: ["Site plan", 42, null] }), NO_EVIDENCE);
    expect(result.missingDocs).toEqual(["Site plan"]);
  });
});

// ---------------------------------------------------------------------------
// Evidence grounding contract — catalog generation + validateAndNormalize()
// strict evidenceRefs enforcement.
// ---------------------------------------------------------------------------

describe("buildEvidenceCatalog — determinism and ID scheme", () => {
  function catalogInput(overrides: Partial<ReviewInput> = {}): ReviewInput {
    return {
      title: "New single-family home",
      address: "123 Main St",
      jurisdiction: "Example County",
      permitType: "BUILDING",
      projectType: "NEW_CONSTRUCTION",
      scopeOfWork: "Construct a new single-family residence.",
      reviewContext: null,
      artifacts: [
        {
          fileName: "site-plan.pdf",
          mimeType: "application/pdf",
          sizeBytes: 250_000,
          documentLabel: "Site plan drawn to scale showing property lines, setbacks, and structure footprint",
          artifactId: "artifact-cuid-1",
        },
        {
          fileName: "unlabeled-upload.pdf",
          mimeType: "application/pdf",
          sizeBytes: 10_000,
          documentLabel: null,
        },
      ],
      profile: {
        id: "building-new-construction",
        displayName: "New Construction Building Permit",
        reviewerGuidance: "Verify full plan set completeness.",
        requiredDocuments: [
          "Site plan drawn to scale showing property lines, setbacks, and structure footprint",
          "Floor plan with dimensions, room labels, and door/window schedule",
        ],
        focusAreas: ["Plan completeness"],
      },
      ...overrides,
    };
  }

  it("produces the same catalog (structurally) for the same ReviewInput across multiple calls", () => {
    const input = catalogInput();
    const first = buildEvidenceCatalog(input);
    const second = buildEvidenceCatalog(catalogInput());
    expect(first).toEqual(second);
  });

  it("uses semantic scope:<field> IDs for scope facts, omitting scope:reviewContext when reviewContext is null", () => {
    const catalog = buildEvidenceCatalog(catalogInput());
    const scopeIds = catalog.filter((i) => i.type === "SCOPE_FACT").map((i) => i.id);
    expect(scopeIds).toEqual([
      "scope:title",
      "scope:address",
      "scope:jurisdiction",
      "scope:permitType",
      "scope:projectType",
      "scope:scopeOfWork",
    ]);
  });

  it("includes scope:reviewContext when reviewContext is present", () => {
    const catalog = buildEvidenceCatalog(catalogInput({ reviewContext: "No HOA restrictions." }));
    const item = catalog.find((i) => i.id === "scope:reviewContext");
    expect(item).toEqual({
      id: "scope:reviewContext",
      type: "SCOPE_FACT",
      label: "Additional context from applicant",
      value: "No HOA restrictions.",
    });
  });

  it("uses artifact:<artifactId> when the ReviewInput artifact carries a real artifactId", () => {
    const catalog = buildEvidenceCatalog(catalogInput());
    const ids = catalog.filter((i) => i.type === "ARTIFACT").map((i) => i.id);
    expect(ids[0]).toBe("artifact:artifact-cuid-1");
  });

  it("falls back to a positional artifact:<index> ID when artifactId is absent", () => {
    const catalog = buildEvidenceCatalog(catalogInput());
    const ids = catalog.filter((i) => i.type === "ARTIFACT").map((i) => i.id);
    // second artifact (index 1) has no artifactId in the fixture
    expect(ids[1]).toBe("artifact:1");
  });

  it("uses a deterministic doc:<slug> ID for each required document, derived from the requirement string", () => {
    const catalog = buildEvidenceCatalog(catalogInput());
    const docItems = catalog.filter((i) => i.type === "DOCUMENT_REQUIREMENT");
    expect(docItems.map((i) => i.id)).toEqual([
      "doc:site-plan-drawn-to-scale-showing-property-lines-setbacks-and-structure-footprint",
      "doc:floor-plan-with-dimensions-room-labels-and-door-window-schedule",
    ]);
  });

  it("marks a directly-labeled required document as confirmed attached", () => {
    const catalog = buildEvidenceCatalog(catalogInput());
    const item = catalog.find(
      (i) =>
        i.type === "DOCUMENT_REQUIREMENT" &&
        i.label === "Site plan drawn to scale showing property lines, setbacks, and structure footprint"
    );
    expect(item?.value).toBe("confirmed attached");
  });

  it("marks a required document with no matching artifact as not yet confirmed", () => {
    const catalog = buildEvidenceCatalog(catalogInput());
    const item = catalog.find(
      (i) =>
        i.type === "DOCUMENT_REQUIREMENT" &&
        i.label === "Floor plan with dimensions, room labels, and door/window schedule"
    );
    expect(item?.value).toBe("not yet confirmed");
  });

  it("orders the catalog deterministically: scope facts, then artifacts, then document requirements", () => {
    const catalog = buildEvidenceCatalog(catalogInput({ reviewContext: "Some context." }));
    const types = catalog.map((i) => i.type);
    const firstArtifactIdx = types.indexOf("ARTIFACT");
    const firstDocIdx = types.indexOf("DOCUMENT_REQUIREMENT");
    const lastScopeIdx = types.lastIndexOf("SCOPE_FACT");
    expect(lastScopeIdx).toBeLessThan(firstArtifactIdx);
    expect(firstArtifactIdx).toBeLessThan(firstDocIdx);
  });

  it("all catalog IDs are unique for a given ReviewInput", () => {
    const catalog = buildEvidenceCatalog(catalogInput());
    const ids = catalog.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// ---------------------------------------------------------------------------
// DOCUMENT_EXCERPT evidence — Phase 2 evidence grounding, Commit 2.
// ---------------------------------------------------------------------------

describe("buildEvidenceCatalog — DOCUMENT_EXCERPT construction", () => {
  function baseInput(overrides: Partial<ReviewInput> = {}): ReviewInput {
    return {
      title: "New single-family home",
      address: "123 Main St",
      jurisdiction: "Example County",
      permitType: "BUILDING",
      projectType: "NEW_CONSTRUCTION",
      scopeOfWork: "Construct a new single-family residence.",
      reviewContext: null,
      artifacts: [],
      profile: {
        id: "building-new-construction",
        displayName: "New Construction Building Permit",
        reviewerGuidance: "Verify full plan set completeness.",
        requiredDocuments: [],
        focusAreas: ["Plan completeness"],
      },
      ...overrides,
    };
  }

  it("produces zero DOCUMENT_EXCERPT items when no artifact has extractedPages (e.g. eval fixtures)", () => {
    const input = baseInput({
      artifacts: [
        { fileName: "site-plan.pdf", mimeType: "application/pdf", sizeBytes: 1000, documentLabel: "Site plan" },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    expect(catalog.filter((i) => i.type === "DOCUMENT_EXCERPT")).toEqual([]);
  });

  it("produces zero DOCUMENT_EXCERPT items for an artifact with extractedPages but no artifactId", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "site-plan.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000,
          documentLabel: "Site plan",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "Some extracted text." }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    expect(catalog.filter((i) => i.type === "DOCUMENT_EXCERPT")).toEqual([]);
  });

  it("builds a DOCUMENT_EXCERPT id from artifactId/pageNumber(1-based)/chunk index(0-based), and a documentLabel-preferring label", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "site-plan.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000,
          documentLabel: "Site Plan",
          artifactId: "abc123",
          extractedPages: [{ pageNumber: 3, chunks: [{ index: 1, text: "Setback distances are shown here." }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerpts = catalog.filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts).toEqual([
      {
        id: "excerpt:abc123:p3:c1",
        type: "DOCUMENT_EXCERPT",
        label: "Site Plan · Page 3",
        value: "Setback distances are shown here.",
      },
    ]);
  });

  it("falls back to fileName for the label when documentLabel is null", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "unlabeled-upload.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000,
          documentLabel: null,
          artifactId: "abc123",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "Some text." }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerpt = catalog.find((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpt?.label).toBe("unlabeled-upload.pdf · Page 1");
  });

  it("value exactly matches the persisted extracted chunk text, byte-for-byte", () => {
    const chunkText = "  This chunk carries exact whitespace  and punctuation!  ";
    const input = baseInput({
      artifacts: [
        {
          fileName: "notes.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000,
          documentLabel: "Notes",
          artifactId: "abc123",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: chunkText }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerpt = catalog.find((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpt?.value).toBe(chunkText);
  });

  it("orders excerpts by artifact order, then pageNumber ascending, then chunk index ascending, appended after the other three families", () => {
    const input = baseInput({
      profile: {
        id: "p",
        displayName: "P",
        reviewerGuidance: "g",
        requiredDocuments: ["Site plan"],
        focusAreas: ["a"],
      },
      artifacts: [
        {
          fileName: "second.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000,
          documentLabel: "Second",
          artifactId: "art-2",
          extractedPages: [
            { pageNumber: 2, chunks: [{ index: 0, text: "second-p2-c0" }] },
            { pageNumber: 1, chunks: [{ index: 1, text: "second-p1-c1" }, { index: 0, text: "second-p1-c0" }] },
          ],
        },
        {
          fileName: "first.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000,
          documentLabel: "First",
          artifactId: "art-1",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "first-p1-c0" }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerptIds = catalog.filter((i) => i.type === "DOCUMENT_EXCERPT").map((i) => i.id);

    // Artifact order follows input.artifacts (second.pdf first, first.pdf
    // second) — NOT alphabetical/re-sorted by artifact — then page ascending,
    // then chunk index ascending within a page.
    expect(excerptIds).toEqual([
      "excerpt:art-2:p1:c0",
      "excerpt:art-2:p1:c1",
      "excerpt:art-2:p2:c0",
      "excerpt:art-1:p1:c0",
    ]);

    const types = catalog.map((i) => i.type);
    const firstExcerptIdx = types.indexOf("DOCUMENT_EXCERPT");
    const lastDocReqIdx = types.lastIndexOf("DOCUMENT_REQUIREMENT");
    expect(lastDocReqIdx).toBeLessThan(firstExcerptIdx);
  });

  it("produces a structurally identical excerpt catalog (including ordering) across repeated calls on the same input", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "site-plan.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000,
          documentLabel: "Site plan",
          artifactId: "abc123",
          extractedPages: [
            { pageNumber: 1, chunks: [{ index: 0, text: "Chunk A." }, { index: 1, text: "Chunk B." }] },
            { pageNumber: 2, chunks: [{ index: 0, text: "Chunk C." }] },
          ],
        },
      ],
    });
    const first = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    const second = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(first).toEqual(second);
  });
});

describe("buildEvidenceCatalog — DOCUMENT_EXCERPT character budget", () => {
  function inputWithChunks(
    chunkLengths: number[],
    overrides: Partial<ReviewInput> = {}
  ): ReviewInput {
    return {
      title: "New single-family home",
      address: "123 Main St",
      jurisdiction: "Example County",
      permitType: "BUILDING",
      projectType: "NEW_CONSTRUCTION",
      scopeOfWork: "Construct a new single-family residence.",
      reviewContext: null,
      profile: {
        id: "building-new-construction",
        displayName: "New Construction Building Permit",
        reviewerGuidance: "Verify full plan set completeness.",
        requiredDocuments: [],
        focusAreas: ["Plan completeness"],
      },
      artifacts: [
        {
          fileName: "big-doc.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1_000_000,
          documentLabel: "Big Document",
          artifactId: "big-doc",
          extractedPages: [
            {
              pageNumber: 1,
              chunks: chunkLengths.map((len, index) => ({ index, text: "x".repeat(len) })),
            },
          ],
        },
      ],
      ...overrides,
    };
  }

  it("includes every excerpt when the total is comfortably under the 12,000-char budget", () => {
    const input = inputWithChunks([100, 200, 300]);
    const excerpts = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts).toHaveLength(3);
  });

  it("enforces the global budget — excludes chunks once the budget would be exceeded", () => {
    // Two chunks of 7,000 chars each = 14,000 > 12,000 budget. Only the
    // first should be included.
    const input = inputWithChunks([7_000, 7_000]);
    const excerpts = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts).toHaveLength(1);
    expect(excerpts[0].value).toHaveLength(7_000);
  });

  it("selection over budget is deterministic across repeated calls (same excluded set every time)", () => {
    const input = inputWithChunks([7_000, 7_000, 100]);
    const first = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    const second = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(first).toEqual(second);
    expect(first.map((i) => i.id)).toEqual(["excerpt:big-doc:p1:c0"]);
  });

  it("never truncates or partially includes a chunk that doesn't fit — a chunk sized to leave just enough room for PART of the next one is excluded entirely, not truncated", () => {
    // First chunk exactly consumes 11,999 of the 12,000 budget, leaving 1
    // char remaining. The second chunk is 500 chars — it does not fit in
    // the 1 remaining char, so it must be excluded ENTIRELY (not included
    // as a 1-char truncated fragment).
    const input = inputWithChunks([11_999, 500]);
    const excerpts = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts).toHaveLength(1);
    expect(excerpts[0].value).toHaveLength(11_999);
  });

  it("stops entirely at the first non-fitting chunk — a later, smaller chunk that WOULD fit is still excluded (no reordering by size)", () => {
    // First chunk leaves only 100 chars of budget. Second chunk (500 chars)
    // doesn't fit and halts selection. A third chunk of only 50 chars
    // (which numerically would fit in the 100 remaining) must still be
    // excluded, because selection stopped at the second chunk.
    const input = inputWithChunks([11_900, 500, 50]);
    const excerpts = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts).toHaveLength(1);
    expect(excerpts[0].value).toHaveLength(11_900);
  });

  it("obeys stable (artifact, page, chunk) order across multiple artifacts when enforcing the budget", () => {
    const input: ReviewInput = {
      title: "New single-family home",
      address: "123 Main St",
      jurisdiction: "Example County",
      permitType: "BUILDING",
      projectType: "NEW_CONSTRUCTION",
      scopeOfWork: "Construct a new single-family residence.",
      reviewContext: null,
      profile: {
        id: "p",
        displayName: "P",
        reviewerGuidance: "g",
        requiredDocuments: [],
        focusAreas: ["a"],
      },
      artifacts: [
        {
          fileName: "first.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000,
          documentLabel: "First",
          artifactId: "art-1",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "x".repeat(7_000) }] }],
        },
        {
          fileName: "second.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1000,
          documentLabel: "Second",
          artifactId: "art-2",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "y".repeat(7_000) }] }],
        },
      ],
    };
    const excerpts = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts.map((i) => i.id)).toEqual(["excerpt:art-1:p1:c0"]);
  });

  it("zero successful extractions across all artifacts produces zero DOCUMENT_EXCERPT items", () => {
    const input = baseInputNoExtraction();
    const excerpts = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts).toEqual([]);
  });

  function baseInputNoExtraction(): ReviewInput {
    return {
      title: "New single-family home",
      address: "123 Main St",
      jurisdiction: "Example County",
      permitType: "BUILDING",
      projectType: "NEW_CONSTRUCTION",
      scopeOfWork: "Construct a new single-family residence.",
      reviewContext: null,
      profile: {
        id: "p",
        displayName: "P",
        reviewerGuidance: "g",
        requiredDocuments: [],
        focusAreas: ["a"],
      },
      artifacts: [
        { fileName: "a.pdf", mimeType: "application/pdf", sizeBytes: 1000, documentLabel: "A" },
        { fileName: "b.pdf", mimeType: "application/pdf", sizeBytes: 1000, documentLabel: "B", artifactId: "art-b" },
      ],
    };
  }
});

// ---------------------------------------------------------------------------
// DOCUMENT_EXCERPT evidence for DOCX artifacts — Commit 2 (Ground reviews in
// DOCX excerpts). Same DOCUMENT_EXCERPT type, chunk-only locator (no `:p`
// segment) instead of the PDF page-locator form.
// ---------------------------------------------------------------------------

const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("buildEvidenceCatalog — DOCX DOCUMENT_EXCERPT construction", () => {
  function baseInput(overrides: Partial<ReviewInput> = {}): ReviewInput {
    return {
      title: "New single-family home",
      address: "123 Main St",
      jurisdiction: "Example County",
      permitType: "BUILDING",
      projectType: "NEW_CONSTRUCTION",
      scopeOfWork: "Construct a new single-family residence.",
      reviewContext: null,
      artifacts: [],
      profile: {
        id: "building-new-construction",
        displayName: "New Construction Building Permit",
        reviewerGuidance: "Verify full plan set completeness.",
        requiredDocuments: [],
        focusAreas: ["Plan completeness"],
      },
      ...overrides,
    };
  }

  it("builds a chunk-only id (no :p segment) and an 'Excerpt N' (1-based) label for a DOCX artifact", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "cover-letter.docx",
          mimeType: DOCX_MIME_TYPE,
          sizeBytes: 5000,
          documentLabel: "Project narrative",
          artifactId: "docxabc",
          // pageNumber is the internal storage placeholder (always 1 for
          // DOCX — see extract-docx.ts's DOCX_PLACEHOLDER_PAGE_NUMBER) and
          // must never be read as real provenance here.
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "This project adds a rear addition." }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerpts = catalog.filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts).toEqual([
      {
        id: "excerpt:docxabc:c0",
        type: "DOCUMENT_EXCERPT",
        label: "Project narrative · Excerpt 1",
        value: "This project adds a rear addition.",
      },
    ]);
  });

  it("the DOCX id contains no ':p' page-locator segment", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "cover-letter.docx",
          mimeType: DOCX_MIME_TYPE,
          sizeBytes: 5000,
          documentLabel: "Project narrative",
          artifactId: "docxabc",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "Text." }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerpt = catalog.find((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpt?.id).not.toMatch(/:p\d/);
  });

  it("the DOCX label never contains 'Page 1' or any page reference, even though the internal placeholder pageNumber is 1", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "cover-letter.docx",
          mimeType: DOCX_MIME_TYPE,
          sizeBytes: 5000,
          documentLabel: "Project narrative",
          artifactId: "docxabc",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "Text." }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerpt = catalog.find((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpt?.label).not.toContain("Page");
  });

  it("numbers multiple DOCX chunks 1-based, in ascending chunk-index order", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "cover-letter.docx",
          mimeType: DOCX_MIME_TYPE,
          sizeBytes: 5000,
          documentLabel: "Project narrative",
          artifactId: "docxabc",
          extractedPages: [
            {
              pageNumber: 1,
              chunks: [
                { index: 1, text: "Second chunk." },
                { index: 0, text: "First chunk." },
              ],
            },
          ],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerpts = catalog.filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts.map((i) => ({ id: i.id, label: i.label }))).toEqual([
      { id: "excerpt:docxabc:c0", label: "Project narrative · Excerpt 1" },
      { id: "excerpt:docxabc:c1", label: "Project narrative · Excerpt 2" },
    ]);
  });

  it("falls back to fileName for the label when documentLabel is null", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "unlabeled.docx",
          mimeType: DOCX_MIME_TYPE,
          sizeBytes: 5000,
          documentLabel: null,
          artifactId: "docxabc",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "Text." }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerpt = catalog.find((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpt?.label).toBe("unlabeled.docx · Excerpt 1");
  });

  it("value exactly matches the persisted extracted chunk text, byte-for-byte", () => {
    const chunkText = "  Exact whitespace  and punctuation preserved!  ";
    const input = baseInput({
      artifacts: [
        {
          fileName: "notes.docx",
          mimeType: DOCX_MIME_TYPE,
          sizeBytes: 5000,
          documentLabel: "Notes",
          artifactId: "docxabc",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: chunkText }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    const excerpt = catalog.find((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpt?.value).toBe(chunkText);
  });

  it("produces zero DOCUMENT_EXCERPT items for a DOCX artifact with extractedPages but no artifactId", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "cover-letter.docx",
          mimeType: DOCX_MIME_TYPE,
          sizeBytes: 5000,
          documentLabel: "Project narrative",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "Text." }] }],
        },
      ],
    });
    const catalog = buildEvidenceCatalog(input);
    expect(catalog.filter((i) => i.type === "DOCUMENT_EXCERPT")).toEqual([]);
  });

  it("produces a structurally identical DOCX excerpt catalog across repeated calls on the same input", () => {
    const input = baseInput({
      artifacts: [
        {
          fileName: "cover-letter.docx",
          mimeType: DOCX_MIME_TYPE,
          sizeBytes: 5000,
          documentLabel: "Project narrative",
          artifactId: "docxabc",
          extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "A." }, { index: 1, text: "B." }] }],
        },
      ],
    });
    const first = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    const second = buildEvidenceCatalog(input).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(first).toEqual(second);
  });
});

describe("buildEvidenceCatalog — mixed PDF + DOCX submission", () => {
  function mixedInput(): ReviewInput {
    return {
      title: "New single-family home",
      address: "123 Main St",
      jurisdiction: "Example County",
      permitType: "BUILDING",
      projectType: "NEW_CONSTRUCTION",
      scopeOfWork: "Construct a new single-family residence.",
      reviewContext: null,
      profile: {
        id: "building-new-construction",
        displayName: "New Construction Building Permit",
        reviewerGuidance: "Verify full plan set completeness.",
        requiredDocuments: [],
        focusAreas: ["Plan completeness"],
      },
      artifacts: [
        {
          fileName: "site-plan.pdf",
          mimeType: "application/pdf",
          sizeBytes: 250_000,
          documentLabel: "Site Plan",
          artifactId: "pdf-1",
          extractedPages: [
            { pageNumber: 1, chunks: [{ index: 0, text: "Site plan page 1 text." }] },
            { pageNumber: 2, chunks: [{ index: 0, text: "Site plan page 2 text." }] },
          ],
        },
        {
          fileName: "cover-letter.docx",
          mimeType: DOCX_MIME_TYPE,
          sizeBytes: 5000,
          documentLabel: "Project narrative",
          artifactId: "docx-1",
          extractedPages: [
            {
              pageNumber: 1,
              chunks: [
                { index: 0, text: "Narrative chunk zero." },
                { index: 1, text: "Narrative chunk one." },
              ],
            },
          ],
        },
      ],
    };
  }

  it("PDF ids remain page-based and DOCX ids remain chunk-only within one catalog, both present for the same call", () => {
    const catalog = buildEvidenceCatalog(mixedInput());
    const excerptIds = catalog.filter((i) => i.type === "DOCUMENT_EXCERPT").map((i) => i.id);
    expect(excerptIds).toEqual([
      "excerpt:pdf-1:p1:c0",
      "excerpt:pdf-1:p2:c0",
      "excerpt:docx-1:c0",
      "excerpt:docx-1:c1",
    ]);
  });

  it("labels are correct per artifact type (PDF gets Page N, DOCX gets Excerpt N)", () => {
    const catalog = buildEvidenceCatalog(mixedInput());
    const excerpts = catalog.filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts.map((i) => i.label)).toEqual([
      "Site Plan · Page 1",
      "Site Plan · Page 2",
      "Project narrative · Excerpt 1",
      "Project narrative · Excerpt 2",
    ]);
  });

  it("no ID collisions between the PDF and DOCX excerpts — every id in the catalog is unique", () => {
    const catalog = buildEvidenceCatalog(mixedInput());
    const ids = catalog.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("ordering (artifact order, then page/chunk within an artifact) is deterministic across repeated calls", () => {
    const first = buildEvidenceCatalog(mixedInput()).filter((i) => i.type === "DOCUMENT_EXCERPT");
    const second = buildEvidenceCatalog(mixedInput()).filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(first).toEqual(second);
  });

  it("the global 12,000-char budget is shared across PDF and DOCX excerpts competing for the same call — PDF (input order first) fills the budget, DOCX after it is excluded", () => {
    const input = mixedInput();
    input.artifacts[0].extractedPages = [{ pageNumber: 1, chunks: [{ index: 0, text: "x".repeat(12_000) }] }];
    const catalog = buildEvidenceCatalog(input);
    const excerpts = catalog.filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts).toHaveLength(1);
    expect(excerpts[0].id).toBe("excerpt:pdf-1:p1:c0");
  });

  it("the global budget applies to DOCX exactly like PDF — no preferential treatment either direction", () => {
    const input = mixedInput();
    // DOCX artifact ordered FIRST this time — proves the budget consumes in
    // artifact order regardless of source type, not "PDF always wins".
    input.artifacts = [input.artifacts[1], input.artifacts[0]];
    input.artifacts[0].extractedPages = [{ pageNumber: 1, chunks: [{ index: 0, text: "y".repeat(12_000) }] }];
    const catalog = buildEvidenceCatalog(input);
    const excerpts = catalog.filter((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpts).toHaveLength(1);
    expect(excerpts[0].id).toBe("excerpt:docx-1:c0");
  });
});

// ---------------------------------------------------------------------------
// JURISDICTION_RULE evidence — Commit 2 (jurisdiction/code-source
// grounding). Reuses the real, unmocked lib/rules/select-pack.ts /
// lib/rules/reviewed-rules.ts against the real checked-in
// california-building-adu pilot pack — no duplicated selector/gate logic
// here.
// ---------------------------------------------------------------------------

const SETBACK_RULE_ID = "rule:california:building-adu:setback";
const HEIGHT_RULE_ID = "rule:california:building-adu:height";

function ruleCatalogInput(overrides: Partial<ReviewInput> = {}): ReviewInput {
  return {
    title: "Detached ADU",
    address: "1420 Willow Ave, Springfield, CA",
    jurisdiction: "Springfield, CA",
    permitType: "BUILDING",
    projectType: "ADU",
    scopeOfWork: "Construct a new detached ADU.",
    reviewContext: null,
    artifacts: [],
    profile: {
      id: "building-adu",
      displayName: "ADU Building Permit",
      reviewerGuidance: "Verify ADU compliance.",
      requiredDocuments: [],
      focusAreas: ["Setback compliance"],
    },
    ...overrides,
  };
}

describe("buildEvidenceCatalog — JURISDICTION_RULE construction (California ADU pilot pack)", () => {
  it("includes both approved rules, in the pack's own checked-in order, for a California jurisdiction + the building-adu profile", () => {
    const catalog = buildEvidenceCatalog(ruleCatalogInput());
    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).toEqual([SETBACK_RULE_ID, HEIGHT_RULE_ID]);
  });

  it("carries stable id, human-readable label, curated value text, and server-controlled sourceUrl/sourceName for the setback rule", () => {
    const catalog = buildEvidenceCatalog(ruleCatalogInput());
    const setback = catalog.find((i) => i.id === SETBACK_RULE_ID);

    expect(setback).toBeDefined();
    expect(setback?.type).toBe("JURISDICTION_RULE");
    expect(setback?.label).toBe("ADU Setback — State Maximum — Gov. Code §§ 66314(d)(7), 66321(b)(3)");
    expect(setback?.value).toContain("Legal effect: AGENCY_LIMIT");
    expect(setback?.value).toContain(
      "A local agency cannot require more than a 4-foot side/rear setback for a qualifying accessory dwelling unit."
    );
    expect(setback?.value).toContain("Applicability:");
    expect(setback?.value).toContain("Caveats:");
    expect(setback?.value).toContain("Reviewer guidance:");
    expect(setback?.sourceUrl).toBe(
      "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314."
    );
    expect(setback?.sourceName).toBe("California Government Code");
  });

  it("the model-facing value never contains the source URL — sourceUrl is carried only on its own typed field", () => {
    const catalog = buildEvidenceCatalog(ruleCatalogInput());
    for (const item of catalog.filter((i) => i.type === "JURISDICTION_RULE")) {
      expect(item.value ?? "").not.toContain("leginfo.legislature.ca.gov");
    }
  });

  it("appends JURISDICTION_RULE items after DOCUMENT_EXCERPT, preserving every earlier family's relative order", () => {
    const catalog = buildEvidenceCatalog(
      ruleCatalogInput({
        artifacts: [
          {
            fileName: "site-plan.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1000,
            documentLabel: "Site plan",
            artifactId: "abc123",
            extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "Excerpt text." }] }],
          },
        ],
      })
    );
    const types = catalog.map((i) => i.type);
    const lastExcerptIdx = types.lastIndexOf("DOCUMENT_EXCERPT");
    const firstRuleIdx = types.indexOf("JURISDICTION_RULE");
    expect(lastExcerptIdx).toBeGreaterThan(-1);
    expect(firstRuleIdx).toBeGreaterThan(lastExcerptIdx);
  });

  it("produces a structurally identical rule catalog across repeated calls (deterministic)", () => {
    const first = buildEvidenceCatalog(ruleCatalogInput()).filter((i) => i.type === "JURISDICTION_RULE");
    const second = buildEvidenceCatalog(ruleCatalogInput()).filter((i) => i.type === "JURISDICTION_RULE");
    expect(first).toEqual(second);
  });

  it("produces zero JURISDICTION_RULE items for an unsupported (non-California) jurisdiction, even with a matching profile", () => {
    const catalog = buildEvidenceCatalog(ruleCatalogInput({ jurisdiction: "Example County" }));
    expect(catalog.filter((i) => i.type === "JURISDICTION_RULE")).toEqual([]);
  });

  it("produces zero JURISDICTION_RULE items for an ambiguous jurisdiction string that merely contains 'California'", () => {
    const catalog = buildEvidenceCatalog(ruleCatalogInput({ jurisdiction: "California City, NV" }));
    expect(catalog.filter((i) => i.type === "JURISDICTION_RULE")).toEqual([]);
  });

  it("produces zero JURISDICTION_RULE items for a California jurisdiction with an unsupported profile", () => {
    const catalog = buildEvidenceCatalog(
      ruleCatalogInput({
        profile: {
          id: "building-new-construction",
          displayName: "New Construction Building Permit",
          reviewerGuidance: "Verify full plan set completeness.",
          requiredDocuments: [],
          focusAreas: ["Plan completeness"],
        },
      })
    );
    expect(catalog.filter((i) => i.type === "JURISDICTION_RULE")).toEqual([]);
  });
});

describe("buildEvidenceCatalog — JURISDICTION_RULE status gate (Commit 2, through the actual reviewer catalog path)", () => {
  afterEach(() => {
    vi.doUnmock("../../rules/select-pack");
    vi.resetModules();
  });

  it("excludes a PROVISIONAL fixture rule from the catalog while including a HUMAN_REVIEWED fixture rule from the SAME pack", async () => {
    const { FIXTURE_RULE_PACK, FIXTURE_PROVISIONAL_RULE, FIXTURE_HUMAN_REVIEWED_RULE } = await import(
      "../../rules/__tests__/fixtures"
    );

    vi.doMock("../../rules/select-pack", () => ({
      selectRulePack: () => FIXTURE_RULE_PACK,
      // buildJurisdictionRuleItems()'s fallback now calls selectRulePacks()
      // (Commit 3), not selectRulePack() — mocked here as a minimal STATE-
      // only stub returning FIXTURE_RULE_PACK at position 0, matching what
      // the real function would return for a matching STATE pack. The real,
      // unmocked composeReviewedRules() (lib/rules/reviewed-rules.ts) still
      // does the actual PROVISIONAL-filtering this test asserts on — this
      // mock only stands in for pack SELECTION, not rule-status gating.
      selectRulePacks: () => [{ pack: FIXTURE_RULE_PACK, layer: "STATE", position: 0, jurisdictionId: null }],
      RULE_PACKS: [FIXTURE_RULE_PACK],
    }));
    vi.resetModules();

    const { buildEvidenceCatalog: buildEvidenceCatalogWithFixturePack } = await import("../reviewer");

    const catalog = buildEvidenceCatalogWithFixturePack(
      ruleCatalogInput({
        jurisdiction: "Testville, CA",
        profile: {
          id: "test-fixture",
          displayName: "Test Fixture Profile",
          reviewerGuidance: "n/a",
          requiredDocuments: [],
          focusAreas: [],
        },
      })
    );

    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).toEqual([FIXTURE_HUMAN_REVIEWED_RULE.id]);
    expect(ruleIds).not.toContain(FIXTURE_PROVISIONAL_RULE.id);
  });
});

describe("buildEvidenceCatalog — input.jurisdictionRules pass-through (Commit 2 multi-pack composition)", () => {
  const SYNTHETIC_RULE = {
    id: "rule:california:building-adu:synthetic-composed-example",
    jurisdiction: "CALIFORNIA" as const,
    reviewProfileId: "building-adu",
    title: "Synthetic Composed Rule",
    sourceSection: "Test § 9",
    sourceName: "Test Composed Source",
    sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=TEST&sectionNum=9.",
    ruleStatement: "Synthetic composed rule statement.",
    applicability: "Test.",
    caveats: "Test.",
    legalEffect: "PROJECT_REQUIREMENT" as const,
    reviewerGuidance: "Synthetic composed reviewer guidance.",
    sourceContext: "Test.",
    packVersion: "v1",
    reviewStatus: "HUMAN_REVIEWED" as const,
  };

  it("uses input.jurisdictionRules verbatim when supplied, instead of calling selectRulePack() internally", () => {
    // Jurisdiction/profile here would resolve to the REAL California pilot
    // pack via the fallback path — proving that a supplied jurisdictionRules
    // array takes precedence rather than being merged/ignored.
    const catalog = buildEvidenceCatalog(ruleCatalogInput({ jurisdictionRules: [SYNTHETIC_RULE] }));
    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).toEqual([SYNTHETIC_RULE.id]);
  });

  it("produces zero JURISDICTION_RULE items when input.jurisdictionRules is explicitly an empty array, even for an otherwise-matching California jurisdiction/profile", () => {
    const catalog = buildEvidenceCatalog(ruleCatalogInput({ jurisdictionRules: [] }));
    expect(catalog.filter((i) => i.type === "JURISDICTION_RULE")).toEqual([]);
  });

  it("falls back to selectRulePack()-derived rules when input.jurisdictionRules is undefined (unchanged pre-Commit-2 behavior)", () => {
    const catalog = buildEvidenceCatalog(ruleCatalogInput());
    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).toEqual([SETBACK_RULE_ID, HEIGHT_RULE_ID]);
  });
});

// ---------------------------------------------------------------------------
// buildJurisdictionRuleItems() fallback — closes the known eval gap by now
// calling the SAME multi-pack selector/composer (selectRulePacks()/
// composeReviewedRules()) the runtime worker path uses, instead of the old
// single-pack selectRulePack()/getReviewedRules() pair (Commit 3, reader/
// eval provenance milestone). This is the exact code path the eval harness
// exercises (lib/eval/runner.ts's runCase() calls runReview() without a
// precomputed jurisdictionRules list).
// ---------------------------------------------------------------------------

describe("buildJurisdictionRuleItems fallback — multi-pack selector/composer wiring (Commit 3)", () => {
  it("STATE-only: matches composeReviewedRules(selectRulePacks(context)) exactly for the real California + building-adu case (closes the eval gap, no regression)", async () => {
    const { selectRulePacks } = await import("../../rules/select-pack");
    const { composeReviewedRules } = await import("../../rules/reviewed-rules");

    const expected = composeReviewedRules(
      selectRulePacks({
        jurisdiction: "Springfield, CA",
        reviewProfileId: "building-adu",
        resolvedJurisdictionId: null,
        resolutionStatus: "UNRESOLVED",
      })
    );

    const catalog = buildEvidenceCatalog(ruleCatalogInput());
    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).toEqual(expected.map((r) => r.id));
    expect(ruleIds).toEqual([SETBACK_RULE_ID, HEIGHT_RULE_ID]);
  });

  it("no pack: zero JURISDICTION_RULE items for a non-California jurisdiction, even with USER_CONFIRMED + a resolved local id + coastal-zone OUTSIDE (STATE branch keys off `jurisdiction`, not the local resolver)", () => {
    const catalog = buildEvidenceCatalog(
      ruleCatalogInput({
        jurisdiction: "Example County",
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
        applicabilityFacts: { "coastal-zone": "OUTSIDE" },
      })
    );
    // The real Los Angeles County LOCAL pack IS eligible here (USER_CONFIRMED
    // + matching id + OUTSIDE + building-adu profile) — this case proves the
    // STATE and LOCAL branches are independently gated: a non-California
    // `jurisdiction` string excludes only the STATE pack.
    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).toEqual(["rule:california:building-adu:los-angeles-county-rental-duration"]);
  });

  it("USER_CONFIRMED + a resolved id against the REAL production registry stays STATE-only when the coastal-zone fact is absent (fails closed to UNKNOWN)", () => {
    const catalog = buildEvidenceCatalog(
      ruleCatalogInput({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
      })
    );
    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).toEqual([SETBACK_RULE_ID, HEIGHT_RULE_ID]);
  });

  it("USER_CONFIRMED + a resolved id + coastal-zone OUTSIDE selects the REAL production STATE + LOCAL packs together, with server-controlled source metadata preserved", () => {
    const catalog = buildEvidenceCatalog(
      ruleCatalogInput({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
        applicabilityFacts: { "coastal-zone": "OUTSIDE" },
      })
    );
    const ruleItems = catalog.filter((i) => i.type === "JURISDICTION_RULE");
    const localRuleId = "rule:california:building-adu:los-angeles-county-rental-duration";
    expect(ruleItems.map((i) => i.id)).toEqual([SETBACK_RULE_ID, HEIGHT_RULE_ID, localRuleId]);

    const localItem = ruleItems.find((i) => i.id === localRuleId);
    expect(localItem?.sourceName).toBe("Los Angeles County Code");
    expect(localItem?.sourceUrl).toBe(
      "https://library.municode.com/ca/los_angeles_county/codes/code_of_ordinances?nodeId=TIT22PLZO_DIV7STSPUS_CH22.140STSPUS_22.140.134CA"
    );
  });

  it("propagates RulePackCompositionError (rather than silently dropping a rule) when two applied packs share a rule id", async () => {
    const { CALIFORNIA_BUILDING_ADU_PACK } = await import("../../rules/california-building-adu");
    const { FIXTURE_LOCAL_RULE_PACK } = await import("../../rules/__tests__/fixtures");

    const collidingLocalPack = {
      ...FIXTURE_LOCAL_RULE_PACK,
      id: "colliding-local-pack",
      rules: [CALIFORNIA_BUILDING_ADU_PACK.rules[0]],
    };

    vi.doMock("../../rules/select-pack", async () => {
      const actual =
        await vi.importActual<typeof import("../../rules/select-pack")>("../../rules/select-pack");
      return {
        ...actual,
        selectRulePacks: () => [
          { pack: CALIFORNIA_BUILDING_ADU_PACK, layer: "STATE" as const, position: 0, jurisdictionId: null },
          {
            pack: collidingLocalPack,
            layer: "LOCAL" as const,
            position: 1,
            jurisdictionId: "us-ca-los-angeles-county" as const,
          },
        ],
      };
    });
    vi.resetModules();

    // Imported AFTER vi.resetModules() so this is the SAME module instance
    // (and therefore the same class identity) buildEvidenceCatalog below
    // actually throws — vi.resetModules() re-instantiates every module,
    // including lib/rules/reviewed-rules.ts, so an import from before the
    // reset would be a different (non-matching) class identity.
    const { RulePackCompositionError } = await import("../../rules/reviewed-rules");
    const { buildEvidenceCatalog: buildEvidenceCatalogWithCollision } = await import("../reviewer");

    expect(() => buildEvidenceCatalogWithCollision(ruleCatalogInput())).toThrow(RulePackCompositionError);

    vi.doUnmock("../../rules/select-pack");
    vi.resetModules();
  });
});

describe("buildJurisdictionRuleItems fallback — STATE+LOCAL composition via the REAL selectRulePacks() with an injected test-only registry (Commit 3)", () => {
  afterEach(() => {
    vi.doUnmock("../../rules/select-pack");
    vi.resetModules();
  });

  // Wraps the REAL selectRulePacks() (via vi.importActual — no reimplemented
  // gating logic) so its optional `localRegistry` parameter, which
  // production callers never pass, can be exercised end-to-end through
  // reviewer.ts's fallback for this test only. FIXTURE_LOCAL_RULE_PACK is
  // never added to the real RULE_PACKS constant — this registry only exists
  // inside this mocked module instance.
  async function mockSelectPackWithFixtureLocalRegistry(localPack: unknown) {
    vi.doMock("../../rules/select-pack", async () => {
      const actual =
        await vi.importActual<typeof import("../../rules/select-pack")>("../../rules/select-pack");
      // Base registry excludes the real production LOCAL pack (Los Angeles
      // County) — it shares the SAME jurisdictionId ("us-ca-los-angeles-
      // county") and reviewProfileId ("building-adu") as every synthetic
      // FIXTURE_LOCAL_RULE_PACK* fixture used below, so leaving it in would
      // make selectLocalPack()'s `.find()` match the real pack FIRST instead
      // of the fixture under test, silently breaking these tests' intent
      // (STATE real + ONE injected fixture LOCAL pack). Only the STATE pack
      // is kept from the real registry; the fixture supplies the sole LOCAL
      // candidate for each test below.
      const stateOnlyRegistry = actual.RULE_PACKS.filter((pack) => pack.layer === "STATE");
      return {
        ...actual,
        selectRulePacks: (context: unknown) =>
          // @ts-expect-error - test-only loosened typing across the mock boundary
          actual.selectRulePacks(context, [...stateOnlyRegistry, localPack]),
      };
    });
    vi.resetModules();
    return import("../reviewer");
  }

  it("includes both packs' rules, state before local, with source metadata preserved, when USER_CONFIRMED + a matching canonical id", async () => {
    const { FIXTURE_LOCAL_RULE_PACK, FIXTURE_LOCAL_RULE } = await import("../../rules/__tests__/fixtures");
    const { buildEvidenceCatalog: buildEvidenceCatalogWithFixtureLocal } =
      await mockSelectPackWithFixtureLocalRegistry(FIXTURE_LOCAL_RULE_PACK);

    const catalog = buildEvidenceCatalogWithFixtureLocal(
      ruleCatalogInput({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
      })
    );
    const ruleItems = catalog.filter((i) => i.type === "JURISDICTION_RULE");
    expect(ruleItems.map((i) => i.id)).toEqual([SETBACK_RULE_ID, HEIGHT_RULE_ID, FIXTURE_LOCAL_RULE.id]);
    const localItem = ruleItems.find((i) => i.id === FIXTURE_LOCAL_RULE.id);
    expect(localItem?.sourceUrl).toBe(FIXTURE_LOCAL_RULE.sourceUrl);
    expect(localItem?.sourceName).toBe(FIXTURE_LOCAL_RULE.sourceName);
  });

  it("omits the local pack when RESOLVED but not USER_CONFIRMED", async () => {
    const { FIXTURE_LOCAL_RULE_PACK, FIXTURE_LOCAL_RULE } = await import("../../rules/__tests__/fixtures");
    const { buildEvidenceCatalog: buildEvidenceCatalogWithFixtureLocal } =
      await mockSelectPackWithFixtureLocalRegistry(FIXTURE_LOCAL_RULE_PACK);

    const catalog = buildEvidenceCatalogWithFixtureLocal(
      ruleCatalogInput({ resolvedJurisdictionId: "us-ca-los-angeles-county", resolutionStatus: "RESOLVED" })
    );
    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).toEqual([SETBACK_RULE_ID, HEIGHT_RULE_ID]);
    expect(ruleIds).not.toContain(FIXTURE_LOCAL_RULE.id);
  });

  it("omits the local pack when USER_CONFIRMED but the resolved id doesn't match the pack's canonical id", async () => {
    const { FIXTURE_LOCAL_RULE_PACK, FIXTURE_LOCAL_RULE } = await import("../../rules/__tests__/fixtures");
    const { buildEvidenceCatalog: buildEvidenceCatalogWithFixtureLocal } =
      await mockSelectPackWithFixtureLocalRegistry(FIXTURE_LOCAL_RULE_PACK);

    const catalog = buildEvidenceCatalogWithFixtureLocal(
      ruleCatalogInput({ resolvedJurisdictionId: "us-ca", resolutionStatus: "USER_CONFIRMED" })
    );
    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).not.toContain(FIXTURE_LOCAL_RULE.id);
  });

  it("omits a PROVISIONAL local pack even when USER_CONFIRMED + a matching canonical id", async () => {
    const { FIXTURE_PROVISIONAL_LOCAL_RULE_PACK, FIXTURE_LOCAL_RULE } = await import(
      "../../rules/__tests__/fixtures"
    );
    const { buildEvidenceCatalog: buildEvidenceCatalogWithFixtureLocal } = await mockSelectPackWithFixtureLocalRegistry(
      FIXTURE_PROVISIONAL_LOCAL_RULE_PACK
    );

    const catalog = buildEvidenceCatalogWithFixtureLocal(
      ruleCatalogInput({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
      })
    );
    const ruleIds = catalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id);
    expect(ruleIds).not.toContain(FIXTURE_LOCAL_RULE.id);
  });

  // Coastal Zone gating commit — proves ReviewInput.applicabilityFacts
  // actually reaches selectRulePacks()'s LOCAL branch through
  // defaultJurisdictionRules()'s fallback, using the SAME real
  // selectRulePacks() (via vi.importActual — no reimplemented gating logic).
  it("selects a coastal-zone-gated local pack only when applicabilityFacts reports OUTSIDE", async () => {
    const { FIXTURE_LOCAL_RULE_PACK_REQUIRING_COASTAL_OUTSIDE, FIXTURE_LOCAL_RULE } = await import(
      "../../rules/__tests__/fixtures"
    );
    const { buildEvidenceCatalog: buildEvidenceCatalogWithGatedLocal } = await mockSelectPackWithFixtureLocalRegistry(
      FIXTURE_LOCAL_RULE_PACK_REQUIRING_COASTAL_OUTSIDE
    );

    const outsideCatalog = buildEvidenceCatalogWithGatedLocal(
      ruleCatalogInput({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
        applicabilityFacts: { "coastal-zone": "OUTSIDE" },
      })
    );
    expect(outsideCatalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id)).toContain(
      FIXTURE_LOCAL_RULE.id
    );

    const insideCatalog = buildEvidenceCatalogWithGatedLocal(
      ruleCatalogInput({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
        applicabilityFacts: { "coastal-zone": "INSIDE" },
      })
    );
    expect(insideCatalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id)).not.toContain(
      FIXTURE_LOCAL_RULE.id
    );

    const missingFactCatalog = buildEvidenceCatalogWithGatedLocal(
      ruleCatalogInput({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
      })
    );
    expect(missingFactCatalog.filter((i) => i.type === "JURISDICTION_RULE").map((i) => i.id)).not.toContain(
      FIXTURE_LOCAL_RULE.id
    );
  });
});

describe("validateAndNormalize — evidenceRefs grounding contract", () => {
  const CATALOG_IDS = new Set<string>(["scope:scopeOfWork", "scope:title", "artifact:artifact-cuid-1"]);

  function rawWithIssue(issueOverrides: Record<string, unknown>) {
    return {
      verdict: "LIKELY_APPROVE",
      summary: "Looks fine.",
      missingDocs: [],
      issues: [
        {
          severity: "MAJOR",
          category: "Egress",
          description: "Missing egress window.",
          codeReference: null,
          ...issueOverrides,
        },
      ],
    };
  }

  it("accepts an issue whose evidenceRefs are all in the catalog", () => {
    const result = validateAndNormalize(
      rawWithIssue({ evidenceRefs: ["scope:scopeOfWork"] }),
      CATALOG_IDS
    );
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].evidenceRefs).toEqual(["scope:scopeOfWork"]);
  });

  it("dedupes duplicate refs on the same issue without failing validation", () => {
    const result = validateAndNormalize(
      rawWithIssue({ evidenceRefs: ["scope:scopeOfWork", "scope:scopeOfWork", "scope:title"] }),
      CATALOG_IDS
    );
    expect(result.issues[0].evidenceRefs).toEqual(["scope:scopeOfWork", "scope:title"]);
  });

  it("fails the ENTIRE review when an issue's evidenceRefs field is absent", () => {
    expect(() => validateAndNormalize(rawWithIssue({}), CATALOG_IDS)).toThrow(
      /evidenceRefs is missing or not an array/
    );
  });

  it("fails the ENTIRE review when an issue's evidenceRefs is an empty array", () => {
    expect(() => validateAndNormalize(rawWithIssue({ evidenceRefs: [] }), CATALOG_IDS)).toThrow(
      /evidenceRefs is empty/
    );
  });

  it("fails the ENTIRE review when an issue references a nonexistent/hallucinated evidence id", () => {
    expect(() =>
      validateAndNormalize(rawWithIssue({ evidenceRefs: ["scope:doesNotExist"] }), CATALOG_IDS)
    ).toThrow(/unknown evidence id/);
  });

  it("fails the ENTIRE review (not just drops the bad ref) for a mix of valid and invalid refs on one issue", () => {
    expect(() =>
      validateAndNormalize(
        rawWithIssue({ evidenceRefs: ["scope:scopeOfWork", "scope:doesNotExist"] }),
        CATALOG_IDS
      )
    ).toThrow(/unknown evidence id/);
  });

  it("fails validation for a well-formed but out-of-catalog ID (e.g. a plausible artifact id from a different submission) the same way as a malformed ID", () => {
    expect(() =>
      validateAndNormalize(
        rawWithIssue({ evidenceRefs: ["artifact:some-other-submissions-artifact-id"] }),
        CATALOG_IDS
      )
    ).toThrow(/unknown evidence id/);
  });

  it("fails the ENTIRE review when evidenceRefs is present but not an array", () => {
    expect(() =>
      validateAndNormalize(rawWithIssue({ evidenceRefs: "scope:scopeOfWork" }), CATALOG_IDS)
    ).toThrow(/evidenceRefs is missing or not an array/);
  });

  it("fails the ENTIRE review when evidenceRefs contains a non-string entry", () => {
    expect(() =>
      validateAndNormalize(rawWithIssue({ evidenceRefs: ["scope:scopeOfWork", 42] }), CATALOG_IDS)
    ).toThrow(/non-string entry/);
  });

  it("never validates against a catalog from a different call — an ID valid in one call's set is invalid against another call's empty set", () => {
    expect(() =>
      validateAndNormalize(rawWithIssue({ evidenceRefs: ["scope:scopeOfWork"] }), new Set())
    ).toThrow(/unknown evidence id/);
  });
});

describe("validateAndNormalize — DOCUMENT_EXCERPT refs go through the SAME grounding contract", () => {
  const CATALOG_WITH_EXCERPT = new Set<string>(["scope:scopeOfWork", "excerpt:abc123:p3:c1"]);

  function rawWithIssue(issueOverrides: Record<string, unknown>) {
    return {
      verdict: "LIKELY_APPROVE",
      summary: "Looks fine.",
      missingDocs: [],
      issues: [
        {
          severity: "MAJOR",
          category: "Setback",
          description: "Setback appears insufficient per the attached site plan.",
          codeReference: null,
          ...issueOverrides,
        },
      ],
    };
  }

  it("accepts a valid DOCUMENT_EXCERPT ref", () => {
    const result = validateAndNormalize(
      rawWithIssue({ evidenceRefs: ["excerpt:abc123:p3:c1"] }),
      CATALOG_WITH_EXCERPT
    );
    expect(result.issues[0].evidenceRefs).toEqual(["excerpt:abc123:p3:c1"]);
  });

  it("fails the whole review for a well-formed but hallucinated excerpt-shaped id not actually in the catalog", () => {
    expect(() =>
      validateAndNormalize(
        rawWithIssue({ evidenceRefs: ["excerpt:abc123:p99:c0"] }),
        CATALOG_WITH_EXCERPT
      )
    ).toThrow(/unknown evidence id/);
  });

  it("fails the whole review for a real excerpt id that was excluded from THIS call's catalog by the budget (genuinely absent from validEvidenceIds)", () => {
    // Simulates: excerpt:abc123:p3:c2 is a real chunk that exists in
    // ArtifactExtraction but was budget-excluded for this call, so it never
    // made it into validEvidenceIds — validation has no special-case for
    // this; it's just "not a valid id for this call", same as any other.
    const catalogWithoutExcludedChunk = new Set<string>(["scope:scopeOfWork", "excerpt:abc123:p3:c1"]);
    expect(() =>
      validateAndNormalize(
        rawWithIssue({ evidenceRefs: ["excerpt:abc123:p3:c2"] }),
        catalogWithoutExcludedChunk
      )
    ).toThrow(/unknown evidence id/);
  });

  it("an issue can cite both structured evidence (SCOPE_FACT) and DOCUMENT_EXCERPT evidence together", () => {
    const result = validateAndNormalize(
      rawWithIssue({ evidenceRefs: ["scope:scopeOfWork", "excerpt:abc123:p3:c1"] }),
      CATALOG_WITH_EXCERPT
    );
    expect(result.issues[0].evidenceRefs).toEqual(["scope:scopeOfWork", "excerpt:abc123:p3:c1"]);
  });

  it("dedupes a duplicated DOCUMENT_EXCERPT ref exactly as before (Phase 1 dedup behavior unchanged)", () => {
    const result = validateAndNormalize(
      rawWithIssue({ evidenceRefs: ["excerpt:abc123:p3:c1", "excerpt:abc123:p3:c1"] }),
      CATALOG_WITH_EXCERPT
    );
    expect(result.issues[0].evidenceRefs).toEqual(["excerpt:abc123:p3:c1"]);
  });
});

describe("validateAndNormalize — DOCX (chunk-only) DOCUMENT_EXCERPT refs go through the SAME grounding contract", () => {
  const CATALOG_WITH_DOCX_EXCERPT = new Set<string>(["scope:scopeOfWork", "excerpt:docxabc:c0"]);

  function rawWithIssue(issueOverrides: Record<string, unknown>) {
    return {
      verdict: "LIKELY_APPROVE",
      summary: "Looks fine.",
      missingDocs: [],
      issues: [
        {
          severity: "MAJOR",
          category: "Scope",
          description: "Narrative appears incomplete.",
          codeReference: null,
          ...issueOverrides,
        },
      ],
    };
  }

  it("accepts a real DOCX chunk-only id present in the catalog", () => {
    const result = validateAndNormalize(
      rawWithIssue({ evidenceRefs: ["excerpt:docxabc:c0"] }),
      CATALOG_WITH_DOCX_EXCERPT
    );
    expect(result.issues[0].evidenceRefs).toEqual(["excerpt:docxabc:c0"]);
  });

  it("fails the whole review for a hallucinated/invented DOCX chunk id not in the catalog", () => {
    expect(() =>
      validateAndNormalize(
        rawWithIssue({ evidenceRefs: ["excerpt:docxabc:c99"] }),
        CATALOG_WITH_DOCX_EXCERPT
      )
    ).toThrow(/unknown evidence id/);
  });

  it("fails the whole review for a well-formed DOCX-shaped id that references a nonexistent chunk index for a real artifact", () => {
    // c1 looks plausible (docxabc is a real artifact id) but only c0 was
    // actually included in this call's catalog.
    expect(() =>
      validateAndNormalize(
        rawWithIssue({ evidenceRefs: ["excerpt:docxabc:c1"] }),
        CATALOG_WITH_DOCX_EXCERPT
      )
    ).toThrow(/unknown evidence id/);
  });

  it("fails the whole review for a DOCX-shaped id referencing the WRONG artifact (cross-artifact hallucination)", () => {
    expect(() =>
      validateAndNormalize(
        rawWithIssue({ evidenceRefs: ["excerpt:some-other-artifact:c0"] }),
        CATALOG_WITH_DOCX_EXCERPT
      )
    ).toThrow(/unknown evidence id/);
  });

  it("fails the whole review for a malformed DOCX-shaped locator (missing the chunk segment entirely)", () => {
    expect(() =>
      validateAndNormalize(rawWithIssue({ evidenceRefs: ["excerpt:docxabc"] }), CATALOG_WITH_DOCX_EXCERPT)
    ).toThrow(/unknown evidence id/);
  });

  it("a PDF-shaped (:p...) id is never accidentally accepted against a catalog that only has the DOCX chunk-only form for that artifact", () => {
    expect(() =>
      validateAndNormalize(
        rawWithIssue({ evidenceRefs: ["excerpt:docxabc:p1:c0"] }),
        CATALOG_WITH_DOCX_EXCERPT
      )
    ).toThrow(/unknown evidence id/);
  });
});

// ---------------------------------------------------------------------------
// validateAndNormalize — JURISDICTION_RULE refs go through the SAME
// evidenceRefs grounding contract as every other evidence type
// (validateEvidenceRefs() is type-agnostic — it only checks the ID against
// the per-call catalog's ID set — so no new validation code is needed).
// ---------------------------------------------------------------------------

describe("validateAndNormalize — JURISDICTION_RULE refs go through the SAME grounding contract (Commit 2)", () => {
  const CA_CATALOG_IDS = new Set<string>(["scope:scopeOfWork", SETBACK_RULE_ID, HEIGHT_RULE_ID]);

  function rawWithIssue(issueOverrides: Record<string, unknown>) {
    return {
      verdict: "LIKELY_APPROVE",
      summary: "Looks fine.",
      missingDocs: [],
      issues: [
        {
          severity: "MAJOR",
          category: "Setback",
          description: "Local agency requires a stricter setback than the state maximum allows.",
          codeReference: null,
          ...issueOverrides,
        },
      ],
    };
  }

  it("accepts a valid rule citation present in the current call's catalog", () => {
    const result = validateAndNormalize(rawWithIssue({ evidenceRefs: [SETBACK_RULE_ID] }), CA_CATALOG_IDS);
    expect(result.issues[0].evidenceRefs).toEqual([SETBACK_RULE_ID]);
  });

  it("rejects an invented rule id that merely looks plausible", () => {
    expect(() =>
      validateAndNormalize(
        rawWithIssue({ evidenceRefs: ["rule:california:building-adu:made-up-rule"] }),
        CA_CATALOG_IDS
      )
    ).toThrow(/unknown evidence id/);
  });

  it("rejects a real, syntactically-valid CA rule id when the current call's catalog is from a non-CA jurisdiction (cross-jurisdiction rejection)", () => {
    // Simulates a non-California call: buildEvidenceCatalog() for a non-CA
    // jurisdiction produces zero JURISDICTION_RULE items, so this catalog
    // (built the same way runReview() builds one) never contains the CA
    // rule ids — validated the same way any other out-of-catalog id is.
    const nonCaCatalog = buildEvidenceCatalog(ruleCatalogInput({ jurisdiction: "Example County" }));
    const nonCaIds = new Set(nonCaCatalog.map((i) => i.id));
    expect(nonCaIds.has(SETBACK_RULE_ID)).toBe(false);

    expect(() =>
      validateAndNormalize(rawWithIssue({ evidenceRefs: [SETBACK_RULE_ID] }), nonCaIds)
    ).toThrow(/unknown evidence id/);
  });

  it("an issue can cite a JURISDICTION_RULE id together with a non-rule evidence id (mixed evidence)", () => {
    const result = validateAndNormalize(
      rawWithIssue({ evidenceRefs: ["scope:scopeOfWork", SETBACK_RULE_ID] }),
      CA_CATALOG_IDS
    );
    expect(result.issues[0].evidenceRefs).toEqual(["scope:scopeOfWork", SETBACK_RULE_ID]);
  });
});

// ---------------------------------------------------------------------------
// Remediation schema — Commit 1 of the remediation/correction-guidance
// milestone. validateRemediation() is not exported directly (see reviewer.ts
// — it's an internal helper of validateAndNormalize()); exercised here
// through validateAndNormalize()'s third parameter, matching this file's
// existing convention of testing internal validation only via its public
// entry point.
// ---------------------------------------------------------------------------

describe("validateAndNormalize — remediation schema (Commit 1 of the remediation milestone)", () => {
  const NO_EVIDENCE = new Set<string>(["scope:scopeOfWork"]);
  const NO_DOC_TARGETS = new Set<string>();

  function rawWithRemediation(remediation: unknown) {
    return {
      verdict: "LIKELY_APPROVE",
      summary: "Looks fine.",
      missingDocs: [],
      issues: [
        {
          severity: "MAJOR",
          category: "Egress",
          description: "Missing egress window.",
          codeReference: null,
          evidenceRefs: ["scope:scopeOfWork"],
          remediation,
        },
      ],
    };
  }

  it("accepts an explicit null remediation", () => {
    const result = validateAndNormalize(rawWithRemediation(null), NO_EVIDENCE, NO_DOC_TARGETS);
    expect(result.issues[0].remediation).toBeNull();
  });

  it("accepts a raw payload with no remediation field at all — normalizes to null", () => {
    const raw = rawWithRemediation(undefined);
    // Simulate a model response that omits the key entirely (not merely
    // `null`), matching what JSON.parse of a response lacking the field
    // would produce.
    delete (raw.issues[0] as Record<string, unknown>).remediation;
    const result = validateAndNormalize(raw, NO_EVIDENCE, NO_DOC_TARGETS);
    expect(result.issues[0].remediation).toBeNull();
  });

  it.each([
    "UPLOAD_DOCUMENT",
    "REVISE_DOCUMENT",
    "PROVIDE_INFORMATION",
    "RESOLVE_WITH_AHJ",
    "NO_ACTION",
  ])("accepts actionType %s with a nonblank action and no target", (actionType) => {
    const result = validateAndNormalize(
      rawWithRemediation({ actionType, action: "Do the next thing." }),
      NO_EVIDENCE,
      NO_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toEqual({ actionType, action: "Do the next thing." });
  });

  it("rejects an unknown actionType — coerces the whole remediation to null (does not throw, does not fail the review)", () => {
    const result = validateAndNormalize(
      rawWithRemediation({ actionType: "DEMOLISH_AND_REBUILD", action: "Start over." }),
      NO_EVIDENCE,
      NO_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toBeNull();
    expect(result.verdict).toBe("LIKELY_APPROVE");
  });

  it("rejects a blank action (empty string) — coerces to null", () => {
    const result = validateAndNormalize(
      rawWithRemediation({ actionType: "PROVIDE_INFORMATION", action: "" }),
      NO_EVIDENCE,
      NO_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toBeNull();
  });

  it("rejects an action that is only whitespace — coerces to null", () => {
    const result = validateAndNormalize(
      rawWithRemediation({ actionType: "PROVIDE_INFORMATION", action: "   " }),
      NO_EVIDENCE,
      NO_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toBeNull();
  });

  it("rejects a missing action field — coerces to null", () => {
    const result = validateAndNormalize(
      rawWithRemediation({ actionType: "PROVIDE_INFORMATION" }),
      NO_EVIDENCE,
      NO_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toBeNull();
  });

  it("trims whitespace from a valid action", () => {
    const result = validateAndNormalize(
      rawWithRemediation({ actionType: "PROVIDE_INFORMATION", action: "  Clarify the scope.  " }),
      NO_EVIDENCE,
      NO_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toEqual({
      actionType: "PROVIDE_INFORMATION",
      action: "Clarify the scope.",
    });
  });

  it("accepts an optional target for a non-UPLOAD_DOCUMENT actionType with no target-matching enforcement", () => {
    const result = validateAndNormalize(
      rawWithRemediation({
        actionType: "RESOLVE_WITH_AHJ",
        action: "Confirm the requirement with the AHJ.",
        target: "Anything at all — not checked for this actionType",
      }),
      NO_EVIDENCE,
      NO_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toEqual({
      actionType: "RESOLVE_WITH_AHJ",
      action: "Confirm the requirement with the AHJ.",
      target: "Anything at all — not checked for this actionType",
    });
  });

  it("a structurally invalid (non-object) remediation coerces to null rather than failing the review — matches the established coercion pattern for other non-evidence fields", () => {
    const result = validateAndNormalize(rawWithRemediation("not an object"), NO_EVIDENCE, NO_DOC_TARGETS);
    expect(result.issues[0].remediation).toBeNull();
    expect(result.verdict).toBe("LIKELY_APPROVE");
  });
});

describe("validateAndNormalize — UPLOAD_DOCUMENT target integrity (Commit 1 of the remediation milestone)", () => {
  const NO_EVIDENCE = new Set<string>(["scope:scopeOfWork"]);
  const REAL_TARGET = "Dimensioned site plan showing property lines, setbacks, and both structures";
  const VALID_DOC_TARGETS = new Set<string>([REAL_TARGET]);

  function rawWithRemediation(remediation: unknown) {
    return {
      verdict: "LIKELY_APPROVE",
      summary: "Looks fine.",
      missingDocs: [REAL_TARGET],
      issues: [
        {
          severity: "MAJOR",
          category: "Documentation",
          description: "Site plan is missing.",
          codeReference: null,
          evidenceRefs: ["scope:scopeOfWork"],
          remediation,
        },
      ],
    };
  }

  it("retains an exact real missing-document target", () => {
    const result = validateAndNormalize(
      rawWithRemediation({ actionType: "UPLOAD_DOCUMENT", action: "Submit the site plan.", target: REAL_TARGET }),
      NO_EVIDENCE,
      VALID_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the site plan.",
      target: REAL_TARGET,
    });
  });

  it("coerces an invented target to absent (undefined) — no fuzzy matching — while the remediation action/actionType survive", () => {
    const result = validateAndNormalize(
      rawWithRemediation({
        actionType: "UPLOAD_DOCUMENT",
        action: "Submit the site plan.",
        target: "A completely invented document name",
      }),
      NO_EVIDENCE,
      VALID_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the site plan.",
    });
  });

  it("does not fuzzy-match a target that is merely a substring/case-variant of a real requirement", () => {
    const result = validateAndNormalize(
      rawWithRemediation({
        actionType: "UPLOAD_DOCUMENT",
        action: "Submit the site plan.",
        target: "dimensioned site plan showing property lines, setbacks, and both structures", // lowercase variant
      }),
      NO_EVIDENCE,
      VALID_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the site plan.",
    });
  });

  it("a mismatched target does not fail the review — the review's verdict/other issues are unaffected", () => {
    const result = validateAndNormalize(
      rawWithRemediation({
        actionType: "UPLOAD_DOCUMENT",
        action: "Submit the site plan.",
        target: "Invented",
      }),
      NO_EVIDENCE,
      VALID_DOC_TARGETS
    );
    expect(result.verdict).toBe("LIKELY_APPROVE");
    expect(result.issues).toHaveLength(1);
  });

  it("accepts an UPLOAD_DOCUMENT remediation with no target at all", () => {
    const result = validateAndNormalize(
      rawWithRemediation({ actionType: "UPLOAD_DOCUMENT", action: "Submit the site plan." }),
      NO_EVIDENCE,
      VALID_DOC_TARGETS
    );
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the site plan.",
    });
  });

  it("defaults validDocumentTargets to an empty set when the caller omits the third parameter — any UPLOAD_DOCUMENT target coerces to undefined", () => {
    const result = validateAndNormalize(
      rawWithRemediation({ actionType: "UPLOAD_DOCUMENT", action: "Submit the site plan.", target: REAL_TARGET }),
      NO_EVIDENCE
      // validDocumentTargets omitted
    );
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the site plan.",
    });
  });
});

describe("runReview — remediation target validated against this submission's CURRENTLY MISSING documents (not merely profile.requiredDocuments)", () => {
  it("retains a target that is a real profile requirement AND currently missing (no artifacts attached)", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Missing a document.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Documentation",
              description: "A required document is missing.",
              codeReference: null,
              evidenceRefs: ["scope:scopeOfWork"],
              remediation: {
                actionType: "UPLOAD_DOCUMENT",
                action: "Submit the missing document.",
                target: TEST_INPUT.profile.requiredDocuments[0] ?? "Site plan",
              },
            },
          ],
        }),
      })
    );

    const input: ReviewInput = {
      ...TEST_INPUT,
      profile: { ...TEST_INPUT.profile, requiredDocuments: ["Site plan"] },
    };

    const result = await runReview(input);
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the missing document.",
      target: "Site plan",
    });
  });

  it("coerces an invented target that matches no profile requirement at all", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Missing a document.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Documentation",
              description: "A required document is missing.",
              codeReference: null,
              evidenceRefs: ["scope:scopeOfWork"],
              remediation: {
                actionType: "UPLOAD_DOCUMENT",
                action: "Submit the missing document.",
                target: "A document not in this profile's requiredDocuments",
              },
            },
          ],
        }),
      })
    );

    const input: ReviewInput = {
      ...TEST_INPUT,
      profile: { ...TEST_INPUT.profile, requiredDocuments: ["Site plan"] },
    };

    const result = await runReview(input);
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the missing document.",
    });
  });

  // Regression coverage for the fix in this commit: an UPLOAD_DOCUMENT
  // target must be a document that is a real profile requirement AND
  // currently missing for THIS submission — not merely a member of
  // profile.requiredDocuments (which also includes documents the submission
  // has already satisfied). Two required documents (Site Plan, Floor Plan);
  // Floor Plan is attached (documentLabel exact match), Site Plan is not.
  const TWO_DOC_PROFILE: ReviewInput["profile"] = {
    ...TEST_INPUT.profile,
    requiredDocuments: ["Site Plan", "Floor Plan"],
  };
  const FLOOR_PLAN_ATTACHED_INPUT: ReviewInput = {
    ...TEST_INPUT,
    profile: TWO_DOC_PROFILE,
    artifacts: [
      {
        fileName: "floor-plan.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1000,
        documentLabel: "Floor Plan",
      },
    ],
  };

  function remediationPayload(target: string) {
    return JSON.stringify({
      verdict: "CONDITIONAL",
      summary: "Missing a document.",
      missingDocs: [],
      issues: [
        {
          severity: "MAJOR",
          category: "Documentation",
          description: "A required document needs attention.",
          codeReference: null,
          evidenceRefs: ["scope:scopeOfWork"],
          remediation: {
            actionType: "UPLOAD_DOCUMENT",
            action: "Submit the missing document.",
            target,
          },
        },
      ],
    });
  }

  it("retains a target that is a real profile requirement AND currently missing (Site Plan not attached)", async () => {
    mockCreate.mockResolvedValue(mockResponse({ text: remediationPayload("Site Plan") }));

    const result = await runReview(FLOOR_PLAN_ATTACHED_INPUT);
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the missing document.",
      target: "Site Plan",
    });
  });

  it("clears a target that is a real profile requirement but ALREADY PRESENT for this submission (Floor Plan is attached) — action/actionType preserved", async () => {
    mockCreate.mockResolvedValue(mockResponse({ text: remediationPayload("Floor Plan") }));

    const result = await runReview(FLOOR_PLAN_ATTACHED_INPUT);
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the missing document.",
    });
  });

  it("clears an invented target that matches no profile requirement at all — action/actionType preserved", async () => {
    mockCreate.mockResolvedValue(mockResponse({ text: remediationPayload("Structural Calculations") }));

    const result = await runReview(FLOOR_PLAN_ATTACHED_INPUT);
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the missing document.",
    });
  });

  it("does not fuzzy-match a near-miss variant of a currently-missing requirement (adversarial: 'Site Plans' vs 'Site Plan')", async () => {
    mockCreate.mockResolvedValue(mockResponse({ text: remediationPayload("Site Plans") }));

    const result = await runReview(FLOOR_PLAN_ATTACHED_INPUT);
    expect(result.issues[0].remediation).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the missing document.",
    });
  });
});

describe("buildSystemPrompt — remediation guidance (Commit 1 of the remediation milestone)", () => {
  it("describes all five action types", () => {
    const text = prompt();
    expect(text).toContain(
      "UPLOAD_DOCUMENT: the next step is submitting a specifically required document that is currently missing."
    );
    expect(text).toContain(
      "REVISE_DOCUMENT: an already-submitted document needs substantive correction or added information."
    );
    expect(text).toContain(
      "PROVIDE_INFORMATION: the applicant needs to clarify or supply a fact or supporting information"
    );
    expect(text).toContain(
      "RESOLVE_WITH_AHJ: the issue is administrative or jurisdictional and should be resolved with the authority having jurisdiction (AHJ) rather than by automatically changing the design."
    );
    expect(text).toContain(
      "NO_ACTION: use only for a genuinely informational issue where no applicant correction is actually required."
    );
  });

  it("forbids inventing a document name for UPLOAD_DOCUMENT's target", () => {
    expect(prompt()).toContain(
      "never invent, abbreviate, or paraphrase a document name for \"target\""
    );
  });

  it("forbids automatically driving a project revision from an AGENCY_LIMIT or APPLICANT_ENTITLEMENT rule", () => {
    expect(prompt()).toContain(
      "For an issue grounded in an AGENCY_LIMIT or APPLICANT_ENTITLEMENT JURISDICTION_RULE, do not automatically instruct the applicant to revise the project to satisfy a stricter local threshold or to give up the protected entitlement"
    );
  });

  it("prefers RESOLVE_WITH_AHJ when a conflicting local requirement is established", () => {
    expect(prompt()).toContain(
      "prefer RESOLVE_WITH_AHJ when the facts support it"
    );
  });

  it("instructs conservative, non-categorical legal wording for remediation text", () => {
    const text = prompt();
    expect(text).toContain(
      "Keep remediation wording conservative — never state or imply a guaranteed legal outcome"
    );
    expect(text).toContain(
      "Prefer language such as \"confirm with the AHJ,\" \"request clarification from the AHJ,\" or \"resolve the cited requirement with the AHJ\""
    );
  });

  it("places the remediation guidance section after Evidence grounding and before Severity definitions", () => {
    const text = prompt();
    const groundingIdx = text.indexOf("Evidence grounding (applies to every issue):");
    const remediationIdx = text.indexOf("Remediation guidance (applies to every issue):");
    const severityIdx = text.indexOf("Severity definitions:");

    expect(groundingIdx).toBeGreaterThan(-1);
    expect(remediationIdx).toBeGreaterThan(groundingIdx);
    expect(remediationIdx).toBeLessThan(severityIdx);
  });

  it("the JSON schema block includes the remediation field with all five actionType values", () => {
    const text = prompt();
    expect(text).toContain('"remediation": {');
    expect(text).toContain(
      '"actionType": "UPLOAD_DOCUMENT" | "REVISE_DOCUMENT" | "PROVIDE_INFORMATION" | "RESOLVE_WITH_AHJ" | "NO_ACTION",'
    );
  });
});

describe("runReview — JURISDICTION_RULE resolution and persistence-shape guarantees (Commit 2)", () => {
  const INPUT_WITH_RULES: ReviewInput = ruleCatalogInput();

  it("resolves a JURISDICTION_RULE evidenceRef to the exact server-built catalog entry (id/type/label/value/sourceUrl/sourceName)", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Setback concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Setback",
              description: "Local agency requires a stricter setback than the state maximum allows.",
              codeReference: null,
              evidenceRefs: [SETBACK_RULE_ID],
            },
          ],
        }),
      })
    );

    const result = await runReview(INPUT_WITH_RULES);
    const expectedCatalogItem = buildEvidenceCatalog(INPUT_WITH_RULES).find((i) => i.id === SETBACK_RULE_ID);

    expect(result.issues[0].evidence).toEqual([expectedCatalogItem]);
    expect(result.issues[0].evidence?.[0].sourceUrl).toBe(
      "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314."
    );
  });

  it("a stray model-authored source-like field on the issue never reaches or overrides resolved evidence — sourceUrl always traces back to the server catalog", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Setback concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Setback",
              description: "Local agency requires a stricter setback than the state maximum allows.",
              codeReference: null,
              evidenceRefs: [SETBACK_RULE_ID],
              // Not part of the schema — must never leak into resolved
              // evidence or override the server-controlled sourceUrl.
              sourceUrl: "https://example.com/fabricated-source",
            },
          ],
        }),
      })
    );

    const result = await runReview(INPUT_WITH_RULES);

    expect(result.issues[0].evidence?.[0].sourceUrl).toBe(
      "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314."
    );
    expect(result.issues[0].evidence?.[0].sourceUrl).not.toBe("https://example.com/fabricated-source");
  });

  it("a hallucinated JURISDICTION_RULE id fails the whole review the same way as any other hallucinated ref", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Setback concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Setback",
              description: "Local agency requires a stricter setback than the state maximum allows.",
              codeReference: null,
              evidenceRefs: ["rule:california:building-adu:made-up-rule"],
            },
          ],
        }),
      })
    );

    await expect(runReview(INPUT_WITH_RULES)).rejects.toThrow(/unknown evidence id/);
  });

  it("resolves mixed evidence (one SCOPE_FACT ref + one JURISDICTION_RULE ref) on the same issue, in evidenceRefs order", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Setback concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Setback",
              description: "Scope states a local setback stricter than the state maximum.",
              codeReference: null,
              evidenceRefs: ["scope:scopeOfWork", SETBACK_RULE_ID],
            },
          ],
        }),
      })
    );

    const result = await runReview(INPUT_WITH_RULES);

    expect(result.issues[0].evidence?.map((e) => e.id)).toEqual(["scope:scopeOfWork", SETBACK_RULE_ID]);
    expect(result.issues[0].evidence?.[0].type).toBe("SCOPE_FACT");
    expect(result.issues[0].evidence?.[1].type).toBe("JURISDICTION_RULE");
  });
});

describe("runReview — DOCUMENT_EXCERPT resolution and persistence-shape guarantees", () => {
  const INPUT_WITH_EXCERPT: ReviewInput = {
    title: "New single-family home",
    address: "123 Main St",
    jurisdiction: "Example County",
    permitType: "BUILDING",
    projectType: "NEW_CONSTRUCTION",
    scopeOfWork: "Construct a new single-family residence.",
    reviewContext: null,
    artifacts: [
      {
        fileName: "site-plan.pdf",
        mimeType: "application/pdf",
        sizeBytes: 250_000,
        documentLabel: "Site Plan",
        artifactId: "abc123",
        extractedPages: [
          { pageNumber: 3, chunks: [{ index: 1, text: "Setback distances are shown here." }] },
        ],
      },
    ],
    profile: {
      id: "building-new-construction",
      displayName: "New Construction Building Permit",
      reviewerGuidance: "Verify full plan set completeness.",
      requiredDocuments: [],
      focusAreas: ["Plan completeness"],
    },
  };

  it("resolves a DOCUMENT_EXCERPT evidenceRef to the exact server-built catalog entry (id/type/label/value)", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Setback concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Setback",
              description: "Setback appears insufficient.",
              codeReference: null,
              evidenceRefs: ["excerpt:abc123:p3:c1"],
            },
          ],
        }),
      })
    );

    const result = await runReview(INPUT_WITH_EXCERPT);

    expect(result.issues[0].evidence).toEqual([
      {
        id: "excerpt:abc123:p3:c1",
        type: "DOCUMENT_EXCERPT",
        label: "Site Plan · Page 3",
        value: "Setback distances are shown here.",
      },
    ]);
  });

  it("the persisted-shape evidence value always traces back to the server catalog, never to any other model-supplied text on the issue", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Setback concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Setback",
              description: "Setback appears insufficient.",
              codeReference: null,
              evidenceRefs: ["excerpt:abc123:p3:c1"],
              // Model returns only IDs per the schema — a stray free-form
              // "excerptText" field must never leak into resolved evidence.
              excerptText: "Fabricated text the model made up.",
            },
          ],
        }),
      })
    );

    const result = await runReview(INPUT_WITH_EXCERPT);

    expect(result.issues[0].evidence?.[0].value).toBe("Setback distances are shown here.");
    expect(result.issues[0].evidence?.[0].value).not.toContain("Fabricated");
  });

  it("a hallucinated DOCUMENT_EXCERPT id fails the whole review the same way as any other hallucinated ref", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Setback concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Setback",
              description: "Setback appears insufficient.",
              codeReference: null,
              evidenceRefs: ["excerpt:abc123:p99:c0"],
            },
          ],
        }),
      })
    );

    await expect(runReview(INPUT_WITH_EXCERPT)).rejects.toThrow(/unknown evidence id/);
  });
});

describe("runReview — DOCX DOCUMENT_EXCERPT resolution and persistence-shape guarantees", () => {
  const INPUT_WITH_DOCX_EXCERPT: ReviewInput = {
    title: "New single-family home",
    address: "123 Main St",
    jurisdiction: "Example County",
    permitType: "BUILDING",
    projectType: "NEW_CONSTRUCTION",
    scopeOfWork: "Construct a new single-family residence.",
    reviewContext: null,
    artifacts: [
      {
        fileName: "cover-letter.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: 5000,
        documentLabel: "Project narrative",
        artifactId: "docxabc",
        extractedPages: [{ pageNumber: 1, chunks: [{ index: 0, text: "This project adds a rear addition." }] }],
      },
    ],
    profile: {
      id: "building-new-construction",
      displayName: "New Construction Building Permit",
      reviewerGuidance: "Verify full plan set completeness.",
      requiredDocuments: [],
      focusAreas: ["Plan completeness"],
    },
  };

  it("resolves a DOCX DOCUMENT_EXCERPT evidenceRef to the exact server-built catalog entry (chunk-only id, Excerpt-N label, no page reference)", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Narrative concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MINOR",
              category: "Scope",
              description: "Narrative describes a rear addition not reflected elsewhere.",
              codeReference: null,
              evidenceRefs: ["excerpt:docxabc:c0"],
            },
          ],
        }),
      })
    );

    const result = await runReview(INPUT_WITH_DOCX_EXCERPT);

    expect(result.issues[0].evidence).toEqual([
      {
        id: "excerpt:docxabc:c0",
        type: "DOCUMENT_EXCERPT",
        label: "Project narrative · Excerpt 1",
        value: "This project adds a rear addition.",
      },
    ]);
  });

  it("a hallucinated DOCX DOCUMENT_EXCERPT id fails the whole review the same way as any other hallucinated ref", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Narrative concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MINOR",
              category: "Scope",
              description: "Narrative describes a rear addition not reflected elsewhere.",
              codeReference: null,
              evidenceRefs: ["excerpt:docxabc:c99"],
            },
          ],
        }),
      })
    );

    await expect(runReview(INPUT_WITH_DOCX_EXCERPT)).rejects.toThrow(/unknown evidence id/);
  });
});

describe("runReview — OCR-derived PDF excerpts are semantically identical to native PDF for evidence-ID purposes (regression)", () => {
  // OCR output (extract-pdf-ocr.ts) is persisted in the exact same
  // ExtractedPage[] shape as native PDF extraction — see ensure-artifact-
  // extraction.ts's persistSucceeded(), which is shared by both the
  // TEXT_LAYER and OCR extractionMethod paths. From buildEvidenceCatalog()'s
  // perspective there is no OCR-specific branch at all: an OCR-sourced
  // artifact still has mimeType "application/pdf" (OCR only ever runs on a
  // PDF whose native text-layer extraction failed — see ensure-artifact-
  // extraction.ts), so it takes the exact same page-addressable path as a
  // native-text-layer PDF. This test proves that directly, using an
  // ArtifactMeta shaped exactly like process-review-job.ts would thread
  // through for a SUCCEEDED OCR row.
  const INPUT_WITH_OCR_EXCERPT: ReviewInput = {
    title: "New single-family home",
    address: "123 Main St",
    jurisdiction: "Example County",
    permitType: "BUILDING",
    projectType: "NEW_CONSTRUCTION",
    scopeOfWork: "Construct a new single-family residence.",
    reviewContext: null,
    artifacts: [
      {
        fileName: "scanned-plans.pdf",
        mimeType: "application/pdf",
        sizeBytes: 900_000,
        documentLabel: "Scanned Site Plan",
        artifactId: "ocrabc",
        extractedPages: [{ pageNumber: 2, chunks: [{ index: 0, text: "OCR-recovered setback text." }] }],
      },
    ],
    profile: {
      id: "building-new-construction",
      displayName: "New Construction Building Permit",
      reviewerGuidance: "Verify full plan set completeness.",
      requiredDocuments: [],
      focusAreas: ["Plan completeness"],
    },
  };

  it("builds the exact same page-based id/label form for an OCR-sourced PDF artifact as for a native-text-layer PDF", () => {
    const catalog = buildEvidenceCatalog(INPUT_WITH_OCR_EXCERPT);
    const excerpt = catalog.find((i) => i.type === "DOCUMENT_EXCERPT");
    expect(excerpt).toEqual({
      id: "excerpt:ocrabc:p2:c0",
      type: "DOCUMENT_EXCERPT",
      label: "Scanned Site Plan · Page 2",
      value: "OCR-recovered setback text.",
    });
  });

  it("resolves an OCR-sourced DOCUMENT_EXCERPT ref through runReview() with no special-casing", async () => {
    mockCreate.mockResolvedValue(
      mockResponse({
        text: JSON.stringify({
          verdict: "CONDITIONAL",
          summary: "Setback concern.",
          missingDocs: [],
          issues: [
            {
              severity: "MAJOR",
              category: "Setback",
              description: "Setback appears insufficient per the scanned plan.",
              codeReference: null,
              evidenceRefs: ["excerpt:ocrabc:p2:c0"],
            },
          ],
        }),
      })
    );

    const result = await runReview(INPUT_WITH_OCR_EXCERPT);

    expect(result.issues[0].evidence).toEqual([
      {
        id: "excerpt:ocrabc:p2:c0",
        type: "DOCUMENT_EXCERPT",
        label: "Scanned Site Plan · Page 2",
        value: "OCR-recovered setback text.",
      },
    ]);
  });
});

describe("MOCK_REVIEWER — bypasses grounding validation entirely", () => {
  const originalEnv = process.env.MOCK_REVIEWER;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.MOCK_REVIEWER;
    } else {
      process.env.MOCK_REVIEWER = originalEnv;
    }
    vi.resetModules();
  });

  it("returns the hardcoded MOCK_RESULT WITHOUT calling Anthropic or validateAndNormalize when MOCK_REVIEWER=true", async () => {
    process.env.MOCK_REVIEWER = "true";
    vi.resetModules();
    const mod = await import("../reviewer");

    const result = await mod.runReview(TEST_INPUT);

    // Never reached the Anthropic call — MOCK_REVIEWER short-circuits before
    // that, and therefore also before buildEvidenceCatalog()/
    // validateAndNormalize() run. This is why MOCK_RESULT's evidenceRefs
    // (in reviewer.ts) are documented as illustrative-only: they are never
    // checked against a real per-call evidence catalog. Mock mode must not
    // be mistaken for exercising the grounding contract.
    expect(mockCreate).not.toHaveBeenCalled();
    expect(result.rawPayload).toEqual({
      mock: true,
      note: "MOCK_REVIEWER=true — Anthropic was not called",
    });
    expect(result.issues.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// buildReviewInput — pure mapping from loaded submission data + profile to
// ReviewInput. Extracted from requestReview()'s inline object literal.
// ---------------------------------------------------------------------------

describe("buildReviewInput", () => {
  const submission: ReviewInputSubmission = {
    title: "New single-family home",
    address: "123 Main St",
    jurisdiction: "Example County",
    permitType: "BUILDING",
    projectType: "NEW_CONSTRUCTION",
    scopeOfWork: "Construct a new single-family residence.",
    reviewContext: "Applicant confirmed no HOA restrictions.",
    artifacts: [
      {
        fileName: "site-plan.pdf",
        mimeType: "application/pdf",
        sizeBytes: 250_000,
        documentLabel: "Site plan",
      },
    ],
  };

  const profile: ReviewProfile = {
    id: "building-new-construction",
    displayName: "New Construction Building Permit",
    reviewerGuidance: "Verify full plan set completeness.",
    requiredDocuments: [],
    focusAreas: ["Plan completeness"],
  };

  it("maps every submission field onto the matching ReviewInput field and attaches the given profile", () => {
    const result = buildReviewInput(submission, profile);

    expect(result).toEqual<ReviewInput>({
      title: submission.title,
      address: submission.address,
      jurisdiction: submission.jurisdiction,
      permitType: submission.permitType,
      projectType: submission.projectType,
      scopeOfWork: submission.scopeOfWork,
      reviewContext: submission.reviewContext,
      artifacts: submission.artifacts,
      profile,
    });
  });

  it("passes a null reviewContext through unchanged rather than defaulting it", () => {
    const result = buildReviewInput({ ...submission, reviewContext: null }, profile);
    expect(result.reviewContext).toBeNull();
  });

  it("passes an empty artifacts array through unchanged", () => {
    const result = buildReviewInput({ ...submission, artifacts: [] }, profile);
    expect(result.artifacts).toEqual([]);
  });

  it("leaves jurisdictionRules undefined when the optional third argument is omitted (pre-Commit-2 call shape)", () => {
    const result = buildReviewInput(submission, profile);
    expect(result.jurisdictionRules).toBeUndefined();
  });

  it("threads a given jurisdictionRules array through onto ReviewInput unchanged (Commit 2 — worker call shape)", () => {
    const rules = [
      {
        id: "rule:california:building-adu:setback",
        jurisdiction: "CALIFORNIA" as const,
        reviewProfileId: "building-adu",
        title: "Test",
        sourceSection: "Test § 1",
        sourceName: "Test Source",
        sourceUrl: "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=TEST&sectionNum=1.",
        ruleStatement: "Test statement.",
        applicability: "Test.",
        caveats: "Test.",
        legalEffect: "PROJECT_REQUIREMENT" as const,
        reviewerGuidance: "Test guidance.",
        sourceContext: "Test.",
        packVersion: "v1",
        reviewStatus: "HUMAN_REVIEWED" as const,
      },
    ];
    const result = buildReviewInput(submission, profile, rules);
    expect(result.jurisdictionRules).toBe(rules);
  });
});
