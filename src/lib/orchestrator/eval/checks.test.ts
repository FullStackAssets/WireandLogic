import { describe, it, expect } from 'vitest';
import { checkPost, claimNumbers, longQuotes, summarize } from './checks';

const categories = ['news', 'tools', 'engineering', 'ai', 'security', 'opinion'];

function body(opts: { pros?: number; cons?: number; questions?: number; extra?: string } = {}): string {
  const li = (n: number) => Array.from({ length: n }, (_, i) => `<li>point ${i}</li>`).join('');
  const qs = Array.from({ length: opts.questions ?? 3 }, (_, i) => `<Question q="Q${i}?">Answer.</Question>`).join('');
  return [
    'Opening paragraph about the release of version 4.2 to 1500 users.',
    '<Callout type="takeaway">One line.</Callout>',
    '## What happened',
    'Facts. ' + (opts.extra ?? ''),
    '## Why it matters',
    'Stakes.',
    `<ProsCons><Pros>${li(opts.pros ?? 3)}</Pros><Cons>${li(opts.cons ?? 3)}</Cons></ProsCons>`,
    '## How to think about it',
    'Guidance.',
    '## FAQ',
    `<FAQ>${qs}</FAQ>`,
  ].join('\n\n');
}

function post(over: Record<string, unknown> = {}) {
  return {
    title: 'A specific and concrete title about a developer tool release this week',
    description: 'A short meta description that stays well under the limit.',
    slug: 'developer-tool-release',
    category: 'tools',
    tags: ['tools', 'release'],
    body: body(),
    ...over,
  };
}

describe('checkPost', () => {
  it('passes a post that follows every rule', () => {
    const r = checkPost(post(), { categories, research: 'Version 4.2 shipped to 1,500 users.' });
    expect(r.rules.filter((x) => !x.pass)).toEqual([]);
    expect(r.score).toBe(1);
  });

  it('fails a description over 150 characters even though the schema would clamp it', () => {
    const r = checkPost(post({ description: 'x'.repeat(151) }), { categories });
    expect(r.rules.find((x) => x.id === 'description_length')?.pass).toBe(false);
  });

  it('enforces the 60-100 character title window', () => {
    const short = checkPost(post({ title: 'Too short a title' }), { categories });
    const long = checkPost(post({ title: 'y'.repeat(101) }), { categories });
    expect(short.rules.find((x) => x.id === 'title_length')?.pass).toBe(false);
    expect(long.rules.find((x) => x.id === 'title_length')?.pass).toBe(false);
  });

  it('requires exactly three pros, three cons and three questions', () => {
    const r = checkPost(post({ body: body({ pros: 4, questions: 2 }) }), { categories });
    expect(r.rules.find((x) => x.id === 'pros_cons_three')?.pass).toBe(false);
    expect(r.rules.find((x) => x.id === 'faq_three')?.pass).toBe(false);
  });

  it('flags sections out of order', () => {
    const swapped = body().replace('## What happened', '## TMP').replace('## Why it matters', '## What happened').replace('## TMP', '## Why it matters');
    const r = checkPost(post({ body: swapped }), { categories });
    expect(r.rules.find((x) => x.id === 'section_order')?.pass).toBe(false);
  });

  it('flags numbers and quotes that are not in the research', () => {
    const b = body({ extra: 'Revenue hit $42.5 million. "We are thrilled to ship this to every single customer," said the CEO.' });
    const r = checkPost(post({ body: b }), { categories, research: 'Version 4.2 reached 1500 users.' });
    expect(r.rules.find((x) => x.id === 'numbers_grounded')?.pass).toBe(false);
    expect(r.rules.find((x) => x.id === 'quotes_grounded')?.pass).toBe(false);
  });

  it('skips grounding rules when no research is given', () => {
    const r = checkPost(post(), { categories });
    expect(r.rules.some((x) => x.id === 'numbers_grounded')).toBe(false);
  });

  it('fails filler, emoji, stray HTML and an unknown category', () => {
    const b = body({ extra: 'In conclusion, <div>this</div> rocks \u{1F680}.' });
    const r = checkPost(post({ body: b, category: 'gossip' }), { categories });
    const failed = r.rules.filter((x) => !x.pass).map((x) => x.id);
    expect(failed).toEqual(expect.arrayContaining(['no_filler', 'no_emoji', 'no_raw_html', 'category_allowed']));
  });

  it('scores missing fields as failures instead of throwing', () => {
    const r = checkPost({ title: 'x' }, { categories });
    expect(r.score).toBeLessThan(0.2);
    expect(r.rules.find((x) => x.id === 'shape')?.pass).toBe(false);
  });
});

describe('grounding edge cases (review findings)', () => {
  it('does not treat a long FAQ question attribute as a quotation', () => {
    const b = body().replace('<Question q="Q0?">', '<Question q="How should developers evaluate the new release this week?">');
    const r = checkPost(post({ body: b }), { categories, research: 'Version 4.2 reached 1500 users.' });
    expect(r.rules.find((x) => x.id === 'quotes_grounded')?.pass).toBe(true);
  });

  it('does not ground a number by a longer number that contains it', () => {
    const b = body({ extra: 'It now has 42 users and launched in 20 cities.' });
    const r = checkPost(post({ body: b }), { categories, research: 'Version 4.2 reached 1500 users; 142 users in 2026.' });
    const rule = r.rules.find((x) => x.id === 'numbers_grounded');
    expect(rule?.pass).toBe(false);
    expect(rule?.detail).toContain('42');
    expect(rule?.detail).toContain('20');
  });

  it('accepts the same value written with thousands separators or trailing zeros', () => {
    const b = body({ extra: 'Prices start at $4.50 for 12,000 seats.' });
    const r = checkPost(post({ body: b }), { categories, research: 'Version 4.2, 1500 users, $4.5 per seat, 12000 seats.' });
    expect(r.rules.find((x) => x.id === 'numbers_grounded')?.pass).toBe(true);
  });
});

describe('helpers', () => {
  it('ignores small counts but keeps specific numbers', () => {
    expect(claimNumbers('3 reasons, 12 vendors, 4.5% growth, $9 plan, 1,200 users')).toEqual(['12', '4.5', '9', '1200']);
  });

  it('only treats quotes of six or more words as quotes', () => {
    expect(longQuotes('He said "fine" and "this is a long enough quote here".')).toEqual(['this is a long enough quote here']);
  });

  it('summarizes pass rates per rule', () => {
    const s = summarize([checkPost(post(), { categories }), checkPost(post({ description: 'x'.repeat(200) }), { categories })]);
    expect(s.byRule.description_length).toEqual({ pass: 1, total: 2 });
    expect(s.allRulesPassed).toBe(1);
  });
});
