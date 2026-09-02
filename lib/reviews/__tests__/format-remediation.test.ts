import { describe, it, expect } from "vitest";
import { parseRemediation } from "../format-remediation";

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
