// One-time conversion of the original AM Degree Planner artifact's embedded data
// into the catalog JSON format (see src/types.ts).
// Usage: node scripts/convert-artifact.mjs reference/am-degree-planner.html public/data/ucsc/2026-27
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const [src, outDir] = process.argv.slice(2);
if (!src || !outDir) { console.error('usage: convert-artifact.mjs <artifact.html> <outDir>'); process.exit(1); }

const html = fs.readFileSync(src, 'utf8');
const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
// Only evaluate the pure data section (everything before the runtime course index).
const dataPart = script.slice(0, script.indexOf('// ===== COURSE INDEX'));
const ctx = {};
vm.runInNewContext(dataPart + '\n;Object.assign(globalThis.__out={}, {RAW,KNOWN_CR,MAJOR,MINORS,EE_CONC,GE_AREAS,AM_CORE});', ctx);
const { RAW, KNOWN_CR, MAJOR, MINORS, EE_CONC, GE_AREAS, AM_CORE } = ctx.__out;

// ---- courses
const courses = {};
for (const [code, title, credits, pre, opts = {}] of RAW) {
  const c = { code };
  if (!opts.unverifiedTitle) c.title = title;
  c.credits = credits;
  if (pre !== null) c.prereqs = pre;
  if (opts.ge?.length) c.ge = opts.ge;
  if (opts.note) c.note = opts.note;
  if (opts.approx) c.approx = true;
  courses[code] = c;
}
for (const [code, cr] of Object.entries(KNOWN_CR)) {
  if (!courses[code]) courses[code] = { code, credits: cr };
}

// ---- requirements: slots with JS predicate functions are translated to declarative matchers by hand
const MATCHERS = {
  'major:udel': [{ subject: 'AM', min: 100, max: 279, minCredits: 5, exclude: ['AM 200', 'AM 211', ...AM_CORE] }],
  'cs:ud2b': [{ subject: 'CSE', min: 100, max: 189, minCredits: 5 }, { subject: 'CSE', min: 201, max: 279, minCredits: 5 }],
  'phys:el': [{ subject: 'PHYS', min: 100, max: 180, minCredits: 5, exclude: ['PHYS 102', 'PHYS 133'] }],
};
function convertSlots(owner, slots, extra = {}) {
  return slots.map((s) => {
    const base = { id: s.id, label: s.label };
    if (s.ud) base.upperDivision = true;
    if (s.note) base.note = s.note;
    if (s.alts) return { ...base, kind: 'oneOf', options: s.alts };
    if (s.pick) {
      const r = { ...base, kind: 'pick', count: s.pick };
      if (s.pool?.length) r.pool = s.pool;
      if (s.fn) {
        const m = MATCHERS[owner + ':' + s.id];
        if (!m) throw new Error('No matcher translation for ' + owner + ':' + s.id);
        r.match = m;
      }
      return r;
    }
    if (s.optionSlot) {
      return { ...base, kind: 'choice', label: 'Upper-division core (Option 1 or 2)',
        options: Object.fromEntries(Object.entries(extra.options).map(([k, v]) => [k, { id: s.id + ':' + k, label: k, kind: 'allOf', courses: v, upperDivision: true }])) };
    }
    if (s.concSlot) {
      return { ...base, kind: 'choice', label: 'UD electives: ≥15 credits from one concentration',
        options: Object.fromEntries(Object.entries(extra.conc).map(([k, v]) => [k, { id: s.id + ':' + k, label: k, kind: 'credits', minCredits: s.cred, pool: v, upperDivision: true }])) };
    }
    throw new Error('Unknown slot shape ' + owner + ':' + s.id);
  });
}

const programs = [
  { id: 'am-bs', name: 'Applied Mathematics B.S.', type: 'major', upperDivisionCredits: 40,
    requirements: convertSlots('major', MAJOR.slots),
    notes: ['Also required: exit survey; letter grades in all major courses (not tracked).'] },
  { id: 'stat-minor', name: 'Statistics', type: 'minor', upperDivisionCredits: 25, requirements: convertSlots('stat', MINORS.stat.slots) },
  { id: 'ee-minor', name: 'Electrical Engineering', type: 'minor', upperDivisionCredits: 25,
    requirements: convertSlots('ee', MINORS.ee.slots, { options: MINORS.ee.options, conc: EE_CONC }),
    notes: [MINORS.ee.note, 'Concentration lists exclude lab co-courses (e.g. ECE 130L).'] },
  { id: 'cs-minor', name: 'Computer Science', type: 'minor', upperDivisionCredits: 25, requirements: convertSlots('cs', MINORS.cs.slots) },
  { id: 'phys-minor', name: 'Physics', type: 'minor', upperDivisionCredits: 25, requirements: convertSlots('phys', MINORS.phys.slots) },
];

const index = {
  school: 'ucsc',
  schoolName: 'UC Santa Cruz',
  year: '2026-27',
  terms: { names: ['Fall', 'Winter', 'Spring', 'Summer'], summer: 'Summer', yearStartsWith: 'Fall',
    // Approximate last day of each quarter incl. finals (UCSC academic calendar), for inferring completed terms.
    ends: { Fall: '12-12', Winter: '03-20', Spring: '06-12', Summer: '08-28' } },
  graduation: { minCredits: 180, maxTerms: 15 },
  termLoad: { max: 19, min: 12, note: 'Typical UCSC undergraduate limits; enrolling above the maximum needs approval and full-time status needs the minimum. Confirm current rules with the Registrar or your adviser.' },
  ge: [...GE_AREAS.map(([code, name, credits]) => ({ code, name: name.replace(/ \(via major: [^)]*\)/, ' (via your major)'), credits })), { code: 'CORE', name: 'College core course', credits: 5 },
    { code: 'ELWR', name: 'Entry Level Writing Requirement', credits: 0 }, { code: 'AHI', name: 'American History and Institutions', credits: 0 }],
  examsFile: 'exams.json',
  // Test-outs the catalog mentions (they satisfy prerequisites; no credit).
  testOuts: [{"code": "CSE 20", "name": "CSE 20 Testout Exam (Python programming)"}, {"code": "CSE 40", "name": "CSE 40 test-out (machine learning basics)"}],
  // College affiliation: [code] 1A (summer, entering first-years) and [code] 1 (core course, first quarter).
  colleges: [{"id": "cowell", "name": "Cowell College", "core": "COWL 1", "firstYear": "COWL 1A"}, {"id": "stevenson", "name": "Stevenson College", "core": "STEV 1", "firstYear": "STEV 1A"}, {"id": "crown", "name": "Crown College", "core": "CRWN 1", "firstYear": "CRWN 1A"}, {"id": "merrill", "name": "Merrill College", "core": "MERR 1", "firstYear": "MERR 1A"}, {"id": "porter", "name": "Porter College", "core": "PRTR 1", "firstYear": "PRTR 1A"}, {"id": "kresge", "name": "Kresge College", "core": "KRSG 1", "firstYear": "KRSG 1A"}, {"id": "oakes", "name": "Oakes College", "core": "OAKS 1", "firstYear": "OAKS 1A"}, {"id": "rachel-carson", "name": "Rachel Carson College", "core": "CRSN 1", "firstYear": "CRSN 1A"}, {"id": "college-nine", "name": "College Nine", "core": "CLNI 1", "firstYear": "CLNI 1A"}, {"id": "john-r-lewis", "name": "John R. Lewis College", "core": "JRLC 1", "firstYear": "JRLC 1A"}],
  programs: programs.map((p) => ({ id: p.id, name: p.name, type: p.type, file: 'programs/' + p.id + '.json' })),
  coursesFile: 'courses.json',
  notes: [
    'Data converted from a hand-built planner; many courses lack titles, credits or prerequisites.',
    'Not modeled: quarter offerings, class standing, placement scores, grade minimums, ELWR.',
  ],
};

fs.mkdirSync(path.join(outDir, 'programs'), { recursive: true });
// The program list is maintained by scripts/scrape-ucsc-programs.mjs once it has run: keep it.
const existingIndex = fs.existsSync(path.join(outDir, 'index.json')) ? JSON.parse(fs.readFileSync(path.join(outDir, 'index.json'), 'utf8')) : null;
if (existingIndex?.programsFile) { index.programs = existingIndex.programs; index.programsFile = existingIndex.programsFile; }
const write = (f, v) => fs.writeFileSync(path.join(outDir, f), JSON.stringify(v, null, 2) + '\n');
write('index.json', index);
write('courses.json', courses);
for (const p of programs) write('programs/' + p.id + '.json', p);
console.log(`courses: ${Object.keys(courses).length}, programs: ${programs.length}`);
