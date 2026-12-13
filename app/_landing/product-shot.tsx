import { getImageProps } from "next/image";
import type { StaticImageData } from "next/image";
import { cn } from "@/lib/utils";

// Wide screenshots shrink to unreadable text on phones, so each one has a
// narrow capture of the same screen. <picture> downloads only one of the two,
// and the width/height on each reserves its space before it loads.
export function ProductShot({
  wide,
  narrow,
  alt,
  sizes,
  eager = false,
  className,
}: {
  wide: StaticImageData;
  narrow: StaticImageData;
  alt: string;
  sizes: string;
  eager?: boolean;
  className?: string;
}) {
  const { props: narrowProps } = getImageProps({ src: narrow, alt, sizes: "100vw" });
  const { props: wideProps } = getImageProps({
    src: wide,
    alt,
    sizes,
    ...(eager && { loading: "eager", fetchPriority: "high" }),
  });

  return (
    <picture>
      <source
        media="(max-width: 639px)"
        srcSet={narrowProps.srcSet}
        sizes={narrowProps.sizes}
        width={narrowProps.width}
        height={narrowProps.height}
      />
      {/* eslint-disable-next-line jsx-a11y/alt-text -- alt is in wideProps */}
      <img
        {...wideProps}
        className={cn("block h-auto w-full rounded-md border border-zinc-200 bg-white", className)}
      />
    </picture>
  );
}
