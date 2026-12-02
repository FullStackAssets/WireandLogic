/**
 * Correction log: every published post that a person changed after the bot
 * first committed it becomes one row of (input, model draft, human final, diff).
 * These rows are the raw material for the next prompt fix, and later for any
 * fine-tune.
 *
 *   npx tsx scripts/prompt-eval/harvest-corrections.ts
 *
 * Needs full git history (in Actions: fetch-depth 0). Only the title,
 * description and body are compared, so automated hero-image swaps don't count
 * as corrections. Commits by the pipeline's own bot account are not treated as
 * human edits. Rewrites eval/prompt-eval/corrections.jsonl each time.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import matter from 'gray-matter';
import { EVAL_DIR, POSTS_DIR, ROOT } from './lib';

const BOT = /bot|github-actions/i;

function git(args: string[]): string {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function fields(src: string) {
  const { data, content } = matter(src);
  return { title: String(data.title ?? ''), description: String(data.description ?? ''), body: content.trim() };
}

function lineDiff(a: string, b: string): string {
  // Small, dependency-free line diff: lines removed (-) and added (+).
  const A = a.split('\n');
  const B = b.split('\n');
  const setB = new Set(B);
  const setA = new Set(A);
  return [...A.filter((l) => !setB.has(l)).map((l) => `- ${l}`), ...B.filter((l) => !setA.has(l)).map((l) => `+ ${l}`)].join('\n');
}

if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
  console.error('This clone is shallow; run `git fetch --unshallow` (or checkout with fetch-depth: 0) first.');
  process.exit(2);
}

const rows: string[] = [];
for (const f of fs.readdirSync(POSTS_DIR).filter((x) => x.endsWith('.mdx'))) {
  const rel = path.posix.join('content', 'posts', f);
  const log = git(['log', '--follow', '--format=%H%x09%an', '--', rel]).trim().split('\n').filter(Boolean);
  if (log.length < 2) continue;
  const commits = log.map((l) => {
    const [sha, author] = l.split('\t');
    return { sha, author };
  });
  const first = commits[commits.length - 1];
  const humanEdits = commits.slice(0, -1).filter((c) => !BOT.test(c.author));
  if (humanEdits.length === 0) continue;

  let draftSrc: string;
  try {
    draftSrc = git(['show', `${first.sha}:${rel}`]);
  } catch {
    continue; // renamed before its first commit; skip rather than guess
  }
  const draft = fields(draftSrc);
  const final = fields(fs.readFileSync(path.join(POSTS_DIR, f), 'utf8'));
  if (draft.title === final.title && draft.description === final.description && draft.body === final.body) continue;

  const sources = (matter(draftSrc).data.sources ?? []) as Array<{ title: string; url: string }>;
  rows.push(
    JSON.stringify({
      slug: f.replace(/\.mdx$/, ''),
      input: { sources },
      draft,
      final,
      diff: {
        title: draft.title === final.title ? null : { from: draft.title, to: final.title },
        description: draft.description === final.description ? null : { from: draft.description, to: final.description },
        body: draft.body === final.body ? null : lineDiff(draft.body, final.body),
      },
      draftCommit: first.sha,
      editors: [...new Set(humanEdits.map((c) => c.author))],
    }),
  );
}

fs.mkdirSync(EVAL_DIR, { recursive: true });
fs.writeFileSync(path.join(EVAL_DIR, 'corrections.jsonl'), rows.join('\n') + (rows.length ? '\n' : ''));
console.log(`Wrote ${rows.length} correction row(s) to eval/prompt-eval/corrections.jsonl`);
