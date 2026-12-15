import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { isRecoveryAuthorized, RECOVERY_WINDOW_SECONDS } from "../recovery";

const now = 1_800_000_000;
const claims = (sessionId: string, amr: unknown) => ({ session_id: sessionId, amr });

describe("isRecoveryAuthorized", () => {
  it("accepts the session opened by a reset link, soon after", () => {
    expect(isRecoveryAuthorized("s1", claims("s1", [{ method: "otp", timestamp: now - 60 }]), now)).toBe(true);
  });

  it("refuses without the cookie", () => {
    expect(isRecoveryAuthorized(undefined, claims("s1", [{ method: "otp", timestamp: now }]), now)).toBe(false);
  });

  it("refuses a cookie from another session", () => {
    expect(isRecoveryAuthorized("s0", claims("s1", [{ method: "otp", timestamp: now }]), now)).toBe(false);
  });

  it("refuses a session that signed in with a password", () => {
    expect(isRecoveryAuthorized("s1", claims("s1", [{ method: "password", timestamp: now }]), now)).toBe(false);
  });

  it("refuses once the window has passed", () => {
    const old = now - RECOVERY_WINDOW_SECONDS - 1;
    expect(isRecoveryAuthorized("s1", claims("s1", [{ method: "otp", timestamp: old }]), now)).toBe(false);
  });

  it("refuses missing or malformed claims", () => {
    expect(isRecoveryAuthorized("s1", null, now)).toBe(false);
    expect(isRecoveryAuthorized("s1", { session_id: "s1" }, now)).toBe(false);
    expect(isRecoveryAuthorized("s1", claims("s1", [{ method: "otp", timestamp: "soon" }]), now)).toBe(false);
  });
});
