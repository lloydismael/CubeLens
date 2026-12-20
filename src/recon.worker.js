// Runs the valid-cube reconstruction off the main thread (keeps the UI smooth
// on slower phones). Everything stays on the device.
import { classifyCube } from './colors.js';
import { reconstruct } from './reconstruct.js';

self.onmessage = (e) => {
  const { id, samples, locks } = e.data;
  try {
    const t0 = performance.now();
    const raw = classifyCube(samples);
    const r = reconstruct(samples, raw.centroids, { locks, raw: raw.state });
    self.postMessage({ id, r, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
