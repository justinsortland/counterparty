import { Wordmark } from "@/components/wordmark";
import type { Metadata } from "next";
import Link from "next/link";
import { buttonVariants } from "@/lib/button-variants";
import { cn } from "@/lib/utils";
import { ProductShot } from "./_landing/product-shot";
import compareNarrow from "./_landing/images/compare-narrow.png";
import compareWide from "./_landing/images/compare-wide.png";
import coverageNarrow from "./_landing/images/coverage-narrow.png";
import coverageWide from "./_landing/images/coverage-wide.png";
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
const CONTACT_URL = `mailto:jssortland20@gmail.com?subject=${encodeURIComponent("Trying Counterparty with my projects")}`;
const GITHUB_URL = "https://github.com/justinsortland/counterparty";

const CONTAINER = "mx-auto w-full max-w-6xl px-5 sm:px-8";
const SECTION_HEADING = "text-2xl font-semibold tracking-tight text-balance text-zinc-900 sm:text-3xl";
const TEXT_LINK =
  "tap-target rounded-sm text-zinc-600 underline-offset-4 hover:text-zinc-900 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const LARGE_BUTTON = "h-11 px-5 text-[0.9375rem] lg:max-[1152px]:px-2 lg:max-[1152px]:text-sm";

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
    body: "Issues are marked critical, major, or minor, and the next steps are listed in that order. Each finding shows the part of your application it came from.",
    wide: issuesWide,
    narrow: issuesNarrow,
    alt: "A review of an electrical panel upgrade, marked Likely Reject, with one critical, one major, and one minor issue. Three recommended next steps are listed, most severe first.",
  },
  {
    title: "Find missing documents early",
    body: "Counterparty compares the files you attach and label with a typical document list for your project type, so you can see what still needs to be added.",
    wide: coverageWide,
    narrow: coverageNarrow,
    alt: "The expected documents for a new home. The architectural plan set and grading plan are checked off, and four other documents are not.",
  },
  {
    title: "Share a clear report",
    body: "Print the latest review or save it as a PDF, with the summary, issues, missing documents, and next steps in one place for your client or project team.",
    wide: reportWide,
    narrow: reportNarrow,
    alt: "A printable permit review report for a new home, with a summary followed by issues grouped by severity.",
  },
];

const AUDIENCES = [
  { who: "Contractors", benefit: "Find gaps before the application reaches the permit counter." },
  { who: "Architects", benefit: "Check that a revision addressed the last round of issues." },
  { who: "Permit expediters", benefit: "Keep open issues across projects in one place." },
  { who: "ADU builders", benefit: "Use a document list written for ADU permits." },
  { who: "Homeowners", benefit: "See what is missing and what to do next." },
];

const METHOD = [
  {
    title: "Fixed document checks",
    body: "Your labeled documents are compared with a set list for the project type. The address is used to look up the permitting authority where that is supported.",
  },
  {
    title: "Structured AI review",
    body: "AI reads the project details and the text of supported documents. Every result has a verdict, issues by severity, missing documents, and next steps.",
  },
  {
    title: "Reviews that stay as they were",
    body: "Each review is saved with the details and document list it was based on. Later edits do not change past reviews.",
  },
  {
    title: "Repeated consistency tests",
    body: "We run the reviewer several times on the same sample projects to see how much its answers vary. This measures consistency, not accuracy with a real permit office.",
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
        <div className={`${CONTAINER} flex flex-wrap items-center gap-x-2 md:h-[72px] md:flex-nowrap md:gap-x-7`}>
          <Link
            href="/"
            className="flex h-14 items-center rounded-sm text-base font-semibold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Wordmark />
          </Link>
          <nav
            aria-label="Main"
            className="order-last -mx-5 flex w-[calc(100%+2.5rem)] items-center gap-6 border-t border-zinc-100 px-5 py-2.5 text-sm md:order-none md:mx-0 md:w-auto md:border-0 md:p-0"
          >
            <a href="#how-it-works" className={TEXT_LINK}>
              How it works
            </a>
            <Link href="/demo" className={TEXT_LINK}>
              Interactive Demo
            </Link>
          </nav>
          <div className="ml-auto flex items-center gap-2 text-sm max-[365px]:text-xs sm:gap-4">
            <AuthLink href="/login" className={TEXT_LINK}>
              Sign in
            </AuthLink>
            <AuthLink href="/signup" className={cn(buttonVariants({ variant: "outline" }), "bg-white max-[365px]:px-1.5 max-[365px]:text-xs")}>
              Get started
            </AuthLink>
          </div>
        </div>
      </header>

      <main id="main">
        <section className={`${CONTAINER} pt-10 pb-10 sm:pt-16 sm:pb-20`}>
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
              <p className="mt-3 text-sm text-zinc-600">
                No account required. Explore with sample data.
              </p>
              <p className="mt-1 text-sm text-zinc-600">
                Local rule coverage is limited today.{" "}
                <a
                  href="#coverage"
                  className="tap-target rounded-sm font-medium text-zinc-900 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  See what is covered
                </a>
              </p>
            </div>
          </div>
          <div className="mt-8 sm:mt-10">
            <ProductShot
              wide={compareWide}
              narrow={compareNarrow}
              alt="Counterparty comparing two reviews of a backyard ADU. Revision 1 is marked Likely Reject and revision 2 Conditional, with 2 issues resolved, 2 still open, and 1 new. The critical setback issue is no longer reported: the first site plan showed 3 ft to the rear property line, and the revised plan shows 4 ft 6 in."
              sizes="(min-width: 1152px) 1088px, 100vw"
              eager
              className="shadow-[0_12px_40px_-16px_rgb(24_24_27/0.18)]"
            />
            <p className="mt-3 text-sm text-zinc-600">
              A sample ADU application, before and after the owner revised the site plan.
            </p>
          </div>
        </section>

        <section id="how-it-works" className="scroll-mt-4 border-y border-zinc-200 bg-background">
          <div className={`${CONTAINER} py-9 sm:py-16`}>
            <h2 className={SECTION_HEADING}>How it works</h2>
            <ol className="mt-6 grid gap-x-10 gap-y-6 sm:grid-cols-3">
              {STEPS.map(({ number, title, body }) => (
                <li key={number} className="border-t border-zinc-300 pt-4">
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

        <section aria-labelledby="product" className={`${CONTAINER} py-10 sm:py-20`}>
          <h2 id="product" className={`${SECTION_HEADING} max-w-2xl`}>
            A clear list of what is wrong and what is missing.
          </h2>
          <p className="mt-3 text-sm text-zinc-600">
            Screens are from the interactive demo. Projects and reviews are fictional samples.
          </p>
          <div className="mt-8 space-y-10 sm:mt-12 sm:space-y-20">
            {FEATURES.map(({ title, body, wide, narrow, alt }, i) => (
              <div key={title} className="grid items-center gap-x-16 gap-y-4 lg:grid-cols-12">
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
          <div className={`${CONTAINER} py-9 sm:py-16`}>
            <h2 id="audience" className="text-xl font-semibold tracking-tight">
              For the people who prepare the application
            </h2>
            <dl className="mt-5 grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-5">
              {AUDIENCES.map(({ who, benefit }) => (
                <div key={who}>
                  <dt className="text-[0.9375rem] font-medium">{who}</dt>
                  <dd className="mt-0.5 text-[0.9375rem] leading-relaxed text-zinc-600">{benefit}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section aria-labelledby="method" className="border-y border-zinc-200 bg-background">
          <div className={`${CONTAINER} py-9 sm:py-16`}>
            <h2 id="method" className="text-xl font-semibold tracking-tight">
              How Counterparty evaluates submissions
            </h2>
            <dl className="mt-5 grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-4">
              {METHOD.map(({ title, body }) => (
                <div key={title}>
                  <dt className="text-[0.9375rem] font-medium">{title}</dt>
                  <dd className="mt-1 text-[0.9375rem] leading-relaxed text-zinc-600">{body}</dd>
                </div>
              ))}
            </dl>
            <div id="coverage" className="mt-8 scroll-mt-6 border-l-2 border-zinc-400 pl-5">
              <h3 className="text-[0.9375rem] font-medium">Limits and current coverage</h3>
              <div className="mt-1 grid gap-x-10 gap-y-2 text-[0.9375rem] leading-relaxed text-zinc-700 lg:grid-cols-2">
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

        <section className={`${CONTAINER} grid gap-x-16 gap-y-9 py-10 sm:py-20 lg:grid-cols-2`}>
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">See a complete review for yourself.</h2>
            <p className="mt-2 max-w-md text-base leading-relaxed text-zinc-600">
              Follow a sample ADU application from its first review to its second. No account
              required.
            </p>
            <DemoLink className="mt-5" />
          </div>
          <div className="border-zinc-200 lg:border-l lg:pl-16">
            <h2 className="text-2xl font-semibold tracking-tight">Working on a permit application?</h2>
            <p className="mt-2 max-w-md text-base leading-relaxed text-zinc-600">
              Interested in trying Counterparty with your own projects? Get in touch to discuss your
              workflow and jurisdiction.
            </p>
            <a
              href={CONTACT_URL}
              className={cn(buttonVariants({ variant: "outline" }), LARGE_BUTTON, "mt-5 bg-white")}
            >
              Contact Justin
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t border-zinc-200">
        <div
          className={`${CONTAINER} flex flex-col gap-4 py-6 text-sm sm:flex-row sm:items-center sm:justify-between`}
        >
          <Wordmark />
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
