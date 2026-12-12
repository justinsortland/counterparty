import Link from "next/link";

const LINK_CLS =
  "tap-target rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

// These two links leave the demo, so prefetching is off: a prefetch would run
// the auth middleware for visitors who never click.
export function DemoBanner() {
  return (
    <div className="sticky top-0 z-10 flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-0 border-b border-zinc-200 bg-zinc-50 px-4 py-2 sm:px-8 text-xs text-zinc-600 print:hidden">
      <p>Interactive demo · Sample data · Read-only</p>
      <div className="flex items-center gap-4">
        <Link href="/signup" prefetch={false} className={`font-medium text-zinc-900 ${LINK_CLS}`}>
          Create account
        </Link>
        <Link href="/" prefetch={false} className={LINK_CLS}>
          Exit demo
        </Link>
      </div>
    </div>
  );
}
