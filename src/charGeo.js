// Asker geometrisine üç yardımcı öznitelik ekler (model dosyası değişmez, yalnızca bellekte):
//   aRestN: bağlama pozundaki normal (desenin basılacağı eksen)
//   aRest : bağlama pozundaki konum (metre) — kamuflaj deseni bedene buradan "dikilir", UV dikişlerinde bölünmez
//   aAo   : geometriden hesaplanan ortam gölgesi (0..1) — yelek altı, cep kenarı, kayış ve kıyafet birleşimleri.
// Dokudaki pişirilmiş AO kanalı bozuk (keskin sıfır bölgeler; ekranda siyah üçgen yamalar yapıyordu).
// Gölge hesabı birkaç saniye sürdüğü için sonucu assets/models/mark-ao.bin dosyasında hazır gelir.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

// baked: önceden hesaplanmış gölge (köşe başına 1 bayt). Köşe sayısı uymazsa yeniden hesaplanır.
export function prepareCharacterGeometry(scene, baked = null) {
  const t0 = performance.now();
  scene.updateMatrixWorld(true);
  const meshes = [];
  scene.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position && o.geometry.attributes.normal) meshes.push(o); });
  if (!meshes.length) return null;
  // bağlama pozu konum ve normalleri (sahne uzayı)
  const v = new THREE.Vector3(), nm = new THREE.Matrix3();
  const data = meshes.map((o) => {
    const p = o.geometry.attributes.position, n = o.geometry.attributes.normal;
    const P = new Float32Array(p.count * 3), N = new Float32Array(p.count * 3);
    nm.getNormalMatrix(o.matrixWorld);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).toArray(P, i * 3);
      v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize().toArray(N, i * 3);
    }
    return { o, P, N, count: p.count };
  });
  // ölçek: boy 1,80 m olacak şekilde (model birimi ne olursa olsun desen ve ışınlar metre ile çalışsın)
  let y0 = Infinity, y1 = -Infinity;
  for (const d of data) for (let i = 1; i < d.P.length; i += 3) { y0 = Math.min(y0, d.P[i]); y1 = Math.max(y1, d.P[i]); }
  const S = 1.8 / Math.max(1e-6, y1 - y0);
  for (const d of data) for (let i = 0; i < d.P.length; i++) d.P[i] *= S;

  const verts = data.reduce((a, d) => a + d.count, 0);
  const useBaked = !!baked && baked.length === verts;
  const ao8 = useBaked ? baked : computeAo(data, verts);
  let at = 0;
  for (const d of data) {
    const ao = Float32Array.from(ao8.subarray(at, at + d.count), (b) => b / 255);
    at += d.count;
    d.o.geometry.setAttribute('aRest', new THREE.BufferAttribute(d.P, 3));
    d.o.geometry.setAttribute('aRestN', new THREE.BufferAttribute(d.N, 3));
    d.o.geometry.setAttribute('aAo', new THREE.BufferAttribute(ao, 1));
  }
  // geliştirici: mark-ao.bin'i yeniden üretmek için
  if (!useBaked && typeof window !== 'undefined') window.__charAO = ao8;
  return { meshes: meshes.length, verts, baked: useBaked, ms: Math.round(performance.now() - t0), scale: S };
}

/** Her köşeden yarım küreye ışın atarak ortam gölgesi (0..255). */
function computeAo(data, verts) {
  const all = [];
  for (const d of data) {
    if (/Eye|Glus|Glass/i.test(d.o.material?.name || '')) continue; // göz ve cam gölge düşürmez
    const idx = d.o.geometry.index;
    const n = idx ? idx.count : d.count;
    for (let k = 0; k < n; k++) {
      const i = idx ? idx.getX(k) : k;
      all.push(d.P[i * 3], d.P[i * 3 + 1], d.P[i * 3 + 2]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(all, 3));
  const bvh = new MeshBVH(g);
  // yarım küre örnek yönleri (kosinüs ağırlıklı, sabit)
  const R = 24, dirs = [];
  for (let i = 0; i < R; i++) {
    const r = Math.sqrt((i + 0.5) / R), th = i * 2.39996323;
    dirs.push(new THREE.Vector3(r * Math.cos(th), r * Math.sin(th), Math.sqrt(Math.max(0, 1 - r * r))));
  }
  const MAX = 0.11, ray = new THREE.Ray(), nn = new THREE.Vector3(), q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
  const out = new Uint8Array(verts);
  let at = 0;
  for (const d of data) {
    const seen = new Map(); // aynı konum+normal (UV dikişi) tekrar hesaplanmasın
    for (let i = 0; i < d.count; i++, at++) {
      const px = d.P[i * 3], py = d.P[i * 3 + 1], pz = d.P[i * 3 + 2];
      const key = `${(px * 2000) | 0},${(py * 2000) | 0},${(pz * 2000) | 0},${(d.N[i * 3] * 4) | 0},${(d.N[i * 3 + 1] * 4) | 0}`;
      const hit = seen.get(key);
      if (hit !== undefined) { out[at] = hit; continue; }
      nn.set(d.N[i * 3], d.N[i * 3 + 1], d.N[i * 3 + 2]);
      q.setFromUnitVectors(Z, nn);
      let occ = 0;
      for (const dir of dirs) {
        ray.direction.copy(dir).applyQuaternion(q);
        ray.origin.set(px, py, pz).addScaledVector(nn, 0.0035);
        // uzak sınır ağacı budar: yalnızca MAX içindeki yüzeyler aranır
        const h = bvh.raycastFirst(ray, THREE.DoubleSide, 0, MAX);
        if (h && h.distance < MAX) occ += 1 - (h.distance / MAX) * 0.7;
      }
      out[at] = Math.round(Math.max(0.18, 1 - (occ / R) * 1.05) * 255);
      seen.set(key, out[at]);
    }
  }
  return out;
}
