import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { DEMO_BASE_PATH } from "@/lib/demo/queries";
import { DemoBanner } from "./_components/demo-banner";

export const metadata: Metadata = {
  title: "Interactive demo | Counterparty",
  description: "Explore sample permit reviews in a read-only Counterparty workspace.",
};

const NAV_LINKS = [
  { label: "Dashboard", href: DEMO_BASE_PATH, exact: true },
  { label: "Submissions", href: `${DEMO_BASE_PATH}/submissions` },
];

export default function DemoLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShell
      navLinks={NAV_LINKS}
      sidebarFooter={<p className="px-1 text-xs text-zinc-600">Sample workspace</p>}
    >
      <DemoBanner />
      {children}
    </AppShell>
  );
}
