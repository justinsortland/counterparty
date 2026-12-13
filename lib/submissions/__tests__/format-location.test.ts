import { describe, expect, it } from "vitest";
import { formatProjectLocation } from "../format-location";

describe("formatProjectLocation", () => {
  it.each([
    ["8 Ridgeview Court, Cedar Hollow, CA", "Cedar Hollow, CA (fictional)", ["8 Ridgeview Court, Cedar Hollow, CA (fictional)"]],
    ["12 Oak St, San Jose, CA 95110", "San Jose, CA", ["12 Oak St, San Jose, CA 95110"]],
    ["12 Oak St, san jose, ca 95110-1234, USA", "San Jose, CA", ["12 Oak St, san jose, ca 95110-1234, USA"]],
  ])("shows the city and state once: %s", (address, jurisdiction, expected) => {
    expect(formatProjectLocation(address, jurisdiction)).toEqual(expected);
  });

  it.each([
    ["12 Oak St, Marina del Rey, CA", "Los Angeles County"],
    ["12 Oak St, East San Jose, CA", "San Jose, CA"],
    ["12 Oak St", "San Jose, CA"],
    ["12 Oak St, San Jose, CA", ""],
    ["12 Oak St, San Jose, CA", "(unknown)"],
  ])("keeps both when they differ: %s / %s", (address, jurisdiction) => {
    expect(formatProjectLocation(address, jurisdiction)).toEqual([address, jurisdiction]);
  });
});
