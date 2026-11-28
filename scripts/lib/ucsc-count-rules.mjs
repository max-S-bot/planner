// Extract program-wide numeric rules ("a minimum of 12 courses, of which no more than four may be
// lower-division", "a total of eleven (11) upper-division courses", "25 upper-division credits")
// from a program's saved requirement prose. Conservative: sentences about a sub-list, transfers,
// petitions, options/concentrations or non-course units are skipped, and every rule is marked
// `unverified` so the app shows it as generated.

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, 'twenty-one': 21 };
// A number written as a word or digits, optionally followed by "(11)".
const N = `(${Object.keys(WORDS).join('|')}|\\d+)(?: \\(\\d+\\))?`;
const num = (s) => WORDS[s] ?? +s;

/** Sentences that describe something other than the whole program's course count. */
const SKIP = /petition|transfer|another (uc|university|campus|department)|outside of|pass\/no pass|education abroad|eap\b|from the following|following list|from the list|list below|listed below|intensive|option|concentration|thesis|quarters? of|hours|gpa|percent|language courses|in the language|recommended|encouraged|taught|designated|must be taken|this (?:[0-9]-credit )?course/;

/** Split prose into sentences (also at line breaks and semicolons, which separate list items). */
export function sentences(prose) {
  return prose.split(/(?<=[.;:])\s+|\n+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * @returns {{ rule: object|null, used: string[], skipped: string[] }} `rule` holds the bounds found
 * (minCourses, minCredits, minUpper, minUpperCredits, maxLower); `used` the sentences they came
 * from; `skipped` numeric sentences that looked program-wide but were left out.
 */
export function extractCountRules(prose) {
  const rule = {};
  const used = [];
  const skipped = [];
  const set = (k, v, sentence) => {
    if (rule[k] !== undefined && rule[k] !== v) { skipped.push(`conflicting ${k} (${rule[k]} vs ${v}): ${sentence}`); return; }
    rule[k] = v;
    if (!used.includes(sentence)) used.push(sentence);
  };
  for (const s of sentences(prose ?? '')) {
    const t = s.toLowerCase().replace(/[–—]/g, ' ').replace(/\s+/g, ' ');
    if (!/(minimum|total|at least|no more than)/.test(t) || !/course|credit/.test(t)) continue;
    if (SKIP.test(t)) { if (/(minimum|total) of/.test(t)) skipped.push(s); continue; }
    let m;
    // "a minimum of 12 unique courses", "a total of 11 courses", "a total of nine courses"
    if ((m = new RegExp(`(?:minimum|total) of ${N} (?:unique |additional )?courses\\b`).exec(t))) set('minCourses', num(m[1]), s);
    // "a minimum of 10 upper-division courses", "a total of eleven (11) upper-division courses",
    // "a minimum of five 5-credit upper-division courses", "eight (8) upper-division biology courses"
    if ((m = new RegExp(`(?:minimum|total) of ${N} (?:5-credit )?upper-division (?:[a-z]+ )?courses\\b`).exec(t))) set('minUpper', num(m[1]), s);
    // "four lower-division and nine upper-division courses", "16 courses eight lower-division and eight upper-division"
    if ((m = new RegExp(`${N} lower-division and ${N} upper-division\\b`).exec(t))) {
      set('minUpper', num(m[2]), s);
      if (rule.minCourses === undefined) set('minCourses', num(m[1]) + num(m[2]), s);
    }
    // "of which no more than four may be lower-division" (only with an overall count in the sentence)
    if (rule.minCourses !== undefined && (m = new RegExp(`of which no more than ${N} (?:may|can) be lower-division`).exec(t))) set('maxLower', num(m[1]), s);
    // "five of which must be 5-credit upper-division courses" / "At least eight of the 12 courses must be … upper-division"
    if ((m = new RegExp(`${N} of which must be (?:5-credit )?upper-division`).exec(t))) set('minUpper', num(m[1]), s);
    if ((m = new RegExp(`at least ${N} of the ${N} courses must be (?:5-credit )?upper-division`).exec(t)) && num(m[2]) === rule.minCourses) set('minUpper', num(m[1]), s);
    // "a minimum of 25 upper-division credits", "a total of 45 upper-division credits", "(50 upper-division credits)"
    if ((m = new RegExp(`(?:(?:minimum|total) of |\\()${N} upper-division credits`).exec(t))) set('minUpperCredits', num(m[1]), s);
    // "a total of 65 credits", "for a total of 50 credits"
    if ((m = new RegExp(`total of ${N} credits`).exec(t))) set('minCredits', num(m[1]), s);
  }
  return { rule: Object.keys(rule).length ? rule : null, used, skipped };
}

/**
 * Subjects a program's count rules draw from: the department's own subject (its catalog subject
 * page is named after the department) plus any subject making up at least 30% of the program's
 * listed courses.
 * @param {string[]} codes course codes in the program's requirements
 * @param {Record<string, string>} subjectNames subject code -> name slug (e.g. HIS -> "history")
 */
export function homeSubjects(codes, department, subjectNames) {
  const out = new Set();
  for (const [code, name] of Object.entries(subjectNames)) if (name === department) out.add(code);
  const counts = {};
  codes.forEach((c) => { const s = c.split(' ')[0]; counts[s] = (counts[s] ?? 0) + 1; });
  for (const [s, n] of Object.entries(counts)) if (codes.length && n / codes.length >= 0.3) out.add(s);
  return [...out].sort();
}
