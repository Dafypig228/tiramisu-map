import { $, escHtml, toast } from './src/core/helpers.js';
import { initSettings, saveSettings, settings } from './src/core/settings.js';
import { idbGet, idbKeys, idbSet } from './src/core/db.js';
import {
  bindUndo, closeUndo, keepObjects, objects, open as openBoard, pushUndo, redo, setObjects, undo,
} from './src/desk/board.js';
import { getBounds, hitTest } from './src/desk/canvas.js';
import { cam, onCameraChange, panBy, panTo, resetCamera, screenToWorld, setCamera, zoomAnchored, zoomAt } from './src/desk/camera.js';
import { drawGrid, drawGridPoint, snapToGrid } from './src/desk/grid.js';
import { trySnap } from './src/desk/snap.js';
import { drawMark, drawPoly, drawStamp } from './src/desk/strokes.js';
import { drawTextBlock } from './src/desk/text.js';
import { MAP_TREE } from './map-data.js';

initSettings();

/* ==================== LOCAL FILE STORE (Linked Folder + OPFS) ==================== */
const norm = (s) => String(s || '').trim().normalize('NFC').toLowerCase();
const fileKeyOf = (name) => 'f_' + norm(name).replace(/[^a-z0-9а-яёқғңүұһөі._-]+/gi, '_');

const diskFiles = new Map();
const opfsNames = new Set();
const memFiles = new Map();
const thumbPromises = new Map();
let opfsRoot = null;
let pdfjsP = null;

async function importScriptSafe(relPath) {
  const url = new URL(relPath, import.meta.url).href;
  try {
    return await import(url);
  } catch {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${relPath}`);
    const txt = await res.text();
    const blobUrl = URL.createObjectURL(new Blob([txt], { type: 'text/javascript' }));
    return await import(blobUrl);
  }
}

function loadPdfjs() {
  if (!pdfjsP) {
    pdfjsP = (async () => {
      try {
        const wrk = await importScriptSafe('./vendor/pdfjs/pdf.worker.min.mjs');
        if (wrk && wrk.WorkerMessageHandler) globalThis.pdfjsWorker = wrk;
      } catch {}
      const lib = await importScriptSafe('./vendor/pdfjs/pdf.min.mjs');
      try {
        const wRes = await fetch(new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href);
        if (wRes.ok) lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([await wRes.text()], { type: 'text/javascript' }));
      } catch {}
      return lib;
    })().catch((err) => { pdfjsP = null; throw err; });
  }
  return pdfjsP;
}

async function initStorage() {
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
  try {
    if (navigator.storage && navigator.storage.getDirectory) {
      const root = await navigator.storage.getDirectory();
      opfsRoot = await root.getDirectoryHandle('tiramisu_pdfs', { create: true });
      for await (const [name, h] of opfsRoot.entries()) if (h.kind === 'file') opfsNames.add(norm(name));
    }
  } catch {}
  try {
    const dir = await idbGet('map_linked_dir');
    if (dir && dir.queryPermission && (await dir.queryPermission({ mode: 'read' })) === 'granted') {
      await indexDirectory(dir);
    }
  } catch {}
}

async function indexDirectory(dirHandle) {
  let n = 0;
  async function walk(d) {
    for await (const [, entry] of d.entries()) {
      if (entry.kind === 'file' && /\.(pdf|png|jpe?g|webp)$/i.test(entry.name)) { diskFiles.set(norm(entry.name), entry); n++; }
      else if (entry.kind === 'directory') await walk(entry);
    }
  }
  await walk(dirHandle);
  return n;
}

async function saveFileLocally(file) {
  const k = norm(file.name);
  memFiles.set(k, file);
  if (opfsRoot) {
    try {
      const fh = await opfsRoot.getFileHandle(file.name.normalize('NFC'), { create: true });
      const w = await fh.createWritable();
      await w.write(file); await w.close();
      opfsNames.add(k);
    } catch {}
  }
}

const hasLocalFile = (name) => !!name && (diskFiles.has(norm(name)) || opfsNames.has(norm(name)) || memFiles.has(norm(name)));

async function getLocalFile(name) {
  const k = norm(name);
  if (memFiles.has(k)) return memFiles.get(k);
  if (diskFiles.has(k)) return await diskFiles.get(k).getFile();
  if (opfsRoot && opfsNames.has(k)) {
    for await (const [fn, h] of opfsRoot.entries()) if (h.kind === 'file' && norm(fn) === k) return await h.getFile();
  }
  return null;
}

function getThumb(filename) {
  if (!filename) return Promise.resolve(null);
  const k = norm(filename);
  if (thumbPromises.has(k)) return thumbPromises.get(k);
  if (!hasLocalFile(filename)) return Promise.resolve(null);

  const p = (async () => {
    const file = await getLocalFile(filename);
    if (!file) return null;
    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(file.name)) return URL.createObjectURL(file);
    const lib = await loadPdfjs();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 0.45 });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(vp.width)); c.height = Math.max(1, Math.ceil(vp.height));
    const cx = c.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: cx, canvas: c, viewport: vp }).promise;
    try { page.cleanup(); } catch {}
    try { if (typeof doc.destroy === 'function') await doc.destroy(); } catch {}
    return c.toDataURL('image/jpeg', 0.82);
  })().catch((err) => { thumbPromises.delete(k); throw err; });

  thumbPromises.set(k, p);
  return p;
}

/* ==================== MAP STATE & TREE ==================== */
const STATE_KEY = 'tiramisu_map_state_v1';
let mapState = (() => { try { return JSON.parse(localStorage.getItem(STATE_KEY) || '{}'); } catch { return {}; } })();
['status', 'inkCounts', 'inkPages', 'fileMeta'].forEach((k) => { if (!mapState[k]) mapState[k] = {}; });
if (!Array.isArray(mapState.customNodes)) mapState.customNodes = [];
const saveMapState = () => { try { localStorage.setItem(STATE_KEY, JSON.stringify(mapState)); } catch {} };

function currentTree() {
  const root = structuredClone(MAP_TREE);
  if (mapState.customNodes.length) {
    root.children.push({ id: 'custom-branch', title: '6. My Added Files', kind: 'branch', children: mapState.customNodes });
  }
  return root;
}

const parentOf = new Map();
const collapsedSb = new Set(['math-base', 'math-theory', 'math-practice', 'leaks-2026', 'past-papers', 'mock-1-7', 'mock-8-14']);
let mapMode = 'graph';
let focusedNode = MAP_TREE.children[4];
let sbQuery = '';
const matches = (n) => !sbQuery || (n.title + ' ' + (n.file || '') + ' ' + (n.files || []).map((f) => f.file).join(' ')).toLowerCase().includes(sbQuery);

function nodeInkPages(n) {
  const list = n.files ? n.files.map((f) => f.file) : n.file ? [n.file] : [];
  return list.reduce((sum, f) => sum + (mapState.inkCounts[fileKeyOf(f)] || 0), 0);
}

/* ==================== LEFT SIDEBAR ==================== */
function renderSidebar() {
  const tree = currentTree();
  parentOf.clear();
  (function idx(n, p = null) { if (p) parentOf.set(n.id, p); (n.children || []).forEach((c) => idx(c, n)); })(tree);

  const box = $('sbTree'); box.innerHTML = '';
  function walk(n, depth = 0) {
    if (n.children) {
      const f = document.createElement('div');
      f.className = 't-folder' + (focusedNode && focusedNode.id === n.id ? ' on' : '');
      f.style.paddingLeft = (8 + depth * 12) + 'px';
      const closed = !sbQuery && collapsedSb.has(n.id);
      f.innerHTML = `<span>${closed ? '▸' : '▾'} ${escHtml(n.title)}</span>`;
      f.onclick = () => {
        if (collapsedSb.has(n.id)) collapsedSb.delete(n.id); else collapsedSb.add(n.id);
        focusedNode = n;
        renderSidebar();
        if (mapMode === 'dir') renderDir(); else focusGraphNode(n.id);
      };
      box.appendChild(f);
      if (!closed) n.children.forEach((c) => walk(c, depth + 1));
    } else if (matches(n)) {
      const it = document.createElement('div');
      it.className = 't-item' + (focusedNode && focusedNode.id === n.id ? ' on' : '');
      it.style.paddingLeft = (18 + depth * 12) + 'px';
      const has = n.file ? hasLocalFile(n.file) : (n.files || []).some((x) => hasLocalFile(x.file));
      const inkN = nodeInkPages(n);
      it.innerHTML = `<span>${escHtml(n.title)}</span><span style="display:flex;gap:4px;align-items:center;">${inkN ? `<i class="ink-tag">✎${inkN}</i>` : ''}${has ? '<i class="dot-ok"></i>' : ''}</span>`;
      it.onclick = () => {
        focusedNode = n;
        renderSidebar();
        if (mapMode === 'dir') renderDir();
        else { focusGraphNode(n.id); showPreview(n, true); }
      };
      it.ondblclick = () => openNode(n, 0);
      box.appendChild(it);
    }
  }
  tree.children.forEach((b) => walk(b, 0));
}
$('sbSearch').oninput = (e) => { sbQuery = e.target.value.trim().toLowerCase(); renderSidebar(); };
$('toggleSbBtn').onclick = () => $('sidebar').classList.toggle('closed');

/* ==================== PREVIEW CARD ==================== */
let lastPreviewId = null, lastPreviewFile = null, previewOver = false;
$('previewCard').addEventListener('pointerenter', () => { previewOver = true; });
$('previewCard').addEventListener('pointerleave', () => { previewOver = false; });

async function showPreview(node, force = false) {
  const card = $('previewCard');
  if (!node || mapMode === 'dir' || node.children) { card.classList.remove('show'); lastPreviewId = null; return; }
  const firstFile = node.file || (node.files && node.files[0] && node.files[0].file);
  if (!firstFile && !node.url) { card.classList.remove('show'); lastPreviewId = null; return; }
  if (!force && lastPreviewId === node.id) return;
  lastPreviewId = node.id;

  card.classList.add('show');
  $('pvTitle').textContent = node.title;
  const inkN = nodeInkPages(node);
  $('pvSub').textContent = [node.size || node.note || (node.files ? `${node.files.length} files` : 'External link'), inkN ? `✎ ${inkN} pages` : ''].filter(Boolean).join(' · ');

  const btns = $('pvBtns');
  btns.innerHTML = '';
  if (node.files) {
    node.files.forEach((f, idx) => {
      const b = document.createElement('button');
      b.className = 'btn ' + (hasLocalFile(f.file) ? 'yel' : '');
      b.textContent = f.label;
      b.onmouseenter = () => loadThumbInto(f.file, $('pvThumb'));
      b.onclick = () => openNode(node, idx);
      btns.appendChild(b);
    });
  } else {
    const oBtn = document.createElement('button');
    oBtn.className = 'btn yel'; oBtn.textContent = node.file ? 'Open & Solve' : 'Open Link';
    oBtn.onclick = () => openNode(node, 0);
    btns.appendChild(oBtn);
  }
  const dBtn = document.createElement('button');
  dBtn.className = 'btn dark'; dBtn.textContent = '4-Dir';
  dBtn.onclick = () => { focusedNode = node; setMapMode('dir'); };
  btns.appendChild(dBtn);

  await loadThumbInto(firstFile, $('pvThumb'));
}

async function loadThumbInto(filename, el) {
  if (!filename) { el.textContent = 'External link'; return; }
  if (!hasLocalFile(filename)) { el.textContent = `Not linked: ${filename}`; return; }
  lastPreviewFile = filename;
  el.textContent = 'Rendering page 1…';
  try {
    const url = await getThumb(filename);
    if (lastPreviewFile !== filename) return;
    if (url) el.innerHTML = `<img src="${url}" />`;
    else el.textContent = 'Not linked';
  } catch (err) {
    if (lastPreviewFile === filename) el.textContent = err.message;
  }
}

/* ==================== LIVE ELASTIC OBSIDIAN GRAPH ==================== */
const COLORS = { general: '#EBC27A', math: '#7BB6FF', ct: '#E89BE5', physics: '#9BE5A8', mocks: '#FF9E80', 'custom-branch': '#FFE082', root: '#FFF9F0' };
const CURSOR_RADIUS_PX = 120;
let gNodes = [], gMap = new Map();

function rebuildGraph() {
  const oldPos = new Map(gNodes.map((g) => [g.id, { x: g.x, y: g.y, open: g.open, alpha: g.alpha }]));
  gNodes = []; gMap = new Map();
  const tree = currentTree();
  const rp = oldPos.get(tree.id);
  const root = { id: tree.id, node: tree, depth: 0, idx: 0, seed: 1, cluster: 'root', x: rp ? rp.x : 0, y: rp ? rp.y : 0, vx: 0, vy: 0, angle: 0, parent: null, children: [], open: true, alpha: 1, rad: 18, color: '#FFF9F0' };
  gNodes.push(root); gMap.set(root.id, root);

  const hubs = tree.children;
  hubs.forEach((hub, i) => {
    const a1 = (i / hubs.length) * Math.PI * 2 - Math.PI / 2;
    const hp = oldPos.get(hub.id);
    const hObj = {
      id: hub.id, node: hub, depth: 1, idx: i, seed: i * 2.1 + 1.3, cluster: hub.id,
      x: hp ? hp.x : Math.cos(a1) * 215, y: hp ? hp.y : Math.sin(a1) * 215, vx: 0, vy: 0,
      angle: a1, parent: root, children: [], open: hp ? hp.open : false, alpha: 1, rad: 13, color: COLORS[hub.id] || '#EBC27A',
    };
    root.children.push(hObj); gNodes.push(hObj); gMap.set(hObj.id, hObj);

    const kids = hub.children || [];
    const span1 = Math.min(Math.PI * 1.1, Math.max(0.9, kids.length * 0.35));
    kids.forEach((k, j) => {
      const a2 = a1 + (kids.length === 1 ? 0 : ((j / (kids.length - 1)) - 0.5) * span1);
      const kp = oldPos.get(k.id);
      const kObj = {
        id: k.id, node: k, depth: 2, idx: j, seed: j * 1.9 + i, cluster: hub.id,
        x: kp ? kp.x : hObj.x, y: kp ? kp.y : hObj.y, vx: 0, vy: 0,
        angle: a2, parent: hObj, children: [], open: kp ? kp.open : false, alpha: kp ? kp.alpha : 0, rad: k.children ? 10 : 6.5, color: COLORS[hub.id] || '#EBC27A',
      };
      hObj.children.push(kObj); gNodes.push(kObj); gMap.set(kObj.id, kObj);

      const leaves = k.children || [];
      leaves.forEach((lf, m) => {
        const a3 = a2 + (leaves.length === 1 ? 0 : ((m / (leaves.length - 1)) - 0.5) * Math.PI * 1.6);
        const lp = oldPos.get(lf.id);
        const lObj = {
          id: lf.id, node: lf, depth: 3, idx: m, seed: m * 1.7 + j, cluster: hub.id,
          x: lp ? lp.x : kObj.x, y: lp ? lp.y : kObj.y, vx: 0, vy: 0,
          angle: a3, parent: kObj, children: [], open: false, alpha: lp ? lp.alpha : 0, rad: 6, color: COLORS[hub.id] || '#EBC27A',
        };
        kObj.children.push(lObj); gNodes.push(lObj); gMap.set(lObj.id, lObj);
      });
    });
  });
}

const gCanvas = $('gCanvas'), gCtx = gCanvas.getContext('2d');
let gCam = { x: 0, y: 0, z: 0.95 }, camInit = false;
let mouseScreen = { x: -9999, y: -9999 }, hoverNode = null, dragNode = null, gPan = null, pinnedHub = null;
let activeOpenHub = null, activeOpenSub = null, gSpaceHeld = false;

function focusGraphNode(id) {
  const g = gMap.get(id); if (!g) return;
  if (g.parent) g.parent.open = true;
  if (g.parent && g.parent.parent) g.parent.parent.open = true;
  pinnedHub = g.depth >= 1 ? (g.depth === 1 ? g : (g.depth === 2 ? g.parent : g.parent.parent)) : null;
  gCam.x = gCanvas.clientWidth / 2 - g.x * gCam.z;
  gCam.y = gCanvas.clientHeight / 2 - g.y * gCam.z;
}

const screenDist = (n) => Math.hypot((n.x * gCam.z + gCam.x) - mouseScreen.x, (n.y * gCam.z + gCam.y) - mouseScreen.y);

function minDistInBranch(node) {
  let d = screenDist(node);
  if (node.open) {
    for (const c of node.children) {
      d = Math.min(d, screenDist(c));
      if (c.open) for (const l of c.children) d = Math.min(d, screenDist(l));
    }
  }
  return d;
}

function updateNearestBloomAndPhysics() {
  const mw = { x: (mouseScreen.x - gCam.x) / gCam.z, y: (mouseScreen.y - gCam.y) / gCam.z };
  const hubs = gNodes.filter((n) => n.depth === 1);

  if (!previewOver && !dragNode && !gPan && !gSpaceHeld && mouseScreen.x > -1000) {
    let bestHub = null, bestD = Infinity;
    for (const h of hubs) {
      const d = minDistInBranch(h);
      const limit = h === activeOpenHub ? CURSOR_RADIUS_PX + 55 : CURSOR_RADIUS_PX;
      if (d <= limit && d < bestD) { bestD = d; bestHub = h; }
    }
    if (activeOpenHub && minDistInBranch(activeOpenHub) <= CURSOR_RADIUS_PX + 55) {
      const curD = minDistInBranch(activeOpenHub);
      if (bestHub && bestHub !== activeOpenHub && bestD < curD - 45) activeOpenHub = bestHub;
    } else activeOpenHub = bestHub;

    for (const h of hubs) {
      h.open = (h === activeOpenHub) || (h === pinnedHub);
      if (!h.open) { h.children.forEach((c) => { c.open = false; }); continue; }
      const subs = h.children.filter((c) => c.children.length);
      let bestSub = null, bestSD = Infinity;
      for (const c of subs) {
        const sd = minDistInBranch(c);
        const limit = c === activeOpenSub ? CURSOR_RADIUS_PX + 80 : CURSOR_RADIUS_PX;
        if (sd <= limit && sd < bestSD) { bestSD = sd; bestSub = c; }
      }
      if (activeOpenSub && activeOpenSub.parent === h && minDistInBranch(activeOpenSub) <= CURSOR_RADIUS_PX + 80) {
        const curSD = minDistInBranch(activeOpenSub);
        if (bestSub && bestSub !== activeOpenSub && bestSD < curSD - 40) activeOpenSub = bestSub;
      } else activeOpenSub = bestSub;
      for (const c of subs) c.open = (c === activeOpenSub) || (pinnedHub === c);
    }
  }

  const visible = [];
  for (const n of gNodes) {
    const vis = n.depth <= 1 || (n.parent && n.parent.open && n.parent.alpha > 0.25);
    if (vis && n.alpha < 0.05 && n.parent) {
      const pa = n.parent.parent ? Math.atan2(n.parent.y - n.parent.parent.y, n.parent.x - n.parent.parent.x) : n.angle;
      const spread = n.depth === 3 ? 3.1 : 1.7;
      const siblings = n.parent.children.length;
      const a = pa + (siblings === 1 ? 0 : ((n.idx / (siblings - 1)) - 0.5) * spread);
      const r0 = n.depth === 3 ? (115 + (n.idx % 2) * 45) : 115;
      n.x = n.parent.x + Math.cos(a) * r0; n.y = n.parent.y + Math.sin(a) * r0;
      n.vx = Math.cos(a) * 1.4; n.vy = Math.sin(a) * 1.4;
    }
    n.alpha += ((vis ? 1 : 0) - n.alpha) * 0.24;
    if (n.alpha > 0.04) visible.push(n);
    else if (n.parent) { n.x = n.parent.x; n.y = n.parent.y; n.vx = 0; n.vy = 0; }
  }

  if (!previewOver && !gSpaceHeld) {
    hoverNode = null;
    for (let i = visible.length - 1; i >= 0; i--) {
      const n = visible[i];
      if (Math.hypot(mw.x - n.x, mw.y - n.y) < n.rad + 14 / gCam.z) { hoverNode = n; break; }
    }
  }

  const t = performance.now() * 0.0012;
  for (const n of visible) {
    if (n === dragNode || n === hoverNode) continue;
    n.vx += Math.cos(t + n.seed) * 0.032;
    n.vy += Math.sin(t * 0.9 + n.seed * 1.3) * 0.032;
  }

  for (let i = 0; i < visible.length; i++) {
    const a = visible[i];
    for (let j = i + 1; j < visible.length; j++) {
      const b = visible[j];
      if (a.depth !== b.depth) continue;
      const dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy + 64;
      const minD = a.depth <= 1 ? 44000 : a.depth === 2 ? 22000 : 15000;
      if (d2 < minD) {
        const f = Math.min(1.8, (a.depth <= 1 ? 150 : 95) / d2);
        if (a !== hoverNode && a !== dragNode) { a.vx += dx * f; a.vy += dy * f; }
        if (b !== hoverNode && b !== dragNode) { b.vx -= dx * f; b.vy -= dy * f; }
      }
    }
  }

  for (const n of visible) {
    if (!n.parent) continue;
    const dx = n.x - n.parent.x, dy = n.y - n.parent.y, d = Math.hypot(dx, dy) || 1;
    const target = n.depth === 1 ? 215 : n.depth === 2 ? 155 : (145 + (n.idx % 2) * 58);
    const f = (target - d) * 0.024;
    const fx = (dx / d) * f, fy = (dy / d) * f;
    if (n !== hoverNode && n !== dragNode) { n.vx += fx; n.vy += fy; }
    const pull = (n === dragNode || n.parent === dragNode) ? 0.55 : (n.depth <= 2 ? 0.35 : 0.04);
    if (n.parent !== hoverNode && n.parent !== dragNode) { n.parent.vx -= fx * pull; n.parent.vy -= fy * pull; }
  }

  for (const n of visible) {
    if (n === dragNode || n === hoverNode) { n.vx = 0; n.vy = 0; continue; }
    const damp = (!gPan && !gSpaceHeld && screenDist(n) < 38) ? 0.45 : 0.84;
    n.vx *= damp; n.vy *= damp;
    const sp = Math.hypot(n.vx, n.vy);
    if (sp > 9) { n.vx *= 9 / sp; n.vy *= 9 / sp; }
    n.x += n.vx; n.y += n.vy;
  }

  gCanvas.style.cursor = gSpaceHeld ? 'grab' : dragNode ? 'grabbing' : hoverNode ? 'pointer' : gPan ? 'grabbing' : 'grab';
  return visible;
}

function drawGraph() {
  if ($('mapScreen').style.display !== 'none' && mapMode === 'graph') {
    const W = gCanvas.clientWidth, H = gCanvas.clientHeight, dpr = devicePixelRatio || 1;
    if (!camInit && W > 0) { gCam.x = W / 2; gCam.y = H / 2; camInit = true; }
    if (gCanvas.width !== W * dpr || gCanvas.height !== H * dpr) { gCanvas.width = W * dpr; gCanvas.height = H * dpr; }

    const visible = updateNearestBloomAndPhysics();
    gCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    gCtx.clearRect(0, 0, W, H);
    gCtx.save();
    gCtx.translate(gCam.x, gCam.y); gCtx.scale(gCam.z, gCam.z);

    for (const n of visible) {
      if (!n.parent) continue;
      const hi = hoverNode && (hoverNode === n || hoverNode === n.parent);
      gCtx.globalAlpha = n.alpha * (hi ? 0.95 : 0.42);
      gCtx.strokeStyle = n.color; gCtx.lineWidth = (hi ? 2.5 : 1.6) / gCam.z;
      gCtx.beginPath(); gCtx.moveTo(n.parent.x, n.parent.y); gCtx.lineTo(n.x, n.y); gCtx.stroke();
    }

    for (const n of visible) {
      gCtx.globalAlpha = n.alpha;
      const st = mapState.status[n.node.id];
      gCtx.fillStyle = st === 'done' ? '#8CE070' : n.color;
      gCtx.beginPath(); gCtx.arc(n.x, n.y, n.rad + (n === hoverNode ? 2.5 : 0), 0, Math.PI * 2); gCtx.fill();
      if (n === hoverNode || n === pinnedHub) { gCtx.strokeStyle = '#FFF9F0'; gCtx.lineWidth = 2 / gCam.z; gCtx.stroke(); }

      const fs = Math.max(10.5, (n.depth === 0 ? 14.5 : n.depth === 1 ? 13 : 11.5) / Math.max(0.85, gCam.z));
      gCtx.font = `${n.depth <= 1 ? 600 : 500} ${fs}px Fredoka, sans-serif`;
      gCtx.textAlign = 'center';
      const ly = n.y + n.rad + 14 / Math.max(0.85, gCam.z);
      const tw = gCtx.measureText(n.node.title).width + 10 / gCam.z;
      gCtx.fillStyle = 'rgba(34, 23, 18, 0.85)';
      gCtx.fillRect(n.x - tw / 2, ly - fs * 0.88, tw, fs * 1.15);
      gCtx.fillStyle = '#FFF9F0';
      gCtx.fillText(n.node.title, n.x, ly);
    }
    gCtx.restore();

    if (mouseScreen.x > 0 && !previewOver && !gPan && !gSpaceHeld) {
      gCtx.save();
      gCtx.strokeStyle = activeOpenHub ? 'rgba(235, 194, 122, 0.35)' : 'rgba(255, 249, 240, 0.14)';
      gCtx.lineWidth = 1.5; gCtx.setLineDash([5, 5]);
      gCtx.beginPath(); gCtx.arc(mouseScreen.x, mouseScreen.y, CURSOR_RADIUS_PX, 0, Math.PI * 2); gCtx.stroke();
      gCtx.restore();
    }
  }
  requestAnimationFrame(drawGraph);
}

let dragMoved = false;
gCanvas.addEventListener('pointerdown', (e) => {
  if (hoverNode) { dragNode = hoverNode; dragMoved = false; gCanvas.setPointerCapture(e.pointerId); return; }
  gPan = { sx: e.clientX - gCam.x, sy: e.clientY - gCam.y };
  gCanvas.setPointerCapture(e.pointerId);
});
gCanvas.addEventListener('pointermove', (e) => {
  const r = gCanvas.getBoundingClientRect();
  const nx = e.clientX - r.left, ny = e.clientY - r.top;
  if (gSpaceHeld && mouseScreen.x > -1000) {
    gCam.x += nx - mouseScreen.x; gCam.y += ny - mouseScreen.y;
    mouseScreen = { x: nx, y: ny }; return;
  }
  mouseScreen = { x: nx, y: ny };
  if (dragNode) {
    dragMoved = true;
    dragNode.x = (mouseScreen.x - gCam.x) / gCam.z;
    dragNode.y = (mouseScreen.y - gCam.y) / gCam.z;
    return;
  }
  if (gPan) { gCam.x = e.clientX - gPan.sx; gCam.y = e.clientY - gPan.sy; return; }
  if (hoverNode && !hoverNode.children.length) showPreview(hoverNode.node);
});
gCanvas.addEventListener('pointerleave', () => { mouseScreen = { x: -9999, y: -9999 }; });
gCanvas.addEventListener('pointerup', () => {
  if (dragNode && !dragMoved) {
    const node = dragNode.node;
    if (dragNode.children.length) {
      pinnedHub = pinnedHub === dragNode ? null : dragNode;
      focusedNode = node; renderSidebar();
    } else if (lastPreviewId === node.id) {
      openNode(node, 0);
    } else {
      focusedNode = node; showPreview(node, true); renderSidebar();
    }
  }
  dragNode = null; gPan = null;
});
gCanvas.addEventListener('dblclick', () => {
  if (hoverNode && !hoverNode.children.length) openNode(hoverNode.node, 0);
});
gCanvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  const dx = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaX;
  if (e.ctrlKey || e.metaKey) {
    const f = Math.exp(-Math.max(-45, Math.min(45, dy)) * 0.004);
    const nz = Math.max(0.4, Math.min(2.4, gCam.z * f));
    const r = gCanvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    gCam.x = mx - ((mx - gCam.x) / gCam.z) * nz; gCam.y = my - ((my - gCam.y) / gCam.z) * nz; gCam.z = nz;
  } else { gCam.x -= dx; gCam.y -= dy; }
}, { passive: false });

/* ==================== 4-DIRECTION LOCAL MAP ==================== */
async function renderDir() {
  const view = $('dirView'), svg = $('dSvg'), box = $('dNodes');
  box.innerHTML = ''; svg.innerHTML = '';
  const n = focusedNode || MAP_TREE.children[0];
  const W = view.clientWidth || 800, H = view.clientHeight || 600;
  const cx = W / 2, cy = H * 0.48;

  const line = (x1, y1, x2, y2, col = '#B8997B') => {
    const ln = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    ln.setAttribute('x1', x1); ln.setAttribute('y1', y1); ln.setAttribute('x2', x2); ln.setAttribute('y2', y2);
    ln.setAttribute('stroke', col); ln.setAttribute('stroke-width', '2.5'); svg.appendChild(ln);
  };
  const put = (title, lbl, x, y, cls, onClick) => {
    const d = document.createElement('div'); d.className = 'd-card ' + cls;
    d.style.left = x + 'px'; d.style.top = y + 'px';
    d.innerHTML = `${lbl ? `<div class="d-lbl">${escHtml(lbl)}</div>` : ''}<div>${escHtml(title)}</div>`;
    if (onClick) d.onclick = onClick;
    box.appendChild(d);
  };

  const p = parentOf.get(n.id);
  if (p) {
    const py = Math.max(85, cy - 205);
    line(cx, cy, cx, py);
    put(p.title, '↑ Parent', cx, py, 'parent', () => { focusedNode = p; renderSidebar(); renderDir(); });
  }
  const sibs = (p && p.children) || [];
  const idx = sibs.indexOf(n);
  if (idx > 0) sibs.slice(Math.max(0, idx - 2), idx).reverse().forEach((s, i) => {
    const sx = cx - 265, sy = cy + (i === 0 ? -36 : 44);
    line(cx, cy, sx, sy); put(s.title, i === 0 ? '← Prev' : '', sx, sy, 'sib', () => { focusedNode = s; renderSidebar(); renderDir(); });
  });
  if (idx >= 0 && idx < sibs.length - 1) sibs.slice(idx + 1, idx + 3).forEach((s, i) => {
    const sx = cx + 265, sy = cy + (i === 0 ? -36 : 44);
    line(cx, cy, sx, sy); put(s.title, i === 0 ? 'Next →' : '', sx, sy, 'sib', () => { focusedNode = s; renderSidebar(); renderDir(); });
  });

  const down = n.children ? n.children.slice(0, 7) : (n.files ? n.files.map((f, fi) => ({ title: `${f.label}: ${f.file}`, file: f.file, isFile: true, fi })) : []);
  if (down.length) {
    const dy = Math.min(H - 64, cy + 205), span = Math.min(W - 140, down.length * 165);
    down.forEach((c, i) => {
      const dx = down.length === 1 ? cx : cx - span / 2 + (i / (down.length - 1)) * span;
      line(cx, cy, dx, dy);
      put(c.title, c.isFile ? 'Open File' : '↓ Inside', dx, dy, 'child', () => {
        if (c.isFile) openNode(n, c.fi);
        else { focusedNode = c; renderSidebar(); renderDir(); }
      });
    });
  }

  const center = document.createElement('div');
  center.className = 'd-card center';
  center.style.left = cx + 'px'; center.style.top = cy + 'px';
  const firstFile = n.file || (n.files && n.files[0] && n.files[0].file);
  center.innerHTML = `<div class="d-lbl">${n.children ? 'Folder' : 'File'}</div>
    <div style="font:600 15px Fredoka,sans-serif;">${escHtml(n.title)}</div>
    ${firstFile ? `<div class="d-thumb" id="dThumb">${hasLocalFile(firstFile) ? 'Rendering…' : 'Link folder / drop PDF'}</div>` : ''}
    ${!n.children ? `<button class="btn yel" id="dOpenBtn" style="width:100%;margin-top:4px;">Open &amp; Solve</button>` : ''}`;
  box.appendChild(center);
  if ($('dOpenBtn')) $('dOpenBtn').onclick = () => openNode(n, 0);
  if (firstFile && hasLocalFile(firstFile)) {
    try { const url = await getThumb(firstFile); if ($('dThumb') && url) $('dThumb').innerHTML = `<img src="${url}" />`; }
    catch (err) { if ($('dThumb')) $('dThumb').textContent = err.message; }
  }
}

function setMapMode(next) {
  mapMode = next;
  $('modeGraphBtn').classList.toggle('on', next === 'graph');
  $('modeDirBtn').classList.toggle('on', next === 'dir');
  $('dirView').classList.toggle('show', next === 'dir');
  if (next === 'dir') { $('previewCard').classList.remove('show'); renderDir(); }
  else if (focusedNode) showPreview(focusedNode, true);
}
$('modeGraphBtn').onclick = () => setMapMode('graph');
$('modeDirBtn').onclick = () => setMapMode('dir');

/* ==================== FILE DROP / FOLDER LINK / CUSTOM NODES / BACKUP ==================== */
async function ingestDroppedFiles(fileList) {
  const files = [...fileList].filter((f) => /\.(pdf|png|jpe?g|webp)$/i.test(f.name));
  if (!files.length) return;
  const known = new Set();
  (function walk(n) { if (n.file) known.add(norm(n.file)); if (n.files) n.files.forEach((f) => known.add(norm(f.file))); (n.children || []).forEach(walk); })(currentTree());
  let added = 0;
  for (const f of files) {
    await saveFileLocally(f);
    if (!known.has(norm(f.name))) {
      mapState.customNodes.push({ id: 'c_' + Date.now() + Math.random().toString(36).slice(2, 5), title: f.name.replace(/\.[^.]+$/, ''), file: f.name, size: (f.size / 1048576).toFixed(1) + ' MB' });
      known.add(norm(f.name)); added++;
    }
  }
  thumbPromises.clear();
  saveMapState(); rebuildGraph(); renderSidebar();
  toast(`Saved ${files.length} file${files.length > 1 ? 's' : ''}${added ? ` (+${added} new node)` : ''}`);
}

$('dropBtn').onclick = () => $('fileIn').click();
$('fileIn').onchange = (e) => { ingestDroppedFiles(e.target.files); e.target.value = ''; };
$('linkDirBtn').onclick = async () => {
  if (!window.showDirectoryPicker) { toast('Use + Drop PDFs on iPad/Safari'); return; }
  try {
    const dir = await window.showDirectoryPicker({ mode: 'read' });
    await idbSet('map_linked_dir', dir);
    const n = await indexDirectory(dir);
    thumbPromises.clear(); renderSidebar();
    $('linkDirBtn').textContent = `📂 ${n} linked`;
    if (focusedNode) showPreview(focusedNode, true);
    toast(`Linked ${n} files from "${dir.name}"`);
  } catch (e) { if (e.name !== 'AbortError') toast('Could not link folder'); }
};

window.addEventListener('dragover', (e) => { e.preventDefault(); $('dropOverlay').classList.add('show'); });
window.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) $('dropOverlay').classList.remove('show'); });
window.addEventListener('drop', (e) => { e.preventDefault(); $('dropOverlay').classList.remove('show'); ingestDroppedFiles(e.dataTransfer.files); });

$('addCustomNodeBtn').onclick = () => {
  const modal = $('modalBack'), card = $('modalCard');
  card.innerHTML = `<h3>Add Node to Map</h3>
    <input id="cnTitle" class="inp" placeholder="Title (e.g. TSA Oxford 2018)" />
    <input id="cnUrl" class="inp" placeholder="Optional link (YouTube / Notion / Drive)" />
    <label class="btn" style="display:flex;align-items:center;justify-content:center;">Attach PDF / Image<input type="file" id="cnFile" accept="application/pdf,.pdf,image/*" hidden /></label>
    <div style="display:flex;gap:8px;justify-content:flex-end;"><button class="btn" id="cnCancel">Cancel</button><button class="btn yel" id="cnSave">Add</button></div>`;
  modal.classList.add('show');
  let chosen = null;
  card.querySelector('#cnFile').onchange = (e) => { chosen = e.target.files[0]; if (chosen && !card.querySelector('#cnTitle').value) card.querySelector('#cnTitle').value = chosen.name.replace(/\.[^.]+$/, ''); };
  card.querySelector('#cnCancel').onclick = () => modal.classList.remove('show');
  card.querySelector('#cnSave').onclick = async () => {
    const title = card.querySelector('#cnTitle').value.trim(), url = card.querySelector('#cnUrl').value.trim();
    if (!title) { toast('Enter a title'); return; }
    const node = { id: 'c_' + Date.now(), title };
    if (url) node.url = url;
    if (chosen) { await saveFileLocally(chosen); node.file = chosen.name; node.size = (chosen.size / 1048576).toFixed(1) + ' MB'; }
    mapState.customNodes.push(node); saveMapState(); rebuildGraph(); renderSidebar(); modal.classList.remove('show');
  };
};

$('exportBackupBtn').onclick = async () => {
  const keys = (await idbKeys()).filter((k) => k.startsWith('pdfink_'));
  const ink = {}; for (const k of keys) ink[k] = await idbGet(k);
  const blob = new Blob([JSON.stringify({ v: 1, mapState, ink })], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `tiramisu-study-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  toast(`Backed up ${keys.length} inked pages`);
};
$('importBackupBtn').onclick = () => $('importBackupInput').click();
$('importBackupInput').onchange = (e) => {
  const f = e.target.files[0]; if (!f) return;
  const r = new FileReader();
  r.onload = async (ev) => {
    try {
      const d = JSON.parse(ev.target.result);
      if (d.mapState) { mapState = d.mapState; saveMapState(); }
      if (d.ink) { for (const [k, v] of Object.entries(d.ink)) await idbSet(k, v); }
      rebuildGraph(); renderSidebar(); toast('Backup restored');
    } catch { toast('Invalid backup file'); }
  };
  r.readAsText(f); e.target.value = '';
};

/* ==================== DESK: PAGINATED W×H SPREADS + WHITEBOARD ==================== */
let activeNode = null, activeFileKey = null, pdfDoc = null, imgDoc = null, pagesMeta = [];
let cols = 1, rows = 1, curPage = 1, arrangeMode = false;

const deskView = $('deskView'), boardStage = $('boardStage'), boardCanvas = $('boardCanvas'), ctx = boardCanvas.getContext('2d');
let tool = 'pen', inkColor = settings.colors[0] || '#2A1D16', inkWidth = 3.5;
let selectedId = null, multiSel = [], spaceHeld = false, pState = null;

openBoard(() => ({ kind: 'card', id: activeFileKey, room: 'LOCAL' }));
bindUndo({ isDrawing: () => !!pState, afterChange: () => { clearSel(); markSpreadDirty(); renderBoard(); saveSpreadInk(); } });

function getMeta(key) {
  const m = mapState.fileMeta[key] || (mapState.fileMeta[key] = { cols: 1, rows: 1, page: 1, customPos: {} });
  if (!m.cols) m.cols = 1;
  if (!m.rows) m.rows = 1;
  if (!m.customPos) m.customPos = {};
  return m;
}
const spreadSize = () => Math.max(1, cols * rows);
const spreadEnd = () => Math.min(pagesMeta.length, curPage + spreadSize() - 1);
const snapStartPage = (p) => Math.floor(Math.max(0, p - 1) / spreadSize()) * spreadSize() + 1;

async function openNode(node, tabIdx = 0) {
  if (!node.file && !node.files && node.url) { window.open(node.url, '_blank', 'noopener'); return; }
  const files = node.files || [{ label: 'File', file: node.file }];
  const entry = files[tabIdx] || files[0];
  if (!entry || !entry.file) { if (node.url) window.open(node.url, '_blank', 'noopener'); return; }

  const file = await getLocalFile(entry.file);
  if (!file) { showMissingFileModal(node, entry, tabIdx); return; }

  if (activeFileKey) await saveSpreadInk();
  activeNode = node; activeFileKey = fileKeyOf(entry.file);
  if (!mapState.status[node.id] || mapState.status[node.id] === 'todo') { mapState.status[node.id] = 'doing'; saveMapState(); }

  const meta = getMeta(activeFileKey);
  cols = meta.cols; rows = meta.rows; curPage = meta.page || 1;
  arrangeMode = false;
  $('arrangePagesBtn').classList.remove('active');
  $('deskTitle').textContent = node.title;
  renderDeskTabs(files, tabIdx);
  updateNodeStatusBtn();
  await loadDocumentIntoDesk(file);

  $('mapScreen').style.display = 'none';
  deskView.classList.add('show');
  resizeCanvas(); fitCurrentView();
}

function showMissingFileModal(node, entry, tabIdx) {
  const modal = $('modalBack'), card = $('modalCard');
  card.innerHTML = `<h3>File not linked yet</h3>
    <p style="margin:0;font-size:14px;color:var(--mut);">Looking for: <b style="color:var(--tx);">${escHtml(entry.file)}</b></p>
    <label class="btn yel" style="display:flex;align-items:center;justify-content:center;">Pick "${escHtml(entry.file)}"<input type="file" id="mfPick" accept="application/pdf,.pdf,image/*" hidden /></label>
    <p style="margin:0;font-size:12.5px;color:var(--mut);">Or click <b>Link Folder</b> in the sidebar to match all Telegram files at once.</p>
    <div style="display:flex;justify-content:flex-end;"><button class="btn" id="mfClose">Close</button></div>`;
  modal.classList.add('show');
  card.querySelector('#mfClose').onclick = () => modal.classList.remove('show');
  card.querySelector('#mfPick').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    await saveFileLocally(f);
    if (norm(f.name) !== norm(entry.file)) await saveFileLocally(new File([f], entry.file, { type: f.type }));
    modal.classList.remove('show'); thumbPromises.clear(); renderSidebar(); openNode(node, tabIdx);
  };
}

function renderDeskTabs(files, activeIdx) {
  const box = $('deskFileTabs');
  if (files.length <= 1) { box.innerHTML = ''; return; }
  box.innerHTML = files.map((f, i) => `<button class="tbtn ${i === activeIdx ? 'active' : 'bordered'}" data-i="${i}" style="height:34px;padding:0 9px;font-size:12.5px;">${escHtml(f.label)}</button>`).join('');
  box.querySelectorAll('button').forEach((b) => { b.onclick = () => openNode(activeNode, Number(b.dataset.i)); });
}

async function loadDocumentIntoDesk(file) {
  if (pdfDoc) { try { if (typeof pdfDoc.destroy === 'function') await pdfDoc.destroy(); } catch {} pdfDoc = null; }
  imgDoc = null; pagesMeta = []; closeUndo(); setObjects([]); clearSel();

  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(file.name)) {
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
    imgDoc = im;
    pagesMeta = [{ num: 1, w: 780, h: Math.round(780 * (im.height / (im.width || 1))), x: 0, y: 0, canvas: null, rendering: false }];
  } else {
    const lib = await loadPdfjs();
    pdfDoc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const p1 = await pdfDoc.getPage(1), vp1 = p1.getViewport({ scale: 1 });
    const baseH = Math.round(780 * (vp1.height / vp1.width));
    try { p1.cleanup(); } catch {}
    for (let n = 1; n <= pdfDoc.numPages; n++) pagesMeta.push({ num: n, w: 780, h: baseH, x: 0, y: 0, canvas: null, rendering: false });
  }
  curPage = Math.max(1, Math.min(pagesMeta.length, snapStartPage(curPage)));
  computeSpreadPositions();
  await loadSpreadInk();
  syncLayoutUI();
}

function computeSpreadPositions() {
  const meta = getMeta(activeFileKey), gap = 38;
  const end = spreadEnd();
  const count = end - curPage + 1;
  const usedCols = Math.min(cols, count);
  const usedRows = Math.ceil(count / cols);
  const baseH = pagesMeta[0] ? pagesMeta[0].h : 1000;
  const totalW = usedCols * 780 + (usedCols - 1) * gap;
  const totalH = usedRows * baseH + (usedRows - 1) * gap;

  for (let i = 0; i < count; i++) {
    const p = pagesMeta[curPage - 1 + i];
    const cust = meta.customPos && meta.customPos[p.num];
    if (cust) { p.x = cust.x; p.y = cust.y; continue; }
    p.x = -totalW / 2 + (i % cols) * (p.w + gap);
    p.y = -totalH / 2 + Math.floor(i / cols) * (p.h + gap);
  }
}

function syncLayoutUI() {
  const key = `${cols}x${rows}`;
  document.querySelectorAll('#layoutBar [data-grid]').forEach((b) => b.classList.toggle('active', b.dataset.grid === key));
  $('colsInput').value = cols; $('rowsInput').value = rows;
  const end = spreadEnd();
  $('pageLabel').textContent = curPage === end ? `${curPage} / ${pagesMeta.length}` : `${curPage}–${end} / ${pagesMeta.length}`;
  $('prevPageBtn').disabled = curPage <= 1;
  $('nextPageBtn').disabled = end >= pagesMeta.length;
  $('resetArrangeBtn').style.display = Object.keys(getMeta(activeFileKey).customPos || {}).length > 0 ? '' : 'none';
}

/* ==================== PAGE-NORMALIZED INK (ONLY ACTIVE SPREAD IN MEMORY) ==================== */
function toNorm(o, p) {
  const c = JSON.parse(JSON.stringify(o)), k = p.w;
  if (c.points) c.points = c.points.map((pt) => ({ x: (pt.x - p.x) / k, y: (pt.y - p.y) / k }));
  if (c.pts) c.pts = c.pts.map((pt) => [(pt[0] - p.x) / k, (pt[1] - p.y) / k]);
  if (Number.isFinite(c.x)) c.x = (c.x - p.x) / k; if (Number.isFinite(c.y)) c.y = (c.y - p.y) / k;
  if (Number.isFinite(c.w)) c.w /= k; if (Number.isFinite(c.h)) c.h /= k;
  if (Number.isFinite(c.r)) c.r /= k; if (Number.isFinite(c.width)) c.width /= k;
  if (Number.isFinite(c.fontSize)) c.fontSize /= k;
  return c;
}
function fromNorm(c, p) {
  const o = JSON.parse(JSON.stringify(c)), k = p.w;
  o.page = p.num;
  if (o.points) o.points = o.points.map((pt) => ({ x: p.x + pt.x * k, y: p.y + pt.y * k }));
  if (o.pts) o.pts = o.pts.map((pt) => [p.x + pt[0] * k, p.y + pt[1] * k]);
  if (Number.isFinite(o.x)) o.x = p.x + o.x * k; if (Number.isFinite(o.y)) o.y = p.y + o.y * k;
  if (Number.isFinite(o.w)) o.w *= k; if (Number.isFinite(o.h)) o.h *= k;
  if (Number.isFinite(o.r)) o.r *= k; if (Number.isFinite(o.width)) o.width *= k;
  if (Number.isFinite(o.fontSize)) o.fontSize *= k;
  return o;
}

const activeSpreadPages = () => pagesMeta.slice(curPage - 1, spreadEnd());
function assignPage(o) {
  const vis = activeSpreadPages();
  if (vis.length <= 1) return curPage;
  let b; try { b = getBounds(o); } catch { return curPage; }
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  let best = vis[0], bestD = Infinity;
  for (const p of vis) {
    const dx = Math.max(p.x - cx, 0, cx - (p.x + p.w)), dy = Math.max(p.y - cy, 0, cy - (p.y + p.h));
    if (dx * dx + dy * dy < bestD) { bestD = dx * dx + dy * dy; best = p; }
  }
  return best ? best.num : curPage;
}

const dirtyPages = new Set();
const markSpreadDirty = () => activeSpreadPages().forEach((p) => dirtyPages.add(p.num));

async function loadSpreadInk() {
  const next = [];
  const inkedSet = new Set(mapState.inkPages[activeFileKey] || []);
  for (const p of activeSpreadPages()) {
    const saved = await idbGet(`pdfink_${activeFileKey}_p${p.num}`);
    if (Array.isArray(saved) && saved.length) {
      inkedSet.add(p.num);
      saved.forEach((it) => next.push(fromNorm(it, p)));
    } else {
      inkedSet.delete(p.num);
    }
  }
  mapState.inkPages[activeFileKey] = [...inkedSet];
  mapState.inkCounts[activeFileKey] = inkedSet.size;
  saveMapState();
  setObjects(next);
  dirtyPages.clear();
}

async function saveSpreadInk() {
  if (!activeFileKey || !pagesMeta.length) return;
  const vis = activeSpreadPages();
  const byPage = new Map(); vis.forEach((p) => byPage.set(p.num, []));
  for (const o of objects) {
    const pn = o.page && byPage.has(o.page) ? o.page : assignPage(o);
    o.page = pn;
    if (byPage.has(pn)) byPage.get(pn).push(toNorm(o, pagesMeta[pn - 1]));
  }
  const inkedSet = new Set(mapState.inkPages[activeFileKey] || []);
  for (const p of vis) {
    const arr = byPage.get(p.num) || [];
    if (arr.length) inkedSet.add(p.num); else inkedSet.delete(p.num);
    if (dirtyPages.has(p.num) || arr.length) await idbSet(`pdfink_${activeFileKey}_p${p.num}`, arr);
  }
  dirtyPages.clear();
  mapState.inkPages[activeFileKey] = [...inkedSet];
  mapState.inkCounts[activeFileKey] = inkedSet.size;
  saveMapState();
}

async function setGridSize(nextCols, nextRows) {
  await saveSpreadInk();
  cols = Math.max(1, Math.min(8, parseInt(nextCols, 10) || 1));
  rows = Math.max(1, Math.min(8, parseInt(nextRows, 10) || 1));
  const meta = getMeta(activeFileKey);
  meta.cols = cols; meta.rows = rows;
  curPage = snapStartPage(curPage);
  meta.page = curPage;
  saveMapState();
  computeSpreadPositions();
  await loadSpreadInk();
  closeUndo();
  syncLayoutUI();
  fitCurrentView();
}

$('layoutBar').querySelectorAll('[data-grid]').forEach((b) => {
  b.onclick = () => { const [c, r] = b.dataset.grid.split('x'); setGridSize(c, r); };
});
$('colsInput').onchange = () => setGridSize($('colsInput').value, $('rowsInput').value);
$('rowsInput').onchange = () => setGridSize($('colsInput').value, $('rowsInput').value);

async function goToSpread(startPage) {
  const maxStart = Math.max(1, snapStartPage(pagesMeta.length));
  const next = Math.max(1, Math.min(maxStart, snapStartPage(startPage)));
  if (next === curPage) return;
  await saveSpreadInk();
  // Release old spread canvases to keep memory low
  for (const p of pagesMeta) if (p.canvas && (p.num < next || p.num >= next + spreadSize())) { p.canvas.width = 0; p.canvas = null; }
  curPage = next;
  getMeta(activeFileKey).page = curPage;
  saveMapState();
  computeSpreadPositions();
  await loadSpreadInk();
  closeUndo();
  syncLayoutUI();
  fitCurrentView();
}
$('prevPageBtn').onclick = () => goToSpread(curPage - spreadSize());
$('nextPageBtn').onclick = () => goToSpread(curPage + spreadSize());
$('arrangePagesBtn').onclick = () => { arrangeMode = !arrangeMode; $('arrangePagesBtn').classList.toggle('active', arrangeMode); toast(arrangeMode ? 'Drag any page in this view' : 'Arrange mode off'); };
$('resetArrangeBtn').onclick = async () => { getMeta(activeFileKey).customPos = {}; saveMapState(); computeSpreadPositions(); await loadSpreadInk(); syncLayoutUI(); fitCurrentView(); };

/* ==================== LAZY PDF RENDERER ==================== */
const visiblePageFilter = (p) => p.num >= curPage && p.num <= spreadEnd();
let renderQueueTimer = null;
const scheduleVisiblePdfRender = () => { clearTimeout(renderQueueTimer); renderQueueTimer = setTimeout(renderVisiblePages, 35); };

async function renderVisiblePages() {
  if (!pdfDoc || !pagesMeta.length) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vis = activeSpreadPages();
  for (const p of vis) {
    if (p.canvas || p.rendering) continue;
    p.rendering = true;
    try {
      const page = await pdfDoc.getPage(p.num), vp1 = page.getViewport({ scale: 1 });
      // Crisp scale based on spread density so 3×4 stays fast and sharp
      const q = spreadSize() > 4 ? 1.05 : 1.4;
      const vp = page.getViewport({ scale: Math.min(2.2, (p.w / vp1.width) * dpr * q) });
      const cv = document.createElement('canvas'); cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: cx, canvas: cv, viewport: vp }).promise;
      try { page.cleanup(); } catch {} p.canvas = cv; renderBoard();
    } catch {}
    p.rendering = false;
  }
}

/* ==================== DESK CAMERA & RENDER ==================== */
function fitCurrentView() {
  const vis = activeSpreadPages();
  if (!vis.length) { resetCamera(); return; }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  vis.forEach((p) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + p.w); y1 = Math.max(y1, p.y + p.h); });
  const bw = x1 - x0, bh = y1 - y0;
  const z = Math.max(0.12, Math.min(1.5, Math.min((window.innerWidth - 130) / bw, (window.innerHeight - 170) / bh)));
  setCamera({ x: window.innerWidth / 2 - (x0 + bw / 2) * z, y: window.innerHeight / 2 - (y0 + bh / 2) * z, z });
}
$('fitPageBtn').onclick = fitCurrentView;

onCameraChange(() => {
  $('zoomResetBtn').textContent = Math.round(cam.z * 100) + '%';
  boardStage.style.backgroundPosition = `${cam.x}px ${cam.y}px`;
  renderBoard(); scheduleVisiblePdfRender(); layoutText();
});

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  boardCanvas.width = Math.floor(window.innerWidth * dpr); boardCanvas.height = Math.floor(window.innerHeight * dpr);
  renderBoard();
}
window.addEventListener('resize', resizeCanvas);

function renderBoard() {
  if (!deskView.classList.contains('show')) return;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  ctx.save(); ctx.translate(cam.x, cam.y); ctx.scale(cam.z, cam.z);

  const visPages = activeSpreadPages();
  for (const p of visPages) {
    ctx.save(); ctx.fillStyle = '#fff'; ctx.fillRect(p.x, p.y, p.w, p.h);
    if (imgDoc) ctx.drawImage(imgDoc, p.x, p.y, p.w, p.h);
    else if (p.canvas) ctx.drawImage(p.canvas, p.x, p.y, p.w, p.h);
    else { ctx.fillStyle = '#8A6A52'; ctx.font = '600 18px Fredoka, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(`Loading p.${p.num}…`, p.x + p.w / 2, p.y + p.h / 2); }
    ctx.strokeStyle = arrangeMode ? '#3D6BE0' : '#4A2E1E'; ctx.lineWidth = (arrangeMode ? 3.5 : 2) / cam.z; ctx.strokeRect(p.x, p.y, p.w, p.h);
    if (spreadSize() > 1) { ctx.fillStyle = '#4A2E1E'; ctx.font = `600 ${Math.max(12, 13 / cam.z)}px Fredoka, sans-serif`; ctx.textAlign = 'left'; ctx.fillText(`Page ${p.num}`, p.x + 4, p.y - 8 / cam.z); }
    ctx.restore();
  }

  for (const o of objects) {
    if (o === editingObj) continue;
    ctx.save();
    if (o.type === 'stroke') {
      if (o.points.length >= 2) {
        ctx.strokeStyle = o.color; ctx.lineWidth = o.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.globalAlpha = o.alpha || 1;
        ctx.beginPath(); ctx.moveTo(o.points[0].x, o.points[0].y);
        for (let i = 1; i < o.points.length - 1; i++) ctx.quadraticCurveTo(o.points[i].x, o.points[i].y, (o.points[i].x + o.points[i + 1].x) / 2, (o.points[i].y + o.points[i + 1].y) / 2);
        ctx.lineTo(o.points[o.points.length - 1].x, o.points[o.points.length - 1].y); ctx.stroke();
      }
    } else if (o.type === 'mask') {
      const b = getBounds(o);
      if (o.lifted) { ctx.strokeStyle = '#6E5A4C'; ctx.lineWidth = 1.5 / cam.z; ctx.setLineDash([5 / cam.z, 4 / cam.z]); ctx.strokeRect(b.x, b.y, b.w, b.h); }
      else {
        ctx.fillStyle = '#F6E6D0'; ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeStyle = '#4A2E1E'; ctx.lineWidth = 2 / cam.z; ctx.strokeRect(b.x, b.y, b.w, b.h);
        ctx.fillStyle = '#6E5A4C'; ctx.font = `600 ${Math.min(14, b.h * 0.45)}px Fredoka, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        if (b.w > 40 && b.h > 18) ctx.fillText('Tap to peek', b.x + b.w / 2, b.y + b.h / 2);
      }
    } else if (o.type === 'line') {
      ctx.strokeStyle = o.color; ctx.lineWidth = o.width || 2.5; ctx.lineCap = 'round'; if (o.dashed) ctx.setLineDash([7, 5]);
      ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(o.x + o.w, o.y + o.h); ctx.stroke();
    } else if (o.type === 'circle') {
      const b = getBounds(o); ctx.strokeStyle = o.color; ctx.lineWidth = o.width || 2.5;
      ctx.beginPath(); ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2); ctx.stroke();
    } else if (o.type === 'poly') drawPoly(o, ctx);
    else if (o.type === 'rightTriangle') {
      const b = getBounds(o); ctx.strokeStyle = o.color; ctx.lineWidth = o.width || 2.5; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x, b.y + b.h); ctx.lineTo(b.x + b.w, b.y + b.h); ctx.closePath(); ctx.stroke();
    } else if (o.type === 'isoTriangle') {
      const b = getBounds(o); ctx.strokeStyle = o.color; ctx.lineWidth = o.width || 2.5; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(b.x + b.w / 2, b.y); ctx.lineTo(b.x, b.y + b.h); ctx.lineTo(b.x + b.w, b.y + b.h); ctx.closePath(); ctx.stroke();
    } else if (o.type === 'stamp') drawStamp(o, ctx);
    else if (o.type === 'grid') drawGrid(o, ctx);
    else if (o.type === 'gpt') drawGridPoint(o, ctx);
    else if (o.type === 'arrow' || o.type === 'rightMark' || o.type === 'tick' || (o.type === 'angleArc' && o.a0 != null)) drawMark(o, ctx);
    else if (o.type === 'text') { ctx.fillStyle = o.color || '#2A1D16'; drawTextBlock(ctx, o.text || '', o.fontSize || 19, o.x, o.y); }
    ctx.restore();
  }

  if (multiSel.length) {
    const b = selBounds();
    if (b) { ctx.save(); ctx.strokeStyle = '#3D6BE0'; ctx.lineWidth = 1.5 / cam.z; ctx.setLineDash([5 / cam.z, 4 / cam.z]); ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8); ctx.restore(); }
  }
  if (pState && pState.mode === 'lasso' && pState.pts.length > 1) {
    ctx.save(); ctx.strokeStyle = '#3D6BE0'; ctx.fillStyle = 'rgba(61,107,224,0.08)'; ctx.lineWidth = 1.4 / cam.z;
    ctx.beginPath(); pState.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
  }
  if (selectedId) {
    const sel = objects.find((o) => o.id === selectedId);
    if (sel) {
      const b = getBounds(sel); ctx.save(); ctx.strokeStyle = '#4A2E1E'; ctx.lineWidth = 1.5 / cam.z; ctx.setLineDash([4 / cam.z, 3 / cam.z]); ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
      if (sel.type !== 'stroke') { ctx.fillStyle = '#4A2E1E'; const hs = 10 / cam.z; ctx.fillRect(b.x + b.w + 4 - hs / 2, b.y + b.h + 4 - hs / 2, hs, hs); }
      ctx.restore();
    }
  }
  ctx.restore();
  placeSelBar();
}

/* ==================== DESK TOOLS, SCRIBBLE ERASE, INPUT ==================== */
const newId = () => 'o_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clearSel = () => { selectedId = null; multiSel = []; };
const selObjs = () => { const ids = multiSel.length ? multiSel : (selectedId ? [selectedId] : []); return objects.filter((o) => ids.includes(o.id)); };
function selBounds(list = selObjs()) {
  if (!list.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  list.forEach((o) => { const b = getBounds(o); x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); });
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}
function moveObjFrom(o, s, dx, dy) {
  if (s.points) o.points = s.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
  else { o.x = s.x + dx; o.y = s.y + dy; }
  o.page = assignPage(o);
}

const selBar = $('selBar');
function placeSelBar() {
  const b = (tool === 'select' && !(pState && /move|resize|lasso/.test(pState.mode))) ? selBounds() : null;
  if (!b) { selBar.classList.remove('show'); return; }
  const sx = cam.x + (b.x + b.w / 2) * cam.z, sy = cam.y + b.y * cam.z, w = selBar.offsetWidth || 150;
  selBar.classList.add('show');
  selBar.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, sx - w / 2)) + 'px';
  selBar.style.top = Math.max(66, sy - 46) + 'px';
}
$('selDup').onclick = () => {
  const l = selObjs(); if (!l.length) return;
  pushUndo();
  const ids = l.map((s) => { const o = JSON.parse(JSON.stringify(s)); o.id = newId(); moveObjFrom(o, s, 24 / cam.z, 24 / cam.z); objects.push(o); return o.id; });
  clearSel(); if (ids.length === 1) selectedId = ids[0]; else multiSel = ids;
  markSpreadDirty(); renderBoard(); saveSpreadInk();
};
$('selDel').onclick = () => {
  const ids = selObjs().map((o) => o.id); if (!ids.length) return;
  pushUndo(); keepObjects((o) => !ids.includes(o.id)); clearSel();
  markSpreadDirty(); renderBoard(); saveSpreadInk();
};

function tryScribbleErase(s) {
  if (settings.scribbleErase === false || !s || s.type !== 'stroke') return false;
  const P = s.points; if (!P || P.length < 12) return false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, L = 0;
  P.forEach((p, i) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); if (i) L += Math.hypot(p.x - P[i - 1].x, p.y - P[i - 1].y); });
  const w = x1 - x0, h = y1 - y0, ext = Math.max(w, h);
  if (ext < 18 / cam.z || L < 3.2 * ext) return false;
  const ax = w >= h ? 'x' : 'y', minLeg = (ax === 'x' ? w : h) * 0.25;
  let flips = 0, dir = 0, legStart = P[0][ax];
  for (let i = 1; i < P.length; i++) {
    const d = Math.sign(P[i][ax] - P[i - 1][ax]); if (!d) continue;
    if (dir && d !== dir && Math.abs(P[i - 1][ax] - legStart) > minLeg) { flips++; legStart = P[i - 1][ax]; }
    if (!dir || d !== dir) dir = d;
  }
  if (flips < 5) return false;
  const pad = (s.width || 3) * 1.5, bx0 = x0 - pad, by0 = y0 - pad, bx1 = x1 + pad, by1 = y1 + pad;
  const inBox = (p) => p.x >= bx0 && p.x <= bx1 && p.y >= by0 && p.y <= by1;
  const hits = objects.filter((o) => {
    if (o === s || o.id === s.id || o.type === 'mask') return false;
    if (o.type === 'stroke') return (o.points || []).length && o.points.filter(inBox).length / o.points.length >= 0.6;
    const b = getBounds(o); return b && inBox({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
  });
  if (!hits.length) return false;
  const gone = new Set(hits.map((o) => o.id).concat(s.id));
  keepObjects((o) => !gone.has(o.id));
  return true;
}

const snapWorld = () => ({ objects, zoom: cam.z, snapToGrid, getBounds });
function scheduleSnap() {
  if (!pState || tool !== 'pen') return;
  clearTimeout(pState.timer);
  const delay = Number(settings.snapDelay) || 400;
  pState.timer = setTimeout(() => {
    if (pState && pState.mode === 'stroke' && Date.now() - pState.t >= delay - 60) {
      const sn = trySnap(pState.obj, snapWorld());
      if (sn) { sn.page = pState.obj.page; const idx = objects.findIndex((o) => o.id === pState.obj.id); if (idx !== -1) objects[idx] = sn; pState.obj = sn; pState.snapped = true; renderBoard(); saveSpreadInk(); }
    }
  }, delay);
}

const touchPts = new Map();
let pinch = null, penSeen = false, lastPenUp = 0, tapGesture = null, deskMouse = { x: -9999, y: -9999 };
const pageAt = (pt) => activeSpreadPages().find((p) => pt.x >= p.x && pt.x <= p.x + p.w && pt.y >= p.y && pt.y <= p.y + p.h);

function onBoardDown(e) {
  if (e.button === Number(settings.panButton || 2)) { pState = { mode: 'pan', sx: e.clientX - cam.x, sy: e.clientY - cam.y }; boardCanvas.setPointerCapture(e.pointerId); return; }
  const pt = screenToWorld(e.clientX, e.clientY);

  if (arrangeMode) {
    const p = pageAt(pt);
    if (p) { pState = { mode: 'dragPage', p, sx: pt.x, sy: pt.y, ox: p.x, oy: p.y, attached: objects.filter((o) => o.page === p.num).map((o) => [o, JSON.parse(JSON.stringify(o))]) }; boardCanvas.setPointerCapture(e.pointerId); return; }
  }
  if (spaceHeld || e.button === 1 || tool === 'cursor') {
    const hitM = tool === 'cursor' && hitTest(pt, (o) => o.type === 'mask');
    if (hitM) { hitM.lifted = !hitM.lifted; dirtyPages.add(hitM.page || curPage); renderBoard(); saveSpreadInk(); return; }
    pState = { mode: 'pan', sx: e.clientX - cam.x, sy: e.clientY - cam.y }; boardCanvas.setPointerCapture(e.pointerId); return;
  }
  if (tool === 'text') {
    if (textBox.style.display === 'block') { commitText(); return; }
    pState = { mode: 'textTap', sx: e.clientX, sy: e.clientY, hit: hitTest(pt, (o) => o.type === 'text') }; return;
  }
  if (tool === 'eraser') {
    pushUndo(); const hit = hitTest(pt, null, true);
    if (hit) { keepObjects((o) => o.id !== hit.id); dirtyPages.add(hit.page || curPage); renderBoard(); }
    pState = { mode: 'erase' }; boardCanvas.setPointerCapture(e.pointerId); return;
  }
  if (tool === 'mask') {
    const hitM = hitTest(pt, (o) => o.type === 'mask');
    if (hitM) { hitM.lifted = !hitM.lifted; dirtyPages.add(hitM.page || curPage); renderBoard(); saveSpreadInk(); return; }
    pushUndo();
    const m = { id: newId(), type: 'mask', x: pt.x, y: pt.y, w: 1, h: 1, lifted: false, page: assignPage({ x: pt.x, y: pt.y, w: 1, h: 1 }) };
    objects.push(m); pState = { mode: 'mask', obj: m }; boardCanvas.setPointerCapture(e.pointerId); return;
  }
  if (tool === 'select') {
    if (selectedId) {
      const sel = objects.find((o) => o.id === selectedId);
      if (sel && sel.type !== 'stroke') {
        const b = getBounds(sel);
        if (Math.hypot(pt.x - (b.x + b.w + 4), pt.y - (b.y + b.h + 4)) < 18 / cam.z) {
          pushUndo(); pState = { mode: 'resize', obj: sel, sx: pt.x, sy: pt.y, ow: sel.w || b.w, oh: sel.h || b.h, ofs: sel.fontSize };
          boardCanvas.setPointerCapture(e.pointerId); return;
        }
      }
    }
    const hit = hitTest(pt); selectedId = hit ? hit.id : null; multiSel = []; renderBoard();
    if (hit) { pushUndo(); pState = { mode: 'move', obj: hit, sx: pt.x, sy: pt.y, ox: hit.x, oy: hit.y, opts: hit.points ? hit.points.map((p) => ({ ...p })) : null }; }
    else pState = { mode: 'lasso', pts: [pt] };
    boardCanvas.setPointerCapture(e.pointerId); return;
  }

  pushUndo();
  const s = { id: newId(), type: 'stroke', page: assignPage({ x: pt.x, y: pt.y, w: 1, h: 1 }), color: inkColor, width: tool === 'highlighter' ? inkWidth * 3.8 : inkWidth, alpha: tool === 'highlighter' ? 0.28 : 1, points: [pt] };
  objects.push(s); pState = { mode: 'stroke', obj: s, t: Date.now() }; boardCanvas.setPointerCapture(e.pointerId); scheduleSnap();
}

function onBoardMove(e) {
  const pt = screenToWorld(e.clientX, e.clientY);
  if (!pState) return;
  if (pState.mode === 'textTap') { if (Math.hypot(e.clientX - pState.sx, e.clientY - pState.sy) > 10) pState = { mode: 'pan', sx: pState.sx - cam.x, sy: pState.sy - cam.y }; return; }
  if (pState.mode === 'pan') { panTo(e.clientX - pState.sx, e.clientY - pState.sy); return; }
  if (pState.mode === 'dragPage') {
    const dx = pt.x - pState.sx, dy = pt.y - pState.sy; pState.p.x = pState.ox + dx; pState.p.y = pState.oy + dy;
    pState.attached.forEach(([o, orig]) => moveObjFrom(o, orig, dx, dy)); renderBoard(); return;
  }
  if (pState.mode === 'erase') { const hit = hitTest(pt, null, true); if (hit) { keepObjects((o) => o.id !== hit.id); dirtyPages.add(hit.page || curPage); renderBoard(); } return; }
  if (pState.mode === 'stroke' && !pState.snapped) { pState.obj.points.push(pt); pState.t = Date.now(); clearTimeout(pState.timer); scheduleSnap(); renderBoard(); return; }
  if (pState.mode === 'mask') { pState.obj.w = pt.x - pState.obj.x; pState.obj.h = pt.y - pState.obj.y; renderBoard(); return; }
  if (pState.mode === 'lasso') { const last = pState.pts[pState.pts.length - 1]; if (Math.hypot(pt.x - last.x, pt.y - last.y) > 3 / cam.z) { pState.pts.push(pt); renderBoard(); } return; }
  if (pState.mode === 'move') {
    const dx = pt.x - pState.sx, dy = pt.y - pState.sy;
    if (pState.obj.type === 'stroke') pState.obj.points = pState.opts.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    else { pState.obj.x = pState.ox + dx; pState.obj.y = pState.oy + dy; }
    pState.obj.page = assignPage(pState.obj); renderBoard(); return;
  }
  if (pState.mode === 'resize') {
    const dx = pt.x - pState.sx, dy = pt.y - pState.sy;
    if (pState.obj.type === 'text') pState.obj.fontSize = Math.round(Math.max(8, Math.min(200, (pState.ofs || 19) * Math.max(0.2, (pState.oh + dy) / pState.oh))));
    else { pState.obj.w = Math.max(20, pState.ow + dx); pState.obj.h = Math.max(20, pState.oh + dy); }
    renderBoard();
  }
}

async function onBoardUp() {
  if (!pState) return;
  clearTimeout(pState.timer);
  if (pState.mode === 'textTap') { const p = pState; pState = null; openText(p.sx, p.sy, p.hit); return; }
  if (pState.mode === 'dragPage') {
    getMeta(activeFileKey).customPos[pState.p.num] = { x: pState.p.x, y: pState.p.y };
    saveMapState(); syncLayoutUI(); pState = null; renderBoard(); scheduleVisiblePdfRender(); return;
  }
  if (pState.mode === 'mask') {
    const m = pState.obj; if (Math.abs(m.w) < 15 || Math.abs(m.h) < 10) keepObjects((o) => o !== m); else dirtyPages.add(m.page || curPage);
  }
  if (pState.mode === 'lasso') {
    const poly = pState.pts; clearSel();
    if (poly.length >= 4) {
      const inPoly = (p) => { let ins = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) ins = !ins; } return ins; };
      const got = objects.filter((o) => (o.points ? o.points.filter(inPoly).length > o.points.length * 0.5 : (() => { const b = getBounds(o); return inPoly({ x: b.x + b.w / 2, y: b.y + b.h / 2 }); })()));
      if (got.length === 1) selectedId = got[0].id; else if (got.length > 1) multiSel = got.map((o) => o.id);
    }
    pState = null; renderBoard(); return;
  }
  if (pState.mode === 'stroke' && tool === 'pen' && !pState.snapped && tryScribbleErase(pState.obj)) markSpreadDirty();
  else if (pState.obj) dirtyPages.add(pState.obj.page || curPage);
  pState = null; closeUndo(); renderBoard(); await saveSpreadInk();
}

boardCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
boardCanvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'pen') penSeen = true;
  if (e.pointerType === 'touch') {
    if (Date.now() - lastPenUp < 400) return;
    touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPts.size === 1) tapGesture = { start: Date.now(), max: 1, moved: false, at: new Map(), cam: { ...cam } };
    if (tapGesture) { tapGesture.max = Math.max(tapGesture.max, touchPts.size); tapGesture.at.set(e.pointerId, { x: e.clientX, y: e.clientY }); }
    if (touchPts.size === 2) {
      pState = null; const [a, b] = [...touchPts.values()];
      pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx0: (a.x + b.x) / 2, my0: (a.y + b.y) / 2, z0: cam.z, cx0: cam.x, cy0: cam.y }; return;
    }
    if (touchPts.size > 2 || pinch) return;
    if (penSeen || settings.stylusOnly) { pState = { mode: 'pan', sx: e.clientX - cam.x, sy: e.clientY - cam.y }; return; }
  }
  onBoardDown(e);
});
boardCanvas.addEventListener('pointermove', (e) => {
  if (spaceHeld && e.pointerType !== 'touch' && !pState && deskMouse.x > -1000) {
    panBy(e.clientX - deskMouse.x, e.clientY - deskMouse.y);
    deskMouse = { x: e.clientX, y: e.clientY }; return;
  }
  deskMouse = { x: e.clientX, y: e.clientY };
  if (e.pointerType === 'touch' && touchPts.has(e.pointerId)) {
    touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (tapGesture && !tapGesture.moved) { const s = tapGesture.at.get(e.pointerId); if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 14) tapGesture.moved = true; }
    if (pinch && touchPts.size >= 2) {
      const [a, b] = [...touchPts.values()], d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      zoomAnchored(pinch.mx0, pinch.my0, (a.x + b.x) / 2, (a.y + b.y) / 2, pinch.z0 * d / pinch.d0, { x: pinch.cx0, y: pinch.cy0, z: pinch.z0 }); return;
    }
  }
  if (pState && pState.mode === 'stroke' && e.getCoalescedEvents) {
    const list = e.getCoalescedEvents(); for (let i = 0; i < list.length - 1; i++) pState.obj.points.push(screenToWorld(list[i].clientX, list[i].clientY));
  }
  onBoardMove(e);
});
const finishPtr = (e) => {
  if (e.pointerType === 'pen') lastPenUp = Date.now();
  if (e.pointerType === 'touch' && touchPts.has(e.pointerId)) {
    touchPts.delete(e.pointerId);
    if (touchPts.size === 0 && tapGesture && !tapGesture.moved && tapGesture.max >= 2 && Date.now() - tapGesture.start < 350) {
      const g = tapGesture; setCamera(g.cam); tapGesture = null; pinch = null; pState = null;
      if (g.max === 3) redo(); else undo(); return;
    }
    if (touchPts.size < 2) pinch = null;
  }
  onBoardUp();
};
boardCanvas.addEventListener('pointerup', finishPtr);
boardCanvas.addEventListener('pointercancel', finishPtr);

boardStage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY, dx = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaX;
  if (settings.wheelMode === 'alwaysZoom' || e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-Math.max(-45, Math.min(45, dy)) * 0.0028));
  else panBy(-dx, -dy);
}, { passive: false });

/* ==================== TEXT TOOL ==================== */
const textBox = $('textEditorBox'), symBar = $('symBar');
let textTargetWorld = null, editingObj = null, textFont = 19;

function layoutText() {
  if (textBox.style.display !== 'block') return;
  const fsS = textFont * cam.z;
  textBox.style.fontSize = fsS + 'px'; textBox.style.color = inkColor;
  textBox.style.width = Math.max(80, textBox.value.length * fsS * 0.65) + 'px';
  textBox.style.height = Math.max(1, textBox.value.split('\n').length) * fsS * 1.35 + 'px';
  textBox.style.left = (cam.x + textTargetWorld.x * cam.z) + 'px'; textBox.style.top = (cam.y + textTargetWorld.y * cam.z) + 'px';
  const r = textBox.getBoundingClientRect();
  symBar.style.left = Math.max(6, Math.min(r.left, window.innerWidth - 360)) + 'px';
  symBar.style.top = Math.max(6, r.top - 48) + 'px';
}
function openText(sx, sy, existing = null) {
  editingObj = existing;
  if (existing) { textTargetWorld = { x: existing.x, y: existing.y }; textFont = existing.fontSize || 19; textBox.value = existing.text || ''; }
  else { textFont = Math.round(19 / cam.z); const p = screenToWorld(sx, sy); textTargetWorld = { x: p.x, y: p.y - textFont * 0.7 }; textBox.value = ''; }
  textBox.style.display = 'block'; symBar.classList.add('show'); layoutText(); renderBoard(); textBox.focus();
}
function commitText() {
  if (textBox.style.display !== 'block') return;
  const val = textBox.value.trim(), ed = editingObj;
  textBox.style.display = 'none'; symBar.classList.remove('show'); editingObj = null;
  if (ed) { pushUndo(); if (!val) keepObjects((o) => o !== ed); else ed.text = val; dirtyPages.add(ed.page || curPage); }
  else if (val) { pushUndo(); const pn = assignPage({ x: textTargetWorld.x, y: textTargetWorld.y, w: 40, h: 20 }); objects.push({ id: newId(), type: 'text', page: pn, x: textTargetWorld.x, y: textTargetWorld.y, text: val, fontSize: textFont, color: inkColor }); dirtyPages.add(pn); }
  closeUndo(); renderBoard(); saveSpreadInk();
}
textBox.addEventListener('input', layoutText);
textBox.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitText(); } else if (e.key === 'Escape') { textBox.style.display = 'none'; symBar.classList.remove('show'); editingObj = null; renderBoard(); } });
symBar.querySelectorAll('button').forEach((b) => {
  b.onclick = () => {
    if (b.id === 'doneTextBtn') return commitText();
    if (b.id === 'cancelTextBtn') { textBox.style.display = 'none'; symBar.classList.remove('show'); editingObj = null; renderBoard(); return; }
    if (b.dataset.sym) { const a = textBox.selectionStart; textBox.value = textBox.value.slice(0, a) + b.dataset.sym + textBox.value.slice(textBox.selectionEnd); textBox.focus(); layoutText(); }
  };
});

/* ==================== TOOLBAR, COLORS, SHORTCUTS ==================== */
function setTool(next) {
  commitText(); tool = next;
  document.querySelectorAll('#mainToolbar .tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === next));
  $('inkStyleBar').classList.toggle('show', ['pen', 'highlighter', 'text'].includes(next));
  boardStage.style.cursor = next === 'cursor' ? 'grab' : next === 'text' ? 'text' : 'crosshair';
  if (next !== 'select') { clearSel(); renderBoard(); }
}
document.querySelectorAll('#mainToolbar .tool').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });

function renderPalette() {
  const cols = ['#2A1D16', '#3D6BE0', '#D2553F', '#2F6B1F', '#F08A24', '#8E5BE8'];
  $('colorPaletteMount').innerHTML = cols.map((c) => `<span class="cdot ${inkColor === c ? 'active' : ''}" data-c="${c}" style="background:${c};"></span>`).join('');
  $('colorPaletteMount').querySelectorAll('.cdot').forEach((el) => { el.onclick = () => { inkColor = el.dataset.c; renderPalette(); }; });
}
document.querySelectorAll('#inkStyleBar [data-width]').forEach((b) => {
  b.onclick = () => { document.querySelectorAll('#inkStyleBar [data-width]').forEach((x) => x.classList.remove('active')); b.classList.add('active'); inkWidth = parseFloat(b.dataset.width); };
});

$('undoBtn').onclick = undo; $('redoBtn').onclick = redo;
$('zoomOutBtn').onclick = () => zoomAt(window.innerWidth / 2, window.innerHeight / 2, 0.86);
$('zoomInBtn').onclick = () => zoomAt(window.innerWidth / 2, window.innerHeight / 2, 1.16);
$('zoomResetBtn').onclick = fitCurrentView;

const grids = ['grid-dot', 'grid-square', 'grid-none'];
$('gridBtn').onclick = () => {
  const nxt = grids[(grids.findIndex((g) => boardStage.classList.contains(g)) + 1) % grids.length];
  grids.forEach((g) => boardStage.classList.remove(g));
  if (nxt !== 'grid-none') boardStage.classList.add(nxt);
  settings.defaultGrid = nxt; saveSettings();
};

const toggleZen = () => document.body.classList.toggle('zen-active');
$('zenBtn').onclick = toggleZen; $('exitZenBtn').onclick = toggleZen;
$('clearPageInkBtn').onclick = async () => {
  pushUndo(); setObjects([]); markSpreadDirty(); closeUndo(); renderBoard(); await saveSpreadInk();
};

function updateNodeStatusBtn() {
  if (!activeNode) return;
  const st = mapState.status[activeNode.id] || 'todo';
  $('nodeStatusBtn').textContent = st === 'done' ? '✓ Done' : st === 'doing' ? '◐ Solving' : '○ To do';
}
$('nodeStatusBtn').onclick = () => {
  if (!activeNode) return;
  const st = mapState.status[activeNode.id] || 'todo';
  mapState.status[activeNode.id] = st === 'todo' ? 'doing' : st === 'doing' ? 'done' : 'todo';
  saveMapState(); updateNodeStatusBtn();
};

$('backToMapBtn').onclick = async () => {
  await saveSpreadInk();
  deskView.classList.remove('show');
  $('mapScreen').style.display = 'flex';
  renderSidebar();
  if (mapMode === 'dir') renderDir();
  else if (focusedNode) showPreview(focusedNode, true);
};

window.addEventListener('keydown', (e) => {
  if (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA') return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (!deskView.classList.contains('show')) gSpaceHeld = true;
    else { spaceHeld = true; boardStage.style.cursor = 'grab'; }
    return;
  }
  if (!deskView.classList.contains('show')) return;
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { e.preventDefault(); redo(); return; }
  if (e.code === 'Delete' || e.code === 'Backspace') { $('selDel').click(); return; }
  if (e.code === 'ArrowLeft') goToSpread(curPage - spreadSize());
  if (e.code === 'ArrowRight') goToSpread(curPage + spreadSize());
  const map = { KeyP: 'pen', KeyH: 'highlighter', KeyE: 'eraser', KeyV: 'select', Digit1: 'cursor', KeyM: 'mask', KeyT: 'text' };
  if (map[e.code]) setTool(map[e.code]);
  if (e.code === 'KeyZ' && !e.ctrlKey && !e.metaKey) toggleZen();
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') { gSpaceHeld = false; spaceHeld = false; if (deskView.classList.contains('show')) setTool(tool); }
});

/* ==================== BOOT ==================== */
(async function boot() {
  renderPalette();
  setTool('pen');
  await initStorage();
  rebuildGraph();
  renderSidebar();
  requestAnimationFrame(drawGraph);
})();