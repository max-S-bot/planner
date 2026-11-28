import type { Catalog, Plan } from '../types';
import type { Evaluation } from './evaluate';
import { planTerms } from './terms';

/** A planned term whose credit total is above the catalog's usual maximum or below full-time. */
export interface LoadIssue {
  term: number;
  credits: number;
  kind: 'over' | 'under';
  /** The limit crossed: the maximum for 'over', the full-time minimum for 'under'. */
  limit: number;
  /** The student acknowledged it (approval for an overload, or an intentional light term). */
  overridden: boolean;
}

/**
 * Credit-load warnings for terms that aren't completed yet. Overloads are flagged in any term,
 * light loads only in regular terms that have courses (summers and empty terms are fine).
 * Nothing is prevented; these are warnings like prerequisite problems.
 */
export function termLoadIssues(cat: Catalog, plan: Plan, ev: Pick<Evaluation, 'perTerm'>): LoadIssue[] {
  const lim = cat.index.termLoad;
  if (!lim) return [];
  const out: LoadIssue[] = [];
  for (const T of planTerms(cat, plan)) {
    if (T.index <= plan.lastCompleted) continue;
    const credits = ev.perTerm[T.index] ?? 0;
    const overridden = !!plan.loadOverrides?.[T.index];
    if (lim.max !== undefined && credits > lim.max) out.push({ term: T.index, credits, kind: 'over', limit: lim.max, overridden });
    else if (lim.min !== undefined && credits > 0 && credits < lim.min && T.name !== cat.index.terms.summer) {
      out.push({ term: T.index, credits, kind: 'under', limit: lim.min, overridden });
    }
  }
  return out;
}
