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
import { drawTextBlock, textBlock } from './src/desk/text.js';
import { MAP_TREE } from './map-data.js';

initSettings();

/* ==================== LOCAL FILE STORE (Disk Folder + OPFS) ==================== */
const normName = (s) => String(s || '').trim().normalize('NFC').toLowerCase();
const fileKeyOf = (name) => 'f_' + normName(name).replace(/[^a-z0-9а-яёқғңүұһөі._-]+/gi, '_');

const diskFiles = new Map();     // normName -> FileSystemFileHandle
const opfsNames = new Set();     // normName stored in OPFS
const memFiles = new Map();      // normName -> File (session fallback if OPFS blocked)
let opfsRoot = null;

async function initStorage() {
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
  try {
    if (navigator.storage && navigator.storage.getDirectory) {
      const root = await navigator.storage.getDirectory();
      opfsRoot = await root.getDirectoryHandle('tiramisu_pdfs', { create: true });
      for await (const [name, handle] of opfsRoot.entries()) {
        if (handle.kind === 'file') opfsNames.add(normName(name));
      }
    }
  } catch (e) { console.warn('OPFS unavailable:', e); }

  // Re-check previously linked folder handle (Chrome)
  try {
    const dir = await idbGet('map_linked_dir');
    if (dir && dir.queryPermission && (await dir.queryPermission({ mode: 'read' })) === 'granted') {
      await indexDirectory(dir);
    }
  } catch {}
}

async function indexDirectory(dirHandle) {
  let count = 0;
  async function walk(dir) {
    for await (const [, entry] of dir.entries()) {
      if (entry.kind === 'file' && /\.(pdf|png|jpe?g|webp)$/i.test(entry.name)) {
        diskFiles.set(normName(entry.name), entry);
        count++;
      } else if (entry.kind === 'directory') {
        await walk(entry);
      }
    }
  }
  await walk(dirHandle);
  return count;
}

async function saveFileLocally(file) {
  const k = normName(file.name);
  memFiles.set(k, file);
  if (opfsRoot) {
    try {
      const fh = await opfsRoot.getFileHandle(file.name.normalize('NFC'), { create: true });
      const w = await fh.createWritable();
      await w.write(file);
      await w.close();
      opfsNames.add(k);
    } catch (e) { console.warn('OPFS write failed, keeping in memory:', e); }
  }
}

function hasLocalFile(filename) {
  if (!filename) return false;
  const k = normName(filename);
  return diskFiles.has(k) || opfsNames.has(k) || memFiles.has(k);
}

async function getLocalFile(filename) {
  const k = normName(filename);
  if (memFiles.has(k)) return memFiles.get(k);
  if (diskFiles.has(k)) return await diskFiles.get(k).getFile();
  if (opfsRoot && opfsNames.has(k)) {
    for await (const [name, h] of opfsRoot.entries()) {
      if (h.kind === 'file' && normName(name) === k) return await h.getFile();
    }
  }
  return null;
}

/* ==================== PDF.JS LOADER ==================== */
let pdfjsP = null;
function loadPdfjs() {
  if (!pdfjsP) {
    pdfjsP = import('./vendor/pdfjs/pdf.min.mjs').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
      return lib;
    });
  }
  return pdfjsP;
}

/* ==================== MAP STATE & TREE ==================== */
const STATE_KEY = 'tiramisu_map_state_v1';
let mapState = (() => {
  try { return JSON.parse(localStorage.getItem(STATE_KEY) || '{}'); } catch { return {}; }
})();
// mapState: { status: {nodeId}, collapsed: {nodeId}, nodePos: {nodeId:{x,y}}, customNodes: [], inkCounts: {fileKey: N}, fileMeta: {fileKey:{layout,page,customPos}} }
['status', 'collapsed', 'nodePos', 'inkCounts', 'fileMeta'].forEach((k) => { if (!mapState[k]) mapState[k] = {}; });
if (!Array.isArray(mapState.customNodes)) mapState.customNodes = [];
const saveMapState = () => { try { localStorage.setItem(STATE_KEY, JSON.stringify(mapState)); } catch {} };

function buildTree() {
  const root = structuredClone(MAP_TREE);
  if (mapState.customNodes.length) {
    root.children.push({
      id: 'custom-branch',
      title: '6. My Added Files',
      kind: 'branch',
      children: mapState.customNodes,
    });
  }
  return root;
}

function allNodesFlat(tree = buildTree(), out = []) {
  out.push(tree);
  (tree.children || []).forEach((c) => allNodesFlat(c, out));
  return out;
}

function nodeHasFile(n) {
  if (n.file) return hasLocalFile(n.file);
  if (n.files) return n.files.some((f) => hasLocalFile(f.file));
  return false;
}

function nodeInkPages(n) {
  const list = n.files ? n.files.map((f) => f.file) : n.file ? [n.file] : [];
  return list.reduce((sum, f) => sum + (mapState.inkCounts[fileKeyOf(f)] || 0), 0);
}

/* ==================== MIND MAP LAYOUT & RENDER ==================== */
let mapCam = { x: 40, y: 80, z: 0.9 };
let mapViewList = false;
let mapSearchQ = '';

const mapScreen = $('mapScreen');
const mapView = $('mapView');
const mapWorld = $('mapWorld');
const mapEdges = $('mapEdges');
const mapNodesEl = $('mapNodes');
const mapListEl = $('mapList');

function applyMapCam() {
  mapWorld.style.transform = `translate(${mapCam.x}px, ${mapCam.y}px) scale(${mapCam.z})`;
  mapView.style.backgroundPosition = `${mapCam.x}px ${mapCam.y}px`;
}

function computeTreeLayout(root) {
  const positions = new Map();
  const edges = [];
  const ROW_H = 68;
  const COL_W = 310;
  let yCursor = 0;

  function place(node, depth) {
    const collapsed = !!mapState.collapsed[node.id];
    const kids = collapsed ? [] : (node.children || []);
    let y;
    if (!kids.length) {
      y = yCursor;
      yCursor += ROW_H + (node.files && node.files.length > 1 ? 18 : 0);
    } else {
      const ys = kids.map((k) => place(k, depth + 1));
      y = (ys[0] + ys[ys.length - 1]) / 2;
      if (depth === 1) yCursor += 22; // breathing room between branches
    }
    const custom = mapState.nodePos[node.id];
    const pos = custom ? { x: custom.x, y: custom.y, node } : { x: depth * COL_W, y, node };
    positions.set(node.id, pos);
    kids.forEach((k) => edges.push([node.id, k.id]));
    return pos.y;
  }

  place(root, 0);
  return { positions, edges };
}

function renderMap() {
  const tree = buildTree();
  const q = mapSearchQ.trim().toLowerCase();
  const matches = (n) => !q || (n.title + ' ' + (n.file || '') + ' ' + (n.note || '') + ' ' + (n.files || []).map((f) => f.file).join(' ')).toLowerCase().includes(q);

  if (mapViewList) {
    renderMapList(tree, matches);
    return;
  }

  const { positions, edges } = computeTreeLayout(tree);
  mapNodesEl.innerHTML = '';
  mapEdges.innerHTML = '';

  edges.forEach(([aId, bId]) => {
    const a = positions.get(aId), b = positions.get(bId);
    if (!a || !b) return;
    const x1 = a.x + 220, y1 = a.y + 24;
    const x2 = b.x, y2 = b.y + 24;
    const mx = (x1 + x2) / 2;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`);
    path.setAttribute('class', 'm-edge' + (q && !matches(b.node) ? ' dim' : ''));
    mapEdges.appendChild(path);
  });

  positions.forEach(({ x, y, node }) => {
    const el = document.createElement('div');
    const isLeaf = !node.children || !node.children.length;
    const ready = nodeHasFile(node);
    const hit = q && matches(node);
    const dim = q && isLeaf && !hit;
    el.className = `m-node ${node.kind || ''} ${isLeaf ? (ready ? 'ready' : (node.url ? '' : 'missing')) : ''} ${hit ? 'hit' : ''} ${dim ? 'dim' : ''}`;
    el.style.left = x + 'px';
    el.style.top = y + 'px';

    const st = mapState.status[node.id] || 'todo';
    const stSym = st === 'done' ? '✓' : st === 'doing' ? '◐' : '';
    const inkN = nodeInkPages(node);

    let metaHtml = '';
    if (node.size) metaHtml += `<span class="pill ${parseFloat(node.size) > 50 && node.size.includes('MB') ? 'warn' : ''}">${escHtml(node.size)}</span>`;
    if (inkN) metaHtml += `<span class="pill ink">✎ ${inkN}p</span>`;
    if (node.file) metaHtml += `<span class="pill ${ready ? 'ok' : ''}">${ready ? '● Ready' : 'Drop PDF'}</span>`;
    if (node.url && !node.file && !node.files) metaHtml += `<span class="pill link">↗ Link</span>`;
    if (node.note) metaHtml += `<span class="mut" style="font-size:11px;">${escHtml(node.note)}</span>`;

    let tabsHtml = '';
    if (node.files) {
      tabsHtml = `<div class="mn-tabs">${node.files.map((f, i) => `<button class="mn-tab ${hasLocalFile(f.file) ? 'has' : ''}" data-tab="${i}">${escHtml(f.label)}</button>`).join('')}</div>`;
    }

    el.innerHTML = `
      <div class="mn-top">
        ${isLeaf ? `<span class="mn-st ${st}" title="Click to toggle status">${stSym}</span>` : ''}
        <span class="mn-title">${escHtml(node.title)}</span>
        ${node.children && node.children.length ? `<button class="mn-fold">${mapState.collapsed[node.id] ? '+' : '−'}</button>` : ''}
      </div>
      ${metaHtml ? `<div class="mn-meta">${metaHtml}</div>` : ''}
      ${tabsHtml}
    `;

    // Collapse branch
    const fold = el.querySelector('.mn-fold');
    if (fold) fold.onclick = (e) => { e.stopPropagation(); mapState.collapsed[node.id] = !mapState.collapsed[node.id]; saveMapState(); renderMap(); };

    // Cycle status
    const stBtn = el.querySelector('.mn-st');
    if (stBtn) stBtn.onclick = (e) => {
      e.stopPropagation();
      const next = st === 'todo' ? 'doing' : st === 'doing' ? 'done' : 'todo';
      mapState.status[node.id] = next; saveMapState(); renderMap();
    };

    // Tab open inside grouped Mock/Leak node
    el.querySelectorAll('.mn-tab').forEach((b) => {
      b.onclick = (e) => { e.stopPropagation(); openNode(node, Number(b.dataset.tab)); };
    });

    // Drag node OR click to open
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, .mn-st')) return;
      e.stopPropagation();
      drag = { sx: e.clientX, sy: e.clientY, ox: x, oy: y, moved: false };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = (e.clientX - drag.sx) / mapCam.z, dy = (e.clientY - drag.sy) / mapCam.z;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) drag.moved = true;
      if (drag.moved) {
        mapState.nodePos[node.id] = { x: drag.ox + dx, y: drag.oy + dy };
        el.style.left = (drag.ox + dx) + 'px';
        el.style.top = (drag.oy + dy) + 'px';
      }
    });
    el.addEventListener('pointerup', (e) => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      if (moved) { saveMapState(); renderMap(); }
      else if (isLeaf) openNode(node, 0);
      else if (fold) fold.click();
    });

    mapNodesEl.appendChild(el);
  });

  applyMapCam();
}

function renderMapList(tree, matches) {
  mapListEl.innerHTML = '';
  (tree.children || []).forEach((branch) => {
    const col = document.createElement('div');
    col.className = 'ml-col';
    col.innerHTML = `<h3><span>${escHtml(branch.title)}</span></h3>`;

    const addLeaf = (n) => {
      if (!matches(n)) return;
      const ready = nodeHasFile(n), inkN = nodeInkPages(n), st = mapState.status[n.id] || 'todo';
      const row = document.createElement('div');
      row.className = 'ml-row';
      row.innerHTML = `
        <span class="mn-st ${st}">${st === 'done' ? '✓' : st === 'doing' ? '◐' : ''}</span>
        <span style="flex:1;font:500 13.5px Fredoka,sans-serif;">${escHtml(n.title)}</span>
        ${inkN ? `<span class="pill ink">✎${inkN}p</span>` : ''}
        <span class="pill ${ready ? 'ok' : ''}">${ready ? 'Ready' : (n.url ? 'Link' : 'PDF')}</span>
      `;
      row.querySelector('.mn-st').onclick = (e) => {
        e.stopPropagation();
        mapState.status[n.id] = st === 'todo' ? 'doing' : st === 'doing' ? 'done' : 'todo';
        saveMapState(); renderMap();
      };
      row.onclick = () => openNode(n, 0);
      col.appendChild(row);
    };

    (branch.children || []).forEach((item) => {
      if (item.children && item.children.length) {
        const sub = document.createElement('div');
        sub.className = 'ml-sub';
        sub.textContent = item.title;
        col.appendChild(sub);
        item.children.forEach(addLeaf);
      } else {
        addLeaf(item);
      }
    });
    mapListEl.appendChild(col);
  });
}

// Map pan & zoom
let mapPan = null;
mapView.addEventListener('pointerdown', (e) => {
  if (mapViewList || e.target.closest('.m-node')) return;
  mapPan = { sx: e.clientX - mapCam.x, sy: e.clientY - mapCam.y };
  mapView.classList.add('dragging');
  mapView.setPointerCapture(e.pointerId);
});
mapView.addEventListener('pointermove', (e) => {
  if (!mapPan) return;
  mapCam.x = e.clientX - mapPan.sx;
  mapCam.y = e.clientY - mapPan.sy;
  applyMapCam();
});
mapView.addEventListener('pointerup', () => { mapPan = null; mapView.classList.remove('dragging'); });
mapView.addEventListener('wheel', (e) => {
  if (mapViewList) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const f = Math.exp(-Math.max(-45, Math.min(45, e.deltaY)) * 0.004);
    const nz = Math.max(0.3, Math.min(1.8, mapCam.z * f));
    const wx = (e.clientX - mapCam.x) / mapCam.z, wy = (e.clientY - mapCam.y) / mapCam.z;
    mapCam.x = e.clientX - wx * nz; mapCam.y = e.clientY - wy * nz; mapCam.z = nz;
  } else {
    mapCam.x -= e.deltaX; mapCam.y -= e.deltaY;
  }
  applyMapCam();
}, { passive: false });

$('mapFitBtn').onclick = () => { mapCam = { x: 40, y: 90, z: 0.85 }; applyMapCam(); };
$('mapViewToggle').onclick = () => {
  mapViewList = !mapViewList;
  mapView.classList.toggle('list-mode', mapViewList);
  $('mapViewToggle').textContent = mapViewList ? '🗺 Map' : '📋 List';
  renderMap();
};
$('mapSearch').oninput = (e) => { mapSearchQ = e.target.value; renderMap(); };

/* ==================== ADDING FILES / CUSTOM NODES / BACKUP ==================== */
async function ingestDroppedFiles(fileList) {
  const files = [...fileList].filter((f) => /\.(pdf|png|jpe?g|webp)$/i.test(f.name));
  if (!files.length) return;
  const known = new Set();
  allNodesFlat().forEach((n) => {
    if (n.file) known.add(normName(n.file));
    if (n.files) n.files.forEach((f) => known.add(normName(f.file)));
  });
  let addedNodes = 0;
  for (const f of files) {
    await saveFileLocally(f);
    if (!known.has(normName(f.name))) {
      mapState.customNodes.push({ id: 'c_' + Date.now() + Math.random().toString(36).slice(2, 5), title: f.name.replace(/\.[^.]+$/, ''), file: f.name, size: (f.size / 1048576).toFixed(1) + ' MB' });
      known.add(normName(f.name));
      addedNodes++;
    }
  }
  saveMapState();
  renderMap();
  toast(`Saved ${files.length} file${files.length > 1 ? 's' : ''}${addedNodes ? ` (+${addedNodes} new node)` : ''}`);
}

$('dropFilesBtn').onclick = () => $('filePickerInput').click();
$('filePickerInput').onchange = (e) => { ingestDroppedFiles(e.target.files); e.target.value = ''; };

$('linkFolderBtn').onclick = async () => {
  if (!window.showDirectoryPicker) { toast('Use "+ Drop PDFs" on Safari/iPad'); return; }
  try {
    const dir = await window.showDirectoryPicker({ mode: 'read' });
    await idbSet('map_linked_dir', dir);
    const n = await indexDirectory(dir);
    renderMap();
    toast(`Linked ${n} PDFs/images from "${dir.name}"`);
  } catch (e) { if (e.name !== 'AbortError') toast('Could not link folder'); }
};

window.addEventListener('dragover', (e) => { e.preventDefault(); $('dropOverlay').classList.add('show'); });
window.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) $('dropOverlay').classList.remove('show'); });
window.addEventListener('drop', (e) => { e.preventDefault(); $('dropOverlay').classList.remove('show'); ingestDroppedFiles(e.dataTransfer.files); });

$('addCustomNodeBtn').onclick = () => {
  const modal = $('modalBack'), card = $('modalCard');
  card.innerHTML = `
    <h3>Add Node to Map</h3>
    <input id="cnTitle" class="inp" placeholder="Title (e.g. TSA Oxford 2018)" />
    <input id="cnUrl" class="inp" placeholder="Optional link (YouTube / Notion / Drive)" />
    <label class="tbtn bordered" style="justify-content:center;">Attach PDF / Image<input type="file" id="cnFile" accept="application/pdf,.pdf,image/*" hidden /></label>
    <div style="display:flex;gap:8px;justify-content:flex-end;">
      <button class="tbtn bordered" id="cnCancel">Cancel</button>
      <button class="tbtn primary" id="cnSave">Add</button>
    </div>`;
  modal.classList.add('show');
  let chosen = null;
  card.querySelector('#cnFile').onchange = (e) => { chosen = e.target.files[0]; if (chosen && !card.querySelector('#cnTitle').value) card.querySelector('#cnTitle').value = chosen.name.replace(/\.[^.]+$/, ''); };
  card.querySelector('#cnCancel').onclick = () => modal.classList.remove('show');
  card.querySelector('#cnSave').onclick = async () => {
    const title = card.querySelector('#cnTitle').value.trim();
    const url = card.querySelector('#cnUrl').value.trim();
    if (!title) { toast('Enter a title'); return; }
    const node = { id: 'c_' + Date.now(), title };
    if (url) node.url = url;
    if (chosen) { await saveFileLocally(chosen); node.file = chosen.name; node.size = (chosen.size / 1048576).toFixed(1) + ' MB'; }
    mapState.customNodes.push(node);
    saveMapState(); renderMap(); modal.classList.remove('show');
  };
};

// Backup / restore all saved ink & progress
$('exportBackupBtn').onclick = async () => {
  const keys = (await idbKeys()).filter((k) => k.startsWith('pdfink_'));
  const ink = {};
  for (const k of keys) ink[k] = await idbGet(k);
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
      renderMap();
      toast('Backup restored');
    } catch { toast('Invalid backup file'); }
  };
  r.readAsText(f); e.target.value = '';
};

/* ==================== DESK: PDF + WHITEBOARD ==================== */
let activeNode = null;
let activeFileTab = 0;
let activeFileName = null;
let activeFileKey = null;
let pdfDoc = null;
let imgDoc = null;       // if opened file is an image instead of PDF
let pagesMeta = [];      // [{ num, w, h, x, y, canvas, rendering, dirty }]
let layoutMode = 'single'; // 'single' | '1'..'8'
let curPage = 1;
let arrangeMode = false;

const deskView = $('deskView');
const boardStage = $('boardStage');
const boardCanvas = $('boardCanvas');
const ctx = boardCanvas.getContext('2d');

let tool = 'pen';
let inkColor = settings.colors[0] || '#2A1D16';
let inkWidth = 3.5;
let selectedId = null;
let multiSel = [];
let spaceHeld = false;
let pState = null;

// Connect board.js undo stacks per open file
openBoard(() => ({ kind: 'card', id: activeFileKey, room: 'LOCAL' }));
bindUndo({
  isDrawing: () => !!pState,
  afterChange: () => { clearSel(); markDirtyPages(); renderBoard(); saveActiveInk(); },
});

function getMeta(key) {
  return mapState.fileMeta[key] || (mapState.fileMeta[key] = { layout: 'single', page: 1, customPos: {} });
}

async function openNode(node, tabIdx = 0) {
  if (!node.file && !node.files && node.url) {
    window.open(node.url, '_blank', 'noopener');
    return;
  }
  const files = node.files || [{ label: 'File', file: node.file }];
  const entry = files[tabIdx] || files[0];
  if (!entry || !entry.file) {
    if (node.url) window.open(node.url, '_blank', 'noopener');
    return;
  }

  const file = await getLocalFile(entry.file);
  if (!file) {
    showMissingFileModal(node, entry, tabIdx);
    return;
  }

  // Save previous file if open
  if (activeFileKey) await saveActiveInk();

  activeNode = node;
  activeFileTab = tabIdx;
  activeFileName = entry.file;
  activeFileKey = fileKeyOf(entry.file);

  if (!mapState.status[node.id] || mapState.status[node.id] === 'todo') {
    mapState.status[node.id] = 'doing';
    saveMapState();
  }

  const meta = getMeta(activeFileKey);
  layoutMode = meta.layout || 'single';
  curPage = meta.page || 1;
  arrangeMode = false;
  $('arrangePagesBtn').classList.remove('active');

  $('deskTitle').textContent = node.title;
  renderDeskTabs(files, tabIdx);
  updateNodeStatusBtn();
  await loadDocumentIntoDesk(file);

  mapScreen.style.display = 'none';
  deskView.classList.add('show');
  resizeCanvas();
  fitCurrentView();
}

function showMissingFileModal(node, entry, tabIdx) {
  const modal = $('modalBack'), card = $('modalCard');
  card.innerHTML = `
    <h3>File not linked yet</h3>
    <p style="margin:0;font-size:14px;color:var(--mut);">Looking for: <b style="color:var(--tx);">${escHtml(entry.file)}</b></p>
    <label class="tbtn primary" style="justify-content:center;cursor:pointer;">Pick "${escHtml(entry.file)}" from device
      <input type="file" id="mfPick" accept="application/pdf,.pdf,image/*" hidden />
    </label>
    <p style="margin:0;font-size:12.5px;color:var(--mut);">Or click <b>Link Folder</b> at the top-right to auto-link all Telegram files at once.</p>
    <div style="display:flex;justify-content:flex-end;"><button class="tbtn bordered" id="mfClose">Close</button></div>`;
  modal.classList.add('show');
  card.querySelector('#mfClose').onclick = () => modal.classList.remove('show');
  card.querySelector('#mfPick').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    // Save under both its picked name and expected name if user picked renamed copy
    await saveFileLocally(f);
    if (normName(f.name) !== normName(entry.file)) {
      const renamed = new File([f], entry.file, { type: f.type });
      await saveFileLocally(renamed);
    }
    modal.classList.remove('show');
    renderMap();
    openNode(node, tabIdx);
  };
}

function renderDeskTabs(files, activeIdx) {
  const box = $('deskFileTabs');
  if (files.length <= 1) { box.innerHTML = ''; return; }
  box.innerHTML = files.map((f, i) => `<button class="tbtn ${i === activeIdx ? 'active' : 'bordered'}" data-i="${i}" style="height:34px;padding:0 9px;font-size:12.5px;">${escHtml(f.label)}</button>`).join('');
  box.querySelectorAll('button').forEach((b) => { b.onclick = () => openNode(activeNode, Number(b.dataset.i)); });
}

async function loadDocumentIntoDesk(file) {
  if (pdfDoc) { try { await pdfDoc.destroy(); } catch {} pdfDoc = null; }
  imgDoc = null;
  pagesMeta = [];
  closeUndo();
  setObjects([]);
  clearSel();

  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(file.name)) {
    const url = URL.createObjectURL(file);
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    imgDoc = im;
    const w = 780, h = Math.round(w * (im.height / (im.width || 1)));
    pagesMeta = [{ num: 1, w, h, x: 0, y: 0, canvas: null, rendering: false }];
  } else {
    const lib = await loadPdfjs();
    const buf = new Uint8Array(await file.arrayBuffer());
    pdfDoc = await lib.getDocument({ data: buf }).promise;
    const p1 = await pdfDoc.getPage(1);
    const vp1 = p1.getViewport({ scale: 1 });
    const baseW = 780;
    const baseH = Math.round(baseW * (vp1.height / vp1.width));
    p1.cleanup();
    for (let n = 1; n <= pdfDoc.numPages; n++) {
      pagesMeta.push({ num: n, w: baseW, h: baseH, x: 0, y: 0, canvas: null, rendering: false });
    }
  }

  curPage = Math.max(1, Math.min(pagesMeta.length, curPage));
  computePagePositions();
  await loadAllInkForActiveFile();
  syncLayoutUI();
}

function computePagePositions() {
  const meta = getMeta(activeFileKey);
  const gap = 38;
  if (layoutMode === 'single') {
    pagesMeta.forEach((p) => { p.x = -p.w / 2; p.y = -p.h / 2; });
    return;
  }
  const cols = Math.max(1, Math.min(8, parseInt(layoutMode, 10) || 1));
  const rowW = cols * 780 + (cols - 1) * gap;
  pagesMeta.forEach((p, i) => {
    const cust = meta.customPos && meta.customPos[p.num];
    if (cust) { p.x = cust.x; p.y = cust.y; return; }
    const col = i % cols, row = Math.floor(i / cols);
    p.x = -rowW / 2 + col * (p.w + gap);
    p.y = row * (p.h + gap);
  });
}

function syncLayoutUI() {
  document.querySelectorAll('#layoutBar [data-layout]').forEach((b) => b.classList.toggle('active', b.dataset.layout === layoutMode));
  if (!['single', '1', '2', '3', '4'].includes(layoutMode)) $('customColsInput').value = layoutMode;
  const single = layoutMode === 'single';
  $('pagePager').style.display = single ? 'flex' : 'none';
  $('arrangePagesBtn').style.display = single ? 'none' : '';
  const hasCust = Object.keys(getMeta(activeFileKey).customPos || {}).length > 0;
  $('resetArrangeBtn').style.display = !single && hasCust ? '' : 'none';
  $('pageLabel').textContent = `${curPage} / ${pagesMeta.length}`;
}

/* ==================== PAGE-NORMALIZED INK PERSISTENCE ==================== */
function toNorm(o, p) {
  const c = JSON.parse(JSON.stringify(o));
  const k = p.w;
  if (c.points) c.points = c.points.map((pt) => ({ x: (pt.x - p.x) / k, y: (pt.y - p.y) / k }));
  if (c.pts) c.pts = c.pts.map((pt) => [(pt[0] - p.x) / k, (pt[1] - p.y) / k]);
  if (Number.isFinite(c.x)) c.x = (c.x - p.x) / k;
  if (Number.isFinite(c.y)) c.y = (c.y - p.y) / k;
  if (Number.isFinite(c.w)) c.w = c.w / k;
  if (Number.isFinite(c.h)) c.h = c.h / k;
  if (Number.isFinite(c.r)) c.r = c.r / k;
  if (Number.isFinite(c.width)) c.width = c.width / k;
  if (Number.isFinite(c.fontSize)) c.fontSize = c.fontSize / k;
  return c;
}

function fromNorm(c, p) {
  const o = JSON.parse(JSON.stringify(c));
  const k = p.w;
  o.page = p.num;
  if (o.points) o.points = o.points.map((pt) => ({ x: p.x + pt.x * k, y: p.y + pt.y * k }));
  if (o.pts) o.pts = o.pts.map((pt) => [p.x + pt[0] * k, p.y + pt[1] * k]);
  if (Number.isFinite(o.x)) o.x = p.x + o.x * k;
  if (Number.isFinite(o.y)) o.y = p.y + o.y * k;
  if (Number.isFinite(o.w)) o.w = o.w * k;
  if (Number.isFinite(o.h)) o.h = o.h * k;
  if (Number.isFinite(o.r)) o.r = o.r * k;
  if (Number.isFinite(o.width)) o.width = o.width * k;
  if (Number.isFinite(o.fontSize)) o.fontSize = o.fontSize * k;
  return o;
}

function assignPage(o) {
  if (layoutMode === 'single') return curPage;
  let b; try { b = getBounds(o); } catch { return curPage; }
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  let best = pagesMeta[0], bestD = Infinity;
  for (const p of pagesMeta) {
    const dx = Math.max(p.x - cx, 0, cx - (p.x + p.w));
    const dy = Math.max(p.y - cy, 0, cy - (p.y + p.h));
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = p; }
  }
  return best ? best.num : curPage;
}

const dirtyPages = new Set();
function markDirtyPages() { pagesMeta.forEach((p) => dirtyPages.add(p.num)); }

async function loadAllInkForActiveFile() {
  const next = [];
  let inkedPages = 0;
  for (const p of pagesMeta) {
    const saved = await idbGet(`pdfink_${activeFileKey}_p${p.num}`);
    if (Array.isArray(saved) && saved.length) {
      inkedPages++;
      saved.forEach((item) => next.push(fromNorm(item, p)));
    }
  }
  mapState.inkCounts[activeFileKey] = inkedPages;
  saveMapState();
  setObjects(next);
  dirtyPages.clear();
}

async function saveActiveInk() {
  if (!activeFileKey || !pagesMeta.length) return;
  const byPage = new Map();
  pagesMeta.forEach((p) => byPage.set(p.num, []));
  for (const o of objects) {
    const pn = o.page || assignPage(o);
    o.page = pn;
    const p = pagesMeta[pn - 1];
    if (p) byPage.get(pn).push(toNorm(o, p));
  }
  let inked = 0;
  for (const p of pagesMeta) {
    const arr = byPage.get(p.num) || [];
    if (arr.length) inked++;
    if (dirtyPages.has(p.num) || arr.length) {
      await idbSet(`pdfink_${activeFileKey}_p${p.num}`, arr);
    }
  }
  dirtyPages.clear();
  mapState.inkCounts[activeFileKey] = inked;
  saveMapState();
}

async function setLayoutMode(nextMode) {
  await saveActiveInk();
  // Normalize all objects before moving pages
  const norms = objects.map((o) => {
    const p = pagesMeta[(o.page || assignPage(o)) - 1] || pagesMeta[0];
    return { page: p.num, norm: toNorm(o, p) };
  });
  layoutMode = String(nextMode);
  getMeta(activeFileKey).layout = layoutMode;
  saveMapState();
  computePagePositions();
  setObjects(norms.map(({ page, norm }) => fromNorm(norm, pagesMeta[page - 1])));
  closeUndo();
  syncLayoutUI();
  fitCurrentView();
}

$('layoutBar').querySelectorAll('[data-layout]').forEach((b) => {
  b.onclick = () => setLayoutMode(b.dataset.layout);
});
$('customColsInput').onchange = (e) => {
  const n = Math.max(1, Math.min(8, parseInt(e.target.value, 10) || 3));
  e.target.value = n;
  setLayoutMode(String(n));
};

async function goToPage(n) {
  n = Math.max(1, Math.min(pagesMeta.length, n));
  if (n === curPage) return;
  await saveActiveInk();
  curPage = n;
  getMeta(activeFileKey).page = curPage;
  saveMapState();
  syncLayoutUI();
  fitCurrentView();
}
$('prevPageBtn').onclick = () => goToPage(curPage - 1);
$('nextPageBtn').onclick = () => goToPage(curPage + 1);

$('arrangePagesBtn').onclick = () => {
  arrangeMode = !arrangeMode;
  $('arrangePagesBtn').classList.toggle('active', arrangeMode);
  toast(arrangeMode ? 'Drag any page to rearrange it' : 'Arrange mode off');
};
$('resetArrangeBtn').onclick = async () => {
  getMeta(activeFileKey).customPos = {};
  saveMapState();
  await setLayoutMode(layoutMode);
};

/* ==================== LAZY PDF PAGE RENDERER ==================== */
function visiblePageFilter(p) {
  if (layoutMode === 'single') return p.num === curPage;
  const tl = screenToWorld(0, 0), br = screenToWorld(window.innerWidth, window.innerHeight);
  const pad = 350 / cam.z;
  return p.x + p.w >= tl.x - pad && p.x <= br.x + pad && p.y + p.h >= tl.y - pad && p.y <= br.y + pad;
}

let renderQueueTimer = null;
function scheduleVisiblePdfRender() {
  clearTimeout(renderQueueTimer);
  renderQueueTimer = setTimeout(renderVisiblePages, 40);
}

async function renderVisiblePages() {
  if (!pdfDoc || !pagesMeta.length) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vis = pagesMeta.filter(visiblePageFilter);
  const visSet = new Set(vis.map((p) => p.num));

  // Free off-screen canvases if > 14 cached (iPad memory protection)
  let cached = pagesMeta.filter((p) => p.canvas);
  if (cached.length > 14) {
    for (const p of cached) {
      if (!visSet.has(p.num)) { p.canvas.width = 0; p.canvas = null; }
    }
  }

  for (const p of vis) {
    if (p.canvas || p.rendering) continue;
    p.rendering = true;
    try {
      const page = await pdfDoc.getPage(p.num);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(2.2, (p.w / vp1.width) * dpr * 1.35);
      const vp = page.getViewport({ scale });
      const cv = document.createElement('canvas');
      cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
      const cx = cv.getContext('2d');
      cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: cx, canvas: cv, viewport: vp }).promise;
      page.cleanup();
      p.canvas = cv;
      renderBoard();
    } catch (e) { console.warn('page render err', p.num, e); }
    p.rendering = false;
  }
}

/* ==================== DESK CAMERA & BOARD RENDER ==================== */
function fitCurrentView() {
  if (!pagesMeta.length) { resetCamera(); return; }
  const target = layoutMode === 'single' ? [pagesMeta[curPage - 1]] : pagesMeta.slice(0, Math.min(pagesMeta.length, 12));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  target.forEach((p) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + p.w); y1 = Math.max(y1, p.y + p.h); });
  const bw = x1 - x0, bh = y1 - y0;
  const padW = window.innerWidth - 140, padH = window.innerHeight - 180;
  const z = Math.max(0.25, Math.min(1.5, Math.min(padW / bw, padH / bh)));
  setCamera({
    x: window.innerWidth / 2 - (x0 + bw / 2) * z,
    y: window.innerHeight / 2 - (y0 + bh / 2) * z,
    z,
  });
}
$('fitPageBtn').onclick = fitCurrentView;

onCameraChange(() => {
  $('zoomResetBtn').textContent = Math.round(cam.z * 100) + '%';
  boardStage.style.backgroundPosition = `${cam.x}px ${cam.y}px`;
  renderBoard();
  scheduleVisiblePdfRender();
  layoutText();
});

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  boardCanvas.width = Math.floor(window.innerWidth * dpr);
  boardCanvas.height = Math.floor(window.innerHeight * dpr);
  renderBoard();
}
window.addEventListener('resize', resizeCanvas);

function renderBoard() {
  if (!deskView.classList.contains('show')) return;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  ctx.save();
  ctx.translate(cam.x, cam.y);
  ctx.scale(cam.z, cam.z);

  // 1. Draw PDF / Image pages
  const visPages = pagesMeta.filter(visiblePageFilter);
  for (const p of visPages) {
    ctx.save();
    ctx.fillStyle = '#fff';
    ctx.fillRect(p.x, p.y, p.w, p.h);
    if (imgDoc) ctx.drawImage(imgDoc, p.x, p.y, p.w, p.h);
    else if (p.canvas) ctx.drawImage(p.canvas, p.x, p.y, p.w, p.h);
    else {
      ctx.fillStyle = '#8A6A52'; ctx.font = '600 16px Fredoka, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(`Loading page ${p.num}…`, p.x + p.w / 2, p.y + p.h / 2);
    }
    ctx.strokeStyle = arrangeMode ? '#3D6BE0' : '#4A2E1E';
    ctx.lineWidth = (arrangeMode ? 3 : 2) / cam.z;
    ctx.strokeRect(p.x, p.y, p.w, p.h);
    if (layoutMode !== 'single') {
      ctx.fillStyle = '#4A2E1E'; ctx.font = `600 ${Math.max(12, 13 / cam.z)}px Fredoka, sans-serif`;
      ctx.textAlign = 'left'; ctx.fillText(`Page ${p.num}`, p.x + 4, p.y - 8 / cam.z);
    }
    ctx.restore();
  }

  // 2. Draw objects belonging to visible pages
  const visNums = new Set(visPages.map((p) => p.num));
  for (const o of objects) {
    if (o === editingObj) continue;
    if (layoutMode === 'single' && (o.page || 1) !== curPage) continue;
    if (layoutMode !== 'single' && o.page && !visNums.has(o.page)) continue;

    ctx.save();
    if (o.type === 'stroke') {
      if (o.points.length >= 2) {
        ctx.strokeStyle = o.color; ctx.lineWidth = o.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.globalAlpha = o.alpha || 1;
        ctx.beginPath(); ctx.moveTo(o.points[0].x, o.points[0].y);
        for (let i = 1; i < o.points.length - 1; i++) {
          ctx.quadraticCurveTo(o.points[i].x, o.points[i].y, (o.points[i].x + o.points[i + 1].x) / 2, (o.points[i].y + o.points[i + 1].y) / 2);
        }
        ctx.lineTo(o.points[o.points.length - 1].x, o.points[o.points.length - 1].y);
        ctx.stroke();
      }
    } else if (o.type === 'mask') {
      const b = getBounds(o);
      if (o.lifted) {
        ctx.strokeStyle = '#6E5A4C'; ctx.lineWidth = 1.5 / cam.z; ctx.setLineDash([5 / cam.z, 4 / cam.z]);
        ctx.strokeRect(b.x, b.y, b.w, b.h);
      } else {
        ctx.fillStyle = '#F6E6D0'; ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeStyle = '#4A2E1E'; ctx.lineWidth = 2 / cam.z; ctx.strokeRect(b.x, b.y, b.w, b.h);
        ctx.fillStyle = '#6E5A4C'; ctx.font = `600 ${Math.min(14, b.h * 0.45)}px Fredoka, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        if (b.w > 40 && b.h > 18) ctx.fillText('Tap to peek', b.x + b.w / 2, b.y + b.h / 2);
      }
    } else if (o.type === 'line') {
      ctx.strokeStyle = o.color; ctx.lineWidth = o.width || 2.5; ctx.lineCap = 'round';
      if (o.dashed) ctx.setLineDash([7, 5]);
      ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(o.x + o.w, o.y + o.h); ctx.stroke();
    } else if (o.type === 'circle') {
      const b = getBounds(o);
      ctx.strokeStyle = o.color; ctx.lineWidth = o.width || 2.5;
      ctx.beginPath(); ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2); ctx.stroke();
    } else if (o.type === 'poly') {
      drawPoly(o, ctx);
    } else if (o.type === 'rightTriangle') {
      const b = getBounds(o);
      ctx.strokeStyle = o.color; ctx.lineWidth = o.width || 2.5; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x, b.y + b.h); ctx.lineTo(b.x + b.w, b.y + b.h); ctx.closePath(); ctx.stroke();
    } else if (o.type === 'isoTriangle') {
      const b = getBounds(o);
      ctx.strokeStyle = o.color; ctx.lineWidth = o.width || 2.5; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(b.x + b.w / 2, b.y); ctx.lineTo(b.x, b.y + b.h); ctx.lineTo(b.x + b.w, b.y + b.h); ctx.closePath(); ctx.stroke();
    } else if (o.type === 'stamp') {
      drawStamp(o, ctx);
    } else if (o.type === 'grid') {
      drawGrid(o, ctx);
    } else if (o.type === 'gpt') {
      drawGridPoint(o, ctx);
    } else if (o.type === 'arrow' || o.type === 'rightMark' || o.type === 'tick' || (o.type === 'angleArc' && o.a0 != null)) {
      drawMark(o, ctx);
    } else if (o.type === 'text') {
      ctx.fillStyle = o.color || '#2A1D16';
      drawTextBlock(ctx, o.text || '', o.fontSize || 19, o.x, o.y);
    }
    ctx.restore();
  }

  // Selection visuals
  if (multiSel.length) {
    const b = selBounds();
    if (b) {
      ctx.save(); ctx.strokeStyle = '#3D6BE0'; ctx.lineWidth = 1.5 / cam.z; ctx.setLineDash([5 / cam.z, 4 / cam.z]);
      ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8); ctx.restore();
    }
  }
  if (pState && pState.mode === 'lasso' && pState.pts.length > 1) {
    ctx.save(); ctx.strokeStyle = '#3D6BE0'; ctx.fillStyle = 'rgba(61,107,224,0.08)'; ctx.lineWidth = 1.4 / cam.z;
    ctx.beginPath(); pState.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
  }
  if (selectedId) {
    const sel = objects.find((o) => o.id === selectedId);
    if (sel) {
      const b = getBounds(sel);
      ctx.save(); ctx.strokeStyle = '#4A2E1E'; ctx.lineWidth = 1.5 / cam.z; ctx.setLineDash([4 / cam.z, 3 / cam.z]);
      ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
      if (sel.type !== 'stroke') {
        ctx.fillStyle = '#4A2E1E'; const hs = 10 / cam.z;
        ctx.fillRect(b.x + b.w + 4 - hs / 2, b.y + b.h + 4 - hs / 2, hs, hs);
      }
      ctx.restore();
    }
  }
  ctx.restore();
  placeSelBar();
}

/* ==================== TOOLS, SCRIBBLE ERASE, LASSO, TEXT ==================== */
function newId() { return 'o_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function clearSel() { selectedId = null; multiSel = []; }
function selObjs() { const ids = multiSel.length ? multiSel : (selectedId ? [selectedId] : []); return objects.filter((o) => ids.includes(o.id)); }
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
  const sx = cam.x + (b.x + b.w / 2) * cam.z, sy = cam.y + b.y * cam.z;
  selBar.classList.add('show');
  const w = selBar.offsetWidth || 150;
  selBar.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, sx - w / 2)) + 'px';
  selBar.style.top = Math.max(66, sy - 46) + 'px';
}
$('selDup').onclick = () => {
  const l = selObjs(); if (!l.length) return;
  pushUndo();
  const ids = l.map((s) => {
    const o = JSON.parse(JSON.stringify(s)); o.id = newId();
    moveObjFrom(o, s, 24 / cam.z, 24 / cam.z); objects.push(o); return o.id;
  });
  clearSel(); if (ids.length === 1) selectedId = ids[0]; else multiSel = ids;
  markDirtyPages(); renderBoard(); saveActiveInk();
};
$('selDel').onclick = () => {
  const ids = selObjs().map((o) => o.id); if (!ids.length) return;
  pushUndo(); keepObjects((o) => !ids.includes(o.id)); clearSel();
  markDirtyPages(); renderBoard(); saveActiveInk();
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
    const b = getBounds(o);
    return b && inBox({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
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
      if (sn) {
        sn.page = pState.obj.page;
        const idx = objects.findIndex((o) => o.id === pState.obj.id);
        if (idx !== -1) objects[idx] = sn;
        pState.obj = sn; pState.snapped = true;
        renderBoard(); saveActiveInk();
      }
    }
  }, delay);
}

/* ==================== POINTER INPUT (Desktop + Apple Pencil / iPad) ==================== */
const activePageFilter = (o) => layoutMode !== 'single' || (o.page || 1) === curPage;
const touchUI = window.matchMedia('(pointer: coarse)').matches || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const touchPts = new Map();
let pinch = null, penSeen = false, lastPenUp = 0, tapGesture = null;

function pageAt(pt) {
  return pagesMeta.find((p) => visiblePageFilter(p) && pt.x >= p.x && pt.x <= p.x + p.w && pt.y >= p.y && pt.y <= p.y + p.h);
}

function onBoardDown(e) {
  if (e.button === Number(settings.panButton || 2)) {
    pState = { mode: 'pan', sx: e.clientX - cam.x, sy: e.clientY - cam.y };
    boardCanvas.setPointerCapture(e.pointerId);
    return;
  }
  const pt = screenToWorld(e.clientX, e.clientY);

  // Arrange pages mode: drag a PDF page box + its attached ink
  if (arrangeMode && layoutMode !== 'single') {
    const p = pageAt(pt);
    if (p) {
      const attached = objects.filter((o) => o.page === p.num).map((o) => [o, JSON.parse(JSON.stringify(o))]);
      pState = { mode: 'dragPage', p, sx: pt.x, sy: pt.y, ox: p.x, oy: p.y, attached };
      boardCanvas.setPointerCapture(e.pointerId);
      return;
    }
  }

  if (spaceHeld || e.button === 1 || tool === 'cursor') {
    // Tapping a mask in Hand mode toggles peek
    const hitM = tool === 'cursor' && hitTest(pt, (o) => o.type === 'mask' && activePageFilter(o));
    if (hitM) { hitM.lifted = !hitM.lifted; dirtyPages.add(hitM.page || curPage); renderBoard(); saveActiveInk(); return; }
    pState = { mode: 'pan', sx: e.clientX - cam.x, sy: e.clientY - cam.y };
    boardCanvas.setPointerCapture(e.pointerId);
    return;
  }

  if (tool === 'text') {
    if (textBox.style.display === 'block') { commitText(); return; }
    const hit = hitTest(pt, (o) => o.type === 'text' && activePageFilter(o));
    pState = { mode: 'textTap', sx: e.clientX, sy: e.clientY, hit };
    return;
  }

  if (tool === 'eraser') {
    pushUndo();
    const hit = hitTest(pt, activePageFilter, true);
    if (hit) { keepObjects((o) => o.id !== hit.id); dirtyPages.add(hit.page || curPage); renderBoard(); }
    pState = { mode: 'erase' };
    boardCanvas.setPointerCapture(e.pointerId);
    return;
  }

  if (tool === 'mask') {
    const hitM = hitTest(pt, (o) => o.type === 'mask' && activePageFilter(o));
    if (hitM) { hitM.lifted = !hitM.lifted; dirtyPages.add(hitM.page || curPage); renderBoard(); saveActiveInk(); return; }
    pushUndo();
    const m = { id: newId(), type: 'mask', x: pt.x, y: pt.y, w: 1, h: 1, lifted: false, page: assignPage({ x: pt.x, y: pt.y, w: 1, h: 1 }) };
    objects.push(m);
    pState = { mode: 'mask', obj: m };
    boardCanvas.setPointerCapture(e.pointerId);
    return;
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
    const hit = hitTest(pt, activePageFilter);
    selectedId = hit ? hit.id : null; multiSel = []; renderBoard();
    if (hit) {
      pushUndo(); pState = { mode: 'move', obj: hit, sx: pt.x, sy: pt.y, ox: hit.x, oy: hit.y, opts: hit.points ? hit.points.map((p) => ({ ...p })) : null };
    } else {
      pState = { mode: 'lasso', pts: [pt] };
    }
    boardCanvas.setPointerCapture(e.pointerId);
    return;
  }

  // Pen / Highlighter
  pushUndo();
  const pn = assignPage({ x: pt.x, y: pt.y, w: 1, h: 1 });
  const s = {
    id: newId(), type: 'stroke', page: pn, color: inkColor,
    width: tool === 'highlighter' ? inkWidth * 3.8 : inkWidth,
    alpha: tool === 'highlighter' ? 0.28 : 1,
    points: [pt],
  };
  objects.push(s);
  pState = { mode: 'stroke', obj: s, t: Date.now() };
  boardCanvas.setPointerCapture(e.pointerId);
  scheduleSnap();
}

function onBoardMove(e) {
  const pt = screenToWorld(e.clientX, e.clientY);
  if (!pState) return;
  if (pState.mode === 'textTap') {
    if (Math.hypot(e.clientX - pState.sx, e.clientY - pState.sy) > 10) pState = { mode: 'pan', sx: pState.sx - cam.x, sy: pState.sy - cam.y };
    return;
  }
  if (pState.mode === 'pan') { panTo(e.clientX - pState.sx, e.clientY - pState.sy); return; }
  if (pState.mode === 'dragPage') {
    const dx = pt.x - pState.sx, dy = pt.y - pState.sy;
    pState.p.x = pState.ox + dx; pState.p.y = pState.oy + dy;
    pState.attached.forEach(([o, orig]) => moveObjFrom(o, orig, dx, dy));
    renderBoard(); return;
  }
  if (pState.mode === 'erase') {
    const hit = hitTest(pt, activePageFilter, true);
    if (hit) { keepObjects((o) => o.id !== hit.id); dirtyPages.add(hit.page || curPage); renderBoard(); }
    return;
  }
  if (pState.mode === 'stroke' && !pState.snapped) {
    pState.obj.points.push(pt); pState.t = Date.now();
    clearTimeout(pState.timer); scheduleSnap(); renderBoard(); return;
  }
  if (pState.mode === 'mask') {
    pState.obj.w = pt.x - pState.obj.x; pState.obj.h = pt.y - pState.obj.y; renderBoard(); return;
  }
  if (pState.mode === 'lasso') {
    const last = pState.pts[pState.pts.length - 1];
    if (Math.hypot(pt.x - last.x, pt.y - last.y) > 3 / cam.z) { pState.pts.push(pt); renderBoard(); }
    return;
  }
  if (pState.mode === 'move') {
    const dx = pt.x - pState.sx, dy = pt.y - pState.sy;
    if (pState.obj.type === 'stroke') pState.obj.points = pState.opts.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    else { pState.obj.x = pState.ox + dx; pState.obj.y = pState.oy + dy; }
    pState.obj.page = assignPage(pState.obj);
    renderBoard(); return;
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
    const meta = getMeta(activeFileKey);
    meta.customPos[pState.p.num] = { x: pState.p.x, y: pState.p.y };
    saveMapState(); syncLayoutUI(); pState = null; renderBoard(); scheduleVisiblePdfRender(); return;
  }
  if (pState.mode === 'mask') {
    const m = pState.obj;
    if (Math.abs(m.w) < 15 || Math.abs(m.h) < 10) keepObjects((o) => o !== m);
    else dirtyPages.add(m.page || curPage);
  }
  if (pState.mode === 'lasso') {
    const poly = pState.pts; clearSel();
    if (poly.length >= 4) {
      const inPoly = (p) => {
        let inside = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const a = poly[i], b = poly[j];
          if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
        }
        return inside;
      };
      const got = objects.filter((o) => {
        if (!activePageFilter(o)) return false;
        if (o.points) return o.points.filter(inPoly).length > o.points.length * 0.5;
        const b = getBounds(o); return inPoly({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
      });
      if (got.length === 1) selectedId = got[0].id;
      else if (got.length > 1) multiSel = got.map((o) => o.id);
    }
    pState = null; renderBoard(); return;
  }
  if (pState.mode === 'stroke' && tool === 'pen' && !pState.snapped && tryScribbleErase(pState.obj)) {
    dirtyPages.add(pState.obj.page || curPage);
  } else if (pState.obj) {
    dirtyPages.add(pState.obj.page || curPage);
  }
  pState = null;
  closeUndo();
  renderBoard();
  await saveActiveInk();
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
      pState = null;
      const [a, b] = [...touchPts.values()];
      pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx0: (a.x + b.x) / 2, my0: (a.y + b.y) / 2, z0: cam.z, cx0: cam.x, cy0: cam.y };
      return;
    }
    if (touchPts.size > 2 || pinch) return;
    if (penSeen || settings.stylusOnly) { pState = { mode: 'pan', sx: e.clientX - cam.x, sy: e.clientY - cam.y }; return; }
  }
  onBoardDown(e);
});
boardCanvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' && touchPts.has(e.pointerId)) {
    touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (tapGesture && !tapGesture.moved) { const s = tapGesture.at.get(e.pointerId); if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 14) tapGesture.moved = true; }
    if (pinch && touchPts.size >= 2) {
      const [a, b] = [...touchPts.values()], d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      zoomAnchored(pinch.mx0, pinch.my0, (a.x + b.x) / 2, (a.y + b.y) / 2, pinch.z0 * d / pinch.d0, { x: pinch.cx0, y: pinch.cy0, z: pinch.z0 });
      return;
    }
  }
  if (pState && pState.mode === 'stroke' && e.getCoalescedEvents) {
    const list = e.getCoalescedEvents();
    for (let i = 0; i < list.length - 1; i++) pState.obj.points.push(screenToWorld(list[i].clientX, list[i].clientY));
  }
  onBoardMove(e);
});
const finishPtr = (e) => {
  if (e.pointerType === 'pen') lastPenUp = Date.now();
  if (e.pointerType === 'touch' && touchPts.has(e.pointerId)) {
    touchPts.delete(e.pointerId);
    if (touchPts.size === 0 && tapGesture && !tapGesture.moved && tapGesture.max >= 2 && Date.now() - tapGesture.start < 350) {
      setCamera(tapGesture.cam); tapGesture = null; pinch = null; pState = null;
      if (tapGesture && tapGesture.max === 3) redo(); else undo();
      return;
    }
    if (touchPts.size < 2) pinch = null;
  }
  onBoardUp();
};
boardCanvas.addEventListener('pointerup', finishPtr);
boardCanvas.addEventListener('pointercancel', finishPtr);

boardStage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  if (settings.wheelMode === 'alwaysZoom' || e.ctrlKey || e.metaKey) {
    zoomAt(e.clientX, e.clientY, Math.exp(-Math.max(-45, Math.min(45, dy)) * 0.0024));
  } else {
    panBy(-e.deltaX, -e.deltaY);
  }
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
  textBox.style.left = (cam.x + textTargetWorld.x * cam.z) + 'px';
  textBox.style.top = (cam.y + textTargetWorld.y * cam.z) + 'px';
  const r = textBox.getBoundingClientRect();
  symBar.style.left = Math.max(6, Math.min(r.left, window.innerWidth - 360)) + 'px';
  symBar.style.top = Math.max(6, r.top - 48) + 'px';
}
function openText(sx, sy, existing = null) {
  editingObj = existing;
  if (existing) { textTargetWorld = { x: existing.x, y: existing.y }; textFont = existing.fontSize || 19; textBox.value = existing.text || ''; }
  else { textFont = Math.round(19 / cam.z); const p = screenToWorld(sx, sy); textTargetWorld = { x: p.x, y: p.y - textFont * 0.7 }; textBox.value = ''; }
  textBox.style.display = 'block'; symBar.classList.add('show');
  layoutText(); renderBoard(); textBox.focus();
}
function commitText() {
  if (textBox.style.display !== 'block') return;
  const val = textBox.value.trim();
  const ed = editingObj;
  textBox.style.display = 'none'; symBar.classList.remove('show'); editingObj = null;
  if (ed) {
    pushUndo();
    if (!val) keepObjects((o) => o !== ed); else ed.text = val;
    dirtyPages.add(ed.page || curPage);
  } else if (val) {
    pushUndo();
    const pn = assignPage({ x: textTargetWorld.x, y: textTargetWorld.y, w: 40, h: 20 });
    objects.push({ id: newId(), type: 'text', page: pn, x: textTargetWorld.x, y: textTargetWorld.y, text: val, fontSize: textFont, color: inkColor });
    dirtyPages.add(pn);
  }
  closeUndo(); renderBoard(); saveActiveInk();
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
  commitText();
  tool = next;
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

$('undoBtn').onclick = undo;
$('redoBtn').onclick = redo;
$('zoomOutBtn').onclick = () => zoomAt(window.innerWidth / 2, window.innerHeight / 2, 0.86);
$('zoomInBtn').onclick = () => zoomAt(window.innerWidth / 2, window.innerHeight / 2, 1.16);
$('zoomResetBtn').onclick = fitCurrentView;

const grids = ['grid-dot', 'grid-square', 'grid-none'];
$('gridBtn').onclick = () => {
  const i = grids.findIndex((g) => boardStage.classList.contains(g));
  const nxt = grids[(i + 1) % grids.length];
  grids.forEach((g) => boardStage.classList.remove(g));
  if (nxt !== 'grid-none') boardStage.classList.add(nxt);
  settings.defaultGrid = nxt; saveSettings();
};

const toggleZen = () => document.body.classList.toggle('zen-active');
$('zenBtn').onclick = toggleZen;
$('exitZenBtn').onclick = toggleZen;

$('clearPageInkBtn').onclick = async () => {
  pushUndo();
  keepObjects((o) => (layoutMode === 'single' ? (o.page || 1) !== curPage : false));
  dirtyPages.add(curPage);
  closeUndo(); renderBoard(); await saveActiveInk();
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
  await saveActiveInk();
  deskView.classList.remove('show');
  mapScreen.style.display = '';
  renderMap();
};

window.addEventListener('keydown', (e) => {
  if (!deskView.classList.contains('show') || document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA') return;
  if (e.code === 'Space') { spaceHeld = true; boardStage.style.cursor = 'grab'; return; }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { e.preventDefault(); redo(); return; }
  if (e.code === 'Delete' || e.code === 'Backspace') { $('selDel').click(); return; }
  if (e.code === 'ArrowLeft' && layoutMode === 'single') goToPage(curPage - 1);
  if (e.code === 'ArrowRight' && layoutMode === 'single') goToPage(curPage + 1);
  const map = { KeyP: 'pen', KeyH: 'highlighter', KeyE: 'eraser', KeyV: 'select', Digit1: 'cursor', KeyM: 'mask', KeyT: 'text' };
  if (map[e.code]) setTool(map[e.code]);
  if (e.code === 'KeyZ' && !e.ctrlKey && !e.metaKey) toggleZen();
});
window.addEventListener('keyup', (e) => { if (e.code === 'Space') { spaceHeld = false; setTool(tool); } });

/* ==================== BOOT ==================== */
(async function boot() {
  renderPalette();
  setTool('pen');
  await initStorage();
  renderMap();
})();