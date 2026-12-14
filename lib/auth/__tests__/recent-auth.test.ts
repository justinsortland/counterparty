import { describe, expect, it } from "vitest";
import { hasRecentPassword, REAUTH_WINDOW_SECONDS } from "../recent-auth";

const now = 1_800_000_000;

describe("hasRecentPassword", () => {
  it("accepts a password sign-in from moments ago", () => {
    expect(hasRecentPassword({ amr: [{ method: "password", timestamp: now - 30 }] }, now)).toBe(true);
  });

  it("refuses an older sign-in", () => {
    expect(hasRecentPassword({ amr: [{ method: "password", timestamp: now - REAUTH_WINDOW_SECONDS - 1 }] }, now)).toBe(false);
  });

  it("refuses sessions from email links", () => {
    expect(hasRecentPassword({ amr: [{ method: "otp", timestamp: now }] }, now)).toBe(false);
  });

  it("refuses missing or malformed claims", () => {
    expect(hasRecentPassword(null, now)).toBe(false);
    expect(hasRecentPassword({}, now)).toBe(false);
    expect(hasRecentPassword({ amr: [{ method: "password", timestamp: String(now) }] }, now)).toBe(false);
    expect(hasRecentPassword({ amr: [{ method: "password", timestamp: now + 3600 }] }, now)).toBe(false);
  });
});
