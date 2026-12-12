import Link from "next/link";
import type { ReviewVerdict } from "@prisma/client";
import { computeDelta } from "@/lib/ai/review-delta";
import { buttonVariants } from "@/lib/button-variants";
import { findDocumentChanges } from "@/lib/reviews/resolved-evidence";
import type { DocumentChange } from "@/lib/reviews/resolved-evidence";
import { SeverityBadge, VerdictBadge } from "./badges";
import { formatDate, formatDateLong, SEVERITY_LABELS } from "./presentation";
import { PrintButton } from "./print-button";
import { IssueCodeReference, IssueEvidence, IssueRemediationSection } from "./review-card";
import type { ReviewIssueData } from "./types";

export type CompareReviewData = {
  revisionNumber: number;
  verdict: ReviewVerdict;
  summary: string;
  missingDocs: string[];
  snapshotArtifacts: string[];
  createdAt: Date;
  issues: ReviewIssueData[];
};

const SELECT_CLS =
  "rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-base text-zinc-700 outline-none focus:border-ring focus:ring-2 focus:ring-ring sm:text-sm pointer-coarse:min-h-11";

// Two columns once the content area is about 670px wide, which includes a
// printed page. Narrower than that, each pair stacks with its revision labeled.
const PAIR_CLS = "grid @2xl:grid-cols-2";

const CHANGE_TEXT: Record<DocumentChange["change"], string> = {
  added: "was added",
  updated: "was updated",
  replaced: "replaced",
};

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function StackedLabel({ children }: { children: React.ReactNode }) {
  return <p className="mb-1.5 text-xs font-medium text-zinc-600 @2xl:sr-only">{children}</p>;
}

// One finding across both revisions. The earlier side is always tinted, so it
// reads as history next to the white current side.
function Pair({
  earlierLabel,
  laterLabel,
  earlier,
  later,
}: {
  earlierLabel: string;
  laterLabel: string;
  earlier: React.ReactNode;
  later: React.ReactNode;
}) {
  return (
    <li className={`${PAIR_CLS} break-inside-avoid overflow-hidden rounded-lg border border-zinc-200 bg-white`}>
      <div className="border-b border-zinc-200 bg-zinc-50 p-4 @2xl:border-r @2xl:border-b-0">
        <StackedLabel>{earlierLabel}</StackedLabel>
        {earlier}
      </div>
      <div className="p-4">
        <StackedLabel>{laterLabel}</StackedLabel>
        {later}
      </div>
    </li>
  );
}

// Severity is plain text here, never a colored badge: the finding belongs to the
// earlier revision and may no longer apply.
function EarlierFinding({ issue, showEvidence = false }: { issue: ReviewIssueData; showEvidence?: boolean }) {
  return (
    <div>
      <p className="text-sm font-medium text-zinc-900">
        {issue.category}
        <span className="font-normal text-zinc-600"> · Was {SEVERITY_LABELS[issue.severity].toLowerCase()}</span>
      </p>
      <p className="mt-1 text-sm text-zinc-600">{issue.description}</p>
      <IssueEvidence evidence={issue.evidence} defaultOpen={showEvidence} />
    </div>
  );
}

function CurrentFinding({ issue }: { issue: ReviewIssueData }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={issue.severity} />
        <span className="text-sm font-medium text-zinc-900">{issue.category}</span>
      </div>
      <p className="mt-1.5 text-sm text-zinc-700">{issue.description}</p>
      <IssueRemediationSection
        remediationActionType={issue.remediationActionType}
        remediationAction={issue.remediationAction}
        remediationTarget={issue.remediationTarget}
      />
      <IssueCodeReference codeReference={issue.codeReference} />
      <IssueEvidence evidence={issue.evidence} />
    </div>
  );
}

function ResolvedOutcome({ changes, revision }: { changes: DocumentChange[]; revision: number }) {
  return (
    <div>
      <p className="text-sm font-medium text-green-800">
        <span aria-hidden="true">✓ </span>No longer reported
      </p>
      {changes.length === 0 ? (
        <p className="mt-1 text-sm text-zinc-600">
          No change to a related document was recorded between these revisions.
        </p>
      ) : (
        <ul className="mt-1 space-y-2">
          {changes.map((change) => (
            <li key={change.fileName} className="text-sm text-zinc-700">
              <span className="font-medium">{change.fileName}</span> {CHANGE_TEXT[change.change]}
              {change.previousFileName && ` ${change.previousFileName}`}.
              {change.excerpts.map((excerpt) => (
                <figure key={excerpt.text} className="mt-2">
                  <figcaption className="text-xs text-zinc-600">
                    Quoted in the revision {revision} review from {excerpt.source}
                  </figcaption>
                  <blockquote className="mt-1 border-l-2 border-zinc-300 pl-2.5 text-sm text-zinc-700">
                    {excerpt.text}
                  </blockquote>
                </figure>
              ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ChangeSection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id}>
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 break-after-avoid">
        <h2 id={id} className="scroll-mt-16 text-base font-semibold text-zinc-900">{title}</h2>
        <p className="text-sm text-zinc-600">{description}</p>
      </div>
      <ul className="space-y-3">{children}</ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

// Both revision numbers must exist in `submission.reviews` — see
// resolveRevNums() in lib/reviews/resolve-rev-nums.ts. They are put in
// chronological order here, so "resolved" always means gone from the later one.
export function CompareView({
  submission,
  fromRevNum,
  toRevNum,
  generatedAt,
  basePath = "",
}: {
  submission: { id: string; title: string; reviews: CompareReviewData[] };
  fromRevNum: number;
  toRevNum: number;
  generatedAt: Date;
  basePath?: string;
}) {
  const revNums = submission.reviews.map((r) => r.revisionNumber);
  const earlierNum = Math.min(fromRevNum, toRevNum);
  const laterNum = Math.max(fromRevNum, toRevNum);
  const earlier = submission.reviews.find((r) => r.revisionNumber === earlierNum)!;
  const later = submission.reviews.find((r) => r.revisionNumber === laterNum)!;

  const laterIsLatest = laterNum === Math.max(...revNums);
  const earlierLabel = `Previous: revision ${earlierNum}`;
  const laterLabel = `${laterIsLatest ? "Current" : "Later"}: revision ${laterNum}`;
  const pairLabels = { earlierLabel, laterLabel };

  const delta = computeDelta(later, earlier);
  const addedDocs = new Set(delta.docsAdded);
  const docsStillMissing = later.missingDocs.filter((d) => !addedDocs.has(d));
  const hasDocs = earlier.missingDocs.length > 0 || later.missingDocs.length > 0;

  const counts = [
    { label: "Resolved", count: delta.resolved.length, href: "#resolved", cls: "text-green-800" },
    { label: "Still open", count: delta.persisted.length, href: "#remaining", cls: "text-amber-800" },
    { label: "New", count: delta.introduced.length, href: "#new", cls: "text-red-800" },
  ];

  return (
    <div className="min-h-full bg-white print:min-h-0">
      <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-2 sm:px-8 print:hidden">
        <Link
          href={`${basePath}/submissions/${submission.id}`}
          className="tap-target text-sm text-zinc-600 hover:text-zinc-900"
        >
          ← Submission
        </Link>
        <PrintButton />
      </div>

      <div className="@container mx-auto max-w-5xl px-4 py-6 sm:px-8 print:max-w-none print:p-0">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div>
            <p className="text-sm text-zinc-600">Revision comparison</p>
            <h1 className="mt-0.5 text-xl font-semibold text-zinc-900">{submission.title}</h1>
          </div>
          <form method="GET" className="flex flex-wrap items-end gap-2 print:hidden">
            {[
              { id: "from", label: "Previous revision", value: earlierNum },
              { id: "to", label: "Current revision", value: laterNum },
            ].map(({ id, label, value }) => (
              <div key={id} className="flex flex-col gap-1">
                <label htmlFor={id} className="text-xs font-medium text-zinc-600">{label}</label>
                <select key={value} id={id} name={id} defaultValue={value} className={SELECT_CLS}>
                  {revNums.map((n) => (
                    <option key={n} value={n}>Revision {n}</option>
                  ))}
                </select>
              </div>
            ))}
            <button type="submit" className={buttonVariants({ variant: "outline" })}>Compare</button>
          </form>
        </div>

        {earlierNum === laterNum ? (
          <p className="text-sm text-zinc-600">Select two different revisions to compare.</p>
        ) : (
          <div className="space-y-8">
            <div className="overflow-hidden rounded-lg border border-zinc-200">
              <div className="grid grid-cols-2">
                {[
                  { review: earlier, label: earlierLabel, cls: "border-r border-zinc-200 bg-zinc-50" },
                  { review: later, label: laterLabel, cls: "bg-white" },
                ].map(({ review, label, cls }) => (
                  <div key={label} className={`px-3 py-3 sm:px-4 ${cls}`}>
                    <p className="text-xs font-medium text-zinc-600">{label}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                      <VerdictBadge verdict={review.verdict} className="px-2.5 py-1 text-sm" />
                      <span className="text-sm text-zinc-600">{formatDate(review.createdAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
              <ul aria-label="Issue changes" className="grid grid-cols-3 divide-x divide-zinc-200 border-t border-zinc-200 bg-white">
                {counts.map(({ label, count, href, cls }) => {
                  const content = (
                    <>
                      <span className={`block text-2xl font-semibold tabular-nums ${cls}`}>{count}</span>
                      <span className="text-sm text-zinc-700">{label}</span>
                    </>
                  );
                  return (
                    <li key={label}>
                      {count > 0 ? (
                        <a href={href} className="block px-3 py-3 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:-outline-offset-2 sm:px-4">
                          {content}
                        </a>
                      ) : (
                        <div className="px-3 py-3 sm:px-4">{content}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>

            {delta.resolved.length > 0 && (
              <ChangeSection
                id="resolved"
                title={`Resolved (${delta.resolved.length})`}
                description={`Reported in revision ${earlierNum}, not in revision ${laterNum}.`}
              >
                {delta.resolved.map((issue, i) => (
                  <Pair
                    key={i}
                    {...pairLabels}
                    earlier={<EarlierFinding issue={issue} showEvidence />}
                    later={
                      <ResolvedOutcome
                        changes={findDocumentChanges(issue, earlier, later)}
                        revision={laterNum}
                      />
                    }
                  />
                ))}
              </ChangeSection>
            )}

            {delta.persistedGroups.length > 0 && (
              <ChangeSection
                id="remaining"
                title={`Still open (${delta.persisted.length})`}
                description="Reported in both revisions."
              >
                {delta.persistedGroups.map((group, i) => (
                  <Pair
                    key={i}
                    {...pairLabels}
                    earlier={
                      <div className="space-y-4">
                        {group.previous.map((issue, j) => <EarlierFinding key={j} issue={issue} />)}
                      </div>
                    }
                    later={
                      <div className="space-y-4">
                        {group.latest.map((issue, j) => <CurrentFinding key={j} issue={issue} />)}
                      </div>
                    }
                  />
                ))}
              </ChangeSection>
            )}

            {delta.introduced.length > 0 && (
              <ChangeSection
                id="new"
                title={`New (${delta.introduced.length})`}
                description={`First reported in revision ${laterNum}.`}
              >
                {delta.introduced.map((issue, i) => (
                  <Pair
                    key={i}
                    {...pairLabels}
                    earlier={<p className="text-sm text-zinc-600">Not reported</p>}
                    later={<CurrentFinding issue={issue} />}
                  />
                ))}
              </ChangeSection>
            )}

            {earlier.issues.length === 0 && later.issues.length === 0 && (
              <p className="text-sm text-zinc-600">Neither revision reported any issues.</p>
            )}

            {hasDocs && (
              <ChangeSection id="documents" title="Missing documents" description="What each review listed as missing.">
                <Pair
                  {...pairLabels}
                  earlier={
                    earlier.missingDocs.length === 0 ? (
                      <p className="text-sm text-zinc-600">None listed</p>
                    ) : (
                      <ul className="space-y-1.5 text-sm text-zinc-700">
                        {earlier.missingDocs.map((doc) => <li key={doc}>{doc}</li>)}
                      </ul>
                    )
                  }
                  later={
                    <ul className="space-y-1.5 text-sm text-zinc-700">
                      {delta.docsResolved.map((doc) => (
                        <li key={doc}>
                          {doc} <span className="whitespace-nowrap font-medium text-green-800">No longer missing</span>
                        </li>
                      ))}
                      {docsStillMissing.map((doc) => (
                        <li key={doc}>
                          {doc} <span className="whitespace-nowrap font-medium text-amber-800">Still missing</span>
                        </li>
                      ))}
                      {delta.docsAdded.map((doc) => (
                        <li key={doc}>
                          {doc} <span className="whitespace-nowrap font-medium text-red-800">Newly missing</span>
                        </li>
                      ))}
                    </ul>
                  }
                />
              </ChangeSection>
            )}

            <ChangeSection id="summaries" title="Review summaries" description="As written in each review.">
              <Pair
                {...pairLabels}
                earlier={<p className="text-sm leading-relaxed text-zinc-700">{earlier.summary}</p>}
                later={<p className="text-sm leading-relaxed text-zinc-700">{later.summary}</p>}
              />
            </ChangeSection>

            <p className="border-t border-zinc-200 pt-4 text-xs text-zinc-600">
              Resolved means the later review did not report the issue again. It does not mean a
              permitting authority has accepted the change.
              <span className="hidden print:inline">
                {" "}Generated by Counterparty · {formatDateLong(generatedAt)}
              </span>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
