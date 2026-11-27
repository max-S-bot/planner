// Builds public/data/ucsc/<year>/exams.json from UCSC's AP exam credit chart.
// Source: https://degreeprogress.ucsc.edu/transfer-exam-credit/exam-credit/  ("AP Exams taken in 2025-26")
// Rows below are copied from that table: code | name | score | credits | equivalent courses | GE.
// Footnote 1 exams are capped at 8 units per subject area (art & design, English, mathematics, physics).
// Usage: node scripts/ucsc-ap-chart.mjs public/data/ucsc/2026-27/exams.json
import fs from 'node:fs';

const CHART_YEAR = '2025-26';
const SOURCE = 'https://degreeprogress.ucsc.edu/transfer-exam-credit/exam-credit/';

const TABLE = `
10 | African American Studies | 3+ | 4 | CRES 68 | ER
15 | Art and Design: 2-D Art and Design | 3+ | 8 | ART 10D | IM
16 | Art and Design: 3-D Art and Design | 3+ | 8 | ART 10E | IM
14 | Art and Design: Drawing | 3 | 8 |  | PR-C
   |  | 4+ | 8 | ART 20L | PR-C
13 | Art History | 3+ | 8 |  | IM
20 | Biology | 3, 4 | 8 |  | SI
   |  | 5 | 8 | BIOL 20A, BIOE 20B | SI
25 | Chemistry | 3 | 8 |  | SI
   |  | 4+ | 8 | CHEM 3A, CHEM 3B | SI
31 | Computer Science: A | 3 | 8 | CSE 10 | MF
   |  | 4+ | 8 | CSE 5J | MF
32 | Computer Science: Principles | 3+ | 8 | CSE 10 | MF
34 | Economics: Microeconomics | 3 | 4 |  | PE-H
   |  | 4+ | 4 | ECON 1 | PE-H
35 | Economics: Macroeconomics | 3 | 4 |  | PE-H
   |  | 4+ | 4 | ECON 2 | PE-H
36 | English: Language and Composition | 3+ | 8 |  | ELWR
37 | English: Literature and Composition | 3+ | 8 |  | ELWR
40 | Environmental Science | 3+ | 4 |  | PE-E
57 | Government and Politics: United States | 3+ | 4 |  |
58 | Government and Politics: Comparative | 3+ | 4 |  | CC
07 | History: United States | 3+ | 8 |  | AH&I
43 | History: European | 3+ | 8 |  | CC
93 | History: Modern World | 3+ | 8 |  | CC
53 | Human Geography | 3+ | 4 |  |
28 | Language and Culture: Chinese | 3+ | 8 |  |
48 | Language and Culture: French | 3+ | 8 |  |
55 | Language and Culture: German | 3+ | 8 |  |
62 | Language and Culture: Italian | 3+ | 8 |  |
54 | Language and Culture: Japanese | 3+ | 8 |  |
87 | Language and Culture: Spanish | 3 | 8 |  |
   |  | 4 | 8 | SPAN 1, SPAN 2, SPAN 3, SPAN 4 |
   |  | 5 | 8 | SPAN 1, SPAN 2, SPAN 3, SPAN 4, SPAN 5 |
60 | Language: Latin | 3+ | 8 |  | TA
89 | Literature and Culture: Spanish | 3+ | 8 |  | TA
65 | Mathematics: Precalculus | 3+ | 0 | MATH 3 | MF
66 | Mathematics: Calculus AB | 3+ | 4 | MATH 11A, MATH 19A | MF
69 | Mathematics: Calculus BC (AB Subscore) | 3+ | 4 | MATH 11A, MATH 19A | MF
68 | Mathematics: Calculus BC | 3 | 8 | MATH 11A, MATH 19A | MF
   |  | 4+ | 8 | MATH 11A, MATH 11B, MATH 19A, MATH 19B | MF
75 | Music Theory | 3+ | 8 |  |
83 | Physics 1 | 3+ | 8 |  | SI
84 | Physics 2 | 3+ | 8 |  | SI
80 | Physics C: Mechanics | 3 | 4 |  | SI
   |  | 4 | 4 | PHYS 6A, PHYS 6L | MF
   |  | 5 | 4 | PHYS 5A, PHYS 5L | MF
82 | Physics C: Electricity and Magnetism | 3 | 4 |  | SI
   |  | 4 | 4 | PHYS 6C, PHYS 6N | SI
   |  | 5 | 4 | PHYS 5C, PHYS 5N | SI
85 | Psychology | 3 | 4 |  | PE-H
   |  | 4+ | 4 | PSYC 1 | PE-H
23 | Research | 3+ | 0 |  | ELWR
22 | Seminar | 3+ | 0 |  | ELWR
90 | Statistics | 3 | 4 |  | SR
   |  | 4+ | 4 | STAT 5, PSYC 2, SOCY 3B | SR
`;

// Exams under footnote 1 share an 8-unit cap per subject area.
const CAP_GROUP = {
  '14': 'art-design', '15': 'art-design', '16': 'art-design',
  '36': 'english', '37': 'english',
  '66': 'math', '68': 'math', '69': 'math',
  '80': 'physics', '82': 'physics',
};
const NOTES = {
  '25': 'Beginning Fall 2026, CHEM 3B includes the lab; AP exams from May 2026 on satisfy both lecture and lab.',
  '75': 'Awarded on the overall Music Theory score; Aural and Nonaural subscores earn no credit.',
};
// Chart GE codes -> this catalog's GE area codes (subtypes like PE-H count toward the PE area).
const GE_MAP = { 'PE-H': 'PE', 'PE-E': 'PE', 'PE-T': 'PE', 'PR-C': 'PR', 'PR-E': 'PR', 'PR-S': 'PR', 'AH&I': 'AHI' };

function scores(s) {
  s = s.trim();
  if (s.endsWith('+')) { const n = +s.slice(0, -1); return Array.from({ length: 5 - n + 1 }, (_, i) => n + i); }
  return s.split(',').map((x) => +x.trim());
}
const slug = (name) => 'ap-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const exams = [];
for (const line of TABLE.trim().split('\n')) {
  const [code, name, score, credits, covers, ge] = line.split('|').map((x) => x.trim());
  if (code) {
    exams.push({ id: slug(name), type: 'AP', code, name: 'AP ' + name, rules: [],
      ...(CAP_GROUP[code] ? { capGroup: CAP_GROUP[code] } : {}), ...(NOTES[code] ? { note: NOTES[code] } : {}) });
  }
  const exam = exams[exams.length - 1];
  exam.rules.push({
    scores: scores(score),
    credits: +credits,
    covers: covers ? covers.split(',').map((c) => c.trim()) : [],
    ge: ge ? [GE_MAP[ge] ?? ge] : [],
    ...(ge && GE_MAP[ge] ? { geNote: ge } : {}),
  });
}

const out = {
  source: SOURCE,
  chartYear: CHART_YEAR,
  scoreRange: { AP: [1, 5] },
  caps: { 'art-design': 8, english: 8, math: 8, physics: 8 },
  rules: [
    'Credit is granted for AP scores of 3 or higher.',
    'Footnoted subject areas (art and design, English, mathematics, physics) are capped at 8 units; all course and GE equivalencies still apply.',
    'Taking a UCSC course you already have exam credit for forfeits that exam’s units, course equivalency and GE credit (unless dropped by the add/drop deadline).',
  ],
  exams,
};
fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 2) + '\n');
console.log(`${exams.length} exams written`);
