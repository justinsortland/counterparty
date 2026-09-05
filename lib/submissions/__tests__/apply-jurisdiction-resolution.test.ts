import { describe, expect, it, vi, beforeEach } from "vitest";

// Mocks @/lib/db and the pure resolveSubmissionJurisdiction() orchestrator,
// following the same convention as lib/reviews/__tests__/persist-review.test.ts
// (vi.hoisted mocks + vi.mock("@/lib/db")).

const {
  mockUpdateMany,
  mockResolveSubmissionJurisdiction,
  mockTransaction,
  mockTxFindUnique,
  mockTxUpsert,
} = vi.hoisted(() => ({
  mockUpdateMany: vi.fn(),
  mockResolveSubmissionJurisdiction: vi.fn(),
  mockTransaction: vi.fn(),
  mockTxFindUnique: vi.fn(),
  mockTxUpsert: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    submission: { updateMany: mockUpdateMany },
    $transaction: mockTransaction,
  },
}));

vi.mock("@/lib/geo/resolve-submission-jurisdiction", () => ({
  resolveSubmissionJurisdiction: mockResolveSubmissionJurisdiction,
}));

const { applySubmissionJurisdictionResolution } = await import("../apply-jurisdiction-resolution");

function makeTx(currentAddress: string | null) {
  return {
    submission: {
      findUnique: mockTxFindUnique.mockResolvedValue(currentAddress === null ? null : { address: currentAddress }),
    },
    submissionApplicabilityFact: { upsert: mockTxUpsert },
  };
}

const RESOLVED_OUTCOME = {
  resolvedJurisdictionId: "us-ca-los-angeles-county",
  resolutionStatus: "RESOLVED",
  resolutionSource: "census+curated-mapping",
};

beforeEach(() => {
  mockUpdateMany.mockReset();
  mockResolveSubmissionJurisdiction.mockReset();
  mockTransaction.mockReset();
  mockTxFindUnique.mockReset();
  mockTxUpsert.mockReset();

  mockUpdateMany.mockResolvedValue({ count: 1 });
  mockResolveSubmissionJurisdiction.mockResolvedValue(RESOLVED_OUTCOME);
  mockTxUpsert.mockResolvedValue(undefined);
  // Default: the transaction sees the SAME address the caller resolved for
  // (no concurrent address change) — individual tests override this to
  // simulate a stale/raced result.
  mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
    await callback(makeTx("1 Example Way"));
  });
});

describe("applySubmissionJurisdictionResolution — successful outcome", () => {
  it("persists the resolved outcome via updateMany guarded on id + the resolved address", async () => {
    await applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "1 Example Way" });

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "sub-1", address: "1 Example Way" },
      data: {
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "RESOLVED",
        resolutionSource: "census+curated-mapping",
      },
    });
  });
});

describe("applySubmissionJurisdictionResolution — resolver throws unexpectedly", () => {
  it("never throws, and does not attempt a DB write", async () => {
    mockResolveSubmissionJurisdiction.mockRejectedValue(new Error("unexpected"));

    await expect(
      applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "1 Example Way" })
    ).resolves.toBeUndefined();
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});

describe("applySubmissionJurisdictionResolution — DB write fails", () => {
  it("never throws even if the guarded updateMany rejects", async () => {
    mockUpdateMany.mockRejectedValue(new Error("db unavailable"));

    await expect(
      applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "1 Example Way" })
    ).resolves.toBeUndefined();
  });
});

describe("applySubmissionJurisdictionResolution — stale-result / race protection", () => {
  it("discards a stale resolver result for address A when the row's address has since changed to B (deterministic fake-db simulation)", async () => {
    // Simulates real Postgres updateMany WHERE semantics: only mutates the
    // row if its CURRENT address still matches the `where.address` guard.
    const row = { id: "sub-1", address: "A", resolvedJurisdictionId: null, resolutionStatus: "UNRESOLVED", resolutionSource: null };
    mockUpdateMany.mockImplementation(async ({ where, data }) => {
      if (where.id === row.id && where.address === row.address) {
        Object.assign(row, data);
        return { count: 1 };
      }
      return { count: 0 };
    });

    // Resolution for address "A" begins (slow Census request in flight)...
    mockResolveSubmissionJurisdiction.mockResolvedValue({
      resolvedJurisdictionId: "us-ca-los-angeles-county",
      resolutionStatus: "RESOLVED",
      resolutionSource: "census+curated-mapping",
    });
    const stalePromise = applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "A" });

    // ...meanwhile a newer edit changes the row's address to "B" and its own
    // (separate) address-change invalidation already reset resolution fields.
    row.address = "B";
    row.resolvedJurisdictionId = null;
    row.resolutionStatus = "UNRESOLVED";
    row.resolutionSource = null;

    // The stale "A" resolution now finishes and attempts to persist.
    await stalePromise;

    // It must NOT have overwritten the row — resolution for "B" is what
    // should ultimately win, not the stale "A" result.
    expect(row.address).toBe("B");
    expect(row.resolvedJurisdictionId).toBeNull();
    expect(row.resolutionStatus).toBe("UNRESOLVED");
    expect(row.resolutionSource).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Coastal Zone applicability-fact persistence (Coastal Zone gating commit).
// ---------------------------------------------------------------------------

describe("applySubmissionJurisdictionResolution — coastal-zone fact, trusted INSIDE/OUTSIDE", () => {
  it("upserts an INSIDE fact inside a transaction guarded by the resolved address", async () => {
    mockResolveSubmissionJurisdiction.mockResolvedValue({
      ...RESOLVED_OUTCOME,
      coastalZoneFact: { factValue: "INSIDE", source: "government-gis" },
    });

    await applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "1 Example Way" });

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockTxFindUnique).toHaveBeenCalledWith({ where: { id: "sub-1" }, select: { address: true } });
    expect(mockTxUpsert).toHaveBeenCalledWith({
      where: { submissionId_factKey: { submissionId: "sub-1", factKey: "coastal-zone" } },
      create: { submissionId: "sub-1", factKey: "coastal-zone", factValue: "INSIDE", source: "government-gis" },
      update: { factValue: "INSIDE", source: "government-gis" },
    });
  });

  it("upserts an OUTSIDE fact the same way", async () => {
    mockResolveSubmissionJurisdiction.mockResolvedValue({
      ...RESOLVED_OUTCOME,
      coastalZoneFact: { factValue: "OUTSIDE", source: "government-gis" },
    });

    await applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "1 Example Way" });

    expect(mockTxUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ factValue: "OUTSIDE" }),
        update: expect.objectContaining({ factValue: "OUTSIDE" }),
      })
    );
  });
});

describe("applySubmissionJurisdictionResolution — coastal-zone fact, no trusted result", () => {
  it("writes no fact row when the outcome carries no coastalZoneFact (UNKNOWN/ERROR)", async () => {
    mockResolveSubmissionJurisdiction.mockResolvedValue(RESOLVED_OUTCOME);

    await applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "1 Example Way" });

    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockTxUpsert).not.toHaveBeenCalled();
  });

  it("never throws when the fact transaction itself rejects", async () => {
    mockResolveSubmissionJurisdiction.mockResolvedValue({
      ...RESOLVED_OUTCOME,
      coastalZoneFact: { factValue: "INSIDE", source: "government-gis" },
    });
    mockTransaction.mockRejectedValue(new Error("db unavailable"));

    await expect(
      applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "1 Example Way" })
    ).resolves.toBeUndefined();
  });
});

describe("applySubmissionJurisdictionResolution — coastal-zone fact stale-write protection", () => {
  it("discards a stale GIS result for address A when the submission's CURRENT address has since changed to B — never upserts", async () => {
    mockResolveSubmissionJurisdiction.mockResolvedValue({
      ...RESOLVED_OUTCOME,
      coastalZoneFact: { factValue: "INSIDE", source: "government-gis" },
    });
    // The re-read inside the transaction sees address "B" — a newer edit
    // has already landed by the time this (slow) GIS result is ready to
    // persist for the OLD address "A".
    mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
      await callback(makeTx("B"));
    });

    await applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "A" });

    expect(mockTxFindUnique).toHaveBeenCalledWith({ where: { id: "sub-1" }, select: { address: true } });
    expect(mockTxUpsert).not.toHaveBeenCalled();
  });

  it("does not re-create a fact row for a submission that no longer exists (deleted/race)", async () => {
    mockResolveSubmissionJurisdiction.mockResolvedValue({
      ...RESOLVED_OUTCOME,
      coastalZoneFact: { factValue: "OUTSIDE", source: "government-gis" },
    });
    mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
      await callback(makeTx(null));
    });

    await applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "1 Example Way" });

    expect(mockTxUpsert).not.toHaveBeenCalled();
  });

  it("upserts when the transaction confirms the address still matches (no race)", async () => {
    mockResolveSubmissionJurisdiction.mockResolvedValue({
      ...RESOLVED_OUTCOME,
      coastalZoneFact: { factValue: "OUTSIDE", source: "government-gis" },
    });
    mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
      await callback(makeTx("1 Example Way"));
    });

    await applySubmissionJurisdictionResolution({ submissionId: "sub-1", address: "1 Example Way" });

    expect(mockTxUpsert).toHaveBeenCalledTimes(1);
  });
});
