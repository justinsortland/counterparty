import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ReportView } from "@/components/submissions/report-view";
import { DEMO_BASE_PATH, getDemoSubmission } from "@/lib/demo/queries";
import { SamplePrintNote } from "../../../_components/sample-print-note";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const submission = getDemoSubmission((await params).id);
  if (!submission) notFound();
  return { title: `Review report: ${submission.title} | Counterparty demo`, robots: { index: false } };
}

export default async function DemoReportPage({ params }: Props) {
  const submission = getDemoSubmission((await params).id);
  if (!submission) notFound();

  const latestReview = submission.reviews[0];
  if (!latestReview) redirect(`${DEMO_BASE_PATH}/submissions/${submission.id}`);

  return (
    <>
      <SamplePrintNote />
      <ReportView
        submission={submission}
        review={latestReview}
        generatedAt={latestReview.createdAt}
        basePath={DEMO_BASE_PATH}
      />
    </>
  );
}
