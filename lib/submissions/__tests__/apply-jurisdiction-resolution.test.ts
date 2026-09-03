import { describe, expect, it, vi, beforeEach } from "vitest";

// Mocks @/lib/db and the pure resolveSubmissionJurisdiction() orchestrator,
// following the same convention as lib/reviews/__tests__/persist-review.test.ts
// (vi.hoisted mocks + vi.mock("@/lib/db")).

const { mockUpdateMany, mockResolveSubmissionJurisdiction } = vi.hoisted(() => ({
  mockUpdateMany: vi.fn(),
  mockResolveSubmissionJurisdiction: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: { submission: { updateMany: mockUpdateMany } },
}));

vi.mock("@/lib/geo/resolve-submission-jurisdiction", () => ({
  resolveSubmissionJurisdiction: mockResolveSubmissionJurisdiction,
}));

const { applySubmissionJurisdictionResolution } = await import("../apply-jurisdiction-resolution");

const RESOLVED_OUTCOME = {
  resolvedJurisdictionId: "us-ca-los-angeles-county",
  resolutionStatus: "RESOLVED",
  resolutionSource: "census+curated-mapping",
};

beforeEach(() => {
  mockUpdateMany.mockReset();
  mockResolveSubmissionJurisdiction.mockReset();
  mockUpdateMany.mockResolvedValue({ count: 1 });
  mockResolveSubmissionJurisdiction.mockResolvedValue(RESOLVED_OUTCOME);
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
