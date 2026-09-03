import { describe, expect, it, vi, beforeEach } from "vitest";

// Mocks @/lib/db, following the same vi.hoisted + vi.mock convention as
// lib/submissions/__tests__/apply-jurisdiction-resolution.test.ts.

const { mockFindFirst, mockUpdateMany } = vi.hoisted(() => ({
  mockFindFirst: vi.fn(),
  mockUpdateMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: { submission: { findFirst: mockFindFirst, updateMany: mockUpdateMany } },
}));

const { confirmSubmissionJurisdiction } = await import("../confirm-jurisdiction");

const BASE_ROW = {
  id: "sub-1",
  address: "13650 Mindanao Way, Marina del Rey, CA 90292",
  resolvedJurisdictionId: "us-ca-los-angeles-county",
  resolutionStatus: "RESOLVED",
};

beforeEach(() => {
  mockFindFirst.mockReset();
  mockUpdateMany.mockReset();
  mockUpdateMany.mockResolvedValue({ count: 1 });
});

describe("confirmSubmissionJurisdiction — valid confirmation", () => {
  it("transitions a RESOLVED local candidate to USER_CONFIRMED, source user-confirmed, id unchanged", async () => {
    mockFindFirst.mockResolvedValue(BASE_ROW);

    const result = await confirmSubmissionJurisdiction({ submissionId: "sub-1", workspaceId: "ws-1" });

    expect(result).toEqual({ status: "CONFIRMED" });
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "sub-1",
        workspaceId: "ws-1",
        address: BASE_ROW.address,
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "RESOLVED",
      },
      data: {
        resolutionStatus: "USER_CONFIRMED",
        resolutionSource: "user-confirmed",
      },
    });
  });

  it("never calls Census / never touches resolvedJurisdictionId or address in the write payload", async () => {
    mockFindFirst.mockResolvedValue(BASE_ROW);
    await confirmSubmissionJurisdiction({ submissionId: "sub-1", workspaceId: "ws-1" });

    const dataArg = mockUpdateMany.mock.calls[0][0].data;
    expect(dataArg).not.toHaveProperty("resolvedJurisdictionId");
    expect(dataArg).not.toHaveProperty("address");
  });
});

describe("confirmSubmissionJurisdiction — state-only candidate is not confirmable", () => {
  it("us-ca + RESOLVED cannot be confirmed through this action", async () => {
    mockFindFirst.mockResolvedValue({ ...BASE_ROW, resolvedJurisdictionId: "us-ca" });

    const result = await confirmSubmissionJurisdiction({ submissionId: "sub-1", workspaceId: "ws-1" });

    expect(result).toEqual({ status: "NOT_CONFIRMABLE" });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});

describe("confirmSubmissionJurisdiction — already confirmed", () => {
  it("does not perform a duplicate/unsafe transition", async () => {
    mockFindFirst.mockResolvedValue({ ...BASE_ROW, resolutionStatus: "USER_CONFIRMED" });

    const result = await confirmSubmissionJurisdiction({ submissionId: "sub-1", workspaceId: "ws-1" });

    expect(result).toEqual({ status: "NOT_CONFIRMABLE" });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});

describe("confirmSubmissionJurisdiction — UNRESOLVED", () => {
  it("cannot be confirmed", async () => {
    mockFindFirst.mockResolvedValue({
      ...BASE_ROW,
      resolvedJurisdictionId: null,
      resolutionStatus: "UNRESOLVED",
    });

    const result = await confirmSubmissionJurisdiction({ submissionId: "sub-1", workspaceId: "ws-1" });

    expect(result).toEqual({ status: "NOT_CONFIRMABLE" });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});

describe("confirmSubmissionJurisdiction — AMBIGUOUS", () => {
  it("cannot confirm an arbitrary authority when the state is AMBIGUOUS", async () => {
    mockFindFirst.mockResolvedValue({ ...BASE_ROW, resolutionStatus: "AMBIGUOUS" });

    const result = await confirmSubmissionJurisdiction({ submissionId: "sub-1", workspaceId: "ws-1" });

    expect(result).toEqual({ status: "NOT_CONFIRMABLE" });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});

describe("confirmSubmissionJurisdiction — unknown jurisdiction id", () => {
  it("an id absent from the AHJ mapping registry can never become trusted/confirmed", async () => {
    mockFindFirst.mockResolvedValue({ ...BASE_ROW, resolvedJurisdictionId: "us-zz-not-real" });

    const result = await confirmSubmissionJurisdiction({ submissionId: "sub-1", workspaceId: "ws-1" });

    expect(result).toEqual({ status: "NOT_CONFIRMABLE" });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});

describe("confirmSubmissionJurisdiction — stale address/current-state race", () => {
  it("discards a stale confirmation attempt when the row's current state no longer matches the guarded predicate (deterministic fake-db simulation)", async () => {
    const row: { id: string; address: string; resolvedJurisdictionId: string | null; resolutionStatus: string } = {
      ...BASE_ROW,
    };
    mockFindFirst.mockResolvedValue({ ...row });

    // Simulates real Postgres updateMany WHERE semantics: only mutates if
    // every guarded field still matches the row's CURRENT state.
    mockUpdateMany.mockImplementation(async ({ where, data }) => {
      if (
        where.id === row.id &&
        where.address === row.address &&
        where.resolvedJurisdictionId === row.resolvedJurisdictionId &&
        where.resolutionStatus === row.resolutionStatus
      ) {
        Object.assign(row, data);
        return { count: 1 };
      }
      return { count: 0 };
    });

    // Between the read above and the write below, a newer address edit
    // invalidates resolution on the row (mirrors Commit 2's
    // resolutionInvalidationForAddressChange()).
    row.address = "A different address";
    row.resolvedJurisdictionId = null;
    row.resolutionStatus = "UNRESOLVED";

    const result = await confirmSubmissionJurisdiction({ submissionId: "sub-1", workspaceId: "ws-1" });

    expect(result).toEqual({ status: "STALE" });
    expect(row.resolutionStatus).toBe("UNRESOLVED");
    expect(row.resolvedJurisdictionId).toBeNull();
  });
});

describe("confirmSubmissionJurisdiction — workspace authorization", () => {
  it("cannot confirm another workspace's submission", async () => {
    // findFirst is scoped by { id, workspaceId } — a submission belonging to
    // a different workspace is indistinguishable from a nonexistent one.
    mockFindFirst.mockResolvedValue(null);

    const result = await confirmSubmissionJurisdiction({
      submissionId: "sub-1",
      workspaceId: "someone-elses-workspace",
    });

    expect(result).toEqual({ status: "NOT_FOUND" });
    expect(mockUpdateMany).not.toHaveBeenCalled();
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { id: "sub-1", workspaceId: "someone-elses-workspace" },
      select: { id: true, address: true, resolvedJurisdictionId: true, resolutionStatus: true },
    });
  });
});
