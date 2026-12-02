/**
 * Deterministic checks for the writer prompt's own rules.
 *
 * Every rule here is stated in SYSTEM_PROMPT (generate.ts). The checks score
 * the model's RAW output, before PostSchema heals it, so a description the
 * schema would silently clamp still counts as a miss. No model is involved:
 * the same post always gets the same score.
 */

export type RuleId =
  | 'shape'
  | 'title_length'
  | 'description_length'
  | 'slug_format'
  | 'category_allowed'
  | 'tag_count'
  | 'section_order'
  | 'pros_cons_three'
  | 'faq_three'
  | 'tags_balanced'
  | 'no_filler'
  | 'no_emoji'
  | 'no_raw_html'
  | 'numbers_grounded'
  | 'quotes_grounded';

export interface RuleResult {
  id: RuleId;
  pass: boolean;
  detail?: string;
}

export interface CheckResult {
  /** Passed rules / applicable rules, 0-1. */
  score: number;
  passed: number;
  applicable: number;
  rules: RuleResult[];
}

export interface CheckOptions {
  /** Allowed categories (siteConfig.categories). */
  categories: readonly string[];
  /**
   * Research text the post was written from. When given, the grounding rules
   * (numbers, quotes) apply; when absent (e.g. auditing published posts whose
   * research was not kept) they are skipped, not passed.
   */
  research?: string;
}

const FILLER = [/in today'?s fast[- ]paced world/i, /\bin conclusion\b/i];
// Pictographic emoji, dingbats and symbol ranges. Plain punctuation is fine.
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
const ALLOWED_TAGS = new Set(['Callout', 'ProsCons', 'Pros', 'Cons', 'FAQ', 'Question', 'li']);
const BALANCED = ['Callout', 'ProsCons', 'Pros', 'Cons', 'FAQ', 'Question'];

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function count(re: RegExp, s: string): number {
  return (s.match(re) ?? []).length;
}

/** Normalizes text for substring grounding checks. */
function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/\s+/g, ' ');
}

/** Every numeric token in a text, normalized like claimNumbers (no thousands separators, no $ or %). */
export function numberTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.replace(/(\d),(\d)/g, '$1$2').matchAll(/\d+(?:\.\d+)?/g)) {
    out.add(m[0]);
    // "4.50" and "4.5" are the same value.
    if (m[0].includes('.')) out.add(String(Number(m[0])));
  }
  return out;
}

/**
 * Numbers a reader would take as a specific claim: anything with a decimal,
 * percent, currency sign or thousands, and any whole number above 10.
 * Small counts ("3 reasons") are left out because the structure itself asks
 * for three of things.
 */
export function claimNumbers(body: string): string[] {
  const text = body
    // Skip the component markup itself (e.g. type="takeaway").
    .replace(/<[^>]+>/g, ' ')
    .replace(/(\d),(\d)/g, '$1$2');
  const out = new Set<string>();
  for (const m of text.matchAll(/\$?\d+(?:\.\d+)?%?/g)) {
    const raw = m[0];
    const digits = raw.replace(/[$%]/g, '');
    const n = Number(digits);
    if (!Number.isFinite(n)) continue;
    if (!raw.includes('.') && !raw.includes('%') && !raw.includes('$') && n <= 10) continue;
    out.add(digits);
  }
  return [...out];
}

/** Direct quotes of six or more words. */
export function longQuotes(body: string): string[] {
  // Component markup is not prose: an FAQ's q="..." attribute is not a quote.
  const text = body.replace(/<[^>]+>/g, ' ').replace(/[“”]/g, '"');
  const out: string[] = [];
  for (const m of text.matchAll(/"([^"\n]{10,400})"/g)) {
    const q = m[1].trim();
    if (q.split(/\s+/).length >= 6) out.push(q);
  }
  return out;
}

/** Positions of the required blocks, in prompt order. */
function sectionOrder(body: string): { ok: boolean; detail?: string } {
  const takeaway = body.search(/<Callout\s+type="takeaway"/);
  const what = body.indexOf('## What happened');
  const why = body.indexOf('## Why it matters');
  const pc = body.indexOf('<ProsCons');
  const how = body.indexOf('## How to think about it');
  const faq = body.indexOf('## FAQ');
  const steps: Array<[string, number]> = [
    ['takeaway callout', takeaway],
    ['## What happened', what],
    ['## Why it matters', why],
    ['<ProsCons>', pc],
    ['## How to think about it', how],
    ['## FAQ', faq],
  ];
  const missing = steps.filter(([, i]) => i < 0).map(([n]) => n);
  if (missing.length) return { ok: false, detail: `missing: ${missing.join(', ')}` };
  for (let i = 1; i < steps.length; i++) {
    if (steps[i][1] < steps[i - 1][1]) {
      return { ok: false, detail: `${steps[i][0]} comes before ${steps[i - 1][0]}` };
    }
  }
  // The opening paragraph has no heading before the takeaway.
  if (/^#{1,6}\s/m.test(body.slice(0, takeaway))) {
    return { ok: false, detail: 'heading before the opening paragraph' };
  }
  if (body.slice(0, takeaway).trim().length === 0) {
    return { ok: false, detail: 'no opening paragraph before the takeaway' };
  }
  return { ok: true };
}

export function checkPost(raw: unknown, opts: CheckOptions): CheckResult {
  const rules: RuleResult[] = [];
  const add = (id: RuleId, pass: boolean, detail?: string) =>
    rules.push(detail === undefined ? { id, pass } : { id, pass, detail });

  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const title = str(o.title);
  const description = str(o.description);
  const slug = str(o.slug);
  const category = str(o.category);
  const tags = Array.isArray(o.tags) && o.tags.every((t) => typeof t === 'string') ? (o.tags as string[]) : null;
  const body = str(o.body);

  const shapeOk = !!(title && description && slug && category && tags && body);
  add('shape', shapeOk, shapeOk ? undefined : 'a required field is missing or the wrong type');

  if (title !== null) {
    const n = title.trim().length;
    add('title_length', n >= 60 && n <= 100, `${n} chars (rule: 60-100)`);
  }
  if (description !== null) {
    const n = description.trim().length;
    add('description_length', n >= 1 && n <= 150, `${n} chars (rule: at most 150)`);
  }
  if (slug !== null) {
    add('slug_format', /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) && slug.length <= 60, slug);
  }
  if (category !== null) {
    add('category_allowed', opts.categories.includes(category.trim().toLowerCase()), category);
  }
  if (tags !== null) {
    const lower = tags.every((t) => t === t.toLowerCase());
    add('tag_count', tags.length >= 2 && tags.length <= 6 && lower, `${tags.length} tags${lower ? '' : ', not all lowercase'}`);
  }

  if (body !== null) {
    const order = sectionOrder(body);
    add('section_order', order.ok, order.detail);

    const pros = body.match(/<Pros>([\s\S]*?)<\/Pros>/);
    const cons = body.match(/<Cons>([\s\S]*?)<\/Cons>/);
    const np = pros ? count(/<li>/g, pros[1]) : 0;
    const nc = cons ? count(/<li>/g, cons[1]) : 0;
    add('pros_cons_three', np === 3 && nc === 3, `${np} pros, ${nc} cons (rule: exactly 3 each)`);

    const nq = count(/<Question\b/g, body);
    add('faq_three', nq === 3, `${nq} questions (rule: exactly 3)`);

    const unbalanced = BALANCED.filter(
      (t) => count(new RegExp(`<${t}(?=[\\s>])`, 'g'), body) !== count(new RegExp(`</${t}>`, 'g'), body),
    );
    add('tags_balanced', unbalanced.length === 0, unbalanced.length ? `unbalanced: ${unbalanced.join(', ')}` : undefined);

    const filler = FILLER.find((re) => re.test(body));
    add('no_filler', !filler, filler ? `matched ${filler}` : undefined);

    add('no_emoji', !EMOJI.test(`${title ?? ''} ${body}`));

    const stray = [...body.matchAll(/<\/?([A-Za-z][A-Za-z0-9]*)\b/g)]
      .map((m) => m[1])
      .filter((t) => !ALLOWED_TAGS.has(t));
    add('no_raw_html', stray.length === 0, stray.length ? `stray tags: ${[...new Set(stray)].join(', ')}` : undefined);

    if (opts.research !== undefined) {
      const research = norm(opts.research);
      // Compare whole numeric tokens: "42" is not grounded by "142" or "2042".
      const researchNums = numberTokens(opts.research);
      const missingNums = claimNumbers(body).filter((n) => !researchNums.has(n) && !researchNums.has(String(Number(n))));
      add(
        'numbers_grounded',
        missingNums.length === 0,
        missingNums.length ? `not in research: ${missingNums.slice(0, 5).join(', ')}` : undefined,
      );
      const missingQuotes = longQuotes(body).filter((q) => !research.includes(norm(q)));
      add(
        'quotes_grounded',
        missingQuotes.length === 0,
        missingQuotes.length ? `${missingQuotes.length} quote(s) not found in research` : undefined,
      );
    }
  }

  // A missing field fails every rule that needed it.
  const expected: RuleId[] = [
    'title_length',
    'description_length',
    'slug_format',
    'category_allowed',
    'tag_count',
    'section_order',
    'pros_cons_three',
    'faq_three',
    'tags_balanced',
    'no_filler',
    'no_emoji',
    'no_raw_html',
  ];
  if (opts.research !== undefined) expected.push('numbers_grounded', 'quotes_grounded');
  for (const id of expected) {
    if (!rules.some((r) => r.id === id)) add(id, false, 'field missing');
  }

  const passed = rules.filter((r) => r.pass).length;
  return { score: rules.length ? passed / rules.length : 0, passed, applicable: rules.length, rules };
}

/** Pass rate per rule across many posts. */
export function summarize(results: CheckResult[]): {
  n: number;
  meanScore: number;
  allRulesPassed: number;
  byRule: Record<string, { pass: number; total: number }>;
} {
  const byRule: Record<string, { pass: number; total: number }> = {};
  for (const r of results) {
    for (const rule of r.rules) {
      const b = (byRule[rule.id] ??= { pass: 0, total: 0 });
      b.total++;
      if (rule.pass) b.pass++;
    }
  }
  const n = results.length;
  return {
    n,
    meanScore: n ? results.reduce((a, r) => a + r.score, 0) / n : 0,
    allRulesPassed: results.filter((r) => r.passed === r.applicable).length,
    byRule,
  };
}
