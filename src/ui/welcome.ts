import type { Catalog, Plan } from '../types';
import { defaultPlan, exportPlanJson, importPlanJson, importWarnings, PlanError } from '../plan';
import { parseTranscript, transcriptToPlan, TranscriptError } from '../transcript';
import { h } from './dom';
import { collegePicker, emptyProgramSearch, examEditor, programPicker, testOutEditor, universityReqToggles, type ProgramSearch } from './shared';

interface WelcomeState {
  mode: 'choose' | 'new';
  draft: Plan;
  pendingExam: { exam: string; score: number | '' };
  programSearch: ProgramSearch;
  error: string;
  /** Where the file input that failed lives ('open' or 'transcript'), for showing the error there. */
  errorAt: 'open' | 'transcript';
  /** What a transcript import found, shown above the new-plan form. */
  notes: string[];
}

/**
 * The start screen: continue the plan saved in this browser, start a new plan
 * (programs, start term, exam scores), or open an exported plan file.
 */
export function showWelcome(root: HTMLElement, cat: Catalog, stored: Plan | null, open: (plan: Plan, message?: string) => void) {
  const st: WelcomeState = { mode: 'choose', draft: defaultPlan(cat.index), pendingExam: { exam: '', score: '' }, programSearch: emptyProgramSearch(), error: '', errorAt: 'open', notes: [] };

  const render = () => {
    const y = window.scrollY;
    root.replaceChildren(st.mode === 'choose' ? chooseView() : newView());
    window.scrollTo(0, y);
  };
  const change = (fn: () => void) => { fn(); render(); };

  function chooseView() {
    const file = h('input', {
      type: 'file', accept: 'application/json,.json', id: 'openfile',
      onchange: async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const f = input.files?.[0];
        input.value = '';
        if (!f) return;
        try {
          const p = importPlanJson(await f.text());
          const warnings = importWarnings(p, cat);
          p.programs = p.programs.filter((x) => cat.programs[x.id]);
          open(p, `Opened “${p.name}” from ${f.name}.` + (warnings.length ? ' ' + warnings.join(' ') : ''));
        } catch (err) {
          st.error = `Could not open ${f.name}: ` + (err instanceof PlanError ? err.message : String(err));
          st.errorAt = 'open';
          render();
        }
      },
    });
    const transcript = h('input', {
      type: 'file', accept: '.htm,.html,text/html', id: 'transcriptfile',
      onchange: async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const f = input.files?.[0];
        input.value = '';
        if (!f) return;
        try {
          const r = transcriptToPlan(cat, parseTranscript(await f.text()), defaultPlan(cat.index));
          Object.assign(st, { draft: r.plan, notes: r.notes, programSearch: r.programSearch, mode: 'new', error: '' });
          render();
          window.scrollTo(0, 0);
        } catch (err) {
          st.error = `Could not read ${f.name}: ` + (err instanceof TranscriptError ? err.message : String(err));
          st.errorAt = 'transcript';
          render();
        }
      },
    });
    const err = (at: WelcomeState['errorAt']) => st.error && st.errorAt === at ? h('p', { class: 'status err', role: 'alert' }, st.error) : null;
    return h('div', { class: 'welcome-grid' },
      stored ? h('section', { class: 'card' },
        h('h2', null, 'Continue your plan'),
        h('p', null, h('b', null, stored.name), ' — saved in this browser.'),
        h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => open(stored) }, 'Continue'),
          h('button', { onclick: () => download(stored) }, 'Export (.json)'))) : null,
      h('section', { class: 'card' },
        h('h2', null, 'Start a new plan'),
        h('p', null, 'Choose your major, when you start, and any AP exam scores or test-outs. You can change all of this later.'),
        stored ? h('p', { class: 'flag small' }, 'This replaces the plan saved in this browser once you create it. Export that one first if you want to keep it.') : null,
        h('button', { class: 'primary', onclick: () => { Object.assign(st, { mode: 'new', error: '', notes: [], draft: defaultPlan(cat.index), programSearch: emptyProgramSearch() }); render(); window.scrollTo(0, 0); } }, 'Start new plan')),
      h('section', { class: 'card' },
        h('h2', null, 'Start from your transcript'),
        h('p', null, 'Fill in your courses, start term, college, major and writing/history requirements from your UCSC unofficial transcript.'),
        h('details', { class: 'howto' }, h('summary', null, 'How to get your transcript'),
          h('ol', { class: 'small' },
            h('li', null, 'Log in to ', h('a', { href: 'https://my.ucsc.edu', target: '_blank', rel: 'noopener' }, 'my.ucsc.edu'), '.'),
            h('li', null, 'Go to ', h('b', null, 'My Academics'), ' → ', h('b', null, 'Unofficial Transcript'), '.'),
            h('li', null, 'For report type, select ', h('b', null, 'Viewable Transcript (HTML)'), ' and click ', h('b', null, 'View Report'), '.'),
            h('li', null, 'Save the report page: press ', h('kbd', null, 'Ctrl'), '+', h('kbd', null, 'S'), ' (', h('kbd', null, '⌘'), '+', h('kbd', null, 'S'), ' on a Mac). The file is usually named SSR_TSPRT_H.htm.'),
            h('li', null, 'Choose that file below.'))),
        h('label', { class: 'filebtn' }, transcript, h('span', null, 'Choose transcript…')),
        h('p', { class: 'muted small' }, 'The file is read in your browser and never uploaded. Your name and student ID aren’t saved.'),
        err('transcript')),
      h('section', { class: 'card' },
        h('h2', null, 'Open a saved plan'),
        h('p', null, 'Load a plan file you exported earlier (.json).'),
        h('label', { class: 'filebtn' }, file, h('span', null, 'Choose file…')),
        err('open')),
      h('p', { class: 'muted small span' }, 'Plans are stored only in your browser. Nothing is sent to a server; export your plan to back it up or move it to another device.'));
  }

  function newView() {
    const d = st.draft;
    const startTerms = cat.index.terms.names.filter((n) => n !== cat.index.terms.summer);
    const ready = d.programs.length > 0;
    return h('form', {
      class: 'card setup', onsubmit: (e: Event) => { e.preventDefault(); if (ready) open(d, `Created “${d.name}”.`); },
    },
      h('h2', null, st.notes.length ? 'Start from your transcript' : 'Start a new plan'),
      st.notes.length ? h('div', { class: 'status' }, h('b', null, 'From your transcript — check each step below, then create the plan.'),
        h('ul', null, st.notes.map((n) => h('li', null, n)))) : null,
      h('h3', null, '1. Your programs'),
      programPicker(cat, d, change, st.programSearch, render),
      h('h3', null, '2. Your college'),
      collegePicker(cat, d, change),
      h('h3', null, '3. When you start'),
      h('div', { class: 'row' },
        h('label', null, 'First term ', h('select', { onchange: (e: Event) => change(() => { d.start.term = (e.target as HTMLSelectElement).value; }) },
          startTerms.map((t) => h('option', { selected: d.start.term === t }, t)))),
        h('label', null, 'Year ', h('input', { type: 'number', value: d.start.year, min: 2000, max: 2100, style: 'width:6em', onchange: (e: Event) => change(() => { d.start.year = +(e.target as HTMLInputElement).value || d.start.year; }) })),
        h('label', null, 'Plan length ', h('select', { onchange: (e: Event) => change(() => { d.termCount = +(e.target as HTMLSelectElement).value; }) },
          [6, 9, 12, 15].map((n) => h('option', { value: n, selected: d.termCount === n }, `${n / 3} years (${n} terms)`))))),
      h('p', { class: 'muted small' }, 'Transfer students: pick a shorter plan and add earlier coursework as custom courses later.'),
      h('h3', null, '4. Exam credit, test-outs and university requirements (optional)'),
      h('h4', null, 'AP and IB exams'),
      examEditor(cat, d, change, st.pendingExam, render),
      h('h4', null, 'Test-outs'),
      testOutEditor(cat, d, change),
      h('h4', null, 'Writing and American History requirements'),
      universityReqToggles(cat, d, change),
      h('h3', null, '5. Name'),
      h('label', { class: 'row' }, 'Plan name ', h('input', { type: 'text', value: d.name, onchange: (e: Event) => { d.name = (e.target as HTMLInputElement).value.trim() || 'My plan'; } })),
      h('div', { class: 'row actions' },
        h('button', { type: 'submit', class: 'primary', disabled: !ready }, 'Create plan'),
        h('button', { type: 'button', onclick: () => { st.mode = 'choose'; render(); } }, 'Back'),
        ready ? null : h('span', { class: 'muted small' }, 'Choose at least one major or minor, or “I haven’t declared a major yet”.')));
  }

  render();
}

export function download(plan: Plan) {
  const blob = new Blob([exportPlanJson(plan)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: (plan.name.replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'plan') + '.json' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
