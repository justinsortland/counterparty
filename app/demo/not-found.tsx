import Link from "next/link";
import { buttonVariants } from "@/lib/button-variants";
import { DEMO_BASE_PATH } from "@/lib/demo/queries";

export default function DemoNotFound() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
      <h1 className="text-lg font-semibold text-zinc-900">This page isn&apos;t in the demo</h1>
      <p className="mt-1 max-w-sm text-sm text-zinc-600">
        The demo is a small, read-only sample, so some parts of Counterparty aren&apos;t included.
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Link href={DEMO_BASE_PATH} className={buttonVariants({ size: "sm" })}>
          Go to the demo dashboard
        </Link>
        <Link
          href={`${DEMO_BASE_PATH}/submissions`}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          Browse submissions
        </Link>
      </div>
    </div>
  );
}
