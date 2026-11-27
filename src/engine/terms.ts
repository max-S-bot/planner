import type { Catalog, Plan } from '../types';

export interface Term {
  index: number;
  name: string;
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
    out.push({ index: k, name, label: `${name} ${year}` });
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
