import { guessName, classifyCube, classifyFace, rgbToLab, centerConflict, faceDistance, NOMINAL, PALETTE, PALETTE_NAME, setMirroredScheme } from './colors.js';
import { detectFace, gridSample } from './detector.js';
import { reconstruct } from './reconstruct.js';
import { SOLVED, FACES, applyMove, applyMoves, parseMoves, invertMove, faceOf, validate, randomScramble } from './cube-model.js';
import { Cube3D } from './cube3d.js';

const $ = (s) => document.querySelector(s);
const HOLD_MS = 700;           // steady time before auto-capture
const MIN_FRAMES = 5;          // and at least this many consistent frames
const PROC = 400;              // on-device processing resolution (long side)
const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* Scan order: each step is ONE simple physical motion. */
const ORDER = [
  { f: 'F', center: 'green',  top: 'white', step: 'Show <b>GREEN</b> to the camera, <b>WHITE</b> on top', txt: 'Keep white on top for the first 4 faces.', next: 'Turn the cube LEFT' },
  { f: 'R', center: 'red',    top: 'white', step: 'Turn the whole cube <b>LEFT</b>', txt: '<b>RED</b> now faces you. White stays on top.', next: 'Turn LEFT again' },
  { f: 'B', center: 'blue',   top: 'white', step: 'Turn <b>LEFT</b> again', txt: '<b>BLUE</b> now faces you.', next: 'Turn LEFT again' },
  { f: 'L', center: 'orange', top: 'white', step: 'Turn <b>LEFT</b> again', txt: '<b>ORANGE</b> now faces you.', next: 'Tip the top toward you' },
  { f: 'U', center: 'white',  top: 'any',   step: 'Tip the top <b>TOWARD</b> you', txt: '<b>WHITE</b> now faces you. Any rotation is fine.', next: 'Flip the cube over' },
  { f: 'D', center: 'yellow', top: 'any',   step: 'Flip it over: tip the top <b>AWAY</b> twice', txt: '<b>YELLOW</b> now faces you. Any rotation is fine.', next: '' },
];
const POSE = { F: [0, 0], R: [0, -90], B: [0, -180], L: [0, -270], U: [-90, -270], D: [90, -270] };
const POSE_MID = { D: [0, -270] };
const CAROUSEL = ['green', 'red', 'blue', 'orange'];
const NAME_HEX = { white: NOMINAL.U, red: NOMINAL.R, green: NOMINAL.F, yellow: NOMINAL.D, orange: NOMINAL.L, blue: NOMINAL.B };
const FACE_INFO = Object.fromEntries(ORDER.map(o => [o.f, o]));
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const C = (n) => n.toUpperCase();

const app = {
  screen: 'scan', scans: Array(6).fill(null), cur: 0, mode: 'auto',
  state: null, centroids: null, pick: 'U', locks: {}, changed: [], unsure: [], rot: [0, 0, 0, 0, 0, 0], mirror: false, lightShift: 0,
  solution: [], states: [], step: 0, solveMs: 0, verified: new Set(), failed: new Set(),
};

$('#logo').innerHTML = ['R', 'F', 'B', 'D', 'U', 'L', 'B', 'R', 'F'].map(k => `<i style="background:${NOMINAL[k]}"></i>`).join('');

/* ---------------- Mobile layout ---------------- */
// Real visible height (iOS Safari toolbars make 100vh too tall).
// Re-measure only on real size/orientation changes, so the camera box doesn't
// jump every time the browser toolbar slides in or out.
let appW = 0, appH = 0;
function setAppH(force = false) {
  const w = window.innerWidth, h = window.innerHeight;
  if (!force && w === appW && Math.abs(h - appH) < 140) return;
  appW = w; appH = h;
  document.documentElement.style.setProperty('--appH', `${Math.round(h)}px`);
}
setAppH(true);
window.addEventListener('resize', () => setAppH());
window.addEventListener('orientationchange', () => setTimeout(() => { setAppH(true); fitCam(true); }, 300));
// Fill the camera box like a native camera app ("cover"), keeping the video's
// true aspect ratio so the detection overlay stays exactly on the stickers.
let fitKey = '';
function fitCam(force = false) {
  const inner = document.getElementById('camInner'), box = inner?.parentElement;
  const v = document.getElementById('video');
  if (!box || !v?.videoWidth) return;
  const W = box.clientWidth, H = box.clientHeight; if (!W || !H) return;
  const key = `${box.id}|${Math.round(W / 4)}|${Math.round(H / 4)}|${v.videoWidth}x${v.videoHeight}`;
  if (!force && key === fitKey) return;            // ignore tiny layout wiggles
  fitKey = key;
  const ar = v.videoWidth / v.videoHeight;
  let w = W, h = W / ar; if (h < H) { h = H; w = H * ar; }
  w = Math.ceil(w); h = Math.ceil(h);
  Object.assign(inner.style, { width: `${w}px`, height: `${h}px`, left: `${Math.round((W - w) / 2)}px`, top: `${Math.round((H - h) / 2)}px` });
}
if ('ResizeObserver' in window) {
  const ro = new ResizeObserver(() => fitCam());
  ['scanCam', 'vcamHolder'].forEach(id => { const el = document.getElementById(id); if (el) ro.observe(el); });
}
document.getElementById('video').addEventListener('resize', () => {   // rotation / lens change
  const v = document.getElementById('video');
  if (v.videoWidth) document.documentElement.style.setProperty('--ar', (v.videoWidth / v.videoHeight).toFixed(4));
  fitCam(true);
});
// Settings sheets
function openSheet(id) { const d = document.getElementById(id); d.showModal ? d.showModal() : d.setAttribute('open', ''); }
function closeSheet(d) { d.close ? d.close() : d.removeAttribute('open'); }
document.querySelectorAll('dialog.sheet').forEach(d => {
  d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) closeSheet(d); });
});
document.getElementById('scanMenu').addEventListener('click', () => openSheet('scanSheet'));
document.getElementById('solveMenu').addEventListener('click', () => openSheet('solveSheet'));

/* ---------------- Navigation ---------------- */
function go(s) {
  app.screen = s;
  document.querySelectorAll('.screen').forEach(x => x.classList.toggle('active', x.id === s));
  const idx = ['scan', 'review', 'solve'].indexOf(s);
  document.querySelectorAll('#steps button').forEach((b, i) => { b.classList.toggle('active', i === idx); b.classList.toggle('done', i < idx); });
  if (s === 'scan') { $('#scanCam').prepend($('#camInner')); resumeVideo(); fitCam(true); if (!stream) startCamera(); renderScan(); }
  if (s === 'review') stopCamera();
  if (s === 'review') renderReview();
  if (s === 'solve') { placeVerifyCam(); renderSolve(); }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
document.querySelectorAll('#steps button').forEach(b => b.addEventListener('click', () => !b.disabled && go(b.dataset.s)));
const enableStep = (s) => { $(`#steps [data-s="${s}"]`).disabled = false; };

/* ---------------- Camera (works on Android, iPhone/iPad, desktop) ---------------- */
const video = $('#video'), overlay = $('#overlay'), octx = overlay.getContext('2d');
const proc = document.createElement('canvas');
const pctx = proc.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
let stream = null, facing = 'environment', mirrored = false, deviceId = null, camTrack = null, caps = {};
// Multi-lens phones expose "virtual" cameras that auto-switch lenses up close
// (iPhone "Back Dual Wide / Triple Camera", Android logical cameras). That
// changes zoom and colors mid-scan, so we pin the single main (wide) lens.
const BAD_LENS = /ultra|wide|dual|triple|tele|macro|depth|infrared|\bir\b|0\.5|uw/i;
const CAM_KEY = 'cubelens.camera';
let userPickedCam = false;
try { const sv = JSON.parse(localStorage.getItem(CAM_KEY) || 'null'); if (sv?.id) { deviceId = sv.id; userPickedCam = true; } } catch {}
function lensScore(c) {
  const l = c.label || '';
  let sc = 0;
  if (/front|user|facetime|selfie/i.test(l)) sc -= 100;
  if (/back|rear|environment/i.test(l)) sc += 20;
  if (/^back camera$/i.test(l.trim())) sc += 50;                       // iPhone main lens
  const m = l.match(/camera2? (\d+)/i); if (m) sc += 30 - Math.min(20, +m[1] * 5);   // Android: camera 0 is the main sensor
  if (BAD_LENS.test(l)) sc -= 60;
  return sc;
}

// Moving the <video> in the page pauses it on iPhone Safari: always resume.
function resumeVideo() { if (video.srcObject && video.paused) video.play().catch(() => {}); }
let camStarting = null;
function setCamLoading(on) { $('#scanCam').classList.toggle('loading', on); $('#vcamHolder').classList.toggle('loading', on); }
function stopCamera() {
  stream?.getTracks().forEach(t => t.stop());
  stream = null; camTrack = null; video.srcObject = null;
  $('#camRes').textContent = 'Camera off'; $('#camPill').classList.remove('live');
  $('#camStart').hidden = false;
}
function startCamera() {
  // One start at a time (auto-start + a tap used to open two streams).
  if (camStarting) return camStarting;
  camStarting = startCameraInner().finally(() => { camStarting = null; setCamLoading(false); });
  return camStarting;
}
async function startCameraInner(retry = 0) {
  $('#camErr').textContent = '';
  setCamLoading(true);
  if (!deviceId && !userPickedCam && facing === 'environment') {
    try { const a = JSON.parse(localStorage.getItem(CAM_KEY + '.auto') || 'null'); if (a?.id) deviceId = a.id; } catch {}
  }
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    $('#camErr').innerHTML = 'Camera needs HTTPS. Open the <b>https://</b> address shown by <code>npm run dev</code>.';
    return;
  }
  try {
    stream?.getTracks().forEach(t => t.stop()); stream = null;
    const video_c = { width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } };   // 4:3 = least cropping in portrait
    if (deviceId) video_c.deviceId = { exact: deviceId }; else video_c.facingMode = { ideal: facing };
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: video_c });
    video.setAttribute('playsinline', ''); video.muted = true;   // required by iOS Safari
    video.srcObject = stream;
    await video.play().catch(() => {});
    await new Promise(r => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
    document.documentElement.style.setProperty('--ar', (video.videoWidth / video.videoHeight).toFixed(4));
    fitCam();
    camTrack = stream.getVideoTracks()[0];
    const thisTrack = camTrack;
    thisTrack.addEventListener('ended', () => {
      if (camTrack !== thisTrack) return;
      stopCamera();
      if (!document.hidden && (app.screen === 'scan' || $('#verifyOn').checked)) startCamera();
    });
    const st = camTrack.getSettings?.() || {};
    mirrored = st.facingMode === 'user' || (!deviceId && facing === 'user');
    $('#camInner').classList.toggle('mirror', mirrored);
    tuneCamera();
    $('#camRes').textContent = `LIVE · ${video.videoWidth}×${video.videoHeight}`;
    $('#camPill').classList.add('live');
    if (await listCameras(retry)) return;   // restarted on the main lens
    $('#camStart').hidden = true;
    fitCam(true);
    renderScan();
  } catch (e) {
    if (deviceId && retry < 2 && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError' || e.name === 'NotReadableError')) {
      deviceId = null; try { localStorage.removeItem(CAM_KEY + '.auto'); } catch {}
      return startCameraInner(retry + 1);
    }
    $('#camErr').textContent = e.name === 'NotAllowedError'
      ? (IS_IOS ? 'Camera blocked. On iPhone: Settings → Safari → Camera → Allow, then reload.' : 'Camera permission was blocked. Allow it in your browser settings and try again.')
      : `Could not start camera (${e.name || e.message}).`;
  }
}
// List cameras; if the browser picked an ultra-wide/telephoto lens (common on
// multi-camera phones and blurry up close), switch to the main back camera once.
async function listCameras(retry = 0) {
  let cams = [];
  try { cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch {}
  const sel = $('#camSelect');
  const curId = camTrack?.getSettings?.().deviceId;
  sel.hidden = cams.length < 2 || cams.every(c => !c.label);
  sel.innerHTML = cams.map((c, i) => `<option value="${c.deviceId}" ${c.deviceId === curId ? 'selected' : ''}>${c.label || `Camera ${i + 1}`}</option>`).join('');
  const curLabel = camTrack?.label || '';
  if (!userPickedCam && facing === 'environment' && cams.some(c => c.label) && retry < 1) {
    const best = cams.slice().sort((a, b) => lensScore(b) - lensScore(a))[0];
    if (best && best.deviceId !== curId && lensScore(best) > lensScore({ label: curLabel })) {
      deviceId = best.deviceId;
      try { localStorage.setItem(CAM_KEY + '.auto', JSON.stringify({ id: deviceId })); } catch {}
      await startCameraInner(retry + 1);   // picture stays hidden until this lens is live
      return true;
    }
    if (curId) { try { localStorage.setItem(CAM_KEY + '.auto', JSON.stringify({ id: curId })); } catch {} }
  }
  const pinned = !BAD_LENS.test(curLabel);
  $('#camInfo').textContent = curLabel ? `Using: ${curLabel}${pinned ? ' (main lens, locked)' : ' — if the picture jumps or zooms, pick "Back Camera" above'}` : '';
  return false;
}
$('#camSelect').addEventListener('change', (e) => {
  deviceId = e.target.value; userPickedCam = true;
  try { localStorage.setItem(CAM_KEY, JSON.stringify({ id: deviceId })); } catch {}
  startCamera();
});
$('#startCam').addEventListener('click', () => startCamera());
// Phone locked / app switched: the OS stops the camera. Resume cleanly on return.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const needCam = app.screen === 'scan' || (app.screen === 'solve' && $('#verifyOn').checked && app.step < app.solution.length);
  if (!needCam) return;
  if (!stream || camTrack?.readyState === 'ended') { stopCamera(); startCamera(); } else resumeVideo();
});
$('#flipCam').addEventListener('click', () => {
  facing = facing === 'environment' ? 'user' : 'environment'; deviceId = null; userPickedCam = false;
  try { localStorage.removeItem(CAM_KEY); localStorage.removeItem(CAM_KEY + '.auto'); } catch {}
  if (stream) startCamera();
});

/* Camera hardware controls — used when the phone exposes them (mostly Android
   Chrome). iPhones handle focus/exposure automatically; the app compensates
   for their auto white balance in software (see reconstruct.js). */
function tuneCamera() {
  caps = camTrack?.getCapabilities?.() || {};
  const adv = {};
  if (caps.focusMode?.includes('continuous')) adv.focusMode = 'continuous';
  if (caps.exposureMode?.includes('continuous')) adv.exposureMode = 'continuous';
  if (caps.whiteBalanceMode?.includes('continuous')) adv.whiteBalanceMode = 'continuous';
  if (caps.zoom && caps.zoom.min <= 1 && caps.zoom.max >= 1) adv.zoom = 1;   // 1x = main lens on Android logical cameras
  if (Object.keys(adv).length) camTrack.applyConstraints({ advanced: [adv] }).catch(() => {});
  $('#torchRow').hidden = !caps.torch;
  $('#torchOn').checked = false;
  const ec = caps.exposureCompensation;
  $('#expRow').hidden = !ec;
  if (ec) { const r = $('#expComp'); r.min = ec.min; r.max = ec.max; r.step = ec.step || 0.1; r.value = 0; }
  $('#camTip').hidden = !caps.pointsOfInterest && !caps.focusMode?.includes('single-shot');
  wbLocked = false;
}
$('#torchOn').addEventListener('change', (e) => camTrack?.applyConstraints({ advanced: [{ torch: e.target.checked }] }).catch(() => { e.target.checked = false; }));
$('#expComp').addEventListener('input', (e) => setExposure(+e.target.value));
function setExposure(v) { return camTrack?.applyConstraints({ advanced: [{ exposureMode: 'continuous', exposureCompensation: v }] }).catch(() => {}); }
// Tap to focus (Android Chrome: pointsOfInterest)
$('#scanCam').addEventListener('click', (e) => {
  if (!camTrack || e.target.closest('.cam-start')) return;
  const box = $('#scanCam').getBoundingClientRect(), r = $('#camInner').getBoundingClientRect();
  const ring = $('#focusRing'); ring.style.left = `${e.clientX - box.left}px`; ring.style.top = `${e.clientY - box.top}px`;
  let x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
  ring.hidden = false; ring.style.animation = 'none'; void ring.offsetWidth; ring.style.animation = '';
  if (mirrored) x = 1 - x;
  const adv = {};
  if (caps.pointsOfInterest) adv.pointsOfInterest = [{ x, y }];
  if (caps.focusMode?.includes('single-shot')) adv.focusMode = 'single-shot';
  if (!Object.keys(adv).length) return;
  camTrack.applyConstraints({ advanced: [adv] }).catch(() => {});
  setTimeout(() => caps.focusMode?.includes('continuous') && camTrack?.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}), 2500);
});
// Keep colors consistent between faces: after the first face, freeze the
// current white balance where the phone allows it (many Android phones).
let wbLocked = false;
function lockWhiteBalance() {
  if (wbLocked || !camTrack) return;
  const s = camTrack.getSettings?.() || {};
  if (caps.whiteBalanceMode?.includes('manual') && s.colorTemperature) {
    camTrack.applyConstraints({ advanced: [{ whiteBalanceMode: 'manual', colorTemperature: s.colorTemperature }] })
      .then(() => { wbLocked = true; $('#camInfo').textContent = `${camTrack.label || 'Camera'} · white balance locked at ${Math.round(s.colorTemperature)}K`; })
      .catch(() => {});
  }
}
function unlockWhiteBalance() {
  if (!wbLocked || !camTrack) return;
  camTrack.applyConstraints({ advanced: [{ whiteBalanceMode: 'continuous' }] }).catch(() => {});
  wbLocked = false;
}
// Over-exposed stickers lose color (white and yellow both clip to 255).
// If the phone supports exposure compensation, step it down automatically.
let lastExpAdjust = 0;
function autoExposureAssist(det, now) {
  const ec = caps.exposureCompensation;
  if (!ec || now - lastExpAdjust < 1200) return;
  const r = $('#expComp'); let v = +r.value;
  if (det.clipped >= 2 && v > ec.min) v = Math.max(ec.min, v - Math.max(ec.step || 0.33, 0.33));
  else if (det.found && det.stickers.every(s => Math.max(...s.rgb) < 90) && v < Math.min(ec.max, 1)) v = Math.min(ec.max, v + Math.max(ec.step || 0.33, 0.33));
  else return;
  lastExpAdjust = now; r.value = v; setExposure(v);
}

/* ---------------- Frame loop (on-device vision) ---------------- */
let lastDet = null, lostSince = 0, lastGrid = null;
let vision = null, visionBusy = false, visionSentAt = 0;
const perf = { ms: 0, frames: 0, since: performance.now(), fps: 0 };
try {
  if (typeof OffscreenCanvas !== 'undefined' && 'createImageBitmap' in window) {
    vision = new Worker(new URL('./vision.worker.js', import.meta.url), { type: 'module' });
    vision.onmessage = (e) => {
      visionBusy = false;
      if (e.data.error) { console.warn('vision worker:', e.data.error); vision = null; return; }
      onDetection(e.data.det, overlay.width, overlay.height);
    };
    vision.onerror = () => { vision = null; visionBusy = false; };
  }
} catch { vision = null; }

async function tick() {
  const active = app.screen === 'scan' || (app.screen === 'solve' && $('#verifyOn').checked && app.step < app.solution.length);
  if (visionBusy && performance.now() - visionSentAt > 2000) visionBusy = false;
  if (active && stream && video.readyState >= 2 && video.videoWidth && !visionBusy) {
    const s = PROC / Math.max(video.videoWidth, video.videoHeight);
    const W = Math.round(video.videoWidth * s), H = Math.round(video.videoHeight * s);
    if (overlay.width !== W || overlay.height !== H) { overlay.width = W; overlay.height = H; proc.width = W; proc.height = H; ovTarget = null; ovSmooth = null; }
    if (vision) {
      visionBusy = true; visionSentAt = performance.now();
      try {
        // Older Safari ignores resize options; the worker scales the bitmap itself.
        const bitmap = await createImageBitmap(video, { resizeWidth: W, resizeHeight: H, resizeQuality: 'medium' });
        vision.postMessage({ bitmap, W, H }, [bitmap]);
      } catch { visionBusy = false; vision = null; }
    } else {
      const t0 = performance.now();
      pctx.drawImage(video, 0, 0, W, H);
      const data = pctx.getImageData(0, 0, W, H).data;
      const det = detectFace(data, W, H); det.grid = gridSample(data, W, H); det.ms = Math.round(performance.now() - t0);
      onDetection(det, W, H);
    }
  }
  setTimeout(tick, vision ? 10 : 50);
}
function onDetection(det, W, H) {
  const now = performance.now();
  perf.frames++; perf.ms = perf.ms * 0.8 + det.ms * 0.2;
  if (now - perf.since > 1000) { perf.fps = Math.round(perf.frames * 1000 / (now - perf.since)); perf.frames = 0; perf.since = now;
    $('#diag').textContent = `On-device vision · ${vision ? 'background worker' : 'main thread'} · ${Math.round(perf.ms)} ms/frame · ${perf.fps} fps`; }
  lastGrid = det.grid;
  if (det.found) { lastDet = { det, t: now }; lostSince = 0; autoExposureAssist(det, now); } else if (!lostSince) lostSince = now;
  drawOverlay(det, W, H, now);
  if (app.screen === 'scan') handleScan(det, now, W, H);
  else handleVerify(det, now);
}
const gridMode = () => app.mode === 'grid' && app.screen === 'scan';
// Live outline is redrawn every display frame and eased toward the latest
// detection, so it glides with the cube instead of jumping/shaking at the
// (slower) detection rate. It fades out if the cube is lost, never freezes.
let ovTarget = null, ovSmooth = null, ovMode = 'live';
function setPill(t, ok) { const p = $('#detPill'); if (p.textContent !== t) p.textContent = t; p.classList.toggle('ok', ok); }
function overlayLoop() {
  requestAnimationFrame(overlayLoop);
  if (ovMode !== 'live' || !overlay.width) return;
  octx.clearRect(0, 0, overlay.width, overlay.height);
  if (!ovTarget) return;
  const age = performance.now() - ovTarget.t;
  if (age > 450) { ovTarget = null; ovSmooth = null; return; }
  const k = 0.4, e = (p, q) => [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
  ovSmooth.corners = ovSmooth.corners.map((p, i) => e(p, ovTarget.corners[i]));
  ovSmooth.pts = ovSmooth.pts.map((p, i) => e(p, ovTarget.pts[i]));
  ovSmooth.unit += (ovTarget.unit - ovSmooth.unit) * k;
  octx.globalAlpha = age > 250 ? Math.max(0, 1 - (age - 250) / 200) : 1;
  octx.lineWidth = 2.5; octx.strokeStyle = '#22d3a6'; octx.shadowColor = '#22d3a6'; octx.shadowBlur = 10;
  octx.beginPath(); ovSmooth.corners.forEach(([x, y], i) => (i ? octx.lineTo(x, y) : octx.moveTo(x, y))); octx.closePath(); octx.stroke();
  octx.shadowBlur = 0;
  const r = Math.max(4, ovSmooth.unit * 0.16);
  ovSmooth.pts.forEach(([x, y], i) => {
    octx.beginPath(); octx.arc(x, y, r, 0, Math.PI * 2);
    octx.fillStyle = ovTarget.fill[i]; octx.fill();
    octx.lineWidth = 2; octx.strokeStyle = ovTarget.warn[i] ? '#ffb020' : '#fff'; octx.stroke();
  });
  octx.globalAlpha = 1;
}
requestAnimationFrame(overlayLoop);
function drawOverlay(det, W, H, now) {
  const debug = $('#debugOn').checked && det.debug;
  if (gridMode() || debug) {
    ovMode = 'static'; ovTarget = null; ovSmooth = null;
    octx.clearRect(0, 0, W, H);
    if (debug) { octx.strokeStyle = 'rgba(255,220,0,.85)'; octx.lineWidth = 1; det.debug.forEach(([x, y, s]) => octx.strokeRect(x - s / 2, y - s / 2, s, s)); }
  } else ovMode = 'live';
  if (gridMode()) {
    const g = det.grid, ok = g.uniform;
    g.cells.forEach(c => {
      octx.lineWidth = 2.5; octx.strokeStyle = ok ? '#22d3a6' : 'rgba(255,255,255,.8)';
      octx.strokeRect(c.x - g.cell / 2 + 3, c.y - g.cell / 2 + 3, g.cell - 6, g.cell - 6);
      octx.beginPath(); octx.arc(c.x, c.y, g.cell * 0.14, 0, Math.PI * 2);
      octx.fillStyle = `rgb(${c.rgb.map(Math.round).join(',')})`; octx.fill(); octx.lineWidth = 2; octx.strokeStyle = '#fff'; octx.stroke();
    });
    setPill(ok ? '● Grid filled' : 'Grid mode', ok);
    return;
  }
  if (det.found) {
    const tgt = { corners: det.corners.map(p => [p[0], p[1]]), pts: det.stickers.map(s => [s.x, s.y]), unit: det.unit, t: now,
      fill: det.stickers.map(s => `rgb(${s.rgb.map(Math.round).join(',')})`),
      warn: det.stickers.map(s => s.glare > 0.25 || Math.max(...s.rgb) > 250 || !s.detected) };
    // big jump (new cube position) → snap instead of sliding across the screen
    const jump = ovSmooth && Math.hypot(ovSmooth.pts[4][0] - tgt.pts[4][0], ovSmooth.pts[4][1] - tgt.pts[4][1]) > det.unit * 2.5;
    if (!ovSmooth || jump || ovSmooth.pts.length !== tgt.pts.length) ovSmooth = { corners: tgt.corners.map(p => [...p]), pts: tgt.pts.map(p => [...p]), unit: tgt.unit };
    ovTarget = tgt;
    if (debug) {
      octx.lineWidth = 2.5; octx.strokeStyle = '#22d3a6';
      octx.beginPath(); det.corners.forEach(([x, y], i) => (i ? octx.lineTo(x, y) : octx.moveTo(x, y))); octx.closePath(); octx.stroke();
    }
    setPill(`● Cube detected · ${Math.round(det.hits / 9 * 100)}%`, true);
  } else {
    setPill('Searching…', false);
    if (lostSince && now - lostSince > 1500 && app.screen === 'scan' && det.grid && !ovTarget) {
      ovMode = 'static';
      octx.clearRect(0, 0, W, H);
      const g = det.grid; octx.setLineDash([6, 5]); octx.strokeStyle = 'rgba(255,255,255,.7)'; octx.lineWidth = 1.5;
      g.cells.forEach(c => octx.strokeRect(c.x - g.cell / 2 + 3, c.y - g.cell / 2 + 3, g.cell - 6, g.cell - 6));
      octx.setLineDash([]);
    }
  }
}

/* ---------------- Scan direction coach ---------------- */
const SVG = {
  curve: '<svg viewBox="0 0 120 80"><path d="M12 62 Q58 -2 104 50" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round"/><path d="M80 50 L106 54 L104 26" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  straight: '<svg viewBox="0 0 120 80"><path d="M12 40 H102 M76 14 L104 40 L76 66" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  rotate: '<svg viewBox="0 0 120 80"><path d="M86 22 A30 30 0 1 0 90 54" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round"/><path d="M66 18 L88 20 L90 -2" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  closer: '<svg viewBox="0 0 120 80"><path d="M46 26 L22 6 M22 22 V6 H38 M74 54 L98 74 M98 58 V74 H82 M74 26 L98 6 M82 6 H98 V22 M46 54 L22 74 M22 58 V74 H38" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  back: '<svg viewBox="0 0 120 80"><path d="M22 6 L46 26 M46 10 V26 H30 M98 74 L74 54 M74 70 V54 H90 M98 6 L74 26 M74 10 V26 H90 M22 74 L46 54 M30 54 H46 V70" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
const ARROW = {
  turnLeft: ['curve', 0, -1, ''], turnRight: ['curve', 0, 1, ''], turnAround: ['curve', 0, -1, ''],
  tipToward: ['curve', 90, 1, ''], tipAway: ['curve', -90, 1, ''],
  closer: ['closer', 0, 1, 'pulse'], back: ['back', 0, 1, 'pulse'],
  rotCW: ['rotate', 0, 1, 'spin'], rotCCW: ['rotate', 0, -1, 'spin'],
};
function transitionCoach(seen, exp) {
  const e = exp.center;
  if (seen === e) return null;
  const ci = CAROUSEL.indexOf(seen), ei = CAROUSEL.indexOf(e);
  if (e === 'white') {
    if (ci >= 0) return { arrow: 'tipToward', text: 'Tip the top TOWARD you', sub: 'WHITE will face the camera' };
    if (seen === 'yellow') return { arrow: 'tipToward', text: 'Flip the cube over', sub: 'Tip the top toward you twice, WHITE to the front' };
  }
  if (e === 'yellow') {
    if (seen === 'white') return { arrow: 'tipAway', text: 'Flip it over: tip the top AWAY — twice', sub: 'YELLOW will face the camera' };
    if (ci >= 0) return { arrow: 'tipAway', text: 'Tip the top AWAY from you', sub: 'YELLOW will face the camera' };
  }
  if (ei >= 0) {
    if (seen === 'white') return { arrow: 'tipAway', text: 'Tip the top AWAY from you', sub: 'so WHITE is on top again' };
    if (seen === 'yellow') return { arrow: 'tipToward', text: 'Tip the top TOWARD you', sub: 'so WHITE is on top' };
    if (ci >= 0) return turnTo(ci, ei, `${C(e)} to the front · WHITE on top`);
  }
  return { arrow: null, text: `Show the ${C(e)} center`, sub: exp.top === 'any' ? 'any rotation' : `${C(exp.top)} on top` };
}
function turnTo(from, to, sub) {
  const k = ((to - from) % 4 + 4) % 4;
  if (k === 1) return { arrow: 'turnLeft', text: 'Turn the whole cube LEFT', sub };
  if (k === 3) return { arrow: 'turnRight', text: 'Turn the whole cube RIGHT', sub };
  if (k === 2) return { arrow: 'turnAround', text: 'Turn the cube around (half turn)', sub };
  return null;
}
function framingCoach(det, W, H) {
  const stickerV = det.stickers.reduce((a, s) => a + Math.max(...s.rgb), 0) / 9 / 255;
  let dx = det.center[0] / W - 0.5; const dy = det.center[1] / H - 0.5;
  if (mirrored) dx = -dx;
  if (det.size < 0.3) return { arrow: 'closer', text: 'Move the cube closer' };
  if (det.size > 0.92) return { arrow: 'back', text: 'Move the cube back a little' };
  if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2) {
    const rot = Math.atan2(-dy, -dx) * 180 / Math.PI;
    const word = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'left' : 'right') : (dy > 0 ? 'up' : 'down');
    return { arrow: 'move', rot, text: `Move the cube ${word}`, sub: 'toward the center' };
  }
  let ang = det.angle; if (mirrored) ang = -ang;
  if (Math.abs(ang) > 16) return { arrow: ang > 0 ? 'rotCCW' : 'rotCW', text: 'Straighten the cube', sub: `Rotate it ${ang > 0 ? 'counter-clockwise' : 'clockwise'} a little` };
  if ((det.glare || 0) > 0.12 || (det.clipped || 0) >= 3)
    return { arrow: null, text: 'Glare on the stickers', sub: 'Tilt the cube slightly or move away from direct light', tone: 'warn', glare: true };
  if (stickerV < 0.2) return { arrow: null, text: 'A bit dark', sub: $('#torchRow').hidden ? 'More light = more accurate colors' : 'Try the Flashlight switch below', tone: 'warn' };
  return null;
}
let coachShown = '', coachPending = '', coachSince = 0, lastSpoken = '', lastSpokenAt = 0;
function setCoach(c, now, force = false) {
  const key = c ? `${c.arrow}|${Math.round((c.rot || 0) / 45)}|${c.text}` : '';
  if (key !== coachPending) { coachPending = key; coachSince = now; }
  if (key === coachShown || (!force && now - coachSince < 280)) return;
  coachShown = key;
  const box = $('#coach');
  if (!c) { box.hidden = true; return; }
  box.hidden = false;
  box.className = `coach ${c.tone || ''}`;
  const a = $('#coachArrow');
  if (c.arrow) {
    const [svg, rot, flip, anim] = c.arrow === 'move' ? ['straight', c.rot, 1, ''] : ARROW[c.arrow];
    a.className = `coach-arrow ${anim}`;
    a.innerHTML = `<div class="rot" style="--rot:${rot}deg;--flip:${flip}">${SVG[svg]}</div>`;
  } else a.innerHTML = '';
  $('#coachText').innerHTML = `${c.text}${c.sub ? `<small>${c.sub}</small>` : ''}`;
  if ($('#scanVoice').checked && 'speechSynthesis' in window && (c.text !== lastSpoken || now - lastSpokenAt > 6000)) {
    lastSpoken = c.text; lastSpokenAt = now; speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(c.text.replace('—', ',')));
  }
}

/* ---------------- Which face is the camera looking at? ----------------
   Fixed hue thresholds confuse red/orange and white/yellow under warm or
   cool light. Instead compare the center with this camera's own colors:
   centers already captured are exact references, and the not-yet-scanned
   colors are shifted by the same camera/lighting offset. */
const CAM_REF = { white: [88, 0, 6], yellow: [84, -4, 72], orange: [62, 42, 64], red: [46, 58, 38], green: [56, -48, 30], blue: [38, 12, -48] };
const COLORS6 = Object.keys(CAM_REF);
function centerRefs() {
  const got = {}; app.scans.forEach((sc, k) => { if (sc) got[ORDER[k].center] = rgbToLab(sc[4]); });
  const keys = Object.keys(got);
  let dL = 1, da = 0, db = 0;
  if (keys.length) {
    dL = keys.reduce((a, k) => a + got[k][0] / CAM_REF[k][0], 0) / keys.length;
    da = keys.reduce((a, k) => a + got[k][1] - CAM_REF[k][1], 0) / keys.length;
    db = keys.reduce((a, k) => a + got[k][2] - CAM_REF[k][2], 0) / keys.length;
  }
  const r = {};
  COLORS6.forEach(n => { r[n] = got[n] || [CAM_REF[n][0] * dL, CAM_REF[n][1] + da * 0.7, CAM_REF[n][2] + db * 0.7]; });
  return { r, got };
}
const cdist = (a, b) => Math.hypot(0.4 * (a[0] - b[0]), a[1] - b[1], a[2] - b[2]);
function judgeCenter(rgb, expName) {
  const lab = rgbToLab(rgb), { r, got } = centerRefs();
  // Every center color exists once. A face that is NOT a repeat of a captured
  // face can't be that captured color, so captured colors are heavily
  // penalised here (true repeats are caught earlier by whole-face matching).
  const d = {}; COLORS6.forEach(n => { d[n] = cdist(lab, r[n]) * (got[n] && n !== expName ? 1.8 : 1); });
  const best = COLORS6.slice().sort((a, b) => d[a] - d[b])[0];
  if (best === expName) return { ok: true, seen: expName };
  const lenient = !centerConflict(rgb, expName);
  if (d[expName] < d[best] * 1.5 + 4 || (lenient && d[expName] < d[best] * 2.1)) return { ok: true, seen: expName };
  return { ok: false, seen: best };
}

/* ---------------- Scan ---------------- */
let wrongSince = 0, forceOk = false;
let track = null, cooldownUntil = 0, lastCaptureAt = -1e9;
const labClose = (l, m) => Math.hypot(0.45 * (l[0] - m[0]), l[1] - m[1], l[2] - m[2]) < 16;
function handleScan(det, now, W, H) {
  const ring = $('#ring');
  if (app.cur >= 6) { ring.style.setProperty('--p', '100%'); ring.dataset.t = '✓'; setCoach(null, now, true); return; }
  const exp = ORDER[app.cur];
  const auto = $('#autoCap').checked;
  if (gridMode()) {
    const g = det.grid;
    det = { found: g.uniform, grid: g, brightness: det.brightness, stickers: g.cells.map(c => ({ x: c.x, y: c.y, rgb: c.rgb, detected: true })),
            center: [W / 2, H / 2], unit: g.cell, size: 0.6, angle: 0, gridMode: true };
  }
  if (!det.found) {
    track = null; ring.style.setProperty('--p', '0%'); ring.dataset.t = auto ? '' : 'OFF';
    const prev = ORDER[app.cur - 1];
    if (prev && now - lastCaptureAt < 5000) setCoach(transitionCoach(prev.center, exp), now);
    else if (det.brightness < 0.1) setCoach({ text: 'Too dark', sub: 'Move to brighter, even light', tone: 'warn' }, now);
    else setCoach({ arrow: 'closer', text: 'Bring the cube into view', sub: 'Fill about half of the frame' }, now);
    if (gridMode()) { setCoach({ text: 'Fit the face inside the grid', sub: 'One sticker per square' }, now); setCapTxt('Fill all 9 squares with the cube face'); }
    else setCapTxt(lostSince && now - lostSince > 1500 ? 'Not found — tap Capture now to use the dashed grid' : 'Looking for the cube…');
    setWarn(!gridMode() && lostSince && now - lostSince > 4000
      ? 'Having trouble? Add light, or <button type="button" class="link" id="toGrid">switch to Grid mode</button>.' : '');
    return;
  }
  const names = det.stickers.map(s => guessName(s.rgb));
  const labs = det.stickers.map(s => rgbToLab(s.rgb));
  const faceRgb = det.stickers.map(s => s.rgb);
  let repeat = null, rd = 15;
  app.scans.forEach((sc, k) => { if (sc && k !== app.cur) { const d = faceDistance(faceRgb, sc); if (d < rd) { rd = d; repeat = ORDER[k].center; } } });
  const jc = judgeCenter(det.stickers[4].rgb, exp.center);
  const seenName = repeat || jc.seen;
  const rawOk = forceOk || (!repeat && jc.ok);
  // Debounce: only call it the wrong face after ~0.35 s, so passing frames
  // during a turn don't flash wrong directions.
  if (rawOk) wrongSince = 0; else if (!wrongSince) wrongSince = now;
  const wrongConfirmed = !rawOk && (!!repeat || now - wrongSince > 350);
  const centerOk = rawOk;
  setWarn(wrongConfirmed
    ? `Looking for <b>${C(exp.center)}</b> — this looks like ${C(seenName)}${repeat ? ' (already scanned)' : ''}.${repeat ? '' : ` <button type="button" class="link" id="forceOk">It is ${cap(exp.center)} — scan it</button>`}`
    : '');
  const framing = centerOk && !det.gridMode ? framingCoach(det, W, H) : null;
  setCoach(centerOk ? framing : wrongConfirmed ? transitionCoach(seenName, exp) : { arrow: null, text: 'Checking…', sub: `Show the ${C(exp.center)} center` }, now);
  // closer/back block capture; heavy glare blocks it until the stickers clear up
  const blocked = framing && (framing.arrow === 'closer' || framing.arrow === 'back' || (framing.glare && (det.clipped || 0) >= 3));
  const sameSpot = track && Math.hypot(det.center[0] - track.center[0], det.center[1] - track.center[1]) < det.unit * 0.6;
  if (sameSpot && labs.every((l, i) => labClose(l, track.lab[i]))) {
    track.n++; det.stickers.forEach((s, i) => track.frames[i].push(s.rgb));
    track.lab = track.frames.map(fr => rgbToLab(medianRgb(fr)));
    track.center = det.center;
  } else {
    track = { start: now, center: det.center, n: 1, frames: det.stickers.map(s => [s.rgb]), lab: labs };
  }
  if (!auto) { ring.style.setProperty('--p', '0%'); ring.dataset.t = 'OFF'; setCapTxt('Cube found — tap Capture now'); return; }
  if (!centerOk || blocked || now < cooldownUntil) { if (track) track.start = now; ring.style.setProperty('--p', '0%'); ring.dataset.t = ''; setCapTxt(!centerOk || blocked ? 'Follow the arrow' : 'Got it — next face…'); return; }
  const p = Math.min(1, (now - track.start) / HOLD_MS);
  ring.style.setProperty('--p', `${p * 100}%`); ring.dataset.t = `${Math.max(0, (HOLD_MS - (now - track.start)) / 1000).toFixed(1)}s`;
  setCapTxt(p < 0.5 ? `${cap(exp.center)} found — hold still` : 'Capturing…');
  if (p >= 1 && track.n >= MIN_FRAMES) capture(track.frames.map(medianRgb));
}
// Per-channel median over all steady frames: one glare/blur frame can't spoil a color
function medianRgb(list) {
  return [0, 1, 2].map(c => { const v = list.map(x => x[c]).sort((a, b) => a - b); return v[v.length >> 1]; });
}
function setWarn(h) { const el = $('#warn'); if (el.innerHTML !== h) el.innerHTML = h; }
function setCapTxt(t) { const el = $('#capTxt'); if (el.textContent !== t) el.textContent = t; }
function capture(rgbs) {
  app.scans[app.cur] = rgbs; forceOk = false; wrongSince = 0;
  track = null; cooldownUntil = performance.now() + 900; lastCaptureAt = performance.now();
  $('#flash').classList.remove('go'); void $('#flash').offsetWidth; $('#flash').classList.add('go');
  navigator.vibrate?.(50);
  lockWhiteBalance();
  const done = ORDER[app.cur];
  if (done.next) setCoach({ arrow: { 'Turn the cube LEFT': 'turnLeft', 'Turn LEFT again': 'turnLeft', 'Tip the top toward you': 'tipToward', 'Flip the cube over': 'tipAway' }[done.next] || null,
    text: `✓ ${cap(done.center)} done — ${done.next}`, tone: 'good' }, performance.now(), true);
  const nxt = app.scans.findIndex(s => !s);
  app.cur = nxt < 0 ? 6 : nxt;
  renderScan();
  if (app.cur >= 6) finishScan();
}
$('#capture').addEventListener('click', () => {
  if (app.cur >= 6) { finishScan(); return; }
  if (!stream) { startCamera(); return; }
  if (!gridMode() && track && track.n >= 3) capture(track.frames.map(medianRgb));
  else if (!gridMode() && lastDet && performance.now() - lastDet.t < 600) capture(lastDet.det.stickers.map(s => s.rgb));
  else if (lastGrid) capture(lastGrid.cells.map(c => c.rgb));
});
$('#retake').addEventListener('click', () => {
  const prev = app.cur >= 6 ? 5 : Math.max(0, app.cur - 1);
  app.scans[prev] = null; app.cur = prev; track = null; renderScan();
});

/* 3D demo cube in the scan guide */
const poseCube = $('#poseCube');
const PF = [['green', 'translateZ(23px)'], ['blue', 'rotateY(180deg) translateZ(23px)'], ['red', 'rotateY(90deg) translateZ(23px)'],
            ['orange', 'rotateY(-90deg) translateZ(23px)'], ['white', 'rotateX(90deg) translateZ(23px)'], ['yellow', 'rotateX(-90deg) translateZ(23px)']];
poseCube.innerHTML = PF.map(([c, t]) => `<div class="pf" style="transform:${t}">${`<i style="background:${NAME_HEX[c]}"></i>`.repeat(9)}</div>`).join('');
const poseT = ([x, y]) => `rotateX(${x}deg) rotateY(${y}deg)`;
let poseTimers = [];
function animatePose(i) {
  poseTimers.forEach(clearTimeout); poseTimers = [];
  const target = POSE[ORDER[Math.min(i, 5)].f];
  if (i === 0 || i >= 6) { poseCube.style.transition = 'none'; poseCube.style.transform = poseT(target); return; }
  const from = POSE[ORDER[i - 1].f], mid = POSE_MID[ORDER[i].f];
  const run = () => {
    poseCube.style.transition = 'none'; poseCube.style.transform = poseT(from); void poseCube.offsetWidth;
    poseCube.style.transition = '';
    const seq = mid ? [mid, target] : [target];
    seq.forEach((p, k) => poseTimers.push(setTimeout(() => { poseCube.style.transform = poseT(p); }, 500 + k * 1000)));
    poseTimers.push(setTimeout(run, 1500 + seq.length * 1000 + 600));
  };
  run();
}
function renderScan() {
  const i = Math.min(app.cur, 5), o = ORDER[i];
  $('#faceNo').textContent = Math.min(app.cur + 1, 6);
  $('#guideStep').innerHTML = app.cur < 6 ? o.step : '<b>All 6 faces scanned</b>';
  $('#guideTxt').innerHTML = app.cur < 6 ? `${o.txt}${o.next ? `<span class="guide-next">Then: ${o.next.toLowerCase()}</span>` : '<span class="guide-next">Last face!</span>'}` : 'Opening review…';
  if (renderScan.lastPose !== app.cur) { renderScan.lastPose = app.cur; animatePose(app.cur); }
  $('#faces').innerHTML = ORDER.map((f, k) => {
    const sc = app.scans[k];
    const cells = Array.from({ length: 9 }, (_, j) => sc ? `rgb(${sc[j].map(Math.round).join(',')})` : (j === 4 ? NAME_HEX[f.center] : '#333'));
    return `<button type="button" class="face ${sc ? 'ok' : ''} ${k === app.cur ? 'cur' : ''}" data-k="${k}"><div class="mini">${cells.map(c => `<i style="background:${c}"></i>`).join('')}</div><span class="ord">Step ${k + 1}</span>${sc ? '✓' : k === app.cur ? 'Now' : cap(f.center)}</button>`;
  }).join('');
  $('#capture').textContent = app.cur >= 6 ? 'Continue to review →' : 'Capture now';
}
$('#faces').addEventListener('click', (e) => {
  const b = e.target.closest('.face'); if (!b) return;
  const k = +b.dataset.k; app.scans[k] = null; app.cur = k; track = null; lastCaptureAt = -1e9; forceOk = false; wrongSince = 0; renderScan();
});
function finishScan() {
  app.samples = FACES.map(f => app.scans[ORDER.findIndex(o => o.f === f)]).flat();
  setCoach(null, performance.now(), true);
  unlockWhiteBalance();
  app.state = null; $('#net').innerHTML = ''; $('#counts').innerHTML = ''; $('#solveBtn').disabled = true;
  enableStep('review'); go('review');
  $('#vlist').innerHTML = '<div class="check"><span class="ck i">…</span>Checking the cube against the rules of a real Rubik\'s Cube…</div>';
  runReconstruct();
}

/* Valid-cube reconstruction — in a background worker when available */
let recon = null, reconId = 0;
try {
  recon = new Worker(new URL('./recon.worker.js', import.meta.url), { type: 'module' });
  recon.onmessage = (e) => { if (e.data.id !== reconId) return; if (e.data.error) { recon = null; runReconstruct(app.lastLocks); return; } applyRecon(e.data.r, e.data.ms); };
  recon.onerror = () => { recon = null; };
} catch { recon = null; }
function runReconstruct(locks = {}) {
  app.lastLocks = locks;
  if (recon) { recon.postMessage({ id: ++reconId, samples: app.samples, locks }); return; }
  setTimeout(() => {
    const t0 = performance.now();
    const raw = classifyCube(app.samples);
    applyRecon(reconstruct(app.samples, raw.centroids, { locks, raw: raw.state }), Math.round(performance.now() - t0));
  }, 30);
}
function applyRecon(r, ms) {
  const locks = app.lastLocks || {};
  app.state = r.state; app.centroids = r.centroids; app.locks = { ...locks };
  app.changed = r.changed.map((c, i) => c && !(i in locks));
  app.unsure = r.dist.map((d, i) => d > 30 && !(i in locks));
  app.rot = r.rot; app.mirror = r.mirror; app.reconMs = ms; app.lightShift = r.lightShift;
  setMirroredScheme(r.mirror);
  renderReview();
}
$('#demoStart').addEventListener('click', () => $('#demo').click());
$('#demo').addEventListener('click', () => {
  closeSheet($('#scanSheet'));
  app.state = applyMoves(SOLVED, randomScramble(24)); app.samples = null; app.lightShift = 0;
  app.changed = Array(54).fill(false); app.unsure = Array(54).fill(false); app.rot = [0, 0, 0, 0, 0, 0]; app.mirror = false; app.locks = {};
  setMirroredScheme(false);
  app.centroids = Object.fromEntries(FACES.map(f => [f, rgbToLab(hexToRgb(NOMINAL[f]))]));
  enableStep('review'); go('review');
});
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }

/* ---------------- Review ---------------- */
const NET_POS = { U: [1, 2], L: [2, 1], F: [2, 2], R: [2, 3], B: [2, 4], D: [3, 2] };
function renderPalette() {
  $('#palette').innerHTML = FACES.map(f => `<button type="button" class="sw-c ${f === app.pick ? 'on' : ''}" data-f="${f}" aria-label="${PALETTE_NAME[f]}" style="background:${PALETTE[f]}"></button>`).join('');
}
renderPalette();
$('#palette').addEventListener('click', (e) => {
  const f = e.target.dataset.f; if (!f) return; app.pick = f;
  document.querySelectorAll('.sw-c').forEach(x => x.classList.toggle('on', x.dataset.f === f));
});
$('#net').addEventListener('click', (e) => {
  const i = e.target.dataset.i; if (i === undefined || +i % 9 === 4) return;
  const s = app.state.split(''); s[+i] = app.pick; app.state = s.join('');
  app.locks = { ...app.locks, [+i]: app.pick };
  app.changed[+i] = false; app.unsure[+i] = false; renderReview();
});
$('#autofix').addEventListener('click', () => { if (app.samples) runReconstruct(app.locks); });
function renderReview() {
  if (!app.state) return;
  renderPalette();
  const v = validate(app.state), bad = new Set(v.bad);
  $('#net').innerHTML = FACES.map((f, fi) => {
    const [r, c] = NET_POS[f];
    const cells = Array.from({ length: 9 }, (_, j) => { const i = fi * 9 + j;
      const cls = [bad.has(i) ? 'bad' : '', app.changed[i] ? 'fixed' : '', app.unsure[i] ? 'low' : '', i in app.locks ? 'locked' : '', j === 4 ? 'center' : ''].join(' ');
      return `<button type="button" class="st ${cls}" data-i="${i}" aria-label="${f}${j + 1} ${PALETTE_NAME[app.state[i]]}" style="background:${PALETTE[app.state[i]]}"></button>`; }).join('');
    return `<div class="nf" style="grid-row:${r};grid-column:${c}"><span class="tag">${PALETTE_NAME[f]}${app.rot[fi] ? ' ↻' : ''}</span>${cells}</div>`;
  }).join('');
  const cnt = Object.fromEntries(FACES.map(f => [f, 0])); for (const ch of app.state) cnt[ch]++;
  const countsOk = FACES.every(f => cnt[f] === 9);
  $('#counts').innerHTML = FACES.map(f => `<div class="${cnt[f] !== 9 ? 'off' : ''}"><i style="background:${PALETTE[f]}"></i>${cnt[f]}</div>`).join('');
  const rows = [[countsOk, 'Each color appears 9 times']];
  if (v.ok) rows.push([true, 'All corners & edges are valid']);
  else v.errors.filter(e => !/color appears/.test(e)).forEach(e => rows.push([false, e]));
  if (!countsOk) FACES.filter(f => cnt[f] !== 9).forEach(f => rows.push([false, `${PALETTE_NAME[f]} appears ${cnt[f]}×, needs 9`]));
  const nFixed = app.changed.filter(Boolean).length;
  if (nFixed) rows.push(['i', `Auto-corrected ${nFixed} misread sticker${nFixed > 1 ? 's' : ''} using cube rules <span class="key fixed"></span>`]);
  if (app.lightShift > 8) rows.push(['i', 'Evened out lighting / white-balance changes between faces']);
  app.rot.forEach((r, fi) => { if (r) rows.push(['i', `${PALETTE_NAME[FACES[fi]]} face was scanned rotated ${r * 90}° — fixed`]); });
  if (app.mirror) rows.push(['i', 'Mirrored color scheme detected (red/orange swapped) — adjusted']);
  const nUnsure = app.unsure.filter(Boolean).length;
  if (nUnsure) rows.push(['w', `${nUnsure} sticker${nUnsure > 1 ? 's' : ''} hard to read — please check <span class="key low"></span>`]);
  $('#vlist').innerHTML = rows.map(([ok, t]) => `<div class="check"><span class="ck ${ok === 'w' ? 'w' : ok === 'i' ? 'i' : ok ? 'y' : 'b'}">${ok === 'w' ? '!' : ok === 'i' ? 'i' : ok ? '✓' : '✕'}</span><span>${t}</span></div>`).join('');
  $('#autofix').hidden = v.ok || !app.samples;
  $('#solveBtn').disabled = !v.ok;
  $('#reconInfo').textContent = app.samples && app.reconMs != null ? `Checked 4,139 scan orientations + lighting correction on-device in ${app.reconMs} ms.` : '';
}
$('#rescan').addEventListener('click', () => resetScan());
function resetScan() { app.scans = Array(6).fill(null); app.cur = 0; app.locks = {}; setMirroredScheme(false); unlockWhiteBalance(); track = null; lastCaptureAt = -1e9; go('scan'); }

/* ---------------- Solver worker ---------------- */
const worker = new Worker(new URL('solver/worker.js', document.baseURI));
let solverReady = false, solveId = 0;
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'ready') { solverReady = true; $('#solverStatus').textContent = `Solver ready (warm-up ${m.initMs} ms).`; }
  if (m.type === 'solution' && m.id === solveId) onSolved(m.solution, m.ms);
  if (m.type === 'error') { $('#solverStatus').textContent = `Solver error: ${m.message}`; $('#solveBtn').disabled = false; }
};
worker.onerror = () => { $('#solverStatus').textContent = 'Solver failed to load.'; };
$('#solveBtn').addEventListener('click', () => {
  $('#solveBtn').disabled = true;
  $('#solverStatus').textContent = solverReady ? 'Solving…' : 'Preparing solver (first time takes a few seconds)…';
  worker.postMessage({ id: ++solveId, state: app.state });
});
function onSolved(sol, ms) {
  $('#solveBtn').disabled = false;
  $('#solverStatus').textContent = `Solved in ${ms} ms.`;
  app.solution = parseMoves(sol); app.solveMs = ms; app.step = 0;
  app.verified = new Set(); app.failed = new Set();
  app.states = [app.state]; app.solution.forEach(m => app.states.push(applyMove(app.states.at(-1), m)));
  if (app.states.at(-1) !== SOLVED) { $('#solverStatus').textContent = 'Solver returned an unexpected result. Please rescan.'; return; }
  $('#verifyOn').checked = false; stopCamera();
  enableStep('solve'); go('solve');
  cube3d().setState(app.states[0]).then(() => cube3d().showHint(app.solution[0]));
  resetVerify();
  askCamera();
}
function askCamera() {
  const d = $('#camAsk');
  if (d.showModal) d.showModal(); else d.setAttribute('open', '');
}
function answerCamera(yes) {
  const d = $('#camAsk'); d.close ? d.close() : d.removeAttribute('open');
  $('#verifyOn').checked = yes;
  $('#verifyOn').dispatchEvent(new Event('change'));
  speakMove();
}
$('#camYes').addEventListener('click', () => answerCamera(true));
$('#camNo').addEventListener('click', () => answerCamera(false));
$('#camAsk').addEventListener('cancel', (e) => { e.preventDefault(); answerCamera(false); });

/* ---------------- Solve: guidance ---------------- */
let _c3 = null; const cube3d = () => (_c3 ||= new Cube3D($('#stage')));
const speedMs = () => [800, 560, 400, 260, 150][+$('#speed').value - 1];
let playing = null;
const SAY = {
  R:  ['Right side', 'push <span class="dir">UP ↑</span>', 'away from you'],
  "R'": ['Right side', 'pull <span class="dir">DOWN ↓</span>', 'toward you'],
  L:  ['Left side', 'pull <span class="dir">DOWN ↓</span>', 'toward you'],
  "L'": ['Left side', 'push <span class="dir">UP ↑</span>', 'away from you'],
  U:  ['Top layer', 'swipe <span class="dir">LEFT ←</span>', ''],
  "U'": ['Top layer', 'swipe <span class="dir">RIGHT →</span>', ''],
  D:  ['Bottom layer', 'swipe <span class="dir">RIGHT →</span>', ''],
  "D'": ['Bottom layer', 'swipe <span class="dir">LEFT ←</span>', ''],
  F:  ['Front face', 'turn <span class="dir">CLOCKWISE ↻</span>', 'like a steering wheel to the right'],
  "F'": ['Front face', 'turn <span class="dir">COUNTER-CLOCKWISE ↺</span>', 'like a steering wheel to the left'],
  B:  ['Back face', 'turn so its top goes <span class="dir">LEFT ←</span>', 'counter-clockwise as seen from the front'],
  "B'": ['Back face', 'turn so its top goes <span class="dir">RIGHT →</span>', 'clockwise as seen from the front'],
};
function describe(m) {
  const base = m[0], dbl = m[1] === '2';
  const [part, how, extra] = SAY[dbl ? base : m];
  const center = PALETTE_NAME[base];
  const say = dbl ? `${part}: turn <span class="dir">TWICE ⟳ 180°</span>` : `${part}: ${how}`;
  const sub = dbl ? `${center} center side · half turn — either direction works`
                  : `${center} center side · ¼ turn${extra ? ` · ${extra}` : ''}`;
  return { say, sub, plain: `${m}. ${(dbl ? `${part}, turn twice` : `${part}, ${how}`).replace(/<[^>]+>/g, '').replace(/[↑↓←→↻↺⟳]/g, '').replace(/\s+/g, ' ')}` };
}
function moveIcon(m, state) {
  const base = m[0], dbl = m[1] === '2', prime = m[1] === "'";
  const front = faceOf(state, 'F');
  const inLayer = (i) => { const r = Math.floor(i / 3), c = i % 3;
    return base === 'R' ? c === 2 : base === 'L' ? c === 0 : base === 'U' ? r === 0 : base === 'D' ? r === 2 : true; };
  const back = base === 'B';
  let cells = '';
  front.forEach((f, i) => { const r = Math.floor(i / 3), c = i % 3; const on = inLayer(i) && !back;
    cells += `<rect x="${10 + c * 34}" y="${10 + r * 34}" width="30" height="30" rx="5" fill="${PALETTE[f]}" opacity="${on ? 1 : back ? 0.22 : 0.28}"/>`; });
  const col = (c) => 25 + c * 34, row = (r) => 25 + r * 34;
  const up = (x) => `M${x} 108 L${x} 12`, down = (x) => `M${x} 12 L${x} 108`;
  const left = (y) => `M108 ${y} L12 ${y}`, right = (y) => `M12 ${y} L108 ${y}`;
  const dirUp = (base === 'R' && !prime) || (base === 'L' && prime);
  const dirLeft = (base === 'U' && !prime) || (base === 'D' && prime) || (base === 'B' && !prime);
  let path;
  if (base === 'R' || base === 'L') { const x = col(base === 'R' ? 2 : 0); path = dbl ? up(x) : dirUp ? up(x) : down(x); }
  else if (base === 'U' || base === 'D') { const y = row(base === 'U' ? 0 : 2); path = dbl ? left(y) : dirLeft ? left(y) : right(y); }
  else if (base === 'F') path = (dbl || !prime) ? 'M60 14 A46 46 0 1 1 14 60' : 'M60 14 A46 46 0 1 0 106 60';
  else path = dirLeft || dbl ? 'M106 22 Q60 -6 14 22' : 'M14 22 Q60 -6 106 22';
  const id = 'ah' + Math.random().toString(36).slice(2, 7);
  return `<svg viewBox="0 0 120 120" role="img" aria-label="${m}">
    <defs><marker id="${id}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3.2" markerHeight="3.2" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#ffd23f"/></marker></defs>
    <rect x="4" y="4" width="112" height="112" rx="12" fill="#0b0b0b" ${back ? 'stroke="#ffd23f" stroke-dasharray="6 5" stroke-width="2"' : ''}/>
    ${cells}
    ${back ? '<text x="60" y="72" text-anchor="middle" font-size="15" font-weight="800" fill="#ffd23f" font-family="system-ui">BACK</text>' : ''}
    <path d="${path}" fill="none" stroke="#000" stroke-opacity=".55" stroke-width="13" stroke-linecap="round"/>
    <path d="${path}" fill="none" stroke="#ffd23f" stroke-width="7" stroke-linecap="round" marker-end="url(#${id})"/>
    ${dbl ? '<g><circle cx="98" cy="98" r="15" fill="#ffd23f"/><text x="98" y="104" text-anchor="middle" font-size="15" font-weight="900" fill="#111" font-family="system-ui">×2</text></g>' : ''}
  </svg>`;
}
function holdIcon() {
  return `<svg viewBox="0 0 40 40"><path d="M20 3 L36 11 L20 19 L4 11 Z" fill="${PALETTE.U}" stroke="#111"/><path d="M4 11 L20 19 L20 37 L4 29 Z" fill="${PALETTE.F}" stroke="#111"/><path d="M20 19 L36 11 L36 29 L20 37 Z" fill="${PALETTE.R}" stroke="#111"/></svg>`;
}
function renderSolve() {
  const n = app.solution.length, done = app.step >= n;
  if (done && app.screen === 'solve' && stream) stopCamera();
  $('#holdIcon').innerHTML = holdIcon();
  $('#holdFront').textContent = PALETTE_NAME.F; $('#holdTop').textContent = PALETTE_NAME.U;
  $('#stMoves').textContent = n; $('#stTime').textContent = `${app.solveMs}ms`; $('#stLeft').textContent = Math.max(0, n - app.step);
  $('#stStep').textContent = `Move ${Math.min(app.step + 1, n)} of ${n}`;
  $('#progBar').style.width = `${n ? (app.step / n) * 100 : 100}%`;
  $('#moves').innerHTML = app.solution.map((m, i) =>
    `<button type="button" class="mv ${i < app.step ? 'done' : ''} ${i === app.step ? 'now' : ''} ${app.verified.has(i) ? 'ok' : ''} ${app.failed.has(i) ? 'bad' : ''}" data-i="${i}">${m}</button>`).join('');
  $('#solvedBanner').hidden = !done;
  $('#moveBox').hidden = done;
  $('#holdbar').hidden = done;
  $('#solvedTxt').textContent = n ? `${n} moves${app.verified.size ? ` · ${app.verified.size} checked by camera` : ''}` : 'It was already solved!';
  const verifyOn = $('#verifyOn').checked;
  $('#verifyBox').hidden = done || !verifyOn;
  $('#play').hidden = verifyOn;
  $('#next').title = verifyOn ? 'Mark as done without waiting for the camera check' : 'Next move';
  if (done) { stopPlay(); _c3?.clearHint(); return; }
  const m = app.solution[app.step], d = describe(m);
  $('#bigMove').textContent = m;
  $('#mcSay').innerHTML = d.say;
  $('#mcSub').textContent = d.sub;
  $('#mcIcon').innerHTML = moveIcon(m, app.states[app.step]);
  $('#upNext').innerHTML = app.solution.slice(app.step + 1, app.step + 4).map(x => `<span class="chip">${x}</span>`).join('') || '<span class="muted small">last move!</span>';
  $('#prev').disabled = app.step === 0;
  const card = $('#movecard'); card.classList.remove('pop'); void card.offsetWidth; card.classList.add('pop');
}
function speakMove() {
  if (!$('#voiceOn').checked || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const t = app.step < app.solution.length ? describe(app.solution[app.step]).plain : 'Cube solved!';
  speechSynthesis.speak(new SpeechSynthesisUtterance(t));
}
function stepTo(k, animate = true) {
  k = Math.max(0, Math.min(app.solution.length, k));
  if (k === app.step) return;
  const c3 = cube3d(); c3.clearHint();
  const p = animate && Math.abs(k - app.step) === 1
    ? c3.move(k > app.step ? app.solution[app.step] : invertMove(app.solution[k]), speedMs())
    : c3.setState(app.states[k]);
  app.step = k; renderSolve(); resetVerify(); speakMove();
  p.then(() => { if (app.step === k && k < app.solution.length) c3.showHint(app.solution[k]); });
}
$('#next').addEventListener('click', () => stepTo(app.step + 1));
$('#prev').addEventListener('click', () => stepTo(app.step - 1));
$('#showMe').addEventListener('click', () => { if (app.step < app.solution.length) cube3d().demo(app.solution[app.step], speedMs()); });
$('#resetView').addEventListener('click', () => cube3d().resetView());
$('#moves').addEventListener('click', (e) => { const i = e.target.dataset.i; if (i !== undefined) stepTo(+i, false); });
function stopPlay() { clearInterval(playing); playing = null; $('#play').textContent = '▶ Auto-play'; }
$('#play').addEventListener('click', () => {
  if (playing) return stopPlay();
  $('#play').textContent = '❚❚ Pause';
  playing = setInterval(() => (app.step < app.solution.length ? stepTo(app.step + 1) : stopPlay()), speedMs() + 900);
});
$('#verifyOn').addEventListener('change', async () => {
  stopPlay();
  if ($('#verifyOn').checked) { placeVerifyCam(); if (!stream) await startCamera(); $('#vcamHolder .btn')?.remove(); }
  else if (app.screen === 'solve') stopCamera();
  renderSolve(); resetVerify();
});
$('#again').addEventListener('click', resetScan);
$('#vRescan').addEventListener('click', resetScan);
document.addEventListener('keydown', (e) => {
  if (app.screen !== 'solve' || e.target.closest('input, textarea, select')) return;
  if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); stepTo(app.step + 1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); stepTo(app.step - 1); }
  else if (e.key.toLowerCase() === 's') $('#showMe').click();
});

/* ---------------- Move verification (camera) ---------------- */
let vTrack = null, vCheck = null;
function placeVerifyCam() {
  if (app.screen !== 'solve') return;
  const holder = $('#vcamHolder');
  if ($('#verifyOn').checked) {
    holder.prepend($('#camInner')); resumeVideo(); requestAnimationFrame(() => fitCam(true));
    if (!stream && !holder.querySelector('.btn')) {
      const b = document.createElement('button'); b.className = 'btn primary'; b.type = 'button'; b.textContent = 'Start camera';
      b.style.cssText = 'position:absolute;inset:0;margin:auto;width:max-content;height:max-content;z-index:2';
      b.addEventListener('click', async () => { await startCamera(); if (stream) b.remove(); });
      holder.appendChild(b);
    }
  }
}
const q = (m) => (m[1] === "'" ? 3 : m[1] === '2' ? 2 : 1);
const fromQ = (f, n) => [null, f, f + '2', f + "'"][((n % 4) + 4) % 4];
function computeCheck() {
  const m = app.solution[app.step], before = app.states[app.step], after = app.states[app.step + 1];
  const wrongs = [m[0], m[0] + "'", m[0] + '2'].filter(x => x !== m).map(w => ({ m: w, st: applyMove(before, w) }));
  for (const f of ['F', 'U', 'R', 'L', 'D', 'B']) {
    const e = faceOf(after, f).join('');
    if (e !== faceOf(before, f).join('') && wrongs.every(w => faceOf(w.st, f).join('') !== e)) return { f, m, before, after, wrongs };
  }
  for (const f of ['F', 'U', 'R', 'L', 'D', 'B']) if (faceOf(after, f).join('') !== faceOf(before, f).join('')) return { f, m, before, after, wrongs };
  return { f: 'F', m, before, after, wrongs };
}
function paintGrid(el, faces, bad = []) {
  el.innerHTML = Array.from({ length: 9 }, (_, i) => `<i class="${bad.includes(i) ? 'x' : ''}" style="${faces && faces[i] ? `background:${PALETTE[faces[i]]}` : ''}"></i>`).join('');
}
function setV(cls, txt, msg, showActions = false) {
  const st = $('#vstat'); st.className = `vstat ${cls}`; st.textContent = txt;
  if ($('#vmsg').innerHTML !== msg) $('#vmsg').innerHTML = msg;
  $('#vActions').hidden = !showActions;
}
function howToHold(f) { const o = FACE_INFO[f]; return `<b>${PALETTE_NAME[f]}</b> center facing the camera, <b>${o.top}</b> on top`; }
function resetVerify() {
  vTrack = null;
  if (app.step >= app.solution.length) return;
  vCheck = computeCheck();
  paintGrid($('#vExp'), faceOf(vCheck.after, vCheck.f));
  paintGrid($('#vSeen'), null);
  $('#vExpLbl').textContent = `Expected (${PALETTE_NAME[vCheck.f]})`;
  const back = vCheck.f !== 'F' ? ' Then turn back to green-front.' : '';
  setV('wait', 'Waiting', `After <b>${vCheck.m}</b>, show ${howToHold(vCheck.f)}.${back}`);
}
function handleVerify(det, now) {
  if (!vCheck || app.step >= app.solution.length) return;
  if (!det.found) { vTrack = null; return; }
  // lighting-compensated reading, anchored on the expected face's center color
  const seen = classifyFace(det.stickers.map(s => s.rgb), app.centroids, vCheck.f);
  const centerIsRight = faceDistanceToCenter(det.stickers[4].rgb) === vCheck.f;
  const key = seen.join('');
  if (!vTrack || vTrack.key !== key) { vTrack = { key, since: now }; setV('check', 'Checking…', $('#vmsg').innerHTML); paintGrid($('#vSeen'), seen); return; }
  if (now - vTrack.since < 450 || vTrack.handled) return;
  const exp = faceOf(vCheck.after, vCheck.f);
  paintGrid($('#vSeen'), seen);
  if (!centerIsRight) { setV('wait', 'Wrong side', `Show ${howToHold(vCheck.f)}.`); return; }
  if (key === exp.join('')) {
    vTrack.handled = true;
    app.verified.add(app.step); app.failed.delete(app.step);
    setV('ok', 'Correct ✓', 'Nice! Next move…');
    navigator.vibrate?.(40);
    setTimeout(() => stepTo(app.step + 1), 500);
    return;
  }
  if (key === faceOf(vCheck.before, vCheck.f).join('')) { setV('wait', 'Waiting', `Do <b>${vCheck.m}</b> — ${describe(vCheck.m).say}.`); return; }
  const w = vCheck.wrongs.find(x => faceOf(x.st, vCheck.f).join('') === key);
  const bad = exp.map((c, i) => (c !== seen[i] ? i : -1)).filter(i => i >= 0);
  paintGrid($('#vExp'), exp, bad);
  if (w) {
    if (!app.failed.has(app.step)) { app.failed.add(app.step); renderSolve(); }
    const fix = fromQ(vCheck.m[0], q(vCheck.m) - q(w.m));
    setV('bad', 'Wrong way', `You did <b>${w.m}</b> instead of <b>${vCheck.m}</b>. To fix: <b>${fix}</b> — ${describe(fix).say}.`);
  } else if (now - vTrack.since > 1500) {
    if (!app.failed.has(app.step)) { app.failed.add(app.step); renderSolve(); }
    setV('bad', 'Mismatch', `${bad.length} sticker${bad.length > 1 ? 's' : ''} don't match. Undo your last turn, check lighting, or rescan.`, true);
  }
}
// Which face's center color is this sticker closest to (no lighting assumption)?
function faceDistanceToCenter(rgb) {
  const l = rgbToLab(rgb); let best = null, bd = Infinity;
  for (const f in app.centroids) { const c = app.centroids[f]; const d = Math.hypot(0.3 * (l[0] - c[0]), l[1] - c[1], l[2] - c[2]); if (d < bd) { bd = d; best = f; } }
  return best;
}

/* ---------------- Detection mode ---------------- */
function setMode(m) {
  app.mode = m; track = null;
  document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  $('#warn').textContent = '';
}
$('#modeSeg').addEventListener('click', (e) => { const m = e.target.dataset.m; if (m) setMode(m); });
$('#warn').addEventListener('click', (e) => { if (e.target.id === 'toGrid') setMode('grid'); if (e.target.id === 'forceOk') { forceOk = true; wrongSince = 0; $('#warn').innerHTML = ''; } });

/* ---------------- Boot ---------------- */
renderScan();
tick();
navigator.permissions?.query({ name: 'camera' }).then(p => { if (p.state === 'granted') startCamera(); }).catch(() => {});
