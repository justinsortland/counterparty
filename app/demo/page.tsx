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
        <div className="relative overflow-hidden rounded-xl border border-blue-100 bg-[#f4f7ff] p-5 xl:pr-[340px]">
          <svg aria-hidden="true" viewBox="0 0 300 150" className="absolute top-1/2 right-6 hidden w-[290px] -translate-y-1/2 text-primary xl:block">
            {["3 ft", "4 ft 6 in"].map((label, i) => {
              const y = 20 + 12 * (i ? 4.5 : 3);
              return (
                <g key={label} transform={`translate(${i * 158} 0)`}>
                  <path d="M0 20H140" stroke="currentColor" strokeDasharray="5 3" />
                  <path d={`M14 16V${y + 4} M9 25l10 -10 M9 ${y + 5}l10 -10 M8 ${y}H31`} stroke="currentColor" fill="none" />
                  <text x="24" y={(20 + y) / 2 + 5} fontSize="13" fontWeight="600" fill="currentColor">{label}</text>
                  <g transform={`translate(32 ${y})`} stroke="currentColor" fill="none">
                    <path d="M0 0h89v43H52v14H0z" fill="#dfe8ff" strokeWidth="3" />
                    <path d="M26 0v24H0m26 14v19M58 0v13m0 12v18" strokeWidth="2" />
                    <path d="M26 24a14 14 0 0 1 14 14H26" />
                  </g>
                  <text x="75" y="149" fontSize="10" letterSpacing="1" textAnchor="middle" fill="currentColor">REV {i + 1}</text>
                </g>
              );
            })}
          </svg>
          <h2 id="demo-intro" className="text-lg font-semibold tracking-tight text-[#121b32]">
            Start here: one project, two reviews
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-zinc-600">
            The first site plan shows a 3 ft rear setback, short of the 4 ft minimum listed on the plan.
            The revision shows 4 ft 6 in. Compare the reviews to see which issues remain.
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
