import { describe, expect, it } from "vitest";
import { MIN_PASSWORD_LENGTH, newPasswordError } from "../password-policy";

describe("newPasswordError", () => {
  it("requires 15 characters", () => {
    expect(MIN_PASSWORD_LENGTH).toBe(15);
    expect(newPasswordError("a".repeat(14))).toMatch(/at least 15/);
    expect(newPasswordError("a".repeat(15))).toBeNull();
  });

  it("counts characters, not bytes, for the minimum", () => {
    expect(newPasswordError("é".repeat(14))).toMatch(/at least 15/);
    expect(newPasswordError("é".repeat(15))).toBeNull();
  });

  it("refuses passwords bcrypt would cut short", () => {
    expect(newPasswordError("a".repeat(72))).toBeNull();
    expect(newPasswordError("a".repeat(73))).toMatch(/72/);
    expect(newPasswordError("é".repeat(37))).toMatch(/72/);
  });
});
