// Classic worker: loads the vendored cubejs (MIT) Kociemba two-phase solver.
importScripts('cube.js', 'solve.js');
const t0 = performance.now();
self.Cube.initSolver();
self.postMessage({ type: 'ready', initMs: Math.round(performance.now() - t0) });
self.onmessage = (e) => {
  const { id, state } = e.data;
  try {
    const t = performance.now();
    const solution = self.Cube.fromString(state).solve();
    self.postMessage({ type: 'solution', id, solution, ms: Math.round(performance.now() - t) });
  } catch (err) {
    self.postMessage({ type: 'error', id, message: String(err && err.message || err) });
  }
};
