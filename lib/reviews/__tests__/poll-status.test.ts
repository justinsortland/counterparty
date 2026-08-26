import { describe, it, expect } from "vitest";
import {
  getPollAction,
  getPollDisplayText,
  REVIEW_FAILED_MESSAGE,
  type ReviewJobStatusValue,
} from "../poll-status";

describe("getPollAction", () => {
  it("keeps polling for QUEUED", () => {
    expect(getPollAction("QUEUED")).toBe("poll");
  });

  it("keeps polling for RUNNING", () => {
    expect(getPollAction("RUNNING")).toBe("poll");
  });

  it("refreshes for SUCCEEDED", () => {
    expect(getPollAction("SUCCEEDED")).toBe("refresh");
  });

  it("fails for FAILED", () => {
    expect(getPollAction("FAILED")).toBe("fail");
  });

  it("fails for DEAD_LETTER", () => {
    expect(getPollAction("DEAD_LETTER")).toBe("fail");
  });
});

describe("getPollDisplayText", () => {
  it("renders 'Queued' for QUEUED", () => {
    expect(getPollDisplayText("QUEUED")).toBe("Queued");
  });

  it("renders 'Reviewing…' for RUNNING", () => {
    expect(getPollDisplayText("RUNNING")).toBe("Reviewing…");
  });

  it("renders the generic failure message for FAILED, never raw error detail", () => {
    expect(getPollDisplayText("FAILED")).toBe(REVIEW_FAILED_MESSAGE);
  });

  it("renders the generic failure message for DEAD_LETTER", () => {
    expect(getPollDisplayText("DEAD_LETTER")).toBe(REVIEW_FAILED_MESSAGE);
  });

  it("renders nothing for SUCCEEDED (component is about to unmount)", () => {
    expect(getPollDisplayText("SUCCEEDED")).toBeNull();
  });

  it("never exposes queue internals — display text contains no ids/attempts/timestamps", () => {
    const statuses: ReviewJobStatusValue[] = [
      "QUEUED",
      "RUNNING",
      "SUCCEEDED",
      "FAILED",
      "DEAD_LETTER",
    ];
    for (const status of statuses) {
      const text = getPollDisplayText(status);
      if (text) {
        expect(text).not.toMatch(/job-|worker|attempt|lockedBy|lockedAt/i);
      }
    }
  });
});
