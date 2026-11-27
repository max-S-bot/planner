// Scrape every course from the UCSC General Catalog into public/data/ucsc/<year>/courses.json.
//
// The catalog lists all of a subject's courses on one page, so a full run is ~90 requests.
// Pages are cached under .cache/catalog/<segment>/ (re-runs don't hit the network; pass --refresh
// to re-download). Prerequisite text is parsed by scripts/lib/ucsc-prereqs.mjs; anything it can't
// parse is kept as text with `prereqs` omitted, and listed in .cache/catalog/<segment>/report.txt.
//
// Usage: node scripts/scrape-ucsc-courses.mjs [--segment current] [--year 2026-27] [--refresh]
import fs from 'node:fs';
import path from 'node:path';
import { parseRequirements } from './lib/ucsc-prereqs.mjs';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : dflt; };
const SEGMENT = opt('segment', 'current');
const YEAR = opt('year', '2026-27');
const REFRESH = args.includes('--refresh');
const BASE = 'https://catalog.ucsc.edu';
const ROOT = path.join(import.meta.dirname, '..');
const CACHE = path.join(ROOT, '.cache/catalog', SEGMENT);
const OUT = path.join(ROOT, 'public/data/ucsc', YEAR, 'courses.json');
const DELAY_MS = 1000;
const UA = 'degree-planner-catalog-scraper (personal, non-commercial; 1 req/s)';

fs.mkdirSync(CACHE, { recursive: true });

let lastFetch = 0;
async function get(urlPath, cacheName) {
  const file = path.join(CACHE, cacheName);
  if (!REFRESH && fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  const wait = lastFetch + DELAY_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastFetch = Date.now();
  const res = await fetch(BASE + urlPath, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`${res.status} for ${urlPath}`);
  const text = await res.text();
  fs.writeFileSync(file, text);
  return text;
}

const decode = (s) => s
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"')
  .replace(/&ndash;|&mdash;/g, '-').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/\s+/g, ' ').trim();

// GE codes on course pages include subtypes (PE-H, PR-E); the planner tracks the parent area.
const GE_AREA = (g) => (/^(PE|PR)-/.test(g) ? g.slice(0, 2) : g);

function parseSubjectPage(html, slug) {
  const courses = [];
  const chunks = html.split('<h2 class="course-name">').slice(1);
  for (const chunk of chunks) {
    const end = chunk.search(/<div class="courselist"|<\/div><!--end of main|<div id="footer"/);
    const c = end > 0 ? chunk.slice(0, end) : chunk;
    const head = /<a href="([^"]+)"><span>([^<]+)<\/span>([\s\S]*?)<\/a>/.exec(c);
    if (!head) continue;
    const code = decode(head[2]).replace(/\s+/g, ' ');
    const level = /\/graduate\//.test(head[1]) ? 'graduate' : /\/upper-division\//.test(head[1]) ? 'upper' : 'lower';
    const credText = decode(/<div class="credits">([\s\S]*?)<\/div>/.exec(c)?.[1] ?? '');
    const reqHtml = /<h4>\s*Requirements\s*<\/h4>([\s\S]*?)<\/div>/.exec(c)?.[1];
    const geText = decode(/<div class="genEd">[\s\S]*?<p>([\s\S]*?)<\/p>/.exec(c)?.[1] ?? '');
    courses.push({
      code, slug, level,
      title: decode(head[3]),
      credText,
      requirements: reqHtml ? decode(reqHtml) : '',
      ge: geText ? geText.split(/[,\s]+/).filter(Boolean) : [],
      repeatable: /<h4>\s*Repeatable for credit\s*<\/h4>/.test(c),
      crossListed: decode(/<div class="cross-listed">([\s\S]*?)<\/div>\s*<\/div>/.exec(c)?.[1] ?? '').replace(/^Cross Listed Courses\s*/i, ''),
    });
  }
  return courses;
}

function toCourse(raw, report) {
  const c = { code: raw.code, title: raw.title };
  const nums = raw.credText.match(/\d+(\.\d+)?/g)?.map(Number) ?? [];
  const notes = [];
  if (nums.length === 1) c.credits = nums[0];
  else if (nums.length > 1) { c.credits = Math.min(...nums); notes.push(`Variable credits: ${raw.credText}.`); }
  else report.noCredits.push(raw.code);

  if (raw.requirements) {
    const r = parseRequirements(raw.requirements, { subjects: SUBJECTS });
    if (r.prereqs) c.prereqs = r.prereqs;
    else report.unparsed.push({ code: raw.code, reason: r.reason, text: r.prereqText });
    if (r.prereqText) c.prereqText = r.prereqText;
    if (r.restriction) c.restriction = r.restriction;
    notes.push(...r.notes.filter((n) => n !== 'or permission of instructor' && !/^Entry Level Writing|qualifying exam/.test(n)));
    if (r.notes.includes('or permission of instructor')) notes.push('Instructor permission can substitute for the prerequisites.');
  } else {
    c.prereqs = [];
  }
  const ge = [...new Set(raw.ge.map(GE_AREA))];
  if (ge.length) c.ge = ge;
  if (raw.ge.some((g) => /-/.test(g))) notes.push(`GE: ${raw.ge.join(', ')}.`);
  if (raw.repeatable) notes.push('Repeatable for credit.');
  if (raw.crossListed) notes.push(`Cross-listed: ${raw.crossListed}.`);
  c.level = raw.level;
  if (notes.length) c.note = notes.join(' ');
  return c;
}

// ---------- main ----------

const index = await get(`/en/${SEGMENT}/general-catalog/courses`, 'index.html');
const slugs = [...new Set([...index.matchAll(new RegExp(`href="/en/${SEGMENT}/general-catalog/courses/([a-z0-9-]+)"`, 'g'))].map((m) => m[1]))];
console.log(`${slugs.length} subjects`);

const raws = [];
for (const [i, slug] of slugs.entries()) {
  const html = await get(`/en/${SEGMENT}/general-catalog/courses/${slug}`, slug + '.html');
  const found = parseSubjectPage(html, slug);
  if (!found.length) console.warn(`  no courses parsed on ${slug}`);
  raws.push(...found);
  if ((i + 1) % 10 === 0) console.log(`  ${i + 1}/${slugs.length} subjects, ${raws.length} courses`);
}
fs.writeFileSync(path.join(CACHE, 'courses.raw.json'), JSON.stringify(raws, null, 1));

const SUBJECTS = new Set(raws.map((r) => r.code.split(' ')[0]));
const report = { unparsed: [], noCredits: [], duplicates: [] };
// Cross-listed courses appear on several subject pages; keep the copy from the course's own subject.
const home = (r) => r.slug.startsWith(r.code.split(' ')[0].toLowerCase() + '-');
const chosen = new Map();
for (const raw of raws) {
  const prev = chosen.get(raw.code);
  if (!prev) chosen.set(raw.code, raw);
  else { report.duplicates.push(raw.code); if (!home(prev) && home(raw)) chosen.set(raw.code, raw); }
}
const courses = {};
for (const raw of chosen.values()) courses[raw.code] = toCourse(raw, report);

// Keep hand-entered courses that the catalog no longer lists (programs may still reference them).
let kept = 0;
if (fs.existsSync(OUT)) {
  const old = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  for (const [code, c] of Object.entries(old)) {
    if (!courses[code] && !c.scraped) { courses[code] = { ...c, note: [c.note, 'Not found in the current catalog.'].filter(Boolean).join(' ') }; kept++; }
  }
}
for (const c of Object.values(courses)) if (c.level) c.scraped = true;

const sorted = Object.fromEntries(Object.entries(courses).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })));
fs.mkdirSync(path.dirname(OUT), { recursive: true });
// One course per line: compact, but still readable and diff-friendly.
fs.writeFileSync(OUT, '{\n' + Object.entries(sorted).map(([k, v]) => JSON.stringify(k) + ':' + JSON.stringify(v)).join(',\n') + '\n}\n');

// ---------- report ----------
const withReq = raws.filter((r) => r.requirements).length;
const reasons = {};
for (const u of report.unparsed) { const k = (u.reason ?? '?').replace(/"[^"]*"/, '"…"'); reasons[k] = (reasons[k] ?? 0) + 1; }
const lines = [
  `UCSC ${YEAR} (${SEGMENT}) — ${Object.keys(courses).length} courses (${raws.length} scraped, ${kept} kept from previous data)`,
  `Requirements text: ${withReq}; prerequisites parsed: ${withReq - report.unparsed.length}; not parsed: ${report.unparsed.length}`,
  `No credits found: ${report.noCredits.length} ${report.noCredits.slice(0, 10).join(', ')}`,
  `Cross-listed duplicates merged: ${report.duplicates.length} ${report.duplicates.slice(0, 10).join(', ')}`,
  '', 'Unparsed by reason:', ...Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => `  ${n}\t${k}`),
  '', 'Unparsed prerequisite text:', ...report.unparsed.map((u) => `  ${u.code}: [${u.reason}] ${u.text}`),
];
fs.writeFileSync(path.join(CACHE, 'report.txt'), lines.join('\n') + '\n');
console.log(lines.slice(0, 5).join('\n'));
console.log('Top unparsed reasons:');
console.log(lines.slice(6, 6 + 15).join('\n'));
console.log(`Full report: ${path.relative(ROOT, path.join(CACHE, 'report.txt'))}`);
