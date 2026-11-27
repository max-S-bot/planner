import type { Catalog, Plan } from '../types';
import { baseCode, courseInfo } from './courses';
import { examSummary } from './exams';
import { inPlan, termLabel } from './terms';

export interface PrereqGap {
  /** Codes in the unmet OR-group. */
  need: string[];
  /** Human-readable explanation for each code in the group. */
  hints: string[];
  concurrentOK: boolean;
}

export interface PrereqIssue {
  code: string;
  term: number;
  overridden: boolean;
  gaps: PrereqGap[];
}

/** Courses counted as completed before the plan begins (exam credit). */
export const examCovered = (cat: Catalog, plan: Plan): Set<string> => examSummary(cat, plan).covered;

function tokenOK(plan: Plan, token: string, term: number, covered: Set<string>): boolean {
  const code = baseCode(token);
  if (covered.has(code)) return true;
  const p = plan.placements[code];
  if (p === undefined || !inPlan(plan, p)) return false;
  return token.endsWith('~') ? p <= term : p < term;
}

/**
 * Unmet prerequisite groups for a placed course, given where everything else is placed.
 * Pass `at` to check a hypothetical term without changing the plan.
 */
export function prereqGaps(cat: Catalog, plan: Plan, code: string, at?: number, covered = examCovered(cat, plan)): PrereqGap[] {
  const term = at ?? plan.placements[code];
  const pre = courseInfo(cat, plan, code).prereqs;
  if (term === undefined || !pre) return [];
  const out: PrereqGap[] = [];
  for (const group of pre) {
    if (group.some((t) => tokenOK(plan, t, term, covered))) continue;
    const hints = group.map((t) => {
      const b = baseCode(t);
      const p = plan.placements[b];
      if (p === undefined || !inPlan(plan, p)) return `${b} (not in plan)`;
      if (p === term) return `${b} (same term)`;
      if (p > term) return `${b} (planned later: ${termLabel(cat, plan, p)})`;
      return b;
    });
    out.push({ need: group.map(baseCode), hints, concurrentOK: group.some((t) => t.endsWith('~')) });
  }
  return out;
}

export function allPrereqIssues(cat: Catalog, plan: Plan): PrereqIssue[] {
  const covered = examCovered(cat, plan);
  const out: PrereqIssue[] = [];
  for (const [code, term] of Object.entries(plan.placements)) {
    if (!inPlan(plan, term)) continue;
    const gaps = prereqGaps(cat, plan, code, term, covered);
    if (gaps.length) out.push({ code, term, overridden: !!plan.prereqOverrides[code], gaps });
  }
  return out.sort((a, b) => a.term - b.term || a.code.localeCompare(b.code, undefined, { numeric: true }));
}
