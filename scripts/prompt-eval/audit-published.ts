/**
 * Scores every published post against the writer prompt's rules.
 * No model calls, no network: `npx tsx scripts/prompt-eval/audit-published.ts`.
 *
 * Published posts went through PostSchema, which clamps an over-long title or
 * description. A clamped description is longer than 150 chars and ends in an
 * ellipsis, so the length rule still catches it. Grounding rules are skipped
 * because the research behind old posts was not kept.
 */
import fs from 'node:fs';
import path from 'node:path';
import { siteConfig } from '@/site.config';
import { checkPost, summarize } from '@/lib/orchestrator/eval/checks';
import { EVAL_DIR, pct, readPublished } from './lib';

const posts = readPublished();
const results = posts.map((p) => checkPost(p.raw, { categories: siteConfig.categories }));
const s = summarize(results);

const lines = [
  `Published posts scored: ${s.n}`,
  `Posts passing every rule: ${s.allRulesPassed} (${pct(s.allRulesPassed, s.n)})`,
  `Mean rule score: ${(100 * s.meanScore).toFixed(1)}%`,
  '',
  'Rule pass rates:',
  ...Object.entries(s.byRule)
    .sort((a, b) => a[1].pass / a[1].total - b[1].pass / b[1].total)
    .map(([id, b]) => `  ${id.padEnd(20)} ${pct(b.pass, b.total).padStart(4)}  (${b.pass}/${b.total})`),
];
console.log(lines.join('\n'));

fs.mkdirSync(EVAL_DIR, { recursive: true });
fs.writeFileSync(
  path.join(EVAL_DIR, 'published-audit.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), ...s }, null, 2) + '\n',
);
