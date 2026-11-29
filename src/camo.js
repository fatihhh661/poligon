// Koyu dijital kamuflaj (özel harekât tarzı koyu tonlar). İki boyutlu, döşenebilir piksel deseni; bedene
// bağlama pozu konumundan, yüzeyin en çok baktığı eksen boyunca basılır (pikseller kumaştaki gibi kare kalır,
// UV dikişlerinde bölünmez). Piksel 7 mm, lekeler 5-12 cm. Mipmap sayesinde uzakta titremez.
import * as THREE from 'three';

const N = 128; // 128 × 7 mm = 90 cm periyot
export const CAMO_TILE = N * 0.007;

// sRGB tonlar: koyu arduvaz zemin, kömür, mavi-gri, toprak kahvesi
export const CAMO_COLORS = { zemin: [59, 57, 55], komur: [35, 33, 32], maviGri: [84, 83, 83], toprak: [73, 63, 51] };

function rand(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** periyodik değer gürültüsü; f: bir periyottaki hücre sayısı */
function noise(x, y, f, s) {
  const X = (x / N) * f, Y = (y / N) * f;
  const xi = Math.floor(X), yi = Math.floor(Y);
  const sm = (t) => t * t * (3 - 2 * t);
  const u = sm(X - xi), v = sm(Y - yi);
  const r = (i, j) => rand((xi + i) % f, (yi + j) % f, s);
  const L = (a, b, t) => a + (b - a) * t;
  return L(L(r(0, 0), r(1, 0), u), L(r(0, 1), r(1, 1), u), v);
}

let cached = null;
export function camoTexture() {
  if (cached) return cached;
  const data = new Uint8Array(N * N * 4);
  // her renk kendi lekelerini zeminin üstüne basar; leke kenarları piksel gürültüsüyle dağılır
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    // pikseller 2'li kümeler halinde de oynar (dijital desenin basamaklı kenarı)
    const grain = (rand(x, y, 99) - 0.5) * 0.12 + (rand(x >> 1, y >> 1, 98) - 0.5) * 0.12;
    // lekeler yatayda biraz uzun (gerçek desenlerdeki yönlülük)
    const blob = (f, s) => 0.66 * noise(x, y * 1, f, s) + 0.34 * noise(x, y, f * 3, s + 7) + grain;
    let c = CAMO_COLORS.zemin;
    if (blob(9, 1) > 0.57) c = CAMO_COLORS.maviGri;
    if (blob(11, 2) > 0.57) c = CAMO_COLORS.komur;
    if (blob(13, 3) > 0.632) c = CAMO_COLORS.toprak;
    const k = (y * N + x) * 4;
    const j = 1 + (rand(x, y, 5) - 0.5) * 0.08; // ipliklerde hafif ton farkı
    data[k] = Math.min(255, c[0] * j); data[k + 1] = Math.min(255, c[1] * j); data[k + 2] = Math.min(255, c[2] * j); data[k + 3] = 255;
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return (cached = t);
}
