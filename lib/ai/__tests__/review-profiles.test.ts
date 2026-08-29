import { describe, it, expect } from "vitest";
import { selectProfile, REVIEW_PROFILES_VERSION } from "../review-profiles";
import type { PermitType, ProjectType } from "@prisma/client";

// ---------------------------------------------------------------------------
// Every profile selectProfile() can return must expose a stable `id`, and
// REVIEW_PROFILES_VERSION is the single explicit, human-readable version for
// the whole profile-definition set (see review-profiles.ts for why this is a
// shared constant rather than a per-profile field in this codebase today).
// ---------------------------------------------------------------------------

const SELECTIONS: { permitType: PermitType; projectType: ProjectType }[] = [
  { permitType: "ELECTRICAL", projectType: "OTHER" },
  { permitType: "PLUMBING", projectType: "OTHER" },
  { permitType: "MECHANICAL", projectType: "OTHER" },
  { permitType: "ZONING", projectType: "OTHER" },
  { permitType: "GRADING", projectType: "OTHER" },
  { permitType: "BUILDING", projectType: "ADU" },
  { permitType: "BUILDING", projectType: "NEW_CONSTRUCTION" },
  { permitType: "BUILDING", projectType: "REMODEL" },
  { permitType: "BUILDING", projectType: "ADDITION" },
  { permitType: "BUILDING", projectType: "DECK_PATIO" },
];

describe("REVIEW_PROFILES_VERSION", () => {
  it("is a non-empty, explicit version string", () => {
    expect(typeof REVIEW_PROFILES_VERSION).toBe("string");
    expect(REVIEW_PROFILES_VERSION.length).toBeGreaterThan(0);
  });
});

describe("selectProfile — stable id", () => {
  it.each(SELECTIONS)(
    "returns a profile with a stable, non-empty id for permitType=$permitType projectType=$projectType",
    ({ permitType, projectType }) => {
      const profile = selectProfile(permitType, projectType);
      expect(typeof profile.id).toBe("string");
      expect(profile.id.length).toBeGreaterThan(0);
    }
  );

  it("returns the same profile id across repeated calls for the same inputs (deterministic selection)", () => {
    const a = selectProfile("BUILDING", "ADU");
    const b = selectProfile("BUILDING", "ADU");
    expect(a.id).toBe(b.id);
    expect(a.id).toBe("building-adu");
  });

  it("falls back to the generic profile's stable id for an unmapped BUILDING projectType", () => {
    const profile = selectProfile("BUILDING", "POOL");
    expect(profile.id).toBe("generic");
  });
});
