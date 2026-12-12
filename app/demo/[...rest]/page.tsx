import { notFound } from "next/navigation";

// Without this, an unknown /demo path would render the app-wide 404 and drop
// the visitor out of the demo.
export default function DemoCatchAll() {
  notFound();
}
