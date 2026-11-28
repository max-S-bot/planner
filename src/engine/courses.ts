import type { Catalog, Course, CourseMatcher, Plan, Requirement } from '../types';

export const DEFAULT_CREDITS = 5;

/** A course as the planner sees it: catalog data, a custom course, or a stub for an unknown code. */
export interface CourseInfo {
  code: string;
  title: string;
  credits: number;
  prereqs: string[][] | null;
  ge: string[];
  note: string;
  prereqText: string;
  restriction: string;
  approx: boolean;
  /** Credits are a guess (unknown in the catalog or left blank on a custom course). */
  assumedCredits: boolean;
  /** Title isn't known. */
  unknownTitle: boolean;
  /** No catalog entry at all — referenced only by a requirement or prerequisite. */
  stub: boolean;
  custom: boolean;
  upperDivision: boolean;
  repeatable: boolean;
}

export const baseCode = (token: string) => token.replace(/~$/, '');

export function courseNumber(code: string): number {
  const m = /^[A-Z]+\s+(\d+)/.exec(code);
  return m ? +m[1] : 0;
}
export const courseSubject = (code: string) => code.split(/\s+/)[0];

export function courseInfo(cat: Catalog, plan: Plan, code: string): CourseInfo {
  const cu = plan.custom.find((c) => c.code === code);
  if (cu) {
    return {
      code, title: cu.title, credits: cu.credits, prereqs: null, ge: cu.ge, note: 'Custom course (you entered it).', prereqText: '', restriction: '',
      approx: false, assumedCredits: !!cu.assumedCredits, unknownTitle: false, stub: false, custom: true,
      upperDivision: cu.upperDivision, repeatable: false,
    };
  }
  const c: Course | undefined = cat.courses[code];
  return {
    code,
    title: c?.title ?? '(title not loaded)',
    credits: c?.credits ?? DEFAULT_CREDITS,
    prereqs: c?.prereqs ?? null,
    ge: cat.index.colleges?.some((col) => col.core === code) ? [...new Set([...(c?.ge ?? []), 'CORE'])] : c?.ge ?? [],
    note: c?.note ?? '',
    prereqText: c?.prereqText ?? '',
    restriction: c?.restriction ?? '',
    approx: !!c?.approx,
    assumedCredits: c?.credits == null,
    unknownTitle: !c?.title,
    stub: !c,
    custom: false,
    upperDivision: c?.upperDivision ?? courseNumber(code) >= 100,
    repeatable: !!c?.repeatable,
  };
}

export function matches(m: CourseMatcher, info: CourseInfo): boolean {
  if (courseSubject(info.code) !== m.subject) return false;
  const n = courseNumber(info.code);
  if (m.min != null && n < m.min) return false;
  if (m.max != null && n > m.max) return false;
  if (m.minCredits != null && info.credits < m.minCredits) return false;
  if (m.exclude?.includes(info.code)) return false;
  return true;
}

/** Every course code the planner knows about: catalog, custom, and codes referenced by requirements/prereqs. */
export function allCodes(cat: Catalog, plan: Plan): string[] {
  const s = new Set<string>(Object.keys(cat.courses));
  plan.custom.forEach((c) => s.add(c.code));
  const addReq = (r: Requirement) => {
    if (r.kind === 'oneOf') r.options.flat().forEach((c) => s.add(c));
    else if (r.kind === 'allOf') r.courses.forEach((c) => s.add(c));
    else if (r.kind === 'choice') Object.values(r.options).forEach(addReq);
    else if (r.kind === 'group') r.requirements.forEach(addReq);
    else r.pool?.forEach((c) => s.add(c));
  };
  Object.values(cat.programs).forEach((p) => p.requirements.forEach(addReq));
  Object.values(cat.courses).forEach((c) => c.prereqs?.forEach((g) => g.forEach((t) => s.add(baseCode(t)))));
  cat.exams.exams.forEach((e) => e.rules.forEach((r) => r.covers.forEach((c) => s.add(c))));
  return [...s];
}

/** Every term a course is placed in: the first take, then any extra takes of a repeatable course. */
export function takeTerms(plan: Plan, code: string): number[] {
  const first = plan.placements[code];
  if (first === undefined) return [];
  return [first, ...(plan.extraPlacements?.[code] ?? [])];
}
