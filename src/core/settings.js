/**
 * core/settings.js — what he has chosen, and where it is kept.
 *
 * Moved out of app.js unchanged (ARCHITECTURE.md section 6 step 6), with two
 * differences forced by it being a module:
 *
 *   - `settings` is replaced wholesale by Reset. An importer cannot assign to
 *     an imported binding, so the replacement happens in here, in
 *     resetSettings(), and everyone else sees the new value through the live
 *     binding.
 *   - saveSettings() used to call two functions that live elsewhere in app.js.
 *     A leaf module must not reach back up, so it tells whoever asked instead:
 *     onSettingsSaved(fn).
 *
 * Nothing touches storage on import. initSettings() does the read, and must be
 * called before anything looks at `settings`.
 */

const STORAGE_KEY = 'sat_wb_settings_v1';

export const DEFAULT_SETTINGS = {
  smartPass: true,
  panButton: 2, // 2 = right click, 1 = middle click
  wheelMode: 'ctrlZoom',
  zoomSpeed: 22, // 22 => 0.0022 smooth touchpad scaling
  stylusOnly: false,
  defaultTool: 'pen',
  defaultGrid: 'grid-dot',
  snapDelay: 400,
  laserFade: 1300,
  textSize: 19,
  colors: ['#2A1D16', '#D93A3A', '#1C9AA0', '#5A8F2E'],
  myColor: null,
  holdReact: true,
  tapUndo: true,
  scribbleErase: true,
  cursorStyle: 'arrow',
  timerSound: true,
  quick: ['🤯', '🔥', '👏', '😂', '🤔', '😭', '💀', '❤️'],
  stickers: [],
  stickerPacks: [],
  desmosAngles: 'deg',
  zenProj: true,
  pasteTarget: 'desmos',
  sbUrl: '',
  sbKey: '',
  keybinds: {
    cursor: 'Digit1',
    select: 'KeyV',
    pen: 'KeyP',
    highlighter: 'KeyH',
    laser: 'KeyL',
    eraser: 'KeyE',
    text: 'KeyT',
    zen: 'KeyZ',
    formulas: 'KeyF',
    desmos: 'KeyG',
    timer: 'KeyK',
    react: 'Tab',
  },
};

const fresh = () => JSON.parse(JSON.stringify(DEFAULT_SETTINGS));

/**
 * The defaults until initSettings() reads what he saved, so that importing this
 * module never touches storage and a reader before boot still gets a usable
 * object rather than undefined.
 */
export let settings = fresh();

/** @returns {Object} */
function readStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fresh();
    const p = JSON.parse(raw);
    return { ...DEFAULT_SETTINGS, ...p, keybinds: { ...DEFAULT_SETTINGS.keybinds, ...(p.keybinds || {}) } };
  } catch { return fresh(); }
}

/**
 * Read what he saved. Call once at boot, before anything reads `settings`.
 * @returns {Object}
 */
export function initSettings() {
  settings = readStored();
  return settings;
}

/** @type {Array<(s: Object) => void>} */
const savedListeners = [];

/**
 * Called after every save. This is how the key hints get repainted and the
 * profile gets synced without this module knowing either of them exists.
 * @param {(s: Object) => void} fn
 * @returns {() => void} stop listening
 */
export function onSettingsSaved(fn) {
  savedListeners.push(fn);
  return () => {
    const i = savedListeners.indexOf(fn);
    if (i >= 0) savedListeners.splice(i, 1);
  };
}

export function saveSettings() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch {}
  for (const fn of savedListeners) {
    try { fn(settings); } catch {}
  }
}

/**
 * Back to the defaults, keeping his colour: it is his identity in a room, not
 * a preference. Everything the Reset button does besides this — repainting the
 * palette, the grid, the quick reactions — stays with the button.
 * @returns {Object} the new settings
 */
export function resetSettings() {
  const myColor = settings.myColor;
  settings = fresh();
  settings.myColor = myColor;
  return settings;
}
