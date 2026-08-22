import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  PROMPT_VERSION,
  buildSystemPrompt,
  buildUserMessage,
  buildReviewInput,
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
  it("is v7r (reconstructed v7-lineage production behavior)", () => {
    expect(PROMPT_VERSION).toBe("v7r");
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

  it("does not delete or duplicate sections — output length is in the expected range for the actual v7r prompt", () => {
    const text = prompt();
    // Measured actual buildSystemPrompt(...) output for this profile is 5037
    // chars post-reviewChecks-removal; bound set around that with slack.
    expect(text.length).toBeGreaterThan(4500);
    expect(text.length).toBeLessThan(5600);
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

  it("the normalized result has exactly verdict, summary, missingDocs, issues, rawPayload", () => {
    const result = validateAndNormalize(baseRaw());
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
      })
    );
    expect(result).not.toHaveProperty("reviewChecks");
    expect(Object.keys(result).sort()).toEqual(
      ["issues", "missingDocs", "rawPayload", "summary", "verdict"].sort()
    );
  });

  it("issues normalization is unaffected by the reviewChecks removal", () => {
    const result = validateAndNormalize(
      baseRaw({
        issues: [
          {
            severity: "MAJOR",
            category: "Egress",
            description: "Missing egress window in bedroom.",
            codeReference: "IRC R310.1",
          },
        ],
      })
    );
    expect(result.issues).toEqual([
      {
        severity: "MAJOR",
        category: "Egress",
        description: "Missing egress window in bedroom.",
        codeReference: "IRC R310.1",
      },
    ]);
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
