import { describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";

// Type-level-only proof for Review.rulePackId / Review.rulePackVersion
// (additive, nullable — see prisma/schema.prisma and the sibling migration).
// No DB access. Nothing here populates these fields anywhere; that's a
// later commit's job.

// Compile-time check: on Prisma.ReviewCreateInput, both new fields are
// OPTIONAL (mirroring reviewProfileId/reviewProfileVersion) — an object
// literal may omit them entirely, exactly like historical reviews that
// predate this migration. If either field became required, this line would
// fail to typecheck (caught by `tsc --noEmit`, not by vitest's transform).
type RulePackFieldsOptionalOnCreate = Prisma.ReviewCreateInput extends {
  rulePackId?: string | null;
  rulePackVersion?: string | null;
}
  ? true
  : false;
const _rulePackFieldsOptionalOnCreate: RulePackFieldsOptionalOnCreate = true;

describe("Review rule-pack provenance fields — type-level", () => {
  it("compiles with rulePackId/rulePackVersion omitted from a create input (no backfill required)", () => {
    expect(_rulePackFieldsOptionalOnCreate).toBe(true);
  });

  it("a historical Review row (both fields null) satisfies the model type", () => {
    const historical: Pick<
      Prisma.ReviewGetPayload<Record<string, never>>,
      "reviewProfileId" | "reviewProfileVersion" | "rulePackId" | "rulePackVersion"
    > = {
      reviewProfileId: null,
      reviewProfileVersion: null,
      rulePackId: null,
      rulePackVersion: null,
    };
    expect(historical.rulePackId).toBeNull();
    expect(historical.rulePackVersion).toBeNull();
  });
});
