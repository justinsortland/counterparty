"use client";
import Link from "next/link";
import { useState, useRef, useEffect } from "react";
import { ArrowLeft, ArrowRight, Maximize2, Pause, Play, X } from "lucide-react";
import { ProductShot } from "./product-shot";
import compareNarrow from "./images/compare-narrow.png";
import compareWide from "./images/compare-wide.png";
import coverageNarrow from "./images/coverage-narrow.png";
import coverageWide from "./images/coverage-wide.png";
import issuesNarrow from "./images/issues-narrow.png";
import issuesWide from "./images/issues-wide.png";
import reportNarrow from "./images/report-narrow.png";
import reportWide from "./images/report-wide.png";

const slides = [
  {
    title: "Compare revisions",
    name: "Maple Street ADU",
    href: "maple-street-adu/compare?from=1&to=2",
    body: "Two issues are resolved, two remain open, and one is new.",
    wide: compareWide,
    narrow: compareNarrow,
    alt: "Counterparty comparing two reviews of a backyard ADU. Revision 1 is marked Likely Reject and revision 2 Conditional, with 2 issues resolved, 2 still open, and 1 new. The critical setback issue is no longer reported: the first site plan showed 3 ft to the rear property line, and the revised plan shows 4 ft 6 in.",
  },
  {
    title: "Prioritize fixes",
    name: "Harbor Lane panel upgrade",
    href: "harbor-panel-upgrade",
    body: "The panel load exceeds the proposed service capacity. See which fix comes first.",
    wide: issuesWide,
    narrow: issuesNarrow,
    alt: "A review of an electrical panel upgrade, marked Likely Reject, with one critical, one major, and one minor issue. Three recommended next steps are listed, most severe first.",
  },
  {
    title: "Check documents",
    name: "Ridgeview new home",
    href: "ridgeview-new-home",
    body: "Two expected documents are present. Four still need attention.",
    wide: coverageWide,
    narrow: coverageNarrow,
    alt: "The expected documents for a new home. The architectural plan set and grading plan are checked off, and four other documents are not.",
  },
  {
    title: "Share the report",
    name: "Ridgeview review report",
    href: "ridgeview-new-home/report",
    body: "Open the printable review with findings, missing documents and next steps for your team.",
    wide: reportWide,
    narrow: reportNarrow,
    alt: "A printable permit review report for a new home, with a summary followed by issues grouped by severity.",
  },
];

const control =
  "inline-flex size-9 items-center justify-center rounded-full border border-slate-200 hover:bg-blue-50 hover:text-primary pointer-coarse:size-11";

export function ProductTour() {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [visible, setVisible] = useState(false);
  const [hover, setHover] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const touchStart = useRef<number | null>(null);
  const slide = slides[index];
  const href = "/demo/submissions/" + slide.href;
  const running = playing && visible && !hover && !expanded;

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotion = () => setPlaying(!preference.matches);
    syncMotion();
    preference.addEventListener("change", syncMotion);
    let inView = false;
    const syncVisibility = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(
      ([entry]) => {
        inView = entry.intersectionRatio >= 0.45;
        syncVisibility();
      },
      { threshold: [0, 0.45] },
    );
    observer.observe(root.current!);
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      observer.disconnect();
      preference.removeEventListener("change", syncMotion);
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setIndex((i) => (i + 1) % slides.length), 7000);
    return () => clearTimeout(timer);
  }, [running, index]);

  function choose(i: number) {
    setPlaying(false);
    setIndex((i + slides.length) % slides.length);
  }

  return (
    <>
      <div
        ref={root}
        role="region"
        aria-roledescription="carousel"
        aria-label="Sample permit reviews"
        className="grid overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:grid-cols-[34%_66%]"
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") setHover(true);
        }}
        onPointerLeave={() => setHover(false)}
        onFocus={(e) => {
          if (e.target.matches(":focus-visible")) setPlaying(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            choose(index + (e.key === "ArrowRight" ? 1 : -1));
          }
        }}
      >
        <div className="flex min-w-0 flex-col justify-center p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-widest text-primary">
              Inside Counterparty
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                aria-label={playing ? "Pause tour" : "Play tour"}
                className={control}
                onClick={() => {
                  setPlaying(!playing);
                  setHover(false);
                }}
              >
                {playing ? <Pause size={15} /> : <Play size={15} />}
              </button>
              <button
                type="button"
                aria-label="Previous screenshot"
                className={control}
                onClick={() => choose(index - 1)}
              >
                <ArrowLeft size={16} />
              </button>
              <button
                type="button"
                aria-label="Next screenshot"
                className={control}
                onClick={() => choose(index + 1)}
              >
                <ArrowRight size={16} />
              </button>
            </div>
          </div>
          <div className="my-4 grid grid-cols-2 gap-1.5 lg:block">
            {slides.map((item, i) => (
              <button
                key={item.href}
                type="button"
                aria-pressed={i === index}
                onClick={() => choose(i)}
                className="relative min-h-11 w-full rounded-md border border-slate-200 px-1 text-[13px] font-medium text-slate-600 hover:text-primary aria-pressed:bg-blue-50 aria-pressed:text-primary sm:text-base lg:rounded-none lg:border-0 lg:border-b lg:py-4 lg:pl-8 lg:text-left lg:text-[17px] lg:aria-pressed:bg-white"
              >
                <span aria-hidden="true" className="absolute left-0 top-5 hidden font-mono text-xs lg:block">
                  0{i + 1}
                </span>
                {item.title}
                {i === index && (
                  <span
                    aria-hidden="true"
                    className="mt-1.5 hidden min-h-16 text-sm font-normal text-slate-600 lg:block"
                  >
                    {item.body}
                  </span>
                )}
                {i === index && running && <span aria-hidden="true" className="cp-tour-progress" />}
              </button>
            ))}
          </div>
          <div aria-live={running ? "off" : "polite"} aria-atomic="true">
            <p className="mb-3 min-h-14 text-sm text-slate-600 lg:sr-only">{slide.body}</p>
            <Link
              className="tap-target text-sm font-semibold text-primary hover:underline"
              prefetch={false}
              href={href}
            >
              Open {slide.name} →
            </Link>
          </div>
        </div>
        <div className={`cp-tour-paper grid min-w-0 place-items-center p-4 lg:min-h-[476px] lg:p-8`}>
          {slides.map((item, i) => (
            <button
              type="button"
              key={item.href}
              hidden={index !== i}
              className="cp-tour-shot"
              aria-label={`Enlarge ${item.name}`}
              onTouchStart={(e) => {
                touchStart.current = e.touches[0].clientX;
              }}
              onTouchEnd={(e) => {
                if (touchStart.current === null) return;
                const delta = e.changedTouches[0].clientX - touchStart.current;
                touchStart.current = null;
                if (Math.abs(delta) > 48) choose(index + (delta < 0 ? 1 : -1));
              }}
              onClick={() => {
                setPlaying(false);
                setExpanded(true);
                dialog.current?.showModal();
              }}
            >
              <span className="flex items-center justify-between border-b border-slate-200 px-4 py-3 text-xs font-medium text-slate-600">
                {item.name}
                <Maximize2 size={15} />
              </span>
              <span className="block h-[280px] overflow-hidden sm:h-[350px]">
                <ProductShot
                  wide={item.wide}
                  narrow={item.narrow}
                  alt={item.alt}
                  sizes="(min-width: 1024px) 650px, 100vw"
                  className="rounded-none border-0"
                />
              </span>
            </button>
          ))}
        </div>
      </div>
      <dialog
        ref={dialog}
        aria-label="Full screenshot"
        className="m-auto max-h-[92dvh] w-[94vw] max-w-5xl rounded-xl bg-white backdrop:bg-slate-950/70"
        onClose={() => setExpanded(false)}
      >
        {expanded && (
          <>
            <div className="sticky top-0 flex items-center justify-between border-b bg-white px-4 py-2">
              <Link prefetch={false} href={href} className="text-sm font-semibold text-primary hover:underline">
                Open {slide.name} →
              </Link>
              <button
                type="button"
                aria-label="Close screenshot"
                className={control}
                onClick={() => dialog.current?.close()}
              >
                <X size={18} />
              </button>
            </div>
            <ProductShot
              wide={slide.wide}
              narrow={slide.narrow}
              alt={slide.alt}
              sizes="(min-width: 1088px) 1024px, 94vw"
              className="border-0"
            />
          </>
        )}
      </dialog>
    </>
  );
}
