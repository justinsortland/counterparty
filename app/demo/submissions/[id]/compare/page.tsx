import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { CompareView } from "@/components/submissions/compare-view";
import { DEMO_BASE_PATH, getDemoSubmission } from "@/lib/demo/queries";
import { resolveRevNums } from "@/lib/reviews/resolve-rev-nums";
import type { RawSearchParams } from "@/lib/submissions/list-filters";
import { SamplePrintNote } from "../../../_components/sample-print-note";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<RawSearchParams>;
};

const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const submission = getDemoSubmission((await params).id);
  if (!submission) notFound();
  return { title: `Compare revisions: ${submission.title} – Counterparty demo`, robots: { index: false } };
}

export default async function DemoComparePage({ params, searchParams }: Props) {
  const submission = getDemoSubmission((await params).id);
  if (!submission) notFound();
  if (submission.reviews.length < 2) redirect(`${DEMO_BASE_PATH}/submissions/${submission.id}`);

  const { from, to } = await searchParams;
  const revNums = submission.reviews.map((r) => r.revisionNumber);

  return (
    <>
      <SamplePrintNote />
      <CompareView
        submission={submission}
        {...resolveRevNums(text(from), text(to), revNums)}
        generatedAt={submission.updatedAt}
        basePath={DEMO_BASE_PATH}
      />
    </>
  );
}
