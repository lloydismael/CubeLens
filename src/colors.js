// Color science: RGB -> Lab, live hue guess, balanced assignment, helpers.
export const NOMINAL = { U: '#f4f6fa', R: '#e0233b', F: '#13b357', D: '#ffd500', L: '#ff7a00', B: '#1a5cff' };
export const FACE_COLOR_NAME = { U: 'White', R: 'Red', F: 'Green', D: 'Yellow', L: 'Orange', B: 'Blue' };
// Display palette (mutable): swaps red/orange for cubes with a mirrored color scheme.
export const PALETTE = { ...NOMINAL };
export const PALETTE_NAME = { ...FACE_COLOR_NAME };
export function setMirroredScheme(on) {
  Object.assign(PALETTE, NOMINAL, on ? { R: NOMINAL.L, L: NOMINAL.R } : {});
  Object.assign(PALETTE_NAME, FACE_COLOR_NAME, on ? { R: 'Orange', L: 'Red' } : {});
}

export function rgbToLab([r, g, b]) {
  const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  let y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  let z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
// Lightness is down-weighted: shadows/glare/exposure change L far more than hue.
export function labDist(a, b) { return Math.hypot(0.45 * (a[0] - b[0]), a[1] - b[1], a[2] - b[2]); }

export function rgbToHsv([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  return [h, mx ? d / mx : 0, mx / 255];
}
export function guessName(rgb) {
  const [h, s, v] = rgbToHsv(rgb);
  if (s < 0.28 && v > 0.35) return 'white';
  if (h < 12 || h >= 330) return 'red';
  if (h < 42) return 'orange';
  if (h < 75) return 'yellow';
  if (h < 170) return 'green';
  if (h < 265) return 'blue';
  return 'red';
}

// Hungarian algorithm (min-cost square assignment). cost: n x n
export function hungarian(cost) {
  const n = cost.length, INF = 1e18;
  const u = new Array(n + 1).fill(0), v = new Array(n + 1).fill(0), p = new Array(n + 1).fill(0), way = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0; const minv = new Array(n + 1).fill(INF), used = new Array(n + 1).fill(false);
    do {
      used[j0] = true; const i0 = p[j0]; let delta = INF, j1 = 0;
      for (let j = 1; j <= n; j++) if (!used[j]) {
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const res = new Array(n);
  for (let j = 1; j <= n; j++) res[p[j] - 1] = j - 1;
  return res;
}

// First-pass labelling: 54 stickers -> 6 colors, exactly 9 each, anchored on centers.
export function classifyCube(samples) {
  const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
  const labs = samples.map(rgbToLab);
  let cents = FACES.map((_, k) => labs[k * 9 + 4]);
  let assign = null;
  for (let iter = 0; iter < 3; iter++) {
    const cost = [];
    for (let i = 0; i < 54; i++) {
      const row = [];
      for (let slot = 0; slot < 54; slot++) {
        const k = Math.floor(slot / 9);
        if (i % 9 === 4) row.push(Math.floor(i / 9) === k ? 0 : 1e9);
        else row.push(labDist(labs[i], cents[k]));
      }
      cost.push(row);
    }
    assign = hungarian(cost).map(s => Math.floor(s / 9));
    cents = FACES.map((_, k) => {
      const m = labs.filter((_, i) => assign[i] === k);
      return [0, 1, 2].map(c => m.reduce((a, l) => a + l[c], 0) / m.length);
    });
  }
  const centroids = {}; FACES.forEach((f, k) => centroids[f] = cents[k]);
  return { state: assign.map(k => FACES[k]).join(''), centroids };
}

// Classify one live face (move check) with lighting compensation: the center
// sticker's known color tells us how this frame's light differs from the scan.
export function classifyFace(rgbs, centroids, centerFace) {
  const labs = rgbs.map(rgbToLab), ref = centroids[centerFace], c = labs[4];
  const g = Math.max(0.6, Math.min(1.6, ref[0] / Math.max(5, c[0])));
  const da = Math.max(-25, Math.min(25, c[1] - ref[1])), db = Math.max(-25, Math.min(25, c[2] - ref[2]));
  return labs.map(l => {
    const x = [l[0] * g, l[1] - da, l[2] - db];
    let best = null, bd = Infinity;
    for (const f in centroids) { const d = labDist(x, centroids[f]); if (d < bd) { bd = d; best = f; } }
    return best;
  });
}

// Is the measured center clearly a DIFFERENT color than expected?
// Deliberately lenient: only obvious conflicts block auto-capture.
const HUE_CENTER = { red: 355, orange: 22, yellow: 52, green: 135, blue: 220 };
export function centerConflict(rgb, expected) {
  const [h, s, v] = rgbToHsv(rgb);
  const chromatic = s > 0.42 && v > 0.22;
  const hd = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
  if (expected === 'white') return chromatic && ((s > 0.55 && h > 80 && h < 320) || (s > 0.62 && (h < 40 || h > 320)));
  if (s < 0.25 && v > 0.25) return expected !== 'yellow';
  if (!chromatic) return false;
  return hd(h, HUE_CENTER[expected]) > 58;
}

// Mean color difference between two 3x3 faces, best over the 4 rotations.
const R1 = [6, 3, 0, 7, 4, 1, 8, 5, 2];
export function faceDistance(a, b) {
  const la = a.map(rgbToLab), lb = b.map(rgbToLab);
  let idx = [0, 1, 2, 3, 4, 5, 6, 7, 8], best = Infinity;
  for (let r = 0; r < 4; r++) {
    let d = 0; for (let i = 0; i < 9; i++) d += labDist(la[i], lb[idx[i]]);
    best = Math.min(best, d / 9); idx = R1.map(i => idx[i]);
  }
  return best;
}
