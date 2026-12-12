import type { Metadata } from "next";
import Link from "next/link";
import { buttonVariants } from "@/lib/button-variants";
import { cn } from "@/lib/utils";
import { ProductShot } from "./_landing/product-shot";
import compareNarrow from "./_landing/images/compare-narrow.png";
import compareWide from "./_landing/images/compare-wide.png";
import coverageNarrow from "./_landing/images/coverage-narrow.png";
import coverageWide from "./_landing/images/coverage-wide.png";
import historyNarrow from "./_landing/images/history-narrow.png";
import historyWide from "./_landing/images/history-wide.png";
import issuesNarrow from "./_landing/images/issues-narrow.png";
import issuesWide from "./_landing/images/issues-wide.png";
import reportNarrow from "./_landing/images/report-narrow.png";
import reportWide from "./_landing/images/report-wide.png";

// Static on purpose. middleware.ts sends signed-in visitors to /dashboard, so
// this page never needs to know who is looking at it.

export const metadata: Metadata = {
  title: "Counterparty | Catch permit issues before you submit",
};

const WALKTHROUGH_URL = "https://www.youtube.com/watch?v=hC9Pf9LV-sg";
const GITHUB_URL = "https://github.com/justinsortland/counterparty";

const CONTAINER = "mx-auto w-full max-w-6xl px-5 sm:px-8";
const SECTION_HEADING = "text-2xl font-semibold tracking-tight text-balance text-zinc-900 sm:text-3xl";
const TEXT_LINK =
  "rounded-sm text-zinc-600 underline-offset-4 hover:text-zinc-900 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const LARGE_BUTTON = "h-11 px-5 text-[0.9375rem]";

const STEPS = [
  {
    number: "01",
    title: "Describe your project",
    body: "Enter project details and attach supporting documents.",
  },
  {
    number: "02",
    title: "Review potential issues",
    body: "Identify missing documents, potential compliance concerns, and recommended next steps.",
  },
  {
    number: "03",
    title: "Revise and compare",
    body: "Track resolved and outstanding issues across submissions.",
  },
];

const FEATURES = [
  {
    title: "Know what to fix first",
    body: "Issues are marked critical, major, or minor. Each one can include a suggested next step and the part of your application it came from.",
    wide: issuesWide,
    narrow: issuesNarrow,
    alt: "A review of an electrical panel upgrade, marked Likely Reject, with one critical, one major, and one minor issue. Each issue has a suggested next step.",
  },
  {
    title: "Find missing documents early",
    body: "Counterparty compares the files you attach and label with a typical document list for your project type. See what is covered and what still needs to be added.",
    wide: coverageWide,
    narrow: coverageNarrow,
    alt: "The expected documents for a new home. The architectural plan set and grading plan are checked off, and four other documents are not.",
  },
  {
    title: "See whether your changes worked",
    body: "Request another review after you revise. Counterparty shows which issues were resolved, which are still open, and which are new. Earlier reviews stay on record.",
    wide: historyWide,
    narrow: historyNarrow,
    alt: "The second review of a kitchen remodel, marked Likely Approve, listing two resolved issues and one that is still present.",
  },
  {
    title: "Share a clear report",
    body: "Print the latest review or save it as a PDF. It has the summary, issues, missing documents, and next steps in one place for your client or project team.",
    wide: reportWide,
    narrow: reportNarrow,
    alt: "A printable permit review report for a new home, with a summary followed by issues grouped by severity.",
  },
];

const AUDIENCES = [
  {
    who: "Contractors",
    benefit: "Find gaps in the application before it goes to the permit counter.",
  },
  {
    who: "Architects",
    benefit: "Check that a plan revision addressed the issues from the last review.",
  },
  {
    who: "Permit expediters",
    benefit: "Keep open issues across several projects in one place.",
  },
  {
    who: "ADU builders",
    benefit: "Compare each project with a document list written for ADU permits.",
  },
  {
    who: "Homeowners",
    benefit: "See what is missing and what to do next, in plain language.",
  },
];

const METHOD = [
  {
    title: "Checks that follow fixed rules",
    body: "Your labeled documents are compared with a set list for the project type. The project address is used to look up the permitting authority where it is supported.",
  },
  {
    title: "AI review in a fixed format",
    body: "AI reads the project details and the text of supported documents. Every result has the same parts: a verdict, issues by severity, missing documents, and next steps.",
  },
  {
    title: "Reviews that stay as they were",
    body: "Each review is saved with the project details and document list it was based on. Editing the project later does not change past reviews.",
  },
  {
    title: "Repeated consistency tests",
    body: "We run the reviewer several times on the same set of sample projects to see how much its answers vary. This measures consistency, not accuracy with a real permit office.",
  },
];

function DemoLink({ className }: { className?: string }) {
  return (
    <Link href="/demo" className={cn(buttonVariants(), LARGE_BUTTON, className)}>
      Explore Interactive Demo
    </Link>
  );
}

// Prefetching is off for /login and /signup: it would run the auth middleware
// for every visitor who merely scrolls past the link.
function AuthLink({
  href,
  className,
  children,
}: {
  href: "/login" | "/signup";
  className: string;
  children: React.ReactNode;
}) {
  return (
    <Link href={href} prefetch={false} className={className}>
      {children}
    </Link>
  );
}

export default function LandingPage() {
  return (
    <div className="flex-1 bg-white text-zinc-900">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-10 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring"
      >
        Skip to content
      </a>

      <header className="border-b border-zinc-200">
        <div className={`${CONTAINER} flex flex-wrap items-center gap-x-8 sm:h-16 sm:flex-nowrap`}>
          <Link
            href="/"
            className="flex h-14 items-center rounded-sm text-base font-semibold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Counterparty
          </Link>
          <nav
            aria-label="Main"
            className="order-last -mx-5 flex w-[calc(100%+2.5rem)] items-center gap-6 border-t border-zinc-100 px-5 py-2.5 text-sm sm:order-none sm:mx-0 sm:w-auto sm:border-0 sm:p-0"
          >
            <a href="#how-it-works" className={TEXT_LINK}>
              How it works
            </a>
            <Link href="/demo" className={TEXT_LINK}>
              Interactive Demo
            </Link>
          </nav>
          <div className="ml-auto flex items-center gap-4 text-sm">
            <AuthLink href="/login" className={TEXT_LINK}>
              Sign in
            </AuthLink>
            <AuthLink href="/signup" className={cn(buttonVariants({ variant: "outline" }), "bg-white")}>
              Get started
            </AuthLink>
          </div>
        </div>
      </header>

      <main id="main">
        <section className={`${CONTAINER} pt-12 pb-16 sm:pt-16 sm:pb-24`}>
          <div className="grid gap-x-12 gap-y-6 lg:grid-cols-12">
            <h1 className="text-[2.5rem] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-6xl sm:leading-[1.04] lg:col-span-7">
              Catch permit issues before you submit.
            </h1>
            <div className="lg:col-span-5 lg:pt-2">
              <p className="max-w-xl text-base leading-relaxed text-zinc-600 sm:text-lg">
                Review residential permit applications, identify missing documents, and track issues
                across revisions with AI-assisted document analysis.
              </p>
              <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                <DemoLink />
                <a
                  href={WALKTHROUGH_URL}
                  className={cn(buttonVariants({ variant: "outline" }), LARGE_BUTTON, "bg-white")}
                >
                  Watch Walkthrough
                </a>
              </div>
              <p className="mt-3 text-sm text-zinc-500">
                No account required. Explore with sample data.
              </p>
            </div>
          </div>
          <div className="mt-10 sm:mt-14">
            <ProductShot
              wide={compareWide}
              narrow={compareNarrow}
              alt="Counterparty comparing two reviews of a backyard ADU. The first is marked Likely Reject and the second Conditional. A critical setback issue and missing energy forms are listed as resolved."
              sizes="(min-width: 1152px) 1088px, 100vw"
              eager
              className="shadow-[0_12px_40px_-16px_rgb(24_24_27/0.18)]"
            />
          </div>
        </section>

        <section id="how-it-works" className="scroll-mt-4 border-y border-zinc-200 bg-background">
          <div className={`${CONTAINER} py-16 sm:py-20`}>
            <h2 className={SECTION_HEADING}>How it works</h2>
            <ol className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-3">
              {STEPS.map(({ number, title, body }) => (
                <li key={number} className="border-t border-zinc-300 pt-5">
                  <span aria-hidden="true" className="text-sm font-medium tabular-nums text-primary">
                    {number}
                  </span>
                  <h3 className="mt-2 text-base font-semibold">{title}</h3>
                  <p className="mt-1.5 text-[0.9375rem] leading-relaxed text-zinc-600">{body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="product" className={`${CONTAINER} py-16 sm:py-24`}>
          <h2 id="product" className={`${SECTION_HEADING} max-w-2xl`}>
            A clear list of what is wrong, what is missing, and what changed.
          </h2>
          <p className="mt-3 text-sm text-zinc-500">
            These screens are from the interactive demo. Projects and reviews are fictional samples.
          </p>
          <div className="mt-12 space-y-16 sm:mt-16 sm:space-y-24">
            {FEATURES.map(({ title, body, wide, narrow, alt }, i) => (
              <div key={title} className="grid items-center gap-x-16 gap-y-6 lg:grid-cols-12">
                <div className={cn("lg:col-span-5", i % 2 === 1 && "lg:order-last")}>
                  <h3 className="text-xl font-semibold tracking-tight">{title}</h3>
                  <p className="mt-2.5 max-w-lg text-base leading-relaxed text-zinc-600">{body}</p>
                </div>
                <div className="lg:col-span-7">
                  <ProductShot
                    wide={wide}
                    narrow={narrow}
                    alt={alt}
                    sizes="(min-width: 1152px) 608px, (min-width: 1024px) 55vw, 100vw"
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="audience" className="border-t border-zinc-200">
          <div className={`${CONTAINER} grid gap-x-16 gap-y-8 py-16 sm:py-20 lg:grid-cols-12`}>
            <h2 id="audience" className={`${SECTION_HEADING} lg:col-span-5`}>
              For the people who prepare the application
            </h2>
            <dl className="divide-y divide-zinc-200 border-y border-zinc-200 lg:col-span-7">
              {AUDIENCES.map(({ who, benefit }) => (
                <div key={who} className="grid gap-x-6 gap-y-1 py-4 sm:grid-cols-[10rem_1fr]">
                  <dt className="font-medium">{who}</dt>
                  <dd className="text-zinc-600">{benefit}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section aria-labelledby="method" className="border-y border-zinc-200 bg-background">
          <div className={`${CONTAINER} py-16 sm:py-20`}>
            <h2 id="method" className="text-xl font-semibold tracking-tight">
              How Counterparty evaluates submissions
            </h2>
            <dl className="mt-8 grid gap-x-12 gap-y-7 sm:grid-cols-2">
              {METHOD.map(({ title, body }) => (
                <div key={title}>
                  <dt className="text-[0.9375rem] font-medium">{title}</dt>
                  <dd className="mt-1 text-[0.9375rem] leading-relaxed text-zinc-600">{body}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-10 border-l-2 border-zinc-400 pl-5">
              <h3 className="text-[0.9375rem] font-medium">What to keep in mind</h3>
              <div className="mt-1 max-w-3xl space-y-2 text-[0.9375rem] leading-relaxed text-zinc-700">
                <p>
                  Counterparty gives preliminary, illustrative guidance. It does not replace official
                  permit review or professional advice, and a favorable result does not mean a permit
                  will be approved. Your local permitting authority makes the decision.
                </p>
                <p>
                  Local coverage is limited today. Sourced rules cover California ADU setbacks and
                  height, plus one ADU rule for parts of unincorporated Los Angeles County. Other
                  reviews rely on the document list and AI analysis, so confirm local requirements
                  yourself.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className={`${CONTAINER} py-16 sm:py-24`}>
          <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className={SECTION_HEADING}>See a complete review for yourself.</h2>
              <p className="mt-2.5 max-w-xl text-base leading-relaxed text-zinc-600">
                Follow a sample ADU application from its first review to its second. No account
                required.
              </p>
            </div>
            <DemoLink />
          </div>
        </section>
      </main>

      <footer className="border-t border-zinc-200">
        <div
          className={`${CONTAINER} flex flex-col gap-5 py-8 text-sm sm:flex-row sm:items-center sm:justify-between`}
        >
          <span className="font-semibold tracking-tight">Counterparty</span>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-3">
            <Link href="/demo" className={TEXT_LINK}>
              Interactive demo
            </Link>
            <a href={WALKTHROUGH_URL} className={TEXT_LINK}>
              Video walkthrough
            </a>
            <a href={GITHUB_URL} className={TEXT_LINK}>
              GitHub
            </a>
            <AuthLink href="/login" className={TEXT_LINK}>
              Sign in
            </AuthLink>
            <AuthLink href="/signup" className={TEXT_LINK}>
              Create account
            </AuthLink>
          </nav>
        </div>
      </footer>
    </div>
  );
}
