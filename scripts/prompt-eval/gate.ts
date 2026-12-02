/**
 * Eval gate: decides whether the candidate prompt may replace the production
 * prompt, using a held-out results file from run.ts.
 *
 *   npx tsx scripts/prompt-eval/gate.ts [results-file]   (default: newest held-out file)
 *
 * The candidate passes only if, on the held-out cases both arms completed:
 *   1. its mean rule score is at least the baseline's,
 *   2. no single rule's pass count drops by more than one case,
 *   3. it fails no more generations than the baseline, and
 *   4. at least 6 paired cases were scored (fewer proves nothing).
 * Exit code 0 = pass, 1 = fail. Promoting a passing candidate is still a
 * human step: copy it into SYSTEM_PROMPT in generate.ts and merge by hand.
 */
import fs from 'node:fs';
import path from 'node:path';
import { EVAL_DIR } from './lib';

const MIN_PAIRS = 6;

interface Row {
  slug: string;
  split: string;
  arm: 'baseline' | 'candidate';
  ok: boolean;
  check?: { score: number; rules: Array<{ id: string; pass: boolean }> };
}

const dir = path.join(EVAL_DIR, 'results');
const file =
  process.argv[2] ??
  path.join(
    dir,
    fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('-heldout.json'))
      .sort()
      .at(-1) ?? '',
  );
const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { split: string; rows: Row[] };
if (data.split !== 'heldout') {
  console.error(`Gate decisions use held-out results only; ${path.basename(file)} is "${data.split}".`);
  process.exit(1);
}

const bySlug = new Map<string, Partial<Record<'baseline' | 'candidate', Row>>>();
for (const r of data.rows) bySlug.set(r.slug, { ...(bySlug.get(r.slug) ?? {}), [r.arm]: r });

const pairs = [...bySlug.values()].filter((p) => p.baseline?.ok && p.candidate?.ok) as Array<
  Record<'baseline' | 'candidate', Row>
>;
const failed = {
  baseline: data.rows.filter((r) => r.arm === 'baseline' && !r.ok).length,
  candidate: data.rows.filter((r) => r.arm === 'candidate' && !r.ok).length,
};

const mean = (arm: 'baseline' | 'candidate') =>
  pairs.reduce((a, p) => a + p[arm].check!.score, 0) / Math.max(1, pairs.length);
const rulePasses = (arm: 'baseline' | 'candidate') => {
  const m: Record<string, number> = {};
  for (const p of pairs) for (const r of p[arm].check!.rules) m[r.id] = (m[r.id] ?? 0) + (r.pass ? 1 : 0);
  return m;
};

const base = rulePasses('baseline');
const cand = rulePasses('candidate');
const reasons: string[] = [];
if (pairs.length < MIN_PAIRS) reasons.push(`only ${pairs.length} paired cases (need ${MIN_PAIRS})`);
if (mean('candidate') < mean('baseline')) reasons.push('mean score went down');
for (const id of Object.keys(base)) {
  if ((cand[id] ?? 0) < base[id] - 1) reasons.push(`${id} dropped from ${base[id]} to ${cand[id] ?? 0}`);
}
if (failed.candidate > failed.baseline) reasons.push(`more failed generations (${failed.candidate} vs ${failed.baseline})`);

console.log(`Held-out paired cases: ${pairs.length}`);
console.log(`Mean rule score: baseline ${(100 * mean('baseline')).toFixed(1)}%, candidate ${(100 * mean('candidate')).toFixed(1)}%`);
console.log('Per-rule passes (baseline -> candidate):');
for (const id of Object.keys(base).sort()) console.log(`  ${id.padEnd(20)} ${base[id]} -> ${cand[id] ?? 0}`);
console.log(reasons.length ? `\nGATE: FAIL\n- ${reasons.join('\n- ')}` : '\nGATE: PASS');
process.exit(reasons.length ? 1 : 0);
