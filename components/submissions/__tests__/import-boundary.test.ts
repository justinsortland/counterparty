import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Shared views are rendered outside the authenticated app too, so nothing they
// load at runtime may reach the database, auth, storage, AI, or a mutation.
// Type-only imports are erased at compile time and are ignored here.

const ROOT = path.resolve(__dirname, "../../..");
const SHARED_VIEWS = path.join(ROOT, "components/submissions");

const FORBIDDEN_PACKAGES = [/^@prisma\//, /^@supabase\//, /^@anthropic-ai\//, /^next\/headers$/];
const FORBIDDEN_FILES = [
  /^app\//,
  /^lib\/(actions|supabase|jobs|documents)\//,
  /^lib\/(db|workspace|bootstrap)\.ts$/,
  /^lib\/ai\/reviewer\.ts$/,
];

function runtimeImports(file: string): string[] {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.Preserve,
    },
  });
  return ts.preProcessFile(outputText).importedFiles.map((f) => f.fileName);
}

function resolveLocal(specifier: string, from: string): string | null {
  const base = specifier.startsWith("@/")
    ? path.join(ROOT, specifier.slice(2))
    : specifier.startsWith(".")
      ? path.resolve(path.dirname(from), specifier)
      : null;
  if (!base) return null;
  const match = [".ts", ".tsx", "/index.ts", "/index.tsx"].map((ext) => base + ext).find(existsSync);
  if (!match) throw new Error(`Cannot resolve "${specifier}" from ${from}`);
  return match;
}

function findViolations(entries: string[]): string[] {
  const violations: string[] = [];
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const name = path.relative(ROOT, file);
    if (FORBIDDEN_FILES.some((p) => p.test(name))) violations.push(name);
    if (/^\s*["']use server["']/m.test(readFileSync(file, "utf8"))) violations.push(`${name} (use server)`);
    for (const specifier of runtimeImports(file)) {
      const local = resolveLocal(specifier, file);
      if (local) queue.push(local);
      else if (FORBIDDEN_PACKAGES.some((p) => p.test(specifier))) violations.push(`${name} -> ${specifier}`);
    }
  }
  return violations;
}

describe("shared view import boundary", () => {
  it("never reaches data access, auth, or server actions", () => {
    const entries = readdirSync(SHARED_VIEWS)
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => path.join(SHARED_VIEWS, f));
    entries.push(path.join(ROOT, "components/app-shell.tsx"));

    expect(entries.length).toBeGreaterThan(5);
    expect(findViolations(entries)).toEqual([]);
  });

  it("detects violations in the authenticated table", () => {
    const table = path.join(ROOT, "app/(dashboard)/submissions/_components/submissions-table.tsx");
    const violations = findViolations([table]);

    expect(violations).toContain("lib/actions/submission.ts");
    expect(violations).toContain("lib/db.ts -> @prisma/client");
  });
});
