/**
 * Freezes the eval set: the most recent published posts that cite at least one
 * web article. Only titles and source URLs go in the file (already public on
 * the site); article text is fetched at eval time and shared by both prompts
 * within a run, so a page that changed between runs can't favour one prompt.
 *
 *   npx tsx scripts/prompt-eval/build-cases.ts [--train 20] [--heldout 10]
 *
 * Re-running rewrites cases.json, which changes the benchmark: do it rarely,
 * and never in the same PR as a prompt change.
 */
import fs from 'node:fs';
import path from 'node:path';
import { EVAL_DIR, arg, readPublished, splitFor } from './lib';

const wantTrain = Number(arg('train', '20'));
const wantHeldout = Number(arg('heldout', '10'));

const isVideo = (u: string) => /youtube\.com|youtu\.be/.test(u);

const candidates = readPublished()
  .filter((p) => p.sources.some((s) => s?.url && !isVideo(s.url)))
  .sort((a, b) => b.date.localeCompare(a.date));

const cases: Array<{
  slug: string;
  date: string;
  split: 'train' | 'heldout';
  title: string;
  sources: Array<{ title: string; url: string }>;
}> = [];
let train = 0;
let heldout = 0;
for (const p of candidates) {
  const split = splitFor(p.slug);
  if (split === 'train' && train >= wantTrain) continue;
  if (split === 'heldout' && heldout >= wantHeldout) continue;
  // De-duplicate repeated URLs (the winner is often listed twice).
  const seen = new Set<string>();
  const sources = p.sources.filter((s) => s?.url && !isVideo(s.url) && !seen.has(s.url) && seen.add(s.url));
  cases.push({ slug: p.slug, date: p.date, split, title: p.raw.title, sources });
  if (split === 'train') train++;
  else heldout++;
  if (train >= wantTrain && heldout >= wantHeldout) break;
}

fs.mkdirSync(EVAL_DIR, { recursive: true });
fs.writeFileSync(
  path.join(EVAL_DIR, 'cases.json'),
  JSON.stringify({ note: 'Real published posts. Inputs are rebuilt from their source URLs at eval time.', cases }, null, 2) + '\n',
);
console.log(`Wrote ${cases.length} cases (${train} train, ${heldout} held out).`);
