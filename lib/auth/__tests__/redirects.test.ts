import { describe, expect, it } from "vitest";
import { safeNext } from "../redirects";

describe("safeNext", () => {
  it("keeps an allowlisted path", () => {
    expect(safeNext("/dashboard")).toBe("/dashboard");
  });

  it.each([
    null,
    undefined,
    "",
    "//evil.example",
    "/\\evil.example",
    "https://evil.example/dashboard",
    "javascript:alert(1)",
    "/dashboard/../../evil",
    "/dashboard?x=1",
    "/dashboard#x",
    "%2F%2Fevil.example",
    "/reset-password",
    "/submissions",
    " /dashboard",
  ])("sends %j to the dashboard", (value) => {
    expect(safeNext(value)).toBe("/dashboard");
  });

  it("stays on this site when used to build a redirect", () => {
    const origin = "https://app.example";
    for (const value of ["//evil.example", "/\\evil.example", "https://evil.example"]) {
      expect(new URL(safeNext(value), origin).origin).toBe(origin);
    }
  });
});
