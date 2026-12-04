import * as THREE from 'three';
import { TrackballControls } from 'three/addons/controls/TrackballControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { PLYExporter } from 'three/addons/exporters/PLYExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cleanFaces, fixNonManifoldEdges, fixOrientation, removeSmallComponents, findBoundaryLoops, repairMesh } from './repair.js';
document.getElementById('optFrag').addEventListener('change', () => { if (state.current && !state.repaired) analyzeHoles(); });
import { createBrokenSample } from './sample.js';

const $ = (id) => document.getElementById(id);
const view = $('view');

// ---------- Sahne ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
view.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0f1115);
// Marjin & Kole içinden açılınca temayı izle (açık/koyu)
const syncTheme = () => scene.background.set(document.documentElement.dataset.theme === 'light' ? 0xe6ebf2 : 0x0f1115);
new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
syncTheme();
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
const controls = new TrackballControls(camera, renderer.domElement);
controls.rotateSpeed = 3.0; controls.zoomSpeed = 1.6; controls.panSpeed = 0.9; controls.staticMoving = true;
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());
scene.add(new THREE.HemisphereLight(0xffffff, 0x50555f, 1.5));
const sun = new THREE.DirectionalLight(0xffffff, 1.7);
camera.add(sun); sun.position.set(0.3, 0.5, 1);
scene.add(camera);
function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); controls.handleResize();
}
new ResizeObserver(resize).observe(view);
resize();
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

// ---------- Durum ----------
const state = { name: 'model', original: null, current: null, mesh: null, loopLines: null, loops: [], frame: null, center: null, radius: 1, repaired: false };
const status = (t) => { $('status').textContent = t; };
const fmt = (n) => n.toLocaleString('tr-TR');

// { pos, col, index } → sahnedeki mesh
function showMesh(data) {
  if (state.mesh) { scene.remove(state.mesh); state.mesh.geometry.dispose(); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(data.pos, 3));
  if (data.col) g.setAttribute('color', new THREE.BufferAttribute(data.col, 3));
  g.setIndex(new THREE.BufferAttribute(data.index, 1));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  state.mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
    color: data.col ? 0xffffff : 0xd9d3c5, vertexColors: !!data.col, roughness: 0.55, side: THREE.DoubleSide,
  }));
  scene.add(state.mesh);
  state.current = data;
}

function loadGeometry(geom, name) {
  for (const k of Object.keys(geom.attributes)) if (k !== 'position' && k !== 'color') geom.deleteAttribute(k);
  if (geom.attributes.color && geom.attributes.color.itemSize === 4) {
    const c4 = geom.attributes.color, c3 = new Float32Array(c4.count * 3);
    for (let i = 0; i < c4.count; i++) { c3[i * 3] = c4.getX(i); c3[i * 3 + 1] = c4.getY(i); c3[i * 3 + 2] = c4.getZ(i); }
    geom.setAttribute('color', new THREE.BufferAttribute(c3, 3));
  }
  const rawVerts = geom.index ? geom.attributes.position.count : geom.attributes.position.count;
  const g = mergeVertices(geom, 1e-4); // çift noktaları birleştir
  if (!g.index || g.index.count < 3) throw new Error('modelde üçgen yok');
  const data = {
    pos: new Float32Array(g.attributes.position.array),
    col: g.attributes.color ? new Float32Array(g.attributes.color.array) : null,
    index: new Uint32Array(g.index.array),
  };
  state.original = data;
  state.welded = geom.index ? 0 : rawVerts - data.pos.length / 3;
  state.name = name.replace(/\.(stl|ply|obj|3mf)$/i, '');
  state.repaired = false;
  showMesh(data);
  const bs = state.mesh.geometry.boundingSphere;
  state.center = bs.center.clone(); state.radius = bs.radius;
  state.frame = computeJawFrame(data.pos, data.index);
  camera.near = bs.radius / 500; camera.far = bs.radius * 50; camera.updateProjectionMatrix();
  setView('top');
  $('modelInfo').textContent = `${name} · ${fmt(data.index.length / 3)} üçgen${data.col ? ' · renkli' : ''}`;
  $('repair').disabled = false; $('export').disabled = false; $('undo').disabled = true;
  $('stats').innerHTML = '';
  analyzeHoles();
}

// ---------- Delik önizleme ----------
function analyzeHoles() {
  const d = state.current;
  const nV = d.pos.length / 3;
  // Ters üçgenler ve hatalı kenarlar sahte "delik" gibi görünmesin diye önce bir kopyada düzelt
  let F = cleanFaces(d.pos, Array.from(d.index)).F;
  F = fixNonManifoldEdges(d.pos, F, nV).F;
  // Onarımla aynı sırada: silinecek kopuk parçaların kenarları "delik" diye gösterilmesin
  state.fragments = 0;
  if ($('optFrag').checked) { const r = removeSmallComponents(F, nV); F = r.F; state.fragments = r.removedParts; }
  F = fixOrientation(F, nV).F;
  state.loops = findBoundaryLoops(d.pos, F, nV);
  let lp = -1; state.outer = -1;
  state.loops.forEach((l, i) => { if (l.perimeter > lp) { lp = l.perimeter; state.outer = i; } });
  drawLoops();
}
function drawLoops() {
  if (state.loopLines) { scene.remove(state.loopLines); state.loopLines.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); }
  const max = Number($('maxPerim').value);
  const grp = new THREE.Group();
  const P = state.current.pos;
  let fill = 0, skip = 0;
  state.loops.forEach((l, i) => {
    const outer = i === state.outer;
    const ok = !outer && l.simple && l.perimeter <= max;
    if (!outer) ok ? fill++ : skip++;
    const pts = l.verts.map((v) => new THREE.Vector3(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]));
    const curve = new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0);
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, Math.min(2000, pts.length * 2), outer ? 0.04 : 0.07, 5, true),
      new THREE.MeshBasicMaterial({ color: outer ? 0x7a8190 : ok ? 0x3ecf8e : 0xf0b429, depthTest: outer }),
    );
    tube.renderOrder = outer ? 0 : 5;
    grp.add(tube);
  });
  state.loopLines = grp;
  scene.add(grp);
  const holes = state.loops.length - (state.outer >= 0 ? 1 : 0);
  const frag = !state.repaired && state.fragments ? ` Ayrıca ${state.fragments} kopuk küçük parça silinecek.` : '';
  $('holeInfo').textContent = (state.repaired
    ? (holes ? `Onarımdan sonra ${holes} delik kaldı (sınırdan büyük olanlar).` : 'Hiç delik kalmadı. ✓')
    : holes ? `${holes} delik bulundu: ${fill} doldurulacak, ${skip} dokunulmayacak.` : 'Delik bulunamadı. ✓') + frag;
}
$('maxPerim').addEventListener('input', (e) => { $('maxPerimVal').textContent = e.target.value + ' mm'; if (state.current) drawLoops(); });

// ---------- Onarım ----------
$('repair').addEventListener('click', async () => {
  if (!state.original) return;
  status('Onarılıyor…');
  $('repair').disabled = true;
  await new Promise((r) => setTimeout(r, 30));
  const t0 = performance.now();
  const src = state.original;
  const res = repairMesh(src.pos, src.col, src.index, {
    maxHolePerimeter: Number($('maxPerim').value),
    removeFragments: $('optFrag').checked,
    fixOrient: $('optOrient').checked,
    fixNonManifold: $('optNM').checked,
  });
  showMesh(res);
  state.repaired = true;
  analyzeHoles();
  const r = res.report;
  const rows = [
    ['Doldurulan delik', r.holesFilled],
    ['Dokunulmayan delik', r.holesSkipped],
    ['Eklenen üçgen', r.filledTris],
    ['Silinen kopuk parça', r.fragments ?? '—'],
    ['Düzeltilen ters üçgen', r.flipped ?? '—'],
    ['Silinen hatalı kenar üçgeni', r.nonManifold ?? '—'],
    ['Silinen bozuk/yinelenen üçgen', r.degenerate + r.duplicate],
    ['Birleştirilen çift nokta', state.welded],
    ['Toplam üçgen', fmt(r.triangles)],
  ];
  $('stats').innerHTML = rows.map(([k, v]) => `<span>${k}</span><span class="${v && v !== '—' && k !== 'Toplam üçgen' && k !== 'Dokunulmayan delik' ? 'good' : ''}">${typeof v === 'number' ? fmt(v) : v}</span>`).join('');
  $('repair').disabled = false; $('undo').disabled = false;
  $('modelInfo').textContent = `${state.name} · ${fmt(r.triangles)} üçgen (onarıldı)`;
  status(`Onarım bitti (${((performance.now() - t0) / 1000).toFixed(1)} sn): ${r.holesFilled} delik dolduruldu.`);
});
$('undo').addEventListener('click', () => {
  if (!state.original) return;
  showMesh(state.original);
  state.repaired = false;
  analyzeHoles();
  $('stats').innerHTML = '';
  $('undo').disabled = true;
  $('modelInfo').textContent = `${state.name} · ${fmt(state.original.index.length / 3)} üçgen`;
  status('Orijinal modele dönüldü.');
});

// ---------- Görünüm ----------
function computeJawFrame(pos, index) {
  const n = pos.length / 3, step = Math.max(1, Math.floor(n / 60000));
  let mx = 0, my = 0, mz = 0, cnt = 0;
  for (let i = 0; i < n; i += step) { mx += pos[i * 3]; my += pos[i * 3 + 1]; mz += pos[i * 3 + 2]; cnt++; }
  mx /= cnt; my /= cnt; mz /= cnt;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i += step) {
    const d = [pos[i * 3] - mx, pos[i * 3 + 1] - my, pos[i * 3 + 2] - mz];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a][b] += d[a] * d[b];
  }
  const { vals, vecs } = jacobiEigen(C);
  const order = [0, 1, 2].sort((a, b) => vals[a] - vals[b]);
  const occ = new THREE.Vector3(...vecs[order[0]]).normalize();
  const long = new THREE.Vector3(...vecs[order[2]]).normalize();
  const sum = new THREE.Vector3(), A = new THREE.Vector3(), B = new THREE.Vector3(), Cc = new THREE.Vector3();
  for (let t = 0; t < index.length; t += 3 * step) {
    A.fromArray(pos, index[t] * 3); B.fromArray(pos, index[t + 1] * 3); Cc.fromArray(pos, index[t + 2] * 3);
    sum.add(B.sub(A).cross(Cc.sub(A)));
  }
  if (sum.dot(occ) < 0) occ.negate();
  const front = new THREE.Vector3().crossVectors(occ, long).normalize();
  const right = new THREE.Vector3().crossVectors(front, occ).normalize();
  return { occ, front, right };
}
function jacobiEigen(M) {
  const a = M.map((r) => r.slice()), v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] ** 2;
    if (off < 1e-18) break;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-30) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
    }
  }
  return { vals: [a[0][0], a[1][1], a[2][2]], vecs: [0, 1, 2].map((j) => [v[0][j], v[1][j], v[2][j]]) };
}
function setView(name) {
  if (!state.mesh) return;
  const { occ, front, right } = state.frame;
  const c = state.center, D = state.radius * 2.4;
  const views = {
    top: [occ, front], bottom: [occ.clone().negate(), front], front: [front, occ], back: [front.clone().negate(), occ],
    left: [right.clone().negate(), occ], right: [right, occ],
  };
  const [dir, up] = views[name] || views.top;
  controls.target.copy(c);
  camera.position.copy(c).addScaledVector(dir, D);
  camera.up.copy(up); camera.lookAt(c); controls.update();
}
for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => setView(b.dataset.view));
const raycaster = new THREE.Raycaster();
renderer.domElement.addEventListener('dblclick', (e) => {
  if (!state.mesh) return;
  const rect = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
  const hit = raycaster.intersectObject(state.mesh)[0];
  if (!hit) return;
  const off = new THREE.Vector3().subVectors(hit.point, controls.target);
  controls.target.add(off); camera.position.add(off); camera.position.lerp(controls.target, 0.35); controls.update();
});

// ---------- Dosya ----------
function groupToGeometry(group) {
  group.updateMatrixWorld(true);
  const parts = [];
  group.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes.position) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld); parts.push(g);
  });
  if (!parts.length) throw new Error('dosyada 3B yüzey bulunamadı');
  const allColor = parts.every((g) => g.attributes.color && g.attributes.color.itemSize === 3);
  for (const g of parts) for (const k of Object.keys(g.attributes)) if (k !== 'position' && !(allColor && k === 'color')) g.deleteAttribute(k);
  return parts.length === 1 ? parts[0] : mergeGeometries(parts);
}
async function parseFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (ext === 'stl') return new STLLoader().parse(await file.arrayBuffer());
  if (ext === 'ply') return new PLYLoader().parse(await file.arrayBuffer());
  if (ext === 'obj') return groupToGeometry(new OBJLoader().parse(await file.text()));
  if (ext === '3mf') return groupToGeometry(new ThreeMFLoader().parse(await file.arrayBuffer()));
  if (ext === 'dcm') throw new Error('3Shape .dcm dosyaları şifrelidir; STL veya PLY olarak dışa aktar');
  throw new Error(`.${ext} desteklenmiyor (STL, PLY, OBJ, 3MF)`);
}
async function readFile(file) {
  status(`${file.name} okunuyor…`);
  await new Promise((r) => setTimeout(r, 20));
  try { loadGeometry(await parseFile(file), file.name); status('Model yüklendi. Delikler renkli gösteriliyor; "Onar"a bas.'); }
  catch (err) { status('Dosya açılamadı: ' + err.message); }
}
$('file').addEventListener('change', (e) => { if (e.target.files[0]) readFile(e.target.files[0]); e.target.value = ''; });
$('sample').addEventListener('click', () => { loadGeometry(createBrokenSample(), 'ornek-bozuk.stl'); status('Örnek bozuk model: 3 delik, 2 kopuk parça, ters üçgenler.'); });
view.addEventListener('dragover', (e) => { e.preventDefault(); $('drop').style.display = 'flex'; });
view.addEventListener('dragleave', () => { $('drop').style.display = 'none'; });
view.addEventListener('drop', (e) => { e.preventDefault(); $('drop').style.display = 'none'; if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]); });

// ---------- Kaydet ----------
function exportModel(format) {
  const mesh = state.mesh;
  if (format === 'stl') return new Blob([new STLExporter().parse(mesh, { binary: true })], { type: 'model/stl' });
  if (format === 'ply') return new Blob([new PLYExporter().parse(mesh, () => {}, { binary: true, excludeAttributes: ['normal'] })], { type: 'application/octet-stream' });
  if (format === 'obj') return new Blob([new OBJExporter().parse(mesh)], { type: 'text/plain' });
  throw new Error('bilinmeyen format');
}
$('export').addEventListener('click', () => {
  if (!state.mesh) return;
  const f = $('format').value;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(exportModel(f));
  a.download = `${state.name}${state.repaired ? '_temiz' : ''}.${f}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  status(`${a.download} indirildi.`);
});

window.__app = { state, loadGeometry, parseFile, exportModel, THREE };
