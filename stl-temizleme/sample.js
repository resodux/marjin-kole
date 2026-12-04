// Test için kasıtlı olarak bozulmuş örnek tarama: dalgalı bir yüzey üzerinde iki diş benzeri tümsek,
// 3 delik, 2 havada kalan parça, birkaç ters üçgen ve yinelenen üçgen. Gerçek STL gibi indekssiz döner.
import * as THREE from 'three';

export function createBrokenSample() {
  const step = 0.2, x0 = -12, x1 = 12, y0 = -6, y1 = 6;
  const nx = Math.round((x1 - x0) / step) + 1, ny = Math.round((y1 - y0) / step) + 1;
  const height = (x, y) => {
    let z = 1 - 0.03 * y * y;
    for (const cx of [-5, 5]) { const r = Math.hypot(x - cx, y); if (r < 3.6) z = Math.max(z, 6 * Math.sqrt(1 - (r / 3.6) ** 2)); }
    return z;
  };
  const P = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const x = x0 + i * step, y = y0 + j * step; P.push([x, y, height(x, y)]); }
  // Delikler: (merkez x, y, yarıçap)
  const holes = [[-5, 0, 0.8], [5, 1.5, 1.4], [0, -3, 2.2]];
  const inHole = (x, y) => holes.some(([hx, hy, r]) => Math.hypot(x - hx, y - hy) < r);
  const tris = [];
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx + 1, d = a + nx;
    for (const t of [[a, b, c], [a, c, d]]) {
      const cx = (P[t[0]][0] + P[t[1]][0] + P[t[2]][0]) / 3, cy = (P[t[0]][1] + P[t[1]][1] + P[t[2]][1]) / 3;
      if (!inHole(cx, cy)) tris.push(t);
    }
  }
  // Ters üçgenler (her 97. üçgen)
  for (let k = 0; k < tris.length; k += 97) tris[k] = [tris[k][0], tris[k][2], tris[k][1]];
  // Yinelenen üçgenler
  for (let k = 0; k < 20; k++) tris.push(tris[k * 50].slice());
  const coords = [];
  for (const t of tris) for (const v of t) coords.push(...P[v]);
  // Havada kalan iki küçük parça (tarama artığı)
  for (const [ox, oy, oz] of [[-9, 4, 6], [8, -4, 5]]) {
    const s = new THREE.IcosahedronGeometry(0.6, 1).toNonIndexed();
    s.translate(ox, oy, oz);
    coords.push(...s.attributes.position.array);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
  return g;
}
