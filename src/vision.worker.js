// On-device vision worker: receives camera frames as ImageBitmaps and runs
// cube detection off the main thread, so the UI and camera preview stay smooth.
import { detectFace, gridSample } from './detector.js';

let canvas = null, ctx = null;
self.onmessage = (e) => {
  const { bitmap, W, H, id } = e.data;
  try {
    if (!canvas || canvas.width !== W || canvas.height !== H) {
      canvas = new OffscreenCanvas(W, H);
      // sRGB keeps colors consistent on wide-gamut (Display P3) phones such as iPhones
      ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
    }
    ctx.drawImage(bitmap, 0, 0, W, H);
    bitmap.close?.();
    const t0 = performance.now();
    const data = ctx.getImageData(0, 0, W, H, { colorSpace: 'srgb' }).data;
    const det = detectFace(data, W, H);
    det.grid = gridSample(data, W, H);
    det.ms = Math.round(performance.now() - t0);
    self.postMessage({ id, det });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
