import { describe, it, expect } from "vitest";
import { PROMPT_VERSION, buildSystemPrompt, buildUserMessage, validateAndNormalize } from "../reviewer";
import type { ReviewInput } from "../reviewer";
import type { ReviewProfile } from "../review-profiles";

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
  it("is bumped to v8", () => {
    expect(PROMPT_VERSION).toBe("v8");
  });
});

describe("buildSystemPrompt — issues vs. reviewChecks distinction (v8)", () => {
  it("states the core issues-vs-reviewChecks distinction and that reviewChecks never affect verdict", () => {
    expect(prompt()).toContain(
      "issues are confirmed deficiencies grounded in a fact actually present in the scope of work, title, address, jurisdiction, or artifact list. The verdict is computed from issues only — reviewChecks never affect the verdict, and reviewChecks entries must never be given a severity."
    );
    expect(prompt()).toContain(
      "reviewChecks are non-blocking items for a human plan checker to verify: applicable code requirements whose compliance cannot be established from this metadata-only input, or conditions that are plausible but unconfirmed."
    );
  });

  it("routes unconfirmed document-content uncertainty to reviewChecks, not issues", () => {
    expect(prompt()).toContain(
      "Uncertainty about whether a confirmed-attached document's contents satisfy some requirement belongs in reviewChecks, not issues, unless a fact already stated in the input establishes the requirement is actually unmet."
    );
  });

  it("routes hypothetical if-X-then-Y checks to reviewChecks, not issues", () => {
    expect(prompt()).toContain(
      'A hypothetical check of the form "if [a condition not stated in the input] is true, then [code requirement] is violated" belongs in reviewChecks, not issues, because the condition is unconfirmed.'
    );
  });

  it("keeps known-fact-grounded deficiencies in issues", () => {
    expect(prompt()).toContain(
      "A fact already stated in the input that establishes an actual deficiency stays in issues, at the severity the deficiency warrants."
    );
  });

  it("includes reviewChecks in the JSON schema description, without a severity field", () => {
    const text = prompt();
    expect(text).toContain('"reviewChecks": [');
    const schemaBlock = text.slice(text.indexOf("Exactly this schema:"), text.indexOf("Distinguishing issues from reviewChecks:"));
    const reviewChecksBlock = schemaBlock.slice(schemaBlock.indexOf('"reviewChecks": ['));
    expect(reviewChecksBlock).not.toContain("severity");
  });
});

describe("buildSystemPrompt — severity calibration block", () => {
  it("routes unverifiable attached-document uncertainty into reviewChecks instead of a MINOR issue", () => {
    expect(prompt()).toContain(
      "If a required document is confirmed attached but you cannot verify whether its contents are sufficient (you only have the document's label, filename, type, and size — never its contents), do not treat that unverifiable uncertainty alone as a MAJOR or CRITICAL issue, and do not raise it in issues at all. Record it as a reviewChecks item for the plan checker to confirm against the actual document at review, unless a specific fact already stated in the scope of work, title, address, jurisdiction, or artifact list — not merely the general topic being relevant — establishes that the requirement is actually unmet."
    );
  });

  it("includes the unchanged calibration guidance for genuinely missing documents", () => {
    expect(prompt()).toContain(
      "If a required document is genuinely absent (already listed in missingDocs), classify the underlying compliance concern it would otherwise resolve as MAJOR, not CRITICAL, unless the scope of work independently establishes a specific code violation on facts already known. A missing document is ordinarily correctable through the normal revision/resubmission process, not grounds for automatic rejection by itself."
    );
  });

  it("routes hypothetical-condition calibration guidance into reviewChecks instead of a MINOR issue", () => {
    expect(prompt()).toContain(
      'Do not raise an issue as MAJOR or CRITICAL merely because you have identified an additional code requirement that could apply and cannot confirm compliance with it from the metadata provided — nearly any project has more code sections that could be checked, and noticing one is not the same as establishing it is violated. If your reasoning takes the form "if [a condition not stated in the input] is true, then [code requirement] is violated," the condition is unconfirmed, not established, and the item belongs in reviewChecks, not issues, no matter how technically detailed or confidently worded the explanation is. Reserve issues, at any severity, for requirements you can tie to a fact actually present in the scope of work, title, address, jurisdiction, or artifact list.'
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

  it("places the issues-vs-reviewChecks section before severity definitions", () => {
    const text = prompt();
    const distinctionIdx = text.indexOf("Distinguishing issues from reviewChecks:");
    const severityIdx = text.indexOf("Severity definitions:");
    expect(distinctionIdx).toBeGreaterThan(-1);
    expect(distinctionIdx).toBeLessThan(severityIdx);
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
      '- Do NOT list a document as missing if it appears under "Likely covered by attached bundle" — treat it as likely present. If its sufficiency or completeness cannot be verified from the metadata provided, place that verification item in reviewChecks rather than issues, unless the provided input itself establishes that the document is actually deficient or incomplete.'
    );
    expect(text).toContain(
      "- If a confirmed document appears insufficient or incomplete but that insufficiency is not established by a fact in the provided input, place the item in reviewChecks rather than issues. Only raise it as an issue when the provided input itself establishes that the confirmed document is actually deficient or incomplete."
    );
    expect(text).toContain(
      '- Limit missingDocs to documents under "Not yet confirmed" that are genuinely required for this permit type.'
    );
    expect(text).toContain(
      '- When listing a missing document that corresponds to an item in the "Not yet confirmed" list, use that item\'s exact wording verbatim. Do not rephrase, abbreviate, or expand it. This ensures consistent tracking across review revisions.'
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

  it("does not delete or duplicate sections — output length is in the expected range", () => {
    const text = prompt();
    expect(text.length).toBeGreaterThan(2600);
    expect(text.length).toBeLessThan(6300);
  });
});

// ---------------------------------------------------------------------------
// Within-v8 correction: two legacy sentences (predating the reviewChecks
// field) told the model to route attached-document-sufficiency uncertainty
// into `issues`, contradicting the v8 issues-vs-reviewChecks distinction
// above. Both are fixed in place — PROMPT_VERSION stays "v8".
// ---------------------------------------------------------------------------

function userMessageWithLikelyCoveredBundle(): string {
  const profile: ReviewProfile = {
    id: "building-new-construction",
    displayName: "New Construction Building Permit",
    reviewerGuidance: "Verify full plan set completeness.",
    requiredDocuments: [
      "Site plan drawn to scale showing property lines, setbacks, and structure footprint",
      "Floor plan with dimensions, room labels, and door/window schedule",
    ],
    focusAreas: ["Plan completeness"],
  };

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
    profile,
  };

  return buildUserMessage(input);
}

describe("buildSystemPrompt / buildUserMessage — legacy issue-routing sentences fixed (within v8)", () => {
  it("PROMPT_VERSION is still v8 (this is a within-version correction, not a new version)", () => {
    expect(PROMPT_VERSION).toBe("v8");
  });

  it("no longer contains the legacy 'raise it as an issue with appropriate severity instead' sentence in buildSystemPrompt", () => {
    expect(prompt()).not.toContain(
      "If a confirmed document appears insufficient or incomplete, raise it as an issue with appropriate severity instead."
    );
  });

  it("no longer contains the legacy 'raise as an issue if sufficiency is uncertain' clause in buildUserMessage", () => {
    expect(userMessageWithLikelyCoveredBundle()).not.toContain(
      "raise as an issue if sufficiency is uncertain"
    );
  });

  it("buildSystemPrompt now routes unestablished document-insufficiency uncertainty to reviewChecks", () => {
    expect(prompt()).toContain(
      "- If a confirmed document appears insufficient or incomplete but that insufficiency is not established by a fact in the provided input, place the item in reviewChecks rather than issues. Only raise it as an issue when the provided input itself establishes that the confirmed document is actually deficient or incomplete."
    );
  });

  it("buildUserMessage now routes unverifiable likely-covered-bundle sufficiency to reviewChecks", () => {
    const text = userMessageWithLikelyCoveredBundle();
    expect(text).toContain(
      "Likely covered by attached bundle (not individually confirmed — do NOT list in missingDocs. If sufficiency cannot be verified from the metadata provided, place that verification item in reviewChecks rather than issues, unless the input itself establishes an actual deficiency.):"
    );
  });

  it("no longer contains the legacy 'raise it as an issue instead of a missing document' clause in the buildSystemPrompt 'Likely covered by attached bundle' bullet (third leftover instance, now fixed)", () => {
    expect(prompt()).not.toContain(
      "raise it as an issue instead of a missing document"
    );
  });

  it("buildSystemPrompt's 'Likely covered by attached bundle' bullet now routes unverifiable sufficiency to reviewChecks", () => {
    expect(prompt()).toContain(
      '- Do NOT list a document as missing if it appears under "Likely covered by attached bundle" — treat it as likely present. If its sufficiency or completeness cannot be verified from the metadata provided, place that verification item in reviewChecks rather than issues, unless the provided input itself establishes that the document is actually deficient or incomplete.'
    );
  });

  it("leaves the v8 issues-vs-reviewChecks distinction block unchanged", () => {
    const text = prompt();
    expect(text).toContain(
      "issues are confirmed deficiencies grounded in a fact actually present in the scope of work, title, address, jurisdiction, or artifact list. The verdict is computed from issues only — reviewChecks never affect the verdict, and reviewChecks entries must never be given a severity."
    );
    expect(text).toContain(
      "reviewChecks are non-blocking items for a human plan checker to verify: applicable code requirements whose compliance cannot be established from this metadata-only input, or conditions that are plausible but unconfirmed."
    );
    expect(text).toContain(
      "Uncertainty about whether a confirmed-attached document's contents satisfy some requirement belongs in reviewChecks, not issues, unless a fact already stated in the input establishes the requirement is actually unmet."
    );
  });

  it("leaves severity definitions unchanged", () => {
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

  it("leaves verdict logic unchanged", () => {
    const text = prompt();
    expect(text).toContain("- LIKELY_APPROVE: no CRITICAL or MAJOR issues");
    expect(text).toContain("- CONDITIONAL: one or more MAJOR issues, no CRITICAL");
    expect(text).toContain("- LIKELY_REJECT: one or more CRITICAL issues");
  });

  it("leaves the genuinely-missing-document severity calibration bullet unchanged (missingDocs + MAJOR issue routing)", () => {
    expect(prompt()).toContain(
      "If a required document is genuinely absent (already listed in missingDocs), classify the underlying compliance concern it would otherwise resolve as MAJOR, not CRITICAL, unless the scope of work independently establishes a specific code violation on facts already known. A missing document is ordinarily correctable through the normal revision/resubmission process, not grounds for automatic rejection by itself."
    );
  });

  it("buildUserMessage still lists genuinely-uncovered required documents under 'Not yet confirmed' so missingDocs behavior for absent docs is unaffected", () => {
    const text = userMessageWithLikelyCoveredBundle();
    expect(text).toContain("Not yet confirmed (flag in missingDocs if required for this permit type):");
    expect(text).toContain("None");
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

  it("the new v8 issues-vs-reviewChecks section specifically contains no benchmark leakage", () => {
    const text = prompt();
    const section = text.slice(
      text.indexOf("Distinguishing issues from reviewChecks:"),
      text.indexOf("Severity definitions:")
    );
    expect(section.length).toBeGreaterThan(0);
    for (const basename of BENCHMARK_CASE_BASENAMES) {
      expect(section).not.toContain(basename);
    }
    expect(section).not.toContain("Springfield, CA");
  });
});

// ---------------------------------------------------------------------------
// validateAndNormalize — reviewChecks normalization + backward compatibility.
// validateAndNormalize is exported for testability only (see the export-site
// comment in reviewer.ts); production code reaches it only via runReview().
// ---------------------------------------------------------------------------

describe("validateAndNormalize — reviewChecks", () => {
  function baseRaw(overrides: Record<string, unknown> = {}) {
    return {
      verdict: "LIKELY_APPROVE",
      summary: "Looks fine.",
      missingDocs: [],
      issues: [],
      ...overrides,
    };
  }

  it("normalizes a response with no reviewChecks field (historical v5/v6/v7 shape) to an empty array without throwing", () => {
    const result = validateAndNormalize(baseRaw());
    expect(result.reviewChecks).toEqual([]);
  });

  it("does not throw and normalizes to [] when reviewChecks is present but not an array", () => {
    const result = validateAndNormalize(baseRaw({ reviewChecks: "not an array" }));
    expect(result.reviewChecks).toEqual([]);
  });

  it("valid reviewChecks entries survive normalization unchanged", () => {
    const result = validateAndNormalize(
      baseRaw({
        reviewChecks: [
          {
            category: "Energy Compliance",
            description: "Confirm Title 24 forms cover the altered envelope area once submitted.",
            codeReference: "Title 24 Part 6",
          },
        ],
      })
    );
    expect(result.reviewChecks).toEqual([
      {
        category: "Energy Compliance",
        description: "Confirm Title 24 forms cover the altered envelope area once submitted.",
        codeReference: "Title 24 Part 6",
      },
    ]);
  });

  it("drops non-object array entries but keeps well-formed siblings, matching the issues/missingDocs filtering philosophy", () => {
    const result = validateAndNormalize(
      baseRaw({
        reviewChecks: [
          null,
          "a string, not an object",
          42,
          { category: "Setback", description: "Verify dimensioned setbacks once site plan is reviewed.", codeReference: null },
        ],
      })
    );
    expect(result.reviewChecks).toHaveLength(1);
    expect(result.reviewChecks[0].category).toBe("Setback");
  });

  it("defaults a missing/invalid category to 'General' and a missing/invalid description to '', same as issues", () => {
    const result = validateAndNormalize(
      baseRaw({
        reviewChecks: [{ codeReference: null }],
      })
    );
    expect(result.reviewChecks).toEqual([{ category: "General", description: "", codeReference: null }]);
  });

  it("normalizes an invalid or 'null'-string codeReference to null", () => {
    const result = validateAndNormalize(
      baseRaw({
        reviewChecks: [
          { category: "Egress", description: "Check window sizing once elevations are reviewed.", codeReference: "null" },
          { category: "Egress", description: "Check window sizing once elevations are reviewed.", codeReference: 42 },
        ],
      })
    );
    expect(result.reviewChecks[0].codeReference).toBeNull();
    expect(result.reviewChecks[1].codeReference).toBeNull();
  });

  it("strips any severity-like field from a reviewChecks entry — the normalized shape has no severity property", () => {
    const result = validateAndNormalize(
      baseRaw({
        reviewChecks: [
          {
            severity: "CRITICAL",
            category: "Structural Documentation",
            description: "Extremely severe-sounding hypothetical concern.",
            codeReference: null,
          },
        ],
      })
    );
    expect(result.reviewChecks[0]).not.toHaveProperty("severity");
    expect(Object.keys(result.reviewChecks[0]).sort()).toEqual(["category", "codeReference", "description"]);
  });

  it("a populated reviewChecks array does not change the model-reported verdict — verdict passes through untouched regardless of reviewChecks content", () => {
    const result = validateAndNormalize(
      baseRaw({
        verdict: "LIKELY_APPROVE",
        issues: [],
        reviewChecks: [
          {
            category: "Structural Documentation",
            description: "Severe-sounding unconfirmed structural concern that must not gate the verdict.",
            codeReference: null,
          },
          {
            category: "Fire Separation",
            description: "Another severe-sounding unconfirmed concern.",
            codeReference: null,
          },
        ],
      })
    );
    // validateAndNormalize never reads reviewChecks when validating/normalizing
    // `verdict` — verdict is taken as-is from the model's self-reported value
    // (see the VALID_VERDICTS check), exactly as it always has been for `issues`.
    expect(result.verdict).toBe("LIKELY_APPROVE");
  });
});
