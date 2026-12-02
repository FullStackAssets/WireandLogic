/**
 * The prompt change under evaluation, written as edits to the production
 * SYSTEM_PROMPT so the diff stays small and reviewable. Each edit must find
 * its anchor, or this file throws, so a later change to the production prompt
 * can't silently leave the candidate stale.
 *
 * Round 1 targets the three rules published posts break most often
 * (eval/prompt-eval/published-audit.json): description length, title length,
 * and exactly three pros and cons. It gives the model a target inside each
 * limit, a way to check itself, and a last-step self-check.
 */
import { SYSTEM_PROMPT } from '@/lib/orchestrator/generate';

const edits: Array<[string, string]> = [
  [
    '"title": string,                // 60-100 chars, specific and concrete, no clickbait',
    '"title": string,                // 60-100 characters (aim for 70-90), specific and concrete, no clickbait',
  ],
  [
    '"description": string,          // SEO meta description, 1-2 sentences, at most 150 chars',
    '"description": string,          // SEO meta description, ONE sentence of 110-140 characters; never more than 150',
  ],
  [
    '- Write the SEO meta description as 1-2 sentences, at most 150 characters. Do not exceed 150 characters.',
    [
      '- The SEO meta description is ONE sentence of 110-140 characters. Anything over 150 characters is cut off mid-word in search results. A sentence of about 20 words is usually right; if yours runs past 24 words, shorten it.',
      '- The title is 60-100 characters (aim for 70-90). Under 60 reads vague; over 100 gets truncated.',
      '- <Pros> has exactly three <li> items and <Cons> has exactly three <li> items. Not two, not four.',
    ].join('\n'),
  ],
  [
    '- Do not wrap the JSON in markdown code fences.',
    [
      '- Do not wrap the JSON in markdown code fences.',
      '',
      'BEFORE YOU ANSWER, check: the description is one sentence under 150 characters; the title is 60-100 characters; Pros and Cons have three items each; FAQ has exactly three questions; every number you cite appears in the research. Fix anything that fails, then output the JSON.',
    ].join('\n'),
  ],
];

let prompt = SYSTEM_PROMPT;
for (const [from, to] of edits) {
  if (!prompt.includes(from)) {
    throw new Error(`candidate-prompt: anchor not found in SYSTEM_PROMPT: ${from.slice(0, 60)}…`);
  }
  prompt = prompt.replace(from, to);
}

export const CANDIDATE_LABEL = 'round-1-length-targets-and-self-check';
export const CANDIDATE_PROMPT = prompt;
