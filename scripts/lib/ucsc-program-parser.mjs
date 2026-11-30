// Turn a UCSC catalog program page (HTML) into the planner's program JSON.
//
// Catalog layout (SmartCatalog): requirements live under an h3 "Course Requirements". Each course
// table is preceded by an instruction — a <p> ("Take two of these courses"), an h6, or the h4/h5
// heading itself ("Plus one of the following courses:", "Lower-Division Survey (1 Course)").
// Inside a table, rows titled "Either these courses" / "or these courses" separate alternatives.
// A page with several "Course Requirements" blocks (one per h2) has concentrations.
//
// Nothing is guessed silently: when the instruction can't be read, the requirement is emitted as
// "all of" with `unverified: true`, and listed in the returned `flags`.

import { decode } from './catalog-fetch.mjs';

const CODE = /^[A-Z]{2,5} \d+[A-Z]{0,2}$/;
const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const numberOf = (w) => NUM[w.toLowerCase()] ?? +w;
const NUMWORD = '(one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';

/** Sections whose tables are not degree requirements. */
const SKIP = /recommend|transfer|qualif|getting started|prior to|preparation|planner|sample|suggested|prerequisite|articulation|C-ID|community college/i;
const UPPER = /upper[- ]division/i;
/** A major's Disciplinary Communication section (satisfies the DC GE area for that major). */
const DC = /disciplinary communication|\bDC\b/i;
const LOWER = /lower[- ]division/i;

// ---------- tokenizing ----------

/** Flatten the page's main content into a sequence of headings, paragraphs and tables. */
export function tokenize(html) {
  const start = html.indexOf('id="main"');
  const end = html.indexOf('id="footer"', start);
  const main = html.slice(start, end > 0 ? end : undefined);
  const out = [];
  const re = /<(h[1-6])[^>]*>([\s\S]*?)<\/\1>|<table>([\s\S]*?)<\/table>|<p[^>]*>([\s\S]*?)<\/p>|<li[^>]*>([\s\S]*?)<\/li>/g;
  let m;
  while ((m = re.exec(main))) {
    if (m[1]) out.push({ t: 'h', level: +m[1][1], text: decode(m[2]) });
    else if (m[3] !== undefined) {
      const rows = [...m[3].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => ({
        code: decode(/class="sc-coursenumber">([\s\S]*?)<\/td>/.exec(r[1])?.[1] ?? ''),
        title: decode(/class="sc-coursetitle">([\s\S]*?)<\/td>/.exec(r[1])?.[1] ?? ''),
      }));
      if (rows.some((r) => r.code || r.title)) out.push({ t: 'table', rows });
    } else {
      const text = decode(m[4] ?? m[5] ?? '');
      // Credit cells inside tables are <p class="credits"> — tables are matched first, so these are real paragraphs.
      if (text) out.push({ t: 'p', text });
    }
  }
  return out;
}

// ---------- instructions ----------

/**
 * Read an instruction like "Plus one of the following courses" or "(4 Courses)".
 * Returns { kind: 'oneOf' | 'pick' | 'allOf', count? } or null when it says nothing about quantity.
 */
export function classify(text) {
  const t = text.toLowerCase();
  if (/\b(either|choose one|one of (the following|these)|1 of (the following|these)|select one)\b/.test(t)) return { kind: 'oneOf' };
  let m = new RegExp(`\\b${NUMWORD} (?:\\w+[- ])?(?:courses? |electives? |classes )?(?:of|from) (?:the following|these|this list|the list)`).exec(t)
    ?? new RegExp(`\\b${NUMWORD} (?:[\\w-]+ ){0,3}?(?:courses?|electives?|seminars?|classes) (?:chosen |selected |taken )?(?:from|of)\\b`).exec(t)
    ?? new RegExp(`\\b${NUMWORD} (?:[\\w-]+ ){0,2}?electives? (?:are|is) required`).exec(t)
    ?? new RegExp(`^(?:plus |and )?${NUMWORD} (?:additional |more |other )?(?:[\\w-]+ ){0,2}?(?:courses?|electives?)\\b`).exec(t)
    ?? new RegExp(`\\b(?:take|choose|select|complete) ${NUMWORD} (?:\\w+[- ])?(?:courses?|electives?|classes)\\b`).exec(t)
    ?? new RegExp(`\\(${NUMWORD} (?:\\w+[- ])?(?:courses?|electives?)\\b`).exec(t);
  if (m) {
    const n = numberOf(m[1]);
    return n === 1 ? { kind: 'oneOf' } : { kind: 'pick', count: n };
  }
  if (/\b(all (of )?(the following|these)|complete the following|take (the following|these|this|both)|both of (the following|these)|the following( [\w-]+){0,3} courses|plus the following|required courses?|core courses|and all of)\b/.test(t)) return { kind: 'allOf' };
  return null;
}

/** Courses and alternative groups in one table. Separator rows ("Either these courses") split options. */
function readTable(rows) {
  const groups = [[]];
  let separated = false;
  for (const r of rows) {
    if (!r.code) {
      if (/these courses|this course|the following/i.test(r.title)) { separated = true; if (groups[groups.length - 1].length) groups.push([]); }
      continue;
    }
    const code = r.code.replace(/\s+/g, ' ');
    if (CODE.test(code)) groups[groups.length - 1].push(code);
  }
  const options = groups.filter((g) => g.length);
  return { codes: [...new Set(options.flat())], options, separated };
}

// ---------- structure ----------

/** Split the token stream into requirement sets: one per "Course Requirements" h3, named by its h2. */
function requirementSets(tokens) {
  // "Course Requirements" is an h3 on major pages (under an h2 per concentration) and an h2 on
  // minor pages; a set runs until the next heading at its own level or higher.
  const sets = [];
  let h2 = '';
  let cur = null;
  // "Course Requirements", "Course Requirements (all concentrations)", and "Concentration Courses"
  // (an h3 whose h4 children are the concentrations, used by engineering majors).
  const isStart = (text) => /^(course|major|minor|degree|program)?\s*requirements(\s*\([^)]*\))?$/i.test(text);
  const isConcentrations = (text) => /^concentration (courses|requirements)\b/i.test(text);
  for (const tok of tokens) {
    if (tok.t === 'h' && tok.level <= 3) {
      if (tok.level <= 2 && !isStart(tok.text)) h2 = tok.text;
      if (tok.level === 3 && isConcentrations(tok.text)) { cur = { name: h2, level: tok.level, tokens: [], splitConcentrations: true }; sets.push(cur); continue; }
      if (isStart(tok.text)) { cur = { name: tok.level === 2 ? '' : h2, level: tok.level, tokens: [] }; sets.push(cur); continue; }
      if (cur && tok.level <= cur.level) cur = null;
    }
    if (cur) cur.tokens.push(tok);
  }
  return sets;
}

/**
 * Build requirements from one set's tokens.
 * Headings form a path (h4 > h5 > h6); each table becomes one requirement, read with the nearest
 * instruction (paragraph or heading) since the previous table.
 */
function buildSet(tokens, idPrefix, flags) {
  const reqs = [];
  const unchecked = [];
  const path = {}; // level -> text
  const pathIdx = {}; // level -> token index of that heading (identifies it for merging)
  const parasUnder = {}; // level -> paragraphs directly under the heading at that level
  let pendingText = []; // paragraphs/h6 since the last table
  let n = 0;
  const headingHasTable = new Map(); // heading key -> boolean
  let headingKey = null;
  const intro = [];

  // Pass 1: which headings have tables (so tableless ones can become disclaimers).
  {
    let key = null;
    for (const tok of tokens) {
      if (tok.t === 'h' && tok.level <= 5) { key = tok.level + ':' + tok.text; if (!headingHasTable.has(key)) headingHasTable.set(key, false); }
      if (tok.t === 'table' && key) headingHasTable.set(key, true);
    }
  }

  const skipped = () => Object.values(path).some((h) => SKIP.test(h));
  const firstParaAfter = (i) => { for (let j = i + 1; j < tokens.length && tokens[j].t !== 'h'; j++) if (tokens[j].t === 'p') return tokens[j].text; return ''; };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.t === 'h') {
      if (tok.level <= 5) {
        for (const l of Object.keys(path)) if (+l >= tok.level) { delete path[l]; delete pathIdx[l]; delete parasUnder[l]; }
        path[tok.level] = tok.text;
        pathIdx[tok.level] = i;
        parasUnder[tok.level] = [];
        headingKey = tok.level + ':' + tok.text;
        pendingText = [];
        // A heading with no table under it: keep its rule as a disclaimer (unless it's advice).
        if (!headingHasTable.get(headingKey) && !skipped() && !/disciplinary communication|comprehensive/i.test(tok.text)) {
          const para = firstParaAfter(i);
          const hasRule = /\d|\bone\b|\btwo\b|\bthree\b|\bfour\b|\bfive\b|course/i.test(tok.text + ' ' + para);
          const isParentOnly = tokens.slice(i + 1).find((x) => x.t === 'h' && x.level <= 5)?.level > tok.level;
          if (hasRule && para && !isParentOnly) unchecked.push(`${tok.text}: ${para.length > 220 ? para.slice(0, 217) + '…' : para}`);
        }
      } else pendingText.push(tok.text); // h6 acts as an instruction
      continue;
    }
    if (tok.t === 'p') {
      if (Object.keys(path).length === 0) intro.push(tok.text);
      else parasUnder[Math.max(...Object.keys(path).map(Number))].push(tok.text);
      pendingText.push(tok.text);
      continue;
    }
    // table
    // Transfer-equivalency tables ("Relevant theory C-ID articulations:") sit inside real sections.
    if (skipped() || pendingText.some((t) => /C-ID|articulation|community colleges? /i.test(t))) { pendingText = []; continue; }
    const { codes, options, separated } = readTable(tok.rows);
    if (!codes.length) { pendingText = []; continue; }
    const levels = Object.keys(path).sort();
    const headings = levels.map((l) => path[l]);
    const label = [...pendingText].reverse().find((t) => t.length < 70 && /:\s*$/.test(t) && !classify(t)) ?? headings[headings.length - 1] ?? 'Required courses';
    // Instruction: nearest paragraph/h6 first, then the headings from innermost out. Remember where
    // it came from: an instruction on a heading covers every table under that heading.
    const candidates = [...[...pendingText].reverse().map((text) => ({ text, src: null })),
      ...[...levels].reverse().map((l) => ({ text: path[l], src: `h${pathIdx[l]}` }))];
    let how = null, src = null;
    for (const c of candidates) { how = classify(c.text); if (how) { src = c.src; break; } }
    const isElective = headings.some((h) => /elective/i.test(h)) || pendingText.some((t) => /elective/i.test(t));
    const isDC = headings.some((h) => /disciplinary communication|\(DC\)/i.test(h));
    // Under an elective heading, "all of these" is never the rule: treat it as unstated.
    if (how?.kind === 'allOf' && isElective && codes.length > 1) { how = null; src = null; }
    if (!how && isDC) { how = { kind: 'oneOf' }; src = `h${pathIdx[levels.find((l) => /disciplinary communication|\(DC\)/i.test(path[l]))]}`; }
    if (!how && isElective) {
      // An elective list with no number anywhere: one requirement per elective heading, count unknown.
      // The outermost elective heading owns the requirement: its sub-lists ("Possible CSE Electives") are one pool.
      const l = levels.find((x) => /elective/i.test(path[x]));
      // The number is often in the prose under the heading: "Students take three upper-division electives".
      const prose = [path[l] ?? '', ...(l ? parasUnder[l] : []), ...pendingText].join(' ').toLowerCase();
      const m = new RegExp(`\\b${NUMWORD} (?:additional |more )?(?:[\\w-]+ ){0,3}?(?:electives?|courses?)\\b`).exec(prose);
      const n = m ? numberOf(m[1]) : NaN;
      how = Number.isFinite(n) && n > 0 && n < 20 ? { kind: 'pick', count: n, fromProse: true } : { kind: 'pick', count: 1, guessed: true };
      src = l ? `h${pathIdx[l]}` : null;
    }

    const prev = reqs[reqs.length - 1];
    // "Either these two courses" [table] "Or these two courses" [table]: one requirement, each table an option.
    const ALT = /^(either|or) (these|this|the following)\b/i;
    const altText = pendingText.find((t) => ALT.test(t)) ?? (ALT.test(headings[headings.length - 1] ?? '') ? headings[headings.length - 1] : undefined);
    if (altText && /^or\b/i.test(altText) && prev && (prev._alt || prev.kind === 'allOf' || prev.kind === 'oneOf')) {
      // "... [table] Or the following course [table]": the previous requirement becomes one alternative.
      if (!prev._alt) {
        const first = prev.kind === 'allOf' ? [prev.courses] : prev.options;
        delete prev.courses; delete prev.unverified;
        Object.assign(prev, { kind: 'oneOf', options: first });
        Object.defineProperty(prev, '_alt', { value: true, enumerable: false });
      }
      prev.options.push(codes);
      pendingText = [];
      continue;
    }
    if (altText && /^either\b/i.test(altText)) {
      const parent = headings.filter((h) => !ALT.test(h)).pop();
      const req = { id: `${idPrefix}r${++n}`, label: tidyLabel(parent ?? 'One of these options'), kind: 'oneOf', options: [codes] };
      if (headings.some((h) => UPPER.test(h)) || codes.every((c) => +/\d+/.exec(c)[0] >= 100)) req.upperDivision = true;
      if (headings.some((t) => DC.test(t))) req.satisfiesGe = ['DC'];
      Object.defineProperty(req, '_alt', { value: true, enumerable: false });
      reqs.push(req);
      pendingText = [];
      continue;
    }

    // Inside an elective list, a local note like "Either of the following courses" just adds to the pool.
    const electiveLevel = levels.find((x) => /elective/i.test(path[x]));
    const electiveSrc = electiveLevel ? `h${pathIdx[electiveLevel]}` : null;
    if (electiveSrc && prev?.kind === 'pick' && prev._src === electiveSrc && src !== electiveSrc) {
      prev.pool = [...new Set([...prev.pool, ...codes])];
      pendingText = [];
      continue;
    }

    // Same heading-level instruction as the previous table: add these courses to that requirement.
    if (src && prev && prev._src === src && (prev.kind === 'pick' || !(separated && options.length > 1))) {
      if (prev.kind === 'pick') prev.pool = [...new Set([...prev.pool, ...codes])];
      else if (prev.kind === 'oneOf') prev.options.push(...codes.filter((c) => !prev.options.flat().includes(c)).map((c) => [c]));
      else if (prev.kind === 'allOf') prev.courses = [...new Set([...prev.courses, ...codes])];
      pendingText = [];
      continue;
    }

    const id = `${idPrefix}r${++n}`;
    // A heading-level instruction names the requirement after that heading.
    const srcHeading = src ? path[levels.find((l) => `h${pathIdx[l]}` === src)] : null;
    let name = srcHeading && srcHeading.length < 90 ? srcHeading : label;
    // A generic instruction ("One of the following") isn't a name: prefix the nearest descriptive heading.
    if (classify(name) && name.length < 60) {
      const descriptive = [...headings].reverse().find((h) => !classify(h) && h !== name);
      if (descriptive) name = `${descriptive.replace(/[:.]\s*$/, '')}: ${name.replace(/^(plus|and)\s*,?\s+/i, '').replace(/^\w/, (c) => c.toLowerCase())}`;
    }
    const base = { id, label: tidyLabel(name) };
    // A major's Disciplinary Communication section: meeting it satisfies the DC GE area (for that major only).
    if ([name, ...headings].some((t) => DC.test(t))) base.satisfiesGe = ['DC'];
    if (headings.some((h) => UPPER.test(h)) || (!headings.some((h) => LOWER.test(h)) && codes.every((c) => +/\d+/.exec(c)[0] >= 100))) base.upperDivision = true;
    const grade = [...pendingText, ...headings].find((t) => /\b[A-D][+-]? or (better|higher)|grade of/i.test(t));
    if (grade) base.note = grade.length > 160 ? grade.slice(0, 157) + '…' : grade;

    let req;
    if (separated && options.length > 1 && how?.kind !== 'pick') req = { ...base, kind: 'oneOf', options };
    else if (!how) {
      // No instruction: one course means "take it"; several are most likely all required, but check.
      req = { ...base, kind: 'allOf', courses: codes };
      if (codes.length > 1) { req.unverified = true; flags.push(`no instruction for "${base.label}" (${codes.length} courses) — assumed all required; nearest text: «${(candidates[0]?.text ?? '').slice(0, 120)}»`); }
    } else if (how.kind === 'oneOf') req = { ...base, kind: 'oneOf', options: codes.map((c) => [c]) };
    else if (how.kind === 'pick') {
      req = { ...base, kind: 'pick', count: how.count, pool: codes };
      if (how.guessed) { req.unverified = true; flags.push(`elective count not stated for "${base.label}" — using 1`); }
      if (how.fromProse) { req.unverified = true; flags.push(`elective count read from prose for "${base.label}": ${how.count}`); }
    } else req = { ...base, kind: 'allOf', courses: codes };
    // "Take this course twice" / "three times": a repeatable course required more than once.
    const repeatText = [src?.text ?? '', name].join(' ').toLowerCase();
    const times = /\b(twice|two times)\b/.test(repeatText) ? 2 : /\b(three times|thrice)\b/.test(repeatText) ? 3 : 0;
    if (times && req.kind === 'allOf' && codes.length === 1) { req.times = { [codes[0]]: times }; flags.push(`${codes[0]} required ${times} times`); }
    if (src) Object.defineProperty(req, '_src', { value: src, enumerable: false });
    reqs.push(req);
    pendingText = [];
  }

  for (const r of reqs) if (r.kind === 'pick' && r.count > r.pool.length) { r.unverified = true; flags.push(`"${r.label}": pick ${r.count} from only ${r.pool.length} listed courses`); }

  // Numeric rules stated as intro prose ("A minimum of 12 unique courses ... no more than four lower-division").
  for (const p of intro) if (/\b(minimum|at least|no more than|maximum)\b/i.test(p) && /\d|\b(two|three|four|five|six|eight|ten|twelve)\b/i.test(p)) unchecked.unshift(p.length > 260 ? p.slice(0, 257) + '…' : p);
  return { reqs, unchecked };
}

const tidyLabel = (s) => s.replace(/[:.]\s*$/, '').replace(/^(plus|and|then)\s*,?\s+/i, '').replace(/^\w/, (c) => c.toUpperCase());

/**
 * Parse one program page. `type` comes from the catalog list the page was found on; without it,
 * a "minor" in the slug or title decides.
 * @returns {{ program: object, flags: string[] }}
 */
export function parseProgramPage(html, { id, url, division, department, type: knownType }) {
  const tokens = tokenize(html);
  const name = tokens.find((t) => t.t === 'h' && t.level === 1)?.text ?? id;
  const type = knownType ?? (/-minor(-|$)/.test(id) || /\bminor\b/i.test(name) ? 'minor' : 'major');
  const flags = [];
  const sets = requirementSets(tokens);
  if (!sets.length) flags.push('no "Course Requirements" section found');

  let requirements = [];
  let unchecked = [];
  // A "Concentration Courses" section: each h4 under it is one concentration -> a choice of groups.
  const concSets = sets.filter((s) => s.splitConcentrations);
  const mainSets = sets.filter((s) => !s.splitConcentrations);
  let concChoice = null;
  for (const cs of concSets) {
    const parts = [];
    for (const tok of cs.tokens) {
      if (tok.t === 'h' && tok.level === 4) parts.push({ name: tok.text.replace(/\s*concentration requirements?$/i, '').replace(/\s*requirements$/i, ''), tokens: [] });
      else if (parts.length) parts[parts.length - 1].tokens.push(tok);
    }
    const options = {};
    parts.forEach((pt, i) => {
      const b = buildSet(pt.tokens, `k${i + 1}-`, flags);
      if (!b.reqs.length && !b.unchecked.length) return;
      options[pt.name] = { id: `k${i + 1}`, label: pt.name, kind: 'group', requirements: b.reqs };
      unchecked.push(...b.unchecked.map((u) => `${pt.name}: ${u}`));
    });
    if (Object.keys(options).length) {
      concChoice = { id: 'concentration', label: 'Concentration', kind: 'choice', options };
      flags.push(`concentrations: ${Object.keys(options).join(' | ')}`);
    }
  }
  const built = mainSets.map((s, i) => ({ name: s.name, ...buildSet(s.tokens, mainSets.length > 1 ? `c${i + 1}-` : '', flags) }));
  if (built.length === 1) {
    requirements = built[0].reqs;
    unchecked = built[0].unchecked;
  } else if (built.length > 1) {
    // One "Course Requirements" block per concentration.
    const generic = /information and policies|^$/i;
    const options = {};
    built.forEach((b, i) => {
      let label = generic.test(b.name) ? (i === 0 ? 'General' : `Option ${i + 1}`) : b.name;
      while (options[label]) label += ` (${i + 1})`;
      options[label] = { id: `conc${i + 1}`, label, kind: 'group', requirements: b.reqs };
      unchecked.push(...b.unchecked.map((u) => `${label}: ${u}`));
    });
    requirements = [{ id: 'concentration', label: 'Concentration', kind: 'choice', options }];
    flags.push(`concentrations: ${Object.keys(options).join(' | ')}`);
  }
  if (concChoice) requirements.push(concChoice);
  if (sets.length && !requirements.length) flags.push('requirement section has no course tables');

  const proseTokens = sets.flatMap((s) => s.tokens).filter((t) => t.t !== 'table').map((t) => t.text);
  const program = {
    id, name, type, status: 'draft', source: url, division, department,
    requirements,
    ...(unchecked.length ? { unchecked: [...new Set(unchecked)] } : {}),
    prose: proseTokens.join('\n'),
  };
  return { program, flags };
}

/** Every course code a program references. */
export function programCodes(reqs) {
  const out = new Set();
  const walk = (r) => {
    if (r.kind === 'oneOf') r.options.flat().forEach((c) => out.add(c));
    else if (r.kind === 'allOf') r.courses.forEach((c) => out.add(c));
    else if (r.kind === 'pick' || r.kind === 'credits') (r.pool ?? []).forEach((c) => out.add(c));
    else if (r.kind === 'group') r.requirements.forEach(walk);
    else if (r.kind === 'choice') Object.values(r.options).forEach(walk);
  };
  reqs.forEach(walk);
  return out;
}
