import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadCatalog } from '../src/catalog';
import { evaluate, evaluateProgram, requirementsFor } from '../src/engine/evaluate';
import { termLoadIssues } from '../src/engine/load';
import { defaultPlaceholderCredits, placeholderIssues, placeholderPrereqs, prereqSummary } from '../src/engine/placeholders';
import { examSummary } from '../src/engine/exams';
import { allPrereqIssues, prereqGaps } from '../src/engine/prereqs';
import { inferLastCompleted, planTerms } from '../src/engine/terms';
import { addPlaceholder, addProgram, addTake, defaultPlan, moveTake, removeTake, exportPlanJson, importPlanJson, keptCollegeCourses, PlanError, setCollege } from '../src/plan';
import type { Catalog, Plan, Program } from '../src/types';

const DIR = path.join(__dirname, '../public/data/ucsc/2026-27/');
let cat: Catalog;
beforeAll(async () => {
  cat = await loadCatalog(DIR, async (f) => JSON.parse(fs.readFileSync(f, 'utf8')));
});

function plan(over: Partial<Plan> = {}): Plan {
  return { ...defaultPlan(cat.index, new Date(2026, 8, 1).getTime()), ...over };
}

describe('catalog data', () => {
  it('loads every program listed in the index, keeping the hand-reviewed ones', () => {
    expect(Object.keys(cat.programs).sort()).toEqual(cat.index.programs.map((p) => p.id).sort());
    expect(cat.index.programs.length).toBeGreaterThan(100);
    for (const id of ['am-bs', 'cs-minor', 'ee-minor', 'phys-minor', 'stat-minor']) expect(cat.programs[id].status).toBe('reviewed');
    expect(cat.programs['psychology-ba'].status).toBe('draft');
  });
  it('every course code in every program exists in the catalog (or is a known gap)', () => {
    const missing = new Set<string>();
    const walk = (r: any): void => {
      if (r.kind === 'oneOf') r.options.flat().forEach((c: string) => !cat.courses[c] && missing.add(c));
      else if (r.kind === 'allOf') r.courses.forEach((c: string) => !cat.courses[c] && missing.add(c));
      else if (r.kind === 'pick' || r.kind === 'credits') (r.pool ?? []).forEach((c: string) => !cat.courses[c] && missing.add(c));
      else if (r.kind === 'group') r.requirements.forEach(walk);
      else if (r.kind === 'choice') Object.values(r.options).forEach(walk);
    };
    Object.values(cat.programs).forEach((p) => p.requirements.forEach(walk));
    expect([...missing]).toEqual(['CSE 131']); // referenced by the catalog's EE program, but not offered
  });
  it('every prerequisite token is a well-formed course code', () => {
    for (const c of Object.values(cat.courses)) {
      for (const g of c.prereqs ?? []) for (const t of g) expect(t).toMatch(/^[A-Z]+ \d+[A-Z]*~?$/);
    }
  });
});

describe('terms', () => {
  it('labels a fall start with academic-year rollover', () => {
    const t = planTerms(cat, plan({ start: { term: 'Fall', year: 2026 }, termCount: 4 }));
    expect(t.map((x) => x.label)).toEqual(['Fall 2026', 'Winter 2027', 'Spring 2027', 'Fall 2027']);
  });
  it('labels a winter start and summers', () => {
    const t = planTerms(cat, plan({ start: { term: 'Winter', year: 2027 }, summers: true, termCount: 4 }));
    expect(t.map((x) => x.label)).toEqual(['Winter 2027', 'Spring 2027', 'Summer 2027', 'Fall 2027']);
  });
});

describe('prerequisites', () => {
  it('flags a course placed before its prerequisite', () => {
    const p = plan({ placements: { 'MATH 19A': 1, 'MATH 19B': 0 } });
    const iss = allPrereqIssues(cat, p);
    expect(iss.map((i) => i.code)).toEqual(['MATH 19B']);
    expect(iss[0].gaps[0].hints).toContain('MATH 19A (planned later: Winter 2027)');
  });
  it('allows same-term placement only for concurrent (~) prerequisites', () => {
    // PHYS 5A needs MATH 19A earlier, MATH 19B same-or-earlier, PHYS 5L same-or-earlier.
    const p = plan({ placements: { 'MATH 19A': 0, 'MATH 19B': 1, 'PHYS 5A': 1, 'PHYS 5L': 1 } });
    expect(prereqGaps(cat, p, 'PHYS 5A')).toEqual([]);
    p.placements['MATH 19A'] = 1;
    expect(prereqGaps(cat, p, 'PHYS 5A')).toHaveLength(1);
  });
  it('counts exam credit as satisfying prerequisites', () => {
    const p = plan({ placements: { 'MATH 23A': 0 } });
    expect(prereqGaps(cat, p, 'MATH 23A')).toHaveLength(1);
    p.exams.push({ exam: 'ap-mathematics-calculus-bc', score: 5 });
    expect(prereqGaps(cat, p, 'MATH 23A')).toEqual([]);
  });
  it('ignores placements beyond the plan horizon', () => {
    const p = plan({ termCount: 2, placements: { 'MATH 19A': 5, 'MATH 19B': 1 } });
    expect(prereqGaps(cat, p, 'MATH 19B')[0].hints).toContain('MATH 19A (not in plan)');
  });
});

describe('requirements', () => {
  it('evaluates oneOf alternatives', () => {
    const p = plan({ programs: [{ id: 'am-bs', choices: {} }], placements: { 'MATH 20A': 0, 'MATH 20B': 1 } });
    const calc = evaluate(cat, p).programs[0].results.find((r) => r.req.id === 'calc')!;
    expect(calc.ok).toBe(true);
    expect(calc.used).toEqual(['MATH 20A', 'MATH 20B']);
  });
  it('matches AM electives by subject/number but excludes the core', () => {
    const p = plan({ programs: [{ id: 'am-bs', choices: {} }], placements: { 'AM 107': 9, 'AM 147': 8, 'AM 148': 9, 'CSE 101': 10 } });
    const udel = evaluate(cat, p).programs[0].results.find((r) => r.req.id === 'udel')!;
    expect(udel.used.sort()).toEqual(['AM 107', 'AM 148', 'CSE 101']);
    expect(udel.ok).toBe(true);
    expect(requirementsFor(cat, p, 'AM 107').some((s) => s.includes('Upper-division electives'))).toBe(true);
  });
  it('switches the evaluated requirement with the student’s choice', () => {
    const placements = { 'ECE 101': 6, 'ECE 101L': 6, 'ECE 103': 7, 'ECE 171': 7, 'ECE 171L': 7 };
    const core = (choice: string) => evaluate(cat, plan({ programs: [{ id: 'ee-minor', choices: { core: choice } }], placements }))
      .programs[0].results.find((r) => r.req.id === 'core')!;
    expect(core('Option 1').ok).toBe(true);
    expect(core('Option 2').ok).toBe(false);
    expect(core('Option 2').missing).toEqual(['ECE 141', 'PHYS 116A', 'PHYS 116C', 'PHYS 133']);
  });
  it('separates attained from planned', () => {
    const p = plan({ programs: [{ id: 'am-bs', choices: {} }], placements: { 'MATH 19A': 0, 'MATH 19B': 1 }, lastCompleted: 0 });
    const find = (attained: boolean) => evaluate(cat, p, attained).programs[0].results.find((r) => r.req.id === 'calc')!.ok;
    expect(find(false)).toBe(true);
    expect(find(true)).toBe(false);
  });
  it('checks upper-division credits across a major and minor', () => {
    const p = plan({ programs: [{ id: 'am-bs', choices: {} }, { id: 'stat-minor', choices: {} }], placements: { 'AM 147': 8, 'STAT 131': 8 } });
    const ud = evaluate(cat, p).ud!;
    expect(ud.needDistinct).toBe(65);
    expect(ud.shared).toBe(10); // AM 147 and STAT 131 count in both
  });
});

describe('group requirements', () => {
  // A synthetic program: a concentration choice whose options are groups.
  const prog = () => ({
    id: 'test-prog', name: 'Test', type: 'major' as const,
    requirements: [
      { id: 'core', label: 'Core', kind: 'allOf' as const, courses: ['MATH 19A'] },
      { id: 'conc', label: 'Concentration', kind: 'choice' as const, options: {
        Pure: { id: 'conc:Pure', label: 'Pure', kind: 'group' as const, requirements: [
          { id: 'p1', label: 'Linear algebra', kind: 'oneOf' as const, options: [['MATH 21'], ['AM 10']] },
          { id: 'p2', label: 'Two electives', kind: 'pick' as const, count: 2, pool: ['MATH 100', 'MATH 105A', 'MATH 19A'] },
        ] },
        Applied: { id: 'conc:Applied', label: 'Applied', kind: 'group' as const, requirements: [
          { id: 'a1', label: 'ODEs', kind: 'allOf' as const, courses: ['AM 20'] },
        ] },
      } },
    ],
  });
  const run = (placements: Record<string, number>, choice = 'Pure') => {
    const c = { ...cat, programs: { ...cat.programs, 'test-prog': prog() } };
    const p = plan({ programs: [{ id: 'test-prog', choices: { conc: choice } }], placements });
    return { res: evaluate(c, p).programs[0].results, c, p };
  };

  it('is met only when every sub-requirement is met', () => {
    expect(run({ 'MATH 19A': 0, 'MATH 21': 1, 'MATH 100': 2 }).res[1].ok).toBe(false);
    const { res } = run({ 'MATH 19A': 0, 'MATH 21': 1, 'MATH 100': 2, 'MATH 105A': 3 });
    expect(res[1].ok).toBe(true);
    expect(res[1].chosen).toBe('Pure');
    expect(res[1].children!.map((c) => c.ok)).toEqual([true, true]);
    expect(res[1].used.sort()).toEqual(['MATH 100', 'MATH 105A', 'MATH 21']);
  });
  it('shares the used set: a course counted by the core is not reused inside the group', () => {
    // MATH 19A is in the pick pool, but the core already used it.
    const { res } = run({ 'MATH 19A': 0, 'MATH 21': 1, 'MATH 100': 2 });
    expect(res[1].children![1].used).toEqual(['MATH 100']);
  });
  it('follows the chosen option and lists group courses in requirementsFor', () => {
    expect(run({ 'MATH 19A': 0, 'AM 20': 1 }, 'Applied').res[1].ok).toBe(true);
    const { c, p } = run({}, 'Pure');
    expect(requirementsFor(c, p, 'MATH 105A')).toEqual(['Test: Two electives']);
  });
});

describe('credits and GE', () => {
  it('awards exam credit by score from the chart', () => {
    const bc = (score: number) => examSummary(cat, plan({ exams: [{ exam: 'ap-mathematics-calculus-bc', score }] }));
    expect(bc(5).credits).toBe(8);
    expect([...bc(5).covered].sort()).toEqual(['MATH 11A', 'MATH 11B', 'MATH 19A', 'MATH 19B']);
    expect([...bc(3).covered].sort()).toEqual(['MATH 11A', 'MATH 19A']);
    expect(bc(2).credits).toBe(0);
    expect(bc(2).covered.size).toBe(0);
  });
  it('forfeits an exam when the plan includes a course it covers', () => {
    const p = plan({ placements: { 'MATH 19A': 0, 'MATH 21': 0 }, exams: [{ exam: 'ap-mathematics-calculus-bc', score: 5 }] });
    const ev = evaluate(cat, p);
    expect(ev.examCredits).toBe(0);
    expect(ev.courseCredits).toBe(10);
    expect(ev.exams.awarded[0].forfeitedBy).toEqual(['MATH 19A']);
    expect(ev.exams.covered.has('MATH 19B')).toBe(false);
    expect(ev.ge.MF.some((n) => n.startsWith('AP '))).toBe(false); // the exam's GE is forfeited; the courses' own MF remains
  });
  it('caps credits within a subject area but keeps equivalencies', () => {
    // Calculus AB (4) + BC (8) share the 8-unit mathematics cap; Physics 1 has no cap.
    const p = plan({ exams: [{ exam: 'ap-mathematics-calculus-ab', score: 5 }, { exam: 'ap-mathematics-calculus-bc', score: 5 }, { exam: 'ap-physics-1', score: 4 }] });
    const ex = examSummary(cat, p);
    expect(ex.capped.math).toEqual([12, 8]);
    expect(ex.credits).toBe(16);
    expect(ex.covered.has('MATH 19B')).toBe(true);
  });
  it('treats test-outs as completed courses that grant no credits', () => {
    const p = plan({ programs: [{ id: 'am-bs', choices: {} }], placements: { 'AM 129': 6, 'MATH 19A': 0, 'AM 10': 1, 'AM 20': 3 },
      testOuts: [{ code: 'CSE 20' }] });
    // AM 129 needs one of CSE 20/13S/30/ECE 13/ASTR 19 earlier: the CSE 20 test-out satisfies it.
    expect(prereqGaps(cat, p, 'AM 129')).toEqual([]);
    const ev = evaluate(cat, p);
    expect(ev.programs[0].results.find((r) => r.req.id === 'prog')!.ok).toBe(true);
    expect(ev.examCredits).toBe(0);
    expect(ev.courseCredits).toBe(20); // only the four placed courses
  });
  it('flags a placed course that was already tested out of', () => {
    const p = plan({ placements: { 'CSE 20': 0 }, testOuts: [{ code: 'CSE 20' }] });
    expect(examSummary(cat, p).redundantTestOuts).toEqual(['CSE 20']);
  });
  it('awards GE carried by an exam\'s course equivalencies (AP Spanish -> SPAN 4 -> CC)', () => {
    const ge = (score: number) => evaluate(cat, plan({ exams: [{ exam: 'ap-language-and-culture-spanish', score }] })).ge.CC;
    expect(ge(5)).toEqual(['SPAN 4 (via AP Language and Culture: Spanish)', 'SPAN 5 (via AP Language and Culture: Spanish)']);
    expect(ge(4)).toEqual(['SPAN 4 (via AP Language and Culture: Spanish)']);
    expect(ge(3)).toEqual([]);
  });
  it('reads prerequisites stated only in a course description (AM 195), and levels from the number', () => {
    expect(cat.courses['AM 195']).toMatchObject({ prereqs: [['AM 129', 'AM 209'], ['AM 112'], ['AM 147'], ['AM 170A']], level: 'upper' });
    expect(cat.courses['AM 195'].restriction).toMatch(/restricted to seniors/);
    expect(cat.courses['ANTH 106A'].level).toBe('upper');
    const p = plan({ placements: { 'AM 195': 3 } });
    expect(prereqGaps(cat, p, 'AM 195').map((g) => g.need)).toEqual([['AM 129', 'AM 209'], ['AM 112'], ['AM 147'], ['AM 170A']]);
  });

  describe('placeholders (decide the course later)', () => {
    const am = (over: Partial<Plan> = {}) => plan({ programs: [{ id: 'am-bs', choices: {} }], ...over });
    const result = (p: Plan, id: string, attained = false) => evaluate(cat, p, attained).programs[0].results.find((r) => r.req.id === id)!;

    it('fills an elective slot and a one-of, counting credits and term load', () => {
      const p = am({ placements: { 'AM 114': 1 } });
      addPlaceholder(p, { for: 'requirement', program: 'am-bs', req: 'ldel', term: 2, credits: 5 });
      expect(result(p, 'ldel')).toMatchObject({ ok: false, count: 1, slots: { n: 1, credits: 5 } }); // pick 2: one placeholder
      addPlaceholder(p, { for: 'requirement', program: 'am-bs', req: 'ldel', term: 3, credits: 5 });
      expect(result(p, 'ldel').ok).toBe(true);
      addPlaceholder(p, { for: 'requirement', program: 'am-bs', req: 'cap2', term: 8, credits: 5 });
      expect(result(p, 'cap2').ok).toBe(true);
      const ev = evaluate(cat, p);
      expect(ev.perTerm[2]).toBe(5);
      expect(ev.courseCredits).toBe(5 + 15);
    });

    it('counts as attained only once its term is completed', () => {
      const p = am();
      addPlaceholder(p, { for: 'requirement', program: 'am-bs', req: 'cap2', term: 3, credits: 5 });
      expect(result(p, 'cap2', true).ok).toBe(false);
      p.lastCompleted = 3;
      expect(result(p, 'cap2', true).ok).toBe(true);
      expect(placeholderIssues(cat, p).map((i) => i.kind)).toContain('completed'); // choose the course you took
    });

    it('a GE placeholder plans the area; PR defaults to 2 credits', () => {
      const p = plan();
      addPlaceholder(p, { for: 'ge', ge: 'CC', term: 1, credits: 5 });
      expect(evaluate(cat, p).ge.CC).toEqual(['CC course (not chosen yet)']);
      expect(defaultPlaceholderCredits(cat, p, { for: 'ge', ge: 'PR' })).toBe(2);
      expect(defaultPlaceholderCredits(cat, p, { for: 'ge', ge: 'CC' })).toBe(5);
      expect(placeholderPrereqs(cat, p, p.placeholders![0]).broad).toBe(true); // prerequisites vary by course
    });

    it('warns only when every option is blocked, listing shared prerequisites and the differences', () => {
      const p = am();
      const ph = addPlaceholder(p, { for: 'requirement', program: 'am-bs', req: 'cap2', term: 8, credits: 5 });
      const blocked = placeholderPrereqs(cat, p, ph);
      expect(blocked.issue).toBe(true);
      expect(prereqSummary(blocked)).toBe('Needs AM 112 and AM 147 and AM 170A; plus AM 129 (for AM 170B) or AM 129 or AM 209 (for AM 195)');
      // With AM 209 instead of AM 129, AM 195 works (AM 170B doesn't): no warning.
      Object.assign(p.placements, { 'AM 112': 4, 'AM 147': 5, 'AM 170A': 6, 'AM 209': 7 });
      const one = placeholderPrereqs(cat, p, ph);
      expect(one).toMatchObject({ issue: false, ready: ['AM 195'] });
      expect(one.blocked.map((b) => b.code)).toEqual(['AM 170B']);
    });

    it('never warns for broad pools, but reports how many options are ready', () => {
      const p = am();
      const ph = addPlaceholder(p, { for: 'requirement', program: 'am-bs', req: 'udel', term: 8, credits: 5 });
      const r = placeholderPrereqs(cat, p, ph);
      expect(r.broad).toBe(true);
      expect(r.options).toBeGreaterThan(8);
      expect(r.issue).toBe(false);
      expect(placeholderIssues(cat, p)).toEqual([]);
    });

    it('finds requirements inside the chosen concentration, and orphans them when it changes', () => {
      const p = plan({ programs: [{ id: 'computer-engineering-bs', choices: { concentration: 'Digital Hardware' } }] });
      addPlaceholder(p, { for: 'requirement', program: 'computer-engineering-bs', req: 'k2-r3', term: 8, credits: 5 });
      const conc = evaluate(cat, p).programs[0].results.find((r) => r.req.id === 'concentration')!;
      expect(conc.children!.find((c) => c.req.id === 'k2-r3')!.ok).toBe(true);
      p.programs[0].choices.concentration = 'Networks';
      expect(placeholderIssues(cat, p).map((i) => i.kind)).toEqual(['orphan']);
    });

    it('flags a placeholder whose program left the plan, and round-trips', () => {
      const p = am();
      addPlaceholder(p, { for: 'requirement', program: 'am-bs', req: 'cap2', term: 8, credits: 5 });
      expect(importPlanJson(exportPlanJson(p)).placeholders).toEqual(p.placeholders);
      p.programs = [];
      expect(placeholderIssues(cat, p).map((i) => i.kind)).toEqual(['orphan']);
      expect(evaluate(cat, p).courseCredits).toBe(5); // still counts its credits
    });
  });

  describe('Disciplinary Communication through the major', () => {
    const dc = (programs: string[], placements: Record<string, number>, over: Partial<Plan> = {}, attained = false) =>
      evaluate(cat, plan({ programs: programs.map((id) => ({ id, choices: {} })), placements, ...over }), attained).ge.DC;

    it('counts AM 170A as DC for an Applied Math major only', () => {
      expect(dc(['am-bs'], { 'AM 170A': 3 })).toEqual(['AM 170A (Applied Mathematics B.S. DC requirement)']);
      expect(dc(['mathematics-bs'], { 'AM 170A': 3 })).toEqual([]);
      expect(dc(['applied-physics-bs'], { 'AM 170A': 3 })).toEqual([]);
      expect(dc(['applied-mathematics-minor'], { 'AM 170A': 3 })).toEqual([]); // a minor's courses never give DC
      expect(dc(['am-bs'], {})).toEqual([]);
    });

    it('uses each major’s own DC courses', () => {
      expect(dc(['applied-physics-bs'], { 'PHYS 182': 3 })).toEqual(['PHYS 182 (Applied Physics B.S. DC requirement)']);
      // Double major: either major's DC fills the GE line.
      expect(dc(['mathematics-bs', 'am-bs'], { 'AM 170A': 3 })).toHaveLength(1);
    });

    it('is planned until the term is completed', () => {
      expect(dc(['am-bs'], { 'AM 170A': 3 }, { lastCompleted: 2 }, true)).toEqual([]);
      expect(dc(['am-bs'], { 'AM 170A': 3 }, { lastCompleted: 3 }, true)).toHaveLength(1);
    });

    it('is marked on generated majors’ DC requirements, and never on minors', () => {
      const marked = (id: string) => JSON.stringify(cat.programs[id].requirements).includes('"satisfiesGe":["DC"]');
      expect(marked('applied-physics-bs')).toBe(true);
      expect(marked('electrical-engineering-bs')).toBe(true);
      expect(Object.values(cat.programs).filter((p) => p.type === 'minor').some((p) => marked(p.id))).toBe(false);
    });
  });

  describe('count rules', () => {
    const UD = ['HIS 100', 'HIS 101C', 'HIS 101D', 'HIS 101E', 'HIS 101F', 'HIS 101H', 'HIS 103C', 'HIS 104C'];
    const LD = ['HIS 2A', 'HIS 2B', 'HIS 3A', 'HIS 4', 'HIS 5B', 'HIS 5C'];
    const prog = (over: object): Program => ({
      id: 't', name: 'T', type: 'major',
      requirements: [
        { id: 'count', label: 'Totals', kind: 'count', minCourses: 12, maxLower: 4, minUpper: 8, match: [{ subject: 'HIS' }], withProgramCourses: true, ...over },
        { id: 'survey', label: 'Survey', kind: 'oneOf', options: [['HIS 2A'], ['LIT 1']] },
      ],
    });
    const run = (codes: string[], over: object = {}) => {
      const p = plan({ placements: Object.fromEntries(codes.map((c) => [c, 0])) });
      const ev = evaluate(cat, p);
      return evaluateProgram(cat, p, prog(over), ev.done, ev.takes).results[0];
    };

    it('counts upper-division courses, and at most maxLower lower-division ones', () => {
      const r = run([...UD, ...LD]); // 8 UD + 6 LD, only 4 LD count
      expect(r.tally).toMatchObject({ courses: 12, upper: 8, lower: 4, lowerDropped: 2 });
      expect(r.ok).toBe(true);
      expect(run([...UD.slice(0, 7), ...LD]).ok).toBe(false); // 7 UD + 4 LD = 11 < 12, and < 8 UD
    });

    it('includes courses the program’s other requirements counted, and doesn’t consume them', () => {
      const r = run(['LIT 1', ...UD.slice(0, 2)], { match: [{ subject: 'XXX' }] });
      expect(r.used.sort()).toEqual(['LIT 1']); // only the survey's course (no XXX courses)
      const both = evaluateProgram(cat, plan({ placements: { 'HIS 2A': 0 } }), prog({}), new Set(['HIS 2A']), {}).results;
      expect(both[1].ok).toBe(true); // the survey still gets HIS 2A
      expect(both[0].used).toContain('HIS 2A');
    });

    it('checks credit bounds', () => {
      expect(run(UD.slice(0, 5), { minCourses: undefined, minUpper: undefined, minUpperCredits: 25 }).ok).toBe(true);
      expect(run(UD.slice(0, 4), { minCourses: undefined, minUpper: undefined, minUpperCredits: 25 }).ok).toBe(false);
    });

    it('is generated for History from its catalog text', () => {
      const r = cat.programs['history-ba'].requirements.find((x) => x.kind === 'count');
      expect(r).toMatchObject({ minCourses: 12, maxLower: 4, minUpper: 8, unverified: true });
    });
  });

  describe('repeatable courses', () => {
    it('keeps the first take in placements and the rest in extraPlacements', () => {
      const p = plan({ placements: { 'CRSN 55': 2 } });
      addTake(p, 'CRSN 55', 0); // earlier than the first: becomes the first
      expect(p.placements['CRSN 55']).toBe(0);
      expect(p.extraPlacements).toEqual({ 'CRSN 55': [2] });
      moveTake(p, 'CRSN 55', 2, 4);
      expect(p.extraPlacements).toEqual({ 'CRSN 55': [4] });
      removeTake(p, 'CRSN 55', 0); // removing the first promotes the next take
      expect(p.placements['CRSN 55']).toBe(4);
      expect(p.extraPlacements).toBeUndefined();
    });

    it('counts credits per take and meets "take twice" only with two takes', () => {
      const p = plan({ placements: { 'CRSN 55': 0 } });
      const req: Program = { id: 't', name: 'T', type: 'minor', requirements: [{ id: 'a', label: 'Twice', kind: 'allOf', courses: ['CRSN 55'], times: { 'CRSN 55': 2 } }] };
      const once = evaluate(cat, p);
      expect(evaluateProgram(cat, p, req, once.done, once.takes).results[0].ok).toBe(false);
      addTake(p, 'CRSN 55', 1);
      const twice = evaluate(cat, p);
      expect(twice.courseCredits).toBe(4);
      expect(twice.perTerm).toMatchObject({ 0: 2, 1: 2 });
      expect(evaluateProgram(cat, p, req, twice.done, twice.takes).results[0].ok).toBe(true);
      expect(importPlanJson(exportPlanJson(p)).extraPlacements).toEqual({ 'CRSN 55': [1] });
    });

    it('is generated from "take this course twice"', () => {
      const r = cat.programs['sustainability-studies-minor'].requirements.find((x) => x.kind === 'allOf' && x.times);
      expect(r).toMatchObject({ courses: ['CRSN 55'], times: { 'CRSN 55': 2 } });
      expect(cat.courses['CRSN 55'].repeatable).toBe(true);
    });
  });

  describe('IB exams', () => {
    const ib = (exams: Plan['exams']) => examSummary(cat, plan({ exams }));
    it('awards HL exams 5–7 and nothing below, plus the Diploma bonus', () => {
      expect(ib([{ exam: 'ib-hl-biology', score: 6 }]).credits).toBe(8);
      expect(ib([{ exam: 'ib-hl-biology', score: 4 }]).credits).toBe(0);
      expect(ib([{ exam: 'ib-diploma', score: 32 }]).credits).toBe(6);
      expect(ib([{ exam: 'ib-diploma', score: 29 }]).credits).toBe(0);
      expect(evaluate(cat, plan({ exams: [{ exam: 'ib-hl-biology', score: 5 }] })).ge.SI).toEqual(['IB HL Biology (5)']);
      expect(cat.exams.exams.some((e) => /standard level|\bSL\b/i.test(e.name))).toBe(false);
    });

    it('gives units once for the same subject on AP and IB, keeping equivalencies', () => {
      const s = ib([{ exam: 'ap-biology', score: 5 }, { exam: 'ib-hl-biology', score: 6 }]);
      expect(s.credits).toBe(8);
      expect(s.awarded[1].duplicateOf).toBe('AP Biology');
      expect(s.covered.has('BIOL 20A')).toBe(true); // AP Biology 5's equivalency stays
      // English: AP and IB English A share one 8-credit cap.
      expect(ib([{ exam: 'ap-english-language-and-composition', score: 4 }, { exam: 'ib-hl-english-a-literature', score: 6 }]).credits).toBe(8);
    });
  });

  it('treats Undeclared as a major with no requirements, replaced when a major is added', () => {
    const p = plan();
    addProgram(cat.index, p, 'undeclared');
    addProgram(cat.index, p, 'stat-minor');
    expect(p.programs.map((x) => x.id)).toEqual(['undeclared', 'stat-minor']);
    const ev = evaluate(cat, p);
    expect(ev.programs[0].results).toEqual([]);
    addProgram(cat.index, p, 'am-bs');
    expect(p.programs.map((x) => x.id)).toEqual(['stat-minor', 'am-bs']);
    addProgram(cat.index, p, 'undeclared'); // not with a major
    expect(p.programs.map((x) => x.id)).toEqual(['stat-minor', 'am-bs']);
  });

  it('warns about term loads over the maximum or below full-time, but not empty, summer or completed terms', () => {
    const issues = (over: Partial<Plan>) => { const p = plan(over); return termLoadIssues(cat, p, evaluate(cat, p)); };
    const four = { 'MATH 19A': 0, 'AM 10': 0, 'CSE 20': 0, 'LING 80D': 0 }; // 20 credits
    expect(issues({ placements: four })).toEqual([{ term: 0, credits: 20, kind: 'over', limit: 19, overridden: false }]);
    expect(issues({ placements: four, lastCompleted: 0 })).toEqual([]); // already taken
    expect(issues({ placements: four, loadOverrides: { 0: true } })[0].overridden).toBe(true);
    expect(issues({ placements: { 'MATH 19A': 1, 'AM 10': 1 } })).toEqual([{ term: 1, credits: 10, kind: 'under', limit: 12, overridden: false }]);
    // Term 3 is Summer 2027 when summers are on: a light summer is normal.
    expect(issues({ summers: true, placements: { 'MATH 19A': 3 } })).toEqual([]);
    expect(issues({ placements: {} })).toEqual([]); // empty terms aren't flagged
    const noLimits = { ...cat, index: { ...cat.index, termLoad: undefined } };
    const p = plan({ placements: four });
    expect(termLoadIssues(noLimits, p, evaluate(cat, p))).toEqual([]);
  });

  it('moves old GE overrides on custom courses onto the course', () => {
    const p = plan({ custom: [{ code: 'XFER 1', title: 'Transfer', credits: 4, ge: [], upperDivision: false }], geOverrides: { 'XFER 1': ['TA'], 'PHYS 5A': ['MF'] } });
    const back = importPlanJson(exportPlanJson(p));
    expect(back.custom[0].ge).toEqual(['TA']);
    expect(back.geOverrides).toEqual({ 'PHYS 5A': ['MF'] }); // cleared (with a notice) when the planner opens
  });

  it('round-trips load acknowledgements and still imports plans without them', () => {
    const p = plan({ loadOverrides: { 2: true } });
    expect(importPlanJson(exportPlanJson(p)).loadOverrides).toEqual({ 2: true });
    expect(importPlanJson(exportPlanJson(plan())).loadOverrides).toBeUndefined();
  });

  it('infers the last completed term from the date', () => {
    const p = plan(); // starts Fall 2026, no summers
    const at = (y: number, m: number, d: number) => inferLastCompleted(cat, p, new Date(y, m - 1, d, 12).getTime());
    expect(at(2026, 8, 1)).toBe(-2); // the summer before the start is still going
    expect(at(2026, 11, 27)).toBe(-1); // only the summer before the start has ended
    expect(at(2026, 12, 12)).toBe(-1); // Fall's last day
    expect(at(2026, 12, 13)).toBe(0); // Fall 2026 done
    expect(at(2027, 6, 20)).toBe(2); // Spring 2027 done
    expect(at(2027, 9, 1)).toBe(2); // summers aren't in this plan
    expect(at(2040, 1, 1)).toBe(p.termCount - 1); // past the end of the plan
    const s = plan({ summers: true });
    expect(inferLastCompleted(cat, s, new Date(2027, 8, 1).getTime())).toBe(3); // Summer 2027 is term 3
  });

  it('defaults the start to fall of the current academic year', () => {
    const y = (m: number, yr = 2026) => defaultPlan(cat.index, new Date(yr, m, 15).getTime()).start;
    expect(y(10)).toEqual({ term: 'Fall', year: 2026 }); // November
    expect(y(6)).toEqual({ term: 'Fall', year: 2026 }); // July (summer)
    expect(y(2, 2027)).toEqual({ term: 'Fall', year: 2026 }); // March (spring)
    expect(y(0, 2027)).toEqual({ term: 'Fall', year: 2026 }); // January (winter)
  });

  it('marks ELWR satisfied without a course or exam (Directed Self-Placement)', () => {
    const p = plan({ manualGe: ['ELWR'] });
    expect(evaluate(cat, p, true).ge.ELWR).toEqual(['Marked satisfied (e.g. Directed Self-Placement)']); // counts as attained
  });
  it('collects GE areas from catalog courses, custom courses, exams and manual entries', () => {
    const p = plan({ placements: { 'PHYS 5A': 2, 'ANTH 1': 0 }, custom: [{ code: 'ANTH 1', title: 'Intro', credits: 5, ge: ['CC'], upperDivision: false }],
      geOverrides: { 'PHYS 5A': ['SI'] }, exams: [{ exam: 'ap-statistics', score: 3 }], manualGe: ['TA'] });
    const ge = evaluate(cat, p).ge;
    expect(ge.CC).toEqual(['ANTH 1']);
    expect(ge.MF).toEqual(['PHYS 5A']); // from the catalog
    expect(ge.SI).toEqual([]); // an old override on a catalog course is ignored
    expect(ge.SR).toHaveLength(1);
    expect(ge.TA).toHaveLength(1);
  });
});

describe('college', () => {
  it('places the first-year and core courses, and swaps them when the college changes', () => {
    const p = plan();
    setCollege(cat.index, p, 'crown');
    expect(p.college).toBe('crown');
    expect(p.placements).toEqual({ 'CRWN 1A': -1, 'CRWN 1': 0 });
    p.placements['CRWN 1'] = 1; // moved by the student
    setCollege(cat.index, p, 'cowell');
    expect(p.placements).toEqual({ 'COWL 1A': -1, 'COWL 1': 1 });
    delete p.placements['COWL 1A']; // removed by the student: stays removed
    setCollege(cat.index, p, 'oakes');
    expect(p.placements).toEqual({ 'OAKS 1': 1 });
    setCollege(cat.index, p, undefined);
    expect(p.college).toBeUndefined();
    expect(p.placements).toEqual({});
  });
  it('only changes terms that are not completed yet', () => {
    // Crown student who finished the summer course and fall quarter, then switches colleges.
    const p = plan();
    setCollege(cat.index, p, 'crown');
    p.lastCompleted = 0;
    setCollege(cat.index, p, 'porter');
    expect(p.college).toBe('porter');
    expect(p.placements).toEqual({ 'CRWN 1A': -1, 'CRWN 1': 0 }); // history untouched, nothing new added
    expect(keptCollegeCourses(cat.index, p)).toEqual(['CRWN 1A', 'CRWN 1']);
    expect(evaluate(cat, p).ge.CORE).toEqual(['CRWN 1']); // the old core course still counts

    // Only the summer course is done: the core course moves to the new college.
    const q = plan();
    setCollege(cat.index, q, 'crown');
    q.lastCompleted = -1;
    setCollege(cat.index, q, 'porter');
    expect(q.placements).toEqual({ 'CRWN 1A': -1, 'PRTR 1': 0 });

    // Choosing a college for the first time doesn't write into completed terms.
    const r = plan({ lastCompleted: -1 });
    setCollege(cat.index, r, 'oakes');
    expect(r.placements).toEqual({ 'OAKS 1': 0 });
  });
  it('counts the college core course for the CORE requirement', () => {
    const p = plan();
    setCollege(cat.index, p, 'merrill');
    const ev = evaluate(cat, p);
    expect(ev.ge.CORE).toEqual(['MERR 1']);
    expect(ev.courseCredits).toBe(6); // MERR 1A (1) + MERR 1 (5)
  });
});

describe('plan import/export', () => {
  it('round-trips through JSON', () => {
    const p = plan({ name: 'Test', college: 'kresge', programs: [{ id: 'ee-minor', choices: { conc: 'Power and Energy' } }], placements: { 'MATH 19A': -1 },
      custom: [{ code: 'X 1', title: 't', credits: 2, ge: ['PR'], upperDivision: false, assumedCredits: true }], exams: [{ exam: 'ap-statistics', score: 3 }], testOuts: [{ code: 'CSE 20' }] });
    expect(importPlanJson(exportPlanJson(p))).toEqual(p);
  });
  it('migrates version 1 files', () => {
    const v1 = { ...JSON.parse(exportPlanJson(plan())), version: 1, exams: { calc: {}, em: { credits: 4 } } };
    expect(importPlanJson(JSON.stringify(v1)).exams).toEqual([
      { exam: 'ap-mathematics-calculus-bc', score: 5 }, { exam: 'ap-physics-c-electricity-and-magnetism', score: 4 }]);
  });
  it('ignores credits on test-outs from older files', () => {
    const f = JSON.parse(exportPlanJson(plan()));
    f.testOuts = [{ code: 'CSE 20', credits: 5 }];
    expect(importPlanJson(JSON.stringify(f)).testOuts).toEqual([{ code: 'CSE 20' }]);
  });
  it('migrates version 2 files (adds empty test-outs)', () => {
    const v2 = JSON.parse(exportPlanJson(plan()));
    v2.version = 2; delete v2.testOuts;
    const p = importPlanJson(JSON.stringify(v2));
    expect(p.version).toBe(3);
    expect(p.testOuts).toEqual([]);
  });
  it('rejects non-plan JSON with a readable message', () => {
    expect(() => importPlanJson('{"hello":1}')).toThrow(PlanError);
    expect(() => importPlanJson('not json')).toThrow('not valid JSON');
    const bad = JSON.parse(exportPlanJson(plan()));
    bad.placements = { 'MATH 19A': 'Fall' };
    expect(() => importPlanJson(JSON.stringify(bad))).toThrow('placement of "MATH 19A"');
  });
});
