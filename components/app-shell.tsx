import { NavLinks } from "@/components/nav-links";
import type { NavLink } from "@/components/nav-links";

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
    <div className="flex h-screen overflow-hidden bg-background print:h-auto print:overflow-visible">
      {/* Sidebar */}
      <aside className="flex w-[220px] shrink-0 flex-col border-r border-zinc-100 bg-sidebar print:hidden">
        {/* Wordmark */}
        <div className="flex h-14 items-center border-b border-zinc-100 px-4">
          <span className="text-sm font-semibold tracking-tight text-zinc-900">
            Counterparty
          </span>
        </div>

        {/* Nav */}
        <div className="flex-1 overflow-y-auto px-2 py-3">
          <NavLinks links={navLinks} />
        </div>

        {/* Footer */}
        <div className="border-t border-zinc-100 px-3 pt-4 pb-8">
          {sidebarFooter}
        </div>
      </aside>

      {/* Main */}
      <main className="flex flex-1 flex-col overflow-y-auto print:overflow-visible">
        {children}
      </main>
    </div>
  );
}
