import { Wordmark } from "@/components/wordmark";
import type { Metadata } from "next";
import Link from "next/link";
import { buttonVariants } from "@/lib/button-variants";
import { cn } from "@/lib/utils";
import { PlanChange } from "./_landing/plan-change";
import { ProductTour } from "./_landing/product-tour";

// Static on purpose. middleware.ts sends signed-in visitors to /dashboard, so
// this page never needs to know who is looking at it.

export const metadata: Metadata = {
  title: "Counterparty | Catch permit issues before you submit",
};

const WALKTHROUGH_URL = "https://www.youtube.com/watch?v=hC9Pf9LV-sg";
const CONTACT_URL = `mailto:justin@counterparty.build?subject=${encodeURIComponent("Trying Counterparty with my projects")}`;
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

const AUDIENCES = [
  { who: "Contractors", href: "/demo/submissions/harbor-panel-upgrade", benefit: "Find gaps before the application reaches the permit counter." },
  { who: "Architects", href: "/demo/submissions/maple-street-adu/compare?from=1&to=2", benefit: "Check that a revision addressed the last round of issues." },
  { who: "Permit expediters", href: "/demo/submissions/ridgeview-new-home/report", benefit: "Keep open issues across projects in one place." },
  { who: "ADU builders", href: "/demo/submissions/maple-street-adu", benefit: "Use a document list written for ADU permits." },
  { who: "Homeowners", href: "/demo/submissions/juniper-kitchen-remodel", benefit: "See what is missing and what to do next." },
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
            <a href="#product" className={TEXT_LINK}>
              Product tour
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
        <section className={`${CONTAINER} pt-7 pb-10 sm:pt-12 sm:pb-16`}>
          <div className="grid items-center gap-x-8 gap-y-5 lg:grid-cols-12">
            <h1 className="text-[clamp(1.875rem,10vw,3.75rem)] leading-[1.04] font-[660] tracking-[-0.056em] text-balance text-[#121b32] lg:col-span-7 lg:text-[clamp(3.5rem,5.5vw,4.25rem)]">
              Catch permit issues <span className="block text-primary">before you submit.</span>
            </h1>
            <div className="lg:col-span-5">
              <p className="max-w-xl text-base leading-relaxed text-zinc-600 sm:text-lg">
                Use AI to spot missing documents and conflicting details in residential permit plans.
                Compare revisions to see what changed.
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
          <div className="mt-8 sm:mt-12">
            <PlanChange />
          </div>
        </section>

        <section id="product" aria-labelledby="tour-title" className={`${CONTAINER} scroll-mt-6 pb-10 sm:pb-16`}>
          <h2 id="tour-title" className={SECTION_HEADING}>From missing files to a shareable report.</h2>
          <p className="mt-3 mb-6 text-sm text-zinc-600">
            Select a screenshot to enlarge it, or open a fictional project in the interactive demo.
          </p>
          <ProductTour />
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

        <section aria-labelledby="audience" className="border-t border-zinc-200">
          <div className={`${CONTAINER} py-9 sm:py-16`}>
            <h2 id="audience" className="text-xl font-semibold tracking-tight">
              Explore a sample for your role
            </h2>
            <dl className="mt-5 grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-5">
              {AUDIENCES.map(({ who, benefit, href }) => (
                <div key={who}>
                  <dt className="text-[0.9375rem] font-semibold"><Link prefetch={false} className="tap-target text-primary hover:underline" href={href}>{who} →</Link></dt>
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
