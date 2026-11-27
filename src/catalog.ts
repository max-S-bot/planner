import type { Catalog, CatalogIndex, Course, ExamChart, Program } from './types';

/** Load a catalog from a base URL (in the browser) such as `${BASE_URL}data/ucsc/2026-27/`. */
export async function loadCatalog(baseUrl: string, fetchJson: (url: string) => Promise<unknown> = defaultFetch): Promise<Catalog> {
  const index = (await fetchJson(baseUrl + 'index.json')) as CatalogIndex;
  const [courses, exams, programs] = await Promise.all([
    fetchJson(baseUrl + index.coursesFile) as Promise<Record<string, Course>>,
    fetchJson(baseUrl + index.examsFile) as Promise<ExamChart>,
    index.programsFile
      ? (fetchJson(baseUrl + index.programsFile) as Promise<Record<string, Program>>)
      : Promise.all(index.programs.map((p) => fetchJson(baseUrl + p.file) as Promise<Program>)).then((list) => Object.fromEntries(list.map((p) => [p.id, p]))),
  ]);
  return { index, courses, exams, programs };
}

async function defaultFetch(url: string): Promise<unknown> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Could not load ${url} (${r.status})`);
  return r.json();
}
