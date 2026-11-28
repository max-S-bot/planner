// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadCatalog } from '../src/catalog';
import { defaultPlan } from '../src/plan';
import { parseTranscript, transcriptToPlan, TranscriptError } from '../src/transcript';
import type { Catalog } from '../src/types';
import { showWelcome } from '../src/ui/welcome';

const DIR = path.join(__dirname, '../public/data/ucsc/2026-27/');
let cat: Catalog;
beforeAll(async () => {
  cat = await loadCatalog(DIR, async (f) => JSON.parse(fs.readFileSync(f, 'utf8')));
});

// A synthetic transcript in the MyUCSC report's markup: nested tables, one row per printed line,
// milestone names as paragraphs. (Fake student; no real transcript is checked in.)
const tr = (...cells: string[]) => `<tr>${cells.map((c) => `<td><p><span>${c}</span></p></td>`).join('')}</tr>`;
const tbl = (...rows: string[]) => `<table><tbody>${rows.join('')}</tbody></table>`;
const term = (label: string, plans: string[], courses: string[][]) => tbl(tr(tbl(tr(`<b>${label}</b>`))
  + plans.map((p) => tbl(tr('Plan:', p))).join(''))) + tbl(tr(tbl(tr('Course', 'Description', 'Attempted', 'Earned', 'Grade', 'Points'), ...courses.map((c) => tr(...c)))))
  + tbl(tr('Term GPA', '0.00', 'Term Totals', '5.00', '5.00', '0.00', '0.000'));
const transcript = (body: string) => `<html><head><title>Transcript Report</title></head><body>
  ${tbl(tr('Name:', 'Student, Test'), tr('Student ID:', '0000000'))}
  <p>Test Credits:</p>${tbl(tr('', '', '', 'Attempted', 'Earned', '', 'Points'), tr('Test&nbsp; Trans GPA:', '0.000', 'Transfer Totals:', '20.000', '20.000', '', '0.000'))}
  <p><b>Beginning of </b><b>Undergraduate</b><b> Record</b></p>${body}
  <p>Non-Course Milestones</p>
  <p>Univ. of Calif. Entry Level Writing Requirement</p>${tbl(tr('Status:', 'Completed'))}
  <p>American History Requirement</p>${tbl(tr('Status:', 'Completed'))}
  <p>American Institutions Requirement</p>${tbl(tr('Status:', 'Not Completed'))}
  </body></html>`;
const SAMPLE = transcript(
  term('2026 Summer Quarter', ['Non-Degree'], [['STEV ', '1A', 'Univ Life', '1.00', '1.00', 'P', '0.000']])
  + term('2026 Fall Quarter', ['Computer Science', 'Stevenson College'], [
    ['MATH', '19A', 'Calculus', '5.00', '5.00', 'B+', '16.5'], ['STEV', '1', 'Core', '5.00', '5.00', 'A', '20'],
    ['CSE', '20', 'Beginning Programming', '5.00', '0.00', 'F', '0']])
  + term('2027 Winter Quarter', ['Computer Science', 'Stevenson College'], [
    ['CSE', '20', 'Beginning Programming', '5.00', '0.00', '', '0'], ['ZZZ', '1', 'Mystery Course', '3.00', '0.00', '', '0']])
  + term('2027 Summer Quarter', ['Computer Science', 'Statistics Minor', 'Stevenson College'], [
    ['MATH', '19B', 'Calculus', '5.00', '0.00', '', '0']]));

describe('transcript import', () => {
  it('reads terms, courses, plans, milestones and test-credit totals', () => {
    const t = parseTranscript(SAMPLE);
    expect(t.terms.map((x) => `${x.name} ${x.year}`)).toEqual(['Summer 2026', 'Fall 2026', 'Winter 2027', 'Summer 2027']);
    expect(t.terms[1].courses[0]).toEqual({ code: 'MATH 19A', title: 'Calculus', attempted: 5, earned: 5, grade: 'B+' });
    expect(t.terms[1].plans).toEqual(['Computer Science', 'Stevenson College']);
    expect(t.testCredits).toBe(20);
    expect(t.milestones['American Institutions Requirement']).toBe('Not Completed');
    expect(JSON.stringify(t)).not.toContain('0000000'); // the student ID isn't kept
  });

  it('builds a plan: start term, summers, completed vs in progress, retakes, college, programs', () => {
    const { plan, notes, programSearch } = transcriptToPlan(cat, parseTranscript(SAMPLE), defaultPlan(cat.index), new Date(2027, 1, 10).getTime());
    expect(plan.start).toEqual({ term: 'Fall', year: 2026 });
    expect(plan.summers).toBe(true); // a summer after the start has courses
    // Fall 2026 = 0, Winter 2027 = 1, Spring = 2, Summer 2027 = 3; the summer before the start = -1.
    expect(plan.placements).toEqual({ 'STEV 1A': -1, 'MATH 19A': 0, 'STEV 1': 0, 'CSE 20': 1, 'ZZZ 1': 1, 'MATH 19B': 3 });
    expect(plan.lastCompleted).toBe(0); // on Feb 10, 2027 Fall has ended and Winter hasn't
    expect(plan.college).toBe('stevenson');
    expect(plan.custom).toEqual([{ code: 'ZZZ 1', title: 'Mystery Course', credits: 3, ge: [], upperDivision: false }]);
    // "Computer Science" is both a B.A. and a B.S.: left for the student, with the search pre-filled.
    expect(plan.programs).toEqual([{ id: 'stat-minor', choices: {} }]);
    expect(programSearch).toEqual({ major: 'Computer Science', minor: '' });
    expect(plan.manualGe).toEqual(['ELWR']); // AHI needs both history and institutions
    const all = notes.join('\n');
    expect(all).toContain('Not imported (no credit earned): CSE 20 (F, Fall 2026)');
    expect(all).toContain('20 credits of test credit');
    expect(all).toMatch(/Computer Science B\.A\. and Computer Science B\.S\./);
  });

  it('imports an undeclared student as Undeclared', () => {
    const html = transcript(term('2026 Fall Quarter', ['Undeclared', 'Stevenson College'], [['MATH', '19A', 'Calculus', '5.00', '0.00', '', '0']]));
    const { plan, notes } = transcriptToPlan(cat, parseTranscript(html), defaultPlan(cat.index), new Date(2026, 10, 1).getTime());
    expect(plan.programs).toEqual([{ id: 'undeclared', choices: {} }]);
    expect(notes.join(' ')).toContain('Major: undeclared');
  });

  it('keeps a passed retake of a repeatable course as another take', () => {
    const html = transcript(term('2026 Fall Quarter', ['Stevenson College'], [['CRSN', '55', 'Practicum', '2.00', '2.00', 'P', '0']])
      + term('2027 Winter Quarter', ['Stevenson College'], [['CRSN', '55', 'Practicum', '2.00', '0.00', '', '0'], ['MATH', '19A', 'Calculus', '5.00', '0.00', '', '0']]));
    const { plan, notes } = transcriptToPlan(cat, parseTranscript(html), defaultPlan(cat.index), new Date(2027, 1, 1).getTime());
    expect(plan.placements['CRSN 55']).toBe(0);
    expect(plan.extraPlacements).toEqual({ 'CRSN 55': [1] });
    expect(notes.join(' ')).toContain('Taken more than once (repeatable for credit): CRSN 55');
  });

  it('rejects files that are not transcripts', () => {
    expect(() => parseTranscript('<html><body><p>hello</p></body></html>')).toThrow(TranscriptError);
  });

  it('opens the new-plan form pre-filled from the start screen', async () => {
    document.body.innerHTML = '<div id="welcome"></div>';
    window.scrollTo = () => {};
    showWelcome(document.getElementById('welcome')!, cat, null, () => {});
    const input = document.getElementById('transcriptfile') as HTMLInputElement;
    const file = new File([SAMPLE], 'SSR_TSPRT_H.htm');
    Object.defineProperty(file, 'text', { value: async () => SAMPLE }); // jsdom's File lacks text()
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 20));
    const text = document.getElementById('welcome')!.textContent!;
    expect(text).toContain('From your transcript');
    expect(text).toContain('Imported 6 courses');
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Search majors"]')!.value).toBe('Computer Science');
  });
});
