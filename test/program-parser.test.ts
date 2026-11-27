import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain JS module used by the data scripts
import { classify, parseProgramPage } from '../scripts/lib/ucsc-program-parser.mjs';

// Minimal pages in the catalog's markup (SmartCatalog): headings, <p> instructions, course tables.
const row = (code: string, title = 'Course') => `<tr><td class="sc-coursenumber"><a class="sc-courselink" href="#">${code}</a></td><td class="sc-coursetitle">${title}</td><td><p class="credits">5</p></td></tr>`;
const sep = (title: string) => `<tr><td class="sc-coursenumber"><a class="sc-courselink" href="#"> </a></td><td class="sc-coursetitle">${title}</td><td><p class="credits"></p></td></tr>`;
const table = (...rows: string[]) => `<table>${rows.join('')}</table>`;
const page = (body: string, title = 'Test Program B.S.') =>
  `<div id="main"><h1>${title}</h1><h2>Information and Policies</h2><h3>Transfer Information and Policy</h3><h5>One of the following:</h5>${table(row('MATH 3'))}${body}</div><div id="footer"></div>`;
const parse = (body: string, id = 'test-bs') => parseProgramPage(page(body), { id, url: 'https://example/test', division: 'd', department: 'x' });
const strip = (r: unknown) => JSON.parse(JSON.stringify(r));

describe('program page parser', () => {
  it('reads "one of" tables, Either/or series, and "all of" tables; skips transfer sections', () => {
    const { program } = parse(`<h3>Course Requirements</h3><h4>Lower-Division Courses</h4>
      <h5>Choose one of the following series:</h5>${table(sep('Either these courses'), row('MATH 19A'), row('MATH 19B'), sep('or these courses'), row('MATH 20A'), row('MATH 20B'))}
      <h5>Plus one of the following courses:</h5>${table(row('AM 10'), row('MATH 21'))}
      <h4>Upper-Division Courses</h4><h5>Complete the following core courses:</h5>${table(row('AM 100'), row('AM 112'))}`);
    const r = strip(program.requirements);
    expect(r.map((x: { kind: string }) => x.kind)).toEqual(['oneOf', 'oneOf', 'allOf']);
    expect(r[0].options).toEqual([['MATH 19A', 'MATH 19B'], ['MATH 20A', 'MATH 20B']]);
    expect(r[1].options).toEqual([['AM 10'], ['MATH 21']]);
    expect(r[2]).toMatchObject({ courses: ['AM 100', 'AM 112'], upperDivision: true });
    expect(JSON.stringify(r)).not.toContain('MATH 3'); // the transfer-section table was skipped
    expect(program).toMatchObject({ status: 'draft', type: 'major', name: 'Test Program B.S.' });
  });

  it('merges sub-lists under one elective heading and reads the count from its prose', () => {
    const { program, flags } = parse(`<h3>Course Requirements</h3><h4>Upper-Division Electives</h4>
      <p>Students take three upper-division electives from the lists below.</p>
      <h5>Possible CSE Electives</h5>${table(row('CSE 101'), row('CSE 102'))}
      <h5>Possible EART Electives</h5>${table(row('EART 112'))}<h6>Either of the following courses:</h6>${table(row('EART 125'), row('EART 225'))}`);
    expect(program.requirements).toHaveLength(1);
    expect(strip(program.requirements[0])).toMatchObject({ kind: 'pick', count: 3, pool: ['CSE 101', 'CSE 102', 'EART 112', 'EART 125', 'EART 225'], unverified: true });
    expect(flags.join(' ')).toMatch(/elective count read from prose/);
  });

  it('combines "Either these" / "Or these" tables into one requirement', () => {
    const { program } = parse(`<h3>Course Requirements</h3><h4>Comprehensive Requirement</h4>
      <h5>Either these two courses:</h5>${table(row('AM 170A'), row('AM 170B'))}
      <h5>Or these two courses:</h5>${table(row('AM 170A'), row('AM 195'))}`);
    expect(strip(program.requirements)).toEqual([expect.objectContaining({ kind: 'oneOf', label: 'Comprehensive Requirement', options: [['AM 170A', 'AM 170B'], ['AM 170A', 'AM 195']] })]);
  });

  it('turns per-h2 requirement blocks into a concentration choice of groups', () => {
    const html = `<div id="main"><h1>Music B.A.</h1><h2>Information and Policies</h2>
      <h3>Course Requirements</h3><h5>Take this course</h5>${table(row('MUSC 30A'))}
      <h2>Western Music Concentration</h2><h3>Course Requirements</h3><h5>Take two of these courses</h5>${table(row('MUSC 101A'), row('MUSC 101B'), row('MUSC 101C'))}</div><div id="footer"></div>`;
    const { program } = parseProgramPage(html, { id: 'music-ba', url: '', division: 'a', department: 'm' });
    const [choice] = strip(program.requirements);
    expect(choice.kind).toBe('choice');
    expect(Object.keys(choice.options)).toEqual(['General', 'Western Music Concentration']);
    expect(choice.options['Western Music Concentration']).toMatchObject({ kind: 'group', requirements: [{ kind: 'pick', count: 2 }] });
  });

  it('reads minor pages (h2 "Course Requirements") and keeps table-less rules as unchecked notes', () => {
    const html = `<div id="main"><h1>History Minor</h1><h2>Course Requirements</h2>
      <p>A minimum of 8 courses is required, of which no more than three may be lower-division.</p>
      <h3>Lower-Division Courses</h3><h4>Survey (1 Course)</h4>${table(row('HIS 10A'), row('HIS 10B'))}${table(row('HIS 40A'))}
      <h3>Upper-Division Courses</h3><h4>Additional Courses (5 Courses)</h4><p>Five upper-division history courses from any region.</p></div><div id="footer"></div>`;
    const { program } = parseProgramPage(html, { id: 'history-minor', url: '', division: 'h', department: 'h' });
    expect(program.type).toBe('minor');
    expect(strip(program.requirements)).toEqual([expect.objectContaining({ kind: 'oneOf', options: [['HIS 10A'], ['HIS 10B'], ['HIS 40A']] })]);
    expect(program.unchecked[0]).toMatch(/A minimum of 8 courses/);
    expect(program.unchecked).toContain('Additional Courses (5 Courses): Five upper-division history courses from any region.');
    expect(program.prose).toContain('no more than three may be lower-division');
  });

  it('classifies instruction phrasings', () => {
    expect(classify('Plus one of the following courses:')).toEqual({ kind: 'oneOf' });
    expect(classify('Take two of these courses')).toEqual({ kind: 'pick', count: 2 });
    expect(classify('Lower-Division Survey (1 Course)')).toEqual({ kind: 'oneOf' });
    expect(classify('Three general electives chosen from the following')).toEqual({ kind: 'pick', count: 3 });
    expect(classify('Plus the following statistics courses:')).toEqual({ kind: 'allOf' });
    expect(classify('Organic Chemistry:')).toBeNull();
  });
});
