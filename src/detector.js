// Automatic cube-face detector — pure JS, runs fully on the device
// (in a Web Worker when available). No external libraries, no network.
//
// Pipeline: noise-adaptive blur -> color gradient -> adaptive multi-threshold
// flat-region masks -> connected components -> square-ish sticker candidates
// -> best 3x3 lattice -> robust color sampling (median of a ring, glare-free).

function boxPass(src, dst, tmp, W, H) {
  for (let y = 0; y < H; y++) { const o = y * W;
    for (let x = 0; x < W; x++) { const a = x > 0 ? src[o + x - 1] : src[o + x], c = x < W - 1 ? src[o + x + 1] : src[o + x]; tmp[o + x] = (a + src[o + x] + c) / 3; } }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, a = y > 0 ? tmp[i - W] : tmp[i], c = y < H - 1 ? tmp[i + W] : tmp[i]; dst[i] = (a + tmp[i] + c) / 3; }
}
function blur(rgba, W, H, passes) {
  const N = W * H, ch = [new Float32Array(N), new Float32Array(N), new Float32Array(N)], tmp = new Float32Array(N);
  for (let i = 0; i < N; i++) { ch[0][i] = rgba[i * 4]; ch[1][i] = rgba[i * 4 + 1]; ch[2][i] = rgba[i * 4 + 2]; }
  for (let p = 0; p < passes; p++) for (const c of ch) boxPass(c, c, tmp, W, H);
  return { r: ch[0], g: ch[1], b: ch[2] };
}
function noiseLevel(rgba, W, H) {
  const hist = new Uint32Array(256); let n = 0;
  for (let y = 1; y < H; y += 2) for (let x = 1; x < W; x += 2) {
    const k = (y * W + x) * 4, k2 = k - 4;
    hist[Math.min(255, Math.abs(rgba[k + 1] - rgba[k2 + 1]))]++; n++;
  }
  let acc = 0; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n / 2) return v; }
  return 0;
}
function findCandidates(G, V, W, H, T, vMin) {
  const N = W * H;
  const m = new Uint8Array(N);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (G[i] < T && V[i] > vMin && G[i - 1] < T && G[i + 1] < T && G[i - W] < T && G[i + W] < T) m[i] = 1;
  }
  const label = new Int32Array(N), stack = new Int32Array(N);
  const minA = N * 0.0010, maxA = N * 0.07;
  const cands = [];
  let lab = 0;
  for (let s = 0; s < N; s++) {
    if (!m[s] || label[s]) continue;
    lab++; let sp = 0; stack[sp++] = s; label[s] = lab;
    let A = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    while (sp) {
      const i = stack[--sp], x = i % W, y = (i - x) / W;
      A++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
      if (m[i - 1] && !label[i - 1]) { label[i - 1] = lab; stack[sp++] = i - 1; }
      if (m[i + 1] && !label[i + 1]) { label[i + 1] = lab; stack[sp++] = i + 1; }
      if (m[i - W] && !label[i - W]) { label[i - W] = lab; stack[sp++] = i - W; }
      if (m[i + W] && !label[i + W]) { label[i + W] = lab; stack[sp++] = i + W; }
    }
    if (A < minA || A > maxA) continue;
    const mx = sx / A, my = sy / A;
    const cxx = sxx / A - mx * mx, cyy = syy / A - my * my, cxy = sxy / A - mx * my;
    const tr = cxx + cyy, det = cxx * cyy - cxy * cxy;
    const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
    if (l2 <= 0 || l1 / l2 > 2.8) continue;
    const fill = A / (12 * Math.sqrt(det));
    if (fill < 0.7 || fill > 1.32) continue;
    cands.push({ x: mx, y: my, a: A, s: Math.sqrt(A) + 2 });
  }
  if (cands.length > 80) cands.sort((p, q) => q.a - p.a).length = 80;
  return cands;
}
function findLattice(cands) {
  let best = null;
  const near = (px, py, tol, refA) => {
    let bi = -1, bd = tol * tol;
    for (let k = 0; k < cands.length; k++) {
      const c = cands[k]; const ra = c.a / refA; if (ra < 0.4 || ra > 2.5) continue;
      const d = (c.x - px) ** 2 + (c.y - py) ** 2; if (d < bd) { bd = d; bi = k; }
    }
    return bi;
  };
  for (const c of cands) {
    const nb = cands.filter(o => o !== c && o.a / c.a > 0.45 && o.a / c.a < 2.2 &&
      Math.hypot(o.x - c.x, o.y - c.y) > 0.8 * c.s && Math.hypot(o.x - c.x, o.y - c.y) < 2.0 * c.s);
    for (let i = 0; i < nb.length; i++) for (let j = i + 1; j < nb.length; j++) {
      const ax = nb[i].x - c.x, ay = nb[i].y - c.y, bx = nb[j].x - c.x, by = nb[j].y - c.y;
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      if (Math.abs(ax * bx + ay * by) / (la * lb) > 0.42 || la / lb > 1.6 || lb / la > 1.6) continue;
      const tol = 0.34 * Math.min(la, lb);
      for (let i0 = 0; i0 < 2; i0++) for (let j0 = 0; j0 < 2; j0++) {
        const pts = []; let hits = 0, err = 0;
        for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) {
          const px = c.x + (p - i0) * ax + (q - j0) * bx, py = c.y + (p - i0) * ay + (q - j0) * by;
          const k = near(px, py, tol, c.a);
          if (k >= 0) { hits++; err += Math.hypot(cands[k].x - px, cands[k].y - py); }
          pts.push({ p, q, px, py, k });
        }
        const score = hits - err / (tol * 9);
        const okHits = hits >= 7 || (hits === 6 && err / hits < tol * 0.25 &&
          new Set(pts.filter(t => t.k >= 0).map(t => t.p)).size === 3 && new Set(pts.filter(t => t.k >= 0).map(t => t.q)).size === 3);
        if (okHits && (!best || score > best.score)) best = { score, hits, pts, ax, ay, bx, by, la, lb };
      }
    }
  }
  return best;
}
// Median color of a ring inside the sticker: skips center logos, edges and glare.
// Also reports how uniform the ring is (spread) and how much glare was rejected.
function sampleRing(rgba, W, H, px, py, unit) {
  const r0 = unit * 0.24, r1 = unit * 0.37;
  const R = [], Gc = [], B = [], all = [];
  let glare = 0;
  const x0 = Math.max(0, Math.floor(px - r1)), x1 = Math.min(W - 1, Math.ceil(px + r1));
  const y0 = Math.max(0, Math.floor(py - r1)), y1 = Math.min(H - 1, Math.ceil(py + r1));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const d = Math.hypot(x - px, y - py); if (d > r1) continue;
    const k = (y * W + x) * 4, rr = rgba[k], gg = rgba[k + 1], bb = rgba[k + 2];
    all.push([rr, gg, bb]);
    if (d < r0) continue;
    if (rr > 248 && gg > 248 && bb > 248) { glare++; continue; }
    R.push(rr); Gc.push(gg); B.push(bb);
  }
  if (R.length < 4) all.forEach(([a, b2, c]) => { R.push(a); Gc.push(b2); B.push(c); });
  const med = (a) => { if (!a.length) return 0; a.sort((p, q) => p - q); return a[a.length >> 1]; };
  const iqr = (a) => (a.length ? a[Math.floor(a.length * 0.75)] - a[Math.floor(a.length * 0.25)] : 0);
  const rgb = [med(R), med(Gc), med(B)];
  return { rgb, spread: (iqr(R) + iqr(Gc) + iqr(B)) / 3, glare: glare / Math.max(1, all.length) };
}

export function detectFace(rgba, W, H, opts = {}) {
  const N = W * H;
  const camNoise = noiseLevel(rgba, W, H);
  const passes = opts.passes ?? (camNoise <= 3 ? 1 : camNoise <= 7 ? 2 : camNoise <= 12 ? 3 : 4);
  const { r, g, b } = blur(rgba, W, H, passes);
  const G = new Float32Array(N), V = new Float32Array(N);
  let lumSum = 0;
  const hist = new Uint32Array(256);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    const gr = Math.abs(r[i + 1] - r[i - 1]) + Math.abs(r[i + W] - r[i - W]);
    const gg = Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + W] - g[i - W]);
    const gb = Math.abs(b[i + 1] - b[i - 1]) + Math.abs(b[i + W] - b[i - W]);
    const gm = Math.max(gr, gg, gb);
    G[i] = gm; hist[Math.min(255, gm | 0)]++;
    const v = Math.max(r[i], g[i], b[i]); V[i] = v; lumSum += v;
  }
  const brightness = lumSum / ((W - 2) * (H - 2)) / 255;
  let acc = 0, med = 0; const half = ((W - 2) * (H - 2)) / 2;
  for (let k = 0; k < 256; k++) { acc += hist[k]; if (acc >= half) { med = k; break; } }
  const vMin = Math.max(18, Math.min(45, brightness * 255 * 0.35));
  const Ts = opts.edge ? [opts.edge] : [...new Set([Math.max(14, med * 2.5), Math.max(22, med * 4), Math.max(34, med * 6)].map(Math.round))];

  let best = null, bestCands = [];
  for (const T of Ts) {
    const cands = findCandidates(G, V, W, H, T, vMin);
    if (cands.length < 5) { if (cands.length > bestCands.length && !best) bestCands = cands; continue; }
    const lat = findLattice(cands);
    if (lat && (!best || lat.score > best.lat.score)) { best = { lat, cands }; bestCands = cands; }
    if (best && best.lat.hits === 9 && best.lat.score > 8.4) break;
  }
  const out = { found: false, brightness, noise: camNoise, passes, debug: bestCands.map(c => [c.x, c.y, c.s]) };
  if (!best) return out;
  const { lat, cands } = best;

  const vecs = [{ v: [lat.ax, lat.ay], axis: 'p', dir: 1 }, { v: [-lat.ax, -lat.ay], axis: 'p', dir: -1 },
                { v: [lat.bx, lat.by], axis: 'q', dir: 1 }, { v: [-lat.bx, -lat.by], axis: 'q', dir: -1 }];
  const colV = vecs.reduce((a, c) => (c.v[0] > a.v[0] ? c : a));
  const rowV = vecs.filter(o => o.axis !== colV.axis).reduce((a, c) => (c.v[1] > a.v[1] ? c : a));
  const unit = Math.min(lat.la, lat.lb);
  const stickers = new Array(9);
  for (const pt of lat.pts) {
    const colIdx = colV.axis === 'p' ? (colV.dir > 0 ? pt.p : 2 - pt.p) : (colV.dir > 0 ? pt.q : 2 - pt.q);
    const rowIdx = rowV.axis === 'p' ? (rowV.dir > 0 ? pt.p : 2 - pt.p) : (rowV.dir > 0 ? pt.q : 2 - pt.q);
    const c = pt.k >= 0 ? cands[pt.k] : null;
    const x = c ? c.x : pt.px, y = c ? c.y : pt.py;
    const sm = sampleRing(rgba, W, H, x, y, unit);
    stickers[rowIdx * 3 + colIdx] = { x, y, detected: !!c, rgb: sm.rgb, spread: sm.spread, glare: sm.glare };
  }
  const cx = stickers[4].x, cy = stickers[4].y;
  const cvx = colV.v[0], cvy = colV.v[1], rvx = rowV.v[0], rvy = rowV.v[1];
  const corners = [[-1.5, -1.5], [1.5, -1.5], [1.5, 1.5], [-1.5, 1.5]].map(([u, v]) => [cx + u * cvx + v * rvx, cy + u * cvy + v * rvy]);
  return Object.assign(out, {
    found: true, hits: lat.hits, stickers, corners, unit, center: [cx, cy],
    angle: Math.atan2(cvy, cvx) * 180 / Math.PI,
    size: (Math.hypot(cvx, cvy) + Math.hypot(rvx, rvy)) * 1.5 / Math.min(W, H),
    glare: stickers.reduce((a, s) => a + s.glare, 0) / 9,
    clipped: stickers.filter(s => Math.max(...s.rgb) > 250).length,
  });
}

// Fixed 3x3 guide grid (fallback for stickerless / hard-to-detect cubes).
export function gridSample(rgba, W, H) {
  const size = Math.min(W, H) * 0.6, cell = size / 3, x0 = (W - size) / 2, y0 = (H - size) / 2;
  const cells = [];
  for (let i = 0; i < 9; i++) {
    const cx = x0 + (i % 3 + 0.5) * cell, cy = y0 + (Math.floor(i / 3) + 0.5) * cell;
    const sm = sampleRing(rgba, W, H, cx, cy, cell);
    cells.push({ x: cx, y: cy, rgb: sm.rgb, sd: sm.spread });
  }
  return { cell, cells, uniform: cells.every(c => c.sd < 28) };
}
