/**
 * world/exam.js — which exam a question belongs to, and which one he is in.
 *
 * SAT and NUET were one list: NUET photos were appended to the SAT bank as a
 * topic, so they showed up in the SAT picker, in the arrows and in Random.
 * Now there is a current exam, and everything that lists or steps through
 * questions asks `inExam` first. The questions themselves are not split or
 * copied: ids, progress, stars and boards keep their keys exactly.
 *
 * Pure: no DOM, no `window`. The storage is handed in, so Node runs it as is.
 */

/** In the order the exam words appear. */
export const EXAMS = ['sat', 'nuet'];

/** localStorage key that remembers the exam between visits. */
export const EXAM_KEY = 'tira.exam';

/**
 * The exam a question belongs to. `q.exam` wins when a record says so; today
 * the only marker is `photo` (world/nuet.js nuetToQ), which means NUET.
 * @param {Object|null|undefined} q
 * @returns {'sat'|'nuet'}
 */
export function examOf(q) {
  if (q && EXAMS.includes(q.exam)) return q.exam;
  return q && q.photo ? 'nuet' : 'sat';
}

/**
 * @param {Object} q
 * @param {string} exam
 * @returns {boolean}
 */
export function inExam(q, exam) {
  return examOf(q) === exam;
}

/**
 * Indexes (into the full list) of the questions of one exam, in list order.
 * @param {Object[]} questions
 * @param {string} exam
 * @returns {number[]}
 */
export function examIndexes(questions, exam) {
  const out = [];
  questions.forEach((q, i) => { if (inExam(q, exam)) out.push(i); });
  return out;
}

/**
 * The questions of one exam (same objects, same order).
 * @param {Object[]} questions
 * @param {string} exam
 * @returns {Object[]}
 */
export function examQuestions(questions, exam) {
  return questions.filter((q) => inExam(q, exam));
}

/**
 * The remembered exam; SAT when nothing valid is stored or storage throws.
 * @param {{getItem: (k: string) => string|null}} [storage]
 * @returns {'sat'|'nuet'}
 */
export function readExam(storage) {
  try {
    const v = storage && storage.getItem(EXAM_KEY);
    return EXAMS.includes(v) ? v : 'sat';
  } catch { return 'sat'; }
}

/**
 * @param {{setItem: (k: string, v: string) => void}} [storage]
 * @param {string} exam
 */
export function writeExam(storage, exam) {
  try { if (storage && EXAMS.includes(exam)) storage.setItem(EXAM_KEY, exam); } catch { /* private mode: it just is not remembered */ }
}

/** @param {string} exam @returns {string} the short label for the nav pill */
export function examLabel(exam) {
  return exam === 'nuet' ? 'NUET' : 'SAT';
}

/** "NUET · Math" is the stored topic of a NUET photo; the pill already says NUET. */
export function topicShort(q) {
  return String((q && q.topic) || '').replace(/^NUET\s*·\s*/, '');
}
