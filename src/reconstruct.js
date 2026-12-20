// Structure-aware color reconstruction — runs entirely on the device.
// Finds the *physically valid* cube that best matches the 54 measured colors:
//   • each of the 8 corners / 12 edges is used exactly once (Hungarian assignment)
//   • corner twist, edge flip and permutation parity rules are enforced
//   • each face may have been scanned rotated (0/90/180/270°) — all combos tried
//   • a mirrored color scheme (red/orange swapped) is detected
//   • NEW: per-face lighting correction. Phones (iPhone and Android alike) re-adjust
//     white balance and exposure for every face, so the same red can look
//     different on two faces. We estimate each face's color cast + brightness
//     from the solved structure and remove it, then solve again.
import { FACES, CF, EF, CC, EC, parity } from './cube-model.js';
import { rgbToLab, hungarian } from './colors.js';

const FI = Object.fromEntries(FACES.map((f, i) => [f, i]));
const CCi = CC.map(c => c.map(f => FI[f]));
const ECi = EC.map(e => e.map(f => FI[f]));
const ROT1 = [6, 3, 0, 7, 4, 1, 8, 5, 2];
const ROTS = [[0, 1, 2, 3, 4, 5, 6, 7, 8]];
for (let k = 1; k < 4; k++) ROTS.push(ROT1.map(i => ROTS[k - 1][i]));
const CAP = 70, ROT_PENALTY = 8;

const correctLab = (l, c) => [l[0] * c.g, l[1] - c.da, l[2] - c.db];
// Lightness counts less than hue/chroma: exposure differs a lot between phones and faces.
const L_W = 0.45;
const dist = (l, c) => Math.hypot(L_W * (l[0] - c[0]), l[1] - c[1], l[2] - c[2]);
function costMatrix(labs, centroids) {
  return labs.map(l => FACES.map(f => Math.min(CAP, dist(l, centroids[f]))));
}

function fit(cost) {
  const c3 = [], cmat = [], cbo = [];
  for (let p = 0; p < 8; p++) { c3.push([]); cmat.push([]); cbo.push([]);
    for (let j = 0; j < 8; j++) { const os = [0, 1, 2].map(o => cost[CF[p][o]][CCi[j][0]] + cost[CF[p][(o + 1) % 3]][CCi[j][1]] + cost[CF[p][(o + 2) % 3]][CCi[j][2]]);
      c3[p].push(os); const m = Math.min(...os); cmat[p].push(m); cbo[p].push(os.indexOf(m)); } }
  const e2 = [], emat = [], ebo = [];
  for (let p = 0; p < 12; p++) { e2.push([]); emat.push([]); ebo.push([]);
    for (let j = 0; j < 12; j++) { const os = [0, 1].map(o => cost[EF[p][o]][ECi[j][0]] + cost[EF[p][(o + 1) % 2]][ECi[j][1]]);
      e2[p].push(os); const m = Math.min(...os); emat[p].push(m); ebo[p].push(os.indexOf(m)); } }
  const cp = hungarian(cmat), ep = hungarian(emat);
  let co = cp.map((j, p) => cbo[p][j]), eo = ep.map((j, p) => ebo[p][j]);
  if (parity(cp) !== parity(ep)) {
    let best = { d: Infinity };
    for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) {
      const d = cmat[a][cp[b]] + cmat[b][cp[a]] - cmat[a][cp[a]] - cmat[b][cp[b]]; if (d < best.d) best = { d, t: 'c', a, b }; }
    for (let a = 0; a < 12; a++) for (let b = a + 1; b < 12; b++) {
      const d = emat[a][ep[b]] + emat[b][ep[a]] - emat[a][ep[a]] - emat[b][ep[b]]; if (d < best.d) best = { d, t: 'e', a, b }; }
    const P = best.t === 'c' ? cp : ep;
    [P[best.a], P[best.b]] = [P[best.b], P[best.a]];
    co = cp.map((j, p) => cbo[p][j]); eo = ep.map((j, p) => ebo[p][j]);
  }
  const tw = co.reduce((a, b) => a + b, 0) % 3;
  if (tw) {
    const need = (3 - tw) % 3; let best = { d: Infinity };
    const inc = (p, k) => c3[p][cp[p]][(co[p] + k) % 3] - c3[p][cp[p]][co[p]];
    for (let p = 0; p < 8; p++) { const d = inc(p, need); if (d < best.d) best = { d, ch: [[p, need]] }; }
    const half = need === 1 ? 2 : 1;
    for (let p = 0; p < 8; p++) for (let q = p + 1; q < 8; q++) { const d = inc(p, half) + inc(q, half); if (d < best.d) best = { d, ch: [[p, half], [q, half]] }; }
    best.ch.forEach(([p, k]) => { co[p] = (co[p] + k) % 3; });
  }
  if (eo.reduce((a, b) => a + b, 0) % 2) {
    let bp = 0, bd = Infinity;
    for (let p = 0; p < 12; p++) { const d = e2[p][ep[p]][1 - eo[p]] - e2[p][ep[p]][eo[p]]; if (d < bd) { bd = d; bp = p; } }
    eo[bp] = 1 - eo[bp];
  }
  const st = new Array(54);
  FACES.forEach((f, i) => { st[i * 9 + 4] = f; });
  let total = 0;
  for (let p = 0; p < 8; p++) for (let n = 0; n < 3; n++) { const k = CF[p][(co[p] + n) % 3]; st[k] = CC[cp[p]][n]; total += cost[k][CCi[cp[p]][n]]; }
  for (let p = 0; p < 12; p++) for (let n = 0; n < 2; n++) { const k = EF[p][(eo[p] + n) % 2]; st[k] = EC[ep[p]][n]; total += cost[k][ECi[ep[p]][n]]; }
  return { state: st.join(''), total };
}
function quick(cost) {
  const cmat = [], emat = [];
  for (let p = 0; p < 8; p++) { cmat.push([]); for (let j = 0; j < 8; j++) { let m = Infinity;
    for (let o = 0; o < 3; o++) m = Math.min(m, cost[CF[p][o]][CCi[j][0]] + cost[CF[p][(o + 1) % 3]][CCi[j][1]] + cost[CF[p][(o + 2) % 3]][CCi[j][2]]); cmat[p].push(m); } }
  for (let p = 0; p < 12; p++) { emat.push([]); for (let j = 0; j < 12; j++) emat[p].push(Math.min(
    cost[EF[p][0]][ECi[j][0]] + cost[EF[p][1]][ECi[j][1]], cost[EF[p][1]][ECi[j][0]] + cost[EF[p][0]][ECi[j][1]])); }
  const a = hungarian(cmat), b = hungarian(emat);
  return a.reduce((s, j, p) => s + cmat[p][j], 0) + b.reduce((s, j, p) => s + emat[p][j], 0);
}
function sourceIndex(rot, mirror) {
  return Array.from({ length: 54 }, (_, i) => {
    let f = Math.floor(i / 9); const j = i % 9;
    if (mirror && (f === 1 || f === 4)) f = f === 1 ? 4 : 1;
    return f * 9 + ROTS[rot[f]][j];
  });
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * samples: 54 RGB values in U R F D L B scan-slot order (one block of 9 per captured face).
 * centroids: {U..B: lab} from classifyCube.  locks: {slotIndex: faceLetter} (manual edits).
 * opts.perFace (default true): estimate & remove each face's lighting cast.
 */
export function reconstruct(samples, centroids, { locks = {}, raw = null, perFace = true } = {}) {
  const rawLabs = samples.map(rgbToLab);
  const corr = FACES.map(() => ({ g: 1, da: 0, db: 0 }));       // per captured face
  const labsNow = () => rawLabs.map((l, s) => correctLab(l, corr[Math.floor(s / 9)]));

  const evalCombo = (base, rot, mirror) => {
    const src = sourceIndex(rot, mirror);
    const cost = src.map((s, i) => (i % 9 === 4 ? FACES.map((_, f) => (f === Math.floor(i / 9) ? 0 : 1e6)) : base[s]));
    for (const k in locks) { const f = FI[locks[k]]; cost[k] = FACES.map((_, g) => (g === f ? 0 : 400)); }
    const pen = rot.filter(r => r).length * ROT_PENALTY + (mirror ? 25 : 0);
    return { rot, mirror, src, cost, pen, q: quick(cost) + pen };
  };
  const pick = (scored) => {
    let best = null;
    for (const c of scored.slice(0, 6)) { const r = fit(c.cost); const total = r.total + c.pen;
      if (!best || total < best.total) best = { ...c, state: r.state, total }; }
    return best;
  };
  const centroidsFrom = (res, labs) => {
    const acc = {}; FACES.forEach(f => { acc[f] = [0, 0, 0, 0]; });
    res.src.forEach((s, i) => { const f = res.state[i], l = labs[s]; acc[f][0] += l[0]; acc[f][1] += l[1]; acc[f][2] += l[2]; acc[f][3]++; });
    return Object.fromEntries(FACES.map(f => [f, acc[f].slice(0, 3).map(v => v / acc[f][3])]));
  };

  // every face rotation (4^6) in the normal scheme, plus the mirrored scheme
  const fullSearch = (base) => {
    const scored = [];
    for (let n = 0; n < 4096; n++) scored.push(evalCombo(base, [0, 1, 2, 3, 4, 5].map(k => (n >> (2 * k)) & 3), false));
    scored.sort((a, b) => a.q - b.q);
    const mirRots = [[0, 0, 0, 0, 0, 0]];
    for (let f = 0; f < 6; f++) for (let r = 1; r < 4; r++) { const x = [0, 0, 0, 0, 0, 0]; x[f] = r; mirRots.push(x); }
    scored.slice(0, 24).forEach(c => mirRots.push(c.rot));
    mirRots.map(rot => evalCombo(base, rot, true)).forEach(c => scored.push(c));
    return scored.sort((a, b) => a.q - b.q);
  };
  let cent = centroids;
  let base = costMatrix(labsNow(), cent);
  const scored = fullSearch(base);
  let result = pick(scored);
  const top = scored.slice(0, 16).map(c => ({ rot: c.rot, mirror: c.mirror }));

  // Passes 2–4: re-estimate colors (and each face's lighting) from the valid cube, re-solve
  for (let iter = 0; iter < (perFace ? 4 : 1); iter++) {
    let labs = labsNow();
    cent = centroidsFrom(result, labs);
    if (perFace) {
      // residual of every sticker vs. the color it was assigned → per-face cast
      const res = FACES.map(() => ({ L: [], a: [], b: [] }));
      result.src.forEach((s, i) => {
        const k = Math.floor(s / 9), l = labs[s], c = cent[result.state[i]];
        res[k].L.push(c[0] / Math.max(5, l[0])); res[k].a.push(l[1] - c[1]); res[k].b.push(l[2] - c[2]);
      });
      res.forEach((r, k) => {
        corr[k].g = clamp(corr[k].g * clamp(median(r.L), 0.8, 1.25), 0.55, 1.8);
        corr[k].da = clamp(corr[k].da + 0.8 * median(r.a), -30, 30);
        corr[k].db = clamp(corr[k].db + 0.8 * median(r.b), -30, 30);
      });
      labs = labsNow();
      cent = centroidsFrom(result, labs);
    }
    base = costMatrix(labs, cent);
    // last pass: full orientation search again with corrected colors
    const pool = iter === (perFace ? 4 : 1) - 1 && perFace ? fullSearch(base) : top.map(c => evalCombo(base, c.rot, c.mirror)).sort((a, b) => a.q - b.q);
    result = pick(pool);
  }
  const labs = labsNow();
  cent = centroidsFrom(result, labs);
  base = costMatrix(labs, cent);
  const residual = result.src.map((s, i) => base[s][FI[result.state[i]]] - Math.min(...base[s]));
  const changed = result.src.map((s, i) => i % 9 !== 4 && (raw ? raw[s] !== result.state[i] : residual[i] > 0.5));
  const dist = result.src.map((s, i) => (i % 9 === 4 ? 0 : base[s][FI[result.state[i]]]));
  const lightShift = Math.max(...corr.map(c => Math.hypot(c.da, c.db) + Math.abs(c.g - 1) * 40));
  return { state: result.state, src: result.src, rot: result.rot, mirror: result.mirror, changed, residual, dist,
           centroids: cent, cost: result.total, corr, lightShift };
}
