/**
 * desk/camera.js — where he is looking, and nothing else.
 *
 * The camera is three numbers: `x`, `y` (where the world's origin sits on
 * screen) and `z` (the zoom). Everything that moves the view — right-drag pan,
 * the pan tool, the wheel, pinch, the zoom buttons, Ctrl+0, a two-finger tap,
 * following a friend — goes through one of the functions here, and every one
 * of them tells the listeners afterwards.
 *
 * What it does NOT do, and must not learn to:
 *
 *   - repaint. `renderBoard` is the renderer's job.
 *   - move the celebration layer (`repositionFx`) — that is `ui/reactions`.
 *   - tell the room where he is looking (`sendCam`, Follow) — that is
 *     `features/room`, which is lazy and must stay that way.
 *
 * All three happen when the camera moves, so all three subscribe with
 * `onCameraChange`. A module that wants to know when the view moved listens;
 * the camera never reaches up to call it. That is what keeps `desk/` from
 * pulling the room and the reactions in behind it.
 *
 * Moved out of app.js at section 6 step 8. `cam` is a `const` that is never
 * replaced, for the same reason the board's `objects` is: four places used to
 * reassign it, so nothing could hold it.
 */

/** The zoom a gesture may reach. Following a friend may go outside it. */
export const MIN_Z = 0.35;
export const MAX_Z = 3;

/**
 * Where he is looking. Mutated in place; never reassigned.
 * @type {{ x: number, y: number, z: number }}
 */
export const cam = { x: 0, y: 0, z: 1 };

/** @type {Set<() => void>} */
const listeners = new Set();

/**
 * Hear about every camera move.
 * @param {() => void} fn
 * @returns {() => void} stop listening
 */
export function onCameraChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Tell the listeners the view moved. Call it after changing `cam` by hand. */
export function cameraChanged() {
  listeners.forEach((fn) => fn());
}

/** @param {number} z @returns {number} z, inside the gesture limits. */
export function clampZoom(z) {
  return Math.min(MAX_Z, Math.max(MIN_Z, z));
}

/**
 * The view he starts with, and the one Ctrl+0 and the zoom label go back to:
 * the world's origin a little up and left of the middle, at 1:1.
 * @param {number} [w] @param {number} [h]
 * @returns {{ x: number, y: number, z: number }}
 */
export function home(w = window.innerWidth, h = window.innerHeight) {
  return { x: w * 0.48, y: h * 0.48, z: 1 };
}

/**
 * Put the camera exactly here. No clamping: a follower matching a friend's
 * view is allowed outside the gesture limits, which is what the site does.
 * @param {{ x: number, y: number, z: number }} next
 */
export function setCamera(next) {
  if (!next) return;
  if (Number.isFinite(next.x)) cam.x = next.x;
  if (Number.isFinite(next.y)) cam.y = next.y;
  if (Number.isFinite(next.z)) cam.z = next.z;
  cameraChanged();
}

/** Back to the starting view. */
export function resetCamera(w, h) {
  setCamera(home(w, h));
}

/** @param {number} dx @param {number} dy */
export function panBy(dx, dy) {
  setCamera({ x: cam.x + dx, y: cam.y + dy, z: cam.z });
}

/** @param {number} x @param {number} y */
export function panTo(x, y) {
  setCamera({ x, y, z: cam.z });
}

/**
 * Zoom so that the world point which was at (fromX, fromY) on screen under
 * the camera `from` ends up at (toX, toY) on screen at zoom `z`.
 *
 * Both gestures are this one: the wheel and the buttons keep the point under
 * the cursor still (from and to are the same point, from is the live camera),
 * and pinch moves the point that was under the two fingers when they landed
 * to where they are now (from is the camera as it was when they landed).
 *
 * @param {number} fromX @param {number} fromY
 * @param {number} toX @param {number} toY
 * @param {number} z
 * @param {{ x: number, y: number, z: number }} [from]
 */
export function zoomAnchored(fromX, fromY, toX, toY, z, from = cam) {
  const nz = clampZoom(z);
  const wx = (fromX - from.x) / from.z;
  const wy = (fromY - from.y) / from.z;
  setCamera({ x: toX - wx * nz, y: toY - wy * nz, z: nz });
}

/**
 * Zoom by a factor, keeping the point under (sx, sy) where it is.
 * @param {number} sx @param {number} sy @param {number} factor
 */
export function zoomAt(sx, sy, factor) {
  zoomAnchored(sx, sy, sx, sy, cam.z * factor);
}

/**
 * @param {number} sx @param {number} sy
 * @returns {{ x: number, y: number }} the world point under that screen point.
 */
export function screenToWorld(sx, sy) {
  return { x: (sx - cam.x) / cam.z, y: (sy - cam.y) / cam.z };
}

/**
 * @param {number} x @param {number} y
 * @returns {[number, number]} where that world point is on screen.
 */
export function worldToScreen(x, y) {
  return [cam.x + x * cam.z, cam.y + y * cam.z];
}
