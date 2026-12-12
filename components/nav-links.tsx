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
];

export function NavLinks({ links = APP_LINKS }: { links?: NavLink[] }) {
  const pathname = usePathname();

  return (
    <nav className="flex flex-col gap-0.5">
      {links.map(({ label, href, exact }) => {
        const active = pathname === href || (!exact && pathname.startsWith(href + "/"));
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm transition-colors",
              active
                ? "bg-zinc-100 font-medium text-zinc-900"
                : "text-zinc-500 hover:bg-zinc-50 hover:text-zinc-700"
            )}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
