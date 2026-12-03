import type { Catalog, Placeholder, Plan } from '../types';
import { allCodes, courseInfo, courseNumber, takeTerms } from '../engine/courses';
import { MANUAL_LABEL, eligibleCodes, evaluate, geTags, majorGeRequirements, requirementsFor, type Evaluation, type ReqResult } from '../engine/evaluate';
import type { AwardedExam } from '../engine/exams';
import { allPrereqIssues, prereqGaps, type PrereqIssue } from '../engine/prereqs';
import { termLoadIssues, type LoadIssue } from '../engine/load';
import { inferLastCompleted, PRE_START, planTerms, preStartLabel, termLabel } from '../engine/terms';
import { addPlaceholder, addTake, moveTake, removePlaceholder, removeTake, storePlan } from '../plan';
import { BROAD_POOL, courseChoiceRequirements, defaultPlaceholderCredits, NON_COURSE_GE, placeholderIssues, placeholderLabel, placeholderOptions, placeholderPrereqs, prereqSummary, takesPlaceholder, type PlaceholderIssue } from '../engine/placeholders';
import { $, h } from './dom';
import { collegePicker, emptyProgramSearch, examEditor, programPicker, type ProgramSearch, tagButtons, testOutEditor, toggle, universityReqToggles } from './shared';
import { download } from './welcome';

type Tab = 'bank' | 'req' | 'warn' | 'plan';
type Level = 'lower' | 'upper' | 'grad';
/** Course level from its number: 1–99 lower, 100–199 upper, 200+ graduate. */
const levelOf = (n: number): Level => (n >= 200 ? 'grad' : n >= 100 ? 'upper' : 'lower');
interface UiState {
  tab: Tab;
  q: string;
  /** Courses-tab filters; empty string = any. */
  facets: { ge: string; subject: string; num: string; levels: Record<Level, boolean>; exclude: string[]; req: string };
  sel: string | null;
  pick: Record<string, { o: string; t: string }>;
  pendingExam: { exam: string; score: number | '' };
  programSearch: ProgramSearch;
  message: { text: string; error?: boolean; undo?: () => void } | null;
  saveMsg: string;
  /** Panel scroll position per tab, so re-renders and tab switches don't jump to the top. */
  scroll: Partial<Record<Tab, number>>;
  /** Search text in a placeholder's list of options. */
  phq: string;
}

let cat: Catalog;
let plan: Plan;
let onClose: () => void;
let ui: UiState;
/** Which tab the panel's current DOM shows (so its scroll position is saved under the right tab). */
let renderedTab: Tab | null = null;

function saveScroll() {
  const body = document.querySelector<HTMLElement>('#panel .pbody');
  if (body && renderedTab) ui.scroll[renderedTab] = body.scrollTop;
}

/** Show the planner for `p`. `close` returns to the start screen. */
export function showPlanner(catalog: Catalog, p: Plan, close: () => void, message?: string) {
  cat = catalog;
  plan = p;
  onClose = close;
  renderedTab = null;
  ui = { tab: 'req', q: '', facets: emptyFacets(), sel: null, pick: {}, pendingExam: { exam: '', score: '' }, programSearch: emptyProgramSearch(), message: message ? { text: message } : null, saveMsg: '', scroll: {}, phq: '' };
  installDragListeners();
  // GE tags edited on catalog courses (older plans) are no longer used: GE comes from the catalog.
  const edited = Object.keys(plan.geOverrides);
  if (edited.length) {
    const note = `GE tags you edited on ${edited.length} catalog course${edited.length === 1 ? '' : 's'} (${edited.slice(0, 5).join(', ')}${edited.length > 5 ? ', …' : ''}) are no longer used: GE now comes from the catalog. For GE earned some other way, use “GE areas satisfied some other way” in the Plan tab.`;
    ui.message = { text: [message, note].filter(Boolean).join(' ') };
    plan.geOverrides = {};
  }
  plan.lastCompleted = inferLastCompleted(cat, plan);
  save();
  render();
}

function save() {
  ui.saveMsg = storePlan(plan) ? 'Saved in this browser' : 'Could not save (browser storage unavailable) — export to keep your plan';
}

function mutate(fn: () => void) {
  fn();
  // Completed terms follow today's date (and move if the start term changes).
  plan.lastCompleted = inferLastCompleted(cat, plan);
  save();
  render();
}

const byCode = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const forfeits = (ev: Evaluation) => ev.exams.awarded.filter((a) => a.forfeitedBy.length);
/** Credit-load issues for the plan as last rendered (computed once per render). */
let load: LoadIssue[] = [];
/** Placeholder warnings for the plan as last rendered. */
let phIssues: PlaceholderIssue[] = [];
const warningCount = (ev: Evaluation, iss: PrereqIssue[]) =>
  iss.filter((i) => !i.overridden).length + forfeits(ev).length + ev.exams.redundantTestOuts.length + load.filter((x) => !x.overridden).length
  + phIssues.filter((x) => !x.overridden).length;

/** "over the usual 19-credit limit" / "below full-time (12 credits)". */
const loadText = (x: LoadIssue) => x.kind === 'over' ? `over the usual ${x.limit}-credit limit` : `below full-time (${x.limit} credits)`;

/** Remove a course (every take of it) from the plan, offering Undo. */
function removeCourse(code: string) {
  const terms = takeTerms(plan, code);
  if (!terms.length) return;
  if (ui.sel === code) ui.sel = null;
  ui.message = { text: `Removed ${code} (${terms.map((t) => termLabel(cat, plan, t)).join(', ')}).`, undo: () => terms.forEach((t) => addTake(plan, code, t)) };
  mutate(() => { terms.slice().reverse().forEach((t) => removeTake(plan, code, t)); });
}

/** Remove one take of a course (the chip in `term`), offering Undo. */
function removeChip(code: string, term: number) {
  if (takeTerms(plan, code).length < 2) { removeCourse(code); return; }
  ui.message = { text: `Removed ${code} from ${termLabel(cat, plan, term)}.`, undo: () => addTake(plan, code, term) };
  mutate(() => removeTake(plan, code, term));
}

/** Remove a placeholder, offering Undo. */
function removePlaceholderChip(id: string) {
  const ph = plan.placeholders?.find((p) => p.id === id);
  if (!ph) return;
  if (ui.sel === 'ph:' + id) ui.sel = null;
  ui.message = { text: `Removed the placeholder ${placeholderLabel(cat, plan, ph)} (${termLabel(cat, plan, ph.term)}).`, undo: () => { plan.placeholders = [...(plan.placeholders ?? []), ph]; } };
  mutate(() => removePlaceholder(plan, id));
}

/** Place a course in a term: moves its first take if it's already placed. */
function placeCourse(code: string, term: number) {
  const first = plan.placements[code];
  if (first === undefined) plan.placements[code] = term; else moveTake(plan, code, first, term);
}

// ---------- drag a chip off its term to remove it ----------

/** The chip being dragged (a course and the term of that take, or a placeholder); null when no chip drag is in progress. */
let dragCode: { code: string; term: number } | { placeholder: string } | null = null;
let dragListeners = false;

function endDrag() {
  dragCode = null;
  document.body.classList.remove('dragging');
}

function installDragListeners() {
  if (dragListeners) return;
  dragListeners = true;
  document.addEventListener('dragover', (e) => { if (dragCode) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!dragCode) return;
    const drag = dragCode;
    endDrag();
    // Drops on a term column are handled by that column.
    if ((e.target as Element | null)?.closest?.('.qcol')) return;
    e.preventDefault();
    if ('placeholder' in drag) removePlaceholderChip(drag.placeholder); else removeChip(drag.code, drag.term);
  });
  document.addEventListener('dragend', endDrag);
}

// ===================== render =====================

function render() {
  saveScroll();

  const ev = evaluate(cat, plan);
  const att = evaluate(cat, plan, true);
  const iss = allPrereqIssues(cat, plan);
  load = termLoadIssues(cat, plan, ev);
  phIssues = placeholderIssues(cat, plan);
  $('planname').textContent = plan.name;
  renderHeader(ev, att, iss.filter((i) => !i.overridden));
  renderTimeline(ev, iss);
  renderPanel(ev, att, iss);
  $('savemsg').replaceChildren(ui.saveMsg, ' ',
    h('button', { class: 'small', title: 'Download this plan as a .json file', onclick: () => download(plan) }, 'Download'));

  const nb = document.querySelector<HTMLElement>('#panel .pbody');
  if (nb) nb.scrollTop = ui.scroll[ui.tab] ?? 0;
  renderedTab = ui.tab;
}

function setTab(tab: Tab) {
  ui.tab = tab;
  render();
}

function selectCourse(code: string) {
  saveScroll();
  renderedTab = null; // don't let render() overwrite the reset below
  if (ui.sel !== code) ui.phq = '';
  ui.sel = code;
  ui.tab = 'bank';
  ui.scroll.bank = 0; // show the detail box at the top
  render();
}

function reqCounts(ev: Evaluation): [number, number] {
  let ok = 0, tot = 0;
  ev.programs.forEach((p) => { ok += p.results.filter((r) => r.ok).length; tot += p.results.length; });
  cat.index.ge.forEach((g) => { tot++; if (ev.ge[g.code]?.length) ok++; });
  return [ok, tot];
}

function renderHeader(ev: Evaluation, att: Evaluation, active: PrereqIssue[]) {
  const min = cat.index.graduation.minCredits;
  const n = ev.total, short = min - n;
  const [aOk] = reqCounts(att), [pOk, tot] = reqCounts(ev);
  const nWarn = warningCount(ev, active);
  const names = plan.programs.map((p) => cat.programs[p.id]?.name).filter(Boolean);
  $('summary').replaceChildren(
    h('div', { class: 'stat' }, h('div', { class: 'k' }, 'Credits attained'), h('div', { class: 'v' }, att.total),
      h('div', { class: 's' }, `exam ${ev.examCredits} + completed courses ${att.courseCredits} · of ${min}`),
      h('div', { class: 'meter' }, h('i', { style: `width:${Math.min(100, (att.total / min) * 100)}%` }))),
    h('div', { class: 'stat' }, h('div', { class: 'k' }, 'Attained + planned'), h('div', { class: 'v' }, n),
      h('div', { class: 's' }, `of ${min} minimum · ${short > 0 ? short + ' to go' : n - min + ' above'}`),
      h('div', { class: 'meter plan' }, h('i', { style: `width:${Math.min(100, (n / min) * 100)}%` }))),
    h('div', { class: 'stat' + (nWarn ? ' bad' : '') }, h('div', { class: 'k' }, 'Warnings'), h('div', { class: 'v' }, nWarn),
      h('div', { class: 's' }, nWarn ? 'see Warnings tab' : 'none in plan')),
    h('div', { class: 'stat' }, h('div', { class: 'k' }, 'Requirements met'), h('div', { class: 'v' }, `${aOk} · ${pOk}/${tot}`),
      h('div', { class: 's' }, 'attained · with plan / total: ' + (names.length ? names.join(' + ') + ' + GE' : 'GE (no programs chosen)'))),
  );
}

// ---------- timeline ----------

const ORDINAL = ['', '', '2nd', '3rd'];
/** A placed course in one term. `nth` > 1 marks a repeat take of a repeatable course. */
function chip(code: string, iss: PrereqIssue[], forfeit: AwardedExam[], term: number, nth = 1) {
  const i = courseInfo(cat, plan, code);
  const pi = iss.find((x) => x.code === code);
  const lost = forfeit.filter((a) => a.forfeitedBy.includes(code));
  const cls = ['chip'];
  if ((pi && !pi.overridden) || lost.length) cls.push('bad'); else if (pi) cls.push('ovr');
  if (ui.sel === code) cls.push('sel');
  return h('div', {
    class: cls.join(' '), draggable: true, tabindex: 0,
    title: 'Drag to another term, or off the timeline to remove. Delete key removes.',
    ondragstart: (e: DragEvent) => {
      e.dataTransfer!.setData('text/plain', code); e.dataTransfer!.effectAllowed = 'move';
      dragCode = { code, term }; document.body.classList.add('dragging');
    },
    onclick: () => selectCourse(code),
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') selectCourse(code);
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeChip(code, term); }
    },
  },
    h('div', { class: 'cc' }, code, nth > 1 ? h('span', { class: 'nth' }, ` (${ORDINAL[nth] ?? nth + 'th'})`) : null), h('div', { class: 'ct' }, i.title),
    h('div', { class: 'cm' }, i.credits + ' cr' + (i.assumedCredits ? ' ?' : '') +
      (pi && !pi.overridden ? ' · ⚠ prereq' : pi ? ' · override' : '') +
      (lost.length ? ' · ⚠ forfeits ' + lost.map((a) => a.exam.name).join(', ') : '')));
}

/** A dashed chip for a placeholder ("decide the course later"); drags and removes like a course chip. */
function placeholderChip(ph: Placeholder) {
  const issue = phIssues.find((x) => x.ph.id === ph.id && !x.overridden);
  const cls = ['chip', 'ph'];
  if (issue) cls.push('bad');
  if (ui.sel === 'ph:' + ph.id) cls.push('sel');
  const select = () => selectCourse('ph:' + ph.id);
  return h('div', {
    class: cls.join(' '), draggable: true, tabindex: 0,
    title: 'Placeholder: choose the course later. Drag to another term, or off the timeline to remove. Delete key removes.',
    ondragstart: (e: DragEvent) => {
      e.dataTransfer!.setData('text/plain', ph.id); e.dataTransfer!.effectAllowed = 'move';
      dragCode = { placeholder: ph.id }; document.body.classList.add('dragging');
    },
    onclick: select,
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') select();
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removePlaceholderChip(ph.id); }
    },
  },
    h('div', { class: 'cc' }, ph.for === 'ge' ? `GE: ${ph.ge}` : 'Choose later'),
    h('div', { class: 'ct' }, ph.for === 'ge' ? (cat.index.ge.find((g) => g.code === ph.ge)?.name ?? '') : placeholderLabel(cat, plan, ph)),
    h('div', { class: 'cm' }, `${ph.credits} cr · placeholder` + (issue ? ' · ⚠ ' + (issue.kind === 'prereq' ? 'prereq' : issue.kind === 'completed' ? 'choose course' : 'not on plan') : '')));
}

/** A term's credit total; flagged when the load is over the limit or below full-time. */
function loadLabel(term: number, isDone: boolean, credits: number) {
  const x = load.find((l) => l.term === term);
  if (!x) return h('span', { class: 'ld' }, (isDone ? 'completed · ' : '') + credits + ' cr');
  const tip = `${credits} credits, ${loadText(x)}` + (x.overridden ? ' (acknowledged)' : '. See Warnings.');
  return h('span', { class: 'ld ' + (x.overridden ? 'ovr' : 'bad'), title: tip }, (x.overridden ? '' : '⚠ ') + credits + ' cr');
}

function renderTimeline(ev: Evaluation, iss: PrereqIssue[]) {
  const lost = forfeits(ev);
  const cols = [{ index: PRE_START, label: preStartLabel(cat, plan) }, ...planTerms(cat, plan)];
  const root = $('timeline');
  root.replaceChildren();
  for (const T of cols) {
    // Every take in this term: [code, which take (1 = first)].
    const codes: [string, number][] = Object.keys(plan.placements).flatMap((c) =>
      takeTerms(plan, c).map((t, k) => [t, k + 1] as const).filter(([t]) => t === T.index).map(([, k]) => [c, k] as [string, number]))
      .sort((a, b) => byCode(a[0], b[0]) || a[1] - b[1]);
    const isDone = T.index <= plan.lastCompleted;
    const holders = (plan.placeholders ?? []).filter((p) => p.term === T.index);
    const col = h('section', {
      class: 'qcol' + (isDone ? ' done' : ''),
      ondragover: (e: DragEvent) => { e.preventDefault(); col.classList.add('over'); },
      ondragleave: () => col.classList.remove('over'),
      ondrop: (e: DragEvent) => {
        e.preventDefault(); col.classList.remove('over');
        const take = dragCode;
        endDrag();
        // A chip moves its own take (or placeholder); a Courses-tab row places the course (or moves its first take).
        if (take && 'placeholder' in take) {
          mutate(() => { const ph = plan.placeholders?.find((p) => p.id === take.placeholder); if (ph) ph.term = T.index; });
          return;
        }
        if (take) { mutate(() => moveTake(plan, take.code, take.term, T.index)); return; }
        const c = e.dataTransfer!.getData('text/plain');
        // Ignore text dragged in from elsewhere.
        if (c && (cat.courses[c] || plan.custom.some((x) => x.code === c))) mutate(() => placeCourse(c, T.index));
      },
    },
      h('header', null, h('b', null, T.label + (isDone ? ' ✓' : '')), loadLabel(T.index, isDone, ev.perTerm[T.index] ?? 0)),
      codes.map(([c, k]) => chip(c, iss, lost, T.index, k)),
      holders.map(placeholderChip),
      codes.length || holders.length ? null : h('div', { class: 'empty' }, 'drop courses here'));
    root.append(col);
  }
  const max = cat.index.graduation.maxTerms;
  const outside = Object.entries(plan.placements).filter(([, t]) => t >= plan.termCount).map(([c]) => c);
  $('tlnote').textContent = [
    max && plan.termCount > max ? `⚠ Plan runs past ${max} terms; graduation requirements expect completion within ${max}.` : '',
    outside.length ? `⚠ Placed in terms beyond the plan (not counted): ${outside.join(', ')}. Add terms in the Plan tab or move them.` : '',
  ].filter(Boolean).join(' ');
}

// ---------- panel ----------

function renderPanel(ev: Evaluation, att: Evaluation, iss: PrereqIssue[]) {
  const p = $('panel');
  p.replaceChildren();
  const tabs: [Tab, string][] = [['bank', 'Courses'], ['req', 'Requirements'], ['warn', 'Warnings'], ['plan', 'Plan']];
  const nWarn = warningCount(ev, iss);
  p.append(h('nav', { class: 'tabs', role: 'tablist' }, tabs.map(([id, label]) =>
    h('button', { role: 'tab', 'aria-selected': String(ui.tab === id), class: ui.tab === id ? 'on' : '', onclick: () => setTab(id) },
      label + (id === 'warn' && nWarn ? ` (${nWarn})` : '')))));
  const body = h('div', { class: 'pbody' });
  p.append(body);
  if (ui.message) {
    const m = ui.message;
    body.append(h('div', { class: 'status' + (m.error ? ' err' : ''), role: 'status' }, m.text,
      m.undo ? [' ', h('button', { onclick: () => { ui.message = null; mutate(m.undo!); } }, 'Undo')] : null,
      h('button', { class: 'x', 'aria-label': 'Dismiss', onclick: () => { ui.message = null; render(); } }, '×')));
  }
  if (ui.tab === 'bank') bankTab(body, ev, iss);
  if (ui.tab === 'req') reqTab(body, ev, att);
  if (ui.tab === 'warn') warnTab(body, ev, iss);
  if (ui.tab === 'plan') planTab(body, ev);
}

function termSelect(code: string) {
  return h('select', {
    'aria-label': 'Term for ' + code,
    onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value;
      if (v === '') { removeCourse(code); return; }
      mutate(() => placeCourse(code, +v));
    },
  },
    h('option', { value: '' }, '— not in plan —'),
    h('option', { value: PRE_START, selected: plan.placements[code] === PRE_START }, preStartLabel(cat, plan)),
    planTerms(cat, plan).map((T) => h('option', { value: T.index, selected: plan.placements[code] === T.index }, T.label)));
}

/** For a repeatable course: its extra takes (each removable) and a control to take it again. */
function repeatControls(code: string) {
  const terms = takeTerms(plan, code);
  const termOptions = () => [h('option', { value: PRE_START }, preStartLabel(cat, plan)),
    ...planTerms(cat, plan).map((T) => h('option', { value: T.index }, T.label))];
  return h('div', null,
    h('p', { class: 'muted small' }, 'Repeatable for credit: you can take it in more than one term.'),
    terms.length > 1 ? h('div', { class: 'rchips' }, h('span', { class: 'small' }, 'Taken in:'),
      terms.map((t) => h('span', { class: 'rchip' }, termLabel(cat, plan, t),
        h('button', { class: 'rx', 'aria-label': `Remove ${code} from ${termLabel(cat, plan, t)}`, onclick: () => removeChip(code, t) }, '×')))) : null,
    terms.length ? h('label', { class: 'row' }, 'Take again in ', h('select', {
      'aria-label': `Take ${code} again`,
      onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v !== '') mutate(() => addTake(plan, code, +v)); },
    }, h('option', { value: '' }, 'Choose a term…'), termOptions())) : null);
}

/** Exams whose equivalencies include this course. */
function examsCovering(ev: Evaluation, code: string) {
  return ev.exams.awarded.filter((a) => a.rule?.covers.includes(code));
}

function detail(code: string, ev: Evaluation, iss: PrereqIssue[]) {
  const i = courseInfo(cat, plan, code);
  const tags = geTags(cat, plan, code);
  const pi = iss.find((x) => x.code === code);
  const viaExam = examsCovering(ev, code);
  const box = h('div', { class: 'detail' },
    h('div', { class: 'dh' }, h('b', null, code), h('span', { class: 'muted' }, ` · ${i.credits} credits${i.assumedCredits ? ' (assumed)' : ''}`),
      h('button', { class: 'x', 'aria-label': 'Close', onclick: () => { ui.sel = null; render(); } }, '×')),
    h('div', null, i.title),
    h('label', { class: 'row' }, 'Term ', termSelect(code)),
    i.repeatable ? repeatControls(code) : null,
    viaExam.length ? h('p', { class: 'flag small' }, `You have credit for this through ${viaExam.map((a) => `${a.exam.name} (${a.entry.score})`).join(', ')}. Taking it would cancel that exam’s credit.`) : null,
    plan.testOuts.some((t) => t.code === code)
      ? h('div', { class: 'row' }, h('span', { class: 'okt small' }, 'You tested out of this course.'),
        h('button', { onclick: () => mutate(() => { plan.testOuts = plan.testOuts.filter((t) => t.code !== code); }) }, 'Undo test-out'))
      : !i.custom ? h('div', { class: 'row' }, h('button', {
        onclick: () => {
          const wasPlaced = plan.placements[code] !== undefined;
          ui.message = wasPlaced ? { text: `Marked ${code} as tested out. It’s still in your plan — remove it if you won’t take it.` } : null;
          mutate(() => { plan.testOuts = [...plan.testOuts, { code }]; });
        },
      }, 'I tested out of this')) : null,
    i.prereqs === null && !i.custom ? h('p', { class: 'flag' }, (i.prereqText ? 'Prerequisites couldn’t be read automatically — not checked. Check the catalog text below.' : 'Prerequisites not loaded for this course — not checked.') + (i.note ? ' ' + i.note : '')) : null,
    i.prereqs?.length ? h('p', null, h('b', null, 'Prereqs: '),
      i.prereqs.map((g) => g.map((t) => (t.endsWith('~') ? t.slice(0, -1) + ' (may be concurrent)' : t)).join(' or ')).join('; AND '),
      i.approx ? h('span', { class: 'flag' }, ' (paraphrased — double-check the catalog)') : null) : null,
    i.prereqs && !i.prereqs.length ? h('p', null, 'No catalog-listed prerequisite course.') : null,
    i.note && i.prereqs !== null ? h('p', { class: 'muted small' }, i.note) : null,
    i.prereqText ? h('p', { class: 'muted small' }, h('b', null, 'Catalog: '), 'Prerequisite(s): ' + i.prereqText) : null,
    i.restriction ? h('p', { class: 'flag small' }, h('b', null, 'Restriction (not checked): '), i.restriction) : null,
    i.stub ? h('p', { class: 'flag' }, `Not in the loaded catalog data; credits assumed ${i.credits}.`) : null,
    i.custom ? null : h('p', null, h('b', null, 'GE: '), tags.length ? tags.join(', ') : 'none', h('span', { class: 'muted small' }, ' (from the catalog)')),
    pi ? h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !!plan.prereqOverrides[code], onchange: (e: Event) => mutate(() => { plan.prereqOverrides[code] = (e.target as HTMLInputElement).checked; }) }),
      ' I have an override / permission for this course (silences its prerequisite warning)') : null);
  const cu = plan.custom.find((c) => c.code === code);
  if (cu) {
    box.append(h('div', { class: 'row' },
      h('label', null, 'Credits ', h('input', { type: 'number', min: 0, max: 20, value: cu.credits, style: 'width:4.5em', onchange: (e: Event) => mutate(() => { cu.credits = +(e.target as HTMLInputElement).value || 0; delete cu.assumedCredits; }) })),
      h('label', null, 'Title ', h('input', { type: 'text', value: cu.title, onchange: (e: Event) => mutate(() => { cu.title = (e.target as HTMLInputElement).value; }) })),
      h('button', { class: 'danger', onclick: () => mutate(() => { plan.custom = plan.custom.filter((c) => c !== cu); delete plan.placements[code]; ui.sel = null; }) }, 'Delete custom course')),
      // A custom course (transfer work, anything not in the catalog) is the one place GE is set by hand.
      h('div', { class: 'row' }, h('span', null, 'GE areas:'), tagButtons(cat, cu.ge, (t) => mutate(() => { cu.ge = toggle(cu.ge, t); }))),
      h('p', { class: 'muted small' }, 'Tag the GE areas this course satisfies (for transfer work, as shown on your transfer credit report).'));
  }
  return box;
}

/** Details of a placeholder: what it's for, its credits and term, and the courses that could fill it. */
function placeholderDetail(id: string) {
  const ph = plan.placeholders?.find((p) => p.id === id);
  if (!ph) return null;
  const close = h('button', { class: 'x', 'aria-label': 'Close', onclick: () => { ui.sel = null; render(); } }, '×');
  const termSel = h('select', { 'aria-label': 'Term for placeholder', onchange: (e: Event) => mutate(() => { ph.term = +(e.target as HTMLSelectElement).value; }) },
    h('option', { value: PRE_START, selected: ph.term === PRE_START }, preStartLabel(cat, plan)),
    planTerms(cat, plan).map((T) => h('option', { value: T.index, selected: ph.term === T.index }, T.label)));
  const credits = h('input', { type: 'number', min: 0, max: 20, value: ph.credits, style: 'width:4.5em', 'aria-label': 'Placeholder credits',
    onchange: (e: Event) => mutate(() => { ph.credits = Math.max(0, +(e.target as HTMLInputElement).value || 0); }) });
  const issue = phIssues.find((x) => x.ph.id === ph.id);
  const box = h('div', { class: 'detail' },
    h('div', { class: 'dh' }, h('b', null, ph.for === 'ge' ? `GE placeholder: ${ph.ge}` : 'Placeholder'), close),
    h('div', null, placeholderLabel(cat, plan, ph), ph.for === 'requirement' && cat.programs[ph.program] ? h('span', { class: 'muted' }, ` · ${cat.programs[ph.program].name}`) : null),
    h('div', { class: 'row' }, h('label', null, 'Term ', termSel), h('label', null, 'Credits ', credits),
      h('button', { onclick: () => removePlaceholderChip(ph.id) }, 'Remove placeholder')),
    issue && issue.kind !== 'prereq' ? h('p', { class: 'flag small' }, issue.text) : null);

  if (ph.for === 'ge') {
    box.append(h('p', { class: 'muted small' }, 'Prerequisites vary by course. Any course carrying this area counts; choose one when you’re ready.'),
      h('div', { class: 'row' }, h('button', { onclick: () => { ui.facets = { ...emptyFacets(), ge: ph.ge }; ui.q = ''; render(); } }, `Find ${ph.ge} courses`)));
    return box;
  }
  const pre = placeholderPrereqs(cat, plan, ph);
  const when = termLabel(cat, plan, ph.term);
  box.append(pre.broad
    ? h('p', { class: 'muted small' }, `Prerequisites vary by course: ${pre.ready.length} of ${pre.options} options have theirs met by ${when}` + (pre.unknown.length ? ` (${pre.unknown.length} not checked)` : '') + '.')
    : pre.issue
      ? h('div', { class: 'flag small' }, `⚠ No option has its prerequisites met by ${when}. ${prereqSummary(pre)}.`)
      : h('p', { class: 'okt small' }, `${pre.ready.length + pre.unknown.length} of ${pre.options} option${pre.options === 1 ? '' : 's'} can be taken in ${when}` + (pre.unknown.length ? ' (some not checked)' : '') + '.'));

  // The courses that could fill it, ready ones first; choosing one replaces the placeholder.
  const status = new Map<string, string>();
  pre.ready.forEach((c) => status.set(c, 'ready'));
  pre.unknown.forEach((c) => status.set(c, 'prerequisites not checked'));
  pre.blocked.forEach((b) => status.set(b.code, 'needs ' + b.gaps.map((g) => g.need.join(' or ')).join(' and ')));
  const rank = (c: string) => (pre.ready.includes(c) ? 0 : pre.unknown.includes(c) ? 1 : 2);
  const q = ui.phq.trim().toLowerCase();
  const opts = placeholderOptions(cat, plan, ph)
    .filter((c) => !q || c.toLowerCase().includes(q) || courseInfo(cat, plan, c).title.toLowerCase().includes(q))
    .sort((a, b) => rank(a) - rank(b) || byCode(a, b));
  if (pre.options > BROAD_POOL) {
    box.append(h('div', { class: 'row' }, h('input', {
      type: 'search', placeholder: 'Search these options', value: ui.phq, 'aria-label': 'Search placeholder options',
      oninput: (e: Event) => {
        ui.phq = (e.target as HTMLInputElement).value; render();
        const n = document.querySelector<HTMLInputElement>('input[aria-label="Search placeholder options"]');
        if (n) { n.focus(); n.setSelectionRange(ui.phq.length, ui.phq.length); }
      },
    })));
  }
  box.append(h('ul', { class: 'bank' }, opts.slice(0, 60).map((c) => {
    const i = courseInfo(cat, plan, c);
    return h('li', { class: 'bi' },
      h('div', { style: 'grid-column:1' }, h('b', null, c), ' ', i.title, h('span', { class: 'muted' }, ` · ${i.credits} cr`),
        h('div', { class: 'small ' + (rank(c) === 2 ? 'flag' : 'muted') }, status.get(c) ?? '')),
      h('button', { style: 'grid-row:1;grid-column:2', 'aria-label': `Choose ${c}`, onclick: () => mutate(() => {
        plan.placements[c] = ph.term;
        removePlaceholder(plan, ph.id);
        ui.sel = c;
        ui.message = { text: `Chose ${c} for ${termLabel(cat, plan, ph.term)}.` };
      }) }, 'Choose'));
  })));
  if (opts.length > 60) box.append(h('p', { class: 'muted small' }, `${opts.length - 60} more — search to narrow.`));
  return box;
}

function bankTab(body: HTMLElement, ev: Evaluation, iss: PrereqIssue[]) {
  if (ui.sel?.startsWith('ph:')) { const box = placeholderDetail(ui.sel.slice(3)); if (box) body.append(box); }
  else if (ui.sel) body.append(detail(ui.sel, ev, iss));
  const search = h('input', {
    type: 'search', placeholder: 'Search code or title', value: ui.q, 'aria-label': 'Search courses',
    oninput: (e: Event) => {
      ui.q = (e.target as HTMLInputElement).value; render();
      const n = $('panel').querySelector<HTMLInputElement>('input[type=search]');
      if (n) { n.focus(); n.setSelectionRange(ui.q.length, ui.q.length); }
    },
  });
  body.append(h('div', { class: 'row' }, search), facetControls());

  const f = ui.facets;
  const num = f.num === '' ? null : +f.num;
  // Requirement filter: only courses that count toward it.
  const reqPick = f.req ? courseChoiceRequirements(cat, plan).find((x) => x.key === f.req) : undefined;
  const reqCodes = reqPick ? new Set(eligibleCodes(cat, plan, reqPick.req)) : null;
  const term = ui.q.trim().toLowerCase();
  const list = allCodes(cat, plan).map((c) => courseInfo(cat, plan, c)).filter((c) => {
    if (term && !(c.code.toLowerCase().includes(term) || c.title.toLowerCase().includes(term))) return false;
    if (reqCodes && !reqCodes.has(c.code)) return false;
    const subj = c.code.split(' ')[0];
    if (f.subject && subj !== f.subject) return false;
    if (f.exclude.includes(subj)) return false;
    if (f.ge) {
      const tags = geTags(cat, plan, c.code);
      if (f.ge === '*' ? !tags.length : !tags.includes(f.ge)) return false;
    }
    // "19" finds MATH 19A, 19B, … (the number part of the code).
    const n = courseNumber(c.code);
    if (num !== null && n !== num) return false;
    if (!f.levels[levelOf(n)]) return false;
    return true;
  });
  list.sort((a, b) => Number(courseNumber(a.code) >= 100) - Number(courseNumber(b.code) >= 100) || byCode(a.code, b.code));
  if (reqPick) {
    body.append(h('p', { class: 'small' }, h('b', null, `${reqPick.label}`), ` (${reqPick.program.name}): courses that count toward it. Pick a term on one to place it, or drag it onto the timeline.`));
  }
  body.append(h('p', { class: 'muted small' }, list.length + ' courses' + (list.length > 300 ? ' (showing 300 — search or filter to narrow)' : '')));

  const ul = h('ul', { class: 'bank' });
  for (const c of list.slice(0, 300)) {
    const tags = c.custom ? ['Your custom course'] : requirementsFor(cat, plan, c.code);
    const viaExam = examsCovering(ev, c.code).filter((a) => !a.forfeitedBy.length);
    const done = plan.placements[c.code] !== undefined || viaExam.length || plan.testOuts.some((t) => t.code === c.code);
    ul.append(h('li', {
      class: 'bi' + (done ? ' placed' : ''), draggable: true, title: 'Drag onto a term to place it',
      ondragstart: (e: DragEvent) => { e.dataTransfer!.setData('text/plain', c.code); e.dataTransfer!.effectAllowed = 'copyMove'; },
    },
      h('button', { class: 'bn', onclick: () => selectCourse(c.code) }, h('b', null, c.code), ' ', c.title, ' ',
        h('span', { class: 'muted' }, `· ${c.credits} cr${c.assumedCredits ? ' ?' : ''}${c.upperDivision ? ' · UD' : ''}`)),
      h('div', { class: 'bt' },
        viaExam.map((a) => h('span', { class: 'pill' }, 'via ' + a.exam.name)),
        plan.testOuts.some((t) => t.code === c.code) ? h('span', { class: 'pill' }, 'test-out') : null,
        tags.slice(0, 3).map((t) => h('span', { class: 'pill' }, t)), tags.length > 3 ? h('span', { class: 'pill' }, '+' + (tags.length - 3)) : null),
      termSelect(c.code)));
  }
  body.append(ul, addCustom());
}

function emptyFacets(): UiState['facets'] { return { ge: '', subject: '', num: '', levels: { lower: true, upper: true, grad: true }, exclude: [], req: '' }; }
const facetsActive = () => { const f = ui.facets; return !!(f.ge || f.subject || f.num || f.req || f.exclude.length || !Object.values(f.levels).every(Boolean)); };

/** Show the Courses tab filtered to one requirement's courses ("programId|reqId"). */
function browseRequirement(key: string) {
  ui.facets = { ...emptyFacets(), req: key };
  ui.q = '';
  ui.sel = null;
  ui.scroll.bank = 0;
  setTab('bank');
}

// Subject codes for the filter menu, computed once per catalog.
let subjectCache: { cat: Catalog; list: string[] } | null = null;
function subjects() {
  if (subjectCache?.cat !== cat) subjectCache = { cat, list: [...new Set(allCodes(cat, plan).map((c) => c.split(' ')[0]))].sort() };
  return subjectCache.list;
}

/** GE / subject / course-number filters for the Courses tab. */
function facetControls() {
  const f = ui.facets;
  const set = (k: 'ge' | 'subject' | 'num') => (e: Event) => { f[k] = (e.target as HTMLInputElement | HTMLSelectElement).value.trim(); render(); };
  const LEVELS: [Level, string][] = [['lower', 'Lower div'], ['upper', 'Upper div'], ['grad', 'Graduate']];
  // Only long lists (electives and the like): short ones are easier to pick from in the Requirements tab.
  const reqs = courseChoiceRequirements(cat, plan).filter((x) => eligibleCodes(cat, plan, x.req).length > BROAD_POOL);
  const byProgram = [...new Set(reqs.map((x) => x.program))];
  return h('div', { class: 'row facets' },
    reqs.length ? h('select', { 'aria-label': 'Filter by requirement', onchange: (e: Event) => { f.req = (e.target as HTMLSelectElement).value; render(); } },
      h('option', { value: '' }, 'Any requirement'),
      byProgram.map((p) => h('optgroup', { label: p.name }, reqs.filter((x) => x.program === p)
        .map((x) => h('option', { value: x.key, selected: f.req === x.key }, x.label))))) : null,
    h('select', { 'aria-label': 'Filter by GE area', onchange: set('ge') },
      h('option', { value: '' }, 'GE: all courses (with or without)'),
      h('option', { value: '*', selected: f.ge === '*' }, 'Any GE area'),
      cat.index.ge.map((g) => h('option', { value: g.code, selected: f.ge === g.code }, `${g.code} — ${g.name}`))),
    h('select', { 'aria-label': 'Filter by subject', onchange: set('subject') },
      h('option', { value: '' }, 'Any subject'),
      subjects().map((sj) => h('option', { value: sj, selected: f.subject === sj }, sj))),
    h('input', { type: 'number', min: 0, max: 299, value: f.num, placeholder: 'No.', 'aria-label': 'Course number', title: 'Course number, e.g. 19 finds 19A and 19B', style: 'width:5em', onchange: set('num') }),
    h('span', { class: 'levels' }, LEVELS.map(([k, label]) => h('label', { class: 'small' },
      h('input', { type: 'checkbox', checked: f.levels[k], onchange: (e: Event) => { f.levels[k] = (e.target as HTMLInputElement).checked; render(); } }), ' ' + label))),
    h('select', {
      'aria-label': 'Exclude a subject',
      onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v && !f.exclude.includes(v)) f.exclude = [...f.exclude, v].sort(); render(); },
    },
      h('option', { value: '' }, 'Exclude subject…'),
      subjects().filter((sj) => !f.exclude.includes(sj)).map((sj) => h('option', { value: sj }, sj))),
    facetsActive() ? h('button', { onclick: () => { ui.facets = emptyFacets(); render(); } }, 'Clear') : null,
    f.exclude.length ? h('div', { class: 'rchips', style: 'flex-basis:100%' }, h('span', { class: 'muted small' }, 'Excluding:'),
      f.exclude.map((sj) => h('span', { class: 'rchip' }, sj,
        h('button', { class: 'rx', 'aria-label': `Stop excluding ${sj}`, onclick: () => { f.exclude = f.exclude.filter((x) => x !== sj); render(); } }, '×')))) : null);
}

function addCustom() {
  const f: HTMLFormElement = h('form', {
    class: 'custom',
    onsubmit: (e: Event) => {
      e.preventDefault();
      const el = (n: string) => f.elements.namedItem(n) as HTMLInputElement;
      const code = el('code').value.trim().toUpperCase().replace(/\s+/g, ' ');
      if (!code) return;
      if (cat.courses[code] || plan.custom.some((c) => c.code === code)) { el('code').setCustomValidity('Already exists'); el('code').reportValidity(); return; }
      const cr = el('cr').value;
      mutate(() => {
        plan.custom.push({ code, title: el('title').value.trim() || '(no title)', credits: cr === '' ? 5 : +cr, ge: [], upperDivision: el('ud').checked, ...(cr === '' ? { assumedCredits: true } : {}) });
        ui.sel = code;
      });
    },
  },
    h('b', null, 'Add a course not in the list (GE courses, electives, transfer credit, etc.)'),
    h('div', { class: 'row' },
      h('input', { name: 'code', placeholder: 'e.g. ANTH 1', required: true, 'aria-label': 'Course code', oninput: (e: Event) => (e.target as HTMLInputElement).setCustomValidity('') }),
      h('input', { name: 'title', placeholder: 'Title', 'aria-label': 'Title' }),
      h('input', { name: 'cr', type: 'number', min: 0, max: 20, placeholder: 'Credits', 'aria-label': 'Credits', style: 'width:5.5em' }),
      h('label', null, h('input', { type: 'checkbox', name: 'ud' }), ' upper division'),
      h('button', { type: 'submit' }, 'Add')),
    h('p', { class: 'muted small' }, 'Leave credits blank if you don’t know — the course is counted at 5 and marked “?”.'));
  return f;
}

// ---------- requirements ----------

function optionsFor(r: ReqResult, done: Set<string>): { label: string; codes: string[] }[] {
  const eff = r.effective;
  if (eff.kind === 'oneOf') {
    return eff.options.flatMap((o) => {
      const miss = o.filter((c) => !done.has(c));
      return miss.length ? [{ label: o.join(' + ') + (miss.length < o.length ? `  (adds ${miss.join(' + ')})` : ''), codes: miss }] : [];
    });
  }
  return eligibleCodes(cat, plan, eff).filter((c) => !done.has(c)).sort(byCode)
    .map((c) => { const i = courseInfo(cat, plan, c); return { label: `${c} — ${i.title} (${i.credits} cr)`, codes: [c] }; });
}

function addControl(r: ReqResult, key: string, done: Set<string>) {
  if (r.ok) return null;
  const all = optionsFor(r, done);
  if (!all.length) return null;
  const st = (ui.pick[key] ??= { o: '', t: '' });
  // "Decide the course later": a placeholder for one course of this requirement.
  const later = takesPlaceholder(r.effective);
  const target = { for: 'requirement' as const, program: key.split(':')[0], req: r.req.id };
  // A long list of courses (e.g. upper-division electives) is browsed in the Courses tab instead.
  const browse = all.length > BROAD_POOL
    ? h('button', { class: 'small', onclick: () => browseRequirement(`${target.program}|${r.req.id}`) }, `Browse the ${all.length} courses`)
    : null;
  const opts = browse ? [] : all;
  if (browse && !later) return h('div', { class: 'addc' }, browse);
  if (st.o === 'later' && st.t !== '') {
    const pre = placeholderPrereqs(cat, plan, { id: 'preview', term: +st.t, credits: 0, ...target });
    const when = termLabel(cat, plan, +st.t);
    const preview = pre.broad
      ? h('div', { class: 'muted small' }, `Prerequisites vary by course: ${pre.ready.length} of ${pre.options} options have theirs met by ${when}.`)
      : pre.issue
        ? h('div', { class: 'flag small' }, `⚠ No option has its prerequisites met by ${when}. ${prereqSummary(pre)}.`)
        : h('div', { class: 'okt small' }, `${pre.ready.length + pre.unknown.length} of ${pre.options} options can be taken then.`);
    return addRow(r, st, opts, later, preview, browse, () => {
      const t = +st.t;
      ui.pick[key] = { o: '', t: st.t };
      mutate(() => { addPlaceholder(plan, { ...target, term: t, credits: defaultPlaceholderCredits(cat, plan, target) }); });
    });
  }
  const sel = st.o !== '' && st.o !== 'later' ? opts[+st.o] : null;
  let preview: HTMLElement | null = null;
  if (sel && st.t !== '') {
    // Check prerequisites as if the courses were placed in the chosen term.
    const saved: Record<string, number | undefined> = {};
    sel.codes.forEach((c) => { saved[c] = plan.placements[c]; plan.placements[c] = +st.t; });
    const bad = sel.codes.flatMap((c) => prereqGaps(cat, plan, c).map((g) => `${c}: needs ${g.hints.join(' or ')}`));
    sel.codes.forEach((c) => { if (saved[c] === undefined) delete plan.placements[c]; else plan.placements[c] = saved[c]!; });
    preview = bad.length ? h('div', { class: 'flag small' }, '⚠ If added there: ' + bad.join('; ')) : h('div', { class: 'okt small' }, 'No prerequisite problems in that term.');
  }
  return addRow(r, st, opts, later, preview, browse, sel && st.t !== '' ? () => {
    const codes = sel.codes.slice(), t = +st.t;
    ui.pick[key] = { o: '', t: st.t };
    mutate(() => codes.forEach((c) => { plan.placements[c] = t; }));
  } : null);
}

/** The option select, term select and "Add to plan" button of a requirement line. */
function addRow(r: ReqResult, st: { o: string; t: string }, opts: { label: string }[], later: boolean, preview: HTMLElement | null, browse: HTMLElement | null, add: (() => void) | null) {
  return h('div', { class: 'addc' },
    browse,
    h('select', { 'aria-label': 'Option for ' + r.req.label, onchange: (e: Event) => { st.o = (e.target as HTMLSelectElement).value; render(); } },
      h('option', { value: '' }, opts.length ? 'Choose an option…' : 'Plan it without a course…'),
      later ? h('option', { value: 'later', selected: st.o === 'later' }, 'Decide the course later (placeholder)') : null,
      opts.map((o, i) => h('option', { value: i, selected: st.o === String(i) }, o.label))),
    h('select', { 'aria-label': 'Term for ' + r.req.label, onchange: (e: Event) => { st.t = (e.target as HTMLSelectElement).value; render(); } },
      h('option', { value: '' }, 'Term…'), h('option', { value: PRE_START, selected: st.t === String(PRE_START) }, preStartLabel(cat, plan)),
      planTerms(cat, plan).map((T) => h('option', { value: T.index, selected: st.t === String(T.index) }, T.label))),
    h('button', { class: 'addb', disabled: !add, onclick: () => add?.() }, 'Add to plan'),
    preview);
}

type Status = 'ok' | 'pl' | 'no';
const mark = (s: Status) => h('span', { class: 'mk', 'aria-hidden': 'true', title: s === 'ok' ? 'Attained' : s === 'pl' ? 'Planned, not yet completed' : 'Not met' }, s === 'ok' ? '✓' : s === 'pl' ? '◐' : '○');

/** Courses counting toward a requirement, each removable unless it comes from exam credit or a test-out. */
function usedChips(r: ReqResult) {
  const codes = r.ok ? r.used : r.have.length ? r.have : r.used;
  if (!codes.length) return null;
  return h('div', { class: 'rchips' }, codes.map((c) => {
    const placed = plan.placements[c] !== undefined;
    const source = placed ? null : plan.testOuts.some((t) => t.code === c) ? 'test-out' : 'exam credit';
    return h('span', { class: 'rchip' + (placed ? '' : ' fixed') },
      h('button', { class: 'bn', onclick: () => selectCourse(c) }, c),
      placed ? h('button', { class: 'rx', 'aria-label': `Remove ${c} from plan`, title: 'Remove from plan', onclick: () => removeCourse(c) }, '×')
        : h('span', { class: 'muted' }, ' · ' + source));
  }));
}

function reqLine(r: ReqResult, att: ReqResult | undefined, key: string, done: Set<string>): HTMLElement {
  const attained = !!att?.ok;
  const e = r.effective;
  const unverified = r.req.unverified || e.unverified
    ? h('span', { class: 'pill draft', title: 'Generated from the catalog: the number required was not stated in a heading. Check the catalog page.' }, 'count not confirmed') : null;
  if (e.kind === 'group') {
    // A concentration/track: its own requirements, nested.
    const st: Status = r.ok ? (attained ? 'ok' : 'pl') : 'no';
    const kids = r.children ?? [];
    return h('li', { class: st }, mark(st), h('div', { class: 'slotb' },
      h('b', null, r.req.label + (r.chosen ? ` — ${r.chosen}` : '')), unverified,
      h('div', { class: 'muted small' }, `${kids.filter((c) => c.ok).length}/${kids.length} met`),
      h('ul', { class: 'reqs nested' }, kids.map((c, i) => reqLine(c, att?.children?.[i], `${key}:${c.req.id}`, done))),
      r.req.note ? h('div', { class: 'flag small' }, r.req.note) : null));
  }
  if (e.kind === 'count') {
    // A numeric rule: what it asks for, and what is counted so far.
    const st: Status = r.ok ? (attained ? 'ok' : 'pl') : 'no';
    const t = r.tally!;
    const what = e.match?.length ? e.match.map((m) => m.subject).join('/') + ' ' : '';
    const asks = [
      e.minCourses !== undefined ? `${e.minCourses} ${what}courses` : '',
      e.minCredits !== undefined ? `${e.minCredits} credits` : '',
      e.minUpper !== undefined ? `at least ${e.minUpper} upper-division` : '',
      e.minUpperCredits !== undefined ? `${e.minUpperCredits} upper-division credits` : '',
      e.maxLower !== undefined ? `no more than ${e.maxLower} lower-division count` : '',
    ].filter(Boolean).join(', ');
    const have = `So far: ${t.courses} course${t.courses === 1 ? '' : 's'} (${t.upper} upper-, ${t.lower} lower-division), ${t.credits} credits (${t.upperCredits} upper-division)`
      + (t.lowerDropped ? `; ${t.lowerDropped} more lower-division course${t.lowerDropped === 1 ? '' : 's'} not counted` : '') + '.';
    return h('li', { class: st }, mark(st), h('div', { class: 'slotb' },
      h('b', null, r.req.label), unverified,
      h('div', { class: 'small' }, asks + (e.match?.length || e.pool?.length ? '' : ' (from this program’s courses)')),
      h('div', { class: 'muted small' }, have),
      r.req.note ? h('div', { class: 'muted small' }, r.req.note) : null));
  }
  let txt = '';
  if (r.ok) txt = '';
  else if (e.kind === 'oneOf') txt = 'Options: ' + e.options.map((o) => o.join(' + ')).join('  |  ');
  else if (e.kind === 'pick') txt = `${r.count}/${e.count} chosen`;
  else if (e.kind === 'credits') txt = `${r.count}/${e.minCredits} credits`;
  else if (e.kind === 'allOf' && e.times) {
    txt = 'Missing: ' + r.missing.map((c) => {
      const need = e.times![c];
      return need ? `${c} (taken ${takeTerms(plan, c).length} of ${need} times; use “Take again” in its details)` : c;
    }).join(', ');
  } else txt = 'Missing: ' + r.missing.join(', ');
  const st: Status = r.ok ? (attained ? 'ok' : 'pl') : 'no';
  return h('li', { class: st }, mark(st), h('div', { class: 'slotb' },
    h('b', null, r.req.label + (r.chosen ? ` — ${r.chosen}` : '')), unverified, usedChips(r), placeholderChips(key, r), txt ? h('div', { class: 'muted small' }, txt) : null,
    addControl(r, key, done), r.req.note ? h('div', { class: 'flag small' }, r.req.note) : null));
}

/** Placeholders standing in for a requirement, as chips (click to open, × to remove). */
function placeholderChips(key: string, r: ReqResult) {
  const program = key.split(':')[0];
  const phs = (plan.placeholders ?? []).filter((p) => p.for === 'requirement' && p.program === program && (p.req === r.req.id || p.req === r.effective.id));
  if (!phs.length) return null;
  return h('div', { class: 'rchips' }, phs.map((p) => h('span', { class: 'rchip ph' },
    h('button', { class: 'bn', onclick: () => selectCourse('ph:' + p.id) }, `placeholder · ${termLabel(cat, plan, p.term)}`),
    h('button', { class: 'rx', 'aria-label': `Remove placeholder in ${termLabel(cat, plan, p.term)}`, onclick: () => removePlaceholderChip(p.id) }, '×'))));
}

/** "Plan a CC course in [term]": a GE placeholder. */
function gePlaceholderControl(ge: string) {
  return h('select', {
    class: 'small', 'aria-label': `Plan a ${ge} course`,
    onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value;
      if (v === '') return;
      mutate(() => { addPlaceholder(plan, { for: 'ge', ge, term: +v, credits: defaultPlaceholderCredits(cat, plan, { for: 'ge', ge }) }); });
    },
  }, h('option', { value: '' }, `Plan a ${ge} course in…`),
    h('option', { value: PRE_START }, preStartLabel(cat, plan)),
    planTerms(cat, plan).map((T) => h('option', { value: T.index }, T.label)));
}

function reqTab(body: HTMLElement, ev: Evaluation, att: Evaluation) {
  const g = cat.index.graduation;
  const lost = forfeits(ev);
  body.append(h('details', { open: true }, h('summary', null, 'Graduation credits'),
    h('p', null, h('b', null, att.total + ' attained'), ` (${ev.examCredits} exam + ${att.courseCredits} completed courses; through ${lastDoneLabel()})`),
    h('p', null, h('b', null, ev.total + ' with planned courses'), ` / ${g.minCredits} minimum`, ev.total >= g.minCredits ? ' — met on paper.' : ` — ${g.minCredits - ev.total} short.`),
    ev.assumedCredits.length ? h('p', { class: 'flag small' }, `${ev.assumedCredits.length} placed course(s) have assumed credits (marked “?”) — total may be off.`) : null,
    lost.length ? h('p', { class: 'flag small' }, 'Exam credit forfeited by courses in your plan: ' + lost.map((a) => `${a.exam.name} (by ${a.forfeitedBy.join(', ')})`).join('; ') + '. See Warnings.') : null,
    Object.keys(ev.exams.capped).length ? h('p', { class: 'muted small' }, 'Exam credit capped per subject area: ' + Object.entries(ev.exams.capped).map(([grp, [raw, cap]]) => `${grp} ${raw} → ${cap}`).join(', ') + '.') : null));

  if (!ev.programs.length) body.append(h('p', { class: 'welcome' }, 'No major or minor chosen — add one in the Plan tab.'));
  ev.programs.forEach((pr, k) => {
    const ap = att.programs[k];
    const order = pr.results.map((r, i) => ({ r, a: ap.results[i], i }))
      .sort((x, y) => (x.r.ok ? (x.a.ok ? 2 : 1) : 0) - (y.r.ok ? (y.a.ok ? 2 : 1) : 0) || x.i - y.i);
    const prog = pr.program;
    const kind = pr.program.type === 'minor' ? ' minor' : '';
    if (!pr.results.length) { // Undeclared: nothing to track beyond GE and credits
      body.append(h('details', { open: true }, h('summary', null, prog.name), (prog.notes ?? []).map((n) => h('p', { class: 'muted small' }, n))));
      return;
    }
    body.append(h('details', { open: true },
      h('summary', null, `${pr.program.name}${kind}  (${ap.results.filter((r) => r.ok).length} attained · ${pr.results.filter((r) => r.ok).length} with plan / ${pr.results.length})`),
      prog.status === 'draft' ? h('div', { class: 'warn ovr small' }, 'Generated automatically from the catalog and not yet reviewed — check it against ',
        prog.source ? h('a', { href: prog.source, target: '_blank', rel: 'noopener' }, 'the catalog page') : 'the catalog', '.') : null,
      h('ul', { class: 'reqs' }, order.map(({ r, a }) => reqLine(r, a, `${prog.id}:${r.req.id}`, ev.done))),
      (prog.unchecked ?? []).map((n) => h('p', { class: 'flag small' }, n, prog.source ? [' ', h('a', { href: prog.source, target: '_blank', rel: 'noopener' }, 'See the catalog.')] : null)),
      (prog.notes ?? []).map((n) => h('p', { class: 'muted small' }, n))));
  });

  if (ev.ud) {
    const u = ev.ud;
    body.append(h('details', { open: true }, h('summary', null, 'Upper-division credits across programs'),
      u.perProgram.map((p) => h('p', null, `${p.program.name}: `, h('b', null, p.credits), ` UD credits counted (need ${p.need})`)),
      h('p', null, 'Distinct UD credits across all: ', h('b', null, u.distinct), ` of ${u.needDistinct} needed; ${u.shared} credits appear in more than one program.`),
      h('p', { class: u.ok ? 'okt' : 'flag' }, u.ok ? 'Looks sufficient if shared upper-division courses can only count once toward these minimums.' : 'Shortfall if shared upper-division courses can only count once toward these minimums.'),
      h('p', { class: 'muted small' }, 'Sharing rules vary by program; verify with an advisor.')));
  }

  const geMet = cat.index.ge.filter((a) => ev.ge[a.code]?.length).length;
  body.append(h('details', { open: true }, h('summary', null, `General Education and university requirements  (${geMet}/${cat.index.ge.length})`),
    h('ul', { class: 'reqs' }, cat.index.ge.map((a) => {
      const have = ev.ge[a.code] ?? [], ha = att.ge[a.code] ?? [];
      const st: Status = ha.length ? 'ok' : have.length ? 'pl' : 'no';
      return h('li', { class: st }, mark(st), h('div', null, h('b', null, `${a.code} — ${a.name}`),
        h('div', { class: 'muted small' }, have.length ? (ha.length ? 'Attained: ' + ha.join(', ') : 'Planned: ' + have.join(', '))
          : viaMajor(a.code) ?? geHint(a.code)),
        !have.length && !viaMajor(a.code) && !NON_COURSE_GE.has(a.code)
          ? h('div', { class: 'row' }, h('button', { class: 'small', onclick: () => { ui.facets = { ...emptyFacets(), ge: a.code }; ui.q = ''; ui.sel = null; setTab('bank'); } }, `Find ${a.code} courses`),
            gePlaceholderControl(a.code)) : null,
        have.some((x) => x.endsWith('(not chosen yet)')) ? h('div', { class: 'muted small' }, 'Prerequisites vary by course.') : null,
        MANUAL_LABEL[a.code] && !have.length ? h('button', { class: 'small', onclick: () => mutate(() => { plan.manualGe = [...new Set([...plan.manualGe, a.code])]; }) }, MANUAL_LABEL[a.code].replace('Marked', 'Mark')) : null));
    })),
    h('p', { class: 'muted small' }, 'A course counts for an area only if it is tagged. ✓ = attained, ◐ = planned only, ○ = not met.')));
}

function geHint(ge: string): string {
  if (ge === 'CORE') return 'Comes from your college’s core course: choose your college in the Plan tab.';
  if (ge === 'DC') return 'Comes from your major’s Disciplinary Communication requirement.';
  if (ge === 'ELWR' || ge === 'AHI') return 'Met by an exam, a course, or marking it satisfied.';
  return 'Any course carrying this area in the catalog counts once it’s in your plan.';
}

/** "Met by your major's requirement: …" for a GE area that a major on the plan satisfies. */
function viaMajor(ge: string): string | null {
  const reqs = majorGeRequirements(cat, plan, ge);
  return reqs.length ? 'Met by completing your major’s requirement: ' + reqs.map((r) => `${r.label} (${r.program})`).join('; ') + '.' : null;
}

function lastDoneLabel() {
  if (plan.lastCompleted < PRE_START) return 'nothing yet';
  return termLabel(cat, plan, plan.lastCompleted);
}

// ---------- warnings ----------

function warnTab(body: HTMLElement, ev: Evaluation, iss: PrereqIssue[]) {
  const lost = forfeits(ev);
  const redundant = ev.exams.redundantTestOuts;
  if (!iss.length && !lost.length && !redundant.length && !load.length && !phIssues.length) body.append(h('p', null, 'No problems found in the current plan.'));
  for (const x of phIssues) {
    const where = termLabel(cat, plan, x.ph.term);
    body.append(h('div', { class: 'warn' + (x.overridden || x.kind === 'orphan' ? ' ovr' : '') },
      h('div', { class: 'wh' }, h('button', { class: 'bn', onclick: () => selectCourse('ph:' + x.ph.id) }, h('b', null, 'Placeholder: ' + placeholderLabel(cat, plan, x.ph))),
        ' in ', where, x.overridden ? h('span', { class: 'pill' }, 'override noted') : null),
      h('div', { class: 'small' }, x.kind === 'prereq' ? `No option has its prerequisites met by ${where}. ${x.text}.` : x.text),
      x.kind === 'prereq' ? h('label', { class: 'small' }, h('input', {
        type: 'checkbox', checked: x.overridden,
        onchange: (e: Event) => mutate(() => { plan.prereqOverrides['placeholder:' + x.ph.id] = (e.target as HTMLInputElement).checked; }),
      }), ' I have permission / an override for this') : null,
      h('div', { class: 'row' }, h('button', { onclick: () => removePlaceholderChip(x.ph.id) }, 'Remove placeholder'))));
  }
  for (const x of load) {
    const codes = Object.keys(plan.placements).filter((c) => plan.placements[c] === x.term).sort(byCode);
    body.append(h('div', { class: 'warn' + (x.overridden ? ' ovr' : '') },
      h('div', { class: 'wh' }, h('b', null, termLabel(cat, plan, x.term)), `: ${x.credits} credits, ${loadText(x)}`, x.overridden ? h('span', { class: 'pill' }, 'acknowledged') : null),
      h('div', { class: 'small' }, codes.map((c) => `${c} (${courseInfo(cat, plan, c).credits})`).join(', ')),
      cat.index.termLoad?.note ? h('div', { class: 'muted small' }, cat.index.termLoad.note) : null,
      h('label', { class: 'small' }, h('input', {
        type: 'checkbox', checked: x.overridden,
        onchange: (e: Event) => mutate(() => {
          const on = (e.target as HTMLInputElement).checked;
          const o = { ...plan.loadOverrides };
          if (on) o[x.term] = true; else delete o[x.term];
          if (Object.keys(o).length) plan.loadOverrides = o; else delete plan.loadOverrides;
        }),
      }), x.kind === 'over' ? ' I have approval for this load' : ' This light load is intentional')));
  }
  for (const c of redundant) {
    body.append(h('div', { class: 'warn ovr' },
      h('div', { class: 'wh' }, h('b', null, c), ' is already satisfied by a test-out'),
      h('div', { class: 'small' }, 'You tested out of this course, so you don’t need to take it.'),
      h('div', { class: 'row' }, h('button', { onclick: () => removeCourse(c) }, `Remove ${c} from plan`))));
  }
  for (const a of lost) {
    body.append(h('div', { class: 'warn' },
      h('div', { class: 'wh' }, h('b', null, `${a.exam.name} (${a.entry.score})`), ' credit is forfeited'),
      h('div', { class: 'small' }, `Your plan includes ${a.forfeitedBy.join(', ')}, which this exam already counts as. Taking it cancels the exam’s ${a.rule?.credits ?? 0} credits, its course equivalencies (${a.rule?.covers.join(', ')}) and its GE credit. Remove the course from your plan unless you mean to retake it.`),
      h('div', { class: 'row' }, a.forfeitedBy.map((c) => h('button', { onclick: () => mutate(() => { delete plan.placements[c]; }) }, `Remove ${c} from plan`)))));
  }
  for (const x of iss) {
    body.append(h('div', { class: 'warn' + (x.overridden ? ' ovr' : '') },
      h('div', { class: 'wh' }, h('button', { class: 'bn', onclick: () => selectCourse(x.code) }, h('b', null, x.code)),
        ' in ', termLabel(cat, plan, x.term), x.overridden ? h('span', { class: 'pill' }, 'override noted') : null),
      x.gaps.map((g) => h('div', { class: 'small' }, 'Needs one of: ', g.hints.join(', or '), g.concurrentOK ? ' (concurrent allowed)' : '')),
      h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: x.overridden, onchange: (e: Event) => mutate(() => { plan.prereqOverrides[x.code] = (e.target as HTMLInputElement).checked; }) }),
        ' I have permission / an override for this')));
  }
  body.append(h('p', { class: 'muted small' }, 'Checks use catalog prerequisite data. Not checked: placement scores, class standing, major restrictions, grade minimums, and when each course is offered. Courses whose prerequisites aren’t loaded are never flagged.'));
}

// ---------- plan settings ----------

function planTab(body: HTMLElement, ev: Evaluation) {
  const startTerms = cat.index.terms.names.filter((n) => n !== cat.index.terms.summer);

  body.append(h('details', { open: true }, h('summary', null, 'Plan'),
    h('label', { class: 'row' }, 'Name ', h('input', { type: 'text', value: plan.name, onchange: (e: Event) => mutate(() => { plan.name = (e.target as HTMLInputElement).value.trim() || 'My plan'; }) })),
    h('div', { class: 'row' },
      h('button', { onclick: () => download(plan) }, 'Export plan (.json)'),
      h('button', { onclick: () => onClose() }, 'Close plan')),
    h('p', { class: 'muted small' }, 'Your plan is saved in this browser as you work. Export it to back it up or move it to another device. “Close plan” returns to the start screen, where you can continue this plan, start a new one, or open a file.')));

  body.append(h('details', { open: true }, h('summary', null, 'Programs'), programPicker(cat, plan, mutate, ui.programSearch, render)));
  if (cat.index.colleges?.length) body.append(h('details', { open: true }, h('summary', null, 'College'), collegePicker(cat, plan, mutate)));

  body.append(h('details', { open: true }, h('summary', null, 'Progress so far'),
    h('p', null, 'Completed through: ', h('b', null, lastDoneLabel())),
    h('p', { class: 'muted small' }, 'Worked out from today’s date and your start term: courses in terms that have ended count as attained; later ones count as planned.')));

  body.append(h('details', { open: true }, h('summary', null, 'Timeline'),
    h('div', { class: 'row' },
      h('label', null, 'Start ', h('select', { onchange: (e: Event) => mutate(() => { plan.start.term = (e.target as HTMLSelectElement).value; }) },
        startTerms.map((t) => h('option', { selected: plan.start.term === t }, t)))),
      h('input', { type: 'number', value: plan.start.year, min: 2000, max: 2100, style: 'width:5.5em', 'aria-label': 'Start year', onchange: (e: Event) => mutate(() => { plan.start.year = +(e.target as HTMLInputElement).value || plan.start.year; }) })),
    h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: plan.summers, onchange: (e: Event) => mutate(() => { plan.summers = (e.target as HTMLInputElement).checked; }) }), ' Include summer terms'),
    h('div', { class: 'row' }, h('span', null, plan.termCount + ' terms'),
      h('button', { onclick: () => mutate(() => { if (plan.termCount < 40) plan.termCount++; }) }, '+ Add term'),
      h('button', {
        onclick: () => {
          const last = plan.termCount - 1;
          if (Object.values(plan.placements).some((v) => v === last)) { ui.message = { text: 'The last term has courses — move them first.', error: true }; render(); return; }
          mutate(() => { if (plan.termCount > 1) plan.termCount--; });
        },
      }, '− Remove last')),
    h('p', { class: 'muted small' }, 'Changing the start or summers relabels terms; courses stay in the same slot. Term offerings aren’t loaded, so nothing checks when a course runs.')));

  body.append(h('details', { open: true }, h('summary', null, 'Exam credit'),
    examEditor(cat, plan, mutate, ui.pendingExam, render, ev.exams)));
  body.append(h('details', { open: true }, h('summary', null, 'Test-outs'),
    testOutEditor(cat, plan, mutate, ev.exams.redundantTestOuts)));

  body.append(h('details', { open: true }, h('summary', null, 'Writing and American History requirements'), universityReqToggles(cat, plan, mutate)));

  body.append(h('details', { open: true }, h('summary', null, 'GE areas satisfied some other way'),
    tagButtons(cat, plan.manualGe, (t) => mutate(() => { plan.manualGe = toggle(plan.manualGe, t); })),
    h('p', { class: 'muted small' }, 'For transfer work or other credit that covers an area without a course in the plan.')));
}
