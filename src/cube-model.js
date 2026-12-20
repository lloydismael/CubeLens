// Facelet model of the cube (Kociemba order: U R F D L B, 9 stickers each).
// Each facelet slot has a 3D position + outward normal; moves are derived
// geometrically so the 2D model, the 3D view and the solver always agree.
export const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];

function slot(f, r, c) {
  const a = c - 1, b = r - 1;
  switch (f) {
    case 'U': return [[a, 1, b], [0, 1, 0]];
    case 'D': return [[a, -1, -b], [0, -1, 0]];
    case 'F': return [[a, -b, 1], [0, 0, 1]];
    case 'B': return [[-a, -b, -1], [0, 0, -1]];
    case 'R': return [[1, -b, -a], [1, 0, 0]];
    case 'L': return [[-1, -b, a], [-1, 0, 0]];
  }
}
export const SLOTS = [];
FACES.forEach(f => { for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) SLOTS.push(slot(f, r, c)); });
const key = (p, n) => p.join(',') + '|' + n.join(',');
const slotIndex = new Map(SLOTS.map(([p, n], i) => [key(p, n), i]));

export const MOVE_AXIS = {
  U: { axis: 1, layer: 1, sign: -1 }, D: { axis: 1, layer: -1, sign: 1 },
  R: { axis: 0, layer: 1, sign: -1 }, L: { axis: 0, layer: -1, sign: 1 },
  F: { axis: 2, layer: 1, sign: -1 }, B: { axis: 2, layer: -1, sign: 1 },
};
export function rotateVec(v, axis, sign) {
  const [x, y, z] = v, s = sign;
  if (axis === 0) return [x, -s * z, s * y];
  if (axis === 1) return [s * z, y, -s * x];
  return [-s * y, s * x, z];
}
const PERM = {};
for (const f of FACES) {
  const { axis, layer, sign } = MOVE_AXIS[f];
  PERM[f] = SLOTS.map(([p, n], i) => {
    if (p[axis] !== layer) return i;
    return slotIndex.get(key(rotateVec(p, axis, sign), rotateVec(n, axis, sign)));
  });
}
export const SOLVED = FACES.map(f => f.repeat(9)).join('');

export function parseMoves(str) { return (str || '').trim().split(/\s+/).filter(Boolean); }
export function applyMove(state, move) {
  const f = move[0], times = move[1] === "'" ? 3 : move[1] === '2' ? 2 : 1;
  let s = state.split('');
  for (let t = 0; t < times; t++) {
    const out = new Array(54);
    PERM[f].forEach((dst, src) => { out[dst] = s[src]; });
    s = out;
  }
  return s.join('');
}
export function applyMoves(state, moves) {
  return (Array.isArray(moves) ? moves : parseMoves(moves)).reduce(applyMove, state);
}
export function invertMove(m) { return m[1] === "'" ? m[0] : m[1] === '2' ? m : m[0] + "'"; }
export function faceOf(state, f) { const i = FACES.indexOf(f) * 9; return state.slice(i, i + 9).split(''); }
export function randomScramble(n = 22) {
  const out = []; let last = '';
  while (out.length < n) {
    const f = FACES[Math.floor(Math.random() * 6)];
    if (f === last) continue;
    last = f; out.push(f + ['', "'", '2'][Math.floor(Math.random() * 3)]);
  }
  return out;
}

// ---------- Validation ----------
const U_ = 0, R_ = 9, F_ = 18, D_ = 27, L_ = 36, B_ = 45;
export const CF = [[U_+8,R_+0,F_+2],[U_+6,F_+0,L_+2],[U_+0,L_+0,B_+2],[U_+2,B_+0,R_+2],
                   [D_+2,F_+8,R_+6],[D_+0,L_+8,F_+6],[D_+6,B_+8,L_+6],[D_+8,R_+8,B_+6]];
export const EF = [[U_+5,R_+1],[U_+7,F_+1],[U_+3,L_+1],[U_+1,B_+1],[D_+5,R_+7],[D_+1,F_+7],
                   [D_+3,L_+7],[D_+7,B_+7],[F_+5,R_+3],[F_+3,L_+5],[B_+5,L_+3],[B_+3,R_+5]];
export const CC = [['U','R','F'],['U','F','L'],['U','L','B'],['U','B','R'],['D','F','R'],['D','L','F'],['D','B','L'],['D','R','B']];
export const EC = [['U','R'],['U','F'],['U','L'],['U','B'],['D','R'],['D','F'],['D','L'],['D','B'],['F','R'],['F','L'],['B','L'],['B','R']];
export function parity(p) { let s = 0; const seen = new Array(p.length).fill(false);
  for (let i = 0; i < p.length; i++) { if (seen[i]) continue; let j = i, len = 0; while (!seen[j]) { seen[j] = true; j = p[j]; len++; } s += len - 1; } return s % 2; }

// Returns { ok, errors[], bad[] } — `bad` lists facelet indices to highlight.
export function validate(state) {
  const errors = [], bad = new Set();
  if (!/^[URFDLB]{54}$/.test(state)) return { ok: false, errors: ['Incomplete cube'], bad: [] };
  for (const f of FACES) { const n = state.split(f).length - 1; if (n !== 9) errors.push(`${f} color appears ${n}×, needs 9`); }
  FACES.forEach((f, i) => { if (state[i * 9 + 4] !== f) errors.push('Centers are mixed up'); });
  const cp = [], co = [], ep = [], eo = [];
  for (let i = 0; i < 8; i++) {
    const col = CF[i].map(k => state[k]);
    const ori = col.findIndex(c => c === 'U' || c === 'D');
    const j = ori < 0 ? -1 : CC.findIndex(cc => cc[0] === col[ori] && cc[1] === col[(ori + 1) % 3] && cc[2] === col[(ori + 2) % 3]);
    if (j < 0) { CF[i].forEach(k => bad.add(k)); cp.push(-1); co.push(0); continue; }
    cp.push(j); co.push(ori);
  }
  for (let i = 0; i < 12; i++) {
    const a = state[EF[i][0]], b = state[EF[i][1]];
    let j = EC.findIndex(e => e[0] === a && e[1] === b), o = 0;
    if (j < 0) { j = EC.findIndex(e => e[0] === b && e[1] === a); o = 1; }
    if (j < 0) { EF[i].forEach(k => bad.add(k)); ep.push(-1); eo.push(0); continue; }
    ep.push(j); eo.push(o);
  }
  if (bad.size) { const n = countGroups(bad); errors.push(`${n} piece${n > 1 ? 's have' : ' has'} impossible colors (red outline)`); }
  const dupC = cp.map((j, i) => (j >= 0 && cp.indexOf(j) !== i) ? i : -1).filter(i => i >= 0);
  const dupE = ep.map((j, i) => (j >= 0 && ep.indexOf(j) !== i) ? i : -1).filter(i => i >= 0);
  dupC.forEach(i => { CF[i].forEach(k => bad.add(k)); CF[cp.indexOf(cp[i])].forEach(k => bad.add(k)); });
  dupE.forEach(i => { EF[i].forEach(k => bad.add(k)); EF[ep.indexOf(ep[i])].forEach(k => bad.add(k)); });
  if (dupC.length || dupE.length) errors.push('The same piece appears twice (red outline)');
  if (errors.length) return { ok: false, errors: [...new Set(errors)], bad: [...bad] };
  if (co.reduce((a, b) => a + b, 0) % 3) errors.push('A corner is twisted (or one corner sticker misread)');
  if (eo.reduce((a, b) => a + b, 0) % 2) errors.push('An edge is flipped (or one edge sticker misread)');
  if (parity(cp) !== parity(ep)) errors.push('Two pieces are swapped (or misread)');
  return { ok: !errors.length, errors, bad: [] };
}
function countGroups(set) {
  let n = 0;
  for (const c of CF) if (c.some(k => set.has(k))) n++;
  for (const e of EF) if (e.some(k => set.has(k)) && !CF.some(c => c.some(k => set.has(k) && e.includes(k)))) n++;
  return Math.max(1, n);
}
