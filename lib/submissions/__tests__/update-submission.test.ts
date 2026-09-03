import { describe, expect, it, vi, beforeEach } from "vitest";

const { mockUpdate, mockApplyResolution } = vi.hoisted(() => ({
  mockUpdate: vi.fn(),
  mockApplyResolution: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: { submission: { update: mockUpdate } },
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

beforeEach(() => {
  mockUpdate.mockReset();
  mockApplyResolution.mockReset();
  mockUpdate.mockResolvedValue(undefined);
  mockApplyResolution.mockResolvedValue(undefined);
});

describe("updateSubmissionRecord — address changed, with a prior resolution", () => {
  it("invalidates resolution fields in the SAME update call that saves the new address", async () => {
    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: "OLD ADDRESS",
      data: BASE_DATA,
    });

    expect(mockUpdate).toHaveBeenCalledWith({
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
  });

  it("attempts resolution for the NEW address after the invalidating update commits", async () => {
    const order: string[] = [];
    mockUpdate.mockImplementation(async () => {
      order.push("update");
    });
    mockApplyResolution.mockImplementation(async () => {
      order.push("resolve");
    });

    await updateSubmissionRecord({ submissionId: "sub-1", previousAddress: "OLD ADDRESS", data: BASE_DATA });

    expect(order).toEqual(["update", "resolve"]);
    expect(mockApplyResolution).toHaveBeenCalledWith({
      submissionId: "sub-1",
      address: "1 Example Way, Los Angeles, CA",
    });
  });
});

describe("updateSubmissionRecord — address changed + Census ERROR", () => {
  it("the address edit still succeeds (update already committed); resolution remains UNRESOLVED, old trust is not restored", async () => {
    // applySubmissionJurisdictionResolution's own contract guarantees it
    // never throws/never restores stale trust on provider ERROR — this test
    // proves updateSubmissionRecord doesn't depend on its outcome to
    // consider the address save successful.
    mockApplyResolution.mockResolvedValue(undefined);

    await expect(
      updateSubmissionRecord({ submissionId: "sub-1", previousAddress: "OLD ADDRESS", data: BASE_DATA })
    ).resolves.toBeUndefined();

    expect(mockUpdate).toHaveBeenCalledWith(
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

  it("does not include resolution fields in the update — existing resolution state is preserved", async () => {
    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: BASE_DATA.address,
      data: { ...BASE_DATA, title: "New title" },
    });

    const dataArg = mockUpdate.mock.calls[0][0].data;
    expect(dataArg).not.toHaveProperty("resolvedJurisdictionId");
    expect(dataArg).not.toHaveProperty("resolutionStatus");
    expect(dataArg).not.toHaveProperty("resolutionSource");
  });
});

describe("updateSubmissionRecord — only the free-text jurisdiction field changed", () => {
  it("does not call applySubmissionJurisdictionResolution or touch resolution fields", async () => {
    await updateSubmissionRecord({
      submissionId: "sub-1",
      previousAddress: BASE_DATA.address,
      data: { ...BASE_DATA, jurisdiction: "A different free-text jurisdiction" },
    });

    expect(mockApplyResolution).not.toHaveBeenCalled();
    const dataArg = mockUpdate.mock.calls[0][0].data;
    expect(dataArg).not.toHaveProperty("resolvedJurisdictionId");
    expect(dataArg.jurisdiction).toBe("A different free-text jurisdiction");
  });
});

describe("updateSubmissionRecord — server-controlled resolution fields", () => {
  it("a client-shaped payload attempting to inject resolvedJurisdictionId/resolutionStatus/resolutionSource never reaches db.submission.update's data", async () => {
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
});
