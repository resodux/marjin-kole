// STL Temizleme — onarım algoritmaları.
// İlke: orijinal köşelerin konumu hiçbir zaman değiştirilmez; sadece hatalı üçgenler silinir ve deliklere yeni üçgenler eklenir.

const len3 = (P, a, b) => Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);

function triNormal(P, a, b, c, out = [0, 0, 0]) {
  const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
  const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
  out[0] = uy * vz - uz * vy; out[1] = uz * vx - ux * vz; out[2] = ux * vy - uy * vx;
  return out;
}

/** Bozuk (alanı sıfır / tekrar eden köşeli) ve yinelenen üçgenleri siler. */
export function cleanFaces(P, F) {
  const out = [], seen = new Set(), n = [0, 0, 0];
  let degenerate = 0, duplicate = 0;
  for (let t = 0; t < F.length; t += 3) {
    const a = F[t], b = F[t + 1], c = F[t + 2];
    if (a === b || b === c || a === c) { degenerate++; continue; }
    triNormal(P, a, b, c, n);
    if (n[0] * n[0] + n[1] * n[1] + n[2] * n[2] < 1e-20) { degenerate++; continue; }
    const key = [a, b, c].sort((x, y) => x - y).join(',');
    if (seen.has(key)) { duplicate++; continue; }
    seen.add(key);
    out.push(a, b, c);
  }
  return { F: out, degenerate, duplicate };
}

/** Bir kenarı 2'den fazla üçgen paylaşıyorsa (manifold olmayan kenar) fazlalıkları siler. */
export function fixNonManifoldEdges(P, F, nV) {
  const edgeFaces = new Map();
  const key = (a, b) => (a < b ? a * nV + b : b * nV + a);
  const nf = F.length / 3;
  for (let f = 0; f < nf; f++) {
    for (let e = 0; e < 3; e++) {
      const k = key(F[f * 3 + e], F[f * 3 + (e + 1) % 3]);
      const l = edgeFaces.get(k); if (l) l.push(f); else edgeFaces.set(k, [f]);
    }
  }
  const remove = new Uint8Array(nf);
  const area = (f) => { const n = triNormal(P, F[f * 3], F[f * 3 + 1], F[f * 3 + 2]); return Math.hypot(n[0], n[1], n[2]); };
  let removed = 0;
  for (const l of edgeFaces.values()) {
    const alive = l.filter((f) => !remove[f]);
    if (alive.length <= 2) continue;
    // En büyük iki üçgeni tut, gerisini sil
    alive.sort((x, y) => area(y) - area(x));
    for (const f of alive.slice(2)) { remove[f] = 1; removed++; }
  }
  if (!removed) return { F, removed };
  const out = [];
  for (let f = 0; f < nf; f++) if (!remove[f]) out.push(F[f * 3], F[f * 3 + 1], F[f * 3 + 2]);
  return { F: out, removed };
}

/** Üçgen yönlerini (normal yönü) bağlı her parça içinde tutarlı hale getirir. */
export function fixOrientation(F, nV) {
  const nf = F.length / 3;
  const half = new Map(); // yönlü kenar → üçgen
  const key = (a, b) => a * nV + b;
  for (let f = 0; f < nf; f++) for (let e = 0; e < 3; e++) half.set(key(F[f * 3 + e], F[f * 3 + (e + 1) % 3]), f);
  const undirected = new Map();
  const ukey = (a, b) => (a < b ? a * nV + b : b * nV + a);
  for (let f = 0; f < nf; f++) for (let e = 0; e < 3; e++) {
    const k = ukey(F[f * 3 + e], F[f * 3 + (e + 1) % 3]);
    const l = undirected.get(k); if (l) l.push(f); else undirected.set(k, [f]);
  }
  const visited = new Uint8Array(nf);
  let flipped = 0;
  const flip = (f) => { const t = F[f * 3 + 1]; F[f * 3 + 1] = F[f * 3 + 2]; F[f * 3 + 2] = t; };
  for (let s = 0; s < nf; s++) {
    if (visited[s]) continue;
    // Her parçayı ilk üçgenin yönüne göre hizala; parçanın çoğunluğu tersse sonunda hepsini çevir
    const comp = [s]; visited[s] = 1;
    let compFlips = 0;
    for (let qi = 0; qi < comp.length; qi++) {
      const f = comp[qi];
      for (let e = 0; e < 3; e++) {
        const a = F[f * 3 + e], b = F[f * 3 + (e + 1) % 3];
        const l = undirected.get(ukey(a, b));
        if (!l || l.length !== 2) continue;
        const g = l[0] === f ? l[1] : l[0];
        if (visited[g]) continue;
        visited[g] = 1;
        // Tutarlı komşu aynı kenarı ters yönde (b→a) kullanır
        let consistent = false;
        for (let k = 0; k < 3; k++) if (F[g * 3 + k] === b && F[g * 3 + (k + 1) % 3] === a) consistent = true;
        if (!consistent) { flip(g); compFlips++; }
        comp.push(g);
      }
    }
    if (compFlips > comp.length / 2) { for (const f of comp) flip(f); flipped += comp.length - compFlips; }
    else flipped += compFlips;
  }
  return { F, flipped };
}

/** Bağlı parçaları bulur; ana parçaya göre çok küçük olanları siler. */
export function removeSmallComponents(F, nV, minRatio = 0.01, minTris = 30) {
  const parent = new Int32Array(nV).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  for (let t = 0; t < F.length; t += 3) { union(F[t], F[t + 1]); union(F[t], F[t + 2]); }
  const count = new Map();
  for (let t = 0; t < F.length; t += 3) { const r = find(F[t]); count.set(r, (count.get(r) || 0) + 1); }
  const largest = Math.max(...count.values());
  const limit = Math.max(minTris, largest * minRatio);
  const out = [];
  let removedParts = 0, removedTris = 0;
  for (const [, c] of count) if (c < limit) { removedParts++; removedTris += c; }
  for (let t = 0; t < F.length; t += 3) if (count.get(find(F[t])) >= limit) out.push(F[t], F[t + 1], F[t + 2]);
  return { F: out, parts: count.size, removedParts, removedTris };
}

/** Delik sınırlarını (tek üçgene ait kenarlardan oluşan kapalı halkalar) bulur. */
export function findBoundaryLoops(P, F, nV) {
  const half = new Set();
  const key = (a, b) => a * nV + b;
  for (let t = 0; t < F.length; t += 3) for (let e = 0; e < 3; e++) half.add(key(F[t + e], F[t + (e + 1) % 3]));
  const next = new Map(); // sınır yarım-kenarı a→b : a → [b...]
  for (let t = 0; t < F.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = F[t + e], b = F[t + (e + 1) % 3];
    if (!half.has(key(b, a))) { const l = next.get(a); if (l) l.push(b); else next.set(a, [b]); }
  }
  const loops = [];
  const used = new Set();
  for (const [start, outs] of next) {
    for (const first of outs) {
      if (used.has(key(start, first))) continue;
      const verts = [start];
      let a = start, b = first, ok = true, guard = 0;
      used.add(key(a, b));
      while (b !== start) {
        verts.push(b);
        const cand = (next.get(b) || []).filter((c) => !used.has(key(b, c)));
        if (!cand.length || ++guard > 200000) { ok = false; break; }
        a = b; b = cand[0];
        used.add(key(a, b));
      }
      if (!ok || verts.length < 3) continue;
      let perim = 0;
      for (let i = 0; i < verts.length; i++) perim += len3(P, verts[i], verts[(i + 1) % verts.length]);
      const simple = new Set(verts).size === verts.length;
      loops.push({ verts, perimeter: perim, simple });
    }
  }
  return loops;
}

/**
 * Bir deliği doldurur: (1) en küçük açılı "kulak" kesme ile üçgenleme, (2) yeni iç kenarları
 * çevredeki üçgen boyutuna inene kadar bölme, (3) yeni noktaları çevreye yumuşakça uydurma.
 * Delik kenarındaki orijinal köşeler sabit kalır.
 */
export function fillHole(loop, P, C, F, nVref, adjNormal, fair = 'bilaplace') {
  const L = loop.slice();
  const newFaces = [];
  const N = adjNormal;
  const v = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  const angleAt = (p, c, q) => {
    const A = v(p), B = v(c), Q = v(q);
    const u = [A[0] - B[0], A[1] - B[1], A[2] - B[2]], w = [Q[0] - B[0], Q[1] - B[1], Q[2] - B[2]];
    const lu = Math.hypot(...u) || 1e-12, lw = Math.hypot(...w) || 1e-12;
    let ang = Math.acos(Math.max(-1, Math.min(1, (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (lu * lw))));
    // Yeni üçgen (q,c,p) yüzey normaliyle aynı yöne bakmalı; bakmıyorsa açı içbükeydir
    const n = triNormal(P, q, c, p);
    if (n[0] * N[0] + n[1] * N[1] + n[2] * N[2] < 0) ang = 2 * Math.PI - ang;
    return ang;
  };
  // 1) Kulak kesme
  while (L.length > 3) {
    let best = -1, bestAng = Infinity;
    for (let i = 0; i < L.length; i++) {
      const a = angleAt(L[(i - 1 + L.length) % L.length], L[i], L[(i + 1) % L.length]);
      if (a < bestAng) { bestAng = a; best = i; }
    }
    const p = L[(best - 1 + L.length) % L.length], c = L[best], q = L[(best + 1) % L.length];
    newFaces.push(q, c, p);
    L.splice(best, 1);
  }
  newFaces.push(L[2], L[1], L[0]);

  // 2) İnceltme: sınır kenarları hariç uzun kenarları ortadan böl (uyumlu kırmızı-yeşil bölme)
  let boundaryLen = 0;
  for (let i = 0; i < loop.length; i++) boundaryLen += len3(P, loop[i], loop[(i + 1) % loop.length]);
  const target = (boundaryLen / loop.length) * 1.25;
  const nV0 = nVref.n;
  const ek = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  const boundary = new Set();
  for (let i = 0; i < loop.length; i++) boundary.add(ek(loop[i], loop[(i + 1) % loop.length]));
  let faces = newFaces;
  const addVertex = (a, b) => {
    const id = nVref.n++;
    for (let k = 0; k < 3; k++) P[id * 3 + k] = (P[a * 3 + k] + P[b * 3 + k]) / 2;
    if (C) for (let k = 0; k < 3; k++) C[id * 3 + k] = (C[a * 3 + k] + C[b * 3 + k]) / 2;
    return id;
  };
  for (let iter = 0; iter < 6; iter++) {
    const mid = new Map();
    for (let t = 0; t < faces.length; t += 3) for (let e = 0; e < 3; e++) {
      const a = faces[t + e], b = faces[t + (e + 1) % 3], k = ek(a, b);
      if (boundary.has(k) || mid.has(k)) continue;
      if (len3(P, a, b) > target) mid.set(k, -1);
    }
    if (!mid.size) break;
    for (const k of mid.keys()) { const [a, b] = k.split('_').map(Number); mid.set(k, addVertex(a, b)); }
    const out = [];
    for (let t = 0; t < faces.length; t += 3) {
      const a = faces[t], b = faces[t + 1], c = faces[t + 2];
      const ab = mid.get(ek(a, b)), bc = mid.get(ek(b, c)), ca = mid.get(ek(c, a));
      const s = (ab !== undefined) + (bc !== undefined) + (ca !== undefined);
      if (s === 0) out.push(a, b, c);
      else if (s === 3) out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
      else if (s === 1) {
        if (ab !== undefined) out.push(a, ab, c, ab, b, c);
        else if (bc !== undefined) out.push(a, b, bc, a, bc, c);
        else out.push(a, b, ca, ca, b, c);
      } else {
        // 2 kenar bölünmüş
        if (ab === undefined) out.push(a, b, bc, a, bc, ca, ca, bc, c);
        else if (bc === undefined) out.push(a, ab, ca, ab, b, ca, b, c, ca);
        else out.push(a, ab, c, ab, bc, c, ab, b, bc);
      }
    }
    faces = out;
  }

  // 3) Yumuşatma: yeni köşeleri komşularının ortalamasına doğru taşı (orijinal köşeler sabit)
  if (nVref.n > nV0) {
    const nbr = new Map();
    const link = (a, b) => { if (a >= nV0) { let s = nbr.get(a); if (!s) nbr.set(a, s = new Set()); s.add(b); } };
    for (let t = 0; t < faces.length; t += 3) for (let e = 0; e < 3; e++) { const a = faces[t + e], b = faces[t + (e + 1) % 3]; link(a, b); link(b, a); }
    for (let it = 0; it < 60; it++) {
      for (const [i, s] of nbr) {
        let x = 0, y = 0, z = 0;
        for (const j of s) { x += P[j * 3]; y += P[j * 3 + 1]; z += P[j * 3 + 2]; }
        const k = s.size;
        P[i * 3] = x / k; P[i * 3 + 1] = y / k; P[i * 3 + 2] = z / k;
        if (C) { let r = 0, g = 0, bb = 0; for (const j of s) { r += C[j * 3]; g += C[j * 3 + 1]; bb += C[j * 3 + 2]; } C[i * 3] = r / k; C[i * 3 + 1] = g / k; C[i * 3 + 2] = bb / k; }
      }
    }
  }
  // 4) Eğriliği sürdüren yumuşatma (bi-Laplace, Kobbelt'in şemsiye yinelemesi). Fikir: hole-filling
  //    (Kentechx, MIT) "triangulate → refine → fair" (k=2). 3. adım yamayı gergin zar gibi düzleştirir;
  //    bu adım delik kenarındaki yüzeyin eğimini içeri taşır (diş tümseği / dişeti kavisi kapanır, çökmez).
  //    Delik kenarındaki köşelerin şemsiyesi orijinal komşularıyla hesaplanır (sabit kenar koşulu).
  if (fair === 'bilaplace' && nVref.n > nV0) {
    const nbr = new Map();
    const link = (a, b) => { let s = nbr.get(a); if (!s) nbr.set(a, s = new Set()); s.add(b); };
    const onLoop = new Set(loop);
    for (let t = 0; t < F.length; t += 3) {
      const a = F[t], b = F[t + 1], c = F[t + 2];
      if (!onLoop.has(a) && !onLoop.has(b) && !onLoop.has(c)) continue;
      for (const [x, y] of [[a, b], [b, c], [c, a]]) { if (onLoop.has(x)) link(x, y); if (onLoop.has(y)) link(y, x); }
    }
    for (let t = 0; t < faces.length; t += 3) for (let e = 0; e < 3; e++) { const a = faces[t + e], b = faces[t + (e + 1) % 3]; link(a, b); link(b, a); }
    const free = [...nbr.keys()].filter((i) => i >= nV0);
    const ids = [...nbr.keys()], U = new Map();
    const umb = (i) => { const s = nbr.get(i); let x = 0, y = 0, z = 0; for (const j of s) { x += P[j * 3]; y += P[j * 3 + 1]; z += P[j * 3 + 2]; } const k = s.size; return [x / k - P[i * 3], y / k - P[i * 3 + 1], z / k - P[i * 3 + 2]]; };
    const nu = new Map();
    for (const i of free) { const s = nbr.get(i); let q = 0; for (const j of s) q += 1 / (nbr.get(j)?.size || 1); nu.set(i, 1 + q / s.size); }
    // Ölçüm (24 yapay delik, gerçek tarama): 400 tur ortanca sapma 0.056 → 0.044 mm, %90 0.134 → 0.124 mm, hiçbir
    // ölçüde kötüleşme yok. 3000 tur ortancayı 0.034 yapıyor ama küçük deliklerde taşma (0.081 → 0.107) var.
    const iters = Math.min(400, 40 + free.length * 2);
    for (let it = 0; it < iters; it++) {
      for (const i of ids) U.set(i, umb(i));
      for (const i of free) {
        const s = nbr.get(i), ui = U.get(i);
        let x = 0, y = 0, z = 0, k = 0;
        for (const j of s) { const uj = U.get(j); if (!uj) continue; x += uj[0]; y += uj[1]; z += uj[2]; k++; }
        if (!k) continue;
        const v2 = [x / k - ui[0], y / k - ui[1], z / k - ui[2]], w = nu.get(i);
        P[i * 3] -= v2[0] / w; P[i * 3 + 1] -= v2[1] / w; P[i * 3 + 2] -= v2[2] / w;
      }
    }
  }
  for (const x of faces) F.push(x);
  return faces.length / 3;
}

/** Delik kenarına komşu orijinal üçgenlerin ortalama normali (dolgu yönünü belirlemek için). */
export function loopNormal(P, F, nV, loop) {
  const half = new Map();
  for (let t = 0; t < F.length; t += 3) for (let e = 0; e < 3; e++) half.set(F[t + e] * nV + F[t + (e + 1) % 3], t);
  const N = [0, 0, 0], n = [0, 0, 0];
  for (let i = 0; i < loop.length; i++) {
    const t = half.get(loop[i] * nV + loop[(i + 1) % loop.length]);
    if (t === undefined) continue;
    triNormal(P, F[t], F[t + 1], F[t + 2], n);
    N[0] += n[0]; N[1] += n[1]; N[2] += n[2];
  }
  return N;
}

/**
 * Tam onarım hattı.
 * @param pos Float32Array köşe konumları (kaynaklaştırılmış / welded)
 * @param col Float32Array|null köşe renkleri
 * @param index ArrayLike<number> üçgenler
 */
export function repairMesh(pos, col, index, opts = {}) {
  const { maxHolePerimeter = 20, removeFragments = true, fixOrient = true, fixNonManifold = true, fair = 'bilaplace' } = opts;
  const report = {};
  let F = Array.from(index);
  const nV = pos.length / 3;

  const c1 = cleanFaces(pos, F); F = c1.F;
  report.degenerate = c1.degenerate; report.duplicate = c1.duplicate;
  if (fixNonManifold) { const r = fixNonManifoldEdges(pos, F, nV); F = r.F; report.nonManifold = r.removed; }
  if (removeFragments) {
    const r = removeSmallComponents(F, nV); F = r.F;
    report.fragments = r.removedParts; report.fragmentTris = r.removedTris;
  }
  if (fixOrient) { const r = fixOrientation(F, nV); F = r.F; report.flipped = r.flipped; }

  // Delikler
  const loops = findBoundaryLoops(pos, F, nV);
  let largest = -1, lp = -1;
  loops.forEach((l, i) => { if (l.perimeter > lp) { lp = l.perimeter; largest = i; } });
  const toFill = loops.filter((l, i) => i !== largest && l.simple && l.perimeter <= maxHolePerimeter);
  // Yeni köşeler için yer ayır
  let extra = 0;
  for (const l of toFill) extra += l.verts.length * 40 + 200;
  const P = new Float32Array(pos.length + extra * 3); P.set(pos);
  const C = col ? new Float32Array(col.length + extra * 3) : null; if (C) C.set(col);
  const nVref = { n: nV };
  let filledTris = 0;
  for (const l of toFill) {
    const N = loopNormal(P, F, nV, l.verts);
    filledTris += fillHole(l.verts, P, C, F, nVref, N, fair);
  }
  report.holes = loops.length - (largest >= 0 ? 1 : 0);
  report.holesFilled = toFill.length;
  report.holesSkipped = report.holes - toFill.length;
  report.filledTris = filledTris;
  report.newVertices = nVref.n - nV;

  // Kullanılmayan köşeleri at, dizileri sıkıştır
  const map = new Int32Array(nVref.n).fill(-1);
  let k = 0;
  for (const i of F) if (map[i] < 0) map[i] = k++;
  const outP = new Float32Array(k * 3), outC = C ? new Float32Array(k * 3) : null;
  for (let i = 0; i < nVref.n; i++) {
    const j = map[i]; if (j < 0) continue;
    outP[j * 3] = P[i * 3]; outP[j * 3 + 1] = P[i * 3 + 1]; outP[j * 3 + 2] = P[i * 3 + 2];
    if (outC) { outC[j * 3] = C[i * 3]; outC[j * 3 + 1] = C[i * 3 + 1]; outC[j * 3 + 2] = C[i * 3 + 2]; }
  }
  const outF = new Uint32Array(F.length);
  for (let i = 0; i < F.length; i++) outF[i] = map[F[i]];
  report.unusedVertices = nV - (k - report.newVertices);
  report.triangles = outF.length / 3;
  return { pos: outP, col: outC, index: outF, report };
}
