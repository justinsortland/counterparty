"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export type NavLink = {
  label: string;
  href: string;
  // Active only on this exact path, not its descendants
  exact?: boolean;
};

const APP_LINKS: NavLink[] = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Submissions", href: "/submissions" },
  { label: "Settings", href: "/settings" },
];

export function NavLinks({ links = APP_LINKS }: { links?: NavLink[] }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Main" className="flex gap-1 md:flex-col md:gap-0.5">
      {links.map(({ label, href, exact }) => {
        const active = pathname === href || (!exact && pathname.startsWith(href + "/"));
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "tap-target rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-zinc-200/70 font-medium text-zinc-900"
                : "text-zinc-600 hover:bg-zinc-200/40 hover:text-zinc-900"
            )}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
