import type { IssueSeverity } from "@prisma/client";

export type ReviewIssueData = {
  severity: IssueSeverity;
  category: string;
  description: string;
  codeReference: string | null;
  evidence: unknown;
  remediationActionType: string | null;
  remediationAction: string | null;
  remediationTarget: string | null;
};

export type ApplicabilityFactData = {
  factKey: string;
  factValue: string;
  source: string;
};
