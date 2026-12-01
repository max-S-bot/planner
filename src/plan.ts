import type { Catalog, CatalogIndex, CustomCourse, Placeholder, PlaceholderTarget, Plan, PlanExam, PlanProgram, TestOut } from './types';

export const PLAN_FORMAT = 'degree-planner-plan';
export const PLAN_VERSION = 3;
const STORAGE_KEY = 'degree-planner:plan';

export function defaultPlan(index: CatalogIndex, now: number = Date.now()): Plan {
  // The fall of the current academic year: this year in summer and fall (June–December),
  // last year in winter and spring (January–May).
  const d = new Date(now);
  const year = d.getMonth() >= 5 ? d.getFullYear() : d.getFullYear() - 1;
  return {
    format: PLAN_FORMAT,
    version: PLAN_VERSION,
    name: 'My plan',
    catalog: { school: index.school, year: index.year },
    programs: [],
    start: { term: index.terms.yearStartsWith, year },
    summers: false,
    termCount: 12,
    lastCompleted: -2,
    placements: {},
    custom: [],
    geOverrides: {},
    prereqOverrides: {},
    exams: [],
    testOuts: [],
    manualGe: [],
  };
}

// ---------- programs ----------

/** Id of the catalog's "Undeclared" program (no requirements), for students without a major yet. */
export const UNDECLARED = 'undeclared';

/** Add a program. Choosing a major replaces Undeclared; Undeclared is only added when there's no major. */
export function addProgram(index: CatalogIndex, plan: Plan, id: string) {
  if (plan.programs.some((p) => p.id === id)) return;
  const type = (pid: string) => index.programs.find((r) => r.id === pid)?.type;
  if (id === UNDECLARED && plan.programs.some((p) => type(p.id) === 'major')) return;
  if (type(id) === 'major') plan.programs = plan.programs.filter((p) => p.id !== UNDECLARED);
  plan.programs = [...plan.programs, { id, choices: {} }];
}

// ---------- repeated courses ----------

/**
 * Put the takes of a course back in order: `placements` holds the earliest, `extraPlacements` the rest
 * (sorted). Pass every term the course is taken in; an empty list removes the course.
 */
function setTakes(plan: Plan, code: string, terms: number[]) {
  const sorted = [...terms].sort((a, b) => a - b);
  const extra = { ...plan.extraPlacements };
  if (!sorted.length) delete plan.placements[code]; else plan.placements[code] = sorted[0];
  if (sorted.length > 1) extra[code] = sorted.slice(1); else delete extra[code];
  if (Object.keys(extra).length) plan.extraPlacements = extra; else delete plan.extraPlacements;
}
const termsOf = (plan: Plan, code: string) =>
  plan.placements[code] === undefined ? [] : [plan.placements[code], ...(plan.extraPlacements?.[code] ?? [])];

/** Take a (repeatable) course again in `term`. */
export function addTake(plan: Plan, code: string, term: number) {
  setTakes(plan, code, [...termsOf(plan, code), term]);
}

/** Remove the take of `code` in `term` (one take; the others stay). */
export function removeTake(plan: Plan, code: string, term: number) {
  const t = termsOf(plan, code);
  const i = t.indexOf(term);
  if (i >= 0) t.splice(i, 1);
  setTakes(plan, code, t);
}

/** Move the take of `code` in `from` to `to`. */
export function moveTake(plan: Plan, code: string, from: number, to: number) {
  const t = termsOf(plan, code);
  const i = t.indexOf(from);
  if (i < 0) return;
  t[i] = to;
  setTakes(plan, code, t);
}

// ---------- college ----------

export const findCollege = (index: CatalogIndex, id: string | undefined) => index.colleges?.find((c) => c.id === id);

/**
 * Set the plan's college. Only terms that aren't completed yet change: a course already taken
 * (placed on or before `lastCompleted`) stays, even if it belongs to the previous college.
 *
 * For each of the college's two courses (first-year summer course, core course):
 *  - previous college's course already taken  -> keep it; don't add the new college's version
 *  - previous college's course planned        -> replace it with the new one in the same term
 *  - previous college's course removed        -> leave it removed
 *  - no previous college                      -> add the new course in its default term,
 *                                                unless that term is already completed
 */
export function setCollege(index: CatalogIndex, plan: Plan, id: string | undefined) {
  const old = findCollege(index, plan.college);
  const next = findCollege(index, id);
  const taken = (term: number | undefined) => term !== undefined && term <= plan.lastCompleted;

  const swap = (oldCode: string | undefined, newCode: string | undefined, defaultTerm: number) => {
    const oldTerm = oldCode ? plan.placements[oldCode] : undefined;
    if (old && oldCode) {
      if (taken(oldTerm)) return; // already taken: history stays as it is
      if (oldTerm === undefined) return; // student removed it: respect that
      delete plan.placements[oldCode];
      if (newCode) plan.placements[newCode] = oldTerm;
      return;
    }
    if (newCode && plan.placements[newCode] === undefined && !taken(defaultTerm)) plan.placements[newCode] = defaultTerm;
  };

  swap(old?.firstYear, next?.firstYear, -1);
  swap(old?.core, next?.core, 0);
  if (next) plan.college = next.id;
  else delete plan.college;
}

/** College courses from other colleges that stay in the plan because they were already taken. */
export function keptCollegeCourses(index: CatalogIndex, plan: Plan): string[] {
  const own = findCollege(index, plan.college);
  const mine = new Set([own?.core, own?.firstYear]);
  return (index.colleges ?? []).flatMap((c) => [c.firstYear, c.core])
    .filter((code): code is string => !!code && !mine.has(code) && plan.placements[code] !== undefined && plan.placements[code] <= plan.lastCompleted);
}

// ---------- validation (used for localStorage and imported files) ----------

export class PlanError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isInt = (v: unknown): v is number => Number.isInteger(v);

function need(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new PlanError(msg);
}

function recordOf<T>(v: unknown, field: string, check: (x: unknown, k: string) => T): Record<string, T> {
  need(isObj(v), `"${field}" must be an object`);
  const out: Record<string, T> = {};
  for (const [k, x] of Object.entries(v)) out[k] = check(x, k);
  return out;
}

// Version 3 added testOuts (v2 files get an empty list).
// Version 1 stored exams as { [id]: {...} } using ids from the original single-page planner,
// each tied to one score. Version 2 stores [{ exam, score }] against the catalog's exam chart.
const V1_EXAMS: Record<string, PlanExam> = {
  calc: { exam: 'ap-mathematics-calculus-bc', score: 5 },
  csa: { exam: 'ap-computer-science-a', score: 5 },
  chem: { exam: 'ap-chemistry', score: 5 },
  span: { exam: 'ap-language-and-culture-spanish', score: 4 },
  mech: { exam: 'ap-physics-c-mechanics', score: 5 },
  em: { exam: 'ap-physics-c-electricity-and-magnetism', score: 4 },
  stats: { exam: 'ap-statistics', score: 4 },
  gov: { exam: 'ap-government-and-politics-united-states', score: 3 },
};

function migrate(raw: Record<string, unknown>): Record<string, unknown> {
  if (raw.version === 1) {
    const exams = isObj(raw.exams) ? Object.keys(raw.exams).map((k) => V1_EXAMS[k]).filter(Boolean) : [];
    raw = { ...raw, version: 2, exams };
  }
  if (raw.version === 2) raw = { ...raw, version: 3, testOuts: [] };
  return raw;
}

/** Parse and validate an unknown value as a Plan. Throws PlanError with a readable message. */
export function parsePlan(input: unknown): Plan {
  need(isObj(input), 'Not a plan file (expected a JSON object).');
  need(input.format === PLAN_FORMAT, `Not a plan file (missing "format": "${PLAN_FORMAT}").`);
  need(isInt(input.version) && input.version >= 1 && input.version <= PLAN_VERSION,
    `Unsupported plan version ${String(input.version)} (this app reads versions 1–${PLAN_VERSION}).`);
  const r = migrate(input);
  need(typeof r.name === 'string', '"name" must be a string');
  need(isObj(r.catalog) && typeof r.catalog.school === 'string' && typeof r.catalog.year === 'string', '"catalog" must have "school" and "year"');
  need(Array.isArray(r.programs), '"programs" must be a list');
  const programs: PlanProgram[] = r.programs.map((p, i) => {
    need(isObj(p) && typeof p.id === 'string', `programs[${i}] needs an "id"`);
    return { id: p.id, choices: recordOf(p.choices ?? {}, `programs[${i}].choices`, (x, k) => { need(typeof x === 'string', `choice "${k}" must be a string`); return x; }) };
  });
  need(isObj(r.start) && typeof r.start.term === 'string' && isInt(r.start.year), '"start" must have "term" and an integer "year"');
  need(typeof r.summers === 'boolean', '"summers" must be true or false');
  need(isInt(r.termCount) && r.termCount >= 1 && r.termCount <= 40, '"termCount" must be an integer from 1 to 40');
  need(isInt(r.lastCompleted) && r.lastCompleted >= -2, '"lastCompleted" must be an integer ≥ -2');
  const placements = recordOf(r.placements, 'placements', (x, k) => { need(isInt(x) && x >= -1, `placement of "${k}" must be an integer ≥ -1`); return x; });
  need(Array.isArray(r.custom), '"custom" must be a list');
  const custom: CustomCourse[] = r.custom.map((c, i) => {
    need(isObj(c) && typeof c.code === 'string' && c.code.trim() !== '', `custom[${i}] needs a "code"`);
    need(typeof c.credits === 'number' && c.credits >= 0, `custom[${i}].credits must be a number ≥ 0`);
    return {
      code: c.code, title: typeof c.title === 'string' ? c.title : '', credits: c.credits,
      ge: isStrArr(c.ge) ? c.ge : [], upperDivision: !!c.upperDivision, ...(c.assumedCredits ? { assumedCredits: true } : {}),
    };
  });
  const geOverrides = recordOf(r.geOverrides, 'geOverrides', (x, k) => { need(isStrArr(x), `geOverrides["${k}"] must be a list of strings`); return x; });
  // GE tags are only editable on custom courses, where they live on the course itself. Older plans
  // kept them in geOverrides: move those onto the custom course. Entries left for catalog courses
  // are no longer used; the planner reports and clears them when the plan opens.
  for (const c of custom) if (geOverrides[c.code]) { c.ge = geOverrides[c.code]; delete geOverrides[c.code]; }
  const prereqOverrides = recordOf(r.prereqOverrides, 'prereqOverrides', (x) => !!x);
  const loadOverrides = r.loadOverrides === undefined ? undefined : recordOf(r.loadOverrides, 'loadOverrides', (x) => !!x);
  const extraPlacements = r.extraPlacements === undefined ? undefined : recordOf(r.extraPlacements, 'extraPlacements', (x, k) => {
    need(Array.isArray(x) && x.every((t) => isInt(t) && t >= -1), `extraPlacements["${k}"] must be a list of term indices`);
    return x as number[];
  });
  // Extra takes need a first take.
  if (extraPlacements) for (const k of Object.keys(extraPlacements)) if (placements[k] === undefined || !extraPlacements[k].length) delete extraPlacements[k];
  need(r.placeholders === undefined || Array.isArray(r.placeholders), '"placeholders" must be a list');
  const placeholders: Placeholder[] | undefined = (r.placeholders as unknown[] | undefined)?.map((x, i) => {
    need(isObj(x) && typeof x.id === 'string' && isInt(x.term) && x.term >= -1 && typeof x.credits === 'number' && x.credits >= 0,
      `placeholders[${i}] needs an "id", a "term" index and "credits"`);
    if (x.for === 'ge') {
      need(typeof x.ge === 'string', `placeholders[${i}] needs a GE area`);
      return { id: x.id, term: x.term, credits: x.credits, for: 'ge', ge: x.ge };
    }
    need(x.for === 'requirement' && typeof x.program === 'string' && typeof x.req === 'string', `placeholders[${i}] needs a "program" and "req"`);
    return { id: x.id, term: x.term, credits: x.credits, for: 'requirement', program: x.program, req: x.req };
  });
  need(Array.isArray(r.exams), '"exams" must be a list');
  const exams: PlanExam[] = r.exams.map((x, i) => {
    need(isObj(x) && typeof x.exam === 'string' && isInt(x.score), `exams[${i}] needs an "exam" id and an integer "score"`);
    return { exam: x.exam, score: x.score };
  });
  need(Array.isArray(r.testOuts), '"testOuts" must be a list');
  const testOuts: TestOut[] = r.testOuts.map((t, i) => {
    need(isObj(t) && typeof t.code === 'string' && t.code.trim() !== '', `testOuts[${i}] needs a "code"`);
    return { code: t.code }; // older files may carry "credits"; test-outs grant none, so it's ignored
  });
  need(isStrArr(r.manualGe), '"manualGe" must be a list of strings');
  need(r.college === undefined || typeof r.college === 'string', '"college" must be a string');
  return {
    format: PLAN_FORMAT, version: PLAN_VERSION, name: r.name, catalog: { school: r.catalog.school, year: r.catalog.year },
    ...(typeof r.college === 'string' ? { college: r.college } : {}),
    programs, start: { term: r.start.term, year: r.start.year }, summers: r.summers, termCount: r.termCount,
    lastCompleted: r.lastCompleted, placements, custom, geOverrides, prereqOverrides, exams, testOuts, manualGe: r.manualGe,
    ...(loadOverrides ? { loadOverrides } : {}),
    ...(extraPlacements && Object.keys(extraPlacements).length ? { extraPlacements } : {}),
    ...(placeholders?.length ? { placeholders } : {}),
  };
}

// ---------- placeholders ----------

/** Add a placeholder (a fresh id is assigned). */
export function addPlaceholder(plan: Plan, ph: PlaceholderTarget & { term: number; credits: number }): Placeholder {
  const used = new Set((plan.placeholders ?? []).map((p) => p.id));
  let n = 1;
  while (used.has('ph' + n)) n++;
  const full = { ...ph, id: 'ph' + n } as Placeholder;
  plan.placeholders = [...(plan.placeholders ?? []), full];
  return full;
}

export function removePlaceholder(plan: Plan, id: string) {
  const left = (plan.placeholders ?? []).filter((p) => p.id !== id);
  if (left.length) plan.placeholders = left; else delete plan.placeholders;
  delete plan.prereqOverrides['placeholder:' + id];
}

// ---------- import / export ----------

export function exportPlanJson(plan: Plan): string {
  return JSON.stringify(plan, null, 2) + '\n';
}

export function importPlanJson(text: string): Plan {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new PlanError('That file is not valid JSON.'); }
  return parsePlan(raw);
}

/** Warnings about an imported plan that don't prevent loading it. */
export function importWarnings(plan: Plan, cat: Catalog): string[] {
  const w: string[] = [];
  const { index } = cat;
  if (plan.catalog.school !== index.school || plan.catalog.year !== index.year) {
    w.push(`This plan was made for ${plan.catalog.school} ${plan.catalog.year}; it is being opened with ${index.school} ${index.year}.`);
  }
  const unknown = plan.programs.filter((p) => !cat.programs[p.id]).map((p) => p.id);
  if (unknown.length) w.push(`Programs not in this catalog were ignored: ${unknown.join(', ')}.`);
  const badExams = plan.exams.filter((e) => !cat.exams.exams.some((x) => x.id === e.exam)).map((e) => e.exam);
  if (badExams.length) w.push(`Exams not in this catalog’s chart won’t count: ${badExams.join(', ')}.`);
  return w;
}

// ---------- localStorage ----------

export function loadStoredPlan(): Plan | null {
  let text: string | null = null;
  try { text = localStorage.getItem(STORAGE_KEY); } catch { return null; }
  if (!text) return null;
  try { return importPlanJson(text); } catch { return null; }
}

export function storePlan(plan: Plan): boolean {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(plan)); return true; } catch { return false; }
}
