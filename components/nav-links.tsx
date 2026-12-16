"use client";

import { Files, LayoutDashboard, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export type NavLink = {
  label: string;
  href: string;
  // Active only on this exact path, not its descendants
  exact?: boolean;
};

const icons = new Map([
  ["Dashboard", LayoutDashboard],
  ["Submissions", Files],
  ["Settings", Settings],
]);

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
        const Icon = icons.get(label);
        const active = pathname === href || (!exact && pathname.startsWith(href + "/"));
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "tap-target flex items-center gap-2 rounded-md p-2 text-sm md:gap-3 md:px-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-blue-50 font-semibold text-primary"
                : "text-zinc-600 hover:bg-zinc-200/40 hover:text-zinc-900"
            )}
          >
            {Icon && <Icon className="hidden size-4 md:block" strokeWidth={1.8} aria-hidden="true" />}
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
