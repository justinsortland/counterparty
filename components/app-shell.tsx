import { NavLinks } from "@/components/nav-links";
import type { NavLink } from "@/components/nav-links";

// Below md the sidebar becomes a header with the links in a row, and the page
// scrolls as one document. From md up the sidebar is fixed and main scrolls.
export function AppShell({
  navLinks,
  sidebarFooter,
  children,
}: {
  navLinks?: NavLink[];
  sidebarFooter: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-background md:h-dvh md:flex-row md:overflow-hidden print:block print:h-auto print:min-h-0 print:overflow-visible">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-20 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:ring-2 focus:ring-ring print:hidden"
      >
        Skip to content
      </a>

      <header className="flex shrink-0 flex-wrap items-center border-b border-zinc-200 bg-sidebar px-4 md:w-[220px] md:flex-col md:flex-nowrap md:items-stretch md:border-r md:border-b-0 md:px-0 print:hidden">
        <div className="flex h-14 items-center md:border-b md:border-zinc-100 md:px-4">
          <span className="text-sm font-semibold tracking-tight text-zinc-900">
            Counterparty
          </span>
        </div>

        <div className="order-last -mx-4 w-[calc(100%+2rem)] border-t border-zinc-200 px-2 py-1 md:order-none md:mx-0 md:w-auto md:flex-1 md:overflow-y-auto md:border-0 md:py-3">
          <NavLinks links={navLinks} />
        </div>

        <div className="ml-auto flex min-w-0 items-center gap-3 md:ml-0 md:block md:border-t md:border-zinc-100 md:px-3 md:pt-4 md:pb-8">
          {sidebarFooter}
        </div>
      </header>

      <main
        id="main"
        tabIndex={-1}
        className="flex min-w-0 flex-1 flex-col outline-none md:overflow-y-auto print:block print:overflow-visible"
      >
        {children}
      </main>
    </div>
  );
}
