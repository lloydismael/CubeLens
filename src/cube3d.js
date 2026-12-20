import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SLOTS, MOVE_AXIS, invertMove } from './cube-model.js';
import { PALETTE } from './colors.js';

const AXES = ['x', 'y', 'z'];
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
// Plane basis (u, v) for each rotation axis, with u × v = axis.
const BASIS = [
  [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)],
  [new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)],
  [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)],
];

export class Cube3D {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    // Viewpoint = how the user holds the cube: green front, white top, slightly from above-right
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
    this.home = new THREE.Vector3(4.6, 4.6, 8.0);
    this.camera.position.copy(this.home);
    this.camera.lookAt(0, 0, 0);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enablePan = false; this.controls.enableZoom = false; this.controls.enableDamping = true;
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.6));
    const d = new THREE.DirectionalLight(0xffffff, 1.4); d.position.set(4, 8, 6); this.scene.add(d);
    this.root = new THREE.Group(); this.scene.add(this.root);
    this.hint = new THREE.Group(); this.scene.add(this.hint);
    this.pulse = []; this.hintMove = null;
    this.queue = Promise.resolve();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      const t = performance.now() / 1000;
      this.pulse.forEach(m => { m.material.emissiveIntensity = 0.25 + 0.25 * Math.sin(t * 6); });
      this.hint.children.forEach(o => { if (o.userData.head) o.scale.setScalar(1 + 0.18 * Math.sin(t * 6)); });
      this.controls.update(); this.renderer.render(this.scene, this.camera); requestAnimationFrame(loop);
    };
    loop();
  }
  resize() {
    const w = this.container.clientWidth || 300, h = this.container.clientHeight || 300;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }
  resetView() { this.camera.position.copy(this.home); this.camera.lookAt(0, 0, 0); this.controls.update(); }
  build(state) {
    this.root.clear(); this.pulse = [];
    const body = new THREE.MeshStandardMaterial({ color: 0x0d0d0f, roughness: 0.6 });
    const box = new THREE.BoxGeometry(0.97, 0.97, 0.97);
    const plane = new THREE.PlaneGeometry(0.84, 0.84);
    this.cubies = [];
    const map = new Map();
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      const g = new THREE.Group(); g.position.set(x, y, z);
      g.add(new THREE.Mesh(box, body));
      this.root.add(g); this.cubies.push(g); map.set(`${x},${y},${z}`, g);
    }
    SLOTS.forEach(([p, n], i) => {
      const col = new THREE.Color(PALETTE[state[i]]);
      const mat = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0, roughness: 0.35 });
      const m = new THREE.Mesh(plane, mat);
      m.userData.sticker = true;
      m.position.set(n[0] * 0.49, n[1] * 0.49, n[2] * 0.49);
      m.lookAt(n[0] * 2, n[1] * 2, n[2] * 2);
      map.get(p.join(',')).add(m);
    });
  }
  setState(state) { this.queue = this.queue.then(() => { this.build(state); }); return this.queue; }

  /** Yellow arrow around the layer to turn + pulsing stickers on that layer. */
  showHint(mv) {
    this.clearHint();
    if (!mv || !this.cubies) return;
    this.hintMove = mv;
    const { axis, layer, sign } = MOVE_AXIS[mv[0]];
    const turns = mv[1] === "'" ? -1 : mv[1] === '2' ? 2 : 1;
    const dir = Math.sign(sign * turns);
    this.cubies.filter(c => Math.round(c.position[AXES[axis]]) === layer)
      .forEach(c => c.children.forEach(ch => { if (ch.userData.sticker) this.pulse.push(ch); }));
    const [U, V] = BASIS[axis];
    const E = new THREE.Vector3(); E.setComponent(axis, 1);
    const cam = this.home.clone().normalize();
    const phi = Math.atan2(cam.dot(V), cam.dot(U));
    const span = turns === 2 ? Math.PI * 1.0 : Math.PI * 0.62;
    const R = 2.2, center = E.clone().multiplyScalar(layer * 1.02);
    const pts = [];
    for (let k = 0; k <= 48; k++) {
      const t = phi - span / 2 + (span * k) / 48;
      pts.push(center.clone().addScaledVector(U, Math.cos(t) * R).addScaledVector(V, Math.sin(t) * R));
    }
    if (dir < 0) pts.reverse();
    const mat = new THREE.MeshBasicMaterial({ color: 0xffd23f, depthTest: false, transparent: true, opacity: 0.96 });
    const edge = new THREE.MeshBasicMaterial({ color: 0x111111, depthTest: false, transparent: true, opacity: 0.6 });
    const curve = new THREE.CatmullRomCurve3(pts);
    const tubeBack = new THREE.Mesh(new THREE.TubeGeometry(curve, 64, 0.1, 8), edge); tubeBack.renderOrder = 9;
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 64, 0.065, 8), mat); tube.renderOrder = 10;
    this.hint.add(tubeBack, tube);
    const addHead = (i) => {
      const p = pts[i], q = pts[Math.max(0, i - 3)];
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.5, 18), mat);
      head.position.copy(p); head.renderOrder = 11; head.userData.head = true;
      head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), p.clone().sub(q).normalize());
      this.hint.add(head);
    };
    addHead(pts.length - 1);
    if (turns === 2) addHead(Math.floor(pts.length / 2));
  }
  clearHint() {
    this.hint.clear();
    this.pulse.forEach(m => { m.material.emissiveIntensity = 0; });
    this.pulse = []; this.hintMove = null;
  }
  move(mv, duration = 400) {
    this.queue = this.queue.then(() => new Promise(res => {
      const { axis, layer, sign } = MOVE_AXIS[mv[0]];
      const turns = mv[1] === "'" ? -1 : mv[1] === '2' ? 2 : 1;
      const angle = sign * turns * Math.PI / 2;
      const pivot = new THREE.Group(); this.root.add(pivot);
      const layerCubies = this.cubies.filter(c => Math.round(c.position[AXES[axis]]) === layer);
      layerCubies.forEach(c => pivot.attach(c));
      const t0 = performance.now(), dur = Math.max(1, duration * (turns === 2 ? 1.4 : 1));
      const step = () => {
        const t = Math.min(1, (performance.now() - t0) / dur);
        pivot.rotation[AXES[axis]] = angle * ease(t);
        if (t < 1) return requestAnimationFrame(step);
        pivot.updateMatrixWorld();
        layerCubies.forEach(c => {
          this.root.attach(c);
          c.updateMatrix();
          const e = c.matrix.elements;
          for (let k = 0; k < 16; k++) e[k] = Math.round(e[k]);
          c.matrix.decompose(c.position, c.quaternion, c.scale);
        });
        this.root.remove(pivot);
        res();
      };
      requestAnimationFrame(step);
    }));
    return this.queue;
  }
  /** "Show me": play the move, pause, and undo it — without changing the step. */
  demo(mv, duration = 500) {
    const keep = this.hintMove; this.clearHint();
    this.move(mv, duration * 1.3);
    this.queue = this.queue.then(() => new Promise(r => setTimeout(r, 450)));
    this.move(invertMove(mv), duration * 0.8);
    return this.queue.then(() => keep && this.showHint(keep));
  }
}
