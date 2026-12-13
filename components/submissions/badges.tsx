import type { IssueSeverity, ReviewVerdict } from "@prisma/client";
import { cn } from "@/lib/utils";
import { SEVERITY_LABELS, SEVERITY_STYLES, VERDICT_LABELS, VERDICT_STYLES } from "./presentation";

export function VerdictBadge({ verdict, className }: { verdict: ReviewVerdict; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
        VERDICT_STYLES[verdict],
        className
      )}
    >
      {VERDICT_LABELS[verdict]}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: IssueSeverity }) {
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium ${SEVERITY_STYLES[severity]}`}
    >
      {SEVERITY_LABELS[severity]}
    </span>
  );
}

// "1 critical, 2 major". Renders nothing when there are no issues.
export function SeverityCounts({ issues }: { issues: { severity: IssueSeverity }[] }) {
  const counts = (["CRITICAL", "MAJOR", "MINOR"] as const)
    .map((severity) => ({ severity, count: issues.filter((i) => i.severity === severity).length }))
    .filter(({ count }) => count > 0);
  if (counts.length === 0) return null;

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {counts.map(({ severity, count }) => (
        <span
          key={severity}
          className={`inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium ${SEVERITY_STYLES[severity]}`}
        >
          {count} {SEVERITY_LABELS[severity].toLowerCase()}
        </span>
      ))}
    </span>
  );
}
