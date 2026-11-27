import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain JS module used by the data scripts
import { parseRequirements } from '../scripts/lib/ucsc-prereqs.mjs';

const p = (t: string) => parseRequirements(t);

describe('UCSC prerequisite parser', () => {
  it('parses simple OR and AND-of-OR clauses', () => {
    expect(p('Prerequisite(s): MATH 19A or MATH 20A.').prereqs).toEqual([['MATH 19A', 'MATH 20A']]);
    expect(p('Prerequisite(s): AM 10 or MATH 21; and AM 20 or MATH 24.').prereqs).toEqual([['AM 10', 'MATH 21'], ['AM 20', 'MATH 24']]);
    expect(p('Prerequisite(s): AM 212A and AM 217.').prereqs).toEqual([['AM 212A'], ['AM 217']]);
    expect(p('Prerequisite: CSE 244A.').prereqs).toEqual([['CSE 244A']]);
  });

  it('uses the word after a separator as its connector', () => {
    // ; or  -> OR of AND-pairs, distributed into CNF
    expect(p('Prerequisite(s): CSE 15 and CSE 15L; or CSE 101.').prereqs).toEqual([['CSE 15', 'CSE 101'], ['CSE 15L', 'CSE 101']]);
    // ", or" list with an AND at the end
    expect(p('Prerequisite(s): CSE 12; and CSE 13E, or CSE 13S, or ECE 13, or CSE 15 and CSE 15L. CSE 16 recommended.').prereqs).toEqual([
      ['CSE 12'], ['CSE 13E', 'CSE 13S', 'ECE 13', 'CSE 15'], ['CSE 13E', 'CSE 13S', 'ECE 13', 'CSE 15L'],
    ]);
    expect(p('Prerequisite(s): CSE 123A, and CSE 185E or CSE 185S.').prereqs).toEqual([['CSE 123A'], ['CSE 185E', 'CSE 185S']]);
    expect(p('Prerequisite(s): AM 114 or AM 214, or ECE 240 or ECE 241, or MATH 145.').prereqs).toEqual([['AM 114', 'AM 214', 'ECE 240', 'ECE 241', 'MATH 145']]);
  });

  it('drops things the planner cannot check, with notes', () => {
    const r = p('Prerequisite(s): CSE 130 or CSE 131 or permission of instructor. Enrollment restricted to School of Engineering majors.');
    expect(r.prereqs).toEqual([['CSE 130', 'CSE 131']]);
    expect(r.notes).toContain('or permission of instructor');
    expect(r.restriction).toBe('Enrollment restricted to School of Engineering majors.');
    expect(p('Prerequisite(s): CSE 180 (or equivalent) or CSE 214 or consent of instructor.').prereqs).toEqual([['CSE 180', 'CSE 214']]);
    const w = p('Prerequisite(s): ECON 166A or CSE 166A; satisfaction of the Entry Level Writing and Composition requirements.');
    expect(w.prereqs).toEqual([['ECON 166A', 'CSE 166A']]);
    expect(w.notes).toContain('Entry Level Writing and Composition requirement');
  });

  it('handles concurrent enrollment and subject carry-forward', () => {
    expect(p('Prerequisite(s): CSE 150. Concurrent enrollment in CSE 151 is required.').prereqs).toEqual([['CSE 150'], ['CSE 151~']]);
    expect(p(',Prerequisites: CSE 150 and CSE 101. Concurrent enrollment in course CSE 156L is required.').prereqs).toEqual([['CSE 150'], ['CSE 101'], ['CSE 156L~']]);
    expect(p('Prerequisite(s): previous or concurrent enrollment in PHYS 5A.').prereqs).toEqual([['PHYS 5A~']]);
    expect(p('Prerequisite(s): MATH 19A or 20A.').prereqs).toEqual([['MATH 19A', 'MATH 20A']]);
  });

  it('returns no prerequisites for restriction-only text', () => {
    const r = p('Enrollment is restricted to graduate students. Undergraduates may enroll by permission of the instructor.');
    expect(r.prereqs).toEqual([]);
    expect(r.restriction).toContain('graduate students');
    expect(p('Prerequisites: Enrollment is restricted to graduate students.').prereqs).toEqual([]);
  });

  it('drops non-course alternatives and clauses, keeping them as notes', () => {
    // An OR with an uncheckable alternative is dropped (MATH 19A must not demand MATH 3 from placement students).
    const r = p('Prerequisite(s): MATH 3 or a score of 400 or higher on the mathematics placement examination.');
    expect(r.prereqs).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/Not checked: a score of 400\+ on the mathematics placement examination/);
    expect(p('Prerequisite(s): basic knowledge of mathematical analysis is assumed.').prereqs).toEqual([]);
    expect(p('Prerequisite(s): STAT 131; graduate standing.').prereqs).toEqual([['STAT 131']]);
  });

  it('handles catalog quirks', () => {
    expect(p('Prerequisite(s): BIOL 20A and previous or concurrent enrollment in BIOE 20B .').prereqs).toEqual([['BIOL 20A'], ['BIOE 20B~']]);
    expect(p('Prerequisite(s): PHYS 133 , and either ASTR 119 or ASTR 19 or CSE 20 .').prereqs).toEqual([['PHYS 133'], ['ASTR 119', 'ASTR 19', 'CSE 20']]);
    expect(p('Prerequisite(s): CSE 20, CSE 20 Testout, or BME160.').prereqs).toEqual([['CSE 20', 'BME 160']]);
    expect(p('Prerequisite(s): HIS 1 (for history majors).').prereqs).toEqual([['HIS 1']]);
  });

  it('expands "N of the following" exactly', () => {
    expect(p('Prerequisite(s): two of the following courses: ANTH 1, ANTH 2, or ANTH 3; satisfaction of the Entry Level Writing and Composition requirements.').prereqs)
      .toEqual([['ANTH 1', 'ANTH 2'], ['ANTH 1', 'ANTH 3'], ['ANTH 2', 'ANTH 3']]);
    expect(p('Prerequisite(s): ANTH 1; ANTH 102A recommended.').prereqs).toEqual([['ANTH 1']]);
    expect(p('Prerequisite(s): Must be taken concurrently with ANTH 161S.').prereqs).toEqual([['ANTH 161S~']]);
    expect(p('Prerequisite(s): satisfaction of the Entry Level Writing and Composition requirements, and ANTH 151D.').prereqs).toEqual([['ANTH 151D']]);
  });

  it('continues the course list into the next sentence, fixes subject case, spreads concurrency', () => {
    expect(p('Prerequisite(s): satisfaction of the Entry Level Writing and Composition requirements. CSE 20 or CSE 13S ; and AM 114 ; or by instructor permission. Enrollment is restricted to juniors.').prereqs)
      .toEqual([['CSE 20', 'CSE 13S'], ['AM 114']]);
    expect(parseRequirements('Prerequisite(s): Previous or concurrent enrollment in Phys 6B.', { subjects: new Set(['PHYS']) }).prereqs).toEqual([['PHYS 6B~']]);
    expect(p('Prerequisite(s): concurrent enrollment in PHYS 5A or PHYS 15A is required.').prereqs).toEqual([['PHYS 5A~', 'PHYS 15A~']]);
  });

  it('keeps the course group when the other alternative is exam credit', () => {
    expect(p('Prerequisite(s): MATH 11A or MATH 19A or MATH 20A or qualifying exam. See the UCSC Exam Equivalency Chart in the Undergraduate Academic Program section of the catalog for details.').prereqs)
      .toEqual([['MATH 11A', 'MATH 19A', 'MATH 20A']]);
    expect(p('Prerequisites: ECE 177 or equivalent or instructor approval. Enrollment is restricted to seniors.').prereqs).toEqual([['ECE 177']]);
  });

  it('refuses to guess on text it does not understand', () => {
    expect(p('Prerequisite(s): CSE 20 or CSE 30 and CSE 16.').prereqs).toBeNull(); // ambiguous precedence
    expect(p('Prerequisite(s): AM 10 or MATH 21; and AM 20 or MATH 24; or PHYS 116A.').prereqs).toBeNull();
  });
});
