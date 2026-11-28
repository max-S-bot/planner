import type { Catalog, ChoiceRequirement, Exam, Plan, Requirement } from '../types';
import { chosenOption } from '../engine/evaluate';
import { allCodes, courseInfo, courseNumber } from '../engine/courses';
import { equivalencyGe, examRule, findExam, scoreRange, type ExamSummary } from '../engine/exams';
import { addProgram, findCollege, keptCollegeCourses, setCollege, UNDECLARED } from '../plan';
import { h } from './dom';

/** Applies a change to the plan and re-renders (and saves, inside the planner). */
export type Change = (fn: () => void) => void;

export const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

export function tagButtons(cat: Catalog, current: string[], onToggle: (tag: string) => void) {
  return h('div', { class: 'tags' }, cat.index.ge.map((g) =>
    h('button', { type: 'button', class: 'tag' + (current.includes(g.code) ? ' on' : ''), title: g.name, 'aria-pressed': String(current.includes(g.code)), onclick: () => onToggle(g.code) }, g.code)));
}

// ---------- programs ----------

/** "baskin-engineering" -> "Baskin Engineering" */
export const titleCase = (slug: string) => slug.split('-').map((w) => (['and', 'of', 'the'].includes(w) ? w : w[0].toUpperCase() + w.slice(1))).join(' ');

/** Every choice requirement in a program, including ones nested in groups (e.g. a concentration's own options). */
function choicesOf(reqs: Requirement[], plan: Plan, programId: string): ChoiceRequirement[] {
  const out: ChoiceRequirement[] = [];
  for (const r of reqs) {
    if (r.kind === 'choice') {
      out.push(r);
      const picked = r.options[chosenOption(plan, programId, r)];
      if (picked?.kind === 'group') out.push(...choicesOf(picked.requirements, plan, programId));
    } else if (r.kind === 'group') out.push(...choicesOf(r.requirements, plan, programId));
  }
  return out;
}

/**
 * Two sections, majors then minors: the chosen ones (with their track/concentration choices) and
 * a search box limited to that type. `search` holds both queries between renders; `rerender`
 * redraws without saving.
 */
export function programPicker(cat: Catalog, plan: Plan, change: Change, search: ProgramSearch, rerender: () => void) {
  return h('div', null,
    programSection(cat, plan, change, search, rerender, 'major'),
    programSection(cat, plan, change, search, rerender, 'minor'));
}

/** Search text for each half of the program picker, kept between renders. */
export interface ProgramSearch { major: string; minor: string }
export const emptyProgramSearch = (): ProgramSearch => ({ major: '', minor: '' });

/** One half of the picker: the chosen majors (or minors), then a search limited to that type. */
function programSection(cat: Catalog, plan: Plan, change: Change, search: ProgramSearch, rerender: () => void, type: 'major' | 'minor') {
  const refs = cat.index.programs;
  const typeOf = (id: string) => refs.find((r) => r.id === id)?.type;
  const chosen = plan.programs.filter((pp) => (typeOf(pp.id) ?? 'major') === type)
    .map((pp) => ({ pp, ref: refs.find((r) => r.id === pp.id), prog: cat.programs[pp.id] }));
  const noun = type === 'major' ? 'majors' : 'minors';
  const label = type === 'major' ? 'Search majors' : 'Search minors';

  const chosenList = chosen.length
    ? h('ul', { class: 'exams' }, chosen.map(({ pp, ref, prog }) => h('li', { class: 'erow' },
      h('div', null,
        h('b', null, ref?.name ?? pp.id), pp.id === UNDECLARED ? [' ', h('span', { class: 'muted small' }, 'no major yet')] : null,
        ref?.status === 'draft' ? h('span', { class: 'pill draft', title: 'Generated from the catalog; not yet reviewed' }, 'draft') : null,
        prog ? choicesOf(prog.requirements, plan, pp.id).map((r) => h('label', { class: 'row choice' }, r.label + ' ',
          h('select', { onchange: (e: Event) => change(() => { pp.choices[r.id] = (e.target as HTMLSelectElement).value; }) },
            Object.keys(r.options).map((o) => h('option', { value: o, selected: chosenOption(plan, pp.id, r) === o }, o))))) : null),
      h('span', null),
      h('button', { type: 'button', class: 'x', 'aria-label': `Remove ${ref?.name ?? pp.id}`, onclick: () => change(() => { plan.programs = plan.programs.filter((x) => x !== pp); }) }, '×'))))
    : h('p', { class: 'muted small' }, type === 'major' ? 'No major chosen yet.' : 'No minors chosen (optional).');

  const q = search[type];
  const input = h('input', {
    type: 'search', value: q, placeholder: type === 'major' ? 'Search majors, e.g. psychology' : 'Search minors, e.g. statistics',
    'aria-label': label, style: 'flex:1 1 auto',
    oninput: (e: Event) => {
      search[type] = (e.target as HTMLInputElement).value;
      rerender();
      const n = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (n) { n.focus(); n.setSelectionRange(search[type].length, search[type].length); }
    },
  });

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const taken = new Set(plan.programs.map((p) => p.id));
  const hay = (r: typeof refs[number]) => [r.name, r.department ?? '', r.division ?? ''].join(' ').toLowerCase().replace(/-/g, ' ');
  const hasMajor = plan.programs.some((p) => p.id !== UNDECLARED && typeOf(p.id) === 'major');
  const offerUndeclared = type === 'major' && !hasMajor && !taken.has(UNDECLARED) && refs.some((r) => r.id === UNDECLARED);
  const pool = refs.filter((r) => r.type === type && !taken.has(r.id) && (r.id !== UNDECLARED || offerUndeclared));
  const matches = words.length ? pool.filter((r) => words.every((w) => hay(r).includes(w))) : [];
  matches.sort((a, b) => a.name.localeCompare(b.name));
  const shown = matches.slice(0, 12);
  const total = refs.filter((r) => r.type === type && r.id !== UNDECLARED).length;

  return h('div', { class: 'progsec' },
    h('h4', null, type === 'major' ? 'Majors' : 'Minors'),
    chosenList,
    h('div', { class: 'row' }, input,
      offerUndeclared ? h('button', { type: 'button', onclick: () => change(() => addProgram(cat.index, plan, UNDECLARED)) }, 'I haven’t declared a major yet') : null),
    words.length
      ? (shown.length
        ? h('ul', { class: 'bank' }, shown.map((r) => h('li', { class: 'bi' },
          h('div', { style: 'grid-column:1' }, h('b', null, r.name),
            r.status === 'draft' ? h('span', { class: 'pill draft' }, 'draft') : null,
            r.division ? h('div', { class: 'muted small' }, [r.department ? titleCase(r.department) : null, titleCase(r.division)].filter(Boolean).join(' · ')) : null),
          h('button', { type: 'button', style: 'grid-row:1;grid-column:2', 'aria-label': `Add ${r.name}`, onclick: () => { search[type] = ''; change(() => addProgram(cat.index, plan, r.id)); } }, 'Add'))))
        : h('p', { class: 'muted small' }, `No matching ${noun}.`))
      : h('p', { class: 'muted small' }, `${total} ${noun}. “draft” ones were generated from the catalog and not yet reviewed.`),
    matches.length > shown.length ? h('p', { class: 'muted small' }, `${matches.length - shown.length} more — keep typing to narrow.`) : null);
}

// ---------- university requirements met without a course ----------

const MANUAL_TOGGLES: { code: string; label: string; hint: string }[] = [
  { code: 'ELWR', label: 'Entry Level Writing Requirement already satisfied',
    hint: 'For example through Directed Self-Placement, which lets you satisfy it without an exam or a course. An AP English exam satisfies it too (add the exam instead).' },
  { code: 'AHI', label: 'American History and Institutions already satisfied',
    hint: 'For example with high school U.S. history and government (grade C or better). An AP U.S. History or Government exam may satisfy it too (add the exam instead).' },
];

/** Checkboxes for marking ELWR / AHI satisfied without a course or exam (only those the catalog has). */
export function universityReqToggles(cat: Catalog, plan: Plan, change: Change) {
  const items = MANUAL_TOGGLES.filter((t) => cat.index.ge.some((g) => g.code === t.code));
  if (!items.length) return null;
  return h('div', null, items.map((t) => h('div', null,
    h('label', { class: 'row' }, h('input', {
      type: 'checkbox', checked: plan.manualGe.includes(t.code),
      onchange: (e: Event) => change(() => {
        const on = (e.target as HTMLInputElement).checked;
        plan.manualGe = on ? [...new Set([...plan.manualGe, t.code])] : plan.manualGe.filter((g) => g !== t.code);
      }),
    }), ' ' + t.label),
    h('p', { class: 'muted small' }, t.hint))));
}

// ---------- college ----------

export function collegePicker(cat: Catalog, plan: Plan, change: Change) {
  const cols = cat.index.colleges ?? [];
  if (!cols.length) return null;
  const cur = findCollege(cat.index, plan.college);
  const kept = keptCollegeCourses(cat.index, plan);
  return h('div', null,
    h('label', { class: 'row' }, 'College ', h('select', {
      'aria-label': 'College',
      onchange: (e: Event) => change(() => setCollege(cat.index, plan, (e.target as HTMLSelectElement).value || undefined)),
    },
      h('option', { value: '' }, 'No college / not sure yet'),
      cols.map((c) => h('option', { value: c.id, selected: plan.college === c.id }, c.name)))),
    h('p', { class: 'muted small' }, cur
      ? `Adds ${cur.firstYear ? cur.firstYear + ' (summer before you start) and ' : ''}${cur.core} (college core course, first quarter). Changing your college swaps these courses in terms you haven’t completed; courses already taken stay.`
      : 'Your college adds its summer first-year course and its core course to your plan.'),
    kept.length ? h('p', { class: 'small' }, `Already taken, kept in your plan: ${kept.join(', ')}.`) : null);
}

// ---------- exams ----------

function scoreSelect(cat: Catalog, exam: Exam, value: number | '', onPick: (score: number) => void, label: string) {
  const [lo, hi] = scoreRange(cat, exam);
  const opts: number[] = [];
  for (let s = hi; s >= lo; s--) opts.push(s);
  return h('select', { 'aria-label': label, onchange: (e: Event) => onPick(+(e.target as HTMLSelectElement).value) },
    value === '' ? h('option', { value: '' }, 'Score…') : null,
    opts.map((s) => h('option', { value: s, selected: value === s }, String(s))));
}

/** One-line description of what a score earns, straight from the chart. */
export function examAwardText(cat: Catalog, exam: Exam, score: number): string {
  const r = examRule(exam, score);
  if (!r) return 'No credit for this score.';
  const parts = [`${r.credits} credits`];
  if (r.covers.length) parts.push('counts as ' + r.covers.join(', '));
  const viaCourses = equivalencyGe(cat, r).map((x) => `${x.ge.join(', ')} via ${x.code}`);
  const ge = [...(r.ge.length ? [r.geNote ?? r.ge.join(', ')] : []), ...viaCourses];
  if (ge.length) parts.push('GE ' + ge.join('; '));
  return parts.join(' · ');
}

const examTypes = (cat: Catalog) => [...new Set(cat.exams.exams.map((e) => e.type))];
const TYPE_LABEL: Record<string, string> = { AP: 'Advanced Placement (AP)', 'IB HL': 'IB Higher Level', 'IB Diploma': 'IB Diploma' };

/**
 * Lists the plan's exams with editable scores, plus a control to add one.
 * Pass `summary` (inside the planner) to show forfeits and caps.
 */
export function examEditor(cat: Catalog, plan: Plan, change: Change, pending: { exam: string; score: number | '' }, rerender: () => void, summary?: ExamSummary) {
  const rows = plan.exams.map((entry, i) => {
    const exam = findExam(cat, entry.exam);
    if (!exam) {
      return h('li', { class: 'erow' }, h('div', null, h('b', null, entry.exam), h('div', { class: 'flag small' }, 'Not in this catalog’s exam chart — not counted.')),
        h('button', { type: 'button', class: 'x', 'aria-label': 'Remove ' + entry.exam, onclick: () => change(() => { plan.exams.splice(i, 1); }) }, '×'));
    }
    const a = summary?.awarded.find((x) => x.entry === entry);
    const notes: string[] = [];
    if (a?.forfeitedBy.length) notes.push(`Forfeited: ${a.forfeitedBy.join(', ')} is in your plan, and taking a course you have exam credit for cancels this exam’s credit.`);
    if (a?.duplicateOf) notes.push(`No credits: same subject as ${a.duplicateOf}, and credit isn’t given twice. Its course and GE credit still count.`);
    if (a && exam.capGroup && summary?.capped[exam.capGroup]) notes.push(`Subject-area cap: ${a.credits} of ${a.rule?.credits ?? 0} credits counted.`);
    return h('li', { class: 'erow' },
      h('div', null, h('b', null, exam.name),
        h('div', { class: 'small' + (examRule(exam, entry.score) ? ' muted' : ' flag') }, examAwardText(cat, exam, entry.score)),
        notes.map((n) => h('div', { class: 'flag small' }, n)),
        exam.note ? h('div', { class: 'muted small' }, exam.note) : null),
      h('label', { class: 'small' }, 'Score ', scoreSelect(cat, exam, entry.score, (s) => change(() => { entry.score = s; }), 'Score for ' + exam.name)),
      h('button', { type: 'button', class: 'x', 'aria-label': 'Remove ' + exam.name, onclick: () => change(() => { plan.exams.splice(i, 1); }) }, '×'));
  });

  const taken = new Set(plan.exams.map((e) => e.exam));
  const types = examTypes(cat);
  const pendingExam = pending.exam ? findExam(cat, pending.exam) : undefined;
  // One "add" row per exam family (AP, IB): its own dropdown, with the score and Add button shown
  // in the row of the exam being added.
  const family = (type: string) => (type.startsWith('IB') ? 'IB' : type);
  const families = [...new Set(types.map(family))];
  const FAMILY_LABEL: Record<string, string> = { AP: 'AP exam', IB: 'IB exam' };
  const addRow = (fam: string) => {
    const mine = !!pendingExam && family(pendingExam.type) === fam;
    const famTypes = types.filter((t) => family(t) === fam);
    const options = (t: string) => cat.exams.exams.filter((e) => e.type === t && !taken.has(e.id))
      .map((e) => h('option', { value: e.id, selected: pending.exam === e.id }, e.name));
    const label = FAMILY_LABEL[fam] ?? `${fam} exam`;
    return h('div', { class: 'addc' },
      h('select', {
        'aria-label': `${label} to add`,
        onchange: (e: Event) => { pending.exam = (e.target as HTMLSelectElement).value; pending.score = ''; rerender(); },
      },
        h('option', { value: '', selected: !mine }, `Add an ${label}…`),
        // A family with several types (IB Higher Level, IB Diploma) keeps them as groups.
        famTypes.length > 1 ? famTypes.map((t) => h('optgroup', { label: TYPE_LABEL[t] ?? t }, options(t))) : options(famTypes[0])),
      mine ? scoreSelect(cat, pendingExam!, pending.score, (sc) => { pending.score = sc; rerender(); }, 'Score for ' + pendingExam!.name) : null,
      mine ? h('button', {
        type: 'button', class: 'addb', disabled: pending.score === '',
        onclick: () => { const entry = { exam: pending.exam, score: pending.score as number }; pending.exam = ''; pending.score = ''; change(() => { plan.exams.push(entry); }); },
      }, 'Add') : null,
      mine && pending.score !== '' ? h('div', { class: 'small muted', style: 'flex-basis:100%' }, examAwardText(cat, pendingExam!, pending.score)) : null);
  };
  const add = h('div', null, families.map(addRow));

  const src = cat.exams;
  const hasIb = types.some((t) => t.startsWith('IB'));
  return h('div', null,
    rows.length ? h('ul', { class: 'exams' }, rows) : h('p', { class: 'muted small' }, 'No exams added.'),
    add,
    hasIb ? h('p', { class: 'small ibnote' }, h('b', null, 'IB: '),
      'UC grants credit only for IB Higher Level exams with a score of 5, 6 or 7, so only HL exams are listed; Standard Level exams earn no credit. ',
      'An IB Diploma score of 30 or higher adds 6 credits. Credit isn’t given twice for the same subject on AP and IB.') : null,
    h('p', { class: 'muted small' },
      `Credit rules from ${cat.index.schoolName}’s ${src.chartYear ?? ''} exam credit chart`,
      src.source ? [' (', h('a', { href: src.source, target: '_blank', rel: 'noopener' }, 'source'), ')'] : null,
      '. ', src.rules.join(' ')));
}

// ---------- test-outs ----------

// The course datalist has thousands of options; build it once and reuse the element across renders.
let datalistCache: { cat: Catalog; el: HTMLDataListElement } | null = null;
function courseDatalist(cat: Catalog, plan: Plan, id: string) {
  if (datalistCache?.cat !== cat) {
    // Test-outs are for lower-division courses; suggesting only those keeps the list short.
    const el = h('datalist', { id }, allCodes(cat, plan).filter((c) => courseNumber(c) < 100).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((c) => h('option', { value: c }, courseInfo(cat, plan, c).title)));
    datalistCache = { cat, el };
  }
  return datalistCache.el;
}

/**
 * Courses tested out of or waived. They count as completed before the plan starts
 * (for prerequisites and requirements) and add their credits, which default to 0.
 */
export function testOutEditor(cat: Catalog, plan: Plan, change: Change, redundant: string[] = []) {
  const known = cat.index.testOuts ?? [];
  const has = (code: string) => plan.testOuts.some((t) => t.code === code);
  const toggleTestOut = (code: string, on: boolean) => change(() => {
    plan.testOuts = on ? (has(code) ? plan.testOuts : [...plan.testOuts, { code }]) : plan.testOuts.filter((t) => t.code !== code);
  });
  const redundantNote = (code: string) => redundant.includes(code) ? h('div', { class: 'flag small' }, 'Also placed in your plan — you don’t need to take it.') : null;

  // The test-outs the catalog offers: one click each.
  const knownRows = known.map((k) => h('div', { class: 'prog' },
    h('label', null, h('input', { type: 'checkbox', checked: has(k.code), onchange: (e: Event) => toggleTestOut(k.code, (e.target as HTMLInputElement).checked) }),
      ' ', h('b', null, k.code), ' — ', courseInfo(cat, plan, k.code).title),
    h('div', { class: 'muted small', style: 'margin-left:1.6em' }, k.name),
    redundantNote(k.code)));

  // Anything else the student entered.
  const others = plan.testOuts.filter((t) => !known.some((k) => k.code === t.code));
  const otherRows = others.map((t) => h('li', { class: 'erow' },
    h('div', null, h('b', null, t.code), ' ', h('span', { class: 'muted' }, courseInfo(cat, plan, t.code).title), redundantNote(t.code)),
    h('span', null),
    h('button', { type: 'button', class: 'x', 'aria-label': 'Remove test-out ' + t.code, onclick: () => toggleTestOut(t.code, false) }, '×')));

  const listId = 'testout-codes';
  const code = h('input', { list: listId, placeholder: 'Course code, e.g. MATH 3', 'aria-label': 'Course tested out of', style: 'flex:1 1 140px', oninput: () => code.setCustomValidity('') });
  const add = () => {
    const c = code.value.trim().toUpperCase().replace(/\s+/g, ' ');
    if (!/^[A-Z]+ \d+[A-Z]*$/.test(c)) { code.setCustomValidity('Enter a course code like MATH 3'); code.reportValidity(); return; }
    if (has(c)) { code.setCustomValidity('Already added'); code.reportValidity(); return; }
    toggleTestOut(c, true);
  };
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });

  return h('div', null,
    knownRows,
    otherRows.length ? h('ul', { class: 'exams' }, otherRows) : null,
    h('details', { class: 'other-testout' }, h('summary', { class: 'small' }, 'Other course…'),
      h('div', { class: 'addc' }, code, h('button', { type: 'button', class: 'addb', onclick: add }, 'Add test-out')),
      courseDatalist(cat, plan, listId)),
    h('p', { class: 'muted small' }, 'Test-outs count as completed for prerequisites and requirements, but grant no credits. You can also mark a course from its details in the Courses tab.'));
}
