// Deneme için sentetik model: dişeti + iki chamfer preparasyonlu diş + bir doğal diş (milimetre)
import * as THREE from 'three';

// Preparasyon profili (r, z): okluzal yüzey → aksiyal duvar → chamfer → marjin (r≈3.4) → sulkusa iniş
const PREP = [[0, 6.0], [1.2, 5.85], [1.9, 5.55], [2.25, 5.2], [2.4, 4.8], [2.85, 1.5], [2.95, 1.2],
  [3.05, 1.05], [3.4, 0.85], [3.45, 0.4], [3.5, 0.15]];

function prepHeight(r) {
  if (r > PREP[PREP.length - 1][0]) return -Infinity;
  for (let i = 1; i < PREP.length; i++) {
    if (r <= PREP[i][0]) {
      const [r0, z0] = PREP[i - 1], [r1, z1] = PREP[i];
      return z0 + ((r - r0) / (r1 - r0)) * (z1 - z0);
    }
  }
  return -Infinity;
}

function naturalHeight(r) {
  const R = 3.9;
  return r < R ? 6.5 * Math.sqrt(1 - (r / R) ** 2) + 0.5 : -Infinity;
}

export const SAMPLE_TEETH = [
  { x: -9, y: 0, prep: true, fdi: 16 },
  { x: 0, y: 0, prep: false, fdi: 15 },
  { x: 9, y: 0, prep: true, fdi: 14 },
];

export function createSampleGeometry() {
  const step = 0.1, x0 = -15, x1 = 15, y0 = -7, y1 = 7;
  const nx = Math.round((x1 - x0) / step) + 1, ny = Math.round((y1 - y0) / step) + 1;
  const pos = new Float32Array(nx * ny * 3);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * step, y = y0 + j * step;
      let g = 1.1 - 0.04 * y * y; // dişeti tabanı, bukkal/linguale doğru alçalır
      let z = -Infinity;
      for (const t of SAMPLE_TEETH) {
        const r = Math.hypot(x - t.x, y - t.y);
        // Sulkus: diş çevresinde dişeti hafif çukurlaşır
        let dip = Infinity;
        if (r < 3.55) dip = 0.15;
        else if (r < 4.4) { const s = (r - 3.55) / 0.85; dip = 0.15 + (1.1 - 0.15) * s * s * (3 - 2 * s); }
        g = Math.min(g, dip);
        z = Math.max(z, t.prep ? prepHeight(r) : naturalHeight(r));
      }
      const k = (j * nx + i) * 3;
      pos[k] = x; pos[k + 1] = y; pos[k + 2] = Math.max(g, z);
    }
  }
  const idx = [];
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx + 1, d = a + nx;
      idx.push(a, b, c, a, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}
