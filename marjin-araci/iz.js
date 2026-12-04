// Yarı otomatik marjin çizimi: iki tıklama arasındaki yol, yüzeyin keskin kırıldığı yer (preparasyon bitiş çizgisi)
// boyunca en ucuz yoldur (Exocad'in marjin aracı gibi). Yol tarama köşelerinden geçer.
// Ölçüm (2026-11-30, 12 vaka 61 Exocad dişi, Exocad marjininden alınan tıklamalar): 4 tık → ortanca 0.061 mm, %90 0.27,
// kötü (%90 > 0.5 mm) 14 diş; 6 tık → 0.058 / 0.23 / 11. Tıklar arası düz çizgi: 0.32 / 0.82 / 58. Dişeti rengi
// eklemek kötüleştiriyor (pinkW 0.8 → %90 0.38), bu yüzden kapalı. eps büyüdükçe yol kısalır (0.4 en iyi bölgede).
// Grafik yalnızca dişin çevresinde (yarıçap içinde) kurulur ve aynı diş için yeniden kullanılır.

/**
 * @param pos Float32Array köşe konumları, index Uint32Array üçgenler, pink Float32Array|null dişeti pembeliği
 * @param center {x,y,z} dişin merkezi, radius mm
 */
export function buildRidgeGraph(pos, index, pink, center, radius = 11, { pinkW = 0 } = {}) {
  const nV = pos.length / 3, r2 = radius * radius;
  const loc = new Int32Array(nV).fill(-1), ids = [];
  for (let i = 0; i < nV; i++) {
    const dx = pos[i * 3] - center.x, dy = pos[i * 3 + 1] - center.y, dz = pos[i * 3 + 2] - center.z;
    if (dx * dx + dy * dy + dz * dz < r2) { loc[i] = ids.length; ids.push(i); }
  }
  const n = ids.length;
  // Komşuluk (CSR) ve alan ağırlıklı köşe normalleri
  const deg = new Int32Array(n + 1), N = new Float64Array(n * 3);
  const tris = [];
  for (let t = 0; t < index.length; t += 3) {
    const a = loc[index[t]], b = loc[index[t + 1]], c = loc[index[t + 2]];
    if (a < 0 || b < 0 || c < 0) continue;
    tris.push(a, b, c);
    deg[a] += 2; deg[b] += 2; deg[c] += 2;
    const A = ids[a] * 3, B = ids[b] * 3, C = ids[c] * 3;
    const ux = pos[B] - pos[A], uy = pos[B + 1] - pos[A + 1], uz = pos[B + 2] - pos[A + 2];
    const vx = pos[C] - pos[A], vy = pos[C + 1] - pos[A + 1], vz = pos[C + 2] - pos[A + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const w of [a, b, c]) { N[w * 3] += nx; N[w * 3 + 1] += ny; N[w * 3 + 2] += nz; }
  }
  for (let i = 0; i < n; i++) { const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1; N[i * 3] /= l; N[i * 3 + 1] /= l; N[i * 3 + 2] /= l; }
  const off = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) off[i + 1] = off[i] + deg[i];
  const adj = new Int32Array(off[n]), fill = off.slice(0, n);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    adj[fill[a]++] = b; adj[fill[a]++] = c; adj[fill[b]++] = a; adj[fill[b]++] = c; adj[fill[c]++] = a; adj[fill[c]++] = b;
  }
  // Kırılma: köşe normalinin 2 halka komşularınınkinden sapması (tarama gürültüsüne karşı 1 tur yumuşatılmış normal)
  const Ns = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    let x = N[i * 3], y = N[i * 3 + 1], z = N[i * 3 + 2];
    for (let k = off[i]; k < off[i + 1]; k++) { const j = adj[k]; x += N[j * 3]; y += N[j * 3 + 1]; z += N[j * 3 + 2]; }
    const l = Math.hypot(x, y, z) || 1; Ns[i * 3] = x / l; Ns[i * 3 + 1] = y / l; Ns[i * 3 + 2] = z / l;
  }
  const crease = new Float64Array(n), pg = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, m = 0, g = 0;
    for (let k = off[i]; k < off[i + 1]; k++) {
      const j = adj[k];
      s += 1 - (Ns[i * 3] * Ns[j * 3] + Ns[i * 3 + 1] * Ns[j * 3 + 1] + Ns[i * 3 + 2] * Ns[j * 3 + 2]); m++;
      if (pink) g = Math.max(g, Math.abs(pink[ids[i]] - pink[ids[j]]));
    }
    crease[i] = m ? s / m : 0; pg[i] = g;
  }
  // Bölge içinde yüzdelik ile 0…1'e ölçekle (tarama çözünürlüğünden bağımsız)
  const pct = (A, p) => { const s = Array.from(A).sort((x, y) => x - y); return s[Math.floor((s.length - 1) * p)] || 1e-9; };
  const c95 = pct(crease, 0.95), g95 = pink ? pct(pg, 0.95) : 1;
  const score = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.min(1, crease[i] / c95), b = pink ? Math.min(1, pg[i] / (g95 || 1e-9)) : 0;
    score[i] = Math.max(a, pinkW * b);
  }
  return { ids, loc, off, adj, score, pos, n };
}

/** Graf köşesi: verilen noktaya en yakın bölge köşesi (yerel indeks) */
export function nearestNode(G, p) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < G.n; i++) {
    const k = G.ids[i] * 3, d = (G.pos[k] - p.x) ** 2 + (G.pos[k + 1] - p.y) ** 2 + (G.pos[k + 2] - p.z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

/**
 * a → b arasında sırt boyunca en ucuz yol (Dijkstra, ikili yığın). Kenar maliyeti = uzunluk × (0.03 + (1 − sırt)²).
 * Dönüş: yerel köşe indeksleri (a … b). Yol bulunamazsa null.
 */
export function ridgePath(G, a, b, { eps = 0.4, pow = 2 } = {}) {
  const { off, adj, score, ids, pos, n } = G;
  const dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), done = new Uint8Array(n);
  const heap = [], push = (d, i) => { heap.push([d, i]); let k = heap.length - 1; while (k) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } } return top; };
  const w = (i) => eps + (1 - score[i]) ** pow;
  dist[a] = 0; push(0, a);
  while (heap.length) {
    const [d, i] = pop();
    if (done[i]) continue;
    done[i] = 1;
    if (i === b) break;
    const pi = ids[i] * 3;
    for (let k = off[i]; k < off[i + 1]; k++) {
      const j = adj[k]; if (done[j]) continue;
      const pj = ids[j] * 3;
      const len = Math.hypot(pos[pi] - pos[pj], pos[pi + 1] - pos[pj + 1], pos[pi + 2] - pos[pj + 2]);
      const nd = d + len * 0.5 * (w(i) + w(j));
      if (nd < dist[j]) { dist[j] = nd; prev[j] = i; push(nd, j); }
    }
  }
  if (!done[b]) return null;
  const out = [];
  for (let i = b; i >= 0; i = prev[i]) { out.push(i); if (i === a) break; }
  return out.reverse();
}

/** Yerel indeksleri konuma çevir */
export const nodePos = (G, i, V) => V.set(G.pos[G.ids[i] * 3], G.pos[G.ids[i] * 3 + 1], G.pos[G.ids[i] * 3 + 2]);

/**
 * Kapalı yol noktalarından (dizi {x,y,z}) marjin çerçevesinde yön başına r, z (nDir yön).
 * Her yönde o açıya en yakın yol noktaları ortalanır; boş yönler komşulardan doğrusal doldurulur.
 */
export function pathToRZ(points, M) {
  const { O, a, u, v, nDir } = M;
  const R = new Float64Array(nDir).fill(NaN), Z = new Float64Array(nDir).fill(NaN), W = new Float64Array(nDir);
  const sr = new Float64Array(nDir), sz = new Float64Array(nDir);
  // Yolu 0.05 mm'lik adımlarla sıklaştır (seyrek köşeli bölgelerde yön atlanmasın)
  const dense = [];
  for (let i = 0; i < points.length; i++) {
    const A = points[i], B = points[(i + 1) % points.length];
    const L = Math.hypot(B.x - A.x, B.y - A.y, B.z - A.z), k = Math.max(1, Math.ceil(L / 0.05));
    for (let s = 0; s < k; s++) { const t = s / k; dense.push([A.x + (B.x - A.x) * t, A.y + (B.y - A.y) * t, A.z + (B.z - A.z) * t]); }
  }
  for (const [x, y, z] of dense) {
    const qx = x - O.x, qy = y - O.y, qz = z - O.z;
    const lx = qx * u.x + qy * u.y + qz * u.z, ly = qx * v.x + qy * v.y + qz * v.z;
    let phi = Math.atan2(ly, lx); if (phi < 0) phi += 2 * Math.PI;
    const k = Math.round((phi / (2 * Math.PI)) * nDir) % nDir;
    sr[k] += Math.hypot(lx, ly); sz[k] += qx * a.x + qy * a.y + qz * a.z; W[k]++;
  }
  for (let k = 0; k < nDir; k++) if (W[k]) { R[k] = sr[k] / W[k]; Z[k] = sz[k] / W[k]; }
  for (let k = 0; k < nDir; k++) {
    if (!Number.isNaN(R[k])) continue;
    let p = 1; while (p < nDir && Number.isNaN(R[(k - p + nDir) % nDir])) p++;
    let q = 1; while (q < nDir && Number.isNaN(R[(k + q) % nDir])) q++;
    if (p >= nDir) break;
    const A = (k - p + nDir) % nDir, B = (k + q) % nDir, t = p / (p + q);
    R[k] = R[A] + t * (R[B] - R[A]); Z[k] = Z[A] + t * (Z[B] - Z[A]);
  }
  return { R, Z, covered: W.reduce((s, x) => s + (x > 0 ? 1 : 0), 0) / nDir };
}
