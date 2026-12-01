// ===== Catalog data (shipped as static JSON under public/data/<school>/<year>/) =====

/**
 * Prerequisites: AND of groups, each group an OR of tokens.
 * A token is a course code ("MATH 19A") that must be completed in an EARLIER term,
 * or a code with a trailing "~" ("PHYS 5L~") that may also be taken in the SAME term.
 * `null` means prerequisites are unknown (never flagged); `[]` means none.
 */
export type Prereqs = string[][] | null;

export interface Course {
  code: string;
  /** Omitted when the title hasn't been loaded from the catalog. */
  title?: string;
  /** Omitted when unknown; the planner then assumes 5 and marks it "?". */
  credits?: number;
  /** Omitted when prerequisites haven't been loaded (treated as null). */
  prereqs?: Prereqs;
  ge?: string[];
  note?: string;
  /** Prerequisites were paraphrased rather than parsed from catalog text. */
  approx?: boolean;
  /** Override the "number >= 100" upper-division rule. */
  upperDivision?: boolean;
  /** Catalog prerequisite wording (shown to the user; the source of `prereqs`). */
  prereqText?: string;
  /** Enrollment restrictions from the catalog (class standing, majors), not checked. */
  restriction?: string;
  level?: 'lower' | 'upper' | 'graduate';
  /** Came from the catalog scraper (scripts/scrape-ucsc-courses.mjs). */
  scraped?: boolean;
  /** "Repeatable for credit": the course can be placed in more than one term. */
  repeatable?: boolean;
}

/** Matches courses by subject and number range rather than by listing them. */
export interface CourseMatcher {
  subject: string;
  min?: number;
  max?: number;
  minCredits?: number;
  exclude?: string[];
}

interface RequirementBase {
  id: string;
  label: string;
  /** Courses used here count toward the program's upper-division credit total. */
  upperDivision?: boolean;
  note?: string;
  /** Generated with a guessed detail (e.g. the number of electives); shown with a warning tag. */
  unverified?: boolean;
  /**
   * GE areas this requirement satisfies when met, e.g. ["DC"] on a major's Disciplinary
   * Communication requirement. Only counts for majors on the plan (see `majorGe` in evaluate.ts).
   */
  satisfiesGe?: string[];
}

/** Satisfied by completing every course in any one of the option lists. */
export interface OneOfRequirement extends RequirementBase {
  kind: 'oneOf';
  options: string[][];
}

/** Satisfied by completing `count` distinct eligible courses. */
export interface PickRequirement extends RequirementBase {
  kind: 'pick';
  count: number;
  pool?: string[];
  match?: CourseMatcher[];
}

/** Satisfied by completing at least `minCredits` from eligible courses. */
export interface CreditsRequirement extends RequirementBase {
  kind: 'credits';
  minCredits: number;
  pool?: string[];
  match?: CourseMatcher[];
}

/** Satisfied by completing every listed course. */
export interface AllOfRequirement extends RequirementBase {
  kind: 'allOf';
  courses: string[];
  /** Courses that must be taken more than once (e.g. "take CRSN 55 twice": { "CRSN 55": 2 }). */
  times?: Record<string, number>;
}

/**
 * Numeric limits over a set of courses, e.g. "a minimum of 12 history courses, at least 8
 * upper-division, no more than 4 lower-division". Courses come from `pool`/`match`, or with neither,
 * from everything the program's other requirements counted. Doesn't consume courses.
 */
export interface CountRequirement extends RequirementBase {
  kind: 'count';
  pool?: string[];
  match?: CourseMatcher[];
  minCourses?: number;
  minCredits?: number;
  minUpper?: number;
  minUpperCredits?: number;
  /** At most this many lower-division courses count toward `minCourses` / `minCredits`. */
  maxLower?: number;
  /** Also count every course the program's other requirements counted (with `pool`/`match`). */
  withProgramCourses?: boolean;
}

/** All of the sub-requirements must be met (e.g. one concentration's requirements). */
export interface GroupRequirement extends RequirementBase {
  kind: 'group';
  requirements: Requirement[];
}

/** The student chooses one option (a track/concentration); that option's requirement applies. */
export interface ChoiceRequirement extends RequirementBase {
  kind: 'choice';
  options: Record<string, Exclude<Requirement, ChoiceRequirement>>;
}

export type Requirement =
  | OneOfRequirement
  | PickRequirement
  | CreditsRequirement
  | AllOfRequirement
  | CountRequirement
  | GroupRequirement
  | ChoiceRequirement;

export interface Program {
  id: string;
  name: string;
  type: 'major' | 'minor';
  requirements: Requirement[];
  /** Minimum upper-division credits that must be distinct to this program (sharing rules). */
  upperDivisionCredits?: number;
  notes?: string[];
  /** "reviewed" = checked by hand; "draft" = generated from the catalog and not yet checked. */
  status?: 'reviewed' | 'draft';
  /** Catalog page the program was generated from. */
  source?: string;
  division?: string;
  department?: string;
  /** Rules the planner doesn't check (shown as a disclaimer). */
  unchecked?: string[];
  /** Raw requirement-section text, kept for later rule extraction. */
  prose?: string;
}

export interface GeArea {
  code: string;
  name: string;
  credits: number;
}

export interface ExamRule {
  /** Scores this rule applies to. */
  scores: number[];
  credits: number;
  /** Courses this exam counts as (also satisfies them as prerequisites). */
  covers: string[];
  ge: string[];
  /** The chart's original GE code when it was mapped to a broader area (e.g. "PE-H" -> PE). */
  geNote?: string;
}

export interface Exam {
  id: string;
  type: string;
  code?: string;
  name: string;
  rules: ExamRule[];
  /** Exams sharing a cap group have their combined credits capped (see ExamChart.caps). */
  capGroup?: string;
  /** Exams of one subject on different exam types (AP Biology, IB HL Biology) award units only once. */
  subject?: string;
  note?: string;
}

export interface ExamChart {
  source?: string;
  chartYear?: string;
  /** Score range per exam type, e.g. { AP: [1, 5] }. */
  scoreRange: Record<string, [number, number]>;
  caps: Record<string, number>;
  rules: string[];
  exams: Exam[];
}

export interface ProgramRef {
  id: string;
  name: string;
  type: 'major' | 'minor';
  file: string;
  status?: 'reviewed' | 'draft';
  division?: string;
  department?: string;
}

export interface College {
  id: string;
  name: string;
  /** College core course, taken in the first quarter; counts for the CORE requirement. */
  core: string;
  /** First-year course taken the summer before starting. */
  firstYear?: string;
}

export interface CatalogIndex {
  school: string;
  schoolName: string;
  year: string;
  terms: {
    names: string[]; summer: string; yearStartsWith: string;
    /** Approximate last day of each term (after finals) as "MM-DD", used to infer which terms are completed. */
    ends?: Record<string, string>;
  };
  graduation: { minCredits: number; maxTerms?: number };
  /** Usual credits per term: above `max` or below `min` (full-time) is warned about, never prevented. */
  termLoad?: { max?: number; min?: number; note?: string };
  ge: GeArea[];
  examsFile: string;
  programs: ProgramRef[];
  colleges?: College[];
  /** All programs in one file (keyed by id); when absent, each ProgramRef.file is loaded. */
  programsFile?: string;
  /** Test-out exams offered, shown as one-click choices. */
  testOuts?: { code: string; name: string }[];
  coursesFile: string;
  notes?: string[];
}

export interface Catalog {
  index: CatalogIndex;
  courses: Record<string, Course>;
  programs: Record<string, Program>;
  exams: ExamChart;
}

// ===== User plan (stored in localStorage; the export/import format) =====

export interface CustomCourse {
  code: string;
  title: string;
  credits: number;
  ge: string[];
  upperDivision: boolean;
  /** Credits were left blank and assumed. */
  assumedCredits?: boolean;
}

export interface PlanProgram {
  id: string;
  /** requirement id -> chosen option name, for `choice` requirements. */
  choices: Record<string, string>;
}

export interface PlanExam {
  /** Exam id from the catalog's exam chart. */
  exam: string;
  score: number;
}

/** A course tested out of: satisfies prerequisites and requirements, but grants no units. */
export interface TestOut {
  code: string;
}

export interface Plan {
  format: 'degree-planner-plan';
  version: 3;
  name: string;
  catalog: { school: string; year: string };
  /** College affiliation (College.id); optional. */
  college?: string;
  programs: PlanProgram[];
  start: { term: string; year: number };
  summers: boolean;
  termCount: number;
  /** Index of the last completed term; -1 = pre-start term, -2 = nothing yet. */
  lastCompleted: number;
  /** course code -> term index (-1 = the term before the start, e.g. summer orientation). */
  placements: Record<string, number>;
  custom: CustomCourse[];
  /**
   * No longer used: GE comes from the catalog, and custom courses carry their own `ge`. Kept so
   * older plan files load; the planner reports and clears any entries.
   */
  geOverrides: Record<string, string[]>;
  prereqOverrides: Record<string, boolean>;
  /** Term index → credit-load warning acknowledged (approved overload or intentional light term). */
  loadOverrides?: Record<string, boolean>;
  /** Repeatable courses taken again: code → term indices of the extra takes (`placements` holds the first). */
  extraPlacements?: Record<string, number[]>;
  /** "Decide the course later": a requirement or GE slot planned for a term without a course yet. */
  placeholders?: Placeholder[];
  exams: PlanExam[];
  /** Courses tested out of or waived: count as completed before the plan starts. */
  testOuts: TestOut[];
  /** GE areas satisfied some other way (e.g. exam credit not listed). */
  manualGe: string[];
}

/**
 * One course in one term whose exact course is decided later: a slot of a program requirement
 * (an elective, or a "one of" with single-course options), or a course-based GE area.
 */
export type Placeholder = { id: string; term: number; credits: number } & PlaceholderTarget;
/** What a placeholder stands for: a requirement (by id, inside its program) or a GE area. */
export type PlaceholderTarget = { for: 'requirement'; program: string; req: string } | { for: 'ge'; ge: string };
