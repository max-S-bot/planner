// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCatalog } from '../src/catalog';
import { courseInfo } from '../src/engine/courses';
import type { Catalog, Plan } from '../src/types';
import { showPlanner } from '../src/ui/planner';
import { showWelcome } from '../src/ui/welcome';

const DIR = path.join(__dirname, '../public/data/ucsc/2026-27/');
let cat: Catalog;
beforeAll(async () => {
  cat = await loadCatalog(DIR, async (f) => JSON.parse(fs.readFileSync(f, 'utf8')));
});
beforeEach(() => {
  // Completed terms follow the date: pin it to before Fall 2026 ends (only the summer before it has).
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 27));
  window.scrollTo = () => {}; // jsdom has no layout
  // jsdom has no object URLs. Kept for the whole file: download() revokes its URL a second later.
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script'));
  localStorage.clear();
});

afterEach(() => { vi.useRealTimers(); });

const byText = <T extends HTMLElement>(sel: string, text: string) =>
  [...document.querySelectorAll<T>(sel)].find((e) => e.textContent!.trim().includes(text))!;
function choose(select: HTMLSelectElement, value: string) {
  select.value = value;
  select.dispatchEvent(new Event('change'));
}
function search(type: 'majors' | 'minors', query: string) {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="Search ${type}"]`)!;
  input.value = query;
  input.dispatchEvent(new Event('input'));
}
function addProgram(query: string, name: string, type: 'majors' | 'minors' = 'majors') {
  search(type, query);
  document.querySelector<HTMLButtonElement>(`button[aria-label="Add ${name}"]`)!.click();
}
function check(label: string) {
  const input = byText<HTMLLabelElement>('label', label).querySelector('input')!;
  input.checked = !input.checked;
  input.dispatchEvent(new Event('change'));
}

describe('start screen', () => {
  it('creates a plan with a major and an exam score', () => {
    let opened: Plan | null = null;
    showWelcome(document.getElementById('welcome')!, cat, null, (p) => { opened = p; });
    byText<HTMLButtonElement>('button', 'Start new plan').click();
    const create = byText<HTMLButtonElement>('button', 'Create plan');
    expect(create.disabled).toBe(true);

    addProgram('applied math', 'Applied Mathematics B.S.');
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="College"]')!, 'crown');
    expect(document.getElementById('welcome')!.textContent).toContain('Adds CRWN 1A (summer before you start) and CRWN 1');
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="AP exam to add"]')!, 'ap-mathematics-calculus-bc');
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="Score for AP Mathematics: Calculus BC"]')!, '4');
    expect(document.getElementById('welcome')!.textContent).toContain('8 credits · counts as MATH 11A, MATH 11B, MATH 19A, MATH 19B');
    byText<HTMLButtonElement>('button', 'Add').click();

    check('CSE 20 — Beginning Programming in Python'); // one-click known test-out
    const to = document.querySelector<HTMLInputElement>('input[aria-label="Course tested out of"]')!; // "Other course…"
    to.value = 'math  3';
    byText<HTMLButtonElement>('button', 'Add test-out').click();

    check('Entry Level Writing Requirement already satisfied');
    check('American History and Institutions already satisfied');

    byText<HTMLButtonElement>('button', 'Create plan').click();
    expect(opened).not.toBeNull();
    expect(opened!.programs.map((p) => p.id)).toEqual(['am-bs']);
    expect(opened!.exams).toEqual([{ exam: 'ap-mathematics-calculus-bc', score: 4 }]);
    expect(opened!.testOuts).toEqual([{ code: 'CSE 20' }, { code: 'MATH 3' }]);
    expect(opened!.college).toBe('crown');
    expect(opened!.manualGe).toEqual(['ELWR', 'AHI']);
    expect(opened!.placements).toEqual({ 'CRWN 1A': -1, 'CRWN 1': 0 });
  });

  it('searches majors and minors separately', () => {
    showWelcome(document.getElementById('welcome')!, cat, null, () => {});
    byText<HTMLButtonElement>('button', 'Start new plan').click();
    const names = () => [...document.querySelectorAll('.progsec .bank .bi b')].map((b) => b.textContent!);
    search('majors', 'math');
    expect(names().length).toBeGreaterThan(0);
    expect(names().some((n) => /minor/i.test(n))).toBe(false);
    search('majors', '');
    search('minors', 'statistics');
    expect(names()).toContain('Statistics');
    expect(names().some((n) => /B\.[AS]\./.test(n))).toBe(false);
    addProgram('statistics', 'Statistics', 'minors');
    const [majors, minors] = document.querySelectorAll('.progsec');
    expect(majors.textContent).toContain('No major chosen yet');
    expect(minors.querySelector('.exams')!.textContent).toContain('Statistics');
  });

  it('creates a plan for an undeclared student', () => {
    let opened: Plan | null = null;
    showWelcome(document.getElementById('welcome')!, cat, null, (p) => { opened = p; });
    byText<HTMLButtonElement>('button', 'Start new plan').click();
    byText<HTMLButtonElement>('button', 'I haven’t declared a major yet').click();
    expect(byText<HTMLButtonElement>('button', 'Create plan').disabled).toBe(false);
    expect(document.querySelector('button[aria-label="Remove Undeclared"]')).not.toBeNull();
    expect([...document.querySelectorAll('button')].some((b) => b.textContent === 'I haven’t declared a major yet')).toBe(false);
    byText<HTMLButtonElement>('button', 'Create plan').click();
    expect(opened!.programs.map((p) => p.id)).toEqual(['undeclared']);
    showPlanner(cat, opened!, () => {});
    expect(document.getElementById('panel')!.textContent).toContain('No major chosen yet');
  });

  it('reports a bad plan file without leaving the start screen', async () => {
    showWelcome(document.getElementById('welcome')!, cat, null, () => { throw new Error('should not open'); });
    const input = document.getElementById('openfile') as HTMLInputElement;
    const file = new File(['{"nope":1}'], 'bad.json');
    Object.defineProperty(file, 'text', { value: async () => '{"nope":1}' }); // jsdom's File lacks text()
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector('[role=alert]')!.textContent).toContain('Not a plan file');
  });
});

describe('planner', () => {
  it('renders, saves changes, and flags exam forfeits', () => {
    const plan: Plan = JSON.parse(JSON.stringify({
      format: 'degree-planner-plan', version: 3, name: 'Test', catalog: { school: 'ucsc', year: '2026-27' },
      programs: [{ id: 'am-bs', choices: {} }], start: { term: 'Fall', year: 2026 }, summers: false, termCount: 12,
      lastCompleted: -2, placements: { 'MATH 19A': 0 }, custom: [], geOverrides: {}, prereqOverrides: {},
      exams: [{ exam: 'ap-mathematics-calculus-bc', score: 5 }], testOuts: [], manualGe: [],
    }));
    let closed = false;
    showPlanner(cat, plan, () => { closed = true; });
    expect(document.getElementById('timeline')!.textContent).toContain('Fall 2026');
    // The forfeit, plus Fall 2026's 5 credits being below full-time.
    expect(byText('button', 'Warnings').textContent).toContain('(2)');

    byText<HTMLButtonElement>('button', 'Warnings').click();
    expect(document.getElementById('panel')!.textContent).toContain('credit is forfeited');
    expect(document.getElementById('panel')!.textContent).toContain('Fall 2026: 5 credits, below full-time (12 credits)');
    byText<HTMLButtonElement>('button', 'Remove MATH 19A from plan').click();
    expect(plan.placements['MATH 19A']).toBeUndefined();
    expect(JSON.parse(localStorage.getItem('degree-planner:plan')!).placements).toEqual({});

    byText<HTMLButtonElement>('button', 'Plan').click();
    addProgram('statistics', 'Statistics', 'minors');
    expect(plan.programs.map((p) => p.id)).toEqual(['am-bs', 'stat-minor']);
    byText<HTMLButtonElement>('button', 'Close plan').click();
    expect(closed).toBe(true);
  });

  const basePlan = (): Plan => ({
    format: 'degree-planner-plan', version: 3, name: 'T', catalog: { school: 'ucsc', year: '2026-27' },
    programs: [{ id: 'am-bs', choices: {} }], start: { term: 'Fall', year: 2026 }, summers: false, termCount: 12,
    lastCompleted: -2, placements: { 'MATH 19A': 0, 'MATH 19B': 1 }, custom: [], geOverrides: {}, prereqOverrides: {},
    exams: [], testOuts: [], manualGe: [],
  });

  it('removes a course from the Requirements tab, with undo', () => {
    const plan = basePlan();
    showPlanner(cat, plan, () => {});
    document.querySelector<HTMLButtonElement>('button[aria-label="Remove MATH 19A from plan"]')!.click();
    expect(plan.placements['MATH 19A']).toBeUndefined();
    expect(document.getElementById('panel')!.textContent).toContain('Removed MATH 19A (Fall 2026)');
    byText<HTMLButtonElement>('#panel button', 'Undo').click();
    expect(plan.placements['MATH 19A']).toBe(0);
  });

  it('removes a course dragged off the timeline, but moves it when dropped on a term', () => {
    const plan = basePlan();
    showPlanner(cat, plan, () => {});
    const drag = (code: string, target: Element) => {
      const chip = [...document.querySelectorAll('.chip')].find((c) => c.querySelector('.cc')!.textContent === code)!;
      const dt = { data: '', setData(_: string, v: string) { this.data = v; }, getData() { return this.data; }, effectAllowed: '' };
      const ev = (type: string) => Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: dt });
      chip.dispatchEvent(ev('dragstart'));
      expect(document.body.classList.contains('dragging')).toBe(true);
      target.dispatchEvent(ev('drop'));
    };
    drag('MATH 19B', document.querySelectorAll('.qcol')[3]); // onto a term (index 2 = Spring 2027)
    expect(plan.placements['MATH 19B']).toBe(2);
    expect(document.body.classList.contains('dragging')).toBe(false);
    drag('MATH 19B', document.getElementById('panel')!); // off the timeline
    expect(plan.placements['MATH 19B']).toBeUndefined();
  });

  it('places a course dragged from the Courses tab onto a term, and ignores drops elsewhere', () => {
    const plan = basePlan();
    showPlanner(cat, plan, () => {});
    byText<HTMLButtonElement>('#panel .tabs button', 'Courses').click();
    const dt = { data: '', setData(_: string, v: string) { this.data = v; }, getData() { return this.data; }, effectAllowed: '' };
    const ev = (type: string) => Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: dt });
    const row = () => [...document.querySelectorAll('#panel .bank li')].find((li) => li.querySelector('.bn b')!.textContent === 'AM 10')!;
    row().dispatchEvent(ev('dragstart'));
    expect(document.body.classList.contains('dragging')).toBe(false); // no "drop here to remove" bar
    document.getElementById('panel')!.dispatchEvent(ev('drop'));
    expect(plan.placements['AM 10']).toBeUndefined();
    row().dispatchEvent(ev('dragstart'));
    document.querySelectorAll('.qcol')[2].dispatchEvent(ev('drop')); // index 1 = Winter 2027
    expect(plan.placements['AM 10']).toBe(1);
  });

  it('downloads the plan from the button next to the save status', () => {
    showPlanner(cat, basePlan(), () => {});
    const btn = byText<HTMLButtonElement>('#savemsg button', 'Download');
    expect(document.getElementById('savemsg')!.textContent).toContain('Saved in this browser');
    const clicks: string[] = [];
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { clicks.push(this.download); };
    try { btn.click(); } finally { HTMLAnchorElement.prototype.click = orig; }
    expect(clicks).toEqual(['T.json']);
  });

  it('warns about an overloaded term, and the warning can be acknowledged', () => {
    const plan = basePlan();
    Object.assign(plan.placements, { 'MATH 19A': 0, 'HIS 2A': 0, 'CSE 20': 0, 'LING 80D': 0 }); // 20 credits in Fall, no prereq problems
    plan.placements['MATH 19B'] = 1;
    Object.assign(plan.placements, { 'MATH 21': 1, 'CSE 30': 1 }); // 15 in Winter: fine
    showPlanner(cat, plan, () => {});
    const fall = document.querySelectorAll('.qcol')[1].querySelector('header')!;
    expect(fall.textContent).toContain('⚠ 20 cr');
    byText<HTMLButtonElement>('#panel .tabs button', 'Warnings').click();
    expect(byText('button', 'Warnings').textContent).toContain('(1)');
    expect(document.getElementById('panel')!.textContent).toContain('Fall 2026: 20 credits, over the usual 19-credit limit');
    const box = byText<HTMLLabelElement>('#panel label', 'I have approval for this load').querySelector('input')!;
    box.checked = true; box.dispatchEvent(new Event('change'));
    expect(plan.loadOverrides).toEqual({ 0: true });
    expect(byText('button', 'Warnings').textContent).not.toContain('(');
    expect(document.querySelectorAll('.qcol')[1].querySelector('header')!.textContent).not.toContain('⚠');
  });

  it('takes a repeatable course again, and removes just one take', () => {
    const plan = basePlan();
    plan.placements['CRSN 55'] = 0;
    showPlanner(cat, plan, () => {});
    const chips = () => [...document.querySelectorAll('.chip')].filter((c) => c.querySelector('.cc')!.textContent!.startsWith('CRSN 55'));
    (chips()[0] as HTMLElement).click(); // open its details
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="Take CRSN 55 again"]')!, '2');
    expect(plan.extraPlacements).toEqual({ 'CRSN 55': [2] });
    expect(chips().map((c) => c.querySelector('.cc')!.textContent)).toEqual(['CRSN 55', 'CRSN 55 (2nd)']);
    const dt = { data: '', setData(_: string, v: string) { this.data = v; }, getData() { return this.data; }, effectAllowed: '' };
    const ev = (type: string) => Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: dt });
    chips()[1].dispatchEvent(ev('dragstart'));
    document.getElementById('panel')!.dispatchEvent(ev('drop')); // drag the second take off
    expect(plan.placements['CRSN 55']).toBe(0);
    expect(plan.extraPlacements).toBeUndefined();
    expect(chips()).toHaveLength(1);
  });

  it('lists IB Higher Level exams with a 1–7 score and the UC IB policy note', () => {
    showPlanner(cat, basePlan(), () => {});
    byText<HTMLButtonElement>('#panel .tabs button', 'Plan').click();
    const ap = document.querySelector<HTMLSelectElement>('select[aria-label="AP exam to add"]')!;
    expect([...ap.options].every((o) => !o.value || o.value.startsWith('ap-'))).toBe(true);
    const sel = document.querySelector<HTMLSelectElement>('select[aria-label="IB exam to add"]')!;
    expect([...sel.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['IB Higher Level', 'IB Diploma']);
    expect([...sel.options].some((o) => o.value.startsWith('ap-'))).toBe(false);
    choose(sel, 'ib-hl-biology');
    const score = document.querySelector<HTMLSelectElement>('select[aria-label="Score for IB HL Biology"]')!;
    expect([...score.options].map((o) => o.value).filter(Boolean)).toEqual(['7', '6', '5', '4', '3', '2', '1']);
    expect(document.getElementById('panel')!.textContent).toContain('UC grants credit only for IB Higher Level exams with a score of 5, 6 or 7');
  });

  it('adds a requirement placeholder, then replaces it with a chosen course', () => {
    const plan = basePlan(); // AM B.S.
    showPlanner(cat, plan, () => {});
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="Option for Capstone: AM 170B or AM 195"]')!, 'later');
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="Term for Capstone: AM 170B or AM 195"]')!, '8');
    expect(document.getElementById('panel')!.textContent).toContain('No option has its prerequisites met by');
    document.querySelector('select[aria-label="Term for Capstone: AM 170B or AM 195"]')!.closest('.addc')!.querySelector<HTMLButtonElement>('button')!.click();
    expect(plan.placeholders).toEqual([{ id: 'ph1', term: 8, credits: 5, for: 'requirement', program: 'am-bs', req: 'cap2' }]);
    const chip = document.querySelector<HTMLElement>('.chip.ph')!;
    expect(chip.textContent).toContain('Capstone: AM 170B or AM 195');
    expect(byText('button', 'Warnings').textContent).toMatch(/\(\d+\)/); // the all-options-blocked warning
    chip.click(); // open its details
    expect(document.querySelector('#panel .detail')!.textContent).toContain('Needs AM 112 and AM 147 and AM 170A');
    document.querySelector<HTMLButtonElement>('button[aria-label="Choose AM 195"]')!.click();
    expect(plan.placements['AM 195']).toBe(8);
    expect(plan.placeholders).toBeUndefined();
    expect(document.querySelector('.chip.ph')).toBeNull();
  });

  it('removes a dragged-off placeholder, with undo; GE placeholders ignore prerequisites', () => {
    const plan = basePlan();
    showPlanner(cat, plan, () => {});
    const before = byText('button', 'Warnings').textContent;
    // Fall 2026 (term 0) is already a light term, so the only change is GE, not a new warning.
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="Plan a CC course"]')!, '0');
    expect(plan.placeholders).toEqual([{ id: 'ph1', term: 0, credits: 5, for: 'ge', ge: 'CC' }]);
    expect(byText('button', 'Warnings').textContent).toBe(before);
    document.querySelector<HTMLElement>('.chip.ph')!.click();
    expect(document.querySelector('#panel .detail')!.textContent).toContain('Prerequisites vary by course');
    const dt = { data: '', setData(_: string, v: string) { this.data = v; }, getData() { return this.data; }, effectAllowed: '' };
    const ev = (type: string) => Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: dt });
    document.querySelector('.chip.ph')!.dispatchEvent(ev('dragstart'));
    document.getElementById('summary')!.dispatchEvent(ev('drop'));
    expect(plan.placeholders).toBeUndefined();
    byText<HTMLButtonElement>('#panel button', 'Undo').click();
    expect(plan.placeholders).toHaveLength(1);
  });

  it('browses a long elective list in the Courses tab instead of a dropdown', () => {
    showPlanner(cat, basePlan(), () => {}); // AM B.S.
    const row = [...document.querySelectorAll('#panel li')].find((li) => li.querySelector('b')?.textContent?.startsWith('Upper-division electives'))!;
    expect(row.querySelector('select')!.options.length).toBe(2); // only "plan it without a course" and the placeholder
    [...row.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Browse the'))!.click();
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Filter by requirement"]')!.value).toBe('am-bs|udel');
    const listed = [...document.querySelectorAll('#panel .bank .bn b')].map((b) => b.textContent!);
    expect(listed.length).toBeGreaterThan(8);
    expect(listed.every((c) => +/\d+/.exec(c)![0] >= 100)).toBe(true); // all upper-division or graduate
    expect(listed).toContain('AM 107');
    expect(document.getElementById('panel')!.textContent).toContain('courses that count toward it');
    const filterOptions = [...document.querySelectorAll<HTMLOptionElement>('select[aria-label="Filter by requirement"] option')].map((o) => o.value);
    expect(filterOptions).toEqual(['', 'am-bs|ldel', 'am-bs|udel']); // short lists like the capstone aren't in the filter
    // Short lists keep their dropdown.
    byText<HTMLButtonElement>('#panel .tabs button', 'Requirements').click();
    const cap = document.querySelector<HTMLSelectElement>('select[aria-label="Option for Capstone: AM 170B or AM 195"]')!;
    expect(cap.options.length).toBe(4);
  });

  it('removes a focused course with the Delete key', () => {
    const plan = basePlan();
    showPlanner(cat, plan, () => {});
    const chip = [...document.querySelectorAll('.chip')].find((c) => c.querySelector('.cc')!.textContent === 'MATH 19A')!;
    chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(plan.placements['MATH 19A']).toBeUndefined();
  });

  it('filters the course list by subject, number, level and GE', () => {
    showPlanner(cat, basePlan(), () => {});
    byText<HTMLButtonElement>('#panel .tabs button', 'Courses').click();
    const sel = (label: string) => document.querySelector<HTMLSelectElement>(`#panel select[aria-label="${label}"]`)!;
    const num = (label: string, v: string) => {
      const i = document.querySelector<HTMLInputElement>(`#panel input[aria-label="${label}"]`)!;
      i.value = v; i.dispatchEvent(new Event('change'));
    };
    const listed = () => [...document.querySelectorAll('#panel .bank .bn b')].map((b) => b.textContent!);

    const level = (label: string) => {
      const box = byText<HTMLLabelElement>('#panel .levels label', label).querySelector('input')!;
      box.checked = !box.checked; box.dispatchEvent(new Event('change'));
    };
    // All three levels are on by default; unchecking lower and graduate leaves upper division.
    choose(sel('Filter by subject'), 'AM');
    level('Lower div');
    level('Graduate');
    const am = listed();
    expect(am.length).toBeGreaterThan(5);
    expect(am.every((c) => /^AM 1\d\d/.test(c))).toBe(true);
    level('Lower div');
    level('Graduate');

    // One number finds every course with that number part: MATH 19A and 19B, not 190.
    choose(sel('Filter by subject'), 'MATH');
    num('Course number', '19');
    expect(listed().sort()).toEqual(['MATH 19A', 'MATH 19B']);

    choose(sel('Filter by subject'), '');
    num('Course number', '');
    choose(sel('Filter by GE area'), 'CC');
    const cc = listed();
    expect(cc.length).toBeGreaterThan(5);
    expect(cc.every((c) => (cat.courses[c]?.ge ?? []).includes('CC'))).toBe(true);

    choose(sel('Filter by GE area'), '*');
    const anyGe = listed();
    expect(anyGe.every((c) => courseInfo(cat, basePlan(), c).ge.length > 0)).toBe(true);
    choose(sel('Filter by GE area'), 'CC');

    // Exclude subjects from the GE results, then undo one exclusion with its chip.
    const subjOf = (c: string) => c.split(' ')[0];
    const [first, second] = [...new Set(cc.map(subjOf))];
    choose(sel('Exclude a subject'), first);
    choose(sel('Exclude a subject'), second);
    expect(listed().some((c) => [first, second].includes(subjOf(c)))).toBe(false);
    document.querySelector<HTMLButtonElement>(`#panel button[aria-label="Stop excluding ${first}"]`)!.click();
    expect(listed().some((c) => subjOf(c) === first)).toBe(true);
    expect(listed().some((c) => subjOf(c) === second)).toBe(false);

    byText<HTMLButtonElement>('#panel button', 'Clear').click();
    expect(sel('Filter by GE area').value).toBe('');
    expect(document.querySelector('#panel button[aria-label^="Stop excluding"]')).toBeNull();
  });

  it('marks ELWR satisfied from the Requirements tab', () => {
    const plan = basePlan();
    showPlanner(cat, plan, () => {});
    byText<HTMLButtonElement>('#panel button', 'Mark satisfied (e.g. Directed Self-Placement)').click();
    expect(plan.manualGe).toEqual(['ELWR']);
    expect(document.getElementById('panel')!.textContent).toContain('Attained: Marked satisfied (e.g. Directed Self-Placement)');
    byText<HTMLButtonElement>('#panel .tabs button', 'Plan').click();
    const box = byText<HTMLLabelElement>('#panel label', 'Entry Level Writing Requirement already satisfied').querySelector('input')!;
    expect(box.checked).toBe(true);
  });

  it('explains that DC comes from the major, and shows it once the course is planned', () => {
    const plan = basePlan(); // AM B.S.
    showPlanner(cat, plan, () => {});
    const dcRow = () => [...document.querySelectorAll('#panel li')].find((li) => li.textContent!.includes('DC — Disciplinary Communication'))!;
    expect(dcRow().textContent).toContain('Met by completing your major’s requirement: Capstone + DC: AM 170A (Applied Mathematics B.S.)');
    plan.placements['AM 170A'] = 8;
    showPlanner(cat, plan, () => {});
    expect(dcRow().textContent).toContain('Planned: AM 170A (Applied Mathematics B.S. DC requirement)');
  });

  it('shows catalog GE as read-only, lets custom courses be tagged, and drops old catalog overrides', () => {
    const plan = basePlan();
    plan.geOverrides = { 'MATH 19A': ['TA'] };
    plan.custom = [{ code: 'XFER 1', title: 'Transfer', credits: 4, ge: [], upperDivision: false }];
    plan.placements['XFER 1'] = 1;
    showPlanner(cat, plan, () => {});
    expect(plan.geOverrides).toEqual({});
    expect(document.getElementById('panel')!.textContent).toContain('GE tags you edited on 1 catalog course (MATH 19A) are no longer used');
    byText<HTMLElement>('.chip', 'MATH 19A').click();
    const box = document.querySelector('#panel .detail')!;
    expect(box.textContent).toContain('GE: MF (from the catalog)');
    expect(box.querySelector('.tags button, button.tag')).toBeNull();
    byText<HTMLElement>('.chip', 'XFER 1').click();
    byText<HTMLButtonElement>('#panel .detail button', 'TA').click();
    expect(plan.custom[0].ge).toEqual(['TA']);
  });

  it('offers to find courses for an unmet GE area', () => {
    showPlanner(cat, basePlan(), () => {});
    byText<HTMLButtonElement>('#panel button', 'Find ER courses').click();
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Filter by GE area"]')!.value).toBe('ER');
  });

  it('marks AHI satisfied from the Requirements tab', () => {
    const plan = basePlan();
    showPlanner(cat, plan, () => {});
    byText<HTMLButtonElement>('#panel button', 'Mark satisfied (e.g. high school U.S. history and government)').click();
    expect(plan.manualGe).toEqual(['AHI']);
    byText<HTMLButtonElement>('#panel .tabs button', 'Plan').click();
    expect(byText<HTMLLabelElement>('#panel label', 'American History and Institutions already satisfied').querySelector('input')!.checked).toBe(true);
  });

  it('marks a course as tested out from its details', () => {
    const plan = basePlan();
    showPlanner(cat, plan, () => {});
    byText<HTMLButtonElement>('#panel .tabs button', 'Courses').click();
    const search = document.querySelector<HTMLInputElement>('#panel input[type=search]')!;
    search.value = 'CSE 20'; search.dispatchEvent(new Event('input'));
    [...document.querySelectorAll<HTMLButtonElement>('#panel .bank .bn')].find((b) => b.textContent!.startsWith('CSE 20 '))!.click();
    byText<HTMLButtonElement>('#panel button', 'I tested out of this').click();
    expect(plan.testOuts).toEqual([{ code: 'CSE 20' }]);
    expect(document.getElementById('panel')!.textContent).toContain('You tested out of this course.');
    byText<HTMLButtonElement>('#panel button', 'Undo test-out').click();
    expect(plan.testOuts).toEqual([]);
  });

  it('searches programs, shows draft status, and renders a concentration choice', () => {
    const plan = basePlan();
    plan.programs = [];
    showPlanner(cat, plan, () => {});
    byText<HTMLButtonElement>('#panel .tabs button', 'Plan').click();
    search('majors', 'computer engineering');
    const results = [...document.querySelectorAll('#panel .bank .bi b')].map((b) => b.textContent);
    expect(results).toContain('Computer Engineering B.S.');
    addProgram('computer engineering', 'Computer Engineering B.S.');
    expect(plan.programs.map((p) => p.id)).toEqual(['computer-engineering-bs']);
    // Its concentration choice appears with the program.
    const conc = document.querySelector<HTMLSelectElement>('#panel .choice select')!;
    expect([...conc.options].map((o) => o.value)).toContain('Networks');
    choose(conc, 'Networks');
    expect(plan.programs[0].choices.concentration).toBe('Networks');

    byText<HTMLButtonElement>('#panel .tabs button', 'Requirements').click();
    const panel = document.getElementById('panel')!.textContent!;
    expect(panel).toContain('Generated automatically from the catalog and not yet reviewed');
    expect(panel).toContain('Concentration — Networks');
  });
});
