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
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import { estimateAxis, detectMargin, buildCollars, reframeMargin, prepScore } from './margin.js';
import { createSampleGeometry } from './sample.js';
import { buildRidgeGraph, nearestNode, ridgePath, nodePos, pathToRZ } from './iz.js';

const $ = (id) => document.getElementById(id);
const view = $('view');
const COLOR_CAND = 0xf0b429; // tahmin edilen marjin (sarı)
const COLOR_SEL = 0xff4d4f;  // seçilen kesik diş (kırmızı)
const COLOR_FAIL = 0xff9f1a; // seçili ama kole kurulamadı (turuncu)
const COLOR_OK = 0x3ecf8e;   // seçili ve marjini onaylandı (yeşil)

// ---------- Sahne ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
view.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0f1115);
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
camera.position.set(0, -40, 40);
camera.up.set(0, 0, 1);
// Serbest döndürme (yukarı yön kilidi yok): sol sürükle = döndür, sağ sürükle = kaydır, tekerlek = yakınlaştır
const controls = new TrackballControls(camera, renderer.domElement);
controls.rotateSpeed = 3.0;
controls.zoomSpeed = 1.6;
controls.panSpeed = 0.9;
controls.staticMoving = true;
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());
scene.add(new THREE.HemisphereLight(0xffffff, 0x50555f, 1.5));
const sun = new THREE.DirectionalLight(0xffffff, 1.7);
camera.add(sun); sun.position.set(0.3, 0.5, 1);
scene.add(camera);

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
  controls.handleResize();
}
new ResizeObserver(resize).observe(view);
resize();

// ---------- Durum ----------
const state = {
  mesh: null, orig: null, index: null, name: 'model', hasColor: false,
  frame: null, center: null, radius: 1,
  cands: [],            // { seed, axis, margin, selected, refined, tube }
  busy: false, look: 'renk', depth: 0.75, width: 0.5, gumProfile: 'yuvarlak', style: 'indir', // varsayılan biçim "Exocad gibi" (ui.js PROFILES)
};
// Öğrenen marjin modeli (yalnızca bu klasörden; yüklenemezse program kural tabanlı çalışır)
state.model = null;
fetch('./model/marjin-model.json').then((r) => (r.ok ? r.json() : null)).then((m) => { state.model = m; }).catch(() => {});
const status = (t) => { $('status').textContent = t; };
const selected = () => state.cands.filter((c) => c.selected);

// ---------- Model yükleme ----------
function loadGeometry(geom, name) {
  clearCandidates();
  state.midOff = null; // elle numara düzeltmesi yeni taramaya taşınmaz
  if (state.mesh) { scene.remove(state.mesh); state.mesh.geometry.dispose(); }
  if (!geom.attributes.position || geom.attributes.position.count < 3) throw new Error('modelde yüzey bulunamadı');
  for (const k of Object.keys(geom.attributes)) if (k !== 'position' && k !== 'color') geom.deleteAttribute(k);
  if (geom.attributes.color && geom.attributes.color.itemSize === 4) {
    const c4 = geom.attributes.color, c3 = new Float32Array(c4.count * 3);
    for (let i = 0; i < c4.count; i++) { c3[i * 3] = c4.getX(i); c3[i * 3 + 1] = c4.getY(i); c3[i * 3 + 2] = c4.getZ(i); }
    geom.setAttribute('color', new THREE.BufferAttribute(c3, 3));
  }
  const g = fastMergeVertices(geom, 1e-4) || mergeVertices(geom, 1e-4);
  if (!g.index || g.index.count < 3) throw new Error('modelde üçgen yok (yalnızca nokta bulutu olabilir)');
  g.computeVertexNormals();
  g.computeBoundingSphere();
  state.hasColor = !!g.attributes.color;
  const mat = new THREE.MeshStandardMaterial({
    color: state.hasColor ? 0xffffff : 0xd9d3c5, vertexColors: state.hasColor,
    roughness: 0.55, metalness: 0, side: THREE.DoubleSide,
  });
  state.mesh = new THREE.Mesh(g, mat);
  scene.add(state.mesh);
  state.orig = new Float32Array(g.attributes.position.array);
  state.origKeys = null;
  state.origCol = g.attributes.color ? new Float32Array(g.attributes.color.array) : null;
  state.index = new Uint32Array(g.index.array);
  // Renkli taramada her köşenin "macentalığı" (K+M−2Y): dişeti pembesi yüksek; bej diş ve
  // fissürlerdeki kahverengi lekeler düşük kalır. Marjin için renk ipucu.
  state.pink = null;
  computePink();
  state.name = name.replace(/\.(stl|ply|obj|3mf)$/i, '');
  state.fileName = name;
  const bs = g.boundingSphere;
  state.center = bs.center.clone();
  state.radius = bs.radius;
  state.frame = computeJawFrame(state.orig, state.index);
  camera.near = bs.radius / 500; camera.far = bs.radius * 50; camera.updateProjectionMatrix();
  setView('top', true);
  finishLoad(name);
}

// three.js mergeVertices ile birebir aynı sonuç (aynı yuvarlama, aynı köşe sırası), ama metin anahtarı yerine
// sayısal karma tablo kullanır: 700 bin köşelik taramada ~2.5 sn → ~0.1 sn. Desteklenmeyen tipte null döner.
function fastMergeVertices(geom, tolerance) {
  const names = Object.keys(geom.attributes);
  const attrs = names.map((n) => geom.attributes[n]);
  if (attrs.some((a) => !(a.array instanceof Float32Array) || a.normalized || a.isInterleavedBufferAttribute || a.itemSize !== 3)) return null;
  if (Object.keys(geom.morphAttributes || {}).length) return null;
  tolerance = Math.max(tolerance, Number.EPSILON);
  const mult = Math.pow(10, Math.log10(1 / tolerance)), add = tolerance * 0.5 * mult;
  const idx = geom.index ? geom.index.array : null;
  const count = idx ? idx.length : geom.attributes.position.count;
  const L = attrs.length * 3;
  let cap = 1; while (cap < count * 2) cap <<= 1;
  const table = new Int32Array(cap).fill(-1), mask = cap - 1;
  const qStore = new Int32Array(count * L), q = new Int32Array(L);
  const outA = attrs.map(() => new Float32Array(count * 3));
  const newIdx = new Uint32Array(count);
  let next = 0;
  for (let i = 0; i < count; i++) {
    const v = idx ? idx[i] : i;
    let h = 0x811c9dc5;
    for (let a = 0, o = 0; a < attrs.length; a++) {
      const arr = attrs[a].array;
      for (let k = 0; k < 3; k++, o++) { q[o] = ~~(arr[v * 3 + k] * mult + add); h = Math.imul(h ^ q[o], 0x01000193); }
    }
    let slot = (h >>> 0) & mask, found = -1;
    while (table[slot] >= 0) {
      const c = table[slot]; let eq = true;
      for (let o = 0; o < L; o++) if (qStore[c * L + o] !== q[o]) { eq = false; break; }
      if (eq) { found = c; break; }
      slot = (slot + 1) & mask;
    }
    if (found < 0) {
      found = next++; table[slot] = found; qStore.set(q, found * L);
      for (let a = 0; a < attrs.length; a++) { const arr = attrs[a].array, out = outA[a]; out[found * 3] = arr[v * 3]; out[found * 3 + 1] = arr[v * 3 + 1]; out[found * 3 + 2] = arr[v * 3 + 2]; }
    }
    newIdx[i] = found;
  }
  const g = new THREE.BufferGeometry();
  names.forEach((n, a) => g.setAttribute(n, new THREE.BufferAttribute(outA[a].slice(0, next * 3), 3)));
  g.setIndex(new THREE.BufferAttribute(newIdx, 1));
  return g;
}

// Renk ipucu: her köşenin "dişeti pembeliği". Kanlı tarama açıksa doymuş kırmızı (kan) yok sayılır.
function computePink() {
  state.pink = null;
  if (!state.origCol) return;
  {
    const c = state.origCol, n = c.length / 3;
    state.pink = new Float32Array(n);
    // Çok koyu renklerde (renk değiştirmiş kök, metal post, gölge) oran ölçüsü güvenilmez: siyaha yakın
    // kırmızımsı bir ton "dişeti" gibi okunur ve marjin güdüğün ortasına çizilir. Taramanın ortanca
    // parlaklığının %45'inin altında renk ipucu kapatılır, %45–60 arasında kademeli zayıflatılır.
    const L = new Float32Array(n);
    for (let i = 0; i < n; i++) L[i] = c[i * 3] + c[i * 3 + 1] + c[i * 3 + 2];
    const sample = []; for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 20000))) sample.push(L[i]);
    sample.sort((x, y) => x - y);
    const med = sample[sample.length >> 1] || 1;
    for (let i = 0; i < n; i++) {
      const r = c[i * 3], gg = c[i * 3 + 1], b = c[i * 3 + 2];
      let w = Math.min(1, Math.max(0, (L[i] / med - 0.45) / 0.15));
      // Kan: doymuş kırmızı (R, G ve B'nin belirgin üstünde). Dişeti pembesinde mavi de yüksektir.
      // (Koyu kırmızımsı dişeti R≈1.8·G'dir; kan çok daha doygundur: R > 2.6·G.)
      if (state.bloody && r > 2.6 * gg && r > 2.3 * b) w = 0;
      state.pink[i] = w * (r + b - 2 * gg) / (r + gg + b + 1e-6);
    }
  }
}

function finishLoad(name) {
  $('export').disabled = false;
  $('redetect').disabled = false;
  const tris = state.index.length / 3;
  $('modelInfo').textContent = `${name} · ${state.hasColor ? 'renkli' : 'renksiz'} · ${tris.toLocaleString('tr-TR')} üçgen`;
  $('modelInfo').title = name;
  $('modelTag').hidden = false;
  $('empty').hidden = true;
  $('teethHint').textContent = state.hasColor
    ? 'Modelde kesik dişin üstüne tıkla ya da listeden seç.'
    : 'Renksiz tarama: marjin yalnızca şekle göre bulunur, ~1 mm sapabilir. Çizgileri kontrol et (mümkünse renkli PLY kullan).';
  // Çene tipini dosya adından tahmin et (diş numaraları için); kullanıcı değiştirebilir
  if (/lower|alt|mandib/i.test(name)) $('jaw').value = 'lower';
  else if (/upper|üst|ust|maxil/i.test(name)) $('jaw').value = 'upper';
  history.undo = []; history.redo = []; updateHistoryButtons();
  if (!state.skipPredict) predictAll(); // skipPredict: ölçüm aracı yalnızca taramayı yükler
}

// ---------- Çene yönü ve görünümler ----------
// Ana bileşen analizi: en ince eksen = oklüzal yön, en uzun eksen = sağ-sol.
// Model koordinatları değiştirilmez (dışa aktarılan dosya Exocad'de aynı yerde kalır); sadece kamera yönlenir.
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
  // Oklüzal yönün işareti: yüzey normallerinin toplamı dişlerin baktığı tarafı gösterir
  const sum = new THREE.Vector3(), A = new THREE.Vector3(), B = new THREE.Vector3(), Cc = new THREE.Vector3();
  for (let t = 0; t < index.length; t += 3 * step) {
    A.fromArray(pos, index[t] * 3); B.fromArray(pos, index[t + 1] * 3); Cc.fromArray(pos, index[t + 2] * 3);
    sum.add(B.sub(A).cross(Cc.sub(A)));
  }
  if (sum.dot(occ) < 0) occ.negate();
  // Ön yön: U şeklindeki arkın arka ucu geniştir (iki azı kolu), ön ucu (kesiciler) dardır
  const front = new THREE.Vector3().crossVectors(occ, long).normalize();
  const proj = [];
  for (let i = 0; i < n; i += step) {
    const dx = pos[i * 3] - mx, dy = pos[i * 3 + 1] - my, dz = pos[i * 3 + 2] - mz;
    proj.push([dx * front.x + dy * front.y + dz * front.z, dx * long.x + dy * long.y + dz * long.z]);
  }
  proj.sort((a, b) => a[0] - b[0]);
  const band = Math.max(10, Math.floor(proj.length * 0.15));
  const spread = (arr) => { const xs = arr.map((p) => p[1]).sort((a, b) => a - b); return xs[Math.floor(xs.length * 0.95)] - xs[Math.floor(xs.length * 0.05)]; };
  const lowEnd = spread(proj.slice(0, band)), highEnd = spread(proj.slice(-band));
  if (highEnd > lowEnd) front.negate(); // geniş uç arkadadır
  const right = new THREE.Vector3().crossVectors(front, occ).normalize();
  return { occ, front, right };
}

function jacobiEigen(M) {
  const a = M.map((r) => r.slice());
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] ** 2;
    if (off < 1e-18) break;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-30) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
      for (let k = 0; k < 3; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq; }
    }
  }
  return { vals: [a[0][0], a[1][1], a[2][2]], vecs: [0, 1, 2].map((j) => [v[0][j], v[1][j], v[2][j]]) };
}

// Kamera geçişi: konum, hedef ve yukarı yön ~0.45 sn'de yumuşakça değişir
let flight = null;
function flyTo(pos, target, up, ms = 450) {
  flight = { t0: performance.now(), ms, p0: camera.position.clone(), q0: controls.target.clone(), u0: camera.up.clone(), p1: pos.clone(), q1: target.clone(), u1: up.clone().normalize() };
}
function stepFlight() {
  if (!flight) return;
  const t = Math.min(1, (performance.now() - flight.t0) / flight.ms), e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  camera.position.lerpVectors(flight.p0, flight.p1, e);
  controls.target.lerpVectors(flight.q0, flight.q1, e);
  camera.up.lerpVectors(flight.u0, flight.u1, e).normalize();
  camera.lookAt(controls.target);
  if (t >= 1) flight = null;
}
renderer.setAnimationLoop(() => { stepFlight(); if (!flight) controls.update(); renderer.render(scene, camera); });
renderer.domElement.addEventListener('pointerdown', () => { flight = null; }, true);
renderer.domElement.addEventListener('wheel', () => { flight = null; }, { capture: true, passive: true });

// Modeli verilen yönden bakınca ekrana tam sığdıran kamera uzaklığı (gerçek köşe izdüşümlerine göre)
function fitView(dir, up, pad = 1.12) {
  const P = state.orig, n = P.length / 3, step = Math.max(1, Math.floor(n / 30000));
  const r = new THREE.Vector3().crossVectors(up, dir).normalize(), u = new THREE.Vector3().crossVectors(dir, r).normalize();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i += step) {
    const px = P[i * 3], py = P[i * 3 + 1], pz = P[i * 3 + 2];
    const x = px * r.x + py * r.y + pz * r.z, y = px * u.x + py * u.y + pz * u.z, z = px * dir.x + py * dir.y + pz * dir.z;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z > z1) z1 = z;
  }
  const vf = THREE.MathUtils.degToRad(camera.fov) / 2, hf = Math.atan(Math.tan(vf) * camera.aspect);
  const D = Math.max((x1 - x0) / 2 / Math.tan(hf), (y1 - y0) / 2 / Math.tan(vf)) * pad;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  // Hedef: izdüşüm kutusunun ortası, modelin ön yüzü kadar yukarıda
  const zc = state.center.dot(dir);
  const target = r.clone().multiplyScalar(cx).addScaledVector(u, cy).addScaledVector(dir, zc);
  return { target, pos: target.clone().addScaledVector(dir, D + (z1 - zc)), up: u };
}
function setView(name, instant = false) {
  if (!state.mesh) return;
  const { occ, front, right } = state.frame;
  const views = {
    top: [occ, front], front: [front, occ], back: [front.clone().negate(), occ],
    left: [right.clone().negate(), occ], right: [right, occ],
  };
  const [dir, up] = views[name] || views.top;
  const f = fitView(dir, up);
  if (instant) { flight = null; controls.target.copy(f.target); camera.position.copy(f.pos); camera.up.copy(f.up); camera.lookAt(f.target); controls.update(); }
  else flyTo(f.pos, f.target, f.up);
}
for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => setView(b.dataset.view));

// Çift tık: tıklanan noktayı döndürme/yakınlaştırma merkezi yap (yumuşak geçişle)
function focusAt(point) {
  const offset = new THREE.Vector3().subVectors(point, controls.target);
  const pos = camera.position.clone().add(offset).lerp(point, 0.35);
  flyTo(pos, point, camera.up);
}
// Dişe yaklaş: yanak tarafından ~45° yukarıdan, dişi ve çevresini görecek uzaklıkta
function focusTooth(c) {
  if (!c) return;
  const cen = centroid(c.margin), occ = state.frame.occ;
  const b = cen.clone().sub(state.center); b.addScaledVector(occ, -b.dot(occ));
  if (b.lengthSq() < 1e-6) b.copy(state.frame.front); b.normalize();
  const dir = b.multiplyScalar(0.7).addScaledVector(occ, 0.75).normalize();
  flyTo(cen.clone().addScaledVector(dir, 26), cen, occ);
}

// ---------- Dosya okuma ----------
function groupToGeometry(group) {
  group.updateMatrixWorld(true);
  const parts = [];
  group.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes.position) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    parts.push(g);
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
  if (ext === 'dcm') throw new Error('3Shape .dcm dosyaları şifrelidir; 3Shape\'ten STL veya PLY olarak dışa aktar');
  throw new Error(`.${ext} desteklenmiyor (STL, PLY, OBJ, 3MF desteklenir)`);
}

// ---------- Karşı çene ----------
// Kapanışta doğal diş karşı dişe değer (boşluk ≈ 0); kesik diş kron payı için kısaltılmıştır (≈ 1 mm boşluk).
// Karşı çene yüklüyse yalnızca bu boşluğu olan dişler "kesik" sayılır ve gösterilir.
// Karşı çene için BVH (three-mesh-bvh): uzaklık köşeye değil yüzeye (üçgene) ölçülür.
function setAntagonist(geom, name) {
  if (!geom) { state.antag = null; updateAntagUI(); return; }
  const bvh = new MeshBVH(geom, { indirect: true });
  state.antag = { bvh, name };
  updateAntagUI();
}
// Bir noktanın karşı çene yüzeyine uzaklığı (en fazla 3 mm aranır)
const _antQ = new THREE.Vector3(), _antHit = { point: new THREE.Vector3(), distance: 0 };
function antagDist(px, py, pz) {
  const hit = state.antag.bvh.closestPointToPoint(_antQ.set(px, py, pz), _antHit, 0, 3);
  return hit ? Math.min(3, hit.distance) : 3;
}
// Dişin marjin içindeki üst yüzeyinin karşı çeneye en kısa uzaklığı
function toothGap(M) {
  const P = state.orig, n = P.length / 3, { O, a, u, v } = M;
  let best = 3;
  for (let i = 0; i < n; i++) {
    const qx = P[i * 3] - O.x, qy = P[i * 3 + 1] - O.y, qz = P[i * 3 + 2] - O.z;
    const x = qx * u.x + qy * u.y + qz * u.z, y = qx * v.x + qy * v.y + qz * v.z;
    const r = Math.hypot(x, y); if (r > 9) continue;
    let phi = Math.atan2(y, x); if (phi < 0) phi += 2 * Math.PI;
    const k = Math.round((phi / (2 * Math.PI)) * M.nDir) % M.nDir;
    if (r > M.r[k] * 0.85 || qx * a.x + qy * a.y + qz * a.z < M.z[k] + 0.3) continue;
    const d = antagDist(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    if (d < best) { best = d; if (best < 0.05) break; }
  }
  return best;
}
const PREP_GAP = 0.5; // mm: bundan büyük boşluk = kesik diş
const LIKELY_DELTA = 0.15; // karşı çene yokken: en belirgin adaydan bu kadar düşük puanlı dişler "olası diğer"
// ... ve en çok bu kadar diş "kesik" görünür. Puanlar birbirine yakın taramada (2026-11-30, tek kesik 46) 8 diş
// listeleniyordu; 16 Exocad çenesinde ilk 4 ile görünen kesik / yanlış aynı (20 / 10).
const LIKELY_MAX = 4;
function updateAntagUI() {
  $('antagInfo').textContent = state.antag ? `Karşı çene: ${state.antag.name} — yalnızca kesik dişler gösterilir.` : 'Karşı çene yok: bütün dişler tahmin edilir.';
  $('antagTag').textContent = state.antag ? `karşı çene: ${state.antag.name}` : 'karşı çene yok';
  $('antagAdd').hidden = !!state.antag || !state.mesh;
}

const jawOf = (name) => (/upper|üst|ust|maxil/i.test(name) ? 'upper' : /lower|alt|mandib/i.test(name) ? 'lower' : null);
const waitIdle = async () => { await new Promise((r) => setTimeout(r, 50)); while (state.busy) await new Promise((r) => setTimeout(r, 100)); };

// Bir ya da iki dosya: iki dosyada (alt + üst) kesik diş hangi çenedeyse o açılır, diğeri karşı çene olur
async function readFiles(files) {
  files = [...files];
  // İş emri (tarayıcının .dentalProject'i ya da Exocad .constructionInfo): kesik dişlerin kesin numaraları
  const orderFile = files.find((f) => /\.(dentalProject|constructionInfo)$/i.test(f.name));
  files = files.filter((f) => /\.(stl|ply|obj|3mf|dcm)$/i.test(f.name));
  if (orderFile) {
    try { state.order = parseOrder(await orderFile.text()); } catch { state.order = null; }
    if (!state.order?.length) status('İş emri dosyasında diş bulunamadı.');
    if (!files.length && state.mesh && state.order?.length) { await waitIdle(); applyOrder(); renderTeethList(); orderStatus(); return; }
  } else if (files.length) state.order = null;
  if (!files.length) return;
  // İş emri varsa iki dosyadan önce iş emrindeki dişlerin çenesi açılır
  if (files.length >= 2 && state.order?.length) {
    const up = state.order.filter((t) => [1, 2].includes(Math.floor(t.fdi / 10))).length;
    const want = up * 2 >= state.order.length ? 'upper' : 'lower';
    files = files.slice(0, 2).sort((a, b) => (jawOf(a.name) === want ? 1 : 0) - (jawOf(b.name) === want ? 1 : 0));
    const [fo, fm] = files;
    status(`${files.map((f) => f.name).join(' + ')} okunuyor…`);
    try {
      state.pair = null; updatePairUI();
      setAntagonist(await parseFile(fo), fo.name);
      loadGeometry(await parseFile(fm), fm.name);
    } catch (err) { status('Dosya açılamadı: ' + err.message); }
    return;
  }
  status(`${files.map((f) => f.name).join(' + ')} okunuyor…`);
  await new Promise((r) => setTimeout(r, 20));
  try {
    if (files.length === 1) {
      state.antag = null; state.pair = null; updatePairUI();
      loadGeometry(await parseFile(files[0]), files[0].name);
      return;
    }
    // Alt çeneyi önce dene (kesik dişler çoğunlukla alt/üst fark etmez; bulunamazsa yer değiştir)
    files = files.slice(0, 2).sort((a, b) => (jawOf(a.name) === 'lower' ? 0 : 1) - (jawOf(b.name) === 'lower' ? 0 : 1));
    const [f1, f2] = files;
    const g1 = await parseFile(f1), g2 = await parseFile(f2);
    // Her iki çenede de ara; daha çok kesik diş olan çeneyi aç (ölçüm: önce bulunan çeneyle yetinmek
    // üst çenedeki kesik dişleri kaçırıyordu). Diğer çenedeki sayı "Diğer çeneye geç" için saklanır.
    state.pair = { a: { g: g1, f: f1 }, b: { g: g2, f: f2 } };
    setAntagonist(g1.clone(), f1.name);
    loadGeometry(g2.clone(), f2.name);
    await waitIdle();
    const nB = state.cands.length;
    setAntagonist(g2.clone(), f2.name);
    loadGeometry(g1.clone(), f1.name);
    await waitIdle();
    const nA = state.cands.length;
    state.pair.counts = { a: nA, b: nB };
    if (nB > nA) await openPairSide('b');
    else { state.pair.side = 'a'; updatePairUI(); }
  } catch (err) { status('Dosya açılamadı: ' + err.message); }
}
// İki çene açıkken diğer çeneyi ana çene yap (karşı çene yer değiştirir)
async function openPairSide(side) {
  const p = state.pair; if (!p) return;
  const main = p[side], other = p[side === 'a' ? 'b' : 'a'];
  setAntagonist(other.g.clone(), other.f.name);
  loadGeometry(main.g.clone(), main.f.name);
  await waitIdle();
  p.side = side; updatePairUI();
}
function updatePairUI() {
  const p = state.pair, btn = $('swapJaw');
  if (!btn) return;
  if (!p || !p.side) { btn.hidden = true; return; }
  const otherSide = p.side === 'a' ? 'b' : 'a', n = p.counts?.[otherSide] ?? 0;
  btn.hidden = false;
  btn.textContent = `⇄ Diğer çeneye geç${n ? ` (${n} kesik diş)` : ''}`;
  btn.classList.toggle('primary', n > 0);
  if (n > 0) status(`${state.cands.length} kesik diş bulundu. Diğer çenede de ${n} kesik diş var — "Diğer çeneye geç" ile açabilirsin.`);
}
const readFile = (file) => readFiles([file]);

$('file').addEventListener('change', (e) => { if (e.target.files.length) readFiles(e.target.files); e.target.value = ''; });
$('swapJaw').addEventListener('click', () => { const p = state.pair; if (p && p.side && !state.busy) openPairSide(p.side === 'a' ? 'b' : 'a'); });
$('antagFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || !state.mesh) return;
  try { setAntagonist(await parseFile(f), f.name); predictAll(); } catch (err) { status('Karşı çene açılamadı: ' + err.message); }
});
$('sample').addEventListener('click', () => { state.antag = null; loadGeometry(createSampleGeometry(), 'ornek-model.stl'); });
view.addEventListener('dragover', (e) => { e.preventDefault(); $('drop').style.display = 'flex'; });
view.addEventListener('dragleave', () => { $('drop').style.display = 'none'; });
view.addEventListener('drop', (e) => {
  e.preventDefault(); $('drop').style.display = 'none';
  if (e.dataTransfer.files.length) readFiles(e.dataTransfer.files);
});

// ---------- Tüm dişleri bul ve marjinlerini tahmin et ----------
// Oklüzal yöndeki yükseklik haritasında belirgin tepeler = diş tepeleri (tüberkül / kesik yüzey)
function findToothSeeds() {
  const { occ, front, right } = state.frame;
  const pos = state.orig, n = pos.length / 3;
  const X = new Float32Array(n), Y = new Float32Array(n), H = new Float32Array(n);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
    X[i] = px * right.x + py * right.y + pz * right.z;
    Y[i] = px * front.x + py * front.y + pz * front.z;
    H[i] = px * occ.x + py * occ.y + pz * occ.z;
    if (X[i] < x0) x0 = X[i]; if (X[i] > x1) x1 = X[i];
    if (Y[i] < y0) y0 = Y[i]; if (Y[i] > y1) y1 = Y[i];
  }
  const cell = 0.4;
  const W = Math.ceil((x1 - x0) / cell) + 1, Hh = Math.ceil((y1 - y0) / cell) + 1;
  const map = new Float32Array(W * Hh).fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const k = Math.floor((Y[i] - y0) / cell) * W + Math.floor((X[i] - x0) / cell);
    if (H[i] > map[k]) map[k] = H[i];
  }
  // Yumuşatma (boş hücreleri yok sayarak)
  const sm = new Float32Array(W * Hh).fill(-Infinity), br = 3;
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    if (map[y * W + x] === -Infinity) continue;
    let s = 0, c = 0;
    for (let dy = -br; dy <= br; dy++) for (let dx = -br; dx <= br; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= W || yy >= Hh) continue;
      const v = map[yy * W + xx];
      if (v !== -Infinity) { s += v; c++; }
    }
    sm[y * W + x] = s / c;
  }
  // Yerel tepeler: çevresinden ≥2 mm yüksek ve 2 mm yakınında daha yüksek nokta yok. Kesik güdük komşu doğal
  // dişlerden kısa olduğu için 3.5 mm'de tepe sayılmıyordu. Önce yalnız karşı çene varken 2 mm'ydi; tek çenede de
  // 2 mm (2026-11-28: kısa kesik 46 aday bile olmuyordu; 31 çenede bulunan kesik 53 → 55, yükleme ~2 sn uzun).
  const R = Math.round((state.seedR35 ? 3.5 : 2.0) / cell), R2 = Math.round(4.5 / cell);
  const peaks = [];
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const h = sm[y * W + x];
    if (h === -Infinity) continue;
    let isMax = true, lo = h;
    for (let dy = -R2; dy <= R2 && isMax; dy++) for (let dx = -R2; dx <= R2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= W || yy >= Hh) continue;
      const v = sm[yy * W + xx];
      if (v === -Infinity) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 <= R * R && (v > h || (v === h && (dy < 0 || (dy === 0 && dx < 0))))) { isMax = false; break; }
      if (d2 <= R2 * R2 && v < lo) lo = v;
    }
    if (isMax && h - lo >= 2.0) peaks.push({ x: x0 + (x + 0.5) * cell, y: y0 + (y + 0.5) * cell, h });
  }
  // Her tepeyi yüzeye oturt (yukarıdan aşağı ışın). Hız: tüm modeli taramak yerine üçgenler oklüzal
  // düzlemde 1 mm'lik ızgaraya dağıtılır; ışın yalnızca kendi hücresindeki üçgenleri dener (aynı kesişim hesabı).
  const idx = state.index, nT = idx.length / 3, gcell = 1.0;
  const GW = Math.ceil((x1 - x0) / gcell) + 1, GH = Math.ceil((y1 - y0) / gcell) + 1;
  const cellRange = (t) => {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    return [Math.floor((Math.min(X[a], X[b], X[c]) - x0) / gcell), Math.floor((Math.max(X[a], X[b], X[c]) - x0) / gcell),
      Math.floor((Math.min(Y[a], Y[b], Y[c]) - y0) / gcell), Math.floor((Math.max(Y[a], Y[b], Y[c]) - y0) / gcell)];
  };
  const cnt = new Int32Array(GW * GH + 1);
  for (let t = 0; t < nT; t++) { const [ga, gb, ha, hb] = cellRange(t); for (let gy = ha; gy <= hb; gy++) for (let gx = ga; gx <= gb; gx++) cnt[gy * GW + gx + 1]++; }
  for (let i = 1; i <= GW * GH; i++) cnt[i] += cnt[i - 1];
  const fill = cnt.slice(), cellTris = new Int32Array(cnt[GW * GH]);
  for (let t = 0; t < nT; t++) { const [ga, gb, ha, hb] = cellRange(t); for (let gy = ha; gy <= hb; gy++) for (let gx = ga; gx <= gb; gx++) cellTris[fill[gy * GW + gx]++] = t; }
  const ray = new THREE.Ray(), A3 = new THREE.Vector3(), B3 = new THREE.Vector3(), C3 = new THREE.Vector3(), hitP = new THREE.Vector3();
  const seeds = [];
  for (const p of peaks) {
    const o = new THREE.Vector3().addScaledVector(right, p.x).addScaledVector(front, p.y).addScaledVector(occ, p.h + 10);
    ray.set(o, occ.clone().negate());
    const gx = Math.floor((p.x - x0) / gcell), gy = Math.floor((p.y - y0) / gcell);
    if (gx < 0 || gy < 0 || gx >= GW || gy >= GH) continue;
    let best = null, bd = Infinity;
    for (let j = cnt[gy * GW + gx]; j < cnt[gy * GW + gx + 1]; j++) {
      const t = cellTris[j];
      A3.fromArray(pos, idx[t * 3] * 3); B3.fromArray(pos, idx[t * 3 + 1] * 3); C3.fromArray(pos, idx[t * 3 + 2] * 3);
      if (!ray.intersectTriangle(A3, B3, C3, false, hitP)) continue;
      const d = o.distanceTo(hitP);
      if (d < bd) { bd = d; best = hitP.clone(); }
    }
    if (best) seeds.push(best);
  }
  return seeds;
}

// Uyarlamalı: önce güçlü renk eşiği (koyu kırmızı oluk / dişeti). O dişte güvenilir marjin çıkmazsa
// (soluk dişetli taramalar) yalnızca o diş için mutlak alt sınırsız eşiğe düşülür.
// 3. kademe (ölçüm 2026-11-28): renk de yetmezse yalnızca şekle bak (kısa güdük / soluk dişeti): +3 diş, doğruluk korunuyor.
// Öğrenen model (2026-11-28, ml/egit.py): varsa ilk kademe odur; güvenilir sonuç çıkmazsa kurallara düşülür.
// Kendini görmemiş vakalarda (12 vaka, 67 diş): bulunan 56 → 61, 1 mm altı %73 → %82, %90 0.66 → 0.53 mm.
function computeMargin(seed, refine, { model = true, others = null } = {}) {
  const useModel = model && state.model && state.useModel !== false;
  const nb = others?.length ? { others } : {};
  let r = computeMarginWith(seed, refine, useModel ? { model: state.model, ...nb } : nb);
  if (plausible(r.margin) || state.marginOpts?.colorMinAbs != null) return r;
  for (const extra of [{ colorMinAbs: 0, ...nb }, { pink: null, minDrop: 0.8, ...nb }]) {
    const r2 = computeMarginWith(seed, refine, extra);
    if (plausible(r2.margin) || !r.margin) r = r2;
    if (plausible(r.margin)) break;
  }
  return r;
}
const WIDE_RMAX = 7; // büyük azıda marjin arama yarıçapı (mm; normali margin.js detectMargin rMax = 6)
function computeMarginWith(seed, refine, extra) {
  const opts = { pink: state.pink, ...extra, ...(state.marginOpts || {}) }; // marginOpts: ölçüm/deney için ayar geçersiz kılma
  let axis = estimateAxis(state.orig, state.index, seed);
  let margin = detectMargin(state.orig, state.index, seed, axis, opts);
  if (margin && refine) {
    // 2. tur: ekseni marjinin çevrelediği tüm preparasyondan yeniden tahmin et
    const c = new THREE.Vector3();
    margin.points.forEach((p) => c.add(p));
    c.divideScalar(margin.points.length);
    const rad = Math.max(...margin.points.map((p) => p.distanceTo(c))) + 0.2;
    const axis2 = estimateAxis(state.orig, state.index, c, rad);
    const margin2 = detectMargin(state.orig, state.index, seed, axis2, opts);
    if (margin2 && margin2.validRatio >= margin.validRatio - 0.05) { axis = axis2; margin = margin2; }
    // Büyük azı (marjin çapı ≥ MOLAR_D): kesit tohumdan 6 mm'de kesiliyordu; tohum merkezden kaymışsa marjin bir tarafta
    // 7 mm'ye çıkıyor ve o bölümde çizgi duvarın üstünde kalıyordu (2026-11-30, tek çene 46: en kötü 5 mm). Herkese 7 mm
    // ön dişleri bozuyor (v04 11/22 %90 0.4–0.7 → 2.7–3.8 mm); yalnız büyük dişte geniş arama yapılır.
    if (margin && opts.rMax == null && marginDiameter(margin) >= MOLAR_D) {
      const wide = detectMargin(state.orig, state.index, seed, axis, { ...opts, rMax: WIDE_RMAX });
      if (wide && plausible(wide)) margin = wide;
    }
  }
  return { axis, margin };
}

function plausible(m, zMax = 4.5) {
  // Güçlü renk eşiğiyle (dişeti gerçekten başladığında) bazı kesitlerde geçiş bulunmaz, komşulardan doldurulur;
  // bu yüzden %40 kesitte bulunan marjin yeterli sayılır (Exocad vakalarıyla ölçüldü, 2026-11-27).
  if (!m || m.validRatio < 0.4) return false;
  let s = 0; for (const r of m.r) s += r;
  const meanR = s / m.r.length;
  // Marjin halkası yükseklikte çok oynuyorsa (kesik olmayan dişlerde sık) gösterme
  const zSpan = Math.max(...m.z) - Math.min(...m.z);
  return meanR > 1.2 && meanR < 7.5 && zSpan <= zMax;
}
const centroid = (m) => { const c = new THREE.Vector3(); m.points.forEach((p) => c.add(p)); return c.divideScalar(m.points.length); };

async function predictAll() {
  if (!state.mesh || state.busy) return;
  state.busy = true;
  $('redetect').disabled = true;
  clearCandidates();
  status('Dişler aranıyor…');
  await new Promise((r) => setTimeout(r, 20));
  const t0 = performance.now();
  let seeds = findToothSeeds();
  // Karşı çene varsa: tepesi karşı dişe değen (doğal) dişleri baştan ele
  // gapOverride: ölçüm aracı eşiği ayarlamak için filtreyi kapatabilir (null = varsayılan)
  const seedGap = state.gapOverride?.seed ?? 0.35, prepGap = state.gapOverride?.prep ?? PREP_GAP;
  if (state.antag) seeds = seeds.filter((s) => antagDist(s.x, s.y, s.z) > seedGap);
  let i = 0;
  const failed = [];
  const tryAdd = (seed, axis, margin, refined, zMax) => {
    if (!plausible(margin, zMax)) return false;
    if (state.antag && toothGap(margin) < prepGap) return true; // dişin bir yeri karşı dişe değiyor: doğal diş
    const c = centroid(margin);
    // Aynı dişin ikinci tepesi (ör. azı tüberkülü) → daha güvenilir olanı tut
    const dup = state.cands.find((o) => centroid(o.margin).distanceTo(c) < 2.5);
    if (dup) {
      if (margin.validRatio > dup.margin.validRatio) { removeCandidate(dup); } else return true;
    }
    addCandidate({ seed, axis, margin, selected: false, refined });
    return true;
  };
  for (const seed of seeds) {
    status(`Marjinler tahmin ediliyor… ${++i}/${seeds.length}`);
    await new Promise((r) => setTimeout(r, 0));
    const { axis, margin } = computeMargin(seed, false, { model: false }); // hızlı tarama: kurallar; seçilen dişlerin son marjini modelle (aşağıda)
    // İkinci denemeye yalnız kapalı çizgisi çıkıp yüksekliğe takılanlar (kesikler %66–82 kesitte bulunuyordu; doğalların
    // çoğu %60 altında): her tepe yeniden denenince yükleme 14 → 23 sn uzuyordu
    if (!tryAdd(seed, axis, margin, false) && margin && margin.validRatio >= 0.6 && Math.max(...margin.z) - Math.min(...margin.z) <= 7.5) failed.push(seed);
  }
  // Hızlı taramada tutmayan tepeler: modelle ve bulunmuş komşu dişlerin sınırıyla bir kez daha (2026-11-29: tek duran
  // 48 kurallarla tutmuyordu; 35'in yanındaki kesik 36'da çizgi 35'in duvarına tırmanıyordu)
  const othersOf = (except) => state.cands.filter((o) => o !== except).map((o) => centroid(o.margin));
  // Hız için tek kademe (model) hesap; dişsiz sırttaki tümsekler aday olmasın diye marjinin üstünde ≥2.5 mm kron gerekir.
  const useModel = state.model && state.useModel !== false;
  for (const seed of state.noRetry ? [] : failed) {
    if (state.cands.some((o) => centroid(o.margin).distanceTo(seed) < 3)) continue;
    status('Kaçan dişler yeniden deneniyor…');
    await new Promise((r) => setTimeout(r, 0));
    const { axis, margin } = computeMarginWith(seed, state.retryRefine ?? false, { ...(useModel ? { model: state.model } : {}), others: othersOf(null) });
    if (!margin) continue;
    let mz = 0; for (const z of margin.z) mz += z; mz /= margin.z.length;
    const crown = seed.clone().sub(margin.O).dot(margin.a) - mz;
    if (crown < 2.5) continue;
    // Alt azılarda dil tarafı derinde: çizgi 7 mm'ye kadar inip çıkabiliyor (ilk taramada 4.5 mm sınırı doğal dişleri eler)
    tryAdd(seed, axis, margin, true, margin.validRatio >= 0.6 ? 7.5 : 4.5);
  }
  // Ekranda kaba ilk tahmin değil, seçince kullanılacak hassas (eksen düzeltmeli) marjin görünsün
  let j = 0;
  for (const c of state.cands) {
    status(`Marjinler iyileştiriliyor… ${++j}/${state.cands.length}`);
    await new Promise((r) => setTimeout(r, 0));
    const { axis, margin } = computeMargin(c.seed, true, { others: state.noOthers ? null : othersOf(c) });
    if (margin && plausible(margin)) { c.axis = axis; c.margin = margin; drawCandidate(c); }
    c.refined = true;
  }
  // Hassas marjinle iki aday aynı dişe düştüyse birini at
  for (const c of [...state.cands]) {
    if (!state.cands.includes(c)) continue;
    const dup = state.cands.find((o) => o !== c && centroid(o.margin).distanceTo(centroid(c.margin)) < 2.5);
    if (dup) removeCandidate(dup.margin.validRatio > c.margin.validRatio ? c : dup);
  }
  if (state.antag) for (const c of state.cands) c.gap = toothGap(c.margin);
  // Karşı çene yoksa kesik dişi ayıracak kesin ölçü yok: çenedeki en belirgin "marjin" çizgileri kesik diye
  // listelenir, diğerleri silinmez ama "olası diğer dişler" olarak çizgisiz durur (tıklayınca seçilir).
  for (const c of state.cands) c.likely = true;
  if (!state.antag && state.model && state.cands.length > 1) {
    status('Kesik diş olasılığı hesaplanıyor…');
    await new Promise((r) => setTimeout(r, 0));
    for (const c of state.cands) c.prepScore = prepScore(state.orig, state.index, state.pink, state.model, c.margin);
    const best = Math.max(...state.cands.map((c) => c.prepScore));
    const rank = [...state.cands].sort((x, y) => y.prepScore - x.prepScore);
    for (const c of state.cands) { c.likely = !(c.prepScore < best - LIKELY_DELTA) && rank.indexOf(c) < LIKELY_MAX; drawCandidate(c); }
  }
  state.busy = false;
  $('redetect').disabled = false;
  refreshUI();
  assignFDI();
  const ordered = applyOrder();
  renderTeethList();
  updateAntagUI();
  const sec = ((performance.now() - t0) / 1000).toFixed(1);
  if (ordered) { orderStatus(sec); return; }
  status(state.antag
    ? (state.cands.length ? `${state.cands.length} kesik diş bulundu (${sec} sn). Listeden ya da modelden seç.` : `Bu çenede kesik diş bulunamadı (${sec} sn). Varsa dişin üstüne tıkla.`)
    : (() => { const k = state.cands.filter((c) => c.likely !== false).length, o = state.cands.length - k; return o ? `${k} kesik diş tahmin edildi, ${o} diş "olası" olarak ayrıldı (${sec} sn). Kesin sonuç için karşı çeneyi de ekle.` : `${state.cands.length} dişte marjin tahmin edildi (${sec} sn). Yalnızca kesik dişleri görmek için karşı çeneyi de ekle.`; })());
}
$('redetect').addEventListener('click', predictAll);

function addCandidate(c) {
  state.cands.push(c);
  drawCandidate(c);
  return c;
}
function drawCandidate(c) {
  if (c.tube) { scene.remove(c.tube); c.tube.geometry.dispose(); c.tube.material.dispose(); }
  const curve = new THREE.CatmullRomCurve3(c.margin.points, true);
  c.tube = new THREE.Mesh(
    new THREE.TubeGeometry(curve, c.margin.points.length * 2, c.selected ? 0.055 : 0.03, 6, true),
    new THREE.MeshBasicMaterial({ color: c.selected ? (c.collarFailed ? COLOR_FAIL : c.confirmed ? COLOR_OK : COLOR_SEL) : COLOR_CAND }),
  );
  // Model görünümünde (kole açıldıktan sonra) çizgi gizlenir: kole hattının üstüne biniyordu
  c.tube.visible = state.look !== 'model' && (($('showMargin').checked && c.likely !== false) || c.selected);
  scene.add(c.tube);
}
function removeCandidate(c) {
  if (c.tube) { scene.remove(c.tube); c.tube.geometry.dispose(); c.tube.material.dispose(); }
  state.cands = state.cands.filter((x) => x !== c);
}
function clearCandidates() {
  [...state.cands].forEach(removeCandidate);
  state.active = null;
  if (typeof removeLabels === 'function') removeLabels();
  refreshUI();
  if (typeof renderToothBox === 'function') renderToothBox();
}

// Tıklanan nokta hangi tahminin (marjin halkasının) içinde?
function candidateAt(p) {
  let best = null, bestScore = Infinity;
  for (const c of state.cands) {
    const { O, a, u, v, nDir, r: Rm, z: Zm } = c.margin;
    const q = p.clone().sub(O);
    const z = q.dot(a), x = q.dot(u), y = q.dot(v);
    const r = Math.hypot(x, y);
    let phi = Math.atan2(y, x); if (phi < 0) phi += 2 * Math.PI;
    const k = Math.round((phi / (2 * Math.PI)) * nDir) % nDir;
    if (r > Rm[k] + 0.3 || z < Zm[k] - 0.5) continue;
    const score = r / Rm[k];
    if (score < bestScore) { bestScore = score; best = c; }
  }
  return best;
}

async function toggleAt(point) {
  if (state.busy) return;
  pushHistory();
  let c = candidateAt(point);
  if (!c) {
    // Tahmin yok: tıklanan yerde marjini ara
    status('Bu noktada marjin aranıyor…');
    await new Promise((r) => setTimeout(r, 20));
    const { axis, margin } = computeMargin(point, true, { others: state.cands.map((o) => centroid(o.margin)) });
    if (!margin) { status('Burada marjin bulunamadı. Kesik dişin tepesinin ortasına tıklamayı dene.'); return; }
    c = addCandidate({ seed: point.clone(), axis, margin, selected: false, refined: true });
    assignFDI();
    applyOrder(); // tıklanan diş iş emrinde bulunamayan numarayı alabilir
  }
  c.selected = !c.selected;
  if (c.selected && !c.refined) {
    // Seçilen diş için marjini daha hassas (eksen düzeltmeli) yeniden hesapla
    const { axis, margin } = computeMargin(c.seed, true);
    if (margin) { c.axis = axis; c.margin = margin; }
    c.refined = true;
  }
  if (c.selected) {
    if (!c.settings) c.settings = { mode: 'global', depth: state.depth, buc: 0.5, ling: 0.4, prox: 0.3, tiltBL: 0, tiltMD: 0 };
    if (!c.autoAxis) c.autoAxis = c.margin.a.clone();
    state.active = c;
  } else if (state.active === c) state.active = selected()[0] || null;
  drawCandidate(c);
  const rep = updateDitches();
  refreshUI();
  drawLabels();
  renderToothBox();
  const n = selected().length;
  if (!rep?.failed) status(c.selected ? `Diş seçildi (${n} seçili). Kole açıldı (mavi).` : `Seçim kaldırıldı (${n} seçili).`);
}

// ---------- Elle düzeltme ----------
const HANDLES_PER_TOOTH = 24;
const handleGeo = new THREE.SphereGeometry(0.2, 16, 12);
const handleMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false });
const handleActiveMat = new THREE.MeshBasicMaterial({ color: 0x3ecf8e, depthTest: false });
const edit = { on: false, handles: [], drag: null, pending: null, raf: 0 };

function rebuildPoints(M) {
  for (let k = 0; k < M.nDir; k++) {
    const phi = (2 * Math.PI * k) / M.nDir;
    const d = M.u.clone().multiplyScalar(Math.cos(phi)).addScaledVector(M.v, Math.sin(phi));
    M.points[k].copy(M.O).addScaledVector(M.a, M.z[k]).addScaledVector(d, M.r[k]);
  }
}
const cloneMargin = (M) => ({ ...M, r: Float64Array.from(M.r), z: Float64Array.from(M.z), points: M.points.map((p) => p.clone()) });

// Yarı otomatik düzeltme (iz.js): çizgide birkaç kontrol noktası; biri sürüklenince iki yanındaki bölüm yüzeyin
// kırıldığı kenar boyunca yeniden çizilir. Graf dişin çevresinde bir kez kurulur (~60 ms) ve dişte saklanır.
const RIDGE_CTRL = 8;
function ridgeOf(c) {
  if (!c.ridgeG || c.ridgeFor !== state.orig) { c.ridgeG = buildRidgeGraph(state.orig, state.index, state.pink, centroid(c.margin), 12); c.ridgeFor = state.orig; }
  return c.ridgeG;
}
const dirOf = (M, p) => {
  const q = p.clone().sub(M.O);
  let ph = Math.atan2(q.dot(M.v), q.dot(M.u)); if (ph < 0) ph += 2 * Math.PI;
  return Math.round((ph / (2 * Math.PI)) * M.nDir) % M.nDir;
};
// Kontrol noktaları (graf köşeleri), marjin açısına göre sıralı. Çizerek düzeltmeden gelenler korunur; marjin başka
// yoldan değiştiyse (geri al, otomatiğe dön) eşit aralıklı noktalar yeniden alınır.
function ctrlOf(c) {
  if (c.ctrl && c.ctrl.margin === c.margin) return c.ctrl.nodes;
  const G = ridgeOf(c), M = c.margin, nodes = [];
  for (let i = 0; i < RIDGE_CTRL; i++) nodes.push(nearestNode(G, M.points[Math.round((i * M.nDir) / RIDGE_CTRL) % M.nDir]));
  c.ctrl = { margin: M, nodes };
  return nodes;
}
// Yol noktalarını marjinin kA → kB (artan açı) yönlerine yerleştir; boş yönler doğrusal doldurulur
function spliceArc(M, pts, kA, kB) {
  const n = M.nDir, span = ((kB - kA) + n) % n || n;
  const sr = new Float64Array(span + 1), sz = new Float64Array(span + 1), w = new Float64Array(span + 1);
  for (const p of pts) {
    const q = p.clone().sub(M.O), x = q.dot(M.u), y = q.dot(M.v);
    let ph = Math.atan2(y, x); if (ph < 0) ph += 2 * Math.PI;
    const off = ((Math.round((ph / (2 * Math.PI)) * n) % n) - kA + n) % n;
    if (off > span) continue;
    sr[off] += Math.hypot(x, y); sz[off] += q.dot(M.a); w[off]++;
  }
  if (!w[0]) { sr[0] = M.r[kA]; sz[0] = M.z[kA]; w[0] = 1; }
  if (!w[span]) { sr[span] = M.r[kB]; sz[span] = M.z[kB]; w[span] = 1; }
  let last = 0;
  for (let o = 1; o <= span; o++) {
    if (!w[o]) continue;
    for (let g = last + 1; g < o; g++) { const t = (g - last) / (o - last); sr[g] = (1 - t) * sr[last] / w[last] + t * sr[o] / w[o]; sz[g] = (1 - t) * sz[last] / w[last] + t * sz[o] / w[o]; w[g] = 1; }
    last = o;
  }
  for (let o = 0; o <= span; o++) { const k = (kA + o) % n; M.r[k] = sr[o] / w[o]; M.z[k] = sz[o] / w[o]; }
  smoothArc(M, kA, span);
}
// Kenar izleyen yol üçgen köşelerinden geçtiği için zikzak çizer (kole de tırtıklı açılıyordu). Yön başına r, z her iki
// yanda 3 yönle iki tur yumuşatılır (±6°): 61 Exocad dişinde pürüz 0.051 → 0.029 mm, doğruluk aynı (%90 0.26 mm).
const RIDGE_SMOOTH = 3;
const smoothCirc = (X, w) => { const n = X.length, o = new Float64Array(n); for (let k = 0; k < n; k++) { let s = 0; for (let d = -w; d <= w; d++) s += X[(k + d + n) % n]; o[k] = s / (2 * w + 1); } return o; };
// Yalnız kA…kA+span yayı (ve iki yanında birkaç yön) yumuşatılır: çizginin geri kalanı (ör. otomatik bölüm) değişmez
function smoothArc(M, kA, span) {
  const n = M.nDir, pad = 2 * RIDGE_SMOOTH, R = smoothCirc(smoothCirc(M.r, RIDGE_SMOOTH), RIDGE_SMOOTH), Z = smoothCirc(smoothCirc(M.z, RIDGE_SMOOTH), RIDGE_SMOOTH);
  if (span >= n - 2 * pad) { M.r.set(R); M.z.set(Z); return; }
  for (let o = -pad; o <= span + pad; o++) {
    const k = (((kA + o) % n) + n) % n;
    // kenarlarda yumuşak geçiş (yumuşatılmamış komşuyla kırık olmasın)
    const t = o < 0 ? (o + pad) / pad : o > span ? (span + pad - o) / pad : 1;
    M.r[k] = (1 - t) * M.r[k] + t * R[k]; M.z[k] = (1 - t) * M.z[k] + t * Z[k];
  }
}

function placeHandles() {
  removeHandles();
  // Yalnız üzerinde çalışılan diş (yan yana dişlerde noktalar birbirine karışmasın)
  for (const c of state.active?.selected ? [state.active] : selected()) {
    const G = ridgeOf(c), nodes = ctrlOf(c);
    nodes.forEach((node, ci) => {
      const h = new THREE.Mesh(handleGeo, handleMat);
      nodePos(G, node, h.position);
      h.renderOrder = 9;
      h.userData = { cand: c, ci };
      scene.add(h);
      edit.handles.push(h);
    });
  }
}
function removeHandles() { for (const h of edit.handles) scene.remove(h); edit.handles = []; }
function syncHandles(c) {
  const G = ridgeOf(c), nodes = ctrlOf(c);
  for (const h of edit.handles) if (h.userData.cand === c) nodePos(G, nodes[h.userData.ci], h.position);
}

function setEditing(on) {
  const was = edit.on;
  edit.on = on && selected().length > 0;
  $('editBtn').textContent = edit.on ? '✓ Bitir' : '✋ Düzelt';
  $('editBtn').classList.toggle('active', edit.on);
  $('editHint').hidden = !edit.on;
  if (edit.on) {
    if (draw.on) setDrawing(false);
    for (const c of selected()) if (!c.autoMargin) c.autoMargin = cloneMargin(c.margin);
    // Marjin orijinal yüzeyde düzeltilir: koleli yüzeyde nokta kolenin içine kayıyordu (Exocad'de de kesik dişte yapılır)
    setCompare('original');
    if (state.active?.selected) focusTooth(state.active);
    placeHandles();
    status('Düzeltme açık: çizgideki beyaz noktaları sürükle (tarama kolesiz gösteriliyor). Bitince "✓ Bitir".');
  } else {
    removeHandles();
    if (was) setCompare('result'); else updateDitches();
    if (on === false && was) status('Düzeltme bitti. Kole yeni marjine göre açıldı.');
  }
  refreshUI();
}
$('editBtn').addEventListener('click', () => setEditing(!edit.on));
// 3. adımdan (kole açıkken) marjine dön: aktif diş yoksa ilk seçili diş, dişe yaklaş ve düzeltmeyi aç
$('marginCheck').addEventListener('click', () => {
  if (!selected().length) { status('Önce kesik diş seç.'); return; }
  if (!state.active?.selected) state.active = selected()[0];
  window.__ui?.setStep(2);
  renderToothBox();
  focusTooth(state.active);
  setEditing(true);
});
$('resetEdit').addEventListener('click', () => {
  for (const c of selected()) if (c.autoMargin) { c.margin = cloneMargin(c.autoMargin); c.confirmed = false; drawCandidate(c); }
  renderToothBox();
  if (edit.on) placeHandles();
  updateDitches();
  status('Seçili dişlerin marjini otomatik tahmine döndürüldü.');
});

// Kontrol noktasını yüzeydeki yeni noktaya taşı: önceki ve sonraki kontrol noktasına giden iki bölüm kenar boyunca
// yeniden çizilir. Yol bulunamazsa (graf dışı) eski davranış: komşu yönler Gauss ağırlıkla birlikte kayar.
function dragHandleTo(h, p) {
  const { cand: c, ci } = h.userData;
  const M = c.margin, G = ridgeOf(c), nodes = ctrlOf(c), n = nodes.length;
  if (c.confirmed) { c.confirmed = false; renderToothBox(); }
  const node = nearestNode(G, p), prev = nodes[(ci - 1 + n) % n], next = nodes[(ci + 1) % n];
  const p1 = ridgePath(G, prev, node), p2 = p1 && ridgePath(G, node, next);
  if (p1 && p2) {
    nodes[ci] = node;
    // Sürükleme başındaki çizgiden başla: her karede yeniden yumuşatılan kenarlar birikip kaymasın
    if (edit.base?.cand === c) { M.r.set(edit.base.r); M.z.set(edit.base.z); }
    const V = (i) => nodePos(G, i, new THREE.Vector3());
    spliceArc(M, [...p1, ...p2.slice(1)].map(V), dirOf(M, V(prev)), dirOf(M, V(next)));
    rebuildPoints(M);
    drawCandidate(c);
    syncHandles(c);
    return;
  }
  gaussDrag(c, dirOf(M, nodePos(G, nodes[ci], new THREE.Vector3())), p);
  syncHandles(c);
}
function gaussDrag(c, dir, p) {
  const M = c.margin;
  const q = p.clone().sub(M.O);
  const z = q.dot(M.a), x = q.dot(M.u), y = q.dot(M.v);
  const r = Math.hypot(x, y);
  const dr = r - M.r[dir], dz = z - M.z[dir];
  const sigma = (M.nDir / HANDLES_PER_TOOTH) * 0.9;
  for (let k = 0; k < M.nDir; k++) {
    let d = Math.abs(k - dir); d = Math.min(d, M.nDir - d);
    if (d > sigma * 3) continue;
    const w = Math.exp(-(d * d) / (2 * sigma * sigma));
    M.r[k] += dr * w; M.z[k] += dz * w;
  }
  rebuildPoints(M);
  drawCandidate(c);
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (!edit.on || e.button !== 0) return;
  const rect = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
  const hit = raycaster.intersectObjects(edit.handles)[0];
  if (!hit) return;
  // Tutamak tutuldu: kamerayı kilitle
  pushHistory();
  edit.drag = hit.object;
  { const c = hit.object.userData.cand; edit.base = { cand: c, r: Float64Array.from(c.margin.r), z: Float64Array.from(c.margin.z) }; }
  edit.drag.material = handleActiveMat;
  controls.enabled = false;
  e.stopImmediatePropagation();
}, true);
// Her yol hesabı ~20–40 ms: fare hareketleri karede bire indirilir
window.addEventListener('pointermove', (e) => {
  if (!edit.drag) return;
  const hit = hitAt(e);
  if (!hit) return;
  edit.pending = hit.point.clone();
  if (!edit.raf) edit.raf = requestAnimationFrame(() => { edit.raf = 0; if (edit.drag && edit.pending) { dragHandleTo(edit.drag, edit.pending); edit.pending = null; } });
});
window.addEventListener('pointerup', () => {
  if (!edit.drag) return;
  if (edit.pending) { dragHandleTo(edit.drag, edit.pending); edit.pending = null; }
  edit.drag.material = handleMat;
  edit.drag = null; edit.base = null;
  controls.enabled = true;
  downAt = null; // bu bırakma bir "tıklama" sayılmasın
  // Kole "Bitir"de yeniden açılır (düzeltme sırasında kolesiz yüzey gösterilir)
});

// ---------- Çizerek düzeltme (yarı otomatik) ----------
// Kullanıcı marjinin üzerine dişin çevresinde birkaç nokta tıklar (4–6 yeter); iki tıklama arası iz.js ile yüzeyin
// kırıldığı kenar boyunca kendiliğinden çizilir. İlk noktaya tıklayınca ya da Enter ile çizgi kapanır.
const draw = { on: false, cand: null, pts: [], nodes: [], segs: [], marks: [], line: null };
const drawGeo = new THREE.SphereGeometry(0.13, 12, 10);
const drawMat = new THREE.MeshBasicMaterial({ color: 0x3ecf8e, depthTest: false });
const drawFirstMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false });
function clearDrawMarks() {
  for (const m of draw.marks) scene.remove(m);
  draw.marks = [];
  if (draw.line) { scene.remove(draw.line); draw.line.geometry.dispose(); draw.line.material.dispose(); draw.line = null; }
}
function drawPathPoints(close = false) {
  const G = ridgeOf(draw.cand), out = [];
  const segs = close && draw.closeSeg ? [...draw.segs, draw.closeSeg] : draw.segs;
  for (const sg of segs) for (const i of sg) out.push(nodePos(G, i, new THREE.Vector3()));
  return out;
}
function redrawMarks() {
  clearDrawMarks();
  draw.pts.forEach((p, i) => {
    const m = new THREE.Mesh(drawGeo, i === 0 ? drawFirstMat : drawMat);
    m.position.copy(p); m.renderOrder = 8; scene.add(m); draw.marks.push(m);
  });
  const L = drawPathPoints();
  if (L.length > 1) {
    const g = new THREE.BufferGeometry().setFromPoints(L);
    draw.line = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x3ecf8e, depthTest: false }));
    draw.line.renderOrder = 7; scene.add(draw.line);
  }
}
function setDrawing(on) {
  const c = state.active;
  if (on && (!c || !c.selected)) return;
  if (on && edit.on) setEditing(false);
  draw.on = on; draw.pts = []; draw.nodes = []; draw.segs = []; draw.closeSeg = null; clearDrawMarks();
  draw.cand = on ? c : null;
  $('drawBtn').classList.toggle('drawing', on);
  $('drawBtn').textContent = on ? '✎ Çiziliyor…' : '✎ Çizerek düzelt';
  $('drawHint').hidden = !on; $('drawBar').hidden = !on;
  $('confirmBtn').disabled = on;
  if (on) {
    setCompare('original'); // marjin orijinal yüzeye çizilir (kole görüntüsü karıştırmasın)
    if (c.tube) { c.tube.material.transparent = true; c.tube.material.opacity = 0.3; }
    ridgeOf(c);
    status(`${c.fdi || 'Diş'}: marjinin üzerine dişin çevresinde sırayla 4–6 nokta tıkla; aradaki çizgi kenarı kendisi izler.`);
  } else {
    setCompare('result');
    if (c) drawCandidate(c);
  }
}
function addDrawPoint(p, e) {
  // İlk noktaya (ekranda ~14 piksel) tıklanırsa çizimi bitir
  if (draw.pts.length >= 3 && e) {
    const rect = renderer.domElement.getBoundingClientRect();
    const s = draw.pts[0].clone().project(camera);
    const sx = (s.x + 1) / 2 * rect.width + rect.left, sy = (1 - s.y) / 2 * rect.height + rect.top;
    if (Math.hypot(sx - e.clientX, sy - e.clientY) < 14) { finishDraw(); return; }
  }
  const G = ridgeOf(draw.cand), node = nearestNode(G, p), at = nodePos(G, node, new THREE.Vector3());
  if (at.distanceTo(p) > 1.0) { status('Bu nokta dişten uzak; marjinin üzerine tıkla.'); return; }
  if (draw.nodes.length && draw.nodes[draw.nodes.length - 1] === node) return; // çift tıklamanın ikinci tıkı
  if (draw.nodes.length) {
    const seg = ridgePath(G, draw.nodes[draw.nodes.length - 1], node);
    if (!seg) { status('Bu noktaya yüzey üzerinden yol bulunamadı; daha yakın bir nokta tıkla.'); return; }
    draw.segs.push(seg);
  }
  draw.nodes.push(node); draw.pts.push(at);
  redrawMarks();
  const k = draw.pts.length;
  status(`${k} nokta. ${k >= 3 ? 'Bitirmek için ilk noktaya tıkla ya da Enter.' : 'Dişin çevresinde devam et.'}`);
}
function popDrawPoint() {
  if (!draw.nodes.length) return;
  draw.nodes.pop(); draw.pts.pop();
  if (draw.segs.length >= draw.nodes.length && draw.segs.length) draw.segs.pop();
  redrawMarks();
}
function finishDraw() {
  const c = draw.cand;
  if (!c) return;
  if (draw.nodes.length < 3) { status('En az 3 nokta gerekli (4–6 önerilir); dişin her tarafına nokta koy.'); return; }
  const G = ridgeOf(c);
  draw.closeSeg = ridgePath(G, draw.nodes[draw.nodes.length - 1], draw.nodes[0]);
  if (!draw.closeSeg) { status('Son noktadan ilk noktaya yol bulunamadı; aralarına bir nokta daha koy.'); return; }
  const pts = drawPathPoints(true);
  const M0 = c.margin, rz = pathToRZ(pts, M0), covered = rz.covered;
  const R = smoothCirc(smoothCirc(rz.R, RIDGE_SMOOTH), RIDGE_SMOOTH), Z = smoothCirc(smoothCirc(rz.Z, RIDGE_SMOOTH), RIDGE_SMOOTH);
  if (covered < 0.6) { status('Çizgi dişin çevresini dolaşmıyor; arka/dil tarafına da nokta koy.'); draw.closeSeg = null; return; }
  const M = { ...M0, r: R, z: Z, points: Array.from({ length: M0.nDir }, () => new THREE.Vector3()), validRatio: 1, manual: true };
  rebuildPoints(M);
  pushHistory();
  if (!c.autoMargin) c.autoMargin = cloneMargin(c.margin);
  c.margin = M;
  // Tıklanan noktalar "✋ Düzelt"te kontrol noktası olur (açıya göre sıralı)
  c.ctrl = { margin: M, nodes: draw.nodes.map((nd) => ({ nd, k: dirOf(M, nodePos(G, nd, new THREE.Vector3())) })).sort((x, y) => x.k - y.k).map((x) => x.nd) };
  c.confirmed = false;
  setDrawing(false);
  renderToothBox();
  if (!c.collarFailed) status(`${c.fdi || 'Diş'}: marjin çizildi, kole yeni çizgiye göre açıldı. Bir yer yanlışsa "✋ Düzelt" ile o noktayı sürükle; doğruysa "✓ Doğru".`);
}
$('drawBtn').addEventListener('click', () => setDrawing(!draw.on));
$('drawDone').addEventListener('click', finishDraw);
$('drawUndo').addEventListener('click', popDrawPoint);
$('drawCancel').addEventListener('click', () => { setDrawing(false); status('Çizim iptal edildi.'); });
window.addEventListener('keydown', (e) => {
  if (!draw.on) return;
  if (e.key === 'Enter') { e.preventDefault(); finishDraw(); }
  else if (e.key === 'Backspace') { e.preventDefault(); popDrawPoint(); }
  else if (e.key === 'Escape') { e.preventDefault(); setDrawing(false); status('Çizim iptal edildi.'); }
}, true);

// ---------- Onaylama: doğru marjin veri olarak kaydedilir ----------
// Kayıtlar tahmin algoritmasını ölçmek ve geliştirmek için kullanılır; yalnızca bu bilgisayara yazılır
// (sunucu.ps1 → "marjin-veri" klasörü). Sunucuya ulaşılamazsa dosya indirilir.
const ALGO = '2026-11-30'; // tahmin algoritmasının sürümü: kayıtlardaki "tahmin" bu sürümle yapılmıştır
const r3 = (p) => [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)];
let confirmedCount = 0;
async function confirmActive() {
  const c = state.active;
  if (!c || !c.selected || draw.on) return;
  const pred = c.autoMargin || c.margin;
  let diff = 0; for (let k = 0; k < c.margin.nDir; k++) diff += pred.points[k].distanceTo(c.margin.points[k]);
  diff /= c.margin.nDir;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const rec = {
    surum: 1, algoritma: ALGO, tarih: new Date().toISOString(),
    dosya: state.fileName, kose: state.orig.length / 3, ucgen: state.index.length / 3, renkli: state.hasColor,
    cene: $('jaw').value, fdi: c.fdi ?? null,
    tohum: r3(c.seed), merkez: r3(c.margin.O), eksen: r3(c.margin.a),
    duzeltildi: diff > 0.05, ortalamaFarkMm: +diff.toFixed(3),
    yontem: c.margin.manual ? 'cizim' : diff > 0.05 ? 'surukleme' : 'otomatik', // doğru çizgi nasıl elde edildi
    tahmin: pred.points.map(r3), dogru: c.margin.points.map(r3),
    kayitAdi: `${state.name}__${c.fdi || 'dis'}__${stamp}.json`,
  };
  let where = '';
  try {
    const res = await fetch('/kaydet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec) });
    if (!res.ok) throw new Error(res.status);
    where = 'marjin-veri klasörüne kaydedildi';
  } catch {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rec)], { type: 'application/json' }));
    a.download = rec.kayitAdi; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    where = 'dosya olarak indirildi';
  }
  c.confirmed = true; confirmedCount++;
  drawCandidate(c);
  renderToothBox();
  status(`${c.fdi || 'Diş'} onaylandı (${rec.duzeltildi ? `tahminden ortalama ${diff.toFixed(2)} mm düzeltilmişti` : 'tahmin doğruydu'}), ${where}. Bu oturumda ${confirmedCount} onay.`);
}
$('confirmBtn').addEventListener('click', confirmActive);
$('focusBtn').addEventListener('click', () => focusTooth(state.active));
$('deselBtn').addEventListener('click', () => { const c = state.active; if (c && c.selected && !draw.on) toggleAt(c.seed.clone()); });
$('toothAdv').addEventListener('toggle', drawAxisArrow);

// Diş listesi: her tahmin bir çip; renk = durum (sarı tahmin, kırmızı seçili, yeşil onaylı, turuncu kole yok)
function renderTeethList() {
  const box = $('teethList');
  box.innerHTML = '';
  const byFdi = (a, b) => (a.fdi ?? 99) - (b.fdi ?? 99);
  const main = state.cands.filter((c) => c.likely !== false || c.selected).sort(byFdi);
  const rest = state.cands.filter((c) => c.likely === false && !c.selected).sort(byFdi);
  for (const c of [...main, ...(rest.length ? [null] : []), ...rest]) {
    if (!c) {
      const h = document.createElement('div');
      h.className = 'chip-sep';
      h.textContent = state.orderUsed ? 'İş emrinde olmayan dişler' : 'Olası diğer dişler (karşı çene yok)';
      h.title = 'Karşı çene olmadan kesin ayrılamadı. Kesikse tıklayıp seç ya da karşı çeneyi ekle.';
      box.appendChild(h);
      continue;
    }
    const b = document.createElement('button');
    const cls = !c.selected ? '' : c.collarFailed ? 'fail' : c.confirmed ? 'ok' : 'sel';
    b.className = `chip ${cls}${state.active === c && c.selected ? ' active' : ''}${c.likely === false && !c.selected ? ' dim' : ''}`;
    b.innerHTML = `<span class="dot"></span>${c.fdi ?? '?'}`;
    b.title = !c.selected ? 'Tahmin — seçmek için tıkla' : c.collarFailed ? 'Seçili — kole kurulamadı' : c.confirmed ? 'Seçili — marjin onaylı' : 'Seçili';
    b.addEventListener('click', async () => {
      if (draw.on || edit.on) return;
      if (!c.selected) await toggleAt(c.seed.clone());
      state.active = c;
      renderToothBox(); renderTeethList();
      focusTooth(c);
    });
    box.appendChild(b);
  }
  if (state.mesh) drawLabels(); // etiket renkleri de durumu göstersin
}

function refreshUI() {
  const n = selected().length;
  $('candInfo').textContent = state.mesh ? `${n} / ${state.cands.length} seçili` : '';
  renderTeethList();
  $('clearSel').hidden = n < 2;
  $('editBtn').disabled = !n && !edit.on;
  const a = state.active;
  $('resetEdit').hidden = !(a && a.selected && a.autoMargin && a.autoMargin.points.some((p, k) => p.distanceToSquared(a.margin.points[k]) > 1e-6));
  renderer.domElement.style.cursor = state.mesh ? 'pointer' : '';
}
$('clearSel').addEventListener('click', () => {
  for (const c of selected()) { c.selected = false; drawCandidate(c); }
  updateDitches(); refreshUI(); status('Seçim temizlendi.');
});

// ---------- Fare ----------
const raycaster = new THREE.Raycaster();
raycaster.firstHitOnly = true; // BVH yalnızca en yakın çarpmayı arar
let downAt = null, clickTimer = 0;
// Modelin BVH'si yalnızca art arda çok ışın atılan düzenleme/çizim modunda kurulur ve geometri
// değişene kadar kullanılır. Normal tıklamada diş seçilince geometri hemen yeniden üretildiği için
// ağaç boşa giderdi. Kurulum ~270 ms / milyon üçgen, düz ışın ~65 ms / milyon üçgen: o tıklama
// beklemesin diye ağaç hazır olana kadar düz ışın kullanılır (acceleratedRaycast ağaç yoksa düz ışına döner).
// indirect: üçgen sırası (state.index ile paylaşılabilir) bozulmaz.
let bvhTimer = 0;
function ensureMeshBVH() {
  if (state.mesh.geometry.boundsTree || bvhTimer) return;
  bvhTimer = setTimeout(() => {
    bvhTimer = 0;
    const g = state.mesh?.geometry;
    if (g && !g.boundsTree) g.boundsTree = new MeshBVH(g, { indirect: true });
  }, 30);
}
function hitAt(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  state.mesh.raycast = acceleratedRaycast;
  if (edit.on || draw.on) ensureMeshBVH();
  return raycaster.intersectObject(state.mesh)[0];
}
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !state.mesh || !downAt || edit.on) return; // düzenlerken tıklama seçim değiştirmez
  if (Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return; // sürükleme = döndürme
  const hit = hitAt(e);
  if (!hit) return;
  if (draw.on) { addDrawPoint(hit.point, e); return; } // çizerken tıklama nokta ekler
  clearTimeout(clickTimer); // çift tıklamayla karışmasın
  clickTimer = setTimeout(() => toggleAt(hit.point), 260);
});
renderer.domElement.addEventListener('dblclick', (e) => {
  clearTimeout(clickTimer);
  if (!state.mesh) return;
  const hit = hitAt(e);
  if (hit) focusAt(hit.point);
});

// ---------- Oluk ----------
// Seçili dişlerin çevresinde kole kurar: modelin geometrisi orijinalden her seferinde yeniden üretilir
function updateDitches() {
  if (!state.mesh) return;
  const teeth = selected().map((c) => {
    const s = c.settings || { mode: 'global' };
    return {
      margin: c.margin,
      depth: s.mode === 'tooth' ? s.depth : state.depth,
      regional: s.mode === 'regional', depthBuc: s.buc, depthLing: s.ling, depthProx: s.prox,
      buccal: buccalDir(c),
      wall: state.wall, wallAngle: state.wallAngle, floorW: state.floorW, smoothX: !!state.smoothX, style: state.style || 'indir', gumProfile: state.gumProfile || 'yumusak', seamRelax: 6,
    };
  });
  let pos = state.orig, col = state.origCol, index = state.index, report = { ok: 0, failed: 0 }, isNew = null;
  const narrowed = [];
  if (teeth.length) {
    // Kole kurulamayan dişlerde (çoğunlukla bant komşu dişe değiyor) genişlik o diş için kademeli azaltılır;
    // bu deneme buildCollars içinde yalnızca o dişte yapılır (tüm dişleri baştan kurmadan)
    const minWidth = state.style === 'indir' ? 0.3 : 0.5;
    ({ pos, col, index, report, isNew } = buildCollars(state.orig, state.origCol, state.index, teeth, state.width, { minWidth }));
    report.widthUsed.forEach((w, i) => { if (w != null) narrowed[i] = w; });
  }
  const sel = selected();
  // Kole kurulamayan dişleri turuncu çiz
  for (const c of state.cands) {
    const failed = c.selected && report.failedIdx ? report.failedIdx.includes(sel.indexOf(c)) : false;
    if (!!c.collarFailed !== failed) { c.collarFailed = failed; drawCandidate(c); }
  }
  renderTeethList();
  if (state.active) {
    const b = $('toothState');
    if (state.active.collarFailed) { b.textContent = 'kole kurulamadı'; b.className = 'badge fail'; }
  }
  const notes = narrowed.map((w, i) => (w && !report.failedIdx.includes(i) ? `${sel[i].fdi || 'diş'}: ${w.toFixed(1)} mm` : null)).filter(Boolean);
  if (notes.length) status(`Komşu dişe çok yakın olduğu için oluk genişliği düşürüldü → ${notes.join(', ')}.`);
  // Otomatik seçilenleri kısaca göster
  $('autoInfo').textContent = !sel.length ? 'Genişlik, duvar ve eksen her diş için otomatik ayarlanır.'
    : state.style === 'indir'
      ? `Marjin ${state.depth.toFixed(1)} mm köke doğru indirildi; diş duvarı dişin eğimini izliyor, dişeti ${state.width.toFixed(2)} mm içinde hafif eğimle bağlanıyor${notes.length ? ` (${notes.join(', ')} — komşu dişe yakın)` : ''}.`
      : `Oluk: genişlik ${state.width.toFixed(1)} mm${notes.length ? ` (${notes.join(', ')} — komşu dişe yakın)` : ''}, ${({ dik: 'dik duvar', emergence: 'dişin eğiminde duvar', egimli: `${state.wallAngle}° açılı duvar` })[state.wall]}.`;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos === state.orig ? new Float32Array(pos) : pos, 3));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col === state.origCol ? new Float32Array(col) : col, 3));
  g.setIndex(new THREE.BufferAttribute(index instanceof Uint32Array ? index : new Uint32Array(index), 1));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  const tinted = tintCollar(g, teeth.length > 0, isNew);
  state.mesh.geometry.dispose();
  state.mesh.geometry = g;
  // Karşılaştırma görünümünden normale dön (setCompare 'diff' kendisi tekrar boyar)
  if (typeof clearDiff === 'function') {
    clearDiff();
    applyLook(tinted);
    state.mesh.material.needsUpdate = true;
    if (cmpMode !== 'diff') {
      cmpMode = 'result';
      for (const b of document.querySelectorAll('[data-cmp]')) b.classList.toggle('active', b.dataset.cmp === 'result');
      $('diffInfo').hidden = true;
    }
  }
  if (report.failed) {
    const nm = (c) => c.fdi || 'diş';
    const edge = (report.edgeIdx || []).map((i) => sel[i]);
    const other = sel.filter((c) => c.collarFailed && !edge.includes(c));
    const parts = [];
    if (edge.length) parts.push(`${edge.map(nm).join(', ')}: marjin taramanın açık kenarına çok yakın (orada dişeti taranmamış); çizgiyi kenardan uzaklaştır`);
    if (other.length) parts.push(`${other.map(nm).join(', ')}: "Marjini düzenle" ile çizgiyi dişe oturt ya da genişliği azalt`);
    status(`Dikkat, kole oluşturulamadı (turuncu çizgi) → ${parts.join(' · ')}.`);
  }
  return report;
}

// Kole yüzeyini (eklenen duvar, taban, geçiş) ekranda belirgin renkle gösterir; gerçek renkler dışa aktarma
// için g.userData.exportCol'da saklanır (renksiz taramada null: dosyaya renk yazılmaz).
// Düz doygun mavi gerçek rengi ve gölgeyi siliyor, üçgen kenarları tırtıklı bir şerit gibi görünüyordu: gerçek renkle
// karıştırılır (yüzeyin biçimi okunur kalır).
const COLLAR_TINT = [0.35, 0.7, 1.0], TINT_MIX = 0.45;
function tintCollar(g, any, newMask = null) {
  if (!any || !$('showCollar').checked || state.look === 'model') return false;
  if (!newMask && !state.origKeys) {
    state.origKeys = new Set();
    const O = state.orig;
    for (let i = 0; i < O.length / 3; i++) state.origKeys.add(`${O[i * 3]},${O[i * 3 + 1]},${O[i * 3 + 2]}`);
  }
  const P = g.attributes.position.array, n = P.length / 3;
  const real = g.attributes.color ? g.attributes.color.array : null;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const isNew = newMask ? newMask[i] === 1 : !state.origKeys.has(`${P[i * 3]},${P[i * 3 + 1]},${P[i * 3 + 2]}`);
    const base = real ? [real[i * 3], real[i * 3 + 1], real[i * 3 + 2]] : [0.85, 0.83, 0.77];
    if (isNew) for (let c = 0; c < 3; c++) col[i * 3 + c] = base[c] * (1 - TINT_MIX) + COLLAR_TINT[c] * TINT_MIX;
    else col.set(base, i * 3);
  }
  g.userData.exportCol = real ? new Float32Array(real) : null;
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return true;
}

// Görünüm: 'renk' = taramanın kendi renkleri (marjin seçerken dişeti görünsün); 'model' = tek renk alçı model
// (Exocad'in kolesi açılmış modeli gibi: kole hattı ışık ve gölgeyle belirgin). Yalnız ekranı değiştirir, dışa
// aktarılan dosyanın renkleri aynı kalır.
const PLASTER = 0xd9d3c5;
function applyLook(tinted = false) {
  const m = state.mesh?.material; if (!m) return;
  m.vertexColors = state.look !== 'model' && (!!state.mesh.geometry.attributes.color && (!!state.origCol || tinted));
  m.color.set(m.vertexColors ? 0xffffff : PLASTER);
  // Model görünümünde düz gölgelendirme: dar ve derin oluğun dibinde ve marjin kenarında yüzey keskin kıvrılıyor; köşe
  // normallerinin ortalaması iki yanı karıştırıp kole bandını testere dişi gibi koyu lekeli gösteriyordu (2026-11-30).
  // Geometri doğru (düz gölgelendirmede leke yok); yalnız ekran.
  m.flatShading = state.look === 'model';
  m.needsUpdate = true;
}
function setLook(look) {
  if (state.look === look) return;
  state.look = look;
  for (const b of document.querySelectorAll('[data-look]')) b.classList.toggle('active', b.dataset.look === look);
  for (const c of state.cands) drawCandidate(c);
  if (state.mesh && cmpMode !== 'diff') setCompare(cmpMode);
}
for (const b of document.querySelectorAll('[data-look]')) b.addEventListener('click', () => setLook(b.dataset.look));

let pendingTimer = 0;
function scheduleUpdate() { clearTimeout(pendingTimer); pendingTimer = setTimeout(updateDitches, 60); }
$('showCollar').addEventListener('change', () => { if (state.mesh && cmpMode !== 'original') setCompare(cmpMode); });
const syncDepthSeg = () => { for (const b of document.querySelectorAll('#depthSeg button')) b.classList.toggle('active', Math.abs(Number(b.dataset.d) - state.depth) < 1e-6); };
$('depth').addEventListener('input', (e) => { state.depth = Number(e.target.value); $('depthVal').textContent = state.depth.toFixed(2) + ' mm'; syncDepthSeg(); scheduleUpdate(); });
for (const b of document.querySelectorAll('#depthSeg button')) b.addEventListener('click', () => {
  $('depth').value = b.dataset.d; $('depth').dispatchEvent(new Event('input'));
});
$('autoWidth').addEventListener('change', (e) => {
  $('widthRow').hidden = e.target.checked;
  if (e.target.checked) { state.width = 1.4; $('width').value = 1.4; $('widthVal').textContent = '1.40 mm'; scheduleUpdate(); }
});
$('width').addEventListener('input', (e) => { state.width = Number(e.target.value); $('widthVal').textContent = state.width.toFixed(2) + ' mm'; scheduleUpdate(); });
// ---------- Kole ayarları (genel) ----------
state.wall = 'dik'; state.wallAngle = 10; state.floorW = 0.3;
$('wall').addEventListener('change', (e) => { state.wall = e.target.value; $('wallAngleRow').hidden = state.wall !== 'egimli'; scheduleUpdate(); });
$('wallAngle').addEventListener('input', (e) => { state.wallAngle = Number(e.target.value); $('wallAngleVal').textContent = state.wallAngle + '°'; scheduleUpdate(); });
$('floorW').addEventListener('input', (e) => { state.floorW = Number(e.target.value); $('floorWVal').textContent = state.floorW.toFixed(2) + ' mm'; scheduleUpdate(); });

// ---------- Aktif diş: derinlik modu ve giriş ekseni ----------
// Bukkal yön: arkın merkezinden dişe doğru (oklüzal düzlemde)
function buccalDir(c) {
  const cen = centroid(c.margin), occ = state.frame.occ;
  const b = cen.clone().sub(state.center);
  b.addScaledVector(occ, -b.dot(occ));
  return b.lengthSq() > 1e-6 ? b.normalize() : state.frame.front.clone();
}
let axisArrow = null;
function drawAxisArrow() {
  if (axisArrow) { scene.remove(axisArrow); axisArrow = null; }
  const c = state.active;
  // Ok yalnızca eksen ayarları açıkken gösterilir (mavi koleyle karışmasın diye turuncu)
  if (!c || !c.selected || !$('toothAdv').open) return;
  axisArrow = new THREE.ArrowHelper(c.margin.a.clone(), centroid(c.margin).addScaledVector(c.margin.a, 1.0), 6, 0xff9f1a, 1.2, 0.6);
  scene.add(axisArrow);
}
function renderToothBox() {
  const c = state.active;
  $('toothBox').hidden = !(c && c.selected);
  drawAxisArrow();
  if (!c || !c.selected) return;
  const s = c.settings;
  $('activeName').textContent = c.fdi ?? `#${state.cands.indexOf(c) + 1}`;
  const edited = c.autoMargin && c.autoMargin.points.some((p, k) => p.distanceToSquared(c.margin.points[k]) > 1e-6);
  const badge = $('toothState');
  [badge.textContent, badge.className] = c.collarFailed ? ['kole kurulamadı', 'badge fail']
    : c.confirmed ? ['onaylı', 'badge ok'] : edited ? ['düzeltildi', 'badge edit'] : ['otomatik', 'badge'];
  $('confirmInfo').textContent = c.confirmed ? '✓ Onaylandı ve kaydedildi.' : '';
  renderTeethList();
  $('depthMode').value = s.mode;
  $('dmTooth').hidden = s.mode !== 'tooth';
  $('dmRegional').hidden = s.mode !== 'regional';
  for (const [id, key] of [['tDepth', 'depth'], ['tBuc', 'buc'], ['tLing', 'ling'], ['tProx', 'prox']]) {
    $(id).value = s[key]; $(id + 'Val').textContent = Number(s[key]).toFixed(2) + ' mm';
  }
  for (const id of ['tiltBL', 'tiltMD']) { $(id).value = s[id]; $(id + 'Val').textContent = s[id] + '°'; }
  if (typeof fillFdiFix === 'function') fillFdiFix();
}
$('depthMode').addEventListener('change', (e) => {
  const c = state.active; if (!c) return;
  pushHistory();
  c.settings.mode = e.target.value;
  renderToothBox(); scheduleUpdate();
});
for (const [id, key] of [['tDepth', 'depth'], ['tBuc', 'buc'], ['tLing', 'ling'], ['tProx', 'prox']]) {
  $(id).addEventListener('input', (e) => {
    const c = state.active; if (!c) return;
    c.settings[key] = Number(e.target.value);
    $(id + 'Val').textContent = c.settings[key].toFixed(2) + ' mm';
    scheduleUpdate();
  });
  $(id).addEventListener('pointerdown', () => pushHistory());
}
function applyTilt(c) {
  const b = buccalDir(c), occAxis = c.autoAxis.clone();
  const md = new THREE.Vector3().crossVectors(occAxis, b).normalize(); // mezyal-distal eksen
  const ax = occAxis.clone()
    .applyAxisAngle(md, THREE.MathUtils.degToRad(c.settings.tiltBL))
    .applyAxisAngle(b, THREE.MathUtils.degToRad(c.settings.tiltMD));
  c.margin = reframeMargin(c.margin, ax);
  c.axis = ax;
  drawCandidate(c);
  drawAxisArrow();
}
for (const id of ['tiltBL', 'tiltMD']) {
  $(id).addEventListener('input', (e) => {
    const c = state.active; if (!c) return;
    c.settings[id] = Number(e.target.value);
    $(id + 'Val').textContent = c.settings[id] + '°';
    applyTilt(c);
    scheduleUpdate();
  });
  $(id).addEventListener('pointerdown', () => pushHistory());
}

$('showMargin').addEventListener('change', () => { for (const c of state.cands) if (c.tube) c.tube.visible = ($('showMargin').checked && c.likely !== false) || c.selected; });

// ---------- Dışa aktarma ----------
function exportModel(format) {
  // Ekrandaki mavi kole boyası dosyaya gitmez: geçici olarak gerçek renklerle (ya da renksiz) dışa aktar
  const geo = state.mesh.geometry, shown = geo.attributes.color;
  const tinted = 'exportCol' in geo.userData;
  if (tinted) {
    if (geo.userData.exportCol) geo.setAttribute('color', new THREE.BufferAttribute(geo.userData.exportCol, 3));
    else geo.deleteAttribute('color');
  }
  try { return exportMesh(state.mesh, format); } finally { if (tinted) geo.setAttribute('color', shown); }
}
function exportMesh(mesh, format) {
  if (format === 'stl') return new Blob([new STLExporter().parse(mesh, { binary: true })], { type: 'model/stl' });
  if (format === 'ply') return new Blob([new PLYExporter().parse(mesh, () => {}, { binary: true, excludeAttributes: ['normal'] })], { type: 'application/octet-stream' });
  if (format === 'obj') return new Blob([new OBJExporter().parse(mesh)], { type: 'text/plain' });
  throw new Error('bilinmeyen format');
}
$('export').addEventListener('click', () => {
  if (!state.mesh) return;
  const fmt = $('format').value;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(exportModel(fmt));
  a.download = `${state.name}_oluklu.${fmt}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  status(`${a.download} indirildi.`);
});

// ---------- Geri al / yinele ----------
const history = { undo: [], redo: [] };
function snapshot() {
  return {
    depth: state.depth, width: state.width, wall: state.wall, wallAngle: state.wallAngle, floorW: state.floorW,
    active: state.cands.indexOf(state.active),
    cands: state.cands.map((c) => ({
      seed: c.seed.clone(), axis: c.axis?.clone(), autoAxis: c.autoAxis?.clone(), fdi: c.fdi,
      margin: cloneMargin(c.margin), autoMargin: c.autoMargin ? cloneMargin(c.autoMargin) : null,
      selected: c.selected, refined: c.refined, settings: c.settings ? { ...c.settings } : null,
    })),
  };
}
function restore(s) {
  for (const c of state.cands) if (c.tube) { scene.remove(c.tube); c.tube.geometry.dispose(); c.tube.material.dispose(); }
  removeLabels();
  state.cands = s.cands.map((r) => ({ ...r, margin: cloneMargin(r.margin), settings: r.settings ? { ...r.settings } : null, tube: null }));
  for (const c of state.cands) drawCandidate(c);
  Object.assign(state, { depth: s.depth, width: s.width, wall: s.wall, wallAngle: s.wallAngle, floorW: s.floorW });
  state.active = s.active >= 0 ? state.cands[s.active] : null;
  for (const [id, v, txt] of [['depth', s.depth, s.depth.toFixed(2) + ' mm'], ['width', s.width, s.width.toFixed(2) + ' mm'], ['wallAngle', s.wallAngle, s.wallAngle + '°'], ['floorW', s.floorW, s.floorW.toFixed(2) + ' mm']]) {
    $(id).value = v; $(id + 'Val').textContent = txt;
  }
  $('wall').value = s.wall; $('wallAngleRow').hidden = s.wall !== 'egimli';
  syncDepthSeg();
  if (edit.on) placeHandles();
  drawLabels();
  updateDitches(); refreshUI(); renderToothBox();
}
function pushHistory() {
  if (!state.mesh) return;
  history.undo.push(snapshot());
  if (history.undo.length > 50) history.undo.shift();
  history.redo = [];
  updateHistoryButtons();
}
function undo() { if (!history.undo.length) return; history.redo.push(snapshot()); restore(history.undo.pop()); updateHistoryButtons(); status('Geri alındı.'); }
function redo() { if (!history.redo.length) return; history.undo.push(snapshot()); restore(history.redo.pop()); updateHistoryButtons(); status('Yinelendi.'); }
function updateHistoryButtons() { $('undoBtn').disabled = !history.undo.length; $('redoBtn').disabled = !history.redo.length; }
$('undoBtn').addEventListener('click', undo);
$('redoBtn').addEventListener('click', redo);
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
});
// Değişiklik başlamadan önce anlık görüntü al
for (const id of ['depth', 'width', 'wallAngle', 'floorW']) $(id).addEventListener('pointerdown', () => pushHistory());
$('wall').addEventListener('focus', () => pushHistory());
$('clearSel').addEventListener('pointerdown', () => pushHistory());
$('resetEdit').addEventListener('pointerdown', () => pushHistory());

// ---------- Otomatik diş numarası (FDI, tahmini) ----------
const TOOTH_W = { lower: [5.4, 5.9, 6.9, 7.0, 7.1, 11.0, 10.5, 10.0], upper: [8.6, 6.6, 7.6, 7.0, 6.6, 10.2, 9.0, 8.5] };
// ---------- İş emri (.dentalProject / .constructionInfo) ----------
// Yay boyunca uzunluktan numara tahmini ağız boyutuna göre ±1 diş kayar ve tek çenede kesik/doğal ayrımı
// güvenilir değildir. Tarayıcının iş emri hangi dişlerin çalışılacağını kesin söyler: adaylar iş emrindeki
// dişlerle (aynı yanda, sırası korunarak, en fazla 2 diş kayma ile) eşleştirilir.
function parseOrder(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const out = [];
  for (const t of doc.getElementsByTagName('Tooth')) {
    const num = parseInt(t.getElementsByTagName('Number')[0]?.textContent, 10);
    const type = t.getElementsByTagName('ReconstructionType')[0]?.textContent || '';
    if (!(num >= 11 && num <= 48) || /antagonist|none/i.test(type)) continue;
    if (!out.some((o) => o.fdi === num)) out.push({ fdi: num, type });
  }
  return out;
}
function applyOrder() {
  state.orderUsed = false; state.orderMissing = [];
  if (!state.order?.length || !state.cands.length || !state.fdiLast) return false;
  const jaw = $('jaw').value, isUp = (f) => [1, 2].includes(Math.floor(f / 10));
  const want = state.order.filter((t) => isUp(t.fdi) === (jaw === 'upper') && !/pontic/i.test(t.type));
  if (!want.length) return false;
  const W = TOOTH_W[jaw], centers = []; let acc = 0;
  for (const w of W) { centers.push(acc + w / 2); acc += w; }
  // Adayın yay üzerindeki tahmini sırası (1…8, ara değerli)
  // 8. dişten öte diş yoktur: yay uzasa da tahmin 8.3'te kesilir (tek duran 48 "9.5" çıkıp eşleşmiyordu)
  const jEst = (s) => { if (s <= centers[0]) return 1; for (let i = 1; i < 8; i++) if (s <= centers[i]) return i + (s - centers[i - 1]) / (centers[i] - centers[i - 1]); return Math.min(8.3, 8 + (s - centers[7]) / W[7]); };
  const info = state.cands.map((c, i) => ({ c, s: state.fdiLast[i].s, side: state.fdiLast[i].side }));
  const missing = [];
  // Her yan ayrı hizalanır (orta hat korunur). Bütün arkı tek sıra alıp ±4 dişlik toplu kayma denemek ön dişlerde
  // 1 dişlik kaymalar seçtirip 52 dişte doğru numarayı 37 → 27 düşürdü.
  for (const side of [1, -1]) {
    const quad = jaw === 'lower' ? (side > 0 ? 4 : 3) : (side > 0 ? 1 : 2);
    const T = want.filter((t) => Math.floor(t.fdi / 10) === quad).sort((a, b) => a.fdi - b.fdi);
    const C = info.filter((p) => p.side === side).sort((a, b) => a.s - b.s);
    // Sıralı hizalama: eşleşme maliyeti kayma² − 2.25 (1.5 dişten az kayma), atlamak 0. İş emri gövdeleri de
    // "kron" diye listeleyebildiği için kaymayı ucuz tutmak, tam oturan eşleşmeler yerine kaymış ama daha çok eşleşme
    // seçtiriyordu (alt çenede 5 doğru numara → 1).
    const n = C.length, m = T.length;
    const align = (delta) => {
      const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1)), B = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));
      for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
        if (!i && !j) continue;
        let best = Infinity, how = 0;
        if (i && D[i - 1][j] < best) { best = D[i - 1][j]; how = 1; }
        if (j && D[i][j - 1] < best) { best = D[i][j - 1]; how = 2; }
        if (i && j) { const d = Math.abs(jEst(C[i - 1].s) + delta - (T[j - 1].fdi % 10)); const cost = d * d - 2.25; if (cost < 0 && D[i - 1][j - 1] + cost < best) { best = D[i - 1][j - 1] + cost; how = 3; } }
        D[i][j] = best; B[i][j] = how;
      }
      return { cost: D[n][m] + SHIFT_PEN * Math.abs(delta), B };
    };
    // Bu yanın tahminleri topluca kaymış olabilir (eksik dişli ark, yanlış ölçek): ±2 diş denenir, kayma cezalı
    const SHIFT_PEN = state.orderShiftPen ?? 1.0, SHIFT_MAX = SHIFT_PEN >= 99 ? 0 : 2;
    let bestA = null;
    for (let delta = -SHIFT_MAX; delta <= SHIFT_MAX + 1e-9; delta += 0.25) { const a = align(delta); if (!bestA || a.cost < bestA.cost - 1e-9) bestA = a; }
    const B = bestA.B, got = new Set();
    for (let i = n, j = m; i || j;) {
      const h = B[i][j];
      if (h === 3) { C[i - 1].c.fdi = T[j - 1].fdi; C[i - 1].matched = true; got.add(j - 1); i--; j--; } else if (h === 1) i--; else j--;
    }
    T.forEach((t, k) => { if (!got.has(k)) missing.push(t.fdi); });
  }
  const used = new Set(info.filter((p) => p.matched).map((p) => p.c.fdi));
  for (const p of info) {
    p.c.likely = !!p.matched;
    if (!p.matched && used.has(p.c.fdi)) p.c.fdi = null; // iş emrindeki numarayı başka bir aday almış
    drawCandidate(p.c);
  }
  state.orderUsed = true; state.orderMissing = missing.sort((a, b) => a - b);
  drawLabels();
  return true;
}
function orderStatus(sec) {
  const k = state.cands.filter((c) => c.likely !== false).length;
  const all = state.order.filter((t) => !/pontic/i.test(t.type)).map((t) => t.fdi).sort((a, b) => a - b);
  let msg = `İş emri: ${all.join(', ')}. ${k} kesik diş bulundu${sec ? ` (${sec} sn)` : ''}.`;
  if (state.orderMissing.length) msg += ` Bulunamayan: ${state.orderMissing.join(', ')} (gövde olabilir; kesikse dişin üstüne tıkla).`;
  status(msg);
}

const ARC_SCALE = 1.2;
function assignFDI() {
  if (!state.mesh || !state.cands.length) return;
  const fdi = fdiForPoints(state.cands.map((c) => centroid(c.margin)), state.cands.map((c) => marginDiameter(c.margin)));
  state.cands.forEach((c, i) => { c.fdi = fdi[i]; });
  drawLabels();
  renderToothBox();
}
const marginDiameter = (m) => { const c = centroid(m); let r = 0; for (const p of m.points) r += p.distanceTo(c); return (2 * r) / m.points.length; };
// Verilen noktalar (diş merkezleri) ve marjin çapları için tahmini FDI numaraları (aynı çenede sıralı, tekrar yok)
function fdiForPoints(points, diam = []) {
  if (state.fdiMethod === 'parabol') return fdiParabola(points, diam);
  const jaw = $('jaw').value, { occ, front, right } = state.frame;
  const pr = jaw === 'lower' ? right : right.clone().negate(); // hastanın sağı
  // Ark çizgisi (2026-11-28): parabol arka dişlerde yayı kısa ölçüyordu (alt 46 → 45). Diş tepeleri
  // arkın içindeki bir merkezden açıya göre gruplanır; her açıdaki ortanca uzaklık gerçek ark çizgisini verir.
  const P = state.orig, nv = P.length / 3, step = Math.max(1, Math.floor(nv / 40000));
  const H = [];
  for (let i = 0; i < nv; i += step) {
    const q = new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).sub(state.center);
    H.push([q.dot(pr), q.dot(front), q.dot(occ)]);
  }
  const hs = H.map((h) => h[2]).sort((a, b) => a - b), hCut = hs[Math.floor(hs.length * 0.7)];
  const top = H.filter((h) => h[2] >= hCut);
  // Orta hat: en öndeki tepe noktalarının ortası; kutup: tepe noktalarının ağırlık merkezi derinliğinde
  const ys = top.map((t) => t[1]).sort((a, b) => a - b), yFront = ys[Math.floor(ys.length * 0.99)];
  const fr = top.filter((t) => t[1] > yFront - 3);
  const xm = fr.reduce((s, t) => s + t[0], 0) / fr.length;
  const yc = top.reduce((s, t) => s + t[1], 0) / top.length;
  const NB = 180, rb = Array.from({ length: NB }, () => []);
  const ang = (x, y) => { let a = Math.atan2(y - yc, x - xm); if (a < -Math.PI / 2) a += 2 * Math.PI; return a; }; // -90°…270°, ön = 90°
  const bin = (a) => Math.max(0, Math.min(NB - 1, Math.floor(((a + Math.PI / 2) / (2 * Math.PI)) * NB)));
  for (const [x, y] of top) rb[bin(ang(x, y))].push(Math.hypot(x - xm, y - yc));
  const rad = rb.map((b) => { if (b.length < 3) return NaN; b.sort((p, q) => p - q); return b[b.length >> 1]; });
  // Boş açıları komşulardan doldur
  for (let k = 0; k < NB; k++) if (!Number.isFinite(rad[k])) {
    let l = k - 1; while (l >= 0 && !Number.isFinite(rad[l])) l--;
    let r = k + 1; while (r < NB && !Number.isFinite(rad[r])) r++;
    rad[k] = l >= 0 && r < NB ? (rad[l] + rad[r]) / 2 : l >= 0 ? rad[l] : r < NB ? rad[r] : 20;
  }
  const sm = rad.map((_, k) => { let s = 0, c = 0; for (let d = -2; d <= 2; d++) { const j = k + d; if (j >= 0 && j < NB) { s += rad[j]; c++; } } return s / c; });
  // Kümülatif yay uzunluğu (ön orta hattan, iki yöne)
  const pt = (k) => { const a = ((k + 0.5) / NB) * 2 * Math.PI - Math.PI / 2; return [xm + sm[k] * Math.cos(a), yc + sm[k] * Math.sin(a)]; };
  const k0 = bin(Math.PI / 2), cum = new Float32Array(NB);
  for (let k = k0 + 1; k < NB; k++) { const [a, b] = pt(k - 1), [c, d] = pt(k); cum[k] = cum[k - 1] + Math.hypot(c - a, d - b); }
  for (let k = k0 - 1; k >= 0; k--) { const [a, b] = pt(k + 1), [c, d] = pt(k); cum[k] = cum[k + 1] + Math.hypot(c - a, d - b); }
  const pts = points.map((p0) => {
    const q = p0.clone().sub(state.center), x = q.dot(pr), y = q.dot(front);
    const a = ang(x, y), f = ((a + Math.PI / 2) / (2 * Math.PI)) * NB - 0.5, k = Math.max(0, Math.min(NB - 2, Math.floor(f))), t = Math.max(0, Math.min(1, f - k));
    // Ön orta hattan küçük açılar hastanın sağı (x > xm → açı < 90°)
    // Tepe noktaları arkın yanaktan dile tüm genişliğini kapsadığı için yay, diş genişlikleri toplamından ~%20 uzun
    // çıkar (17 vaka, 75 Exocad dişi: doğru numara 28 → 47, ±1 içinde 58 → 65).
    return { s: (cum[k] * (1 - t) + cum[k + 1] * t) / ARC_SCALE, side: a < Math.PI / 2 ? 1 : -1 };
  });
  pts.forEach((p, i) => {
    p.d = diam[i];
    // Elle düzeltilen numara (fdiFix) orta hattı kaydırır: tüm dişler buna göre yeniden numaralanır
    p.u0 = p.side * p.s; const u = p.u0 - (state.midOff || 0); p.s = Math.abs(u); p.side = u >= 0 ? 1 : -1;
  });
  return numberBySide(pts, jaw);
}
// Marjin çapı ≥ 8.8 mm olan diş büyük azıdır (Exocad dişleri: azıların 9/11'i, küçük azıların 1/15'i bu boyda).
// Küçük ya da sıkışık arkta yay kısa kalınca kesik 46 "44" çıkıyordu. 75 dişte doğru 47 → 45 (iki geniş küçük azı).
const MOLAR_D = 8.8;
function numberBySide(pts, jaw) {
  state.fdiLast = pts; // ölçüm aracı için
  const out = new Array(pts.length).fill(null);
  const centers = []; let acc = 0;
  for (const w of TOOTH_W[jaw]) { centers.push(acc + w / 2); acc += w; }
  for (const side of [1, -1]) {
    const S = pts.map((p, i) => ({ ...p, i })).filter((p) => p.side === side).sort((a, b) => a.s - b.s);
    let last = -1;
    for (const p of S) {
      let j = centers.reduce((bi, c, i) => (Math.abs(c - p.s) < Math.abs(centers[bi] - p.s) ? i : bi), 0);
      if (p.d >= MOLAR_D && j >= 3 && j < 5) j = 5; // küçük azı sanılan büyük diş (ön dişlere uygulanmaz)
      if (j <= last) j = last + 1;
      if (j > 7 || p.s > acc + 6) continue; // 8. dişin ötesi (tarama artığı / retromolar doku): numarasız
      last = j;
      const quad = jaw === 'lower' ? (side > 0 ? 4 : 3) : (side > 0 ? 1 : 2);
      out[p.i] = quad * 10 + j + 1;
    }
  }
  return out;
}
// Eski yöntem (karşılaştırma için): diş tepelerine parabol
function fdiParabola(points, diam = []) {
  const jaw = $('jaw').value, { occ, front, right } = state.frame;
  const pr = jaw === 'lower' ? right : right.clone().negate(); // hastanın sağı
  // Ark eğrisi: dişlerin en yüksek noktalarına y = A·x² + B·x + C parabolü oturt
  const P = state.orig, nv = P.length / 3, step = Math.max(1, Math.floor(nv / 40000));
  const H = [];
  for (let i = 0; i < nv; i += step) {
    const q = new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]).sub(state.center);
    H.push([q.dot(pr), q.dot(front), q.dot(occ)]);
  }
  const hs = H.map((h) => h[2]).sort((a, b) => a - b), hCut = hs[Math.floor(hs.length * 0.7)];
  const top = H.filter((h) => h[2] >= hCut);
  // En küçük kareler (normal denklemler, 3×3)
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (const [x, y] of top) { const x2 = x * x; s0++; s1 += x; s2 += x2; s3 += x2 * x; s4 += x2 * x2; t0 += y; t1 += x * y; t2 += x2 * y; }
  const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const Mx = [[s4, s3, s2], [s3, s2, s1], [s2, s1, s0]], D = det3(Mx);
  const Aq = det3([[t2, s3, s2], [t1, s2, s1], [t0, s1, s0]]) / D, Bq = det3([[s4, t2, s2], [s3, t1, s1], [s2, t0, s0]]) / D;
  const x0 = Math.abs(Aq) > 1e-6 ? -Bq / (2 * Aq) : 0; // orta hat
  const arc = (x) => { // parabol boyunca x0'dan x'e yay uzunluğu
    let s = 0; const N = 60, dx = (x - x0) / N;
    for (let i = 0; i < N; i++) { const xm = x0 + (i + 0.5) * dx; s += Math.sqrt(1 + (2 * Aq * (xm - x0)) ** 2) * Math.abs(dx); }
    return s;
  };
  const pts = points.map((p0, i) => { const q = p0.clone().sub(state.center); const x = q.dot(pr); return { side: x >= x0 ? 1 : -1, s: arc(x), d: diam[i] }; });
  return numberBySide(pts, jaw);
}
let labels = [];
function removeLabels() { for (const l of labels) { scene.remove(l); l.material.map.dispose(); l.material.dispose(); } labels = []; }
function drawLabels() {
  removeLabels();
  for (const c of state.cands) {
    if (!c.fdi || (c.likely === false && !c.selected)) continue;
    const cv = document.createElement('canvas'); cv.width = 96; cv.height = 48;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = !c.selected ? 'rgba(23,26,33,.78)' : c.collarFailed ? 'rgba(255,159,26,.92)' : c.confirmed ? 'rgba(46,170,110,.92)' : 'rgba(255,77,79,.9)';
    ctx.beginPath(); ctx.roundRect(2, 2, 92, 44, 10); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 26px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(c.fdi), 48, 26);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    // Ekranda sabit boyut (yakınlaşınca dişi kapatmasın)
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false }));
    sp.scale.set(0.044, 0.022, 1);
    sp.position.copy(centroid(c.margin)).addScaledVector(state.frame.occ, 4.5);
    sp.renderOrder = 10;
    sp.visible = $('showMargin').checked;
    scene.add(sp); labels.push(sp);
  }
}
$('jaw').addEventListener('change', assignFDI);
// Numara düzeltme: aktif dişe yeni numara verilir, aynı çeyrekteki tüm dişler aynı miktarda kayar
function fillFdiFix() {
  const c = state.active, sel = $('fdiFix');
  if (!c) return;
  const quad = c.fdi ? Math.floor(c.fdi / 10) : ($('jaw').value === 'lower' ? 4 : 1);
  const opts = [];
  for (const q of $('jaw').value === 'lower' ? [4, 3] : [1, 2]) for (let i = 1; i <= 8; i++) opts.push(q * 10 + i);
  sel.innerHTML = '<option value="">—</option>' + opts.map((v) => `<option value="${v}">${v}</option>`).join('');
  sel.value = c.fdi ? String(c.fdi) : '';
}
$('fdiFix').addEventListener('change', (e) => {
  const c = state.active, nv = Number(e.target.value);
  if (!c || !nv) return;
  pushHistory();
  // Bir dişin numarası düzeltilince orta hat o dişe göre kaydırılır ve tüm dişler (iş emri varsa onunla) yeniden
  // numaralanır: ön bölge asimetrik taramada (v14) bütün numaralar birlikte kayıyordu, tek tek düzeltmek gerekmez.
  const i = state.cands.indexOf(c), p = state.fdiLast?.[i];
  if (p && p.u0 != null && state.fdiMethod !== 'parabol') {
    const jaw = $('jaw').value, W = TOOTH_W[jaw], j = nv % 10;
    let acc = 0; for (let k = 0; k < j - 1; k++) acc += W[k];
    const rightQ = jaw === 'lower' ? 4 : 1, want = (Math.floor(nv / 10) === rightQ ? 1 : -1) * (acc + W[j - 1] / 2);
    state.midOff = p.u0 - want;
    assignFDI();
    if (state.order) applyOrder();
  }
  for (const o of state.cands) if (o !== c && o.fdi === nv) o.fdi = null;
  c.fdi = nv;
  drawLabels(); renderTeethList(); renderToothBox();
  status(`Numara ${nv} olarak düzeltildi; diğer dişler buna göre yeniden numaralandı.`);
});
$('showMargin').addEventListener('change', () => { for (const l of labels) l.visible = $('showMargin').checked; });

// ---------- Önce / sonra karşılaştırma ----------
let cmpMode = 'result', diffOverlay = null;
function clearDiff() { if (diffOverlay) { scene.remove(diffOverlay); diffOverlay.geometry.dispose(); diffOverlay.material.dispose(); diffOverlay = null; } }
function setCompare(mode) {
  cmpMode = mode;
  for (const b of document.querySelectorAll('[data-cmp]')) b.classList.toggle('active', b.dataset.cmp === mode);
  clearDiff();
  $('diffInfo').hidden = mode !== 'diff';
  if (!state.mesh) return;
  if (mode === 'original') {
    // Orijinali göster (oluksuz)
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(state.orig), 3));
    if (state.origCol) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(state.origCol), 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(state.index), 1));
    g.computeVertexNormals();
    state.mesh.geometry.dispose(); state.mesh.geometry = g;
    applyLook();
    status('Orijinal tarama gösteriliyor.');
    return;
  }
  const rep = updateDitches();
  if (mode !== 'diff') { if (!rep?.failed) status('Oluklu model gösteriliyor.'); return; }
  // Fark: yeni eklenen yüzey camgöbeği, silinen orijinal yüzey yarı saydam kırmızı; geri kalan her şey birebir aynı
  const g = state.mesh.geometry, P = g.attributes.position.array, n = P.length / 3;
  const key = (A, i) => `${A[i * 3]},${A[i * 3 + 1]},${A[i * 3 + 2]}`;
  const origSet = new Set(); for (let i = 0; i < state.orig.length / 3; i++) origSet.add(key(state.orig, i));
  const outSet = new Set(); for (let i = 0; i < n; i++) outSet.add(key(P, i));
  const col = new Float32Array(n * 3);
  let added = 0;
  for (let i = 0; i < n; i++) {
    const isNew = !origSet.has(key(P, i));
    if (isNew) added++;
    col.set(isNew ? [0.15, 0.85, 0.95] : [0.55, 0.57, 0.6], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  state.mesh.material.vertexColors = true; state.mesh.material.color.set(0xffffff); state.mesh.material.needsUpdate = true;
  // Silinen orijinal üçgenler
  const removed = [];
  const I = state.index;
  for (let t = 0; t < I.length; t += 3) {
    if (outSet.has(key(state.orig, I[t])) && outSet.has(key(state.orig, I[t + 1])) && outSet.has(key(state.orig, I[t + 2]))) continue;
    for (let e = 0; e < 3; e++) removed.push(state.orig[I[t + e] * 3], state.orig[I[t + e] * 3 + 1], state.orig[I[t + e] * 3 + 2]);
  }
  const rg = new THREE.BufferGeometry();
  rg.setAttribute('position', new THREE.Float32BufferAttribute(removed, 3));
  diffOverlay = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: 0xff4d4f, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
  scene.add(diffOverlay);
  const changedNew = (g.index.count / 3) - (I.length / 3 - removed.length / 9);
  $('diffInfo').textContent = `Silinen orijinal üçgen: ${(removed.length / 9).toLocaleString('tr-TR')} (kırmızı) · eklenen yeni üçgen: ${changedNew.toLocaleString('tr-TR')} (camgöbeği). Gri bölgeler orijinalle birebir aynı.`;
  status('Fark gösteriliyor.');
}
for (const b of document.querySelectorAll('[data-cmp]')) b.addEventListener('click', () => setCompare(b.dataset.cmp));

refreshUI();
// Test ve hata ayıklama için
// Tema: 3B alanın arka planı da değişsin
function setSceneTheme(light) { scene.background = new THREE.Color(light ? 0xe6ebf2 : 0x0d1119); }
setSceneTheme(document.documentElement.dataset.theme === 'light');
function setBloody(on) { state.bloody = on; computePink(); if (state.mesh) predictAll(); }
function setSmoothX(on) { state.smoothX = on; if (state.mesh) scheduleUpdate(); }
function setStyle(s) { state.style = s; if (state.mesh) scheduleUpdate(); }
state.smoothX = true;

window.__app = { setLook, setUseModel: (on) => { state.useModel = on; }, fdiForPoints, applyOrder, fastMergeVertices, findToothSeeds, setAntagonistForTest: (g, n) => setAntagonist(g, n), antagDistAt: (p) => (state.antag ? antagDist(p.x, p.y, p.z) : NaN), plausible, computeMargin, setStyle, setSceneTheme, setBloody, setSmoothX, scheduleUpdate, updateDitches, focusTooth, selected, readFiles, toothGap, draw, setDrawing, addDrawPoint, finishDraw, confirmActive, state, edit, history, undo, redo, assignFDI, setCompare, setEditing, dragHandleTo, predictAll, toggleAt, candidateAt, exportModel, parseFile, loadGeometry, setView, focusAt, camera, controls, THREE };
