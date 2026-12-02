/**
 * Runs the writer on the eval set with the production prompt and/or the
 * candidate prompt and scores every output with the deterministic checks.
 *
 *   npx tsx scripts/prompt-eval/run.ts --split heldout --arms baseline,candidate
 *
 * Flags:
 *   --split   train | heldout | all          (default heldout)
 *   --arms    baseline,candidate             (default both)
 *   --limit   max cases                      (default all in the split)
 *   --pace    seconds between model calls    (default 65, for Groq's free-tier
 *             8K tokens/minute cap on the primary model)
 *   --key-env env var holding the Groq key   (default GROQ_EVAL_API_KEY, then GROQ_API_KEY)
 *
 * Both arms see the same inputs: each case's source pages are fetched once per
 * run and shared, so the comparison is paired. Writes
 * eval/prompt-eval/results/<timestamp>-<split>.json.
 *
 * Cost: free-tier Groq. One call is roughly 4K input + 2-3.5K output tokens,
 * so a 10-case held-out run with both arms is about 20 calls and 130-150K
 * tokens, under the free tier's 200K tokens/day for the primary model. Don't
 * run it on the same key and day as a busy production schedule.
 */
import fs from 'node:fs';
import path from 'node:path';
import { siteConfig } from '@/site.config';
import { buildUserPrompt, generate, SYSTEM_PROMPT } from '@/lib/orchestrator/generate';
import { scrapeArticle } from '@/lib/orchestrator/research';
import type { ResearchBundle } from '@/lib/orchestrator/types';
import { checkPost, summarize, type CheckResult } from '@/lib/orchestrator/eval/checks';
import { CANDIDATE_LABEL, CANDIDATE_PROMPT } from './candidate-prompt';
import { EVAL_DIR, arg, pct, sleep } from './lib';

type Arm = 'baseline' | 'candidate';
interface Case {
  slug: string;
  date: string;
  split: 'train' | 'heldout';
  title: string;
  sources: Array<{ title: string; url: string }>;
}

const split = arg('split', 'heldout') as 'train' | 'heldout' | 'all';
const arms = (arg('arms', 'baseline,candidate') ?? '').split(',').filter(Boolean) as Arm[];
const limit = Number(arg('limit', '0')) || Infinity;
const paceMs = Number(arg('pace', '65')) * 1000;
const keyEnv = arg('key-env') ?? (process.env.GROQ_EVAL_API_KEY ? 'GROQ_EVAL_API_KEY' : 'GROQ_API_KEY');

if (!process.env[keyEnv]) {
  console.error(`${keyEnv} is not set. Add a Groq key as the GROQ_EVAL_API_KEY Actions secret (or export it locally).`);
  process.exit(2);
}

const prompts: Record<Arm, string> = { baseline: SYSTEM_PROMPT, candidate: CANDIDATE_PROMPT };

async function buildBundle(c: Case): Promise<ResearchBundle | null> {
  const articles: ResearchBundle['articles'] = [];
  for (const s of c.sources.slice(0, 4)) {
    const a = await scrapeArticle(s.url).catch(() => null);
    if (a && a.content.trim().length > 200) articles.push({ url: s.url, title: a.title || s.title, content: a.content });
  }
  if (articles.length === 0) return null;
  const first = c.sources[0];
  return {
    winner: {
      id: c.slug,
      // The original feed isn't recorded on published posts; 'rss' is a neutral stand-in.
      source: 'rss',
      title: first.title || c.title,
      url: first.url,
      publishedAt: c.date,
      score: 0,
      breakdown: { popularity: 0, engagement: 0, recency: 0 },
    },
    articles,
    // Production adds YouTube transcripts and related headlines; the eval
    // leaves them out so every run sees the same kind of input.
    transcripts: [],
    related: [],
  };
}

interface Row {
  slug: string;
  split: string;
  arm: Arm;
  ok: boolean;
  error?: string;
  /** Every rejected attempt, in order (rate limits, truncated JSON, schema misses). */
  attemptErrors?: Array<{ attempt: number; model: string; error: string }>;
  attempts?: number;
  model?: string;
  check?: CheckResult;
  raw?: unknown;
}

async function main() {
  const all: Case[] = JSON.parse(fs.readFileSync(path.join(EVAL_DIR, 'cases.json'), 'utf8')).cases;
  const cases = all.filter((c) => split === 'all' || c.split === split).slice(0, limit);
  console.log(`Running ${cases.length} ${split} case(s), arms: ${arms.join(', ')}, key: ${keyEnv}`);

  const rows: Row[] = [];
  const skipped: string[] = [];
  let calls = 0;
  for (const c of cases) {
    const bundle = await buildBundle(c);
    if (!bundle) {
      skipped.push(c.slug);
      console.log(`- ${c.slug}: no source page could be read, skipped for both arms`);
      continue;
    }
    // Ground against exactly what the model is shown (excerpts are truncated
    // in the prompt), not the full scraped text.
    const research = buildUserPrompt(bundle);
    for (const arm of arms) {
      if (calls++ > 0) await sleep(paceMs);
      let accepted: { raw: unknown; attempts: number; model: string } | undefined;
      const attemptErrors: Array<{ attempt: number; model: string; error: string }> = [];
      try {
        await generate(bundle, {
          systemPrompt: prompts[arm],
          apiKeyEnv: keyEnv,
          onAccepted: (info) => (accepted = info),
          onAttemptError: (info) => attemptErrors.push({ ...info, error: info.error.slice(0, 300) }),
        });
        const check = checkPost(accepted!.raw, { categories: siteConfig.categories, research });
        rows.push({ slug: c.slug, split: c.split, arm, ok: true, attempts: accepted!.attempts, model: accepted!.model, check, raw: accepted!.raw, attemptErrors });
        console.log(`- ${c.slug} [${arm}] score ${(100 * check.score).toFixed(0)}%, attempts ${accepted!.attempts}`);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        rows.push({ slug: c.slug, split: c.split, arm, ok: false, error: error.slice(0, 300), attemptErrors });
        console.log(`- ${c.slug} [${arm}] FAILED after ${attemptErrors.length} attempt(s):`);
        for (const e of attemptErrors) console.log(`    #${e.attempt} ${e.model}: ${e.error.slice(0, 160)}`);
      }
    }
  }

  const summary: Record<string, unknown> = {};
  for (const arm of arms) {
    const armRows = rows.filter((r) => r.arm === arm);
    const ok = armRows.filter((r) => r.ok);
    summary[arm] = {
      ...summarize(ok.map((r) => r.check!)),
      failedGenerations: armRows.length - ok.length,
      meanAttempts: ok.length ? ok.reduce((a, r) => a + (r.attempts ?? 1), 0) / ok.length : 0,
    };
  }

  const out = {
    ranAt: new Date().toISOString(),
    split,
    candidate: CANDIDATE_LABEL,
    model: siteConfig.llm.model,
    skipped,
    summary,
    rows,
  };
  const dir = path.join(EVAL_DIR, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${out.ranAt.replace(/[:.]/g, '-')}-${split}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  console.log(`\nWrote ${path.relative(process.cwd(), file)}`);
  for (const arm of arms) {
    const s = summary[arm] as ReturnType<typeof summarize> & { failedGenerations: number };
    console.log(`${arm}: mean ${(100 * s.meanScore).toFixed(1)}%, all rules passed ${s.allRulesPassed}/${s.n} (${pct(s.allRulesPassed, s.n)}), failed generations ${s.failedGenerations}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
