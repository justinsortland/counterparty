import Link from "next/link";
import { buttonVariants } from "@/lib/button-variants";
import { DashboardView } from "@/components/submissions/dashboard-view";
import { VERDICT_LABELS, VERDICT_STYLES } from "@/components/submissions/presentation";
import { DEMO_BASE_PATH, getDemoDashboard, getFeaturedSubmission } from "@/lib/demo/queries";

const VERDICT_CLS = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium";

export default function DemoDashboardPage() {
  const featured = getFeaturedSubmission();
  const [latest, first] = featured.reviews;
  const featuredHref = `${DEMO_BASE_PATH}/submissions/${featured.id}`;

  return (
    <>
      <section aria-labelledby="demo-intro" className="px-4 pt-6 sm:px-8 sm:pt-8">
        <div className="rounded-lg border border-zinc-200 bg-white px-5 py-5">
          <h2 id="demo-intro" className="text-sm font-semibold text-zinc-900">
            Start here: one project, two reviews
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-zinc-600">
            Counterparty checks a permit application before you submit it, then lists what is wrong
            and what is missing. In this example, a backyard home starts out likely to be rejected.
            The owner fixes the plans and asks for a second review.
          </p>
          <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-zinc-900">
            <span className="w-full font-medium sm:w-auto">{featured.title}</span>
            <span className="flex flex-wrap items-center gap-2">
              <span className={`${VERDICT_CLS} ${VERDICT_STYLES[first.verdict]}`}>
                {VERDICT_LABELS[first.verdict]}
              </span>
              <span aria-hidden="true" className="text-zinc-600">→</span>
              <span className="sr-only">then</span>
              <span className={`${VERDICT_CLS} ${VERDICT_STYLES[latest.verdict]}`}>
                {VERDICT_LABELS[latest.verdict]}
              </span>
            </span>
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Link
              href={`${featuredHref}/compare?from=${first.revisionNumber}&to=${latest.revisionNumber}`}
              className={buttonVariants({ size: "sm" })}
            >
              See what changed
            </Link>
            <Link href={featuredHref} className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Open the submission
            </Link>
          </div>
        </div>
      </section>
      <DashboardView data={getDemoDashboard()} basePath={DEMO_BASE_PATH} />
    </>
  );
}
