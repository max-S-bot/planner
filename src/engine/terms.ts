import type { Catalog, Plan } from '../types';

export interface Term {
  index: number;
  name: string;
  /** Calendar year the term falls in. */
  year: number;
  label: string;
}

/** Index of the term before the start (e.g. summer orientation). */
export const PRE_START = -1;

/** The plan's terms in order, labeled with academic-calendar years. */
export function planTerms(cat: Catalog, plan: Plan): Term[] {
  const t = cat.index.terms;
  const order = plan.summers ? t.names : t.names.filter((n) => n !== t.summer);
  let si = order.indexOf(plan.start.term);
  if (si < 0) si = 0;
  // Calendar year in which the start term's academic year began. Assumes `names` begins with
  // `yearStartsWith` (e.g. Fall), so every later term in the order falls in the next calendar year.
  const y0 = order[si] === t.yearStartsWith ? plan.start.year : plan.start.year - 1;
  const out: Term[] = [];
  for (let k = 0; k < plan.termCount; k++) {
    const idx = si + k;
    const name = order[idx % order.length];
    const ay = Math.floor(idx / order.length);
    // Terms after the year-start term in the order fall in the next calendar year.
    const year = name === t.yearStartsWith ? y0 + ay : y0 + ay + 1;
    out.push({ index: k, name, year, label: `${name} ${year}` });
  }
  return out;
}

export function preStartLabel(cat: Catalog, plan: Plan): string {
  return `${cat.index.terms.summer} before ${plan.start.term} start`;
}

export function termLabel(cat: Catalog, plan: Plan, index: number): string {
  if (index === PRE_START) return preStartLabel(cat, plan);
  return planTerms(cat, plan)[index]?.label ?? `Term ${index + 1}`;
}

/** True if this placement is inside the plan's horizon. */
export const inPlan = (plan: Plan, index: number) => index < plan.termCount;
/** True if this placement is completed as of `plan.lastCompleted`. */
export const isCompleted = (plan: Plan, index: number) => index <= plan.lastCompleted;

/** Fallback term end dates ("MM-DD") for catalogs that don't list them: a quarter calendar. */
const DEFAULT_ENDS: Record<string, string> = { Fall: '12-15', Winter: '03-25', Spring: '06-15', Summer: '08-31' };

/** End of a term (the day after its last day, local time). */
function termEnd(cat: Catalog, name: string, year: number): number {
  const md = cat.index.terms.ends?.[name] ?? DEFAULT_ENDS[name] ?? '12-31';
  const [m, d] = md.split('-').map(Number);
  return new Date(year, m - 1, d + 1).getTime();
}

/**
 * The last completed term as of `now`: -2 if nothing has ended, -1 (PRE_START) if only the summer
 * before the start has, otherwise the index of the last plan term whose end date has passed.
 */
export function inferLastCompleted(cat: Catalog, plan: Plan, now: number = Date.now()): number {
  const t = cat.index.terms;
  // The summer before the start falls in the calendar year its academic year began.
  const startYear0 = plan.start.term === t.yearStartsWith ? plan.start.year : plan.start.year - 1;
  if (now < termEnd(cat, t.summer, startYear0)) return -2;
  let last = PRE_START;
  for (const T of planTerms(cat, plan)) {
    if (now < termEnd(cat, T.name, T.year)) break;
    last = T.index;
  }
  return last;
}
