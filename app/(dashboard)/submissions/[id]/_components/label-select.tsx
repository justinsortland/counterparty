"use client";

import { useRef } from "react";

export function LabelSelect({
  name,
  defaultValue,
  className,
  "aria-label": ariaLabel,
  children,
}: {
  name: string;
  defaultValue: string;
  className?: string;
  "aria-label": string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLSelectElement>(null);

  return (
    <select
      ref={ref}
      name={name}
      defaultValue={defaultValue}
      className={className}
      aria-label={ariaLabel}
      onChange={() => ref.current?.form?.requestSubmit()}
    >
      {children}
    </select>
  );
}
