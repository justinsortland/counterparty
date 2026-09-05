import { describe, expect, it, vi, beforeEach } from "vitest";

const { mockCreate, mockApplyResolution } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockApplyResolution: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: { submission: { create: mockCreate } },
}));

vi.mock("../apply-jurisdiction-resolution", () => ({
  applySubmissionJurisdictionResolution: mockApplyResolution,
}));

const { createSubmissionRecord } = await import("../create-submission");

const BASE_DATA = {
  workspaceId: "ws-1",
  title: "Kitchen remodel",
  address: "1 Example Way, Los Angeles, CA",
  jurisdiction: "Los Angeles, CA",
  permitType: "BUILDING" as const,
  projectType: "REMODEL" as const,
  scopeOfWork: "Remodel kitchen.",
  reviewContext: null,
};

beforeEach(() => {
  mockCreate.mockReset();
  mockApplyResolution.mockReset();
  mockCreate.mockResolvedValue({ id: "sub-1" });
  mockApplyResolution.mockResolvedValue(undefined);
});

describe("createSubmissionRecord — save is primary", () => {
  it("creates the submission with only the expected fields (no resolution fields set — defaults apply)", async () => {
    await createSubmissionRecord(BASE_DATA);

    expect(mockCreate).toHaveBeenCalledWith({
      data: {
        workspaceId: "ws-1",
        title: "Kitchen remodel",
        address: "1 Example Way, Los Angeles, CA",
        jurisdiction: "Los Angeles, CA",
        permitType: "BUILDING",
        projectType: "REMODEL",
        scopeOfWork: "Remodel kitchen.",
        reviewContext: null,
      },
      select: { id: true },
    });
  });

  it("returns the created id", async () => {
    const result = await createSubmissionRecord(BASE_DATA);
    expect(result).toEqual({ id: "sub-1" });
  });

  it("attempts jurisdiction resolution AFTER the create has already succeeded", async () => {
    const order: string[] = [];
    mockCreate.mockImplementation(async () => {
      order.push("create");
      return { id: "sub-1" };
    });
    mockApplyResolution.mockImplementation(async () => {
      order.push("resolve");
    });

    await createSubmissionRecord(BASE_DATA);

    expect(order).toEqual(["create", "resolve"]);
    expect(mockApplyResolution).toHaveBeenCalledWith({
      submissionId: "sub-1",
      address: "1 Example Way, Los Angeles, CA",
    });
  });

});

describe("createSubmissionRecord — server-controlled resolution fields", () => {
  it("a client-shaped payload attempting to inject resolvedJurisdictionId/resolutionStatus/resolutionSource never reaches db.submission.create's data", async () => {
    const maliciousData = {
      ...BASE_DATA,
      resolvedJurisdictionId: "us-ca-los-angeles-county",
      resolutionStatus: "USER_CONFIRMED",
      resolutionSource: "user-confirmed",
    };

    await createSubmissionRecord(maliciousData as unknown as typeof BASE_DATA);

    const dataArg = mockCreate.mock.calls[0][0].data;
    expect(dataArg).not.toHaveProperty("resolvedJurisdictionId");
    expect(dataArg).not.toHaveProperty("resolutionStatus");
    expect(dataArg).not.toHaveProperty("resolutionSource");
  });

  it("a client-shaped payload attempting to inject factKey/factValue/source/applicabilityFacts never reaches db.submission.create's data — new submissions start with zero applicability fact rows", async () => {
    const maliciousData = {
      ...BASE_DATA,
      factKey: "coastal-zone",
      factValue: "INSIDE",
      source: "government-gis",
      applicabilityFacts: [{ factKey: "coastal-zone", factValue: "INSIDE", source: "government-gis" }],
    };

    await createSubmissionRecord(maliciousData as unknown as typeof BASE_DATA);

    const dataArg = mockCreate.mock.calls[0][0].data;
    expect(dataArg).not.toHaveProperty("factKey");
    expect(dataArg).not.toHaveProperty("factValue");
    expect(dataArg).not.toHaveProperty("source");
    expect(dataArg).not.toHaveProperty("applicabilityFacts");
  });
});
