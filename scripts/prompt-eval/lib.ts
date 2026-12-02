/** Shared helpers for the prompt-eval scripts. Run them with `npx tsx`. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import matter from 'gray-matter';

export const ROOT = path.resolve(__dirname, '..', '..');
export const POSTS_DIR = path.join(ROOT, 'content', 'posts');
export const EVAL_DIR = path.join(ROOT, 'eval', 'prompt-eval');

export interface PublishedPost {
  file: string;
  slug: string;
  date: string;
  /** The post as the model's JSON would have looked (after the schema healed it). */
  raw: { title: string; description: string; slug: string; category: string; tags: string[]; body: string };
  sources: Array<{ title: string; url: string }>;
}

export function readPublished(): PublishedPost[] {
  return fs
    .readdirSync(POSTS_DIR)
    .filter((f) => f.endsWith('.mdx'))
    .map((f) => {
      const { data, content } = matter(fs.readFileSync(path.join(POSTS_DIR, f), 'utf8'));
      const slug = f.replace(/\.mdx$/, '');
      return {
        file: f,
        slug,
        date: String(data.date ?? ''),
        raw: {
          title: String(data.title ?? ''),
          description: String(data.description ?? ''),
          slug,
          category: String(data.category ?? ''),
          tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
          body: content.trim(),
        },
        sources: Array.isArray(data.sources) ? data.sources : [],
      };
    });
}

/**
 * Stable split: about a third of cases are held out. The held-out cases only
 * decide the gate; prompt changes are designed by reading train failures.
 */
export function splitFor(slug: string): 'train' | 'heldout' {
  const b = crypto.createHash('sha1').update(slug).digest()[0];
  return b < 86 ? 'heldout' : 'train';
}

export function pct(pass: number, total: number): string {
  return total ? `${Math.round((100 * pass) / total)}%` : 'n/a';
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
