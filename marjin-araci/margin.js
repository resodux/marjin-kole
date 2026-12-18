// Marjin tespiti ve dişeti oluğu (ditch) algoritmaları.
// Tüm birimler milimetre (STL birimi) kabul edilir.
import * as THREE from 'three';

/** Tohum noktası etrafındaki yüzlerin alan ağırlıklı normal ortalamasıyla giriş (insersiyon) eksenini tahmin eder. */
export function estimateAxis(pos, index, seed, radius = 3) {
  const r2 = radius * radius;
  const sum = new THREE.Vector3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (let t = 0; t < index.length; t += 3) {
    const i0 = index[t] * 3, i1 = index[t + 1] * 3, i2 = index[t + 2] * 3;
    const cx = (pos[i0] + pos[i1] + pos[i2]) / 3 - seed.x;
    const cy = (pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3 - seed.y;
    const cz = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3 - seed.z;
    if (cx * cx + cy * cy + cz * cz > r2) continue;
    a.fromArray(pos, i0); b.fromArray(pos, i1); c.fromArray(pos, i2);
    e1.subVectors(b, a); e2.subVectors(c, a);
    sum.add(e1.cross(e2)); // uzunluğu = 2 × alan
  }
  if (sum.lengthSq() < 1e-12) return new THREE.Vector3(0, 0, 1);
  return sum.normalize();
}

function makeFrame(a) {
  const ref = Math.abs(a.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(a, ref).normalize();
  const v = new THREE.Vector3().crossVectors(a, u).normalize();
  return { u, v };
}

/**
 * Eksen etrafında nDir yarım düzlemle modeli keser, her kesitte (profil) marjin noktasını bulur.
 * Marjin = dişeti oluğundan (sulkus) önceki en servikal keskin dışbükey köşe.
 */
export function detectMargin(pos, index, seed, axis, opts = {}) {
  const {
    nDir = 180, rMax = 6, ds = 0.05, win = 0.2,
    convexDeg = 20, valleyRise = 0.15, minDrop = 1.8,
  } = opts;
  const O = seed.clone(), a = axis.clone().normalize();
  const { u, v } = makeFrame(a);
  const nV = pos.length / 3;

  // Tüm köşelerin yerel koordinatları (x: u, y: v, z: eksen)
  const lx = new Float32Array(nV), ly = new Float32Array(nV), lz = new Float32Array(nV);
  const near = new Uint8Array(nV);
  const lim2 = (rMax + 1.5) ** 2;
  for (let i = 0; i < nV; i++) {
    const qx = pos[i * 3] - O.x, qy = pos[i * 3 + 1] - O.y, qz = pos[i * 3 + 2] - O.z;
    const x = qx * u.x + qy * u.y + qz * u.z;
    const y = qx * v.x + qy * v.y + qz * v.z;
    const z = qx * a.x + qy * a.y + qz * a.z;
    lx[i] = x; ly[i] = y; lz[i] = z;
    if (x * x + y * y < lim2 && z > -15 && z < 5) near[i] = 1;
  }
  const tris = [];
  for (let t = 0; t < index.length; t += 3) {
    if (near[index[t]] || near[index[t + 1]] || near[index[t + 2]]) tris.push(index[t], index[t + 1], index[t + 2]);
  }

  const R = new Float64Array(nDir).fill(NaN), Z = new Float64Array(nDir).fill(NaN);
  const m = Math.max(2, Math.round(win / ds));

  // Komşu dişler (opts.others: bulunmuş diğer dişlerin merkezleri): kesit, iki diş merkezinin ortasından 0.6 mm
  // öteye geçmez. Yan yana iki kesik dişte (35–36) profil komşunun duvarına çıkıp onun marjinini seçiyordu.
  const nb = [];
  for (const p of opts.others || []) {
    const qx = p.x - O.x, qy = p.y - O.y, qz = p.z - O.z;
    const x = qx * u.x + qy * u.y + qz * u.z, y = qx * v.x + qy * v.y + qz * v.z;
    if (x * x + y * y > 3 * 3) nb.push([x, y]); // 3 mm'den yakını aynı diş
  }
  const rMaxAt = (c, s) => {
    let r = rMax;
    for (const [x, y] of nb) { const d = x * c + y * s; if (d > 0) r = Math.min(r, (x * x + y * y) / (2 * d) + 0.6); }
    return Math.max(2, r);
  };
  // Her kesitte birden fazla aday nokta topla
  const cands = [], profs = [];
  const bins = binTris(tris, lx, ly, nDir);
  for (let k = 0; k < nDir; k++) {
    const phi = (2 * Math.PI * k) / nDir;
    const c = Math.cos(phi), s = Math.sin(phi);
    const prof = cutProfile(bins[k], lx, ly, lz, nV, c, s, nb.length ? rMaxAt(c, s) : rMax, opts.pink || null);
    profs.push(prof ? resample(prof.R, prof.Z, ds) : null);
    cands.push(!prof ? [] : opts.model ? learnedCandidates(prof, ds, opts) : profileCandidates(prof, ds, m, convexDeg, minDrop, opts));
  }
  // Tüm çevrede en güçlü ve en düzgün kapalı çizgiyi seç (dinamik programlama)
  const pick = bestClosedPath(cands, opts);
  if (opts.debugOut) Object.assign(opts.debugOut, { cands, pick, profs });
  let valid = 0;
  for (let k = 0; k < nDir; k++) if (pick[k]) { R[k] = pick[k].r; Z[k] = pick[k].z; valid++; }
  if (valid < nDir * (opts.minValidRatio ?? 0.4)) return null;

  fillGaps(R, Z);
  rejectOutliers(R, Z, 4, 0.4, 0.6);
  fillGaps(R, Z);
  if (opts.repairRuns !== false) repairZRuns(R, Z, opts.runZTol ?? 4, opts.runMaxFrac ?? 0.3);
  const Rs = smooth(smooth(R, 3), 3), Zs = smooth(smooth(Z, 3), 3);
  // Yüzeye oturt: yumuşatılmış nokta, kendi kesitindeki en yakın yüzey noktasına taşınır (≤0.4 mm).
  // Aynı anda diş yüzeyinin marjin üstündeki eğimi (kole "emergence" yönü) ölçülür.
  const slope = new Float64Array(nDir);
  const back = Math.round(0.4 / ds);
  // Önce 0.4 mm içinde ara; bulunamazsa (boşluk doldurulan temas bölgesi gibi, çizgi havada kalmış)
  // 2.5 mm'ye kadar en yakın yüzey noktasına indir — havada kalan çizgide kole bandı kopar.
  const BJ = new Int32Array(nDir).fill(-1);
  const snapAll = () => {
    for (let k = 0; k < nDir; k++) {
      const pf = profs[k];
      if (!pf) continue;
      let bj = -1;
      for (const lim of [0.4, opts.snapFar ?? 2.5]) {
        let bd = lim * lim;
        for (let j = 0; j < pf.R.length; j++) {
          const d2 = (pf.R[j] - Rs[k]) ** 2 + (pf.Z[j] - Zs[k]) ** 2;
          if (d2 < bd) { bd = d2; bj = j; }
        }
        if (bj >= 0) break;
      }
      BJ[k] = bj;
      if (bj >= 0) { Rs[k] = pf.R[bj]; Zs[k] = pf.Z[bj]; }
    }
  };
  const maxStep = () => { let s = 0; for (let k = 0; k < nDir; k++) s = Math.max(s, Math.hypot(Rs[k] - Rs[(k + 1) % nDir], Zs[k] - Zs[(k + 1) % nDir])); return s; };
  snapAll();
  // Ayrı ayrı indirilen noktalar arasında büyük sıçrama kalırsa (kole bandı orada kopar): yumuşat + yeniden indir
  for (let it = 0; it < 6 && maxStep() > 0.6; it++) {
    const r2 = smooth(Rs, 2), z2 = smooth(Zs, 2);
    Rs.set(r2); Zs.set(z2);
    snapAll();
  }
  for (let k = 0; k < nDir; k++) {
    const pf = profs[k], bj = BJ[k];
    if (!pf || bj < 0) continue;
    const j0 = Math.max(0, bj - back);
    const dz = pf.Z[j0] - pf.Z[bj];
    if (dz > 0.05) slope[k] = Math.max(-0.3, Math.min(1.0, (pf.R[bj] - pf.R[j0]) / dz));
  }
  const slopeS = smooth(smooth(slope, 4), 4);

  const points = [];
  for (let k = 0; k < nDir; k++) {
    const phi = (2 * Math.PI * k) / nDir;
    const d = u.clone().multiplyScalar(Math.cos(phi)).addScaledVector(v, Math.sin(phi));
    points.push(O.clone().addScaledVector(a, Zs[k]).addScaledVector(d, Rs[k]));
  }
  return { O, a, u, v, nDir, r: Rs, z: Zs, slope: slopeS, points, validRatio: valid / nDir };
}

/** Marjini başka bir eksene göre yeniden ifade eder (nokta konumları korunur). */
export function reframeMargin(M, axis) {
  const a = axis.clone().normalize();
  const { u, v } = makeFrame(a);
  const n = M.nDir;
  const pts = M.points.map((p) => {
    const q = p.clone().sub(M.O);
    const x = q.dot(u), y = q.dot(v);
    let phi = Math.atan2(y, x); if (phi < 0) phi += 2 * Math.PI;
    return { phi, r: Math.hypot(x, y), z: q.dot(a) };
  }).sort((p, q) => p.phi - q.phi);
  const r = new Float64Array(n), z = new Float64Array(n), slope = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const phi = (2 * Math.PI * k) / n;
    let j = pts.findIndex((p) => p.phi >= phi);
    if (j < 0) j = 0;
    const B = pts[j], A = pts[(j - 1 + pts.length) % pts.length];
    let span = B.phi - A.phi; if (span <= 0) span += 2 * Math.PI;
    let off = phi - A.phi; if (off < 0) off += 2 * Math.PI;
    const t = Math.min(1, off / span);
    r[k] = A.r + t * (B.r - A.r); z[k] = A.z + t * (B.z - A.z);
    slope[k] = M.slope ? M.slope[k] : 0;
  }
  const points = [];
  for (let k = 0; k < n; k++) {
    const phi = (2 * Math.PI * k) / n;
    const d = u.clone().multiplyScalar(Math.cos(phi)).addScaledVector(v, Math.sin(phi));
    points.push(M.O.clone().addScaledVector(a, z[k]).addScaledVector(d, r[k]));
  }
  return { ...M, a, u, v, r, z, slope, points };
}

/**
 * Elle çizilen marjini (r, z dizileri, M'nin ekseninde) her yöndeki kendi kesit profiline oturtur.
 * En yakın herhangi bir köşe yerine profil kullanılır: dar temas bölgesinde komşu dişin yüzeyi değil bu
 * dişin dişeti seçilir. Hedefin üstündeki noktalar (komşu diş duvarı) cezalandırılır. Büyük sıçrama kalırsa
 * yumuşatıp yeniden oturtur. M.r / M.z / M.points yerinde güncellenir.
 */
export function snapMarginToSurface(pos, index, M) {
  const { O, a, u, v, nDir: n } = M;
  const nV = pos.length / 3;
  const rMax = Math.max(...M.r) + 2.5;
  const lx = new Float32Array(nV), ly = new Float32Array(nV), lz = new Float32Array(nV), near = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) {
    const qx = pos[i * 3] - O.x, qy = pos[i * 3 + 1] - O.y, qz = pos[i * 3 + 2] - O.z;
    lx[i] = qx * u.x + qy * u.y + qz * u.z; ly[i] = qx * v.x + qy * v.y + qz * v.z; lz[i] = qx * a.x + qy * a.y + qz * a.z;
    if (lx[i] * lx[i] + ly[i] * ly[i] < (rMax + 1.5) ** 2 && lz[i] > -15 && lz[i] < 5) near[i] = 1;
  }
  const tris = [];
  for (let t = 0; t < index.length; t += 3) if (near[index[t]] || near[index[t + 1]] || near[index[t + 2]]) tris.push(index[t], index[t + 1], index[t + 2]);
  const profs = [];
  for (let k = 0; k < n; k++) {
    const phi = (2 * Math.PI * k) / n;
    const pr = cutProfile(tris, lx, ly, lz, nV, Math.cos(phi), Math.sin(phi), rMax);
    profs.push(pr ? resample(pr.R, pr.Z, 0.05) : null);
  }
  const R = Float64Array.from(M.r), Z = Float64Array.from(M.z);
  const snapAll = () => {
    for (let k = 0; k < n; k++) {
      const pf = profs[k]; if (!pf) continue;
      let bj = -1, bd = 2.5 * 2.5;
      for (let j = 0; j < pf.R.length; j++) {
        const dz = pf.Z[j] - Z[k];
        const d2 = (pf.R[j] - R[k]) ** 2 + (dz > 0 ? 4 : 1) * dz * dz;
        if (d2 < bd) { bd = d2; bj = j; }
      }
      if (bj >= 0) { R[k] = pf.R[bj]; Z[k] = pf.Z[bj]; }
    }
  };
  const maxStep = () => { let s = 0; for (let k = 0; k < n; k++) s = Math.max(s, Math.hypot(R[k] - R[(k + 1) % n], Z[k] - Z[(k + 1) % n])); return s; };
  snapAll();
  for (let it = 0; it < 6 && maxStep() > 0.6; it++) { R.set(smooth(R, 2)); Z.set(smooth(Z, 2)); snapAll(); }
  M.r = R; M.z = Z;
  for (let k = 0; k < n; k++) {
    const phi = (2 * Math.PI * k) / n;
    const d = u.clone().multiplyScalar(Math.cos(phi)).addScaledVector(v, Math.sin(phi));
    M.points[k] = O.clone().addScaledVector(a, Z[k]).addScaledVector(d, R[k]);
  }
  return M;
}

/**
 * Diş şekli ölçüleri (kesik mi, doğal mı?). Her yönde marjinin üstündeki yüzeyin eksenden en uzak noktası
 * ile marjin arasındaki fark = "şişkinlik". Doğal kuron marjinden yukarı genişler (şişkinlik ≥ ~0.5 mm),
 * kesik güdük daralır (≈ 0 ya da negatif). Ayrıca marjin üstündeki yükseklik ölçülür.
 */
export function toothShape(pos, index, M) {
  const { O, a, u, v, nDir: n } = M;
  const nV = pos.length / 3;
  const rMax = Math.max(...M.r) + 2;
  const lx = new Float32Array(nV), ly = new Float32Array(nV), lz = new Float32Array(nV), near = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) {
    const qx = pos[i * 3] - O.x, qy = pos[i * 3 + 1] - O.y, qz = pos[i * 3 + 2] - O.z;
    lx[i] = qx * u.x + qy * u.y + qz * u.z; ly[i] = qx * v.x + qy * v.y + qz * v.z; lz[i] = qx * a.x + qy * a.y + qz * a.z;
    if (lx[i] * lx[i] + ly[i] * ly[i] < (rMax + 1.5) ** 2 && lz[i] > -15 && lz[i] < 5) near[i] = 1;
  }
  const tris = [];
  for (let t = 0; t < index.length; t += 3) if (near[index[t]] || near[index[t + 1]] || near[index[t + 2]]) tris.push(index[t], index[t + 1], index[t + 2]);
  const bulge = [], top = [];
  for (let k = 0; k < n; k += 3) {
    const phi = (2 * Math.PI * k) / n;
    const pr = cutProfile(tris, lx, ly, lz, nV, Math.cos(phi), Math.sin(phi), rMax);
    if (!pr) continue;
    let best = -Infinity, zTop = -Infinity;
    // Profil eksenden dışarı sıralı: marjine (r[k]) ulaşana kadarki kısım bu dişin kuronu
    for (let j = 0; j < pr.R.length; j++) {
      if (pr.R[j] > M.r[k] + 0.05 && pr.Z[j] < M.z[k] + 0.3) break;
      if (pr.Z[j] > M.z[k] + 0.3 && pr.R[j] > best) best = pr.R[j];
      if (pr.Z[j] > zTop) zTop = pr.Z[j];
    }
    if (best > -Infinity) bulge.push(best - M.r[k]);
    if (zTop > -Infinity) top.push(zTop - M.z[k]);
  }
  const med = (A) => { const s = [...A].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
  const q = (A, p) => { const s = [...A].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) * p)] : NaN; };
  return { bulge: med(bulge), bulge75: q(bulge, 0.75), height: med(top), nProf: bulge.length };
}

// Hız: her kesit yalnızca kendi yönünü kesebilecek üçgenleri tarar. Üçgenler köşelerinin açı aralığına göre
// yön kutularına dağıtılır (sıra korunur → sonuç tüm üçgenleri taramakla aynı). Eksene yakın üçgenler her kutuda.
function binTris(tris, lx, ly, nDir) {
  const lists = Array.from({ length: nDir }, () => []);
  const step = (2 * Math.PI) / nDir, all = [];
  const wrap = (d) => (d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    const rmin = Math.min(Math.hypot(lx[a], ly[a]), Math.hypot(lx[b], ly[b]), Math.hypot(lx[c], ly[c]));
    if (rmin < 1.5) { all.push(t); continue; }
    const pa = Math.atan2(ly[a], lx[a]);
    const db = wrap(Math.atan2(ly[b], lx[b]) - pa), dc = wrap(Math.atan2(ly[c], lx[c]) - pa);
    const lo = pa + Math.min(0, db, dc), hi = pa + Math.max(0, db, dc);
    if (hi - lo > Math.PI / 2) { all.push(t); continue; }
    // Yarım düzlemin uzantısı (φ+π) eksenden uzakta kesişim üretmez; yalnızca φ ∈ [lo, hi] kutuları (+1 kutu pay)
    const k0 = Math.floor(lo / step) - 1, k1 = Math.ceil(hi / step) + 1;
    for (let k = k0; k <= k1; k++) lists[((k % nDir) + nDir) % nDir].push(t);
  }
  // Her kutuda orijinal üçgen sırası korunur (kutu listesi ile "her yerde" listesi sıralı birleştirilir)
  return lists.map((L) => {
    const out = new Uint32Array((L.length + all.length) * 3);
    let i = 0, j = 0, o = 0;
    while (i < L.length || j < all.length) {
      const t = j >= all.length || (i < L.length && L[i] < all[j]) ? L[i++] : all[j++];
      out[o++] = tris[t]; out[o++] = tris[t + 1]; out[o++] = tris[t + 2];
    }
    return out;
  });
}

// Yarım düzlem kesiti: eksenden dışarı doğru sıralı (r, z) noktaları
function cutProfile(tris, lx, ly, lz, nV, c, s, rMax, pink = null) {
  const keysA = [], keysB = [], pr = [], pz = [], pg = [];
  const byKey = new Map();
  const add = (key, seg) => { const l = byKey.get(key); if (l) l.push(seg); else byKey.set(key, [seg]); };
  const dOf = (i) => { const d = -s * lx[i] + c * ly[i]; return d === 0 ? 1e-12 : d; };
  const rOf = (i) => c * lx[i] + s * ly[i];

  for (let t = 0; t < tris.length; t += 3) {
    const ids = [tris[t], tris[t + 1], tris[t + 2]];
    const ds = [dOf(ids[0]), dOf(ids[1]), dOf(ids[2])];
    const hits = [];
    for (let e = 0; e < 3; e++) {
      const i = ids[e], j = ids[(e + 1) % 3], di = ds[e], dj = ds[(e + 1) % 3];
      if ((di < 0) === (dj < 0)) continue;
      const tt = di / (di - dj);
      const ri = rOf(i), rj = rOf(j);
      hits.push({
        key: i < j ? i * nV + j : j * nV + i, r: ri + tt * (rj - ri), z: lz[i] + tt * (lz[j] - lz[i]),
        g: pink ? pink[i] + tt * (pink[j] - pink[i]) : 0,
      });
    }
    if (hits.length !== 2) continue;
    if (hits[0].r < -0.5 && hits[1].r < -0.5) continue;
    const seg = keysA.length;
    keysA.push(hits[0].key); keysB.push(hits[1].key);
    pr.push(hits[0].r, hits[1].r); pz.push(hits[0].z, hits[1].z); pg.push(hits[0].g, hits[1].g);
    add(hits[0].key, seg); add(hits[1].key, seg);
  }
  if (!keysA.length) return null;

  // Başlangıç: tohuma (orijine) en yakın kesişim noktası
  let best = Infinity, startSeg = -1, startEnd = 0;
  for (let sg = 0; sg < keysA.length; sg++) {
    for (let e = 0; e < 2; e++) {
      const r = pr[sg * 2 + e], z = pz[sg * 2 + e];
      const d2 = r * r + z * z;
      if (d2 < best) { best = d2; startSeg = sg; startEnd = e; }
    }
  }
  if (best > 1.0) return null; // kesit tohumun yakınından geçmiyor

  const startKey = startEnd === 0 ? keysA[startSeg] : keysB[startSeg];
  const startR = pr[startSeg * 2 + startEnd], startZ = pz[startSeg * 2 + startEnd];
  // r'nin arttığı yöndeki segmenti seç
  let first = -1, firstR = -Infinity;
  for (const sg of byKey.get(startKey)) {
    const otherEnd = keysA[sg] === startKey ? 1 : 0;
    const r = pr[sg * 2 + otherEnd];
    if (r > firstR) { firstR = r; first = sg; }
  }
  const R = [startR], Z = [startZ], G = [pg[startSeg * 2 + startEnd]];
  let curKey = startKey, seg = first, steps = 0;
  while (seg >= 0 && steps++ < 50000) {
    const otherEnd = keysA[seg] === curKey ? 1 : 0;
    const nk = otherEnd === 1 ? keysB[seg] : keysA[seg];
    R.push(pr[seg * 2 + otherEnd]); Z.push(pz[seg * 2 + otherEnd]); G.push(pg[seg * 2 + otherEnd]);
    if (pr[seg * 2 + otherEnd] > rMax) break;
    const list = byKey.get(nk);
    let next = -1;
    if (list) for (const sg of list) if (sg !== seg) { next = sg; break; }
    curKey = nk; seg = next;
  }
  return R.length > 4 ? { R, Z, G: pink ? G : null } : null;
}

function resample(R, Z, ds, G = null) {
  const L = [0];
  for (let i = 1; i < R.length; i++) L.push(L[i - 1] + Math.hypot(R[i] - R[i - 1], Z[i] - Z[i - 1]));
  const total = L[L.length - 1];
  const n = Math.floor(total / ds) + 1;
  const outR = new Float64Array(n), outZ = new Float64Array(n), outG = G ? new Float64Array(n) : null;
  let j = 0;
  for (let k = 0; k < n; k++) {
    const s = k * ds;
    while (j < L.length - 2 && L[j + 1] < s) j++;
    const seg = L[j + 1] - L[j] || 1e-9;
    const t = Math.min(1, Math.max(0, (s - L[j]) / seg));
    outR[k] = R[j] + t * (R[j + 1] - R[j]);
    outZ[k] = Z[j] + t * (Z[j + 1] - Z[j]);
    if (G) outG[k] = G[j] + t * (G[j + 1] - G[j]);
  }
  return { R: outR, Z: outZ, G: outG };
}

function findMarginInProfile(prof, ds, m, convex, valleyRise, minDrop, concaveDeg = 30) {
  const { R, Z } = resample(prof.R, prof.Z, ds);
  const n = R.length;
  if (n < 2 * m + 3) return null;
  const z0 = Z[0];

  // Dönüş açısı: negatif = dışbükey köşe (kenar), pozitif = içbükey (oluk)
  const th = new Float64Array(n);
  for (let k = m; k < n - m; k++) {
    const t1r = R[k] - R[k - m], t1z = Z[k] - Z[k - m];
    const t2r = R[k + m] - R[k], t2z = Z[k + m] - Z[k];
    th[k] = Math.atan2(t1r * t2z - t1z * t2r, t1r * t2r + t1z * t2z);
  }

  const h = Math.max(1, Math.floor(m / 2));
  const isPeak = (k, sign) => {
    for (let j = Math.max(m, k - h); j <= Math.min(n - m - 1, k + h); j++) if (j !== k && sign * th[j] > sign * th[k]) return false;
    return true;
  };

  // 1) Diş–dişeti birleşimi: tepenin belirgin altındaki ilk keskin içbükey kırılma.
  //    Gerçek ağız içi taramalarda marjin çoğunlukla tam bu köşededir.
  const concave = concaveDeg * Math.PI / 180;
  for (let k = m; k < n - m; k++) {
    if (Z[k] > z0 - minDrop || th[k] < concave || !isPeak(k, 1)) continue;
    // Hemen öncesinde (≤0.6 mm) belirgin dışbükey kenar varsa (shoulder/chamfer + görünür sulkus) onu al
    const back = Math.round(0.6 / ds);
    let bestK = -1;
    for (let j = k - 1; j >= Math.max(m, k - back); j--) {
      if (th[j] <= convex && isPeak(j, -1) && (bestK < 0 || th[j] < th[bestK])) bestK = j;
    }
    const km = bestK >= 0 ? bestK : k;
    return { r: R[km], z: Z[km] };
  }

  // 2) Yedek yol: sulkus/oluk — ardından yüzeyin tekrar yükseldiği ilk yerel minimum
  let kLow = n - m - 1;
  const look = Math.round(1.0 / ds);
  for (let k = m; k < n - m; k++) {
    if (Z[k] > z0 - minDrop) continue;
    let isMin = true;
    for (let j = Math.max(0, k - m); j <= Math.min(n - 1, k + m); j++) if (Z[j] < Z[k]) { isMin = false; break; }
    if (!isMin) continue;
    let rises = false;
    for (let j = k + 1; j <= Math.min(n - 1, k + look); j++) if (Z[j] - Z[k] >= valleyRise) { rises = true; break; }
    if (rises) { kLow = k; break; }
  }

  // Oluktan önceki en servikal keskin dışbükey köşe
  for (let k = Math.min(kLow, n - m - 1); k >= m; k--) {
    if (th[k] > convex) continue;
    if (Z[k] > z0 - minDrop) break;
    if (isPeak(k, -1)) return { r: R[k], z: Z[k] };
  }
  return null;
}

/**
 * Bir kesitteki marjin adayları: tepe noktasının belirgin altındaki keskin içbükey kırılmalar
 * (diş–dişeti birleşimi) ve keskin dışbükey kenarlar (shoulder/chamfer). Skor = kırılma açısı.
 * Dişetine geçildikten sonraki uzak yapılar aday sayılmaz.
 */
function profileCandidates(prof, ds, m, convexDeg, minDrop, opts = {}) {
  const { R, Z, G } = resample(prof.R, prof.Z, ds, prof.G);
  const n = R.length;
  if (n < 2 * m + 3) return [];
  const z0 = Z[0];

  // Renk ipucu (renkli taramalarda): diş (bej) → dişeti (pembe) geçişi
  let kColor = -1;
  if (G) {
    const w = Math.max(1, Math.round(0.15 / ds));
    const Gs = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      let s = 0, c = 0;
      for (let j = Math.max(0, k - w); j <= Math.min(n - 1, k + w); j++) { s += G[j]; c++; }
      Gs[k] = s / c;
    }
    // Diş rengi: kesik yüzeyin üst kısmının medyanı
    const top = [];
    for (let k = 0; k < n && k * ds < 1.5; k++) top.push(Gs[k]);
    top.sort((x, y) => x - y);
    const gTooth = top[top.length >> 1];
    {
      // Sabit eşik (macenta ölçüsünde diş ≈ 0, fissür ≈ 0.03–0.05, dişeti ≈ 0.10–0.15)
      // Eşik Exocad vakalarıyla ölçüldü (2026-11-27): 0.07'de güdük duvarındaki hafif renk ısınması "dişeti" sanılıyor,
      // marjin 2.3–2.7 mm yukarı çiziliyordu; 0.24'te gerçek geçiş (koyu kırmızı oluk / dişeti) yakalanıyor.
      // İki kademe: önce güçlü geçiş; o kesitte yoksa (dişler arası, soluk dişeti) hafif eşiğe düş.
      const levels = [[opts.colorEnter ?? 0.24, opts.colorStay ?? 0.18]];
      // Hafif eşiğe düşmek kapsamı artırıyor ama doğruluğu bozuyor (ölçüm: vaka-02 %90 0.97 → 3.25 mm); varsayılan kapalı.
      if (opts.colorFallback === true) levels.push([opts.colorEnterWeak ?? 0.07, opts.colorStayWeak ?? 0.05]);
      const hold = Math.round(0.3 / ds);
      // Mutlak alt sınır: bazı tarayıcılarda diş sarı görünür (pembelik ≈ −0.25), göreli eşik dişin içine düşer.
      // 15 Exocad vakasıyla ölçüldü (2026-11-28): 0 → 0.35 sorunlu alt arka dişlerde medyan 0.94 → 0.73 mm,
      // 1 mm altı %52 → %77; ön dişler korunuyor. 0.40 ön dişleri bozuyor.
      const minAbs = opts.colorMinAbs ?? 0.35;
      for (const [e, s] of levels) {
        const enter = Math.max(gTooth + e, minAbs), stay = Math.max(gTooth + s, minAbs - 0.05);
        for (let k = m; k < n - hold; k++) {
          if (Z[k] > z0 - (opts.colorMinDrop ?? 1.0)) continue;
          if (Gs[k] < enter) continue;
          let ok = true;
          for (let j = k; j <= k + hold; j++) if (Gs[j] < stay) { ok = false; break; }
          if (ok) { kColor = k; break; }
        }
        if (kColor >= 0) break;
      }
    }
  }
  const th = new Float64Array(n);
  for (let k = m; k < n - m; k++) {
    const t1r = R[k] - R[k - m], t1z = Z[k] - Z[k - m];
    const t2r = R[k + m] - R[k], t2z = Z[k + m] - Z[k];
    th[k] = Math.atan2(t1r * t2z - t1z * t2r, t1r * t2r + t1z * t2z);
  }
  const h = Math.max(2, m);
  const peak = (k, sgn) => {
    for (let j = Math.max(m, k - h); j <= Math.min(n - m - 1, k + h); j++) if (j !== k && sgn * th[j] > sgn * th[k]) return false;
    return true;
  };
  const conc = (opts.concaveDeg ?? 25) * Math.PI / 180, conv = -convexDeg * Math.PI / 180;
  const out = [];
  let stopAt = n - m;
  for (let k = m; k < Math.min(stopAt, n - m); k++) {
    if (Z[k] > z0 - minDrop) continue;
    // Servikale (aşağıya) yakın adaylara ek puan: marjin dişin en alt keskin geçişidir, oklüzal kenar değil
    const depthBonus = (opts.depthBonus ?? (G ? 0.12 : 0)) * Math.max(0, z0 - Z[k] - minDrop);
    if (th[k] >= conc && peak(k, 1)) {
      // Hemen öncesinde (≤1 mm) belirgin keskin kenar (≥30°) varsa: shoulder/chamfer + görünür sulkus → marjin o kenardır
      const back = Math.round(1.0 / ds);
      const edge = out.find((c) => c.kind === 'convex' && k - c.k <= back && c.score >= 0.8 * 30 * Math.PI / 180);
      if (edge) edge.score = Math.max(edge.score, th[k] + depthBonus);
      else out.push({ r: R[k], z: Z[k], score: th[k] + depthBonus, kind: 'concave', k });
      // Güçlü bir diş–dişeti birleşiminden 1 mm sonrası dişetidir; orada aramayı bırak
      if (th[k] > 40 * Math.PI / 180 && stopAt === n - m) stopAt = k + Math.round((opts.stopAfter ?? (G ? 1.0 : 0.4)) / ds);
    } else if (th[k] <= conv && peak(k, -1)) {
      out.push({ r: R[k], z: Z[k], score: -th[k] * 0.8 + depthBonus, kind: 'convex', k });
    }
  }
  if (kColor >= 0) {
    const near = Math.round(0.5 / ds), win = Math.round(1.0 / ds);
    // Renkli taramada marjin, renk geçişinin ±1 mm yakınındadır: dişin üstündeki (fissür, tüberkül,
    // oklüzal kenar) ve dişetinin derinindeki köşeler aday olamaz. Yakın olanlar güçlendirilir.
    const kept = [];
    for (const c of out) {
      if (Math.abs(c.k - kColor) > win) continue;
      if (Math.abs(c.k - kColor) <= near) c.score += 0.6;
      kept.push(c);
    }
    kept.push({ r: R[kColor], z: Z[kColor], score: 0.75, kind: 'color', k: kColor });
    return kept;
  }
  if (G) {
    // Renkli taramada dişeti görünmüyor: büyük olasılıkla komşu dişe temas bölgesi. Profilin, komşu dişe
    // tırmanmadan önceki en alçak noktası (temas altı) zayıf bir aday olur; kesin değer komşu kesitlerle belirlenir.
    const look = Math.round(3.0 / ds);
    for (let k = m; k < n - m; k++) {
      if (Z[k] > z0 - minDrop) continue;
      let isMin = true;
      for (let j = Math.max(0, k - m); j <= Math.min(n - 1, k + m); j++) if (Z[j] < Z[k]) { isMin = false; break; }
      if (!isMin) continue;
      let rise = 0;
      for (let j = k + 1; j <= Math.min(n - 1, k + look); j++) rise = Math.max(rise, Z[j] - Z[k]);
      if (rise >= 1.0) return [{ r: R[k], z: Z[k], score: 0.35, kind: 'contact', k }];
    }
    return [];
  }
  // Renksiz tarama: ağız içi taramalarda marjin çoğunlukla diş–dişeti içbükey birleşimindedir
  const cb = opts.concaveBonus ?? 0;
  for (const c of out) if (c.kind === 'concave') c.score += cb;
  return out;
}

/**
 * Kesit adaylarından kapalı bir marjin halkası seçer: güçlü kırılmaları ödüllendirir,
 * komşu kesitler arasındaki yükseklik/yarıçap sıçramalarını cezalandırır. Adayı olmayan ya da
 * tutarsız kesitler boş bırakılır (sonra komşulardan doldurulur).
 */
function bestClosedPath(cands, opts = {}) {
  const { jumpZ = 4.0, jumpR = 2.0, skipCost = 0.35, maxJump = 0.5 } = opts;
  const n = cands.length;
  // Her kesitin durumları: adaylar + "boş" (son eleman)
  const states = cands.map((c) => [...c, null]);
  const nodeCost = (s) => (s ? -s.score : skipCost);
  const trans = (a, b, gap) => {
    if (!a || !b) return 0;
    const dz = Math.abs(a.z - b.z), dr = Math.abs(a.r - b.r);
    if (dz > maxJump * gap || dr > maxJump * gap) return 1e3; // fiziksel olarak imkânsız sıçrama
    return (jumpZ * dz + jumpR * dr) / gap;
  };
  // Boş durumlardan geçerken son gerçek noktayı hatırlamak için "son dolu durum" izlenir.
  // Basitlik için: başlangıç kesiti olarak aday sayısı en az olanı seç ve her adayını sabitleyerek dene.
  let start = 0;
  for (let k = 0; k < n; k++) if (states[k].length < states[start].length) start = k;
  let best = null, bestCost = Infinity;
  for (let s0 = 0; s0 < states[start].length; s0++) {
    // dp[i][j] = maliyet, last[i][j] = son dolu durumun {k, idx}
    const cost = [], back = [], lastReal = [];
    for (let i = 0; i < n; i++) {
      const k = (start + i) % n, S = states[k];
      cost.push(new Float64Array(S.length).fill(Infinity));
      back.push(new Int32Array(S.length).fill(-1));
      lastReal.push(new Array(S.length).fill(null));
      if (i === 0) {
        cost[0][s0] = nodeCost(S[s0]);
        lastReal[0][s0] = S[s0] ? { i: 0, s: S[s0] } : null;
        continue;
      }
      for (let j = 0; j < S.length; j++) {
        for (let p = 0; p < states[(start + i - 1) % n].length; p++) {
          if (cost[i - 1][p] === Infinity) continue;
          const lr = lastReal[i - 1][p];
          const t = S[j] && lr ? trans(lr.s, S[j], i - lr.i) : 0;
          const c = cost[i - 1][p] + t + nodeCost(S[j]);
          if (c < cost[i][j]) {
            cost[i][j] = c; back[i][j] = p;
            lastReal[i][j] = S[j] ? { i, s: S[j] } : lr;
          }
        }
      }
    }
    // Halkayı kapat: son durumdan başlangıca geçiş
    const first = states[start][s0];
    for (let j = 0; j < states[(start + n - 1) % n].length; j++) {
      if (cost[n - 1][j] === Infinity) continue;
      const lr = lastReal[n - 1][j];
      const close = first && lr ? trans(lr.s, first, n - lr.i) : 0;
      const c = cost[n - 1][j] + close;
      if (c < bestCost) {
        bestCost = c;
        const path = new Array(n);
        let jj = j;
        for (let i = n - 1; i >= 0; i--) { path[(start + i) % n] = states[(start + i) % n][jj]; jj = back[i][jj]; }
        best = path;
      }
    }
  }
  return best || new Array(n).fill(null);
}

// ---------- Kesik diş mi? Çizginin "marjinliği" (karşı çene yokken) ----------
// Kesik dişte çizgi gerçek bir marjindir: öğrenen marjin modeli çizgiye yüksek olasılık verir, çizginin altında
// pembe dişeti geçişi vardır, çizgi kesitlerin çoğunda bulunur. Doğal dişte çizgi çoğunlukla kronun üstüne düşer.
// Puan = model olasılığı (ortanca) + 2 × renk adımı + geçerli kesit oranı. Tek vakada (37) kesik 1.54, doğallar ≤1.08.
export function prepScore(pos, index, pink, model, Mg) {
  if (!model) return NaN;
  const F = rawProfiles(pos, index, Mg.O, Mg.a, pink);
  const ps = [], step = [];
  for (let k = 0; k < Mg.nDir; k += 3) {
    const prof = F.profs[k]; if (!prof) continue;
    const { R, Z, X, n } = profileFeatures(prof);
    let bj = -1, bd = 0.25;
    for (let j = 0; j < n; j++) { const d = (R[j] - Mg.r[k]) ** 2 + (Z[j] - Mg.z[k]) ** 2; if (d < bd) { bd = d; bj = j; } }
    if (bj < 0) continue;
    let pm = 0; for (let j = Math.max(0, bj - 3); j <= Math.min(n - 1, bj + 3); j++) pm = Math.max(pm, predictModel(model, X, j * NF));
    ps.push(pm);
    if (X[bj * NF + 14] === 1) step.push(X[bj * NF + 17]);
  }
  const med = (A) => { const s = [...A].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
  return med(ps) + 2 * med(step) + Mg.validRatio;
}

// ---------- Kesik diş mi? Yüzey ölçüleri (2026-11-28) ----------
// Doğal dişin üstü tüberkül ve fissürlerle girintili-çıkıntılıdır; kesik güdük düzgün bir kubbedir.
// Marjinin içindeki üst yüzey 0.2 mm ızgarada yükseklik haritasına çevrilir ve bu ölçüler çıkarılır.
export function prepFeatures(pos, M) {
  const { O, a, u, v } = M, n = pos.length / 3, cell = 0.2, G = 100, H = new Float32Array(G * G).fill(-Infinity);
  let rMax = 0; for (const r of M.r) rMax = Math.max(rMax, r);
  for (let i = 0; i < n; i++) {
    const qx = pos[i * 3] - O.x, qy = pos[i * 3 + 1] - O.y, qz = pos[i * 3 + 2] - O.z;
    const x = qx * u.x + qy * u.y + qz * u.z, y = qx * v.x + qy * v.y + qz * v.z;
    const r = Math.hypot(x, y); if (r > rMax + 0.5) continue;
    let phi = Math.atan2(y, x); if (phi < 0) phi += 2 * Math.PI;
    const k = Math.round((phi / (2 * Math.PI)) * M.nDir) % M.nDir;
    const z = qx * a.x + qy * a.y + qz * a.z;
    if (r > M.r[k] * 0.85 || z < M.z[k] + 0.3) continue;
    const gx = Math.floor(x / cell) + G / 2, gy = Math.floor(y / cell) + G / 2;
    if (gx < 0 || gy < 0 || gx >= G || gy >= G) continue;
    if (z > H[gy * G + gx]) H[gy * G + gx] = z;
  }
  const cells = [];
  let hmax = -Infinity;
  for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) { const h = H[gy * G + gx]; if (h > -Infinity) { cells.push([(gx - G / 2 + 0.5) * cell, (gy - G / 2 + 0.5) * cell, h, gy * G + gx]); if (h > hmax) hmax = h; } }
  const zs = [...M.z].sort((p, q) => p - q), zMed = zs[zs.length >> 1];
  let sR = 0; for (const r of M.r) sR += r;
  const out = { hucre: cells.length, kronYuk: hmax - zMed, ortR: sR / M.r.length, zAralik: zs[zs.length - 1] - zs[0] };
  if (cells.length < 30) return out;
  // Yerel pürüz (iki ölçek) ve fissür oranı
  const local = (R) => {
    let s2 = 0, c = 0, conc = 0;
    for (const [, , h, idx] of cells) {
      const gx = idx % G, gy = (idx / G) | 0; let s = 0, m = 0;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const xx = gx + dx, yy = gy + dy; if (xx < 0 || yy < 0 || xx >= G || yy >= G) continue; const w = H[yy * G + xx]; if (w > -Infinity) { s += w; m++; } }
      const d = h - s / m; s2 += d * d; c++; if (d < -0.08) conc++;
    }
    return [Math.sqrt(s2 / c), conc / c];
  };
  [out.purus1, out.fissur1] = local(1);
  [out.purus3, out.fissur3] = local(3);
  // İkinci derece yüzey (kubbe) uydurma: artık = kubbeden sapma (tüberkül/fissür)
  const A = Array.from({ length: 6 }, () => new Float64Array(6)), b = new Float64Array(6);
  for (const [x, y, h] of cells) { const f = [1, x, y, x * x, x * y, y * y]; for (let i = 0; i < 6; i++) { b[i] += f[i] * h; for (let j = 0; j < 6; j++) A[i][j] += f[i] * f[j]; } }
  for (let i = 0; i < 6; i++) A[i][i] += 1e-6;
  const c6 = solve6(A, b);
  let r2 = 0; for (const [x, y, h] of cells) { const e = h - (c6[0] + c6[1] * x + c6[2] * y + c6[3] * x * x + c6[4] * x * y + c6[5] * y * y); r2 += e * e; }
  out.kubbeArtik = Math.sqrt(r2 / cells.length);
  out.egrilik = -(c6[3] + c6[5]); // kubbe ne kadar sivri (pozitif = tepe)
  // Üstte geniş düz tabla (doğal azı oklüzal yüzü) oranı
  out.ustOran = cells.filter((q) => q[2] > hmax - 1.0).length / cells.length;
  return out;
}
function solve6(A, b) {
  const n = 6, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) { if (r === c || !M[c][c]) continue; const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => (r[i] ? r[n] / r[i] : 0));
}

// ---------- Öğrenen model (2026-11-28) ----------
// Her kesitin her noktası (0.05 mm aralık) için şekil + renk özellikleri. Aynı fonksiyon hem eğitim verisini
// çıkarmak hem de programda tahmin için kullanılır (tek kaynak). Yok = 99.
export const FEATURE_NAMES = ['dusus', 'r', 'dr', 's', 'aci2', 'aci4', 'aci8', 'egimOnce', 'egimSonra', 'ileriDusus',
  'ileriYukselis', 'geriYukselis', 'goreliDusus', 'goreliR', 'renkVar', 'pembe', 'pembeFark', 'pembeAdim', 'ileriPembe',
  'renkGecis35', 'renkGecis0', 'icbukey', 'uzunluk', 'dibeUzaklik'];
export const NF = FEATURE_NAMES.length;
export function profileFeatures(prof, ds = 0.05) {
  const { R, Z, G } = resample(prof.R, prof.Z, ds, prof.G);
  const n = R.length, X = new Float32Array(n * NF).fill(99);
  if (n < 10) return { R, Z, X, n: 0 };
  const z0 = Z[0];
  let zMin = Infinity, rMax = 0;
  for (let k = 0; k < n; k++) { if (Z[k] < zMin) zMin = Z[k]; if (R[k] > rMax) rMax = R[k]; }
  const turn = (k, m) => {
    if (k - m < 0 || k + m >= n) return 99;
    const t1r = R[k] - R[k - m], t1z = Z[k] - Z[k - m], t2r = R[k + m] - R[k], t2z = Z[k + m] - Z[k];
    return Math.atan2(t1r * t2z - t1z * t2r, t1r * t2r + t1z * t2z);
  };
  let Gs = null, gTooth = 0;
  const kCol = [-1, -1];
  if (G) {
    Gs = new Float64Array(n);
    const w = Math.max(1, Math.round(0.15 / ds));
    for (let k = 0; k < n; k++) { let s = 0, c = 0; for (let j = Math.max(0, k - w); j <= Math.min(n - 1, k + w); j++) { s += G[j]; c++; } Gs[k] = s / c; }
    const top = []; for (let k = 0; k < n && k * ds < 1.5; k++) top.push(Gs[k]); top.sort((x, y) => x - y);
    gTooth = top[top.length >> 1];
    const hold = Math.round(0.3 / ds);
    [0.35, 0].forEach((minAbs, li) => {
      const enter = Math.max(gTooth + 0.24, minAbs), stay = Math.max(gTooth + 0.18, minAbs - 0.05);
      for (let k = 2; k < n - hold; k++) {
        if (Z[k] > z0 - 1.0 || Gs[k] < enter) continue;
        let ok = true; for (let j = k; j <= k + hold; j++) if (Gs[j] < stay) { ok = false; break; }
        if (ok) { kCol[li] = k; break; }
      }
    });
  }
  // Kural tabanlı ilk güçlü içbükey kırılma (bilgi olarak)
  let kConc = -1;
  for (let k = 4; k < n - 4; k++) { if (z0 - Z[k] >= 1.8 && turn(k, 4) >= 25 * Math.PI / 180) { kConc = k; break; } }
  for (let k = 0; k < n; k++) {
    const o = k * NF;
    X[o] = z0 - Z[k]; X[o + 1] = R[k]; X[o + 2] = R[k] - R[0]; X[o + 3] = k * ds;
    X[o + 4] = turn(k, 2); X[o + 5] = turn(k, 4); X[o + 6] = turn(k, 8);
    if (k >= 4) X[o + 7] = Math.atan2(Z[k - 4] - Z[k], R[k] - R[k - 4]);
    if (k + 4 < n) X[o + 8] = Math.atan2(Z[k] - Z[k + 4], R[k + 4] - R[k]);
    let mn = Z[k], mx = Z[k];
    for (let j = k; j <= Math.min(n - 1, k + 20); j++) mn = Math.min(mn, Z[j]);
    for (let j = k; j <= Math.min(n - 1, k + 40); j++) mx = Math.max(mx, Z[j]);
    X[o + 9] = Z[k] - mn; X[o + 10] = mx - Z[k];
    X[o + 11] = Z[Math.max(0, k - 10)] - Z[k];
    X[o + 12] = (z0 - Z[k]) / (z0 - zMin + 1e-6); X[o + 13] = R[k] / (rMax + 1e-6);
    X[o + 14] = G ? 1 : 0;
    if (G) {
      X[o + 15] = Gs[k]; X[o + 16] = Gs[k] - gTooth;
      let a = 0, ca = 0, b = 0, cb = 0;
      for (let j = Math.max(0, k - 6); j < k; j++) { a += Gs[j]; ca++; }
      for (let j = k; j <= Math.min(n - 1, k + 6); j++) { b += Gs[j]; cb++; }
      X[o + 17] = ca ? b / cb - a / ca : 0;
      let gm = -Infinity; for (let j = k; j <= Math.min(n - 1, k + 20); j++) gm = Math.max(gm, Gs[j]);
      X[o + 18] = gm - Gs[k];
      if (kCol[0] >= 0) X[o + 19] = (k - kCol[0]) * ds;
      if (kCol[1] >= 0) X[o + 20] = (k - kCol[1]) * ds;
    }
    if (kConc >= 0) X[o + 21] = (k - kConc) * ds;
    X[o + 22] = n * ds; X[o + 23] = Z[k] - zMin;
  }
  return { R, Z, X, n };
}

/** LightGBM ağaçlarının (ml/egit.py ile sıkıştırılmış) toplamı → olasılık. */
export function predictModel(model, X, o) {
  // Hız: ağaçlar ilk kullanımda tek düz tipli diziye çevrilir (JSON dizilerinden ~3x hızlı)
  const C = model._c || (model._c = compileModel(model));
  const { root, f, t, l, r, d, v } = C;
  let s = 0;
  for (let k = 0; k < root.length; k++) {
    let i = root[k];
    while (i >= 0) {
      const x = X[o + f[i]];
      i = (x !== x ? d[i] : x <= t[i]) ? l[i] : r[i];
    }
    s += v[~i];
  }
  return 1 / (1 + Math.exp(-s));
}
function compileModel(model) {
  let nN = 0, nL = 0;
  for (const tr of model.trees) { nN += tr.f.length; nL += tr.v.length; }
  const f = new Int32Array(nN), t = new Float64Array(nN), l = new Int32Array(nN), r = new Int32Array(nN), d = new Uint8Array(nN), v = new Float64Array(nL), root = new Int32Array(model.trees.length);
  let bn = 0, bl = 0;
  model.trees.forEach((tr, k) => {
    const map = (c) => (c >= 0 ? c + bn : ~(~c + bl));
    root[k] = bn;
    for (let i = 0; i < tr.f.length; i++) { f[bn + i] = tr.f[i]; t[bn + i] = tr.t[i]; l[bn + i] = map(tr.l[i]); r[bn + i] = map(tr.r[i]); d[bn + i] = tr.d[i] ? 1 : 0; }
    v.set(tr.v, bl); bn += tr.f.length; bl += tr.v.length;
  });
  return { root, f, t, l, r, d, v };
}

/** Öğrenen modelle bir kesitin adayları: olasılığın yerel tepeleri. */
function learnedCandidates(prof, ds, opts) {
  const { R, Z, X, n } = profileFeatures(prof, ds);
  if (!n) return [];
  const M = opts.model, p = new Float64Array(n);
  const minDrop = opts.learnMinDrop ?? 0.3;
  for (let k = 0; k < n; k++) p[k] = X[k * NF] >= minDrop ? predictModel(M, X, k * NF) : 0;
  const out = [], w = 5, pMin = opts.learnPMin ?? 0.03, scale = opts.learnScale ?? 1.5;
  for (let k = 0; k < n; k++) {
    if (p[k] < pMin) continue;
    let top = true;
    for (let j = Math.max(0, k - w); j <= Math.min(n - 1, k + w); j++) if (p[j] > p[k] || (p[j] === p[k] && j < k)) { top = false; break; }
    if (top) out.push({ r: R[k], z: Z[k], score: scale * p[k], kind: 'model', k, p: p[k] });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, opts.learnTopK ?? 4);
}

/** Eğitim verisi için: verilen eksende ham kesitler (detectMargin'in kesitleriyle aynı). */
export function rawProfiles(pos, index, seed, axis, pink, { nDir = 180, rMax = 6 } = {}) {
  const O = seed.clone(), a = axis.clone().normalize();
  const { u, v } = makeFrame(a);
  const nV = pos.length / 3;
  const lx = new Float32Array(nV), ly = new Float32Array(nV), lz = new Float32Array(nV), near = new Uint8Array(nV);
  const lim2 = (rMax + 1.5) ** 2;
  for (let i = 0; i < nV; i++) {
    const qx = pos[i * 3] - O.x, qy = pos[i * 3 + 1] - O.y, qz = pos[i * 3 + 2] - O.z;
    lx[i] = qx * u.x + qy * u.y + qz * u.z; ly[i] = qx * v.x + qy * v.y + qz * v.z; lz[i] = qx * a.x + qy * a.y + qz * a.z;
    if (lx[i] * lx[i] + ly[i] * ly[i] < lim2 && lz[i] > -15 && lz[i] < 5) near[i] = 1;
  }
  const tris = [];
  for (let t = 0; t < index.length; t += 3) if (near[index[t]] || near[index[t + 1]] || near[index[t + 2]]) tris.push(index[t], index[t + 1], index[t + 2]);
  const bins = binTris(tris, lx, ly, nDir), profs = [];
  for (let k = 0; k < nDir; k++) { const phi = (2 * Math.PI * k) / nDir; profs.push(cutProfile(bins[k], lx, ly, lz, nV, Math.cos(phi), Math.sin(phi), rMax, pink)); }
  return { O, a, u, v, profs };
}

export const _debug = { cutProfile: (...a) => cutProfile(...a), resample: (...a) => resample(...a), findMarginInProfile: (...a) => findMarginInProfile(...a), makeFrame };

function fillGaps(R, Z) {
  const n = R.length;
  const valid = [];
  for (let k = 0; k < n; k++) if (!isNaN(R[k])) valid.push(k);
  if (!valid.length) return;
  for (let k = 0; k < n; k++) {
    if (!isNaN(R[k])) continue;
    let prev = -1, next = -1;
    for (let d = 1; d < n; d++) { const j = (k - d + n) % n; if (!isNaN(R[j]) && valid.includes(j)) { prev = j; break; } }
    for (let d = 1; d < n; d++) { const j = (k + d) % n; if (!isNaN(R[j]) && valid.includes(j)) { next = j; break; } }
    const dp = (k - prev + n) % n, dn = (next - k + n) % n;
    const t = dp / (dp + dn || 1);
    R[k] = R[prev] + t * (R[next] - R[prev]);
    Z[k] = Z[prev] + t * (Z[next] - Z[prev]);
  }
}

function median(arr) { const s = [...arr].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

function rejectOutliers(R, Z, w, zTol, rTol) {
  const n = R.length, bad = [];
  for (let k = 0; k < n; k++) {
    const rs = [], zs = [];
    for (let d = -w; d <= w; d++) { const j = (k + d + n) % n; rs.push(R[j]); zs.push(Z[j]); }
    if (Math.abs(Z[k] - median(zs)) > zTol || Math.abs(R[k] - median(rs)) > rTol) bad.push(k);
  }
  for (const k of bad) { R[k] = NaN; Z[k] = NaN; }
}

// Çizginin bir bölümü topluca köke (ya da tepeye) kaçarsa (2026-11-29, v14 12: damak tarafında ~50° boyunca
// çizgi 7 mm aşağıdaki dişetine indi; çizginin geri kalanı Exocad marjinine 0.2 mm) o bölüm iki ucundan
// doğrusal olarak yeniden kurulur. Yalnızca çevrenin en çok `maxFrac` kadarı kaçmışsa; daha çoğu çizginin kendisi
// yanlış demektir (diş elenir).
function repairZRuns(R, Z, zTol, maxFrac) {
  const n = R.length, mz = median(Z);
  // Yalnızca köke doğru kaçış: yukarı kıvrımlar (proksimalde marjin gerçekten yükselir) doğru olabilir
  const bad = []; for (let k = 0; k < n; k++) if (Z[k] - mz < -zTol) bad.push(k);
  if (!bad.length || bad.length > n * maxFrac) return;
  // Kaçışın kenarındaki geçiş noktaları da (eğimli kısım) atılır
  // Kaçan bölgeye bitişik, ortancadan zTol/2'den fazla sapan noktalar ve 2 nokta pay
  const off = (j) => Z[j] - mz < -zTol / 2;
  const drop = new Set(bad);
  for (const k of bad) for (const s of [-1, 1]) {
    let j = k, d = 0;
    while (d < n && off((j + s + n) % n)) { j = (j + s + n) % n; drop.add(j); d++; }
    for (let p = 1; p <= 2; p++) drop.add((j + s * p + 2 * n) % n);
  }
  if (drop.size > n * maxFrac) return;
  for (const k of drop) { R[k] = NaN; Z[k] = NaN; }
  fillGaps(R, Z);
}

function smooth(A, w) {
  const n = A.length, out = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let s = 0;
    for (let d = -w; d <= w; d++) s += A[(k + d + n) % n];
    out[k] = s / (2 * w + 1);
  }
  return out;
}

// ======================= Kole (collar) oluşturma =======================
// Marjin çevresindeki eski üçgenler silinir; yerine düzenli halkalardan oluşan temiz bir kole kurulur:
//   M0 = marjin çizgisi, M1 = M0'dan eksen boyunca `depth` kadar aşağı (kole duvarı),
//   M2 = M1'den dışarı dar oluk tabanı. Diş tarafındaki sınır M0'a, dişeti tarafındaki sınır M2'ye dikilir.

// Sınır halkaları. Hız için büyük sayı anahtarlı Set yerine köşe başına kenar listeleri (CSR) kullanılır;
// halkaların içeriği ve sırası eski (Set/Map) sürümle aynıdır.
function boundaryLoopsOf(F, nV) {
  const loc = new Int32Array(nV).fill(-1), ids = [];
  for (let i = 0; i < F.length; i++) if (loc[F[i]] < 0) { loc[F[i]] = ids.length; ids.push(F[i]); }
  const m = ids.length;
  // Tüm yarım kenarlar: a → b (üçgen sırasıyla)
  const st = new Int32Array(m + 1);
  for (let t = 0; t < F.length; t += 3) for (let e = 0; e < 3; e++) st[loc[F[t + e]] + 1]++;
  for (let i = 0; i < m; i++) st[i + 1] += st[i];
  const out = new Int32Array(F.length), fp = st.slice(0, m);
  for (let t = 0; t < F.length; t += 3) for (let e = 0; e < 3; e++) out[fp[loc[F[t + e]]]++] = loc[F[t + (e + 1) % 3]];
  const has = (a, b) => { for (let j = st[a]; j < st[a + 1]; j++) if (out[j] === b) return true; return false; };
  // Sınır yarım kenarları (karşı yönlüsü olmayanlar), kaynak köşenin ilk görüldüğü sırayla
  const bst = new Int32Array(m + 1), order = [];
  const isB = new Uint8Array(F.length);
  for (let t = 0, h = 0; t < F.length; t += 3) for (let e = 0; e < 3; e++, h++) {
    const a = loc[F[t + e]], b = loc[F[t + (e + 1) % 3]];
    if (!has(b, a)) { isB[h] = 1; if (bst[a + 1]++ === 0) order.push(a); }
  }
  for (let i = 0; i < m; i++) bst[i + 1] += bst[i];
  const bout = new Int32Array(bst[m]), bused = new Uint8Array(bst[m]), bp = bst.slice(0, m);
  for (let t = 0, h = 0; t < F.length; t += 3) for (let e = 0; e < 3; e++, h++) if (isB[h]) bout[bp[loc[F[t + e]]]++] = loc[F[t + (e + 1) % 3]];
  // (a,b) kullanıldı: aynı yarım kenarın tekrarları da (eski Set davranışı)
  const use = (a, b) => { for (let j = bst[a]; j < bst[a + 1]; j++) if (bout[j] === b) bused[j] = 1; };
  const loops = [];
  for (const s of order) for (let jf = bst[s]; jf < bst[s + 1]; jf++) {
    if (bused[jf]) continue;
    const f = bout[jf];
    const loop = [ids[s]]; let a = s, b = f, ok = true, g = 0;
    use(a, b);
    while (b !== s) {
      loop.push(ids[b]);
      let c = -1;
      for (let j = bst[b]; j < bst[b + 1]; j++) if (!bused[j]) { c = bout[j]; break; }
      if (c < 0 || ++g > 500000) { ok = false; break; }
      a = b; b = c; use(a, b);
    }
    if (ok && loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** Halka köşelerini eksen etrafındaki açıya göre sıralı, açılmış (unwrapped) dizi olarak döndürür. */
function orderByAngle(ids, P, M) {
  const ang = (i) => {
    const x = (P[i * 3] - M.O.x) * M.u.x + (P[i * 3 + 1] - M.O.y) * M.u.y + (P[i * 3 + 2] - M.O.z) * M.u.z;
    const y = (P[i * 3] - M.O.x) * M.v.x + (P[i * 3 + 1] - M.O.y) * M.v.y + (P[i * 3 + 2] - M.O.z) * M.v.z;
    return Math.atan2(y, x);
  };
  let seq = ids.slice();
  let phis = seq.map(ang);
  const wrap = (d) => (d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d);
  let total = 0;
  for (let i = 1; i < seq.length; i++) total += wrap(phis[i] - phis[i - 1]);
  total += wrap(phis[0] - phis[seq.length - 1]);
  if (total < 0) { seq.reverse(); phis.reverse(); total = -total; }
  if (total < 1.5 * Math.PI || total > 2.5 * Math.PI) return null; // eksenin çevresini dolaşmıyor
  // En küçük açıdan başlat ve aç
  let s = 0;
  for (let i = 1; i < seq.length; i++) if (phis[i] < phis[s]) s = i;
  seq = seq.slice(s).concat(seq.slice(0, s));
  phis = phis.slice(s).concat(phis.slice(0, s));
  const un = [phis[0]];
  for (let i = 1; i < phis.length; i++) un.push(un[i - 1] + wrap(phis[i] - phis[i - 1]));
  return { ids: seq, phi: un };
}

/**
 * İki kapalı halkayı (açıya göre sıralı) üçgen şeritle birleştirir. `want(tri)` istenen normal yönünü verir;
 * üçgen ters bakıyorsa çevrilir.
 */
function zipLoops(A, B, F, P, want) {
  const a = A.ids.concat([A.ids[0]]), pa = A.phi.concat([A.phi[0] + 2 * Math.PI]);
  const b = B.ids.concat([B.ids[0]]), pb = B.phi.concat([B.phi[0] + 2 * Math.PI]);
  let i = 0, j = 0;
  // Şerit tutarlı yönle üretilir (komşu üçgenler ortak kenarı ters yönde kullanır); yönün tamamı istenen
  // normale göre oylamayla bir kez seçilir. Üçgen üçgen çevirmek kıvrık yerlerde yönü karıştırıyor, modelde
  // sahte açık kenar bırakıyordu (yan yana ikinci dişin kolesi bu yüzden kurulamıyordu).
  const tri = [];
  let vote = 0;
  const emit = (x, y, z) => {
    const ux = P[y * 3] - P[x * 3], uy = P[y * 3 + 1] - P[x * 3 + 1], uz = P[y * 3 + 2] - P[x * 3 + 2];
    const vx = P[z * 3] - P[x * 3], vy = P[z * 3 + 1] - P[x * 3 + 1], vz = P[z * 3 + 2] - P[x * 3 + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const w = want((P[x * 3] + P[y * 3] + P[z * 3]) / 3, (P[x * 3 + 1] + P[y * 3 + 1] + P[z * 3 + 1]) / 3, (P[x * 3 + 2] + P[y * 3 + 2] + P[z * 3 + 2]) / 3);
    vote += Math.sign(n[0] * w[0] + n[1] * w[1] + n[2] * w[2]);
    tri.push(x, y, z);
  };
  while (i < a.length - 1 || j < b.length - 1) {
    if (j >= b.length - 1 || (i < a.length - 1 && pa[i + 1] <= pb[j + 1])) { emit(a[i], a[i + 1], b[j]); i++; }
    else { emit(a[i], b[j + 1], b[j]); j++; }
  }
  for (let k = 0; k < tri.length; k += 3) {
    if (vote < 0) F.push(tri[k], tri[k + 2], tri[k + 1]); else F.push(tri[k], tri[k + 1], tri[k + 2]);
  }
}

/**
 * Seçili dişler için kole oluşturur. Orijinal diziler değiştirilmez; yeni { pos, col, index } döner.
 * teeth: [{ margin, depth }], width: marjinden dişetinin tekrar başladığı mesafe (mm).
 */
/**
 * Kole bandını temizler (drop: üçgen başına 1 = silinecek):
 * 1) Silinecek üçgenlerden yalnızca marjine bağlı ana parça kalır; komşu dişte ya da derinde ayrı kalan
 *    küçük yamalar geri konur (yoksa modelde gereksiz delik açılır).
 * 2) Bandın ortasında ada gibi kalan küçük yüzey parçaları da silinir (yoksa fazladan halka oluşur).
 */
function cleanBand(F, drop, nV, DR, DZ, width, refSize = 0, farDR = Infinity) {
  const nT = F.length / 3;
  const uf = (n) => { const p = new Int32Array(n); for (let i = 0; i < n; i++) p[i] = i; const f = (x) => { while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; }; return { f, u: (a, b) => { a = f(a); b = f(b); if (a !== b) p[a] = b; } }; };
  // 1) Silinen bölgenin bağlı parçaları
  const A = uf(nV);
  for (let t = 0; t < nT; t++) if (drop[t]) { A.u(F[t * 3], F[t * 3 + 1]); A.u(F[t * 3], F[t * 3 + 2]); }
  const score = new Map(), seen = new Uint8Array(nV);
  for (let t = 0; t < nT; t++) {
    if (!drop[t]) continue;
    for (let e = 0; e < 3; e++) {
      const i = F[t * 3 + e];
      if (seen[i]) continue; seen[i] = 1;
      if (DR[i] > -0.12 && DR[i] < 0.3 && DZ[i] > -0.4 && DZ[i] < 0.25) { const r = A.f(i); score.set(r, (score.get(r) || 0) + 1); }
    }
  }
  let best = -1, bs = -1;
  for (const [r, s] of score) if (s > bs) { bs = s; best = r; }
  if (best < 0) return;
  for (let t = 0; t < nT; t++) if (drop[t] && A.f(F[t * 3]) !== best) drop[t] = 0;
  // 2) Kalan yüzeyin bant içinde kalmış küçük adaları
  const inBand = new Uint8Array(nV);
  for (let t = 0; t < nT; t++) if (drop[t]) for (let e = 0; e < 3; e++) inBand[F[t * 3 + e]] = 1;
  const B = uf(nV);
  for (let t = 0; t < nT; t++) if (!drop[t]) { B.u(F[t * 3], F[t * 3 + 1]); B.u(F[t * 3], F[t * 3 + 2]); }
  // Diş kuronu da bant silinince ayrı parça gibi kalır: marjinin 1 mm'den fazla içine uzanan parça ada değildir
  const size = new Map(), touches = new Set(), crown = new Set();
  for (let t = 0; t < nT; t++) {
    if (drop[t]) continue;
    const r = B.f(F[t * 3]);
    size.set(r, (size.get(r) || 0) + 1);
    for (let e = 0; e < 3; e++) {
      const i = F[t * 3 + e];
      if (inBand[i]) touches.add(r);
      if (DR[i] < -1.0 || DR[i] > farDR) crown.add(r); // kuron ya da yamanın dışına bağlanan parça: ada değil
    }
  }
  // refSize: tüm modelin üçgen sayısı (yalnızca yerel yama verildiğinde); farDR: yamanın dışına uzanan parça ada değildir
  const largest = refSize || Math.max(...size.values());
  for (let t = 0; t < nT; t++) {
    if (drop[t]) continue;
    const r = B.f(F[t * 3]);
    if (touches.has(r) && !crown.has(r) && size.get(r) < largest * 0.01) drop[t] = 1;
  }
  fixPinches(F, drop, nV, DR, width);
}

/**
 * "Boğaz" köşeleri: kesilen bandın iki yakası tek bir köşede birleşirse o köşede 2'den fazla sınır kenarı olur
 * ve iç/dış halkalar birbirine karışır. Böyle köşelere değen tüm üçgenler de kesilir (birkaç tur).
 */
function fixPinches(F, drop, nV, DR, width) {
  const nT = F.length / 3;
  const local = [];
  for (let t = 0; t < nT; t++) {
    const a = F[t * 3], b = F[t * 3 + 1], c = F[t * 3 + 2];
    if (DR[a] < width + 2 || DR[b] < width + 2 || DR[c] < width + 2) local.push(t);
  }
  for (let it = 0; it < 6; it++) {
    const inBand = new Uint8Array(nV);
    for (const t of local) if (drop[t]) for (let e = 0; e < 3; e++) inBand[F[t * 3 + e]] = 1;
    const ec = new Map();
    for (const t of local) {
      if (drop[t]) continue;
      for (let e = 0; e < 3; e++) {
        const a = F[t * 3 + e], b = F[t * 3 + (e + 1) % 3];
        if (!inBand[a] && !inBand[b]) continue;
        const k = a < b ? a * nV + b : b * nV + a;
        ec.set(k, (ec.get(k) || 0) + 1);
      }
    }
    const deg = new Map();
    for (const [k, c] of ec) if (c === 1) {
      const a = Math.floor(k / nV), b = k % nV;
      deg.set(a, (deg.get(a) || 0) + 1); deg.set(b, (deg.get(b) || 0) + 1);
    }
    const bad = new Set();
    for (const [v, d] of deg) if (d > 2 && inBand[v]) bad.add(v);
    if (!bad.size) return;
    for (const t of local) if (!drop[t] && (bad.has(F[t * 3]) || bad.has(F[t * 3 + 1]) || bad.has(F[t * 3 + 2]))) drop[t] = 1;
  }
}

export function buildCollars(pos, col, index, teeth, widthGlobal, { minWidth = 0 } = {}) {
  let P = Array.from(pos), C = col ? Array.from(col) : null, F = Array.from(index);
  const alive = new Array(F.length / 3).fill(1);
  const collarT = new Array(F.length / 3).fill(0); // 1 = önceki bir dişin kole üçgeni (gerekirse korunur)
  const nT0 = F.length / 3;
  const report = { ok: 0, failed: 0, failedIdx: [], widthUsed: [] };
  // Mesh yön kuralı (normaller dışa mı bakıyor?) — ilk dişin tepesine göre belirlenir
  for (const [ti, t] of teeth.entries()) {
  let wTry = t.width ?? widthGlobal, protect = false;
  for (;;) {
  const nFail0 = report.failedIdx.length;
  tooth: {
    const width = wTry;
    const M = t.margin;
    if (!M) break tooth;
    const nV = P.length / 3;
    const n = M.nDir;
    // Yön başına kole derinliği: tek değer ya da bukkal/lingual/proksimal bölgesel
    const depthK = new Float64Array(n), dr1K = new Float64Array(n);
    let bdir = null;
    if (t.regional && t.buccal) {
      bdir = t.buccal.clone().addScaledVector(M.a, -t.buccal.dot(M.a)).normalize();
    }
    for (let k = 0; k < n; k++) {
      const phi = (2 * Math.PI * k) / n;
      let dep = t.depth;
      if (bdir) {
        const dx = Math.cos(phi) * M.u.x + Math.sin(phi) * M.v.x, dy = Math.cos(phi) * M.u.y + Math.sin(phi) * M.v.y, dz = Math.cos(phi) * M.u.z + Math.sin(phi) * M.v.z;
        const c = dx * bdir.x + dy * bdir.y + dz * bdir.z;
        const wb = Math.max(0, c) ** 2, wl = Math.max(0, -c) ** 2;
        dep = t.depthProx + (t.depthBuc - t.depthProx) * wb + (t.depthLing - t.depthProx) * wl;
      }
      depthK[k] = dep;
      // Kole duvarı: dik (eksen boyunca), dişin eğimini devam ettiren (emergence) ya da sabit açılı
      // "Marjini indir" tipinde duvar her zaman dişin kendi eğimini devam ettirir
      const wall = t.style === 'indir' ? 'emergence' : (t.wall || 'dik');
      dr1K[k] = wall === 'emergence' ? (M.slope ? M.slope[k] : 0) * dep
        : wall === 'egimli' ? Math.tan(((t.wallAngle ?? 10) * Math.PI) / 180) * dep : 0;
    }
    const depth = Math.max(...depthK);
    const indir = t.style === 'indir';
    // Marjini indir: taban yok (yeni marjinden doğrudan dişetine). Oluk: taban genişliği kadar düz zemin.
    const floorW = indir ? 0 : Math.min(t.floorW ?? 0.3, width * 0.5);
    // Duvarın dışa kayması bant genişliğini aşmasın (aşarsa bant komşu dişe taşar)
    const dr1Cap = indir ? Math.max(0, width - 0.2) : Math.max(0, width - floorW - 0.3);
    for (let k = 0; k < n; k++) dr1K[k] = Math.min(dr1K[k], dr1Cap);
    const widthT = width;
    // Her köşenin marjine göre konumu (dr: dışa, dz: yukarı)
    const DR = new Float32Array(nV).fill(1e9), DZ = new Float32Array(nV);
    let topDot = 0;
    for (let i = 0; i < nV; i++) {
      const qx = P[i * 3] - M.O.x, qy = P[i * 3 + 1] - M.O.y, qz = P[i * 3 + 2] - M.O.z;
      const z = qx * M.a.x + qy * M.a.y + qz * M.a.z;
      const x = qx * M.u.x + qy * M.u.y + qz * M.u.z, y = qx * M.v.x + qy * M.v.y + qz * M.v.z;
      const r = Math.hypot(x, y);
      if (r > 9) continue;
      let phi = Math.atan2(y, x); if (phi < 0) phi += 2 * Math.PI;
      const f = (phi / (2 * Math.PI)) * M.nDir, k0 = Math.floor(f) % M.nDir, k1 = (k0 + 1) % M.nDir, tt = f - Math.floor(f);
      DR[i] = r - (M.r[k0] + tt * (M.r[k1] - M.r[k0]));
      DZ[i] = z - (M.z[k0] + tt * (M.z[k1] - M.z[k0]));
    }
    // Hız: tüm topoloji işlemleri yalnızca dişin çevresindeki üçgenlerde yapılır (marjinden width+5 mm içi);
    // geri kalan üçgenler olduğu gibi kalır. Yamanın kendi dış sınırı bandın çok dışında olduğundan etkisizdir.
    // Yerel üçgenler başarıda "ölü" işaretlenir, yerine yeni yama sona eklenir (tüm diziyi kopyalamadan).
    const Fall = F, Floc = [], locT = [], protLoc = [];
    const LIM = widthT + 5;
    for (let tIdx = 0, ti3 = 0; tIdx < Fall.length; tIdx += 3, ti3++) {
      if (!alive[ti3]) continue;
      const A = Fall[tIdx], B = Fall[tIdx + 1], Cc = Fall[tIdx + 2];
      if (DR[A] < LIM || DR[B] < LIM || DR[Cc] < LIM) { Floc.push(A, B, Cc); locT.push(ti3); protLoc.push(protect && collarT[ti3] ? 1 : 0); }
    }
    const commit = (keep, keepLen) => {
      for (const ti3 of locT) alive[ti3] = 0;
      for (let i = 0; i < keep.length; i++) Fall.push(keep[i]);
      for (let i = 0; i < keep.length; i += 3) { alive.push(1); collarT.push(i >= keepLen ? 1 : 0); }
      F = Fall;
    };
    F = Floc;
    // Yön kuralı: tohum çevresindeki üçgenlerin normali eksenle aynı yöndeyse dışa bakıyordur
    for (let tIdx = 0; tIdx < F.length; tIdx += 3) {
      const A = F[tIdx], B = F[tIdx + 1], Cc = F[tIdx + 2];
      const cx = (P[A * 3] + P[B * 3] + P[Cc * 3]) / 3 - M.O.x, cy = (P[A * 3 + 1] + P[B * 3 + 1] + P[Cc * 3 + 1]) / 3 - M.O.y, cz = (P[A * 3 + 2] + P[B * 3 + 2] + P[Cc * 3 + 2]) / 3 - M.O.z;
      if (cx * cx + cy * cy + cz * cz > 1.5 * 1.5) continue;
      const ux = P[B * 3] - P[A * 3], uy = P[B * 3 + 1] - P[A * 3 + 1], uz = P[B * 3 + 2] - P[A * 3 + 2];
      const vx = P[Cc * 3] - P[A * 3], vy = P[Cc * 3 + 1] - P[A * 3 + 1], vz = P[Cc * 3 + 2] - P[A * 3 + 2];
      topDot += (uy * vz - uz * vy) * M.a.x + (uz * vx - ux * vz) * M.a.y + (ux * vy - uy * vx) * M.a.z;
    }
    const sgn = topDot >= 0 ? 1 : -1;
    const origBand = new Set(boundaryLoopsOf(F, nV).filter((l) => l.some((i) => DR[i] < widthT + 1))
      .map((l) => Math.min(...l)));
    // Kole boşluğuna giren köşeleri sil. Taban seviyesinin altında kalan dişeti yol vermez; ama silinen bölge
    // birden fazla parçaya bölünürse (aradaki dişeti şeridi ada gibi kalırsa) silme derinliği kademeli artırılır.
    // Taramanın açık kenarı ve bir halka komşuluğu kesilmez (bant kenara değerse dişeti halkası kaybolur)
    const nearEdge = new Uint8Array(nV);
    for (const l of boundaryLoopsOf(F, nV)) for (const i of l) nearEdge[i] = 1;
    for (let tIdx = 0; tIdx < F.length; tIdx += 3) {
      if (nearEdge[F[tIdx]] === 1 || nearEdge[F[tIdx + 1]] === 1 || nearEdge[F[tIdx + 2]] === 1)
        for (let e = 0; e < 3; e++) if (!nearEdge[F[tIdx + e]]) nearEdge[F[tIdx + e]] = 2;
    }
    // Omurga: marjin çizgisinin hemen altındaki yüzey köşeleri. Marjinin dik indiği ya da yüzeyden biraz
    // ayrıldığı yerlerde bant incelip kopabiliyordu; omurgadaki üçgenler her zaman kesilerek bant kesintisiz olur.
    const spine = new Uint8Array(nV);
    {
      const cand = [];
      for (let i = 0; i < nV; i++) if (DR[i] > -1.5 && DR[i] < 1.5 && Math.abs(DZ[i]) < 1.5) cand.push(i);
      for (let k = 0; k < n; k++) {
        const A = M.points[k], B = M.points[(k + 1) % n];
        const steps = Math.max(1, Math.ceil(A.distanceTo(B) / 0.1));
        for (let s = 0; s < steps; s++) {
          const t = s / steps, px = A.x + (B.x - A.x) * t, py = A.y + (B.y - A.y) * t, pz = A.z + (B.z - A.z) * t;
          let best = -1, bd = 1.5 * 1.5;
          for (const i of cand) {
            const d2 = (P[i * 3] - px) ** 2 + (P[i * 3 + 1] - py) ** 2 + (P[i * 3 + 2] - pz) ** 2;
            if (d2 < bd) { bd = d2; best = i; }
          }
          if (best >= 0) spine[best] = 1;
        }
      }
    }
    let keep, inner, outer;
    for (const extra of [0.25, 0.75, 1.5, 2.5, 4]) {
      const drop = new Uint8Array(F.length / 3);
      for (let tIdx = 0; tIdx < F.length; tIdx += 3) {
        let d = false, edge = false;
        for (let e = 0; e < 3; e++) {
          const i = F[tIdx + e];
          if (nearEdge[i]) edge = true;
          if (spine[i] || (DR[i] > -0.12 && DR[i] < widthT && DZ[i] < 0.25 && DZ[i] > -(depth + extra))) d = true;
        }
        drop[tIdx / 3] = d && !edge && !protLoc[tIdx / 3] ? 1 : 0;
      }
      cleanBand(F, drop, nV, DR, DZ, widthT, Fall.length / 3, LIM - 1);
      if (protect) for (let q = 0; q < protLoc.length; q++) if (protLoc[q]) drop[q] = 0;
      if (t.debug) t.debug.drop = drop;
      keep = [];
      for (let tIdx = 0; tIdx < F.length; tIdx += 3) if (!drop[tIdx / 3]) keep.push(F[tIdx], F[tIdx + 1], F[tIdx + 2]);
      // Bu dişin çevresinde yeni oluşan sınır halkaları (taramanın kendi dış kenarı hariç)
      const raw = boundaryLoopsOf(keep, nV).filter((l) => !origBand.has(Math.min(...l)) && l.some((i) => DR[i] < widthT + 1));
      const loops = raw.map((l) => orderByAngle(l, P, M));
      if (t.debug) t.debug[extra] = raw.map((l, li) => {
        let dr = 0, dz = 0; const bins = new Set();
        for (const i of l) {
          dr += DR[i]; dz += DZ[i];
          const qx = P[i * 3] - M.O.x, qy = P[i * 3 + 1] - M.O.y, qz = P[i * 3 + 2] - M.O.z;
          let phi = Math.atan2(qx * M.v.x + qy * M.v.y + qz * M.v.z, qx * M.u.x + qy * M.u.y + qz * M.u.z); if (phi < 0) phi += 2 * Math.PI;
          bins.add(Math.floor(phi / (2 * Math.PI) * 36));
        }
        return { n: l.length, dr: +(dr / l.length).toFixed(2), dz: +(dz / l.length).toFixed(2), cover: bins.size, ok: !!loops[li] };
      });
      if (loops.some((l) => !l)) { inner = outer = null; report.why = `ek${extra}: ${raw.length} halka, biri ekseni dolaşmıyor`; continue; }
      const meanDr = (L) => L.ids.reduce((s, i) => s + DR[i], 0) / L.ids.length;
      const scored = loops.map((L) => ({ L, d: meanDr(L) })).sort((x, y) => x.d - y.d);
      report.why = `ek${extra}: ${scored.map((s) => s.d.toFixed(2) + '/' + s.L.ids.length).join(' ')} (geniş ${widthT.toFixed(2)})`;
      if (scored.length === 2 && scored[0].d < 0.35 && scored[1].d > widthT * 0.3) {
        inner = scored[0]; outer = scored[1];
        break;
      }
      inner = outer = null;
    }
    if (!inner || !outer) {
      F = Fall;
      report.failed++; report.failedIdx.push(ti);
      // Marjin taramanın açık kenarına çok yakınsa (dişeti taranmamış) bunu ayrıca bildir
      let atEdge = false;
      for (let i = 0; i < nV && !atEdge; i++) if (nearEdge[i] === 1 && DR[i] > -0.3 && DR[i] < widthT && Math.abs(DZ[i]) < depth + 1) atEdge = true;
      if (atEdge) (report.edgeIdx ||= []).push(ti);
      break tooth;
    }

    // Yeni halkalar
    const base = P.length / 3;
    const avgCol = (L) => { if (!C) return null; let r = 0, g = 0, b = 0; for (const i of L.ids) { r += C[i * 3]; g += C[i * 3 + 1]; b += C[i * 3 + 2]; } const k = L.ids.length; return [r / k, g / k, b / k]; };
    const toothCol = avgCol(inner.L), gumCol = avgCol(outer.L);
    const ring = (fn, c) => {
      const ids = [], phis = [];
      for (let k = 0; k < n; k++) {
        const phi = (2 * Math.PI * k) / n;
        const d = [Math.cos(phi) * M.u.x + Math.sin(phi) * M.v.x, Math.cos(phi) * M.u.y + Math.sin(phi) * M.v.y, Math.cos(phi) * M.u.z + Math.sin(phi) * M.v.z];
        const p = fn(k, d);
        ids.push(P.length / 3); P.push(p[0], p[1], p[2]);
        if (C) C.push(...(c || [0.85, 0.8, 0.7]));
        phis.push(phi > Math.PI ? phi - 2 * Math.PI : phi);
      }
      // Açıya göre başlat (−π…π aralığında en küçükten)
      return orderByAngle(ids, P, M);
    };
    const at = (k, d, dr, dz) => [
      M.O.x + M.a.x * (M.z[k] + dz) + d[0] * (M.r[k] + dr),
      M.O.y + M.a.y * (M.z[k] + dz) + d[1] * (M.r[k] + dr),
      M.O.z + M.a.z * (M.z[k] + dz) + d[2] * (M.r[k] + dr),
    ];
    // Dişeti tarafındaki düzensiz sınırın yön başına (dr, dz) değerleri → yumuşatılmış rampa halkası için
    const binDr = new Float64Array(n).fill(NaN), binDz = new Float64Array(n).fill(NaN), cnt = new Float64Array(n);
    for (const i of outer.L.ids) {
      const qx = P[i * 3] - M.O.x, qy = P[i * 3 + 1] - M.O.y, qz = P[i * 3 + 2] - M.O.z;
      const x = qx * M.u.x + qy * M.u.y + qz * M.u.z, y = qx * M.v.x + qy * M.v.y + qz * M.v.z;
      let phi = Math.atan2(y, x); if (phi < 0) phi += 2 * Math.PI;
      const k = Math.round((phi / (2 * Math.PI)) * n) % n;
      if (!cnt[k]) { binDr[k] = 0; binDz[k] = 0; }
      binDr[k] += DR[i]; binDz[k] += DZ[i]; cnt[k]++;
    }
    for (let k = 0; k < n; k++) if (cnt[k]) { binDr[k] /= cnt[k]; binDz[k] /= cnt[k]; }
    fillGaps(binDr, binDz);
    // Ekstra pürüzsüz: dişeti sınırı daha geniş pencereyle ve daha çok turda yumuşatılır, rampa dişetine daha yakın biter
    let oDr = smooth(smooth(binDr, 4), 4), oDz = smooth(smooth(binDz, 4), 4);
    if (t.smoothX) for (let s = 0; s < 3; s++) { oDr = smooth(oDr, 7); oDz = smooth(oDz, 7); }
    const rampAt = t.smoothX ? 0.78 : 0.65;

    const R0 = ring((k, d) => at(k, d, 0, 0), toothCol);
    const R1 = ring((k, d) => at(k, d, dr1K[k], -depthK[k]), indir ? gumCol : toothCol);
    if (indir) {
      // Marjini indir: eski marjin (R0) → yeni marjin (R1) diş duvarı; yeni marjinden dişetine hafif eğimli tek
      // ara halka (Rm), oradan dişetinin kesilen kenarına. Taban ve oluk yok; tarama tek parça kalır.
      // Dişeti geçişi: 'duz' = tek ara halka (eski); 'yumusak' = Exocad'deki gibi yuvarlak oluk: yeni marjinden
      // dışarı doğru birkaç halka, yükseklik yumuşak adım (smoothstep) eğrisiyle dişetine teğet bağlanır.
      const radialI = (x, y, z) => {
        const qx = x - M.O.x, qy = y - M.O.y, qz = z - M.O.z;
        const h = qx * M.a.x + qy * M.a.y + qz * M.a.z;
        return [sgn * (qx - h * M.a.x), sgn * (qy - h * M.a.y), sgn * (qz - h * M.a.z)];
      };
      const upI = () => [sgn * M.a.x, sgn * M.a.y, sgn * M.a.z];
      const keepLen = keep.length;
      let chainIds = [];
      if (t.gumProfile === 'yuvarlak') {
        // Yuvarlak oluk (2026-11-30, kullanıcının Exocad koleleri: dibi yuvarlak, dişetine yumuşak bağlanan oluk): marjinden
        // çeyrek elipsle dibe iner (marjinde dik, dipte yatay; dişin eğimi kadar dışa), dipten dişetine smoothstep rampa
        // (dibe ve dişetine teğet). Dar dik duvar + keskin dip köşesi yok; halka sayısı 6 → 12.
        const NQ = 6, NR = 6; // 12+10 ve 18+14 halka denendi: keskin kenar boyu arttı (daha çok kenar)
        // Duvar marjinde dişin yüzeyini aynı eğimle sürdürür (kullanıcı: marjinde keskin kırılma olmasın, kole dişin devamı
        // gibi başlasın; 2026-11-30). Eski çeyrek elips eğimi bant genişliğine sığsın diye kırpıyordu (0.4 mm'de en çok
        // 0.2) → eğimli dişte duvar marjinde içe kırılıyordu. Şimdi kübik Bézier: P0 marjin, P1 dişin eğim yönünde,
        // P2–P3 dipte yatay; dip bandın ortasında. Eğim ve dip konumu yönler arasında yumuşatılır.
        // Eğim marjinin hemen üstündeki diş yüzeyinden: diş tarafı kesik kenarın köşesinden marjine doğru (inen yönde
        // dr/dz). M.slope 0.4 mm yukarıdan ölçüldüğü için şamferin kıvrımını kaçırıyordu.
        const sl = new Float64Array(n).fill(NaN), slZ = new Float64Array(n), slC = new Float64Array(n), rbA = new Float64Array(n);
        for (const i of inner.L.ids) {
          if (!(DZ[i] > 0.03)) continue;
          const qx = P[i * 3] - M.O.x, qy = P[i * 3 + 1] - M.O.y, qz = P[i * 3 + 2] - M.O.z;
          let phi = Math.atan2(qx * M.v.x + qy * M.v.y + qz * M.v.z, qx * M.u.x + qy * M.u.y + qz * M.u.z); if (phi < 0) phi += 2 * Math.PI;
          const k = Math.round((phi / (2 * Math.PI)) * n) % n;
          if (!slC[k]) sl[k] = 0;
          sl[k] += -DR[i] / DZ[i]; slC[k]++;
        }
        for (let k = 0; k < n; k++) {
          if (slC[k]) sl[k] /= slC[k];
          rbA[k] = Math.max(0.08, Math.min(t.corner ?? 0.4, 0.5 * Math.max(0.16, oDr[k])));
        }
        fillGaps(sl, slZ);
        for (let k = 0; k < n; k++) sl[k] = Math.max(-0.3, Math.min(t.slopeMax ?? 2.5, Number.isFinite(sl[k]) ? sl[k] : (M.slope ? M.slope[k] : 0)));
        const slS = smooth(smooth(sl, 6), 6), rbS = smooth(smooth(rbA, 6), 6);
        const bez = (k, u) => {
          const dep = depthK[k], rb = rbS[k], s0 = slS[k];
          const h = Math.min(0.35 * dep, s0 > 0.01 ? (0.8 * rb) / s0 : Infinity);
          const p1r = s0 * h, p1z = -h, p2r = Math.max(p1r, 0.6 * rb), p2z = -dep, p3r = rb, p3z = -dep;
          const v = 1 - u;
          return [3 * v * v * u * p1r + 3 * v * u * u * p2r + u * u * u * p3r, 3 * v * v * u * p1z + 3 * v * u * u * p2z + u * u * u * p3z];
        };
        const specs = [];
        // Marjine yakın halkalar sık (ilk kesitler dişin eğimini izlesin): u = (i/NQ)^1.6
        for (let i = 1; i <= NQ; i++) { const u = Math.pow(i / NQ, 1.6); specs.push({ steep: u <= 0.5, f: (k) => bez(k, u) }); }
        for (let j = 1; j < NR; j++) {
          const u = j / NR, e = u * u * (3 - 2 * u);
          specs.push({ steep: false, f: (k) => { const rb = rbS[k], ro = Math.max(rb + 0.08, oDr[k]), zb = -depthK[k]; return [rb + u * (ro - rb), zb + e * (oDz[k] - zb)]; } });
        }
        const chain = specs.map((q) => ({ R: ring((k, d) => { const [dr, dz] = q.f(k); return at(k, d, dr, dz); }, gumCol), steep: q.steep }));
        if (!R0 || chain.some((c) => !c.R)) { F = Fall; P.length = base * 3; if (C) C.length = base * 3; report.failed++; report.failedIdx.push(ti); break tooth; }
        zipLoops(inner.L, R0, keep, P, radialI); // diş yüzeyi → marjin
        chainIds = chain.map((c) => c.R.ids);
        let prev = R0;
        for (const c of chain) { zipLoops(prev, c.R, keep, P, c.steep ? radialI : upI); prev = c.R; }
        zipLoops(prev, outer.L, keep, P, upI); // dişetine dikiş
      } else {
      const soft = t.gumProfile === 'yumusak';
      const fr = soft ? [0.2, 0.4, 0.6, 0.8] : [0.5];
      const ease = (s) => (soft ? s * s * (3 - 2 * s) : s);
      const Rs = fr.map((s) => ring((k, d) => {
        const r1 = dr1K[k], z1 = -depthK[k];
        const ro = Math.max(r1 + 0.08, oDr[k]), zo = oDz[k];
        return at(k, d, r1 + s * (ro - r1), z1 + ease(s) * (zo - z1));
      }, gumCol));
      const Rm = Rs[0];
      if (!R0 || !R1 || Rs.some((x) => !x)) { F = Fall; P.length = base * 3; if (C) C.length = base * 3; report.failed++; report.failedIdx.push(ti); break tooth; }
      zipLoops(inner.L, R0, keep, P, radialI); // diş yüzeyi → eski marjin
      zipLoops(R0, R1, keep, P, radialI);      // dişin eğimiyle uzayan duvar
      zipLoops(R1, Rm, keep, P, upI);          // yeni marjinden hafif eğimle dişetine
      for (let j = 1; j < Rs.length; j++) zipLoops(Rs[j - 1], Rs[j], keep, P, upI);
      zipLoops(Rs[Rs.length - 1], outer.L, keep, P, upI); // dişetine dikiş
      }
      // Dikiş yumuşatma: kesilen dişeti kenarı tırtıklıdır; kenar köşeleri ve hemen dışındaki dişeti
      // (kenardan ~0.6 mm) komşularının ortalamasına doğru gevşetilir → yırtık gibi görünen kırışıklık kalmaz.
      if (t.seamRelax) {
        const zone = new Set(outer.L.ids);
        for (let it = 0; it < 2; it++) for (let q2 = 0; q2 < keep.length; q2 += 3) {
          const tri = [keep[q2], keep[q2 + 1], keep[q2 + 2]];
          if (tri.some((x) => zone.has(x))) for (const x of tri) if (x < base && DR[x] < widthT + 0.6 && DR[x] > 0) zone.add(x);
        }
        const nb = new Map();
        for (let q2 = 0; q2 < keep.length; q2 += 3) for (let e = 0; e < 3; e++) {
          const x = keep[q2 + e], y = keep[q2 + (e + 1) % 3];
          if (zone.has(x)) (nb.get(x) || nb.set(x, new Set()).get(x)).add(y);
          if (zone.has(y)) (nb.get(y) || nb.set(y, new Set()).get(y)).add(x);
        }
        for (let it = 0; it < (t.seamRelax | 0); it++) {
          const upd = [];
          for (const [x, s] of nb) { let sx = 0, sy = 0, sz = 0; for (const y of s) { sx += P[y * 3]; sy += P[y * 3 + 1]; sz += P[y * 3 + 2]; } const m2 = s.size; upd.push([x, sx / m2, sy / m2, sz / m2]); }
          for (const [x, ax2, ay2, az2] of upd) { P[x * 3] += 0.5 * (ax2 - P[x * 3]); P[x * 3 + 1] += 0.5 * (ay2 - P[x * 3 + 1]); P[x * 3 + 2] += 0.5 * (az2 - P[x * 3 + 2]); }
        }
      }
      // Kole bölgesinde köşeleri yuvarla (kullanıcı, 2026-11-30: "hâlâ köşeli kenarlar var"): Taubin yumuşatma (λ/μ, yüzey
      // büzülmez). Marjin halkası (R0) ve diş tarafı sabit (kronun oturacağı yer değişmez); kolenin yeni yüzeyi ve dış
      // kenardaki dişeti (kenardan ~0.8 mm) yumuşatılır.
      const taubin = t.taubin ?? (t.gumProfile === 'yuvarlak' ? 10 : 0);
      if (taubin > 0) {
        const fixed = new Set(R0.ids);
        const zone = new Set();
        for (let x = base; x < P.length / 3; x++) if (!fixed.has(x)) zone.add(x);
        const gum = new Set(outer.L.ids);
        for (let it = 0; it < 4; it++) for (let q2 = 0; q2 < keep.length; q2 += 3) {
          const tri = [keep[q2], keep[q2 + 1], keep[q2 + 2]];
          if (tri.some((x) => gum.has(x))) for (const x of tri) if (x < base && DR[x] > 0 && DR[x] < widthT + 0.8) gum.add(x);
        }
        for (const x of gum) zone.add(x);
        const nb = new Map();
        for (let q2 = 0; q2 < keep.length; q2 += 3) for (let e = 0; e < 3; e++) {
          const x = keep[q2 + e], y = keep[q2 + (e + 1) % 3];
          if (zone.has(x)) (nb.get(x) || nb.set(x, new Set()).get(x)).add(y);
          if (zone.has(y)) (nb.get(y) || nb.set(y, new Set()).get(y)).add(x);
        }
        const step = (f) => {
          const upd = [];
          for (const [x, s] of nb) { let sx = 0, sy = 0, sz = 0; for (const y of s) { sx += P[y * 3]; sy += P[y * 3 + 1]; sz += P[y * 3 + 2]; } const m2 = s.size; upd.push([x, sx / m2 - P[x * 3], sy / m2 - P[x * 3 + 1], sz / m2 - P[x * 3 + 2]]); }
          for (const [x, dx, dy, dz] of upd) { P[x * 3] += f * dx; P[x * 3 + 1] += f * dy; P[x * 3 + 2] += f * dz; }
        };
        for (let it = 0; it < taubin; it++) { step(0.5); step(-0.53); }
        // Marjin kenarÄ±nÄ± yuvarla: omuzdan kole duvarÄ±na keskin kÄ±rÄ±lma kalmasÄ±n. Marjin halkasÄ± en Ã§ok edgeMove mm,
        // kole yÃ¼zeyi en Ã§ok 0.12 mm oynar; taramanÄ±n diÅŸ kÃ¶ÅŸeleri sabit.
        const edgeIts = t.edgeRound ?? (t.gumProfile === 'yuvarlak' ? 15 : 0), edgeMove = t.edgeMove ?? 0.07;
        if (edgeIts > 0) {
          const near = new Set(R0.ids);
          for (const c of chainIds.slice(0, t.edgeRings ?? 6)) for (const x of c) near.add(x);
          const nb2 = new Map();
          for (let q2 = 0; q2 < keep.length; q2 += 3) for (let e = 0; e < 3; e++) {
            const x = keep[q2 + e], y = keep[q2 + (e + 1) % 3];
            if (near.has(x)) (nb2.get(x) || nb2.set(x, new Set()).get(x)).add(y);
            if (near.has(y)) (nb2.get(y) || nb2.set(y, new Set()).get(y)).add(x);
          }
          const P00 = new Map([...near].map((x) => [x, [P[x * 3], P[x * 3 + 1], P[x * 3 + 2]]]));
          for (let it = 0; it < edgeIts; it++) {
            const upd = [];
            for (const [x, s] of nb2) {
              // UzaklÄ±kla ters aÄŸÄ±rlÄ±k: halkalar farklÄ± aralÄ±kta, eÅŸit aÄŸÄ±rlÄ±k kÃ¶ÅŸeleri seyrek tarafa kaydÄ±rÄ±r
              let sx = 0, sy = 0, sz = 0, sw = 0;
              for (const y of s) { const dx = P[y * 3] - P[x * 3], dy = P[y * 3 + 1] - P[x * 3 + 1], dz = P[y * 3 + 2] - P[x * 3 + 2], w = 1 / (Math.hypot(dx, dy, dz) + 0.02); sx += w * dx; sy += w * dy; sz += w * dz; sw += w; }
              upd.push([x, sx / sw, sy / sw, sz / sw]);
            }
            for (const [x, dx, dy, dz] of upd) {
              const o = P00.get(x), lim = fixed.has(x) ? edgeMove : 0.12;
              let ex = P[x * 3] + 0.5 * dx - o[0], ey = P[x * 3 + 1] + 0.5 * dy - o[1], ez = P[x * 3 + 2] + 0.5 * dz - o[2];
              const L = Math.hypot(ex, ey, ez); if (L > lim) { ex *= lim / L; ey *= lim / L; ez *= lim / L; }
              P[x * 3] = o[0] + ex; P[x * 3 + 1] = o[1] + ey; P[x * 3 + 2] = o[2] + ez;
            }
          }
        }
      }
      commit(keep, keepLen);
      report.ok++;
      break tooth;
    }
    const R2 = ring((k, d) => at(k, d, dr1K[k] + floorW, -depthK[k]), gumCol);
    // Rampa halkası: taban ile dişeti arasında %65 noktada, yumuşatılmış dişeti sınırına doğru
    const R3 = ring((k, d) => {
      const r2 = dr1K[k] + floorW, z2 = -depthK[k];
      const ro = Math.max(r2 + 0.1, oDr[k]), zo = oDz[k];
      return at(k, d, r2 + rampAt * (ro - r2), z2 + rampAt * (zo - z2));
    }, gumCol);
    if (!R0 || !R1 || !R2 || !R3) { F = Fall; P.length = base * 3; if (C) C.length = base * 3; report.failed++; report.failedIdx.push(ti); break tooth; }
    const radial = (x, y, z) => {
      const qx = x - M.O.x, qy = y - M.O.y, qz = z - M.O.z;
      const h = qx * M.a.x + qy * M.a.y + qz * M.a.z;
      return [sgn * (qx - h * M.a.x), sgn * (qy - h * M.a.y), sgn * (qz - h * M.a.z)];
    };
    const up = () => [sgn * M.a.x, sgn * M.a.y, sgn * M.a.z];
    const keepLen = keep.length;
    zipLoops(inner.L, R0, keep, P, radial); // diş yüzeyi → marjin hattı
    zipLoops(R0, R1, keep, P, radial);      // kole duvarı
    zipLoops(R1, R2, keep, P, up);          // oluk tabanı
    zipLoops(R2, R3, keep, P, up);          // düzgün rampa
    zipLoops(R3, outer.L, keep, P, up);     // dişetine kısa dikiş
    commit(keep, keepLen);
    report.ok++;
  }
    // Kole kurulamadıysa yalnızca bu dişi yeniden dene:
    //  1) komşu dişin az önce kurulan kolesi korunarak (yan yana iki kesik diş: bantlar birbirine karışıyordu)
    //  2) daha dar bantla (bant komşu dişe değiyor), her genişlikte yine önce korumasız, sonra korumalı
    if (report.failedIdx.length > nFail0) {
      const canProtect = !protect && collarT.length > nT0;
      const canNarrow = minWidth && wTry > minWidth + 1e-9;
      if (canProtect || canNarrow) {
        report.failedIdx.pop(); report.failed--;
        if (report.edgeIdx?.[report.edgeIdx.length - 1] === ti) report.edgeIdx.pop();
        if (canProtect) protect = true;
        else { wTry = Math.max(minWidth, +(wTry - (wTry > 0.8 ? 0.3 : 0.1)).toFixed(2)); protect = false; }
        continue;
      }
    }
    if (wTry !== (t.width ?? widthGlobal)) report.widthUsed[ti] = wTry;
    break;
  }
  }
  // Kullanılmayan köşeleri at
  const nV = P.length / 3, map = new Int32Array(nV).fill(-1);
  let k = 0;
  // Ölü (yerine yeni yama konmuş) üçgenler atlanır
  const FF = [];
  for (let t = 0; t < F.length; t += 3) if (alive[t / 3]) FF.push(F[t], F[t + 1], F[t + 2]);
  F = FF;
  for (const i of F) if (map[i] < 0) map[i] = k++;
  const outP = new Float32Array(k * 3), outC = C ? new Float32Array(k * 3) : null, isNew = new Uint8Array(k), nOrig = pos.length / 3;
  for (let i = 0; i < nV; i++) {
    const j = map[i]; if (j < 0) continue;
    outP[j * 3] = P[i * 3]; outP[j * 3 + 1] = P[i * 3 + 1]; outP[j * 3 + 2] = P[i * 3 + 2];
    if (i >= nOrig) isNew[j] = 1; // kole için eklenen köşe (ekranda mavi gösterilir)
    if (outC) { outC[j * 3] = C[i * 3]; outC[j * 3 + 1] = C[i * 3 + 1]; outC[j * 3 + 2] = C[i * 3 + 2]; }
  }
  const outF = new Uint32Array(F.length);
  for (let i = 0; i < F.length; i++) outF[i] = map[F[i]];
  return { pos: outP, col: outC, index: outF, report, isNew };
}

/**
 * Her dişin marjininin hemen dışındaki (dişeti tarafı) köşeleri, eksen boyunca apikale iterek oluk açar.
 * Derinlik marjinde tam, `width` mesafesinde sıfır olacak şekilde yumuşak geçişlidir.
 */
export function applyDitches(orig, out, teeth, width) {
  out.set(orig);
  const nV = orig.length / 3;
  const mag = new Float32Array(nV);
  const owner = new Int32Array(nV).fill(-1);
  const flat = Math.min(0.15, width * 0.3);

  teeth.forEach((tooth, ti) => {
    const M = tooth.margin;
    if (!M || !(tooth.depth > 0)) return;
    const { O, a, u, v, nDir, r: Rm, z: Zm, points } = M;
    let rmMax = 0, zmMin = Infinity, zmMax = -Infinity;
    for (let k = 0; k < nDir; k++) { rmMax = Math.max(rmMax, Rm[k]); zmMin = Math.min(zmMin, Zm[k]); zmMax = Math.max(zmMax, Zm[k]); }
    const P = points.map((p) => [p.x, p.y, p.z]);

    for (let i = 0; i < nV; i++) {
      const qx = orig[i * 3] - O.x, qy = orig[i * 3 + 1] - O.y, qz = orig[i * 3 + 2] - O.z;
      const z = qx * a.x + qy * a.y + qz * a.z;
      if (z > zmMax + 0.3 || z < zmMin - width - 0.5) continue;
      const x = qx * u.x + qy * u.y + qz * u.z;
      const y = qx * v.x + qy * v.y + qz * v.z;
      const r = Math.hypot(x, y);
      if (r > rmMax + width + 0.3) continue;
      let phi = Math.atan2(y, x); if (phi < 0) phi += 2 * Math.PI;
      const f = (phi / (2 * Math.PI)) * nDir;
      const k0 = Math.floor(f) % nDir, k1 = (k0 + 1) % nDir, t = f - Math.floor(f);
      const rm = Rm[k0] + t * (Rm[k1] - Rm[k0]);
      const zm = Zm[k0] + t * (Zm[k1] - Zm[k0]);
      if (r < rm - 0.01 || z > zm + 0.3) continue; // diş tarafı veya marjinin üstü

      // Marjin poligonuna 3B uzaklık
      const px = orig[i * 3], py = orig[i * 3 + 1], pz = orig[i * 3 + 2];
      let best = Infinity;
      for (let k = 0; k < nDir; k++) {
        const A = P[k], B = P[(k + 1) % nDir];
        const bx = B[0] - A[0], by = B[1] - A[1], bz = B[2] - A[2];
        const wx = px - A[0], wy = py - A[1], wz = pz - A[2];
        const L2 = bx * bx + by * by + bz * bz || 1e-12;
        const tt = Math.max(0, Math.min(1, (wx * bx + wy * by + wz * bz) / L2));
        const dx = wx - tt * bx, dy = wy - tt * by, dz = wz - tt * bz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < best) best = d2;
      }
      const d = Math.sqrt(best);
      if (d >= width) continue;
      const prof = d <= flat ? 1 : 0.5 * (1 + Math.cos((Math.PI * (d - flat)) / (width - flat)));
      const depth = tooth.depth * prof;
      if (depth > mag[i]) { mag[i] = depth; owner[i] = ti; }
    }
  });

  let moved = 0;
  for (let i = 0; i < nV; i++) {
    if (owner[i] < 0) continue;
    const a = teeth[owner[i]].margin.a;
    out[i * 3] -= a.x * mag[i];
    out[i * 3 + 1] -= a.y * mag[i];
    out[i * 3 + 2] -= a.z * mag[i];
    moved++;
  }
  return moved;
}
