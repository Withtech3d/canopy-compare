import * as THREE from 'three';
import { OrbitControls } from './lib/OrbitControls.js';
import { RoomEnvironment } from './lib/RoomEnvironment.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage'), msg = $('msg');
const revisions = await (await fetch('revisions.json')).json();

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.setScissorTest(true);
stage.prepend(renderer.domElement);

const environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 300);
const controls = new OrbitControls(camera, renderer.domElement);
controls.maxPolarAngle = Math.PI * 0.55;
controls.minDistance = 0.8;
controls.maxDistance = 90;

const hidden = new Set();
let showWelds = false;
let compare = false;
let current = revisions[revisions.length - 1].id;
const loaded = new Map(); // id -> Promise<{scene, groups, welds}>

const decode = (text, Type) => new Type(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer);

function buildScene(data) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe9ecee);
  scene.environment = environment;
  const sun = new THREE.DirectionalLight(0xfff4e2, 2.2);
  sun.position.set(-14, 26, 20);
  scene.add(sun, new THREE.HemisphereLight(0xffffff, 0xd9d2c4, 0.6));
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(70, 50), new THREE.MeshStandardMaterial({ color: 0xd3d8da, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.01;
  scene.add(ground);

  const geometries = data.shapes.map((s) => {
    const raw = decode(s.p, Uint16Array), position = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) position[i] = s.lo[i % 3] + raw[i] * s.sc[i % 3];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(decode(s.m, Int8Array), 3, true));
    g.setIndex(new THREE.BufferAttribute(decode(s.i, s.w === 4 ? Uint32Array : Uint16Array), 1));
    return g;
  });
  // The model is in millimetres with z up; the scene is in metres with y up, centred.
  const root = new THREE.Group();
  root.scale.setScalar(0.001);
  root.rotation.x = -Math.PI / 2;
  root.position.x = -14.2;
  const groups = {}, materials = {};
  for (const b of data.bodies) {
    materials[b.c] ??= new THREE.MeshStandardMaterial({ color: b.c, metalness: 0.45, roughness: 0.34 });
    const mesh = new THREE.Mesh(geometries[b.s], materials[b.c]);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.fromArray(b.x);
    if (!groups[b.g]) root.add((groups[b.g] = new THREE.Group()));
    groups[b.g].add(mesh);
  }
  const welds = new THREE.InstancedMesh(new THREE.SphereGeometry(170, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff4d00, transparent: true, opacity: 0.75 }), data.welds.length);
  data.welds.forEach((w, i) => welds.setMatrixAt(i, new THREE.Matrix4().makeTranslation(...w)));
  root.add(welds);
  scene.add(root);
  return { scene, groups, welds };
}

function load(id) {
  if (!loaded.has(id)) {
    const revision = revisions.find((r) => r.id === id);
    loaded.set(id, fetch(revision.model).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(buildScene)
      .catch((e) => { loaded.delete(id); throw e; }));
  }
  return loaded.get(id);
}

// In compare mode the chosen revision sits beside the one before it (or after it, for the first).
function shownIds() {
  if (!compare) return [current];
  const i = revisions.findIndex((r) => r.id === current);
  const other = i > 0 ? i - 1 : 1;
  return [Math.min(i, other), Math.max(i, other)].map((k) => revisions[k].id);
}

// Panes are stacked on a phone and side by side on a wide screen.
function layout() {
  const w = stage.clientWidth, h = stage.clientHeight, n = compare ? 2 : 1, stacked = w < 700;
  return { w, h, stacked, pw: stacked ? w : w / n, ph: stacked ? h / n : h };
}

let panes = [], queued = false;
function draw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const { h, stacked, pw, ph } = layout();
    camera.aspect = pw / ph;
    camera.updateProjectionMatrix();
    panes.forEach((p, i) => {
      for (const [name, group] of Object.entries(p.groups)) group.visible = !hidden.has(name);
      p.welds.visible = showWelds;
      const x = stacked ? 0 : i * pw, y = stacked ? h - (i + 1) * ph : 0;
      renderer.setViewport(x, y, pw, ph);
      renderer.setScissor(x, y, pw, ph);
      renderer.render(p.scene, camera);
    });
    stage.querySelectorAll('.tag').forEach((t, i) => {
      t.style.left = (stacked ? 0 : i * pw) + 12 + 'px';
      t.style.top = (stacked ? i * ph : 0) + 12 + 'px';
    });
  });
}

let ticket = 0;
async function show() {
  const mine = ++ticket, ids = shownIds();
  for (const b of $('tabs').children) b.setAttribute('aria-pressed', b.dataset.id ? !compare && b.dataset.id === current : compare);
  drawSpecs(ids);
  msg.hidden = false;
  msg.style.display = '';
  msg.textContent = '3D를 불러오는 중이에요';
  try {
    const next = await Promise.all(ids.map(load));
    if (mine !== ticket) return;
    panes = next;
    if (whole) view('all');
    msg.style.display = 'none';
    stage.querySelectorAll('.tag').forEach((t) => t.remove());
    for (const id of ids) {
      const tag = document.createElement('div');
      tag.className = 'tag';
      tag.textContent = revisions.find((r) => r.id === id).name;
      stage.append(tag);
    }
    draw();
  } catch {
    if (mine === ticket) msg.textContent = '3D를 불러오지 못했어요. 새로고침해 주세요.';
  }
}

function drawSpecs(ids) {
  $('specs').replaceChildren(...ids.map((id) => {
    const r = revisions.find((x) => x.id === id), box = document.createElement('section');
    const h = document.createElement('h2'), dl = document.createElement('dl');
    h.textContent = `${r.name}: ${r.title}`;
    for (const [k, v] of Object.entries(r.specs)) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = k;
      dd.textContent = v;
      dl.append(dt, dd);
    }
    box.append(h, dl);
    return box;
  }));
}

// Move the camera along its direction until the whole canopy fits the pane.
function fitAll() {
  const { pw, ph } = layout();
  camera.aspect = pw / ph;
  camera.updateProjectionMatrix();
  const target = new THREE.Vector3(0, 4.6, 0), direction = new THREE.Vector3(-0.62, 0.42, 0.66).normalize();
  const corners = [];
  for (const x of [-14.8, 14.8]) for (const y of [0, 10.2]) for (const z of [-10.2, 10.2]) corners.push(new THREE.Vector3(x, y, z));
  for (let d = 15; d < 90; d += 0.5) {
    camera.position.copy(target).addScaledVector(direction, d);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    if (corners.every((c) => { const q = c.clone().project(camera); return Math.abs(q.x) < 0.95 && Math.abs(q.y) < 0.9; })) break;
  }
  controls.target.copy(target);
}

let whole = true; // still on the untouched whole view, so refit when the pane changes
function view(name) {
  whole = name === 'all';
  if (whole) fitAll();
  else {
    // Close-up views are given around the first column line; move them to the third.
    const v = revisions.find((r) => r.id === current).views[name], dx = 11.7 - 14.2;
    camera.position.set(v[0] + dx, v[1], v[2]);
    controls.target.set(v[3] + dx, v[4], v[5]);
  }
  controls.update();
  draw();
}

for (const r of revisions) {
  const b = document.createElement('button');
  b.dataset.id = r.id;
  b.textContent = r.name;
  b.onclick = () => { current = r.id; compare = false; show(); };
  $('tabs').append(b);
}
if (revisions.length > 1) {
  const b = document.createElement('button');
  b.textContent = '같이 보기';
  b.onclick = () => { compare = !compare; show(); };
  $('tabs').append(b);
}
document.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => view(b.dataset.view)));
document.querySelectorAll('[data-part]').forEach((b) => (b.onclick = () => {
  const part = b.dataset.part, off = !hidden.has(part);
  off ? hidden.add(part) : hidden.delete(part);
  b.setAttribute('aria-pressed', !off);
  draw();
}));
$('welds').onclick = () => { showWelds = !showWelds; $('welds').setAttribute('aria-pressed', showWelds); draw(); };

controls.addEventListener('change', draw);
controls.addEventListener('start', () => { whole = false; });
new ResizeObserver(() => { renderer.setSize(stage.clientWidth, stage.clientHeight, false); whole ? view('all') : draw(); }).observe(stage);
view('all');
show();
