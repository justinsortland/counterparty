"use client";

import Link from "next/link";
import { useState } from "react";

export function PlanChange() {
  const [revised, setRevised] = useState(false);
  const distance = revised ? "4 ft 6 in" : "3 ft";
  // The rear property line is at y=42 with 20 drawing units per foot.
  const y = 42 + 20 * (revised ? 4.5 : 3);
  const mid = (42 + y) / 2;
  const color = revised ? "#08714c" : "#b12c16";
  return (
    <>
      <section
        aria-labelledby="plan-title"
        className="grid items-center overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:grid-cols-[40%_60%]"
      >
        <div className="contents lg:block lg:p-8">
          <div className="px-5 pt-5 lg:p-0">
            <p className="text-xs font-semibold uppercase tracking-widest text-primary">
              Maple Street · Backyard ADU
            </p>
            <h2
              id="plan-title"
              className="mt-3 text-[1.7rem] font-semibold tracking-tight leading-tight text-[#121b32] lg:text-[2.125rem]"
            >
              The setback was one foot short.
            </h2>
            <p className="mt-3 mb-5 text-[15px] text-slate-600">
              The project notes call for a 4 ft rear setback. Switch revisions to see how moving the ADU clears the
              conflict.
            </p>
          </div>
          <div className="order-last p-5 lg:p-0">
            <div role="group" aria-label="Site plan revision" className="flex gap-1 rounded-lg bg-slate-100 p-1">
              {[false, true].map((second, i) => (
                <button
                  key={i}
                  type="button"
                  aria-pressed={revised === second}
                  onClick={() => setRevised(second)}
                  className="min-h-11 flex-1 rounded-md text-sm font-semibold hover:text-primary aria-pressed:bg-white aria-pressed:text-primary aria-pressed:shadow-sm"
                >
                  Revision {i + 1}
                </button>
              ))}
            </div>
            <p
              aria-live="polite"
              aria-atomic="true"
              className="mt-3 mb-4 min-h-11 text-sm font-semibold"
              style={{ color }}
            >
              {revised
                ? "4 ft 6 in is 6 in above the stated minimum. Other review items remain open."
                : "3 ft is 1 ft short of the stated minimum. The reviewer flags the conflict."}
            </p>
            <Link
              href="/demo/submissions/maple-street-adu/compare?from=1&to=2"
              prefetch={false}
              className="tap-target text-sm font-semibold text-primary hover:underline"
            >
              Compare the full reviews →
            </Link>
          </div>
        </div>
        <div className={`cp-tour-paper grid h-full place-items-center p-2 lg:p-6`}>
          <svg viewBox="0 0 540 370" aria-hidden="true" className="w-full max-w-[580px] max-lg:max-h-[260px]">
            <defs>
              <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <path d="M0 0v6" stroke="#9cb2ea" strokeWidth="2" />
              </pattern>
              <g id="tree" fill="#e2ecfe" stroke="#7e9ad7">
                <circle r="21" />
                <circle r="16" fill="none" strokeDasharray="2 3" />
                <path d="M0 -4v8M-4 0h8" />
              </g>
            </defs>
            <path fill="url(#hatch)" fillOpacity=".34" d="M40 42H500v80H40Z" />
            <g fill="#38537d" fontSize="12" fontWeight="560">
              <text x="42" y="29">
                Rear property line
              </text>
              <text x="498" textAnchor="end" y="29">
                A1.0 / SITE PLAN
              </text>
            </g>
            <path stroke="#344e78" strokeWidth="2" d="M30 42H510" />
            <path stroke="#8195bb" strokeDasharray="9 4" d="M40 34V345M500 34V345" />
            <path stroke="#214bc9" strokeWidth="1.6" strokeDasharray="6 4" d="M40 122H500" />
            <text x="51" y="114" fontSize="12" fill="#214bc9">
              4 ft min.
            </text>
            <use href="#tree" x="451" y="225" />
            <use href="#tree" x="439" y="279" />
            <use href="#tree" x="79" y="307" />
            <g
              className="motion-safe:transition-transform motion-safe:duration-500"
              style={{ transform: `translateY(${y}px)` }}
              fill="white"
              stroke="#244edb"
              strokeWidth="3"
            >
              <path fill="#fff" strokeWidth="5" d="M151 0H393V178H282V202H151Z" />
              <path fill="#e9f0ff" strokeWidth="1" d="M156 5H256V87H156Z" />
              <path
                d="M259 0V58M259 89H151M259 128V177M259 152H151M315 0V56H290M315 56V85M315 114V178M315 56H393"
                fill="none"
              />
              <g strokeWidth="1.4" fill="none">
                <path d="M259 58h-31a31 31 0 0 0 31 31M315 85h29a29 29 0 0 1-29 29M259 128h-29a29 29 0 0 1 29-29M259 177h22a22 22 0 0 1-22 22" />
                <rect x="164" y="15" width="52" height="58" rx="2" />
                <path d="M177 15V73M347 9h37v39h-37zM325 67h52v11h-52zm0 0v-6M162 161h50v32h-50z" />
              </g>
              <path stroke="white" strokeWidth="6" d="M179 0h41m125 0h32m16 98v43m-139 61h25m-97 0h35" />
              <path strokeWidth="1.2" d="M179 0h41m125 0h32m16 98v43m-211 61h35" />
            </g>
            <g fill={color}>
              <path
                stroke={color}
                d={`M124 36V${y + 6}M118 48l12 -12M118 ${y + 6}l12 -12M116 ${y}H151`}
                strokeWidth="1.6"
                fill="none"
              />
              <rect y={mid - 14} width="86" height="28" rx="5" x="80" />
              <text y={mid + 5} textAnchor="middle" x="123" fontSize="15" fontWeight="650" fill="white">
                {distance}
              </text>
            </g>
            <text x="270" y="359" fontSize="11" letterSpacing="1.5" textAnchor="middle" fill="#405a80">
              ILLUSTRATIVE PLAN
            </text>
          </svg>
        </div>
      </section>
      <p className="mt-3 text-center text-xs text-slate-600">
        Fictional project · The 4 ft minimum comes from this sample plan.
      </p>
    </>
  );
}
