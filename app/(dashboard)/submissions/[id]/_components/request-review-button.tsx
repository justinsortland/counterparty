"use client";

import { useFormStatus } from "react-dom";

import { buttonVariants } from "@/lib/button-variants";

export function RequestReviewButton({ disabled = false }: { disabled?: boolean }) {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      disabled={pending || disabled}
      className={buttonVariants({ variant: "default", size: "sm" })}
    >
      {pending ? "Requesting…" : "Request Review"}
    </button>
  );
}
