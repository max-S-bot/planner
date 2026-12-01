import type { Catalog, ChoiceRequirement, CountRequirement, Plan, Program, Requirement } from '../types';
import { allCodes, courseInfo, matches, takeTerms } from './courses';
import { equivalencyGe, examSummary, type ExamSummary } from './exams';
import { inPlan, isCompleted } from './terms';

type Simple = Exclude<Requirement, ChoiceRequirement>;

export interface ReqResult {
  /** The requirement as written (a `choice` stays a choice here). */
  req: Requirement;
  /** What is actually evaluated: the chosen option for a `choice`. */
  effective: Simple;
  chosen?: string;
  ok: boolean;
  /** Courses counted toward this requirement. */
  used: string[];
  /** oneOf/allOf: the closest option's missing courses. */
  missing: string[];
  /** oneOf: the closest option's completed courses. */
  have: string[];
  /** pick: number counted; credits: credits counted. */
  count: number;
  /** group: results of the sub-requirements. */
  children?: ReqResult[];
  /** Placeholders ("decide the course later") counted here: how many, and their credits. */
  slots?: { n: number; credits: number };
  /** count: what was counted (after the lower-division limit). */
  tally?: { courses: number; credits: number; upper: number; upperCredits: number; lower: number; lowerDropped: number };
}

export interface ProgramResult {
  program: Program;
  results: ReqResult[];
  /** Upper-division credits used by this program's upper-division requirements. */
  udCodes: string[];
}

export interface Evaluation {
  done: Set<string>;
  /** Times each completed/planned course is taken (repeatable courses can be taken more than once). */
  takes: Record<string, number>;
  programs: ProgramResult[];
  examCredits: number;
  courseCredits: number;
  total: number;
  perTerm: Record<number, number>;
  /** Placed courses with guessed credits. */
  assumedCredits: string[];
  exams: ExamSummary;
  ge: Record<string, string[]>;
  ud: UpperDivisionCheck | null;
}

export interface UpperDivisionCheck {
  perProgram: { program: Program; credits: number; need: number }[];
  distinct: number;
  needDistinct: number;
  shared: number;
  ok: boolean;
}

export function chosenOption(plan: Plan, programId: string, req: ChoiceRequirement): string {
  const pick = plan.programs.find((p) => p.id === programId)?.choices[req.id];
  return pick && req.options[pick] ? pick : Object.keys(req.options)[0];
}

/** Codes eligible for a pick/credits requirement. */
export function eligibleCodes(cat: Catalog, plan: Plan, req: Simple): string[] {
  if (req.kind === 'group') {
    return [...new Set(req.requirements.flatMap((r) => eligibleCodes(cat, plan, r.kind === 'choice' ? r.options[chosenOption(plan, '', r)] : r)))];
  }
  if (req.kind === 'oneOf') return [...new Set(req.options.flat())];
  if (req.kind === 'allOf') return req.courses;
  const set = new Set(req.pool ?? []);
  if (req.match?.length) {
    for (const code of allCodes(cat, plan)) {
      const info = courseInfo(cat, plan, code);
      if (req.match.some((m) => matches(m, info))) set.add(code);
    }
  }
  return [...set];
}

/** Placeholders per requirement, keyed "programId:reqId". */
export type Slots = Record<string, { n: number; credits: number }>;

/** Evaluation context shared by a program's requirements. */
interface Ctx {
  done: Set<string>;
  takes: Record<string, number>;
  used: Set<string>;
  slots: Slots;
  /** Placeholders the program's requirements counted, for count rules: credits and whether upper-division. */
  slotUsed: { credits: number; upper: boolean }[];
}

/** A requirement a placeholder can stand in for: an elective pick/credits, or a "one of" single courses. */
export function takesPlaceholder(req: Simple): boolean {
  return req.kind === 'pick' || req.kind === 'credits' || (req.kind === 'oneOf' && req.options.length > 0 && req.options.every((o) => o.length === 1));
}

function evalRequirement(cat: Catalog, plan: Plan, programId: string, req: Requirement, ctx: Ctx): ReqResult {
  const { done, used } = ctx;
  let effective: Simple;
  let chosen: string | undefined;
  if (req.kind === 'choice') {
    chosen = chosenOption(plan, programId, req);
    effective = req.options[chosen];
  } else effective = req;

  const base = { req, effective, chosen, used: [] as string[], missing: [] as string[], have: [] as string[], count: 0 };
  // Placeholders for this requirement (or, for a choice, for its chosen option).
  const slot = takesPlaceholder(effective) ? ctx.slots[`${programId}:${effective.id}`] ?? (effective !== req ? ctx.slots[`${programId}:${req.id}`] : undefined) : undefined;
  const useSlots = (n: number) => {
    if (!slot || n <= 0) return undefined;
    const k = Math.min(n, slot.n);
    const per = slot.credits / slot.n;
    const upper = eligibleCodes(cat, plan, effective).every((c) => courseInfo(cat, plan, c).upperDivision);
    for (let i = 0; i < k; i++) ctx.slotUsed.push({ credits: per, upper });
    return { n: k, credits: per * k };
  };
  switch (effective.kind) {
    case 'group': {
      const children = effective.requirements.map((r) => evalRequirement(cat, plan, programId, r, ctx));
      return { ...base, ok: children.every((c) => c.ok), used: [...new Set(children.flatMap((c) => c.used))], children };
    }
    case 'oneOf': {
      const hit = effective.options.find((o) => o.every((c) => done.has(c)));
      if (hit) { hit.forEach((c) => used.add(c)); return { ...base, ok: true, used: hit }; }
      let best = effective.options[0] ?? [], bn = -1;
      for (const o of effective.options) {
        const n = o.filter((c) => done.has(c)).length;
        if (n > bn) { bn = n; best = o; }
      }
      const slots = useSlots(1);
      if (slots) return { ...base, ok: true, slots };
      return { ...base, ok: false, have: best.filter((c) => done.has(c)), missing: best.filter((c) => !done.has(c)) };
    }
    case 'allOf': {
      // A course required more than once counts only when it's taken that many times.
      const times = effective.times ?? {};
      const enough = (c: string) => done.has(c) && (ctx.takes[c] ?? 1) >= (times[c] ?? 1);
      const have = effective.courses.filter(enough);
      effective.courses.filter((c) => done.has(c)).forEach((c) => used.add(c));
      return { ...base, ok: have.length === effective.courses.length, used: have, have, missing: effective.courses.filter((c) => !enough(c)) };
    }
    case 'count':
      return evalCount(cat, plan, base, effective, ctx);
    case 'pick': {
      const take = eligibleCodes(cat, plan, effective).filter((c) => done.has(c) && !used.has(c)).slice(0, effective.count);
      take.forEach((c) => used.add(c));
      const slots = useSlots(effective.count - take.length);
      const n = take.length + (slots?.n ?? 0);
      return { ...base, ok: n >= effective.count, used: take, count: n, slots };
    }
    case 'credits': {
      const take = eligibleCodes(cat, plan, effective).filter((c) => done.has(c) && !used.has(c));
      let sum = 0;
      take.forEach((c) => { sum += courseInfo(cat, plan, c).credits; used.add(c); });
      // Each placeholder adds its credits until the minimum is reached.
      let slots: ReqResult['slots'];
      if (slot && sum < effective.minCredits) {
        const per = slot.credits / slot.n;
        slots = useSlots(Math.min(slot.n, Math.ceil((effective.minCredits - sum) / (per || 1))));
        sum += slots?.credits ?? 0;
      }
      return { ...base, ok: sum >= effective.minCredits, used: take, count: sum, slots };
    }
  }
}

/** How a requirement marked satisfied by hand is described, for those with a common non-course route. */
export const MANUAL_LABEL: Record<string, string> = {
  ELWR: 'Marked satisfied (e.g. Directed Self-Placement)',
  AHI: 'Marked satisfied (e.g. high school U.S. history and government)',
};

/**
 * A count rule: limits over the courses in its pool/matchers, or (with neither) over everything the
 * program's other requirements counted (`ctx.used` when it runs). It doesn't consume courses.
 */
function evalCount(cat: Catalog, plan: Plan, base: Omit<ReqResult, 'ok'>, req: CountRequirement, ctx: Ctx): ReqResult {
  const scoped = req.pool?.length || req.match?.length;
  const candidates = [...new Set([
    ...(scoped ? eligibleCodes(cat, plan, req).filter((c) => ctx.done.has(c)) : []),
    ...(!scoped || req.withProgramCourses ? ctx.used : []),
  ])];
  // Placeholders counted by the program's other requirements are courses too (credits known, code not).
  const slotInfo = !scoped || req.withProgramCourses
    ? ctx.slotUsed.map((x, i) => ({ code: `placeholder ${i + 1}`, credits: x.credits, upperDivision: x.upper })) : [];
  const info = [...candidates.map((c) => courseInfo(cat, plan, c)), ...slotInfo];
  const upper = info.filter((i) => i.upperDivision);
  const lowerAll = info.filter((i) => !i.upperDivision);
  const lower = req.maxLower === undefined ? lowerAll : lowerAll.slice(0, req.maxLower);
  const counted = [...upper, ...lower];
  const sum = (xs: typeof info) => xs.reduce((a, i) => a + i.credits, 0);
  const tally = { courses: counted.length, credits: sum(counted), upper: upper.length, upperCredits: sum(upper), lower: lower.length, lowerDropped: lowerAll.length - lower.length };
  const ok = (req.minCourses === undefined || tally.courses >= req.minCourses)
    && (req.minCredits === undefined || tally.credits >= req.minCredits)
    && (req.minUpper === undefined || tally.upper >= req.minUpper)
    && (req.minUpperCredits === undefined || tally.upperCredits >= req.minUpperCredits);
  return { ...base, ok, used: counted.filter((i) => !i.code.startsWith('placeholder ')).map((i) => i.code), count: tally.courses, tally };
}

const isCount = (r: Requirement) => r.kind === 'count';

export function evaluateProgram(cat: Catalog, plan: Plan, program: Program, done: Set<string>, takes: Record<string, number> = {}, slots: Slots = {}): ProgramResult {
  const ctx: Ctx = { done, takes, used: new Set<string>(), slots, slotUsed: [] };
  // Count rules run last, over everything the other requirements counted.
  const results: ReqResult[] = new Array(program.requirements.length);
  program.requirements.forEach((r, i) => { if (!isCount(r)) results[i] = evalRequirement(cat, plan, program.id, r, ctx); });
  program.requirements.forEach((r, i) => { if (isCount(r)) results[i] = evalRequirement(cat, plan, program.id, r, ctx); });
  const ud = new Set<string>();
  results.forEach((r) => {
    if (r.req.upperDivision || r.effective.upperDivision) {
      r.used.forEach((c) => { if (courseInfo(cat, plan, c).upperDivision) ud.add(c); });
    }
  });
  return { program, results, udCodes: [...ud] };
}

/**
 * Evaluate the plan. With `attainedOnly`, only courses in completed terms (plus exam credit) count;
 * otherwise everything placed within the plan's terms counts.
 */
export function evaluate(cat: Catalog, plan: Plan, attainedOnly = false): Evaluation {
  const inScope = (t: number) => inPlan(plan, t) && (!attainedOnly || isCompleted(plan, t));
  const exams = examSummary(cat, plan);
  const covered = exams.covered;
  const placed = Object.entries(plan.placements).filter(([, t]) => inScope(t)).map(([c]) => c);
  const done = new Set([...placed, ...covered]);
  // Each take of a repeatable course counts (credits, per-term load, "take twice" requirements).
  const takes: Record<string, number> = {};
  covered.forEach((c) => { takes[c] = 1; });
  const takeList: [string, number][] = [];
  for (const code of placed) {
    for (const t of takeTerms(plan, code)) if (inScope(t)) takeList.push([code, t]);
  }
  takeList.forEach(([c]) => { takes[c] = (takes[c] ?? 0) + 1; });

  // Placeholders in scope: requirement slots (for programs on the plan) and GE slots.
  const holders = (plan.placeholders ?? []).filter((p) => inScope(p.term));
  const onPlan = new Set(plan.programs.map((p) => p.id));
  const slots: Slots = {};
  for (const p of holders) {
    if (p.for !== 'requirement' || !onPlan.has(p.program)) continue;
    const k = `${p.program}:${p.req}`;
    slots[k] = { n: (slots[k]?.n ?? 0) + 1, credits: (slots[k]?.credits ?? 0) + p.credits };
  }

  const programs = plan.programs
    .map((pp) => cat.programs[pp.id])
    .filter((p): p is Program => !!p)
    .map((p) => evaluateProgram(cat, plan, p, done, takes, slots));

  const examCredits = exams.credits;

  let courseCredits = 0;
  const perTerm: Record<number, number> = {};
  const assumedCredits: string[] = [];
  for (const [code, t] of takeList) {
    const info = courseInfo(cat, plan, code);
    courseCredits += info.credits;
    perTerm[t] = (perTerm[t] ?? 0) + info.credits;
    if (info.assumedCredits && !assumedCredits.includes(code)) assumedCredits.push(code);
  }
  // Placeholders carry their own (estimated) credits.
  for (const p of holders) {
    courseCredits += p.credits;
    perTerm[p.term] = (perTerm[p.term] ?? 0) + p.credits;
  }

  const ge: Record<string, string[]> = {};
  cat.index.ge.forEach((a) => (ge[a.code] = []));
  const addGe = (name: string, tags: string[]) => tags.forEach((t) => (ge[t] ??= []).push(name));
  placed.forEach((c) => addGe(c, geTags(cat, plan, c)));
  holders.forEach((p) => { if (p.for === 'ge') addGe(`${p.ge} course (not chosen yet)`, [p.ge]); });
  exams.awarded.forEach((a) => {
    if (!a.rule || a.forfeitedBy.length) return;
    addGe(`${a.exam.name} (${a.entry.score})`, a.rule.ge);
    // Course equivalencies bring their own GE areas (AP Spanish 5 -> SPAN 4 -> CC).
    equivalencyGe(cat, a.rule).forEach((x) => addGe(`${x.code} (via ${a.exam.name})`, x.ge));
  });
  majorGe(programs).forEach(({ name, ge }) => addGe(name, [ge]));
  plan.manualGe.forEach((g) => addGe(MANUAL_LABEL[g] ?? 'Marked satisfied (Plan tab)', [g]));

  return {
    done, takes, programs, examCredits, courseCredits, total: examCredits + courseCredits, perTerm,
    assumedCredits, exams, ge, ud: upperDivisionCheck(cat, plan, programs),
  };
}

/** Every evaluated requirement, including group members and the chosen option of a choice. */
function flatResults(results: ReqResult[]): ReqResult[] {
  return results.flatMap((r) => [r, ...flatResults(r.children ?? [])]);
}

/**
 * GE areas met through a major's own requirements (e.g. its Disciplinary Communication
 * requirement → DC). Only majors on the plan count: a course like AM 170A satisfies DC for an
 * Applied Math major, not for anyone else who takes it. All of a major's requirements marked for
 * an area must be met.
 */
export function majorGe(programs: ProgramResult[]): { name: string; ge: string }[] {
  const out: { name: string; ge: string }[] = [];
  for (const pr of programs) {
    if (pr.program.type !== 'major') continue;
    const marked = flatResults(pr.results).filter((r) => (r.req.satisfiesGe ?? r.effective.satisfiesGe)?.length);
    const areas = new Set(marked.flatMap((r) => r.req.satisfiesGe ?? r.effective.satisfiesGe ?? []));
    for (const ge of areas) {
      const reqs = marked.filter((r) => (r.req.satisfiesGe ?? r.effective.satisfiesGe ?? []).includes(ge));
      if (!reqs.every((r) => r.ok)) continue;
      const courses = [...new Set(reqs.flatMap((r) => r.used))];
      out.push({ name: `${courses.join(' + ')} (${pr.program.name} ${ge} requirement)`, ge });
    }
  }
  return out;
}

/** Requirements of the plan's majors that satisfy a GE area (for hints when it isn't met yet). */
export function majorGeRequirements(cat: Catalog, plan: Plan, ge: string): { program: string; label: string }[] {
  const out: { program: string; label: string }[] = [];
  const visit = (p: Program, r: Requirement) => {
    const eff = r.kind === 'choice' ? r.options[chosenOption(plan, p.id, r)] : r;
    if ((r.satisfiesGe ?? eff.satisfiesGe ?? []).includes(ge)) out.push({ program: p.name, label: r.label });
    else if (eff.kind === 'group') eff.requirements.forEach((c) => visit(p, c));
  };
  for (const pp of plan.programs) {
    const p = cat.programs[pp.id];
    if (p?.type === 'major') p.requirements.forEach((r) => visit(p, r));
  }
  return out;
}

/** GE areas a course carries: the catalog's designation, or what the student set on a custom course. */
export function geTags(cat: Catalog, plan: Plan, code: string): string[] {
  return courseInfo(cat, plan, code).ge;
}

function upperDivisionCheck(cat: Catalog, plan: Plan, programs: ProgramResult[]): UpperDivisionCheck | null {
  const withMin = programs.filter((p) => p.program.upperDivisionCredits);
  if (withMin.length < 2) return null;
  const cr = (codes: Iterable<string>) => [...codes].reduce((a, c) => a + courseInfo(cat, plan, c).credits, 0);
  const perProgram = withMin.map((p) => ({ program: p.program, credits: cr(p.udCodes), need: p.program.upperDivisionCredits! }));
  const all = new Set(withMin.flatMap((p) => p.udCodes));
  const counts = new Map<string, number>();
  withMin.forEach((p) => p.udCodes.forEach((c) => counts.set(c, (counts.get(c) ?? 0) + 1)));
  const shared = cr([...counts].filter(([, n]) => n > 1).map(([c]) => c));
  const distinct = cr(all);
  const needDistinct = perProgram.reduce((a, p) => a + p.need, 0);
  return { perProgram, distinct, needDistinct, shared, ok: perProgram.every((p) => p.credits >= p.need) && distinct >= needDistinct };
}

/** Which requirements (in the plan's programs) a course could count toward. */
export function requirementsFor(cat: Catalog, plan: Plan, code: string): string[] {
  const out: string[] = [];
  const info = courseInfo(cat, plan, code);
  const visit = (p: Program, r: Requirement) => {
    const eff = r.kind === 'choice' ? r.options[chosenOption(plan, p.id, r)] : r;
    if (eff.kind === 'group') { eff.requirements.forEach((c) => visit(p, c)); return; }
    let ok = false;
    if (eff.kind === 'oneOf') ok = eff.options.some((o) => o.includes(code));
    else if (eff.kind === 'allOf') ok = eff.courses.includes(code);
    else ok = !!eff.pool?.includes(code) || !!eff.match?.some((m) => matches(m, info));
    if (ok) out.push(`${p.name}: ${r.label}`);
  };
  for (const pp of plan.programs) {
    const p = cat.programs[pp.id];
    if (p) p.requirements.forEach((r) => visit(p, r));
  }
  return out;
}
