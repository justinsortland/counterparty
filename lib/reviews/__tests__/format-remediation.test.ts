import { describe, it, expect } from "vitest";
import { parseRemediation, formatRemediationForDisplay, REMEDIATION_HEADING } from "../format-remediation";
import type { IssueRemediation } from "@/lib/ai/reviewer";

// ---------------------------------------------------------------------------
// parseRemediation — read-side reconstruction of a ReviewIssue row's three
// remediation* columns back into IssueRemediation | null. See format-
// remediation.ts's header comment for the conservative-degradation
// rationale, matching parseEvidenceItems()'s existing precedent.
// ---------------------------------------------------------------------------

describe("parseRemediation — all-null (genuine null / historical row)", () => {
  it("reconstructs to null when all three columns are null", () => {
    expect(
      parseRemediation({ remediationActionType: null, remediationAction: null, remediationTarget: null })
    ).toBeNull();
  });
});

describe("parseRemediation — valid reconstruction", () => {
  it("reconstructs a valid remediation with a target", () => {
    expect(
      parseRemediation({
        remediationActionType: "UPLOAD_DOCUMENT",
        remediationAction: "Submit the site plan.",
        remediationTarget: "Dimensioned site plan",
      })
    ).toEqual({
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit the site plan.",
      target: "Dimensioned site plan",
    });
  });

  it("reconstructs a valid remediation with no target (remediationTarget null) — target omitted", () => {
    expect(
      parseRemediation({
        remediationActionType: "RESOLVE_WITH_AHJ",
        remediationAction: "Confirm the requirement with the AHJ.",
        remediationTarget: null,
      })
    ).toEqual({
      actionType: "RESOLVE_WITH_AHJ",
      action: "Confirm the requirement with the AHJ.",
    });
  });

  it.each([
    "UPLOAD_DOCUMENT",
    "REVISE_DOCUMENT",
    "PROVIDE_INFORMATION",
    "RESOLVE_WITH_AHJ",
    "NO_ACTION",
  ])("reconstructs actionType %s", (actionType) => {
    expect(
      parseRemediation({ remediationActionType: actionType, remediationAction: "Do the thing.", remediationTarget: null })
    ).toEqual({ actionType, action: "Do the thing." });
  });

  it("trims stored action/target text", () => {
    expect(
      parseRemediation({
        remediationActionType: "PROVIDE_INFORMATION",
        remediationAction: "  Clarify the scope.  ",
        remediationTarget: "  Some target  ",
      })
    ).toEqual({
      actionType: "PROVIDE_INFORMATION",
      action: "Clarify the scope.",
      target: "Some target",
    });
  });
});

describe("parseRemediation — malformed/partial historical data degrades to null, not invented values", () => {
  it("remediationActionType set but remediationAction null — degrades to null (partial combination)", () => {
    expect(
      parseRemediation({
        remediationActionType: "UPLOAD_DOCUMENT",
        remediationAction: null,
        remediationTarget: "Site plan",
      })
    ).toBeNull();
  });

  it("remediationAction set but remediationActionType null — degrades to null (partial combination)", () => {
    expect(
      parseRemediation({
        remediationActionType: null,
        remediationAction: "Submit the site plan.",
        remediationTarget: null,
      })
    ).toBeNull();
  });

  it("only remediationTarget set — degrades to null (partial combination)", () => {
    expect(
      parseRemediation({ remediationActionType: null, remediationAction: null, remediationTarget: "Site plan" })
    ).toBeNull();
  });

  it("an actionType outside the current taxonomy degrades to null rather than being passed through", () => {
    expect(
      parseRemediation({
        remediationActionType: "SOME_FUTURE_ACTION_TYPE",
        remediationAction: "Do something.",
        remediationTarget: null,
      })
    ).toBeNull();
  });

  it("a blank (whitespace-only) remediationAction degrades to null", () => {
    expect(
      parseRemediation({ remediationActionType: "NO_ACTION", remediationAction: "   ", remediationTarget: null })
    ).toBeNull();
  });

  it("a blank (whitespace-only) remediationTarget is treated as absent, not preserved as an empty target", () => {
    expect(
      parseRemediation({
        remediationActionType: "UPLOAD_DOCUMENT",
        remediationAction: "Submit the site plan.",
        remediationTarget: "   ",
      })
    ).toEqual({ actionType: "UPLOAD_DOCUMENT", action: "Submit the site plan." });
  });
});

// ---------------------------------------------------------------------------
// formatRemediationForDisplay — the UI-facing formatter (Commit 3). Covers
// every RemediationActionType, the target redundancy/trust rules, and the
// null/no-remediation case.
// ---------------------------------------------------------------------------

describe("formatRemediationForDisplay — null remediation", () => {
  it("returns null for a null remediation (no empty 'What to do next' block)", () => {
    expect(formatRemediationForDisplay(null)).toBeNull();
  });
});

describe("formatRemediationForDisplay — REMEDIATION_HEADING", () => {
  it("is the shared 'What to do next' heading text (no raw enum, no trailing punctuation)", () => {
    expect(REMEDIATION_HEADING).toBe("What to do next");
  });
});

describe("formatRemediationForDisplay — UPLOAD_DOCUMENT", () => {
  it("shows a friendly label, the action text, and the target when target adds clarity", () => {
    const remediation: IssueRemediation = {
      actionType: "UPLOAD_DOCUMENT",
      action: "Provide the missing document.",
      target: "Dimensioned site plan",
    };
    expect(formatRemediationForDisplay(remediation)).toEqual({
      label: "Upload document",
      action: "Provide the missing document.",
      target: "Dimensioned site plan",
    });
  });

  it("never renders the raw actionType enum as the label", () => {
    const remediation: IssueRemediation = {
      actionType: "UPLOAD_DOCUMENT",
      action: "Provide the missing document.",
    };
    const formatted = formatRemediationForDisplay(remediation);
    expect(formatted?.label).not.toBe("UPLOAD_DOCUMENT");
  });

  it("omits target when action text already names it (case-insensitive redundancy check)", () => {
    const remediation: IssueRemediation = {
      actionType: "UPLOAD_DOCUMENT",
      action: "Submit a Dimensioned Site Plan showing all setbacks.",
      target: "dimensioned site plan",
    };
    expect(formatRemediationForDisplay(remediation)).toEqual({
      label: "Upload document",
      action: "Submit a Dimensioned Site Plan showing all setbacks.",
    });
  });

  it("has no target field at all when target is absent (not a null/placeholder target)", () => {
    const remediation: IssueRemediation = {
      actionType: "UPLOAD_DOCUMENT",
      action: "Provide the missing document.",
    };
    const formatted = formatRemediationForDisplay(remediation);
    expect(formatted).toEqual({ label: "Upload document", action: "Provide the missing document." });
    expect(formatted).not.toHaveProperty("target");
  });
});

describe("formatRemediationForDisplay — REVISE_DOCUMENT", () => {
  it("shows the action text with a friendly label and never the raw enum", () => {
    const remediation: IssueRemediation = {
      actionType: "REVISE_DOCUMENT",
      action: "Update the plan set to show the corrected setback dimension.",
    };
    expect(formatRemediationForDisplay(remediation)).toEqual({
      label: "Revise document",
      action: "Update the plan set to show the corrected setback dimension.",
    });
  });

  it("never surfaces a target even if one is present (unvalidated for this actionType)", () => {
    const remediation: IssueRemediation = {
      actionType: "REVISE_DOCUMENT",
      action: "Update the plan set.",
      target: "Some unvalidated model-authored text",
    };
    const formatted = formatRemediationForDisplay(remediation);
    expect(formatted).toEqual({ label: "Revise document", action: "Update the plan set." });
    expect(formatted).not.toHaveProperty("target");
  });
});

describe("formatRemediationForDisplay — PROVIDE_INFORMATION", () => {
  it("shows the action text with a friendly label", () => {
    const remediation: IssueRemediation = {
      actionType: "PROVIDE_INFORMATION",
      action: "Clarify whether the ADU is attached or detached.",
    };
    expect(formatRemediationForDisplay(remediation)).toEqual({
      label: "Provide information",
      action: "Clarify whether the ADU is attached or detached.",
    });
  });
});

describe("formatRemediationForDisplay — RESOLVE_WITH_AHJ", () => {
  it("shows the action text exactly as stored — no design-revision language injected by the formatter", () => {
    const remediation: IssueRemediation = {
      actionType: "RESOLVE_WITH_AHJ",
      action: "Confirm the cited local setback requirement with the AHJ.",
    };
    expect(formatRemediationForDisplay(remediation)).toEqual({
      label: "Confirm with AHJ",
      action: "Confirm the cited local setback requirement with the AHJ.",
    });
  });
});

describe("formatRemediationForDisplay — NO_ACTION", () => {
  it("still renders a meaningful action string under the same heading (not hidden)", () => {
    const remediation: IssueRemediation = {
      actionType: "NO_ACTION",
      action: "No corrective action is required for this observation.",
    };
    expect(formatRemediationForDisplay(remediation)).toEqual({
      label: "Informational",
      action: "No corrective action is required for this observation.",
    });
  });
});

// ---------------------------------------------------------------------------
// End-to-end read path: parseRemediation() -> formatRemediationForDisplay()
// against raw persisted-row shapes, matching how the UI actually calls both
// functions together.
// ---------------------------------------------------------------------------

describe("parseRemediation + formatRemediationForDisplay — end-to-end read path", () => {
  it("historical row with all-null remediation columns renders nothing", () => {
    const parsed = parseRemediation({
      remediationActionType: null,
      remediationAction: null,
      remediationTarget: null,
    });
    expect(formatRemediationForDisplay(parsed)).toBeNull();
  });

  it("a valid persisted row renders", () => {
    const parsed = parseRemediation({
      remediationActionType: "UPLOAD_DOCUMENT",
      remediationAction: "Provide the missing document before resubmitting.",
      remediationTarget: "Site plan",
    });
    expect(formatRemediationForDisplay(parsed)).toEqual({
      label: "Upload document",
      action: "Provide the missing document before resubmitting.",
      target: "Site plan",
    });
  });

  it("a corrupt/partial row degrades safely to no remediation block, not a crash", () => {
    const parsed = parseRemediation({
      remediationActionType: "UPLOAD_DOCUMENT",
      remediationAction: null,
      remediationTarget: "Site plan",
    });
    expect(formatRemediationForDisplay(parsed)).toBeNull();
  });

  it("an unknown persisted actionType never leaks through as trusted taxonomy", () => {
    const parsed = parseRemediation({
      remediationActionType: "SOME_FUTURE_ACTION_TYPE",
      remediationAction: "Do something.",
      remediationTarget: null,
    });
    expect(parsed).toBeNull();
    expect(formatRemediationForDisplay(parsed)).toBeNull();
  });
});
