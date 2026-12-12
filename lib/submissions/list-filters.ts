import type { PermitType, ProjectType, SubmissionStatus } from "@prisma/client";

const VALID_STATUSES = new Set<string>(["DRAFT", "REVIEWED", "NEEDS_REVISION"]);
const VALID_PERMIT_TYPES = new Set<string>(["BUILDING", "ELECTRICAL", "PLUMBING", "MECHANICAL", "ZONING", "GRADING"]);
const VALID_PROJECT_TYPES = new Set<string>(["REMODEL", "ADDITION", "ADU", "NEW_CONSTRUCTION", "DECK_PATIO", "FENCE_WALL", "POOL", "DEMOLITION", "OTHER"]);

export type SubmissionFilters = {
  q?: string;
  status?: SubmissionStatus;
  permitType?: PermitType;
  projectType?: ProjectType;
};

export type RawSearchParams = Record<string, string | string[] | undefined>;

const single = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) ?? "";

// Unknown URL values are ignored, which keeps the returned enum types sound.
export function parseSubmissionFilters(raw: RawSearchParams): SubmissionFilters {
  const q = single(raw.q).trim();
  const status = single(raw.status);
  const permitType = single(raw.permitType);
  const projectType = single(raw.projectType);
  return {
    ...(q && { q }),
    ...(VALID_STATUSES.has(status) && { status: status as SubmissionStatus }),
    ...(VALID_PERMIT_TYPES.has(permitType) && { permitType: permitType as PermitType }),
    ...(VALID_PROJECT_TYPES.has(projectType) && { projectType: projectType as ProjectType }),
  };
}
