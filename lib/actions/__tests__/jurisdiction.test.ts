import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// confirmJurisdiction() — thin server-action wrapper over
// confirmSubmissionJurisdiction(). Locks in the actual redirect contract at
// the action level (not just the lib-level guarded-write logic already
// covered by lib/submissions/__tests__/confirm-jurisdiction.test.ts).
//
// Regression coverage for the false-positive-error bug: a successful
// confirmation must redirect to the plain success URL and must never be
// caught/misreported as an error. redirect() is mocked to throw, matching
// real Next.js redirect() semantics — same convention as
// lib/actions/__tests__/review.test.ts.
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
  mockConfirmSubmissionJurisdiction,
} = vi.hoisted(() => ({
  mockRedirect: vi.fn((url: string) => {
    throw new RedirectSignal(url);
  }),
  mockCreateClient: vi.fn(),
  mockGetUser: vi.fn(),
  mockGetWorkspaceId: vi.fn(),
  mockConfirmSubmissionJurisdiction: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: mockRedirect }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mockCreateClient,
}));

vi.mock("@/lib/workspace", () => ({
  getWorkspaceId: mockGetWorkspaceId,
}));

vi.mock("@/lib/submissions/confirm-jurisdiction", () => ({
  confirmSubmissionJurisdiction: mockConfirmSubmissionJurisdiction,
}));

const { confirmJurisdiction } = await import("../jurisdiction");

const USER = { id: "user-1" };
const WORKSPACE_ID = "ws-1";
const SUBMISSION_ID = "sub-1";

function formData(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set("submissionId", SUBMISSION_ID);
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
  throw new Error("expected confirmJurisdiction() to redirect");
}

beforeEach(() => {
  mockRedirect.mockClear();
  mockCreateClient.mockReset();
  mockGetUser.mockReset();
  mockGetWorkspaceId.mockReset();
  mockConfirmSubmissionJurisdiction.mockReset();

  mockCreateClient.mockResolvedValue({ auth: { getUser: mockGetUser } });
  mockGetUser.mockResolvedValue({ data: { user: USER } });
  mockGetWorkspaceId.mockResolvedValue(WORKSPACE_ID);
});

describe("confirmJurisdiction — successful confirmation", () => {
  it("redirects to the plain submission URL, with no confirm_error param", async () => {
    mockConfirmSubmissionJurisdiction.mockResolvedValue({ status: "CONFIRMED" });

    const url = await expectRedirectUrl(confirmJurisdiction(formData()));

    expect(url).toBe(`/submissions/${SUBMISSION_ID}`);
  });

  it("is never treated as an error even though redirect() throws internally (framework control flow, not a failure)", async () => {
    mockConfirmSubmissionJurisdiction.mockResolvedValue({ status: "CONFIRMED" });

    await expect(expectRedirectUrl(confirmJurisdiction(formData()))).resolves.not.toContain(
      "confirm_error"
    );
  });
});

describe("confirmJurisdiction — stale guarded write", () => {
  it("redirects with confirm_error=1 when the guarded update matches zero rows", async () => {
    mockConfirmSubmissionJurisdiction.mockResolvedValue({ status: "STALE" });

    const url = await expectRedirectUrl(confirmJurisdiction(formData()));

    expect(url).toBe(`/submissions/${SUBMISSION_ID}?confirm_error=1`);
  });
});

describe("confirmJurisdiction — not confirmable (e.g. already USER_CONFIRMED)", () => {
  it("redirects with confirm_error=1 rather than regressing or re-confirming", async () => {
    mockConfirmSubmissionJurisdiction.mockResolvedValue({ status: "NOT_CONFIRMABLE" });

    const url = await expectRedirectUrl(confirmJurisdiction(formData()));

    expect(url).toBe(`/submissions/${SUBMISSION_ID}?confirm_error=1`);
  });
});

describe("confirmJurisdiction — not found / cross-workspace", () => {
  it("redirects to /submissions without a confirm_error param", async () => {
    mockConfirmSubmissionJurisdiction.mockResolvedValue({ status: "NOT_FOUND" });

    const url = await expectRedirectUrl(confirmJurisdiction(formData()));

    expect(url).toBe("/submissions");
  });
});

describe("confirmJurisdiction — auth preserved", () => {
  it("redirects to /login when there is no authenticated user, without calling confirmSubmissionJurisdiction", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });

    const url = await expectRedirectUrl(confirmJurisdiction(formData()));

    expect(url).toBe("/login");
    expect(mockConfirmSubmissionJurisdiction).not.toHaveBeenCalled();
  });
});

describe("confirmJurisdiction — unexpected errors are not silently misreported", () => {
  it("propagates an unexpected thrown error rather than swallowing it into a confirm_error redirect", async () => {
    mockConfirmSubmissionJurisdiction.mockRejectedValue(new Error("db unavailable"));

    await expect(confirmJurisdiction(formData())).rejects.toThrow("db unavailable");
    expect(mockRedirect).not.toHaveBeenCalled();
  });
});
