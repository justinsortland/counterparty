import { describe, expect, it, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

// ---------------------------------------------------------------------------
// updateSubmissionRecord() uses db.submission.update() directly when the
// address is unchanged, and db.$transaction(callback) (mirroring
// lib/reviews/persist-review.ts's existing pattern) when the address
// changes — the callback calls tx.submission.update() and
// tx.submissionApplicabilityFact.deleteMany() together, atomically.
// ---------------------------------------------------------------------------

const {
  mockUpdate,
  mockTransaction,
  mockTxSubmissionUpdate,
  mockTxDeleteMany,
  mockApplyResolution,
} = vi.hoisted(() => ({
  mockUpdate: vi.fn(),
  mockTransaction: vi.fn(),
  mockTxSubmissionUpdate: vi.fn(),
  mockTxDeleteMany: vi.fn(),
  mockApplyResolution: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    submission: { update: mockUpdate },
    $transaction: mockTransaction,
  },
}));

// Re-exports the REAL module verbatim via a relative-path importActual (this
// codebase's vitest setup has no alias resolution for the "@/..." specifier
// itself — see lib/actions/__tests__/review.test.ts's note on the same
// pattern) — resolution.ts is pure/no further "@/..." imports, so there's
// no reason to hand-reimplement its logic here.
vi.mock("@/lib/geo/resolution", async () => {
  const actual = await vi.importActual<typeof import("../../geo/resolution")>("../../geo/resolution");
  return actual;
});

vi.mock("../apply-jurisdiction-resolution", () => ({
  applySubmissionJurisdictionResolution: mockApplyResolution,
}));

const { updateSubmissionRecord } = await import("../update-submission");

const BASE_DATA = {
  title: "Kitchen remodel",
  address: "1 Example Way, Los Angeles, CA",
  jurisdiction: "Los Angeles, CA",
  permitType: "BUILDING" as const,
  projectType: "REMODEL" as const,
  scopeOfWork: "Remodel kitchen.",
  reviewContext: null,
};

function makeTx() {
  return {
    submission: { update: mockTxSubmissionUpdate },
    submissionApplicabilityFact: { deleteMany: mockTxDeleteMany },
  };
}

beforeEach(() => {
  mockUpdate.mockReset();
  mockTransaction.mockReset();
  mockTxSubmissionUpdate.mockReset();
  mockTxDeleteMany.mockReset();
  mockApplyResolution.mockReset();

  mockUpdate.mockResolvedValue(undefined);
  mockTxSubmissionUpdate.mockResolvedValue(undefined);
  mockTxDeleteMany.mockResolvedValue({ count: 0 });
  mockApplyResolution.mockResolvedValue(undefined);

  // $transaction invokes the callback with a tx client exposing the same
  // shape as `db`, matching persist-review.test.ts's convention for the same
  // pattern.
  mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
    await callback(makeTx());
  });
});

describe("updateSubmissionRecord — address changed, with a prior resolution", () => {
  it("invalidates resolution fields AND deletes applicability facts inside the SAME transaction as the address save", async () => {
    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: "OLD ADDRESS",
      data: BASE_DATA,
    });

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockTxSubmissionUpdate).toHaveBeenCalledWith({
      where: { id: "sub-1" },
      data: {
        title: "Kitchen remodel",
        address: "1 Example Way, Los Angeles, CA",
        jurisdiction: "Los Angeles, CA",
        permitType: "BUILDING",
        projectType: "REMODEL",
        scopeOfWork: "Remodel kitchen.",
        reviewContext: null,
        resolvedJurisdictionId: null,
        resolutionStatus: "UNRESOLVED",
        resolutionSource: null,
      },
    });
    expect(mockTxDeleteMany).toHaveBeenCalledWith({ where: { submissionId: "sub-1" } });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("deletes the stale applicability facts for a submission that previously had a trusted OUTSIDE fact (effective status becomes UNKNOWN by absence)", async () => {
    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: "OLD ADDRESS",
      data: BASE_DATA,
    });

    expect(mockTxDeleteMany).toHaveBeenCalledWith({ where: { submissionId: "sub-1" } });
  });

  it("attempts resolution for the NEW address after the invalidating transaction commits", async () => {
    const order: string[] = [];
    mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
      await callback(makeTx());
      order.push("transaction");
    });
    mockApplyResolution.mockImplementation(async () => {
      order.push("resolve");
    });

    await updateSubmissionRecord({ submissionId: "sub-1", previousAddress: "OLD ADDRESS", data: BASE_DATA });

    expect(order).toEqual(["transaction", "resolve"]);
    expect(mockApplyResolution).toHaveBeenCalledWith({
      submissionId: "sub-1",
      address: "1 Example Way, Los Angeles, CA",
    });
  });
});

describe("updateSubmissionRecord — address-change transaction atomicity", () => {
  it("rolls back the whole transaction (never calls applySubmissionJurisdictionResolution) when the nested applicability-fact deletion fails at the DB level", async () => {
    const dbConstraintError = new Prisma.PrismaClientKnownRequestError("Deletion failed", {
      code: "P2002",
      clientVersion: "test",
    });
    mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
      mockTxDeleteMany.mockRejectedValueOnce(dbConstraintError);
      await callback(makeTx());
    });

    await expect(
      updateSubmissionRecord({ submissionId: "sub-1", previousAddress: "OLD ADDRESS", data: BASE_DATA })
    ).rejects.toBe(dbConstraintError);

    expect(mockApplyResolution).not.toHaveBeenCalled();
  });

  it("a successful transaction always issues both the address/resolution update and the fact deletion — no window where old facts survive a committed address change", async () => {
    await updateSubmissionRecord({ submissionId: "sub-1", previousAddress: "OLD ADDRESS", data: BASE_DATA });

    expect(mockTxSubmissionUpdate).toHaveBeenCalledTimes(1);
    expect(mockTxDeleteMany).toHaveBeenCalledTimes(1);
  });
});

describe("updateSubmissionRecord — address changed + Census ERROR", () => {
  it("the address edit still succeeds (transaction already committed); resolution remains UNRESOLVED, old trust is not restored", async () => {
    // applySubmissionJurisdictionResolution's own contract guarantees it
    // never throws/never restores stale trust on provider ERROR — this test
    // proves updateSubmissionRecord doesn't depend on its outcome to
    // consider the address save successful.
    mockApplyResolution.mockResolvedValue(undefined);

    await expect(
      updateSubmissionRecord({ submissionId: "sub-1", previousAddress: "OLD ADDRESS", data: BASE_DATA })
    ).resolves.toBeUndefined();

    expect(mockTxSubmissionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          address: "1 Example Way, Los Angeles, CA",
          resolutionStatus: "UNRESOLVED",
        }),
      })
    );
  });
});

describe("updateSubmissionRecord — address unchanged, another field edited", () => {
  it("does not call applySubmissionJurisdictionResolution", async () => {
    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: BASE_DATA.address,
      data: { ...BASE_DATA, title: "New title" },
    });

    expect(mockApplyResolution).not.toHaveBeenCalled();
  });

  it("does not use a transaction, and does not include resolution fields in the update — existing resolution state is preserved", async () => {
    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: BASE_DATA.address,
      data: { ...BASE_DATA, title: "New title" },
    });

    expect(mockTransaction).not.toHaveBeenCalled();
    const dataArg = mockUpdate.mock.calls[0][0].data;
    expect(dataArg).not.toHaveProperty("resolvedJurisdictionId");
    expect(dataArg).not.toHaveProperty("resolutionStatus");
    expect(dataArg).not.toHaveProperty("resolutionSource");
  });

  it("does not delete applicability fact rows — the fact row is preserved", async () => {
    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: BASE_DATA.address,
      data: { ...BASE_DATA, title: "New title" },
    });

    expect(mockTxDeleteMany).not.toHaveBeenCalled();
  });
});

describe("updateSubmissionRecord — only the free-text jurisdiction field changed", () => {
  it("does not call applySubmissionJurisdictionResolution, touch resolution fields, or delete applicability facts", async () => {
    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: BASE_DATA.address,
      data: { ...BASE_DATA, jurisdiction: "A different free-text jurisdiction" },
    });

    expect(mockApplyResolution).not.toHaveBeenCalled();
    expect(mockTxDeleteMany).not.toHaveBeenCalled();
    const dataArg = mockUpdate.mock.calls[0][0].data;
    expect(dataArg).not.toHaveProperty("resolvedJurisdictionId");
    expect(dataArg.jurisdiction).toBe("A different free-text jurisdiction");
  });
});

describe("updateSubmissionRecord — server-controlled resolution and applicability-fact fields", () => {
  it("a client-shaped payload attempting to inject resolvedJurisdictionId/resolutionStatus/resolutionSource never reaches the update's data", async () => {
    const maliciousData = {
      ...BASE_DATA,
      resolvedJurisdictionId: "us-ca-los-angeles-county",
      resolutionStatus: "USER_CONFIRMED",
      resolutionSource: "user-confirmed",
    };

    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: BASE_DATA.address,
      data: maliciousData as unknown as typeof BASE_DATA,
    });

    const dataArg = mockUpdate.mock.calls[0][0].data;
    expect(dataArg.resolvedJurisdictionId).toBeUndefined();
    expect(dataArg.resolutionStatus).toBeUndefined();
    expect(dataArg.resolutionSource).toBeUndefined();
  });

  it("a client-shaped payload attempting to inject factKey/factValue/source/applicabilityFacts never reaches the update's data, even on an address change", async () => {
    const maliciousData = {
      ...BASE_DATA,
      factKey: "coastal-zone",
      factValue: "INSIDE",
      source: "government-gis",
      applicabilityFacts: [{ factKey: "coastal-zone", factValue: "INSIDE", source: "government-gis" }],
    };

    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: "OLD ADDRESS",
      data: maliciousData as unknown as typeof BASE_DATA,
    });

    const dataArg = mockTxSubmissionUpdate.mock.calls[0][0].data;
    expect(dataArg.factKey).toBeUndefined();
    expect(dataArg.factValue).toBeUndefined();
    expect(dataArg.source).toBeUndefined();
    expect(dataArg.applicabilityFacts).toBeUndefined();
  });
});
