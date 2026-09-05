import { describe, it, expect } from "vitest";
import {
  formatReviewProfileLabel,
  formatRulePackEntryLabel,
  formatRulePacksLabel,
} from "../format-review-provenance";

describe("formatReviewProfileLabel", () => {
  it("formats as '<id> (<version>)' when both are present", () => {
    expect(formatReviewProfileLabel("building-adu", "v1")).toBe("building-adu (v1)");
  });

  it("returns 'Not recorded' when both are null (historical pre-migration review)", () => {
    expect(formatReviewProfileLabel(null, null)).toBe("Not recorded");
  });

  it("fails soft to 'Not recorded' when only reviewProfileId is present (defensive, not an expected real path)", () => {
    expect(formatReviewProfileLabel("building-adu", null)).toBe("Not recorded");
  });

  it("fails soft to 'Not recorded' when only reviewProfileVersion is present (defensive, not an expected real path)", () => {
    expect(formatReviewProfileLabel(null, "v1")).toBe("Not recorded");
  });
});

// ---------------------------------------------------------------------------
// formatRulePackEntryLabel / formatRulePacksLabel — multi-pack provenance
// milestone (Commit 3). Source of truth is a Review's OWN persisted
// ReviewRulePack rows, passed in by the caller — this module never reads
// the legacy singular rulePackId/rulePackVersion mirror and never consults
// current Submission jurisdiction/resolution state.
// ---------------------------------------------------------------------------

describe("formatRulePackEntryLabel", () => {
  it("uses the registered pack's friendly displayName + version for the real California pack", () => {
    expect(formatRulePackEntryLabel({ rulePackId: "california-building-adu", rulePackVersion: "v1", position: 0 })).toBe(
      "California Building ADU v1"
    );
  });

  it("falls back to a safe 'Rule pack <id> <version>' string for a pack id no longer in the current registry (never invents a friendly name)", () => {
    expect(formatRulePackEntryLabel({ rulePackId: "retired-pack", rulePackVersion: "v3", position: 0 })).toBe(
      "Rule pack retired-pack v3"
    );
  });

  it("falls back the same way when the id IS registered but at a DIFFERENT version than recorded (never presents current metadata for a different historical version)", () => {
    expect(
      formatRulePackEntryLabel({ rulePackId: "california-building-adu", rulePackVersion: "v99", position: 0 })
    ).toBe("Rule pack california-building-adu v99");
  });
});

describe("formatRulePacksLabel", () => {
  it("returns null for zero entries (zero-pack Review — omit the line, never fabricate a value)", () => {
    expect(formatRulePacksLabel([])).toBeNull();
  });

  it("renders a single STATE-only pack as one segment (historical-compatibility shape: backfilled one-row Reviews)", () => {
    expect(formatRulePacksLabel([{ rulePackId: "california-building-adu", rulePackVersion: "v1", position: 0 }])).toBe(
      "California Building ADU v1"
    );
  });

  it("joins multiple entries with ' · ' in position order, even when passed out of order", () => {
    const label = formatRulePacksLabel([
      { rulePackId: "retired-local-pack", rulePackVersion: "v1", position: 1 },
      { rulePackId: "california-building-adu", rulePackVersion: "v1", position: 0 },
    ]);
    expect(label).toBe("California Building ADU v1 · Rule pack retired-local-pack v1");
  });

  it("supports a future LOCAL-only Review shape (zero STATE + one LOCAL pack) — display never depends on a STATE entry or the legacy mirror", () => {
    // A genuinely unregistered id — deliberately NOT "los-angeles-county-
    // building-adu" (a real registered LOCAL pack as of this milestone; see
    // the dedicated test below) — so this still proves the "not in the
    // current registry" fallback path, not the real-pack lookup path.
    const label = formatRulePacksLabel([
      { rulePackId: "future-city-building-adu", rulePackVersion: "v1", position: 0 },
    ]);
    expect(label).toBe("Rule pack future-city-building-adu v1");
  });

  it("renders the real, now-registered Los Angeles County LOCAL pack's own displayName alongside the STATE pack (first production LOCAL pack)", () => {
    const label = formatRulePacksLabel([
      { rulePackId: "los-angeles-county-building-adu", rulePackVersion: "v1", position: 1 },
      { rulePackId: "california-building-adu", rulePackVersion: "v1", position: 0 },
    ]);
    expect(label).toBe("California Building ADU v1 · Los Angeles County Building ADU v1");
  });

  it("supports more than two ordered entries generically — not hard-coded to exactly one STATE + one LOCAL slot", () => {
    const label = formatRulePacksLabel([
      { rulePackId: "pack-a", rulePackVersion: "v1", position: 0 },
      { rulePackId: "pack-b", rulePackVersion: "v1", position: 1 },
      { rulePackId: "pack-c", rulePackVersion: "v1", position: 2 },
    ]);
    expect(label).toBe("Rule pack pack-a v1 · Rule pack pack-b v1 · Rule pack pack-c v1");
  });
});
