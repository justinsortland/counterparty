import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";

// Every export of a "use server" module is an endpoint that anyone can call
// with arguments of their choosing. Who the caller is, and which workspace
// they may touch, must come from the session on the server, never from a
// parameter.

const ROOT = join(__dirname, "../../..");
const TRUSTED = /\b(workspaceId|userId|ownerId|role)\b/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const serverModules = ["app", "lib"]
  .flatMap((dir) => sourceFiles(join(ROOT, dir)))
  .filter((file) => /^\s*["']use server["']/.test(readFileSync(file, "utf8")));

function exportedSignatures(source: string) {
  const signatures: { name: string; params: string }[] = [];
  const pattern = /export\s+(?:default\s+)?(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)/g;
  for (const match of source.matchAll(pattern)) signatures.push({ name: match[1], params: match[2] });
  const arrows = /export\s+const\s+(\w+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/g;
  for (const match of source.matchAll(arrows)) signatures.push({ name: match[1], params: match[2] });
  return signatures;
}

describe("server action modules", () => {
  it("are found", () => {
    expect(serverModules.map((file) => relative(ROOT, file))).toEqual(
      expect.arrayContaining(["lib/actions/review.ts", "lib/actions/submission.ts", "lib/actions/artifact.ts", "lib/actions/template.ts"])
    );
  });

  it("never take the caller's identity, workspace, or role as a parameter", () => {
    const trusting = serverModules.flatMap((file) =>
      exportedSignatures(readFileSync(file, "utf8"))
        .filter(({ params }) => TRUSTED.test(params))
        .map(({ name }) => `${relative(ROOT, file)}: ${name}`)
    );
    expect(trusting).toEqual([]);
  });

  it("don't expose the active-job lookup that requestReview uses", () => {
    const source = readFileSync(join(ROOT, "lib/actions/review.ts"), "utf8");
    expect(exportedSignatures(source).map((s) => s.name)).toEqual(["getReviewJobStatus", "requestReview"]);
  });
});
