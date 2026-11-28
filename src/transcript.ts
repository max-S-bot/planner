// Import a UCSC unofficial transcript (the MyUCSC "View Unofficial Transcript" HTML report,
// usually saved as SSR_TSPRT_H.htm) into a new plan.
//
// The report is a stack of tables (one row per line of the printed transcript) plus <p>
// paragraphs for headings and milestones. We read it as a flat list of "lines" (the cell texts of
// each innermost row, or a paragraph's text) and walk them in order:
//   "Beginning of Undergraduate Record"         -> UCSC terms follow (anything before is test/transfer credit)
//   "2026 Fall Quarter"                          -> a term
//   ["Plan:", "Applied Mathematics"]             -> a declared major/minor or the college
//   ["CRWN", "1A", title, attempted, earned, grade, points] -> a course (no credit earned with a grade = skipped)
//   "…Entry Level Writing Requirement" then ["Status:", "Completed"] -> a milestone
//
// Parsing happens in the browser; nothing is uploaded. The student's name and ID are not read.
import { addProgram, addTake, removeTake, UNDECLARED } from './plan';
import type { Catalog, Plan } from './types';
import { inferLastCompleted, PRE_START } from './engine/terms';

export interface TranscriptCourse {
  code: string;
  title: string;
  attempted: number;
  earned: number;
  /** Letter grade, P/NP, W, …; '' while the course is in progress. */
  grade: string;
}
export interface TranscriptTerm { name: string; year: number; plans: string[]; courses: TranscriptCourse[] }
export interface Transcript {
  terms: TranscriptTerm[];
  /** Milestone name → status, e.g. "American History Requirement" → "Completed". */
  milestones: Record<string, string>;
  /** Credits from AP/IB/other tests (the transcript gives only the total). */
  testCredits: number | null;
  /** Lines before the UCSC record that look like itemized credit we don't import. */
  otherCredit: string[];
}

export class TranscriptError extends Error {}

const TERM_RE = /^(\d{4})\s+(Fall|Winter|Spring|Summer)\s+Quarter$/i;
const SUBJECT_RE = /^[A-Z]{2,5}$/;
const NUMBER_RE = /^\d{1,3}[A-Z]{0,2}$/i;
const NUM_RE = /^\d+(\.\d+)?$/;
const clean = (s: string | null | undefined) => (s ?? '').replace(/[\s ]+/g, ' ').trim();

/** The transcript as lines: each innermost table row's cell texts, or a stray paragraph's text. */
function lines(doc: Document): string[][] {
  const out: string[][] = [];
  const walk = (el: Element) => {
    for (const child of el.children) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'tr' && !child.querySelector('table')) {
        const cells = [...child.children].filter((c) => /^t[dh]$/i.test(c.tagName)).map((c) => clean(c.textContent));
        if (cells.some(Boolean)) out.push(cells);
      } else if (tag === 'p' && !child.closest('tr')) {
        const t = clean(child.textContent);
        if (t) out.push([t]);
      } else walk(child);
    }
  };
  walk(doc.body ?? doc.documentElement);
  return out;
}

export function parseTranscript(html: string): Transcript {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const all = lines(doc);
  const looksLike = /transcript/i.test(doc.title) || all.some((l) => /^Beginning of .*Record$/i.test(l[0]));
  if (!looksLike || !all.some((l) => TERM_RE.test(l[0]))) {
    throw new TranscriptError('This doesn’t look like a UCSC unofficial transcript (no “<year> <term> Quarter” terms found).');
  }
  const t: Transcript = { terms: [], milestones: {}, testCredits: null, otherCredit: [] };
  let inRecord = false, inTests = false;
  let term: TranscriptTerm | null = null;
  let milestone: string | null = null;
  for (const l of all) {
    const nonEmpty = l.filter(Boolean);
    const first = nonEmpty[0] ?? '';
    if (/^Beginning of .*Record$/i.test(first)) { inRecord = true; inTests = false; continue; }
    if (/^Test Credits/i.test(first)) { inTests = true; continue; }
    if (/^Non-Course Milestones$/i.test(first)) { term = null; continue; }
    const tm = TERM_RE.exec(first);
    if (tm && nonEmpty.length === 1) {
      inRecord = true;
      term = { name: tm[2][0].toUpperCase() + tm[2].slice(1).toLowerCase(), year: +tm[1], plans: [], courses: [] };
      t.terms.push(term);
      continue;
    }
    // Milestones: a name paragraph, then "Status: Completed".
    if (/Requirement$/i.test(first) && nonEmpty.length === 1) { milestone = first; continue; }
    if (milestone && first === 'Status:') { t.milestones[milestone] = nonEmpty[1] ?? ''; milestone = null; continue; }

    if (!inRecord) {
      // Test / transfer credit before the UCSC record: only totals are printed.
      const ti = l.indexOf('Transfer Totals:');
      if (inTests && ti >= 0 && NUM_RE.test(l[ti + 2] ?? '')) { t.testCredits = +l[ti + 2]; continue; }
      if (inTests && nonEmpty.length >= 3 && !/GPA|Totals|Attempted|Earned/i.test(nonEmpty.join(' '))) t.otherCredit.push(nonEmpty.join(' '));
      continue;
    }
    if (!term) continue;
    if (first === 'Plan:' && nonEmpty[1]) { term.plans.push(nonEmpty[1]); continue; }
    // Course row: subject, number, title, attempted, earned, grade, points.
    if (l.length >= 6 && SUBJECT_RE.test(l[0]) && NUMBER_RE.test(l[1]) && NUM_RE.test(l[3]) && NUM_RE.test(l[4])) {
      term.courses.push({ code: `${l[0]} ${l[1].toUpperCase()}`, title: l[2], attempted: +l[3], earned: +l[4], grade: l[5] ?? '' });
    }
  }
  if (!t.terms.some((x) => x.courses.length)) throw new TranscriptError('No courses were found in this transcript.');
  return t;
}

// ---------- transcript → plan ----------

export interface TranscriptImport {
  plan: Plan;
  /** What was imported, and what the student should still check (one line each). */
  notes: string[];
  /** Pre-filled program searches for declared programs that matched several catalog programs
   *  (e.g. a B.A. and a B.S.), so the student can pick one. */
  programSearch: { major: string; minor: string };
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
/** Program name without its degree suffix: "Applied Mathematics B.S." → "applied mathematics". */
const baseName = (name: string) => words(name.replace(/\s+(B\.?A\.?|B\.?S\.?|B\.?M\.?|B\.?F\.?A\.?|Minor)\s*$/i, '')).join(' ');
/** End with a period unless the text already does ("… B.S."). */
const sentence = (s: string) => (s.endsWith('.') ? s : s + '.');
const NOT_PROGRAMS = /non-?degree|undeclared|undecided|proposed|letters? and science/i;

/** Pass/fail grades that don't award credit, plus withdrawals and incompletes. */
const isFailing = (c: TranscriptCourse) => c.grade !== '' && c.earned === 0 && c.attempted > 0;

/**
 * Build a plan from a transcript: start term, placements (completed and in-progress courses),
 * college, declared programs, and ELWR / AHI milestones. Completed terms follow `now`, as in the planner. `base` supplies everything else
 * (catalog, defaults), so the result can be finished in the new-plan form.
 */
export function transcriptToPlan(cat: Catalog, tr: Transcript, base: Plan, now: number = Date.now()): TranscriptImport {
  const plan: Plan = structuredClone(base);
  const notes: string[] = [];
  const tn = cat.index.terms;
  const terms = tr.terms.filter((x) => x.courses.length);

  // Start = first non-summer term with courses; a summer before it is the pre-start term.
  const startTerm = terms.find((x) => x.name !== tn.summer) ?? terms[0];
  // Academic year (calendar year it began), with `names` starting at `yearStartsWith` (Fall).
  const ay = (x: { name: string; year: number }) => (x.name === tn.yearStartsWith ? x.year : x.year - 1);
  plan.start = { term: startTerm.name === tn.summer ? tn.yearStartsWith : startTerm.name, year: startTerm.name === tn.summer ? startTerm.year : startTerm.year };
  const startAy = ay({ name: plan.start.term, year: plan.start.year });
  const pos = (x: { name: string; year: number }, order: string[]) => (ay(x) - startAy) * order.length + order.indexOf(x.name) - order.indexOf(plan.start.term);
  // Summers are part of the plan only if a summer after the start has courses.
  const allOrder = tn.names;
  plan.summers = terms.some((x) => x.name === tn.summer && pos(x, allOrder) > 0);
  const order = plan.summers ? allOrder : allOrder.filter((n) => n !== tn.summer);
  const indexOf = (x: TranscriptTerm): number => {
    if (x.name === tn.summer && !plan.summers) return PRE_START; // only the summer before the start can be here
    const i = pos(x, order);
    return i < 0 ? PRE_START : i;
  };
  const early = terms.filter((x) => indexOf(x) === PRE_START && !(x.name === tn.summer && ay(x) === startAy - 1));
  if (early.length) notes.push(`Courses from ${early.map((x) => `${x.name} ${x.year}`).join(', ')} are before your first regular term and were put in the summer-before-start column.`);

  // Placements: later attempts replace earlier ones; failed / withdrawn attempts are skipped.
  plan.placements = {};
  plan.custom = [];
  const skipped: string[] = [];
  const unknown: string[] = [];
  const repeats: string[] = [];
  for (const x of terms) {
    const idx = indexOf(x);
    for (const c of x.courses) {
      if (isFailing(c)) { skipped.push(`${c.code} (${c.grade}, ${x.name} ${x.year})`); continue; }
      // A repeatable course taken again is another take; any other retake replaces the earlier attempt.
      if (plan.placements[c.code] !== undefined && cat.courses[c.code]?.repeatable) { addTake(plan, c.code, idx); repeats.push(c.code); }
      else { removeTake(plan, c.code, plan.placements[c.code]); plan.placements[c.code] = idx; }
      if (!cat.courses[c.code] && !plan.custom.some((u) => u.code === c.code)) {
        unknown.push(c.code);
        plan.custom.push({ code: c.code, title: c.title || '(no title)', credits: c.attempted, ge: [], upperDivision: /^\d+/.test(c.code.split(' ')[1]) && parseInt(c.code.split(' ')[1]) >= 100 });
      }
    }
  }
  const maxIdx = Math.max(...Object.values(plan.placements), ...Object.values(plan.extraPlacements ?? {}).flat());
  if (maxIdx >= plan.termCount) plan.termCount = Math.ceil((maxIdx + 1) / 3) * 3;
  plan.lastCompleted = inferLastCompleted(cat, plan, now);
  const n = Object.keys(plan.placements).length;
  const nDone = Object.values(plan.placements).filter((i) => i <= plan.lastCompleted).length;
  notes.push(`Imported ${n} course${n === 1 ? '' : 's'}: ${nDone} completed, ${n - nDone} in progress. Starting ${plan.start.term} ${plan.start.year}.`);
  if (skipped.length) notes.push(`Not imported (no credit earned): ${skipped.join(', ')}.`);
  if (repeats.length) notes.push(`Taken more than once (repeatable for credit): ${[...new Set(repeats)].join(', ')}.`);
  if (unknown.length) notes.push(`Not in this catalog, added as custom courses: ${unknown.join(', ')}. Set their GE tags in the planner if they carry any.`);

  // College and programs, from the most recent term that lists any.
  const declared = [...tr.terms].reverse().find((x) => x.plans.some((p) => !NOT_PROGRAMS.test(p)))?.plans ?? [];
  const colleges = cat.index.colleges ?? [];
  const collegeOf = (p: string) => /college/i.test(p) ? colleges.find((c) => words(c.name).filter((w) => w !== 'college').every((w) => words(p).includes(w))) : undefined;
  let college = declared.map(collegeOf).find(Boolean);
  // Otherwise infer the college from its courses (e.g. CRWN 1A).
  college ??= colleges.find((c) => [c.firstYear, c.core].some((code) => code && plan.placements[code] !== undefined));
  if (college) { plan.college = college.id; notes.push(sentence(`College: ${college.name}`)); }

  plan.programs = [];
  const ambiguous: string[] = [];
  const programSearch = { major: '', minor: '' };
  for (const p of declared) {
    if (collegeOf(p) || NOT_PROGRAMS.test(p)) continue;
    const minor = /\bminor\b/i.test(p);
    const want = baseName(p.replace(/\(.*?\)/g, ''));
    const hits = (cat.index.programs ?? []).filter((r) => baseName(r.name) === want && (r.type === 'minor') === minor);
    if (hits.length === 1) { plan.programs.push({ id: hits[0].id, choices: {} }); notes.push(sentence(`${minor ? 'Minor' : 'Major'}: ${hits[0].name}`)); }
    else if (hits.length > 1) { ambiguous.push(p); programSearch[minor ? 'minor' : 'major'] ||= p.replace(/\s*\bminor\b\s*/i, ' ').trim(); notes.push(`Your transcript lists “${p}”, which matches ${hits.map((h) => h.name).join(' and ')}. Choose one in step 1.`); }
    else notes.push(`Your transcript lists “${p}”, which didn’t match a program in this catalog. Choose it in step 1.`);
  }
  const latestPlans = [...tr.terms].reverse().find((x) => x.plans.length)?.plans ?? [];
  const hasMajor = plan.programs.some((p) => cat.index.programs.find((r) => r.id === p.id)?.type === 'major');
  if (!hasMajor && !ambiguous.length && latestPlans.some((p) => /undeclared|undecided/i.test(p)) && cat.index.programs.some((r) => r.id === UNDECLARED)) {
    addProgram(cat.index, plan, UNDECLARED);
    notes.push('Major: undeclared. Add your major in the Plan tab once you declare.');
  } else if (!declared.length) notes.push('No major is declared on your transcript. Choose your programs in step 1, or “I haven’t declared a major yet”.');

  // ELWR and AHI milestones.
  const done = (re: RegExp) => Object.entries(tr.milestones).some(([k, v]) => re.test(k) && /^(completed?|satisfied|met)$/i.test(v.trim()));
  const manual = new Set(plan.manualGe);
  const has = (code: string) => cat.index.ge.some((g) => g.code === code);
  if (has('ELWR') && done(/Entry Level Writing/i)) manual.add('ELWR');
  if (has('AHI') && (done(/American History and Institutions/i) || (done(/American History/i) && done(/American Institutions/i)))) manual.add('AHI');
  plan.manualGe = [...manual];
  const marked = ['ELWR', 'AHI'].filter((g) => manual.has(g));
  if (marked.length) notes.push(`Marked complete on your transcript: ${marked.join(' and ')}.`);

  if (tr.testCredits) notes.push(`Your transcript shows ${tr.testCredits} credits of test credit (AP, IB, …) but doesn’t list the exams. Add them in step 4 so they count toward requirements.`);
  if (tr.otherCredit.length) notes.push(`Other credit lines were not imported: ${tr.otherCredit.slice(0, 5).join('; ')}${tr.otherCredit.length > 5 ? '; …' : ''}. Add them as custom courses or exams.`);
  notes.push('GE areas come from the catalog, not from your transcript. Check the Requirements tab after creating the plan.');
  return { plan, notes, programSearch };
}
