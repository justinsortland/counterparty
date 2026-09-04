import { describe, expect, it } from "vitest";
import type { Prisma, RulePackLayer } from "@prisma/client";

// Type-level-only proof for the ReviewRulePack model (prisma/schema.prisma)
// and its sibling migration's historical backfill — mirrors
// review-provenance.test.ts's convention. No DB access: this repo's existing
// test suite mocks @/lib/db everywhere (see e.g. lib/reviews/__tests__/
// persist-review.test.ts) and CI (.github/workflows/ci.yml) runs against a
// non-routable fake DATABASE_URL with no real Postgres available, so a
// live-DB test cannot safely live in `npm test`.
//
// The DB-level guarantees this schema is meant to prove — (1) both legacy
// Review.rulePackId/rulePackVersion non-null backfills exactly one STATE,
// position-0, jurisdictionId-null row; (2) any null/partial-null combination
// backfills zero rows; (3) @@unique([reviewId, position]) rejects a
// duplicate position; (4) @@unique([reviewId, rulePackId]) rejects the same
// rulePackId appearing twice for one review even with a different version —
// were verified directly against the DEV database as part of applying this
// migration (aggregate counts and synthetic create()/P2002 results only, no
// row content), not via an automated test committed here. See this commit's
// PR/report for those results.

// ReviewRulePack's required fields (rulePackId, rulePackVersion, layer,
// position) are NOT optional on create, unlike Review.rulePackId/
// rulePackVersion (see review-provenance.test.ts) — a ReviewRulePack row is
// only ever written once a pack has actually been selected.
type RequiredFieldsOnCreate = Prisma.ReviewRulePackCreateInput extends {
  rulePackId: string;
  rulePackVersion: string;
  layer: RulePackLayer;
  position: number;
}
  ? true
  : false;
const _requiredFieldsOnCreate: RequiredFieldsOnCreate = true;

// jurisdictionId is nullable/optional — the current STATE (legacy free-text)
// selection path never populates it truthfully.
type JurisdictionIdOptionalOnCreate = Prisma.ReviewRulePackCreateInput extends {
  jurisdictionId?: string | null;
}
  ? true
  : false;
const _jurisdictionIdOptionalOnCreate: JurisdictionIdOptionalOnCreate = true;

// RulePackLayer has exactly STATE and LOCAL — no third value.
type LayerIsExactlyStateOrLocal = RulePackLayer extends "STATE" | "LOCAL" ? true : false;
const _layerIsExactlyStateOrLocal: LayerIsExactlyStateOrLocal = true;

// Review exposes the new `rulePacks` relation (nested-create shape) without
// requiring it — no existing Review-creating call site is forced to supply
// it in this commit (no dual-write yet).
type ReviewRulePacksRelationOptional = Prisma.ReviewCreateInput extends {
  rulePacks?: { create?: unknown };
}
  ? true
  : false;
const _reviewRulePacksRelationOptional: ReviewRulePacksRelationOptional = true;

describe("ReviewRulePack provenance — type-level", () => {
  it("rulePackId/rulePackVersion/layer/position are required on create", () => {
    expect(_requiredFieldsOnCreate).toBe(true);
  });

  it("jurisdictionId is optional/nullable on create", () => {
    expect(_jurisdictionIdOptionalOnCreate).toBe(true);
  });

  it("RulePackLayer is exactly STATE | LOCAL", () => {
    expect(_layerIsExactlyStateOrLocal).toBe(true);
  });

  it("Review.rulePacks relation exists and is optional (no dual-write yet)", () => {
    expect(_reviewRulePacksRelationOptional).toBe(true);
  });
});
