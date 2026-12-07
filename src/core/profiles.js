/**
 * core/profiles.js — exam profiles.
 *
 * ARCHITECTURE.md section 5. Every limit is read from a profile. There is no
 * `if (exam === "nuet")` anywhere else in the codebase, ever: if a screen needs
 * to know something about an exam, the answer is a field here.
 *
 * A field that has not been checked against the official spec is `null`, not a
 * guess. `null` means "ask Adil", and `requiredFields` below makes an exam
 * refuse to run a mock until the fields a mock needs are filled in.
 *
 * Contract only. No code reads this yet.
 */

/** How answers are given. NUET is pencil-only: the board allows no typing in exam mode. */
export const INPUT_MODES = Object.freeze(['paper', 'screen']);

export const CALCULATORS = Object.freeze(['none', 'desmos', 'basic']);

/**
 * @typedef {Object} Section
 * @property {string} name
 * @property {number} questions
 * @property {string[]} [covers]  The question types this section draws from.
 */

/**
 * @typedef {Object} Profile
 * @property {string} id
 * @property {string} name
 * @property {Section[]} sections
 * @property {number|null} totalMinutes
 * @property {number|null} secondsPerQuestion  Pace, for the timer and for "overtime".
 * @property {number|null} optionCount         5 for NUET, 4 for the SAT banks here.
 * @property {string} input                    One of INPUT_MODES.
 * @property {string} calculator               One of CALCULATORS.
 * @property {boolean|null} negativeMarking    Whether a wrong answer costs marks.
 * @property {number|null} breakMinutes        Between sections. null = not checked.
 * @property {string[]} langs
 * @property {string} [note]                   What is known, and what is not.
 */

/**
 * NUET — February 2027, the first and most urgent.
 *
 * Checked: two sections of 30, 120 minutes, 2:00 a question, 5 options, paper,
 * no calculator, and no penalty for a wrong answer (confirmed in the NUET
 * research, and the TSA paper the CT/PS section follows says the same).
 *
 * Not checked: the break between sections. It stays null until the official
 * spec is read.
 *
 * On the section names: `app.js` tags its photo bank with three subjects
 * (Math, Critical thinking, Problem solving). That is a tag on a question, not
 * the shape of the paper — CT and PS share one section. Both are listed under
 * `covers` so the tag and the profile cannot drift apart.
 */
export const NUET = Object.freeze({
  id: 'nuet',
  name: 'NUET',
  sections: Object.freeze([
    Object.freeze({ name: 'Math', questions: 30, covers: Object.freeze(['Math']) }),
    Object.freeze({
      name: 'Critical thinking and problem solving',
      questions: 30,
      covers: Object.freeze(['Critical thinking', 'Problem solving']),
    }),
  ]),
  totalMinutes: 120,
  secondsPerQuestion: 120,
  optionCount: 5,
  input: 'paper',
  calculator: 'none',
  negativeMarking: false,
  breakMinutes: null,
  langs: Object.freeze(['en']),
  note: 'breakMinutes is not checked against the official spec.',
});

/**
 * SAT — the exam the current question banks were built for.
 *
 * Only what this repo actually proves is filled in: the banks offer four
 * options A-D and include grid-ins, and the board loads Desmos. The pace is
 * Adil's own: 22 questions in 35 minutes, 95 s each. The section shape is
 * deliberately empty: it has not been checked here, and a guessed number would
 * quietly become the thing every screen reads.
 */
export const SAT = Object.freeze({
  id: 'sat',
  name: 'SAT',
  sections: Object.freeze([]),
  totalMinutes: null,
  secondsPerQuestion: 95,
  optionCount: 4,
  input: 'screen',
  calculator: 'desmos',
  negativeMarking: false,
  breakMinutes: null,
  langs: Object.freeze(['en']),
  note: 'Pace is 95 s (22 questions in 35 min). Sections and total time are not filled in. Mocks are blocked until they are.',
});

/**
 * Every profile, by id. ЕНТ and CSCA are not here yet: writing them would mean
 * inventing their limits, and an invented limit is worse than a missing exam.
 */
export const PROFILES = Object.freeze({ nuet: NUET, sat: SAT });

/** @param {string} id @returns {Profile|null} */
export function profile(id) {
  return Object.prototype.hasOwnProperty.call(PROFILES, id) ? PROFILES[id] : null;
}

/** @param {Profile} p @returns {number} */
export function totalQuestions(p) {
  return (p.sections || []).reduce((n, s) => n + (s.questions || 0), 0);
}

/**
 * What a mock needs before it can run. A profile may exist with holes — it is
 * still useful for Practice — but a mock that invents its own limits is exactly
 * what this file is here to prevent.
 */
export const requiredFields = Object.freeze(['sections', 'totalMinutes', 'secondsPerQuestion', 'optionCount']);

/**
 * @param {Profile} p
 * @returns {{ ok: boolean, missing: string[] }}
 */
export function canRunMock(p) {
  const missing = [];
  for (const f of requiredFields) {
    const v = p[f];
    if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) missing.push(f);
  }
  return { ok: missing.length === 0, missing };
}

const isStr = (x) => typeof x === 'string' && x.length > 0;
const isNumOrNull = (x) => x === null || (Number.isFinite(x) && x > 0);

/**
 * @param {*} p
 * @returns {string[]} problems
 */
export function validateProfile(p) {
  if (p === null || typeof p !== 'object') return ['profile: not an object'];
  const out = [];
  const at = isStr(p.id) ? p.id : '(no id)';
  if (!isStr(p.id)) out.push('profile: no id');
  if (!isStr(p.name)) out.push(`${at}: no name`);
  if (!INPUT_MODES.includes(p.input)) out.push(`${at}: input "${p.input}" is not one of ${INPUT_MODES.join(', ')}`);
  if (!CALCULATORS.includes(p.calculator)) {
    out.push(`${at}: calculator "${p.calculator}" is not one of ${CALCULATORS.join(', ')}`);
  }
  for (const f of ['totalMinutes', 'secondsPerQuestion', 'optionCount', 'breakMinutes']) {
    if (!isNumOrNull(p[f])) out.push(`${at}: ${f} must be a positive number or null`);
  }
  if (p.negativeMarking !== null && typeof p.negativeMarking !== 'boolean') {
    out.push(`${at}: negativeMarking must be true, false or null`);
  }
  if (!Array.isArray(p.sections)) {
    out.push(`${at}: sections must be an array`);
  } else {
    p.sections.forEach((s, i) => {
      if (!isStr(s.name)) out.push(`${at}: sections[${i}] has no name`);
      if (!(Number.isInteger(s.questions) && s.questions > 0)) {
        out.push(`${at}: sections[${i}].questions must be a positive integer`);
      }
    });
  }
  if (!Array.isArray(p.langs) || p.langs.length === 0) out.push(`${at}: langs must be a non-empty array`);

  // The pace has to be the paper's own pace, or "overtime" means nothing.
  if (Number.isFinite(p.totalMinutes) && Number.isFinite(p.secondsPerQuestion) && Array.isArray(p.sections)) {
    const n = totalQuestions(p);
    if (n > 0) {
      const implied = (p.totalMinutes * 60) / n;
      if (Math.abs(implied - p.secondsPerQuestion) > 1) {
        out.push(`${at}: ${p.totalMinutes} minutes over ${n} questions is ${implied.toFixed(1)}s each, `
          + `but secondsPerQuestion is ${p.secondsPerQuestion}`);
      }
    }
  }
  return out;
}

/**
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function validate(profiles = PROFILES) {
  const problems = [];
  for (const [key, p] of Object.entries(profiles)) {
    if (p && p.id !== key) problems.push(`${key}: id is "${p.id}", should match its key`);
    problems.push(...validateProfile(p));
  }
  return { ok: problems.length === 0, problems };
}
