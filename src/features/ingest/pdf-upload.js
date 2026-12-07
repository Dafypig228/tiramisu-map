/**
 * features/ingest/pdf-upload.js — a PDF dropped on the "Add NUET questions" modal.
 *
 * Drop = read = commit, one unit, nothing for him to do (ARCHITECTURE.md section 1,
 * situation 1; section 4, stages 1-6 for a PDF with a text layer):
 *   1. receive: sha256; a file that is already in says so and stops, unless it was read by an older
 *      reader (or has no questions, or unreadable text): then it is read again and replaced
 *   2. extract + structure: world/ingest/extract.js and pdf.js (plain code, no AI)
 *   3. crops: figures and picture options are rendered from the page at 2x
 *   4. commit: world/ingest/store.js writes the records, the source record last
 *
 * Browser only (canvas, the vendored pdf.js). pdf.js is loaded with import() on
 * the first PDF, never before. It stays out of the stroke path and yields between
 * pages so the page does not freeze.
 *
 * The check screen of stage 5 is a plain list here: what was flagged and why.
 * It is information; there is nothing to accept.
 */
import { extractPages } from '../../world/ingest/extract.js';
import { parsePaper } from '../../world/ingest/pdf.js';
import { paperShortOf } from '../../world/ingest/picker.js';
import { buildPaper, summaryLine } from '../../world/ingest/records.js';
import { findSource, recordsOfSource, replacePaper, rereadReason, savePaper } from '../../world/ingest/store.js';

let libP = null;
/** The vendored pdf.js, loaded once, when the first PDF arrives. */
function loadPdfjs() {
  if (!libP) {
    libP = import('../../../vendor/pdfjs/pdf.min.mjs').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL('../../../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
      return lib;
    });
  }
  return libP;
}

/** @param {ArrayBuffer} buf @returns {Promise<string>} lowercase hex */
async function sha256Hex(buf) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * Render each page that has a crop job once, at 2x, and cut the crops out of it.
 * PNG, or JPEG when that is much smaller (a photo). Fills `props.image`.
 * @returns {Promise<number>} how many crops could not be made
 */
async function renderCrops(doc, paper, onStatus) {
  const byPage = new Map();
  for (const j of paper.cropJobs) { if (!byPage.has(j.page)) byPage.set(j.page, []); byPage.get(j.page).push(j); }
  const recs = new Map(paper.records.map((r) => [r.id, r]));
  let failed = 0, done = 0;
  for (const [n, jobs] of byPage) {
    try {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
      for (const j of jobs) {
        const x = Math.floor(j.box[0] * canvas.width), y = Math.floor(j.box[1] * canvas.height);
        const w = Math.max(1, Math.ceil((j.box[2] - j.box[0]) * canvas.width)), h = Math.max(1, Math.ceil((j.box[3] - j.box[1]) * canvas.height));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, w, h);
        let url = c.toDataURL('image/png');
        if (url.length > 90000) { const jp = c.toDataURL('image/jpeg', 0.85); if (jp.length < url.length * 0.6) url = jp; }
        recs.get(j.id).props.image = url;
        c.width = 0;
      }
      canvas.width = 0;
      page.cleanup();
    } catch (e) {
      console.warn('crop page', n, e);
      failed += jobs.length;
    }
    done += jobs.length;
    if (onStatus) onStatus(`Cutting out figures, ${done} of ${paper.cropJobs.length}`);
    await tick();
  }
  return failed;
}

/**
 * @param {File} file
 * @param {{get:Function,set:Function,keys:Function}} kv  the board store (core/db.js)
 * @param {{onStatus?: (text:string) => void}} [opts]
 * @returns {Promise<{ already?: boolean, error?: string, label?: string, line?: string, flags?: {n:number|null,text:string}[], summary?: Object }>}
 */
export async function ingestPdf(file, kv, opts = {}) {
  const say = opts.onStatus || (() => {});
  const buf = await file.arrayBuffer();
  const sha = await sha256Hex(buf);
  const have = await findSource(kv, sha);
  let old = null;
  if (have) {
    old = await recordsOfSource(kv, have.id);
    if (!rereadReason(have, old)) return { already: true, label: have.props.label, line: `${have.props.label} is already here (${(have.props.questions || []).length} questions).` };
  }

  say('Reading the PDF');
  const lib = await loadPdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(buf.slice(0)), fontExtraProperties: true }).promise;
  try {
    const pages = await extractPages(doc, lib, { onPage: (n, t) => say(`Reading page ${n} of ${t}`) });
    const parsed = parsePaper(pages);
    if (parsed.refused) return { error: `${paperShortOf({ name: file.name })}: ${parsed.refused} \u2014 nothing added` };
    if (!parsed.questions.length) return { error: `${file.name}: no questions found. A scan or a photo of a page has no text to read; add it as photos instead.` };
    const paper = buildPaper(parsed, { sha256: sha, name: file.name, pages: doc.numPages });
    say('Cutting out figures');
    const failed = await renderCrops(doc, paper, say);
    if (failed) paper.summary.flagList.push({ n: null, text: `${failed} figure image${failed > 1 ? 's' : ''} could not be cut out; those questions show without it` });
    say('Saving');
    if (old) await replacePaper(kv, paper, old); else await savePaper(kv, paper);
    return { reread: !!old, label: paper.summary.label, line: (old ? 'Re-read with the newer reader: ' : '') + summaryLine(paper.summary), flags: paper.summary.flagList, summary: paper.summary, problems: paper.problems };
  } finally {
    try { doc.destroy(); } catch { /* already gone */ }
  }
}
