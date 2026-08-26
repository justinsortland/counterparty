import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

// ---------------------------------------------------------------------------
// requestReview() now enqueues a ReviewJob and returns immediately — it no
// longer runs the synchronous Anthropic review inline. Every collaborator is
// mocked (following the established convention in
// lib/jobs/__tests__/process-review-job.test.ts: this codebase's test setup
// has no path-alias resolution configured for Vitest for vi.importActual, so
// any module reached via an "@/..." import must be fully mocked).
//
// redirect() is mocked to throw, matching real Next.js redirect() semantics
// (it always throws internally to short-circuit execution) — tests catch the
// thrown RedirectSignal to assert which URL requestReview() redirected to.
// ---------------------------------------------------------------------------

class RedirectSignal extends Error {
  constructor(public url: string) {
    super(`REDIRECT:${url}`);
  }
}

const {
  mockRedirect,
  mockCreateClient,
  mockGetUser,
  mockGetWorkspaceId,
  mockSubmissionFindFirst,
  mockReviewJobFindFirst,
  mockEnqueueReviewJob,
} = vi.hoisted(() => ({
  mockRedirect: vi.fn((url: string) => {
    throw new RedirectSignal(url);
  }),
  mockCreateClient: vi.fn(),
  mockGetUser: vi.fn(),
  mockGetWorkspaceId: vi.fn(),
  mockSubmissionFindFirst: vi.fn(),
  mockReviewJobFindFirst: vi.fn(),
  mockEnqueueReviewJob: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: mockRedirect }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mockCreateClient,
}));

vi.mock("@/lib/workspace", () => ({
  getWorkspaceId: mockGetWorkspaceId,
}));

vi.mock("@/lib/db", () => ({
  db: {
    submission: { findFirst: mockSubmissionFindFirst },
    reviewJob: { findFirst: mockReviewJobFindFirst },
  },
}));

vi.mock("@/lib/jobs/review-jobs", () => ({
  enqueueReviewJob: mockEnqueueReviewJob,
}));

const { requestReview } = await import("../review");

const USER = { id: "user-1" };
const WORKSPACE_ID = "ws-1";
const SUBMISSION_ID = "sub-1";
const TOKEN = "token-abc";

function formData(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set("submissionId", SUBMISSION_ID);
  fd.set("idempotencyToken", TOKEN);
  for (const [k, v] of Object.entries(overrides)) fd.set(k, v);
  return fd;
}

async function expectRedirectUrl(promise: Promise<void>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof RedirectSignal) return err.url;
    throw err;
  }
  throw new Error("expected requestReview() to redirect");
}

beforeEach(() => {
  mockRedirect.mockClear();
  mockCreateClient.mockReset();
  mockGetUser.mockReset();
  mockGetWorkspaceId.mockReset();
  mockSubmissionFindFirst.mockReset();
  mockReviewJobFindFirst.mockReset();
  mockEnqueueReviewJob.mockReset();

  mockCreateClient.mockResolvedValue({ auth: { getUser: mockGetUser } });
  mockGetUser.mockResolvedValue({ data: { user: USER } });
  mockGetWorkspaceId.mockResolvedValue(WORKSPACE_ID);
  mockSubmissionFindFirst.mockResolvedValue({ id: SUBMISSION_ID });
  mockReviewJobFindFirst.mockResolvedValue(null);
  mockEnqueueReviewJob.mockResolvedValue({ id: "job-1" });
});

describe("requestReview — no active job", () => {
  it("enqueues a new review job", async () => {
    await expectRedirectUrl(requestReview(formData()));
    expect(mockEnqueueReviewJob).toHaveBeenCalledTimes(1);
  });

  it("redirects to the submission page (no error flag)", async () => {
    const url = await expectRedirectUrl(requestReview(formData()));
    expect(url).toBe(`/submissions/${SUBMISSION_ID}`);
  });
});

describe("requestReview — active QUEUED job already exists", () => {
  it("does not enqueue another job", async () => {
    mockReviewJobFindFirst.mockResolvedValue({ status: "QUEUED" });

    await expectRedirectUrl(requestReview(formData()));

    expect(mockEnqueueReviewJob).not.toHaveBeenCalled();
  });

  it("still redirects to the submission page, same as the success path", async () => {
    mockReviewJobFindFirst.mockResolvedValue({ status: "QUEUED" });

    const url = await expectRedirectUrl(requestReview(formData()));

    expect(url).toBe(`/submissions/${SUBMISSION_ID}`);
  });
});

describe("requestReview — active RUNNING job already exists", () => {
  it("does not enqueue another job", async () => {
    mockReviewJobFindFirst.mockResolvedValue({ status: "RUNNING" });

    await expectRedirectUrl(requestReview(formData()));

    expect(mockEnqueueReviewJob).not.toHaveBeenCalled();
  });
});

describe("requestReview — idempotency key derivation", () => {
  it("builds the enqueue key as review:{submissionId}:{idempotencyToken}", async () => {
    await expectRedirectUrl(requestReview(formData()));

    expect(mockEnqueueReviewJob).toHaveBeenCalledWith(
      SUBMISSION_ID,
      `review:${SUBMISSION_ID}:${TOKEN}`
    );
  });

  it("computes the same key for two calls with the same submissionId + token (deterministic, not random)", async () => {
    await expectRedirectUrl(requestReview(formData()));
    await expectRedirectUrl(requestReview(formData()));

    expect(mockEnqueueReviewJob).toHaveBeenCalledTimes(2);
    const firstKey = mockEnqueueReviewJob.mock.calls[0][1];
    const secondKey = mockEnqueueReviewJob.mock.calls[1][1];
    expect(firstKey).toBe(secondKey);
    expect(firstKey).toBe(`review:${SUBMISSION_ID}:${TOKEN}`);
  });
});

describe("requestReview — no synchronous review execution", () => {
  it("does not import runReview / buildReviewInput / persistReviewResult / selectProfile", () => {
    const source = readFileSync(join(__dirname, "..", "review.ts"), "utf-8");
    expect(source).not.toContain("runReview");
    expect(source).not.toContain("buildReviewInput");
    expect(source).not.toContain("persistReviewResult");
    expect(source).not.toContain("selectProfile");
  });
});

describe("requestReview — auth preserved", () => {
  it("redirects to /login when there is no authenticated user, without enqueueing", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });

    const url = await expectRedirectUrl(requestReview(formData()));

    expect(url).toBe("/login");
    expect(mockEnqueueReviewJob).not.toHaveBeenCalled();
  });
});

describe("requestReview — ownership preserved", () => {
  it("redirects with review_error=1 when the submission is not found in the caller's workspace, without enqueueing", async () => {
    mockSubmissionFindFirst.mockResolvedValue(null);

    const url = await expectRedirectUrl(requestReview(formData()));

    expect(url).toBe(`/submissions/${SUBMISSION_ID}?review_error=1`);
    expect(mockEnqueueReviewJob).not.toHaveBeenCalled();
  });

  it("scopes the ownership lookup to the caller's workspace", async () => {
    await expectRedirectUrl(requestReview(formData()));

    expect(mockSubmissionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: SUBMISSION_ID, workspaceId: WORKSPACE_ID },
      })
    );
  });
});
