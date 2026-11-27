import './ui/styles.css';
import { loadCatalog } from './catalog';
import { loadStoredPlan } from './plan';
import type { Catalog, Plan } from './types';
import { showPlanner } from './ui/planner';
import { showWelcome } from './ui/welcome';

const CATALOG = 'data/ucsc/2026-27/';
const el = (id: string) => document.getElementById(id)!;

function openPlanner(cat: Catalog, plan: Plan, message?: string) {
  el('welcome').hidden = true;
  el('planner').hidden = false;
  el('subtitle').textContent = `${cat.index.schoolName}, ${cat.index.year} catalog. Drag courses between terms and watch prerequisites, requirements, GE and the ${cat.index.graduation.minCredits}-credit minimum.`;
  showPlanner(cat, plan, () => openWelcome(cat), message);
  window.scrollTo(0, 0);
}

function openWelcome(cat: Catalog) {
  el('planner').hidden = true;
  el('welcome').hidden = false;
  el('planname').textContent = '';
  el('savemsg').textContent = '';
  el('subtitle').textContent = `Plan your ${cat.index.schoolName} degree: requirements, prerequisites, GE and exam credit, term by term.`;
  showWelcome(el('welcome'), cat, loadStoredPlan(), (plan, message) => openPlanner(cat, plan, message));
  window.scrollTo(0, 0);
}

loadCatalog(import.meta.env.BASE_URL + CATALOG)
  .then((cat) => {
    // Returning visitors go straight to their saved plan; "Close plan" leads back to the start screen.
    const stored = loadStoredPlan();
    if (stored) openPlanner(cat, stored);
    else openWelcome(cat);
  })
  .catch((err) => {
    el('subtitle').textContent = 'Could not load the course catalog: ' + String(err);
  });
