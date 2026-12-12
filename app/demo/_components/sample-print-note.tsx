// The banner is hidden in print, so printed pages carry their own label.
export function SamplePrintNote() {
  return (
    <p className="hidden bg-white pb-6 text-xs text-zinc-600 print:block">
      Sample document from the Counterparty demo. The project is fictional and the review is an
      illustrative example, not permit advice.
    </p>
  );
}
