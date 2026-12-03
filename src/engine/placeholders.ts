// Placeholders: "decide the course later". A placeholder is one course in one term for a program
// requirement (an elective, or a "one of" with single-course options) or a course-based GE area.
import type { Catalog, Placeholder, PlaceholderTarget, Plan, Program, Requirement } from '../types';
import { courseInfo } from './courses';
import { chosenOption, eligibleCodes, takesPlaceholder } from './evaluate';
import { examCovered, prereqGaps, type PrereqGap } from './prereqs';
import { inPlan, termLabel } from './terms';

/** Requirements with more options than this are "broad": prerequisites vary too much to warn about. */
export const BROAD_POOL = 8;

/** GE areas no course carries (they come from the college, the major, exams or a check-off). */
export const NON_COURSE_GE = new Set(['CORE', 'ELWR', 'AHI', 'DC']);

type Simple = Exclude<Requirement, { kind: 'choice' }>;

/**
 * The requirement a placeholder stands for, found at any depth: inside groups and the chosen
 * option of a choice (a placeholder for an option that isn't chosen any more finds nothing).
 */
export function findRequirement(cat: Catalog, plan: Plan, programId: string, reqId: string): { program: Program; req: Simple; label: string } | null {
  const program = cat.programs[programId];
  if (!program) return null;
  const visit = (r: Requirement, label: string): { req: Simple; label: string } | null => {
    const eff = r.kind === 'choice' ? r.options[chosenOption(plan, programId, r)] : r;
    if (!eff) return null;
    if (r.id === reqId || eff.id === reqId) return { req: eff, label: r.label === eff.label ? label + r.label : `${label}${r.label} — ${eff.label}` };
    if (eff.kind === 'group') {
      for (const c of eff.requirements) { const hit = visit(c, `${label}${r.label}: `); if (hit) return hit; }
    }
    return null;
  };
  for (const r of program.requirements) { const hit = visit(r, ''); if (hit) return { program, ...hit }; }
  return null;
}

/** Courses that could fill a requirement placeholder: its eligible courses not already placed or covered. */
export function placeholderOptions(cat: Catalog, plan: Plan, ph: Placeholder & { for: 'requirement' }): string[] {
  const found = findRequirement(cat, plan, ph.program, ph.req);
  if (!found) return [];
  const covered = examCovered(cat, plan);
  return eligibleCodes(cat, plan, found.req).filter((c) => plan.placements[c] === undefined && !covered.has(c))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Most common credit value among a requirement's courses (what a placeholder for it is likely worth). */
export function typicalCredits(cat: Catalog, plan: Plan, req: Simple): number {
  const counts = new Map<number, number>();
  for (const c of eligibleCodes(cat, plan, req)) { const cr = courseInfo(cat, plan, c).credits; counts.set(cr, (counts.get(cr) ?? 0) + 1); }
  let best = 5, n = 0;
  for (const [cr, k] of counts) if (k > n) { best = cr; n = k; }
  return best;
}

/** Default credits for a new placeholder: typical for the requirement, or the GE area's own amount (PR = 2). */
export function defaultPlaceholderCredits(cat: Catalog, plan: Plan, ph: PlaceholderTarget): number {
  if (ph.for === 'ge') return cat.index.ge.find((g) => g.code === ph.ge)?.credits || 5;
  const found = findRequirement(cat, plan, ph.program, ph.req);
  return found ? typicalCredits(cat, plan, found.req) : 5;
}

export interface PlaceholderPrereqs {
  /** More than BROAD_POOL options (or a GE area): prerequisites vary by course, never a warning. */
  broad: boolean;
  options: number;
  ready: string[];
  /** Prerequisites not loaded or not readable: can't be checked, so never counted as blocked. */
  unknown: string[];
  blocked: { code: string; gaps: PrereqGap[] }[];
  /** Every option is blocked (only for small pools). */
  issue: boolean;
  /** Prerequisite groups every blocked option is missing, and what each needs beyond those. */
  common: PrereqGap[];
  extra: { code: string; gaps: PrereqGap[] }[];
}

const groupKey = (g: PrereqGap) => [...g.need].sort().join('|');

/**
 * A placeholder's prerequisites are an OR over its options: each option needs all of its own, and
 * the placeholder needs any one option. So it's fine if some option is ready (or can't be checked),
 * and warns only when every option is blocked. The warning lists what they all share, then the
 * differences: "Needs AM 170A; plus AM 112 (for AM 170B) or AM 147 (for AM 195)".
 */
export function placeholderPrereqs(cat: Catalog, plan: Plan, ph: Placeholder, at: number = ph.term): PlaceholderPrereqs {
  const empty = { ready: [], unknown: [], blocked: [], issue: false, common: [], extra: [] };
  if (ph.for === 'ge') return { broad: true, options: 0, ...empty };
  const options = placeholderOptions(cat, plan, ph);
  const covered = examCovered(cat, plan);
  const ready: string[] = [], unknown: string[] = [], blocked: { code: string; gaps: PrereqGap[] }[] = [];
  for (const code of options) {
    if (courseInfo(cat, plan, code).prereqs === null) { unknown.push(code); continue; }
    const gaps = prereqGaps(cat, plan, code, at, covered);
    if (gaps.length) blocked.push({ code, gaps }); else ready.push(code);
  }
  const broad = options.length > BROAD_POOL;
  const issue = !broad && options.length > 0 && !ready.length && !unknown.length;
  let common: PrereqGap[] = [], extra: { code: string; gaps: PrereqGap[] }[] = [];
  if (issue) {
    const shared = new Set(blocked[0].gaps.map(groupKey).filter((k) => blocked.every((b) => b.gaps.some((g) => groupKey(g) === k))));
    common = blocked[0].gaps.filter((g) => shared.has(groupKey(g)));
    extra = blocked.map((b) => ({ code: b.code, gaps: b.gaps.filter((g) => !shared.has(groupKey(g))) })).filter((x) => x.gaps.length);
  }
  return { broad, options: options.length, ready, unknown, blocked, issue, common, extra };
}

/** "Needs AM 170A; plus AM 112 (for AM 170B) or AM 147 (for AM 195)". */
export function prereqSummary(p: PlaceholderPrereqs): string {
  const group = (g: PrereqGap) => g.need.join(' or ');
  const parts: string[] = [];
  if (p.common.length) parts.push('Needs ' + p.common.map(group).join(' and '));
  if (p.extra.length) {
    const alts = p.extra.map((x) => `${x.gaps.map(group).join(' and ')} (for ${x.code})`).join(' or ');
    parts.push(p.common.length ? 'plus ' + alts : 'Needs ' + alts);
  }
  return parts.join('; ');
}

export interface PlaceholderIssue {
  ph: Placeholder;
  kind: 'prereq' | 'completed' | 'orphan';
  text: string;
  /** prereq issues can be acknowledged (plan.prereqOverrides["placeholder:<id>"]). */
  overridden: boolean;
}

/** What a placeholder is for, in words: "AM upper-division elective (Applied Mathematics B.S.)", "GE: CC". */
export function placeholderLabel(cat: Catalog, plan: Plan, ph: Placeholder): string {
  if (ph.for === 'ge') return `GE: ${ph.ge}`;
  const found = findRequirement(cat, plan, ph.program, ph.req);
  return found ? found.label : `${ph.req} (${cat.programs[ph.program]?.name ?? ph.program})`;
}

/** Warnings for placeholders: every option blocked by prerequisites, still undecided in a completed term, or orphaned. */
export function placeholderIssues(cat: Catalog, plan: Plan): PlaceholderIssue[] {
  const out: PlaceholderIssue[] = [];
  const onPlan = new Set(plan.programs.map((p) => p.id));
  for (const ph of plan.placeholders ?? []) {
    if (!inPlan(plan, ph.term)) continue;
    const label = placeholderLabel(cat, plan, ph);
    if (ph.for === 'requirement' && (!onPlan.has(ph.program) || !findRequirement(cat, plan, ph.program, ph.req))) {
      out.push({ ph, kind: 'orphan', text: `${label}: its program or requirement isn’t on your plan any more, so it counts only toward credits.`, overridden: false });
      continue;
    }
    if (ph.term <= plan.lastCompleted) {
      out.push({ ph, kind: 'completed', text: `${label} in ${termLabel(cat, plan, ph.term)}: that term is over. Choose the course you took.`, overridden: false });
    }
    if (ph.for === 'requirement') {
      const p = placeholderPrereqs(cat, plan, ph);
      if (p.issue) out.push({ ph, kind: 'prereq', text: prereqSummary(p), overridden: !!plan.prereqOverrides['placeholder:' + ph.id] });
    }
  }
  return out;
}

export { takesPlaceholder };

/**
 * The plan's requirements that are a choice among courses (electives, "one of" lists), for the
 * Courses tab's requirement filter. Walks groups and the chosen option of each choice.
 */
export function courseChoiceRequirements(cat: Catalog, plan: Plan): { program: Program; req: Simple; label: string; key: string }[] {
  const out: { program: Program; req: Simple; label: string; key: string }[] = [];
  for (const pp of plan.programs) {
    const program = cat.programs[pp.id];
    if (!program) continue;
    const visit = (r: Requirement, prefix: string) => {
      const eff = r.kind === 'choice' ? r.options[chosenOption(plan, program.id, r)] : r;
      if (!eff) return;
      if (eff.kind === 'group') { eff.requirements.forEach((c) => visit(c, `${prefix}${r.label}: `)); return; }
      if (eff.kind === 'pick' || eff.kind === 'credits' || eff.kind === 'oneOf') {
        out.push({ program, req: eff, label: prefix + r.label, key: `${program.id}|${r.id}` });
      }
    };
    program.requirements.forEach((r) => visit(r, ''));
  }
  return out;
}
