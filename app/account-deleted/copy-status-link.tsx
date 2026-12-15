"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

const COPIED_MS = 3000;

// Built from the id alone, so the copied link carries nothing else that was in
// the address bar.
const statusLink = (id: string) => {
  const url = new URL("/account-deleted", window.location.origin);
  url.searchParams.set("id", id);
  return url.toString();
};

export function CopyStatusLink({ id }: { id: string }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const [link, setLink] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (state === "manual") field.current?.focus();
  }, [state]);

  async function copy() {
    const url = statusLink(id);
    setLink(url);
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(url);
      setState("copied");
      timer.current = setTimeout(() => setState("idle"), COPIED_MS);
    } catch {
      setState("manual");
    }
  }

  return (
    <section aria-labelledby="status-link-heading" className="rounded-lg border border-zinc-200 bg-zinc-50 p-4">
      <h2 id="status-link-heading" className="text-sm font-semibold text-zinc-900">
        Check your deletion status
      </h2>
      <p className="mt-1 text-sm text-zinc-600">
        Save this link somewhere private so you can check your deletion progress later without signing in.
      </p>
      <Button type="button" variant="outline" className="mt-3 bg-white" onClick={copy}>
        {state === "copied" ? <Check aria-hidden className="size-4 text-emerald-700" /> : <Copy aria-hidden className="size-4" />}
        {state === "copied" ? "Link copied!" : "Copy status link"}
      </Button>
      <p role="status" className="sr-only">
        {state === "copied" ? "Status link copied to the clipboard." : ""}
      </p>
      {state === "manual" && (
        <div className="mt-3">
          <label htmlFor="status-link" className="block text-sm font-medium text-zinc-700 mb-1">
            Status link
          </label>
          <input
            ref={field}
            id="status-link"
            readOnly
            value={link}
            aria-describedby="status-link-hint"
            onFocus={(event) => event.currentTarget.select()}
            className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-base text-zinc-900 sm:text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring"
          />
          <p id="status-link-hint" role="alert" className="mt-1 text-xs text-zinc-600">
            Your browser didn&apos;t allow copying. Select the link above and copy it yourself.
          </p>
        </div>
      )}
    </section>
  );
}
