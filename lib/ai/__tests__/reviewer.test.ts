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

const { mockCreate } = vi.hoisted(() => ({ mockCreate: vi.fn() }));

vi.mock("@anthropic-ai/sdk", () => ({
  default: class MockAnthropic {
    messages = { create: mockCreate };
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
  it("is v7r-evidence-docs (v7r-evidence + document-excerpt grounding)", () => {
    expect(PROMPT_VERSION).toBe("v7r-evidence-docs");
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

  it("does not delete or duplicate sections — output length is in the expected range for the actual v7r-evidence-docs prompt", () => {
    const text = prompt();
    // Measured actual buildSystemPrompt(...) output for this profile is 6256
    // chars after Commit 2's DOCUMENT_EXCERPT grounding bullets were added to
    // the "Evidence grounding" section; bound set around that with slack.
    expect(text.length).toBeGreaterThan(5700);
    expect(text.length).toBeLessThan(6800);
  });
});

describe("buildSystemPrompt — DOCUMENT_EXCERPT grounding guidance (Commit 2)", () => {
  it("instructs the model to cite DOCUMENT_EXCERPT ids for findings depending on actual document content", () => {
    expect(prompt()).toContain(
      "DOCUMENT_EXCERPT catalog items contain text Counterparty extracted directly from an uploaded document. When a finding depends on what an uploaded document actually contains, cite the relevant DOCUMENT_EXCERPT id(s) — do not infer a document's contents from an ARTIFACT item alone (a filename or label describes what a document is, not what it says)."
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
});
