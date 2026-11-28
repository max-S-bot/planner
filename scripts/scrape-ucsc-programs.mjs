// Generate every UCSC undergraduate major and minor from the General Catalog.
//
// Crawl: the catalog's "Bachelor's Degrees" and "Undergraduate Minors" lists -> program pages.
// Pages are cached under .cache/catalog/<segment>/programs/ (1 request/second, re-runs are free).
// Parse: scripts/lib/ucsc-program-parser.mjs turns each page's requirement tables into program JSON.
// Output: public/data/ucsc/<year>/programs/<id>.json (status "draft"), the `programs` list in
// index.json, and a report at .cache/catalog/<segment>/programs-report.txt.
// Hand-reviewed programs (status "reviewed") are never overwritten.
//
// Usage: node scripts/scrape-ucsc-programs.mjs [--segment current] [--year 2026-27] [--refresh] [--crawl-only]
import fs from 'node:fs';
import path from 'node:path';
import { makeFetcher } from './lib/catalog-fetch.mjs';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : dflt; };
const SEGMENT = opt('segment', 'current');
const YEAR = opt('year', '2026-27');
const ROOT = path.join(import.meta.dirname, '..');
const CACHE = path.join(ROOT, '.cache/catalog', SEGMENT, 'programs');
const get = makeFetcher(CACHE, { refresh: args.includes('--refresh') });

// The catalog's own lists of undergraduate programs. Program pages live under academic-units at
// varying depths (division/department/slug, or deeper, e.g. the-colleges/<college>/<program>/slug),
// and their slugs don't always end in the degree (e.g. "education-minor-general").
const LISTS = [
  [`/en/${SEGMENT}/general-catalog/academic-programs/bachelors-degrees`, 'list--bachelors-degrees.html', 'major'],
  [`/en/${SEGMENT}/general-catalog/academic-programs/undergraduate-minors`, 'list--undergraduate-minors.html', 'minor'],
];
const UNIT_LINK = new RegExp(`href="(/en/${SEGMENT}/general-catalog/academic-units/([a-z0-9/-]+))"`, 'g');

export async function crawl() {
  const programs = [];
  for (const [listPath, cacheName, type] of LISTS) {
    const html = await get(listPath, cacheName);
    const main = html.slice(html.indexOf('id="main"')); // skip the navigation sidebar
    for (const m of main.matchAll(UNIT_LINK)) {
      const parts = m[2].split('/');
      // division / [department …] / slug: the department is the segment just above the program.
      programs.push({ type, division: parts[0], department: parts.length > 2 ? parts[parts.length - 2] : null, slug: parts[parts.length - 1], path: m[1] });
    }
  }
  // Fetch each program page (the same program can be listed more than once).
  const seen = new Set();
  const unique = programs.filter((p) => !seen.has(p.slug) && seen.add(p.slug));
  for (const [i, p] of unique.entries()) {
    p.html = await get(p.path, `page--${p.slug}.html`);
    if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${unique.length} program pages`);
  }
  return unique;
}

const programs = await crawl();
console.log(`${programs.length} undergraduate programs (${get.stats().fetched} pages downloaded this run)`);
if (args.includes('--crawl-only')) process.exit(0);

// ---------- generate ----------
const { parseProgramPage, programCodes } = await import('./lib/ucsc-program-parser.mjs');
const { extractCountRules, homeSubjects } = await import('./lib/ucsc-count-rules.mjs');
// Subject code -> name slug, from the course scraper's cached subject pages ("his-history.html").
const SUBJECT_NAMES = Object.fromEntries(fs.readdirSync(path.join(ROOT, '.cache/catalog', SEGMENT))
  .map((f) => /^([a-z]+)-([a-z0-9-]+)\.html$/.exec(f)).filter(Boolean).map((m) => [m[1].toUpperCase(), m[2]]));
let countPrograms = 0, countSkipped = 0;
const OUT = path.join(ROOT, 'public/data/ucsc', YEAR);
const INDEX = path.join(OUT, 'index.json');
const courses = JSON.parse(fs.readFileSync(path.join(OUT, 'courses.json'), 'utf8'));
const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'));

// Hand-reviewed programs keep their ids and files; their generated versions are only compared.
const REVIEWED = { 'applied-mathematics-bs': 'am-bs', 'statistics-minor': 'stat-minor', 'electrical-engineering-minor': 'ee-minor', 'computer-science-minor': 'cs-minor', 'physics-minor': 'phys-minor' };
const COMPARE_DIR = path.join(CACHE, '..', 'generated-for-comparison');
fs.mkdirSync(path.join(OUT, 'programs'), { recursive: true });
fs.mkdirSync(COMPARE_DIR, { recursive: true });

const report = [];
const flagCounts = {};
const refs = [];
let unknownTotal = 0;
for (const p of programs) {
  const url = 'https://catalog.ucsc.edu' + p.path;
  const { program, flags } = parseProgramPage(p.html, { id: p.slug, url, type: p.type, division: p.division, department: p.department ?? undefined });
  // Program-wide numeric rules from the prose ("a minimum of 12 courses, no more than four lower-division").
  const counts = extractCountRules(program.prose);
  if (counts.rule) {
    const subjects = homeSubjects([...programCodes(program.requirements)], p.department ?? '', SUBJECT_NAMES);
    program.requirements.push({
      id: 'count', label: 'Overall course and credit totals', kind: 'count', unverified: true, ...counts.rule,
      ...(subjects.length ? { match: subjects.map((subject) => ({ subject })), withProgramCourses: true } : {}),
      note: 'Read from the catalog text: ' + counts.used.join(' '),
    });
    // The disclaimer lines these came from are now (partly) checked.
    if (program.unchecked) program.unchecked = program.unchecked.map((u) => counts.used.some((s) => u.includes(s)) ? 'Checked as a count: ' + u : u);
    flags.push(`count rule: ${JSON.stringify(counts.rule)}${subjects.length ? ' over ' + subjects.join('/') + ' + program courses' : ' over program courses'}`);
    countPrograms++;
  }
  counts.skipped.forEach((s) => flags.push(`count sentence skipped: «${s.slice(0, 140)}»`));
  countSkipped += counts.skipped.length;
  const unknown = [...programCodes(program.requirements)].filter((c) => !courses[c]);
  if (unknown.length) { flags.push(`unknown course codes: ${unknown.join(', ')}`); unknownTotal += unknown.length; }
  for (const f of flags) { const k = f.replace(/".*?"|\(.*?\)|:.*$/g, '').trim(); flagCounts[k] = (flagCounts[k] ?? 0) + 1; }
  const nReq = program.requirements.length;
  report.push(`${p.slug} — ${nReq} requirement(s)${program.unchecked ? `, ${program.unchecked.length} unchecked rule(s)` : ''}${flags.length ? '\n    ' + flags.join('\n    ') : ''}`);

  const handId = REVIEWED[p.slug];
  if (handId) {
    fs.writeFileSync(path.join(COMPARE_DIR, p.slug + '.json'), JSON.stringify(program, null, 2) + '\n');
    const hand = JSON.parse(fs.readFileSync(path.join(OUT, 'programs', handId + '.json'), 'utf8'));
    Object.assign(hand, { status: 'reviewed', source: url, division: p.division, department: p.department ?? undefined });
    fs.writeFileSync(path.join(OUT, 'programs', handId + '.json'), JSON.stringify(hand, null, 2) + '\n');
    refs.push({ id: handId, name: hand.name, type: hand.type, file: `programs/${handId}.json`, status: 'reviewed', division: p.division, department: p.department ?? undefined });
    continue;
  }
  const file = path.join(OUT, 'programs', p.slug + '.json');
  if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).status === 'reviewed') {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    refs.push({ id: kept.id, name: kept.name, type: kept.type, file: `programs/${p.slug}.json`, status: 'reviewed', division: p.division, department: p.department ?? undefined });
    continue; // reviewed by hand: never overwritten
  }
  fs.writeFileSync(file, JSON.stringify(program, null, 1) + '\n');
  refs.push({ id: program.id, name: program.name, type: program.type, file: `programs/${p.slug}.json`, status: 'draft', division: p.division, department: p.department ?? undefined });
}
// Hand-written programs that aren't catalog pages (e.g. "Undeclared", which has no requirements).
for (const id of ['undeclared']) {
  const prog = JSON.parse(fs.readFileSync(path.join(OUT, 'programs', id + '.json'), 'utf8'));
  refs.push({ id, name: prog.name, type: prog.type, file: `programs/${id}.json`, status: 'reviewed' });
}
refs.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
index.programs = refs;
// The app loads every program in one request; `prose` stays only in the per-program files.
const bundle = {};
for (const r of refs) {
  const { prose, ...rest } = JSON.parse(fs.readFileSync(path.join(OUT, r.file), 'utf8'));
  bundle[r.id] = rest;
}
fs.writeFileSync(path.join(OUT, 'programs.json'), '{\n' + Object.entries(bundle).map(([k, v]) => JSON.stringify(k) + ':' + JSON.stringify(v)).join(',\n') + '\n}\n');
index.programsFile = 'programs.json';
fs.writeFileSync(INDEX, JSON.stringify(index, null, 2) + '\n');

// ---------- compare generated vs hand-reviewed ----------
const compare = [];
for (const [slug, handId] of Object.entries(REVIEWED)) {
  const genFile = path.join(COMPARE_DIR, slug + '.json');
  if (!fs.existsSync(genFile)) { compare.push(`${handId}: no generated version (page not found)`); continue; }
  const gen = programCodes(JSON.parse(fs.readFileSync(genFile, 'utf8')).requirements);
  const hand = programCodes(JSON.parse(fs.readFileSync(path.join(OUT, 'programs', handId + '.json'), 'utf8')).requirements);
  const onlyHand = [...hand].filter((c) => !gen.has(c)).sort();
  const onlyGen = [...gen].filter((c) => !hand.has(c)).sort();
  const shared = [...hand].filter((c) => gen.has(c)).length;
  compare.push(`${handId}: ${shared} shared course codes; only in hand version (${onlyHand.length}): ${onlyHand.slice(0, 20).join(', ')}${onlyHand.length > 20 ? '…' : ''}; only in generated (${onlyGen.length}): ${onlyGen.slice(0, 20).join(', ')}${onlyGen.length > 20 ? '…' : ''}`);
}

const majors = refs.filter((r) => r.type === 'major').length;
const summary = [
  `UCSC ${YEAR}: ${refs.length} programs (${majors} majors, ${refs.length - majors} minors); ${refs.filter((r) => r.status === 'reviewed').length} reviewed`,
  `Unknown course codes referenced: ${unknownTotal}`,
  `Count rules: ${countPrograms} programs; ${countSkipped} numeric sentences skipped`,
  'Flags by type:', ...Object.entries(flagCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${v}\t${k}`),
  'Generated vs hand-reviewed (course codes):', ...compare.map((c) => '  ' + c),
];
fs.writeFileSync(path.join(CACHE, '..', 'programs-report.txt'), [...summary, '', 'Per program:', ...report].join('\n') + '\n');
console.log(summary.join('\n'));
console.log(`Full report: ${path.relative(ROOT, path.join(CACHE, '..', 'programs-report.txt'))}`);
