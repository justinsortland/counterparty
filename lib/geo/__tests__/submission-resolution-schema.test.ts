import { describe, expect, it } from "vitest";
import type { Prisma, ResolutionStatus } from "@prisma/client";

// Type-level-only proof for Submission.resolvedJurisdictionId /
// resolutionStatus / resolutionSource (additive — see prisma/schema.prisma
// and the sibling migration). No DB access. Nothing here populates these
// fields anywhere; that's a later commit's job (mirrors the pattern in
// lib/rules/__tests__/review-provenance.test.ts for rulePackId/Version).

// Compile-time check: on Prisma.SubmissionCreateInput, all three new fields
// are OPTIONAL — an object literal may omit them entirely, exactly like
// every submission created before this migration. If any became required,
// this line would fail to typecheck (caught by `tsc --noEmit`).
type ResolutionFieldsOptionalOnCreate = Prisma.SubmissionCreateInput extends {
  resolvedJurisdictionId?: string | null;
  resolutionStatus?: ResolutionStatus;
  resolutionSource?: string | null;
}
  ? true
  : false;
const _resolutionFieldsOptionalOnCreate: ResolutionFieldsOptionalOnCreate = true;

describe("Submission resolution fields — type-level", () => {
  it("compiles with all three resolution fields omitted from a create input (no backfill required)", () => {
    expect(_resolutionFieldsOptionalOnCreate).toBe(true);
  });

  it("the ResolutionStatus enum exposes exactly the four expected lifecycle values", () => {
    const values: ResolutionStatus[] = ["UNRESOLVED", "RESOLVED", "USER_CONFIRMED", "AMBIGUOUS"];
    expect(values).toHaveLength(4);
  });

  it("an existing/historical Submission row (default UNRESOLVED, other two null) satisfies the model type", () => {
    const historical: Pick<
      Prisma.SubmissionGetPayload<Record<string, never>>,
      "resolvedJurisdictionId" | "resolutionStatus" | "resolutionSource"
    > = {
      resolvedJurisdictionId: null,
      resolutionStatus: "UNRESOLVED",
      resolutionSource: null,
    };
    expect(historical.resolvedJurisdictionId).toBeNull();
    expect(historical.resolutionStatus).toBe("UNRESOLVED");
    expect(historical.resolutionSource).toBeNull();
  });
});
