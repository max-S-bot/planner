// Shared helpers for the UCSC catalog scrapers: polite cached fetching and HTML-to-text decoding.
import fs from 'node:fs';
import path from 'node:path';

export const BASE = 'https://catalog.ucsc.edu';
const DELAY_MS = 1000;
const UA = 'degree-planner-catalog-scraper (personal, non-commercial; 1 req/s)';

/**
 * Returns a `get(urlPath, cacheName)` that reads from `cacheDir` when possible and otherwise
 * fetches from the catalog at most once per second, saving the page.
 */
export function makeFetcher(cacheDir, { refresh = false } = {}) {
  fs.mkdirSync(cacheDir, { recursive: true });
  let lastFetch = 0;
  let fetched = 0;
  const get = async (urlPath, cacheName) => {
    const file = path.join(cacheDir, cacheName);
    if (!refresh && fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
    const wait = lastFetch + DELAY_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastFetch = Date.now();
    const res = await fetch(BASE + urlPath, { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`${res.status} for ${urlPath}`);
    const text = await res.text();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    fetched++;
    return text;
  };
  get.stats = () => ({ fetched });
  return get;
}

/** Strip tags and decode the entities the catalog uses; collapse whitespace. */
export const decode = (s) => s
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"')
  .replace(/&ndash;|&mdash;/g, '-').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/\s+/g, ' ').trim();
