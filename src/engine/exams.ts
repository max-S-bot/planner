import type { Catalog, Exam, ExamRule, Plan, PlanExam } from '../types';
import { inPlan } from './terms';

export interface AwardedExam {
  entry: PlanExam;
  exam: Exam;
  /** The chart row for this score; null when the score earns nothing. */
  rule: ExamRule | null;
  /** Courses in the plan that duplicate this exam's equivalencies (forfeiting its credit). */
  forfeitedBy: string[];
  /** Credits counted after forfeits, same-subject duplicates and subject-area caps. */
  credits: number;
  /** Name of the exam on another exam type whose units this one duplicates (this one gets none). */
  duplicateOf?: string;
}

export interface ExamSummary {
  awarded: AwardedExam[];
  credits: number;
  /** Courses counted as completed via exams. */
  covered: Set<string>;
  /** Cap groups whose total was reduced: group -> [raw, capped]. */
  capped: Record<string, [number, number]>;
  /** Test-out codes that are also placed in the plan (redundant). */
  redundantTestOuts: string[];
}

export const findExam = (cat: Catalog, id: string) => cat.exams.exams.find((e) => e.id === id);

export function examRule(exam: Exam, score: number): ExamRule | null {
  return exam.rules.find((r) => r.scores.includes(score)) ?? null;
}

/**
 * GE areas an exam earns through its course equivalencies, beyond the chart's own GE column.
 * E.g. AP Spanish Language (5) lists no GE, but counts as SPAN 4 and SPAN 5, which carry CC.
 */
export function equivalencyGe(cat: Catalog, rule: ExamRule): { code: string; ge: string[] }[] {
  return rule.covers
    .map((code) => ({ code, ge: (cat.courses[code]?.ge ?? []).filter((g) => !rule.ge.includes(g)) }))
    .filter((x) => x.ge.length);
}

export function scoreRange(cat: Catalog, exam: Exam): [number, number] {
  return cat.exams.scoreRange[exam.type] ?? [1, 5];
}

/**
 * Apply the exam chart and test-outs to the plan. A course in the plan that an exam already covers forfeits
 * that exam's units, equivalencies and GE (UCSC policy); credits are then capped per subject area.
 */
export function examSummary(cat: Catalog, plan: Plan): ExamSummary {
  const placed = new Set(Object.entries(plan.placements).filter(([, t]) => inPlan(plan, t)).map(([c]) => c));
  const awarded: AwardedExam[] = [];
  for (const entry of plan.exams) {
    const exam = findExam(cat, entry.exam);
    if (!exam) continue;
    const rule = examRule(exam, entry.score);
    const forfeitedBy = rule ? rule.covers.filter((c) => placed.has(c)) : [];
    awarded.push({ entry, exam, rule, forfeitedBy, credits: rule && !forfeitedBy.length ? rule.credits : 0 });
  }

  // Same subject on different exam types (AP and IB): only the type with more units keeps them;
  // the others keep their course and GE equivalencies. Ties go to the type entered first.
  const bySubject = new Map<string, AwardedExam[]>();
  awarded.forEach((a) => { if (a.exam.subject && a.credits) bySubject.set(a.exam.subject, [...(bySubject.get(a.exam.subject) ?? []), a]); });
  for (const list of bySubject.values()) {
    const types = [...new Set(list.map((a) => a.exam.type))];
    if (types.length < 2) continue;
    const total = (t: string) => list.filter((a) => a.exam.type === t).reduce((s, a) => s + a.credits, 0);
    const keep = types.reduce((best, t) => (total(t) > total(best) ? t : best));
    const kept = list.find((a) => a.exam.type === keep)!;
    list.filter((a) => a.exam.type !== keep).forEach((a) => { a.credits = 0; a.duplicateOf = kept.exam.name; });
  }

  const capped: ExamSummary['capped'] = {};
  const byGroup = new Map<string, AwardedExam[]>();
  awarded.forEach((a) => { if (a.exam.capGroup) byGroup.set(a.exam.capGroup, [...(byGroup.get(a.exam.capGroup) ?? []), a]); });
  for (const [group, list] of byGroup) {
    const cap = cat.exams.caps[group];
    const raw = list.reduce((s, a) => s + a.credits, 0);
    if (cap == null || raw <= cap) continue;
    capped[group] = [raw, cap];
    // Keep credits in order of entry until the cap is reached.
    let left = cap;
    for (const a of list) { const take = Math.min(a.credits, left); a.credits = take; left -= take; }
  }

  const covered = new Set<string>();
  awarded.forEach((a) => { if (a.rule && !a.forfeitedBy.length) a.rule.covers.forEach((c) => covered.add(c)); });

  // Test-outs: completed before the plan; placing the same course again is redundant (not a forfeit).
  plan.testOuts.forEach((t) => covered.add(t.code));
  const redundantTestOuts = plan.testOuts.map((t) => t.code).filter((c) => placed.has(c));

  return { awarded, credits: awarded.reduce((s, a) => s + a.credits, 0), covered, capped, redundantTestOuts };
}
