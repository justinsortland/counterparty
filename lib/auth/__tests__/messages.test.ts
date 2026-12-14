import { describe, expect, it } from "vitest";
import { passwordUpdateError, signInError, signUpError } from "../messages";

describe("signUpError", () => {
  it.each([null, { code: "user_already_exists", status: 422 }, { code: "email_exists", status: 422 }, { code: "over_email_send_rate_limit", status: 429 }])(
    "treats %j like a new sign-up, so existing accounts can't be detected",
    (error) => {
      expect(signUpError(error)).toBeNull();
    }
  );

  it("explains problems that don't depend on whether the account exists", () => {
    expect(signUpError({ code: "weak_password", status: 422 })).toMatch(/15 characters/);
    expect(signUpError({ code: "email_address_invalid", status: 400 })).toMatch(/valid email/);
    expect(signUpError({ code: "over_request_rate_limit", status: 429 })).toMatch(/Too many/);
    expect(signUpError({ status: 0, message: "Failed to fetch" })).toMatch(/reach the server/);
    expect(signUpError({ code: "unexpected_failure", status: 500, message: "raw detail" })).not.toContain("raw detail");
  });
});

describe("signInError", () => {
  it("doesn't say which of email or password was wrong", () => {
    expect(signInError({ code: "invalid_credentials", status: 400 })).toEqual({
      message: "Incorrect email or password.",
      unconfirmed: false,
    });
  });

  it("offers a new link for an unconfirmed account", () => {
    expect(signInError({ code: "email_not_confirmed", status: 400 }).unconfirmed).toBe(true);
  });

  it("never shows Supabase's own message", () => {
    expect(signInError({ status: 500, message: "database is down" }).message).not.toContain("database");
  });
});

describe("passwordUpdateError", () => {
  it("maps known errors and hides others", () => {
    expect(passwordUpdateError({ code: "same_password", status: 422 })).toMatch(/haven't used/);
    expect(passwordUpdateError({ status: 500, message: "secret" })).not.toContain("secret");
  });
});
