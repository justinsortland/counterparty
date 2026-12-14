import { describe, expect, it } from "vitest";
import { cleanName } from "../profile";

const name = (raw: unknown) => cleanName(raw, { label: "Name", required: false });
const workspace = (raw: unknown) => cleanName(raw, { label: "Workspace name", required: true });

describe("cleanName", () => {
  it("trims, and allows an empty optional name", () => {
    expect(name("  Ada Lovelace  ")).toEqual({ value: "Ada Lovelace" });
    expect(name("   ")).toEqual({ value: null });
    expect(name(null)).toEqual({ value: null });
  });

  it("requires a workspace name", () => {
    expect(workspace("  ")).toEqual({ error: "Workspace name can't be empty." });
  });

  it("limits the length in characters", () => {
    expect(name("é".repeat(80))).toEqual({ value: "é".repeat(80) });
    expect(name("a".repeat(81))).toHaveProperty("error");
  });

  it("refuses line breaks and control characters but keeps other text as typed", () => {
    for (const bad of ["a\nb", "a\u0000b", "a b", "a\u0085b"]) expect(name(bad)).toHaveProperty("error");
    expect(name("<b>Ünïcode</b> & 名前")).toEqual({ value: "<b>Ünïcode</b> & 名前" });
  });
});
