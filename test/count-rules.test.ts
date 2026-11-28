import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain JS module used by the data scripts
import { extractCountRules, homeSubjects } from '../scripts/lib/ucsc-count-rules.mjs';

describe('count-rule extraction from program prose', () => {
  it('reads History’s overall course counts and skips the intensive variant', () => {
    const { rule, skipped } = extractCountRules(`A minimum of 12 unique courses are required for the major, of which no more than four may be lower-division.
      At least eight of the 12 courses must be 5-credit upper-division courses, including the comprehensive requirement.
      A minimum of 15 unique courses are required for the intensive history major, of which no more than four may be lower-division.`);
    expect(rule).toEqual({ minCourses: 12, maxLower: 4, minUpper: 8 });
    expect(skipped.join(' ')).toContain('intensive');
  });

  it('reads upper-division course and credit totals, with number words and "(11)"', () => {
    expect(extractCountRules('A total of eleven (11) upper-division courses, including relevant electives;').rule).toEqual({ minUpper: 11 });
    expect(extractCountRules('A minimum of 25 upper-division credits are required to complete the minor.').rule).toEqual({ minUpperCredits: 25 });
    expect(extractCountRules('The HAVC major requires four lower-division and nine upper-division courses for a total of 13 courses.').rule)
      .toEqual({ minCourses: 13, minUpper: 9 });
    expect(extractCountRules('The East Asian studies minor requires a minimum of six courses, five of which must be 5-credit upper-division courses (minimum of 25 upper-division credits).').rule)
      .toEqual({ minCourses: 6, minUpper: 5, minUpperCredits: 25 });
  });

  it('leaves list-level, transfer and single-course rules alone', () => {
    expect(extractCountRules('No more than two courses may come from the Finance Electives list.').rule).toBeNull();
    expect(extractCountRules('A maximum of two courses may be transferred from a UC Education Abroad Program (EAP).').rule).toBeNull();
    expect(extractCountRules('Students must complete three electives totaling a minimum of 14 credits from the following options:').rule).toBeNull();
    expect(extractCountRules('This 2-credit course must be taken three times for a total of six credits.').rule).toBeNull();
  });

  it('picks home subjects from the department name and the program’s own courses', () => {
    expect(homeSubjects(['HIS 10A', 'HIS 10B', 'LIT 1'], 'history', { HIS: 'history', LIT: 'literature' })).toEqual(['HIS', 'LIT']);
    expect(homeSubjects(['MATH 19A', 'AM 10', 'AM 30', 'CSE 20', 'STAT 7', 'PHYS 5A', 'ECE 9'], 'nope', {})).toEqual([]);
  });
});
