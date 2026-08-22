/**
 * Eval harness CLI.
 *
 * Usage:
 *   npm run eval                          run all cases in evals/cases/, 5 repeats each, real API
 *   npm run eval -- --mock                same, but MOCK_REVIEWER=true (no API cost, smoke test only)
 *   npm run eval -- --case adu-basic      run a single case by id
 *   npm run eval -- --repeat 3            override repeats per case (default 5)
 *   npm run eval -- --output evals/tmp    override output directory (default evals/results)
 *
 * No DB writes. Reads case fixtures from evals/cases/*.json, calls the
 * production reviewer pipeline via lib/eval/runner.ts, and writes a JSON +
 * Markdown summary + Markdown failures report to the output directory.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

type CliOptions = {
  caseId?: string;
  repeats: number;
  outputDir: string;
  mock: boolean;
};

function printHelp(): void {
  console.log(`Usage: npm run eval -- [options]

Options:
  --case <id>     Run a single benchmark case by id (default: all cases in evals/cases/)
  --repeat <n>    Repeats per case for the consistency metric (default: 5)
  --output <dir>  Output directory for run artifacts (default: evals/results)
  --mock          Use MOCK_REVIEWER=true instead of calling the live Anthropic API
  --help          Show this help message
`);
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { repeats: 5, outputDir: "evals/results", mock: false };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--case":
        options.caseId = argv[++i];
        break;
      case "--repeat":
      case "--repeats": {
        const raw = argv[++i];
        const val = Number(raw);
        if (!Number.isInteger(val) || val < 1) {
          throw new Error(`--repeat must be a positive integer, got "${raw}"`);
        }
        options.repeats = val;
        break;
      }
      case "--output":
        options.outputDir = argv[++i];
        break;
      case "--mock":
        options.mock = true;
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: "${arg}". Run with --help for usage.`);
    }
  }

  return options;
}

// ---------------------------------------------------------------------------
// Case loading + minimal runtime validation (no zod dependency in this repo —
// hand-rolled checks against the BenchmarkCase shape are sufficient for a
// small, hand-authored fixture set).
// ---------------------------------------------------------------------------

const CASES_DIR = path.resolve(process.cwd(), "evals/cases");

function loadRawCases(): { file: string; data: unknown }[] {
  if (!existsSync(CASES_DIR)) {
    throw new Error(`Cases directory not found: ${CASES_DIR}`);
  }
  const files = readdirSync(CASES_DIR).filter((f) => f.endsWith(".json"));
  if (files.length === 0) {
    throw new Error(`No case files found in ${CASES_DIR}`);
  }
  return files.map((file) => {
    const raw = readFileSync(path.join(CASES_DIR, file), "utf8");
    try {
      return { file, data: JSON.parse(raw) };
    } catch (err) {
      throw new Error(`Failed to parse ${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

const LABEL_STATUSES = new Set(["PROVISIONAL_NOT_HUMAN_REVIEWED", "DERIVED_FROM_PROFILE_RULES", "HUMAN_REVIEWED"]);
const REQUIRED_STRING_FIELDS = ["id", "description", "title", "address", "jurisdiction", "scopeOfWork"] as const;

function assertBenchmarkCaseShape(
  raw: unknown,
  permitTypes: Set<string>,
  projectTypes: Set<string>,
  verdicts: Set<string>,
  source: string
): void {
  if (!raw || typeof raw !== "object") throw new Error(`${source}: case is not an object`);
  const c = raw as Record<string, unknown>;

  for (const field of REQUIRED_STRING_FIELDS) {
    if (typeof c[field] !== "string" || !c[field]) {
      throw new Error(`${source}: missing or invalid "${field}"`);
    }
  }
  if (typeof c.permitType !== "string" || !permitTypes.has(c.permitType)) {
    throw new Error(`${source}: invalid permitType "${String(c.permitType)}"`);
  }
  if (typeof c.projectType !== "string" || !projectTypes.has(c.projectType)) {
    throw new Error(`${source}: invalid projectType "${String(c.projectType)}"`);
  }
  if (c.reviewContext !== null && typeof c.reviewContext !== "string") {
    throw new Error(`${source}: "reviewContext" must be a string or null`);
  }
  if (!Array.isArray(c.artifacts)) {
    throw new Error(`${source}: "artifacts" must be an array`);
  }

  const expected = c.expected as Record<string, unknown> | undefined;
  if (!expected || typeof expected !== "object") {
    throw new Error(`${source}: missing "expected"`);
  }
  if (typeof expected.verdict !== "string" || !verdicts.has(expected.verdict)) {
    throw new Error(`${source}: invalid expected.verdict "${String(expected.verdict)}"`);
  }
  if (typeof expected.verdictLabelStatus !== "string" || !LABEL_STATUSES.has(expected.verdictLabelStatus)) {
    throw new Error(`${source}: invalid expected.verdictLabelStatus "${String(expected.verdictLabelStatus)}"`);
  }
  if (!Array.isArray(expected.missingDocs)) {
    throw new Error(`${source}: "expected.missingDocs" must be an array`);
  }
  for (const doc of expected.missingDocs as unknown[]) {
    const d = doc as Record<string, unknown>;
    if (typeof d.label !== "string" || !d.label) {
      throw new Error(`${source}: expected.missingDocs entry missing "label"`);
    }
    if (typeof d.labelStatus !== "string" || !LABEL_STATUSES.has(d.labelStatus)) {
      throw new Error(`${source}: expected.missingDocs entry has invalid labelStatus "${String(d.labelStatus)}"`);
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  // MOCK_REVIEWER is read once at module-load time inside lib/ai/reviewer.ts,
  // so the env var must be set BEFORE that module (or anything importing it)
  // is loaded — hence the dynamic imports below instead of static ones.
  if (options.mock) {
    process.env.MOCK_REVIEWER = "true";
  }

  const { PermitType, ProjectType, ReviewVerdict } = await import("@prisma/client");
  const permitTypes = new Set<string>(Object.values(PermitType));
  const projectTypes = new Set<string>(Object.values(ProjectType));
  const verdicts = new Set<string>(Object.values(ReviewVerdict));

  const rawCases = loadRawCases();
  for (const { file, data } of rawCases) {
    assertBenchmarkCaseShape(data, permitTypes, projectTypes, verdicts, file);
  }

  const { runBenchmark } = await import("../lib/eval/runner");
  const { toMarkdownSummary, formatFailures } = await import("../lib/eval/format");
  type BenchmarkCase = Awaited<ReturnType<typeof runBenchmark>>["cases"][number];

  const cases = rawCases.map((r) => r.data) as BenchmarkCase[];

  if (options.caseId && !cases.some((c) => c.id === options.caseId)) {
    throw new Error(
      `No case found with id "${options.caseId}". Available: ${cases.map((c) => c.id).join(", ")}`
    );
  }

  console.log(
    `[eval] running ${options.caseId ? `case "${options.caseId}"` : `${cases.length} case(s)`} — repeats=${options.repeats} mock=${options.mock}`
  );

  const run = await runBenchmark(cases, { repeats: options.repeats, caseId: options.caseId });

  const outputDir = path.resolve(process.cwd(), options.outputDir);
  mkdirSync(outputDir, { recursive: true });

  const jsonPath = path.join(outputDir, `${run.metadata.runId}.json`);
  const mdPath = path.join(outputDir, `${run.metadata.runId}.md`);
  const failuresPath = path.join(outputDir, `${run.metadata.runId}.failures.md`);

  writeFileSync(jsonPath, JSON.stringify(run, null, 2));
  writeFileSync(mdPath, toMarkdownSummary(run));
  writeFileSync(failuresPath, formatFailures(run));

  console.log(`[eval] run ${run.metadata.runId} complete`);
  console.log(`[eval] verdict accuracy: ${(run.metrics.overallVerdictAccuracy.accuracy * 100).toFixed(0)}%`);
  console.log(`[eval] production-validation success rate: ${(run.metrics.overallValidationSuccessRate * 100).toFixed(0)}%`);
  console.log(`[eval] missing-doc F1 (micro): ${(run.metrics.overallMissingDocMetrics.f1 * 100).toFixed(0)}%`);
  console.log(
    `[eval] issue-level consistency (mean per-case): ${
      run.metrics.meanIssueLevelConsistencyAgreementRate === null
        ? "N/A (no case had >= 2 valid repeats)"
        : `${(run.metrics.meanIssueLevelConsistencyAgreementRate * 100).toFixed(0)}%`
    }`
  );
  console.log(
    `[eval] verdict pairwise consistency: ${
      run.metrics.overallVerdictPairwiseConsistency.agreementRate === null
        ? "N/A (no case had >= 2 valid repeats)"
        : `${(run.metrics.overallVerdictPairwiseConsistency.agreementRate * 100).toFixed(0)}%`
    }`
  );
  console.log(
    `[eval] missing-doc set consistency: ${
      run.metrics.overallMissingDocSetConsistency.agreementRate === null
        ? "N/A (no case had >= 2 valid repeats)"
        : `${(run.metrics.overallMissingDocSetConsistency.agreementRate * 100).toFixed(0)}%`
    }`
  );
  console.log(
    `[eval] verdict/severity semantic consistency: ${
      run.metrics.overallVerdictSeverityConsistency.consistentRate === null
        ? "N/A (no valid repeats)"
        : `${(run.metrics.overallVerdictSeverityConsistency.consistentRate * 100).toFixed(0)}%`
    }`
  );
  console.log(`[eval] wrote:\n  ${jsonPath}\n  ${mdPath}\n  ${failuresPath}`);
}

main().catch((err) => {
  console.error("[eval] failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
