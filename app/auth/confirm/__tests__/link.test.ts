import { describe, expect, it } from "vitest";
import { parseLink } from "../link";

const hash = "pkce_" + "a1".repeat(28);

describe("parseLink", () => {
  it("accepts confirmation and reset links", () => {
    expect(parseLink("email", hash)).toEqual({ type: "email", tokenHash: hash });
    expect(parseLink("signup", hash)).toEqual({ type: "email", tokenHash: hash });
    expect(parseLink("recovery", hash)).toEqual({ type: "recovery", tokenHash: hash });
    expect(parseLink("email_change", hash)).toEqual({ type: "email_change", tokenHash: hash });
  });

  it("refuses other link types", () => {
    for (const type of ["magiclink", "invite", "reauthentication", "", null]) expect(parseLink(type, hash)).toBeNull();
  });

  it("refuses a missing or malformed token", () => {
    for (const token of [undefined, "", "short", `${hash}"><script>`, "a".repeat(201)]) {
      expect(parseLink("email", token)).toBeNull();
    }
  });
});
