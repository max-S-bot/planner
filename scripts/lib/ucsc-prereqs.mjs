// Parse UCSC catalog "Requirements" text into the planner's prerequisite form:
// an AND of OR-groups of course codes, where "CODE~" means the course may be taken concurrently.
//
// The catalog text uses three levels of separators, from loosest to tightest:
//   ";"  between clauses     e.g. "CSE 12; and CSE 13E, or CSE 13S"
//   ","  between segments    e.g. "CSE 13E, or CSE 13S, or CSE 15 and CSE 15L"
//   "and"/"or" between codes e.g. "MATH 19A or MATH 20A"
// At each level the connector is the word that follows the separator ("; or", ", and").
// Text the grammar doesn't understand is never guessed at: the result is { prereqs: null, reason }.

const CODE = /^([A-Z]{2,5}) (\d+[A-Z]{0,2})$/;

/** Phrases dropped from prerequisite text, with an optional note explaining what was dropped. */
const IGNORABLE = [
  [/\(\s*or equivalent\s*\)/gi, ''],
  [/,?\s*or (?:the )?equivalent(?: proficiency| course| experience)?(?: with (?:instructor|the instructor's) permission)?/gi, ''],
  [/,?\s*or (?:by )?(?:permission|consent) of (?:the )?instructor/gi, 'or permission of instructor'],
  [/,?\s*or (?:the )?instructor(?:'s)? (?:permission|consent)/gi, 'or permission of instructor'],
  [/[;,]?\s*or by (?:the )?instructor(?:'s)? (?:permission|consent)/gi, 'or permission of instructor'],
  [/,?\s*or (?:the )?instructor(?:'s)? approval/gi, 'or permission of instructor'],
  // Exam credit is modeled through the exam chart's course equivalencies, so only this alternative is dropped.
  [/,?\s*or (?:a )?qualifying (?:AP )?exam(?:ination)?(?: score)?/gi, 'or a qualifying exam (counted through exam credit)'],
  [/,?\s*(?:and )?satisfaction of the Entry Level Writing (?:and Composition )?requirements?/gi, 'Entry Level Writing and Composition requirement'],
  [/,?\s*(?:and )?(?:the )?Entry Level Writing (?:and Composition )?requirements?/gi, 'Entry Level Writing and Composition requirement'],
];

/**
 * @param {string} text Full "Requirements" text for one course.
 * @param {{ subjects?: Set<string> }} [options] Known subject codes, used to fix "Phys 6B"-style casing.
 * @returns {{ prereqs: string[][] | null, prereqText: string, notes: string[], restriction: string, reason?: string }}
 */
export function parseRequirements(text, { subjects } = {}) {
  let clean = text.replace(/\s+/g, ' ').replace(/^[\s,]+/, '').trim();
  // "Phys 6B" -> "PHYS 6B", only for real subject codes.
  if (subjects) clean = clean.replace(/\b([A-Z][a-z]{1,4}) (\d+[A-Z]{0,2})\b/g, (m, subj, num) => (subjects.has(subj.toUpperCase()) ? `${subj.toUpperCase()} ${num}` : m));
  const sentences = splitSentences(clean);
  const notes = [];
  const restrictions = [];
  const concurrent = [];
  let prereqSentence = null;

  for (const s of sentences) {
    const pm = /^Prerequisites?(?:\(s\))?\s*:\s*(.*)$/i.exec(s);
    if (pm && prereqSentence === null) {
      // "Prerequisites: Enrollment is restricted ..." (no courses) is a restriction, not a prerequisite.
      if (/^enrollment|^restricted/i.test(pm[1])) restrictions.push(pm[1]);
      else prereqSentence = pm[1];
      continue;
    }
    // The course list sometimes continues in the next sentence:
    // "Prerequisite(s): satisfaction of the ELWR. CSE 20 or CSE 13S; and AM 114."
    if (prereqSentence !== null && /^[A-Z]{2,5} \d/.test(s) && !/recommended|restrict/i.test(s)) {
      prereqSentence = prereqSentence.replace(/\.\s*$/, '') + '; ' + s;
      continue;
    }
    const cm = /^(?:Concurrent enrollment in|Must be taken concurrently with)\s+(?:course\s+)?(.+?)\s+(?:is )?(?:required)?\.?$/i.exec(s);
    if (cm && /^[A-Z]{2,5} \d/.test(cm[1])) { concurrent.push(cm[1]); continue; }
    if (/restrict|majors? only|juniors|seniors|graduate students|interview/i.test(s)) restrictions.push(s);
    else if (s) notes.push(s);
  }

  const restriction = restrictions.join(' ');
  if (prereqSentence === null && !concurrent.length) {
    return { prereqs: [], prereqText: '', notes, restriction };
  }

  let groups = [];
  let reason;
  if (prereqSentence !== null) {
    let t = prereqSentence;
    for (const [re, note] of IGNORABLE) {
      if (re.test(t)) { if (note && !notes.includes(note)) notes.push(note); t = t.replace(re, ''); }
      re.lastIndex = 0;
    }
    try {
      const ctx = { subject: null, dropped: [] };
      const expr = parseLevel(normalize(t), 0, ctx);
      groups = 'skip' in expr ? [] : toCnf(expr);
      for (const d of ctx.dropped) { const n = `Not checked: ${d}.`; if (!notes.includes(n)) notes.push(n); }
    } catch (e) {
      reason = e.message;
    }
  }
  for (const c of concurrent) {
    try {
      const expr = parseLevel(normalize(c), 0, { subject: null, dropped: [] });
      if ('skip' in expr) throw new Error('no course');
      for (const g of toCnf(expr)) groups.push(g.map((x) => (x.endsWith('~') ? x : x + '~')));
    } catch (e) {
      reason ??= 'concurrent: ' + e.message;
    }
  }
  const prereqText = prereqSentence ?? '';
  if (reason) return { prereqs: null, prereqText, notes, restriction, reason };
  return { prereqs: groups, prereqText, notes, restriction };
}

/** Tidy catalog quirks so the grammar sees "CODE and CODE, or ~CODE" shapes. */
function normalize(t) {
  return t
    .replace(/\.\s*$/, '')
    .replace(/\s+([,;.])/g, '$1') // "MATH 2 ." -> "MATH 2."
    .replace(/\b([A-Z]{2,5})(\d{1,3}[A-Z]{0,2})\b/g, '$1 $2') // "BME160" -> "BME 160"
    .replace(/\b([A-Z]{2,5} \d+[A-Z]{0,2}) test-?out\b/gi, '$1') // "CSE 20 Testout" counts as CSE 20
    .replace(/\b(?:previous or )?concurrent enrollment in (?:course )?|\bmust be taken concurrently with /gi, '~') // concurrency marker
    .replace(/\s+(?:is|are) required\b/gi, '')
    .replace(/\beither\s+/gi, '')
    .replace(/^[,;\s]*(?:(?:and|or)\s+)?/i, '') // left over after a dropped leading clause
    .replace(/(\d+)\s+or\s+(?:higher|above|better)\b/gi, '$1+') // "score of 400 or higher" is one phrase
    .trim();
}

/** Split on ". " followed by an uppercase letter, keeping "e.g." and "i.e." intact. */
function splitSentences(t) {
  const protectedT = t.replace(/\b(e\.g|i\.e|etc)\./gi, (m) => m.replace(/\./g, '\u0000'));
  return protectedT.split(/(?<=\.)\s+(?=[A-Z(])/).map((s) => s.replace(/\u0000/g, '.').trim()).filter(Boolean);
}

// ---------- expression parsing ----------
// Expr = { op: 'and' | 'or', items: Expr[] } | { code: string }

const SEPARATORS = [';', ','];

const NUMBER = { one: 1, two: 2, three: 3, four: 4, five: 5 };

function parseLevel(text, level, ctx) {
  // "two of the following (courses): A, B, or C" — handled before splitting on commas.
  const nOf = /^(one|two|three|four|five|\d) (?:of the following|courses? from|from)(?: courses)?\s*:?\s*(.+)$/i.exec(text.trim());
  if (level >= 1 && nOf) {
    const k = NUMBER[nOf[1].toLowerCase()] ?? +nOf[1];
    const codes = nOf[2].split(/,\s*|\s+or\s+|\s+and\s+/).map((x) => x.replace(/^(?:or|and)\s+/i, '').trim()).filter(Boolean)
      .map((x) => leaf(x, ctx)).filter(Boolean).map((l) => l.code);
    if (codes.length < k) throw new Error('n-of list too short');
    return { nOf: k, codes };
  }
  if (level < SEPARATORS.length) {
    const parts = splitTop(text, SEPARATORS[level]);
    if (parts.length === 1) return parseLevel(parts[0], level + 1, ctx);
    return combine(parts.map((p) => leadingConnector(p)), (p) => parseLevel(p, level + 1, ctx), `"${SEPARATORS[level]}"`);
  }
  return parseWords(text, ctx);
}

/** Split on a separator, ignoring separators inside parentheses. */
function splitTop(text, sep) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === sep && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  out.push(cur.trim());
  return out.filter((p) => p !== '');
}

function leadingConnector(part) {
  const m = /^(and|or)\s+(.*)$/i.exec(part);
  return m ? { conn: m[1].toLowerCase(), body: m[2] } : { conn: null, body: part };
}

/**
 * Combine separated parts. Connectors come from the word after each separator; a list like
 * "A, B, or C" has no connector on the middle items and takes the last one. Mixed and/or at the
 * same level is ambiguous and rejected.
 */
function combine(parts, parse, where) {
  const conns = parts.slice(1).map((p) => p.conn);
  const explicit = [...new Set(conns.filter(Boolean))];
  if (explicit.length > 1) throw new Error(`mixed and/or at ${where}`);
  const op = explicit[0] ?? 'and'; // "A; B" with no words means both
  if (conns.some((c) => c === null) && conns[conns.length - 1] === null && explicit.length) {
    throw new Error(`unclear list at ${where}`);
  }
  const parsed = parts.map((p) => parse(p.body));
  // As in parseWords: an OR with an uncheckable alternative is dropped entirely.
  if (op === 'or' && parsed.some((x) => 'skip' in x)) return { skip: true };
  const items = parsed.filter((x) => !('skip' in x));
  if (!items.length) return { skip: true };
  return items.length === 1 ? items[0] : { op, items };
}

const HAS_CODE = /\b[A-Z]{2,5} \d+[A-Z]{0,2}\b/;

function parseWords(text, ctx) {
  const t = text.trim().replace(/^\((.*)\)$/, '$1').trim();
  if (!t) throw new Error('empty clause');
  // A clause naming no course at all (placement scores, standing, "a course in biology") can't be
  // checked by the planner: drop it and keep the text as a note.
  if (!HAS_CODE.test(t) && !/^~?\d/.test(t)) { ctx.dropped.push(t); return { skip: true }; }
  // Advice, not a requirement: "ANTH 102A recommended", "MATH 21 is strongly recommended as preparation".
  if (/\brecommended\b|\bis assumed\b|\bpreferred\b/i.test(t)) { ctx.dropped.push(t); return { skip: true }; }

  const tokens = t.split(/\s+(and|or)\s+/i);
  const leaves = [];
  const ops = new Set();
  let droppedHere = false;
  // "~PHYS 5A or PHYS 15A": the concurrency marker covers the whole list it introduces.
  const allConcurrent = tokens[0].trim().startsWith('~');
  for (let i = 0; i < tokens.length; i++) {
    if (i % 2 === 1) { ops.add(tokens[i].toLowerCase()); continue; }
    const l = leaf(allConcurrent && !tokens[i].trim().startsWith('~') ? '~' + tokens[i] : tokens[i], ctx);
    if (l) leaves.push(l); else droppedHere = true;
  }
  if (ops.size > 1) throw new Error('mixed and/or without punctuation');
  // An OR that includes something the planner can't check ("MATH 3 or a placement score") could be
  // satisfied without any course, so the whole group is dropped rather than made stricter.
  if (droppedHere && ops.has('or')) { ctx.dropped.push(t.replace(/~/g, '')); return { skip: true }; }
  if (!leaves.length) return { skip: true };
  if (leaves.length === 1) return leaves[0];
  return { op: [...ops][0], items: leaves };
}

/** One course code (or a bare number continuing the previous subject); null for a droppable non-course alternative. */
function leaf(raw, ctx) {
  let s = raw.trim().replace(/^\((.*)\)$/, '$1').replace(/^(?:course|courses)\s+/i, '').trim();
  let concurrent = false;
  if (s.startsWith('~')) { concurrent = true; s = s.slice(1).trim(); }
  s = s.replace(/\s*\([^)]*\)\s*$/, ''); // "HIS 1 (for history majors)"
  let code;
  if (CODE.test(s)) {
    code = s;
    ctx.subject = CODE.exec(s)[1];
  } else if (/^\d+[A-Z]{0,2}$/.test(s) && ctx.subject) {
    code = `${ctx.subject} ${s}`; // "MATH 19A or 20A"
  } else if (!HAS_CODE.test(s) && !/\d+[A-Z]{0,2}$/.test(s)) {
    ctx.dropped.push(s); // "MATH 3 or placement by assessment": keep MATH 3, note the alternative
    return null;
  } else {
    throw new Error(`unrecognized: "${s.slice(0, 60)}"`);
  }
  return { code: concurrent ? code + '~' : code };
}

// ---------- to AND-of-ORs ----------

const MAX_GROUPS = 64;

/** Convert an expression to conjunctive normal form: string[][] (AND of OR-groups). */
export function toCnf(expr) {
  if ('skip' in expr) return [];
  if ('nOf' in expr) {
    // At least k of n  <=>  every subset of size n-k+1 contains one completed course.
    const groups = combinations(expr.codes, expr.codes.length - expr.nOf + 1);
    if (groups.length > MAX_GROUPS) throw new Error('too complex');
    return groups;
  }
  if ('code' in expr) return [[expr.code]];
  const parts = expr.items.map(toCnf).filter((p) => p.length);
  if (expr.op === 'and') return parts.flat();
  // OR of CNFs: distribute (a1∧a2)∨(b1∧b2) = (a1∨b1)∧(a1∨b2)∧(a2∨b1)∧(a2∨b2)
  let acc = [[]];
  for (const p of parts) {
    const next = [];
    for (const a of acc) for (const g of p) next.push([...new Set([...a, ...g])]);
    if (next.length > MAX_GROUPS) throw new Error('too complex');
    acc = next;
  }
  return acc;
}

function combinations(list, size) {
  if (size === 0) return [[]];
  if (list.length < size) return [];
  const [first, ...rest] = list;
  return [...combinations(rest, size - 1).map((c) => [first, ...c]), ...combinations(rest, size)];
}
