import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PUBLIC_ROUTES } from '@/lib/seo/site';

const OLD_ORIGIN = 'https://atoaxis.com';
const xml = readFileSync(join(process.cwd(), 'public/sitemap-moved.xml'), 'utf8');

describe('temporary sitemap of moved addresses', () => {
  it('lists only old non-www addresses whose page still exists on www', () => {
    const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1] ?? ''));

    expect(urls).toHaveLength(9);
    expect(new Set(urls.map((url) => url.href)).size).toBe(urls.length);
    for (const url of urls) {
      expect(url.origin).toBe(OLD_ORIGIN);
      expect(PUBLIC_ROUTES).toContain(url.pathname);
    }
  });
});
