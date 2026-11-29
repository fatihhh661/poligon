// Geometriye dayalı el kavrayışı.
//
// Eskiden el silahın yanında sabit bir noktaya konup bütün parmaklar aynı açıyla bükülüyordu: avuç silahın
// içine giriyor, parmaklar havada kalıyordu. Burada elin gerçek deri noktaları silahın gerçek üçgenlerine
// karşı sınanır:
//   1) avuç, silaha girmeden yüzeye değecek şekilde yerleştirilir (konum ve dönüş araması),
//   2) her parmağın her boğumu, silaha değene kadar adım adım bükülür.
// Sonuç silah uzayında saklanır (bir kez hesaplanır); çalışma anında yalnızca uygulanır.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
const DEG = Math.PI / 180;

/** Silahın görünür üçgenlerini silah (obj) uzayında tek bir BVH'ye toplar */
export function weaponBVH(W) {
  if (W._bvh) return W._bvh;
  const obj = W.obj;
  obj.updateMatrixWorld(true);
  const inv = obj.matrixWorld.clone().invert();
  const pos = [];
  const v = new THREE.Vector3(), M = new THREE.Matrix4();
  const shown = (o) => { for (let p = o; p && p !== obj; p = p.parent) if (!p.visible) return false; return true; };
  obj.traverse((o) => {
    if (!o.isMesh || o === W.dot || (o === W.mag && W.magHidden) || !shown(o) || /sling/i.test(o.name + (o.parent?.name || ''))) return; // askı kayışı engel sayılmaz
    const g = o.geometry, a = g.attributes.position, idx = g.index;
    M.multiplyMatrices(inv, o.matrixWorld);
    const flip = M.determinant() < 0;
    const n = idx ? idx.count : a.count;
    for (let t = 0; t + 2 < n; t += 3) {
      for (const k of flip ? [0, 2, 1] : [0, 1, 2]) {
        v.fromBufferAttribute(a, idx ? idx.getX(t + k) : t + k).applyMatrix4(M);
        pos.push(v.x, v.y, v.z);
      }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const bvh = new MeshBVH(g);
  W._bvh = { bvh, geo: g };
  return W._bvh;
}

const _hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _n = new THREE.Vector3(), _d = new THREE.Vector3();
/** İşaretli uzaklık (m): + silahın dışında, − içinde. Yakın yüzeyin normaline göre. */
export function signedDist(B, p, max = 0.05) {
  const h = B.bvh.closestPointToPoint(p, _hit, 0, max);
  if (!h) return max;
  const idx = B.geo.index, pa = B.geo.attributes.position, f = h.faceIndex * 3;
  _a.fromBufferAttribute(pa, idx ? idx.getX(f) : f);
  _b.fromBufferAttribute(pa, idx ? idx.getX(f + 1) : f + 1);
  _c.fromBufferAttribute(pa, idx ? idx.getX(f + 2) : f + 2);
  _n.subVectors(_c, _b).cross(_d.subVectors(_a, _b));
  const inside = _d.subVectors(p, h.point).dot(_n) < 0;
  // derinde "içeride" kararı yalnızca ince yüzeylerde güvenilir; 2 cm'den derini dışarı say
  return inside && h.distance < 0.02 ? -h.distance : h.distance;
}

/** Elin deri köşeleri, hakim kemiğe göre gruplanmış (Hand = avuç, Index1.. = boğumlar) */
export function handVerts(rig, side) {
  const cache = (rig._handVerts ||= {});
  if (cache[side]) return cache[side];
  const names = new Map();
  const add = (n, key) => { const b = rig.B(n); if (b) names.set(b, key); };
  add(`${side}Hand`, 'palm');
  for (const f of FINGERS) for (let i = 1; i <= 4; i++) add(`${side}Hand${f}${i}`, f + Math.min(i, 3));
  const groups = {};
  rig.root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.visible && !rig._fp) return;
    const si = o.geometry.attributes.skinIndex, sw = o.geometry.attributes.skinWeight;
    if (!si) return;
    const key = o.skeleton.bones.map((b) => names.get(b) || null);
    for (let i = 0; i < si.count; i++) {
      let best = 0, bw = -1, handW = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k), j = si.getComponent(i, k);
        if (w > bw) { bw = w; best = j; }
        if (key[j]) handW += w;
      }
      if (handW < 0.8 || !key[best]) continue; // bilek/ön kol geçişi dışarıda
      (groups[key[best]] ||= []).push([o, i]);
    }
  });
  // hız için her gruptan en fazla 90 köşe
  for (const k in groups) {
    const a = groups[k], max = k === 'palm' ? 260 : 70;
    if (a.length > max) groups[k] = Array.from({ length: max }, (_, i) => a[Math.floor((i * a.length) / max)]);
  }
  cache[side] = groups;
  return groups;
}

const _v = new THREE.Vector3();
/** Köşelerin el kemiğine göre (ölçeksiz, metre) konumları */
function relPoints(list, handPos, handQi, out = []) {
  out.length = 0;
  for (const [mesh, i] of list) {
    _v.fromBufferAttribute(mesh.geometry.attributes.position, i);
    mesh.applyBoneTransform(i, _v);
    _v.applyMatrix4(mesh.matrixWorld).sub(handPos).applyQuaternion(handQi);
    out.push(_v.clone());
  }
  return out;
}

function handFrame(rig, side) {
  const h = rig.B(`${side}Hand`);
  h.updateWorldMatrix(true, true);
  return { h, pos: new THREE.Vector3().setFromMatrixPosition(h.matrixWorld), qi: h.getWorldQuaternion(new THREE.Quaternion()).invert() };
}

/** Silah uzayında yerleştirilmiş elin silaha göre durumu (tanılama) */
export function penetration(rig, side, W) {
  const B = weaponBVH(W), groups = handVerts(rig, side);
  rig.root.updateMatrixWorld(true);
  W.obj.updateMatrixWorld(true);
  const inv = W.obj.matrixWorld.clone().invert();
  let n = 0, inside = 0, maxDepth = 0, contact = 0;
  const per = {};
  for (const [k, list] of Object.entries(groups)) {
    let gmin = Infinity, gin = 0;
    for (const [mesh, i] of list) {
      _v.fromBufferAttribute(mesh.geometry.attributes.position, i);
      mesh.applyBoneTransform(i, _v);
      const p = _v.applyMatrix4(mesh.matrixWorld).applyMatrix4(inv);
      const d = signedDist(B, p);
      n++;
      if (d < -0.003) { inside++; gin++; maxDepth = Math.max(maxDepth, -d); }
      gmin = Math.min(gmin, d);
    }
    if (gmin < 0.006) contact++;
    per[k] = [+(gmin * 1000).toFixed(1), gin];
  }
  return { kose: n, icerde: inside, enDerin_mm: +(maxDepth * 1000).toFixed(1), degenBolum: contact, bolumSayisi: Object.keys(groups).length, per };
}

/**
 * Kavrayışı çöz. init: { point (avuç ortası hedefi), fingers (parmak yönü), palm (avucun baktığı yön) } silah uzayında.
 * opt: { curl: {Index: maxAçıDerece,...}, open: {Index: true} (bu parmak bükülmez, uzatılır),
 *        thumbAim: başparmak ucunun gitmesi istenen nokta (silah uzayı; ör. el kundağının üstünde ileri) }
 * Dönüş: { wrist, q (silah uzayında el), fingers: [[kemik, yerelDönüş]] }
 */
export function solveGrip(rig, side, W, init, opt = {}) {
  const B = weaponBVH(W), H = rig.hand?.[side];
  if (!H) return null;
  const groups = handVerts(rig, side);
  if (!groups.palm?.length) return null;
  const bone = (f, i) => rig.B(`${side}Hand${f}${i}`);
  // açık el: parmaklar bağlama pozunda
  const reset = () => {
    for (const f of FINGERS) for (let i = 1; i <= 3; i++) { const b = bone(f, i); if (b && rig.fingerBase[b.uuid]) b.quaternion.copy(rig.fingerBase[b.uuid]); }
    rig.root.updateMatrixWorld(true);
  };
  reset();
  let fr = handFrame(rig, side);
  // parmak kökleri avuçla birlikte hareket eder: yerleşimde onlar da silaha girmemeli
  const palm = relPoints([...groups.palm, ...['Index1', 'Middle1', 'Ring1', 'Pinky1', 'Thumb1'].flatMap((k) => groups[k] || [])], fr.pos, fr.qi);

  // 1) avuç yerleşimi
  const P = init.palm.clone().normalize(), F = init.fingers.clone().addScaledVector(P, -init.fingers.dot(P)).normalize();
  const mw = new THREE.Matrix4().makeBasis(F, P, F.clone().cross(P));
  const ml = new THREE.Matrix4().makeBasis(H.Fl, H.Pl, H.Fl.clone().cross(H.Pl));
  const q0 = new THREE.Quaternion().setFromRotationMatrix(mw.multiply(ml.transpose()));
  // init.k: hedef noktanın el boyunca yeri (0,5 = avuç ortası, 1 = orta parmak kökü)
  const pc = H.Fl.clone().multiplyScalar(H.len * (init.k ?? 0.5)).addScaledVector(H.Pl, 0.02);
  const w0 = init.point.clone().sub(pc.clone().applyQuaternion(q0));
  // avucun silaha bakan yüzü: avuç yönüne en çok bakan köşeler
  const face = [...palm].sort((a, b) => b.dot(H.Pl) - a.dot(H.Pl)).slice(0, Math.max(30, palm.length >> 2));
  const tmp = new THREE.Vector3();
  const score = (wr, q) => {
    let pen = 0;
    for (let i = 0; i < palm.length; i += 2) { tmp.copy(palm[i]).applyQuaternion(q).add(wr); const d = signedDist(B, tmp); if (d < -0.001) pen += (-d - 0.001) * 2; }
    const ds = face.map((p) => { tmp.copy(p).applyQuaternion(q).add(wr); return Math.abs(signedDist(B, tmp)); }).sort((a, b) => a - b);
    const near = ds.slice(0, 14).reduce((a, b) => a + b, 0) / Math.min(14, ds.length);
    return pen * 14 + near * 1.2 + wr.distanceTo(w0) * 0.12 + q.angleTo(q0) * 0.006;
  };
  // tekrarlanabilir sözde rastgele (her açılışta aynı kavrayış)
  let seed = side === 'Right' ? 1234567 : 7654321;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  let best = { w: w0.clone(), q: q0.clone(), s: score(w0, q0) };
  const e = new THREE.Euler(), dq = new THREE.Quaternion(), cw = new THREE.Vector3(), cq = new THREE.Quaternion();
  for (let it = 0; it < 420; it++) {
    const k = it < 140 ? 1 : it < 300 ? 0.45 : 0.18;
    cw.copy(best.w).add(tmp.set(rnd(), rnd(), rnd()).multiplyScalar(0.014 * k));
    e.set(rnd() * 14 * DEG * k, rnd() * 14 * DEG * k, rnd() * 14 * DEG * k);
    cq.copy(dq.setFromEuler(e)).multiply(best.q);
    if (cw.distanceTo(w0) > 0.045 || cq.angleTo(q0) > 32 * DEG) continue;
    const s = score(cw, cq);
    if (s < best.s) best = { w: cw.clone(), q: cq.clone(), s };
  }

  // 2) parmaklar: her boğum silaha değene kadar
  const pts = [];
  const touches = (keys) => {
    fr = handFrame(rig, side);
    for (const key of keys) {
      if (!groups[key]) continue;
      relPoints(groups[key], fr.pos, fr.qi, pts);
      for (const p of pts) { p.applyQuaternion(best.q).add(best.w); if (signedDist(B, p) < -0.001) return true; }
    }
    return false;
  };
  const rot = (b, axis, ang) => {
    b.updateWorldMatrix(true, false);
    const pq = b.parent.getWorldQuaternion(new THREE.Quaternion());
    const wq = new THREE.Quaternion().setFromAxisAngle(axis, ang).multiply(b.getWorldQuaternion(new THREE.Quaternion()));
    b.quaternion.copy(pq.invert().multiply(wq));
    b.updateWorldMatrix(false, true);
  };
  const sg = rig.curlSign[side];
  for (const f of [...FINGERS.slice(1), 'Thumb']) {
    if (opt.open?.[f] !== undefined) {
      // uzatılmış parmak (tetik korkuluğu boyunca): sabit hafif büküm
      const ax = rig.palmAxis(side);
      for (let i = 1; i <= 3; i++) { const b = bone(f, i); if (b) rot(b, ax, sg * opt.open[f]); }
      continue;
    }
    const max = opt.curl?.[f] ?? (f === 'Thumb' ? [35, 55, 55] : [85, 100, 70]);
    let first = 1;
    if (f === 'Thumb' && bone(f, 1)) {
      // başparmak kökü iki eksende aranır (karşılık hareketi): silaha girmeyen ve ucu en yakın olan açı
      const b = bone(f, 1), base = b.quaternion.clone();
      const hq = rig.B(`${side}Hand`).getWorldQuaternion(new THREE.Quaternion());
      const a1 = H.Fl.clone().applyQuaternion(hq).multiplyScalar(side === 'Right' ? -1 : 1), a2 = rig.palmAxis(side).multiplyScalar(sg);
      let bestT = null;
      const lim = opt.thumbAim ? 60 : 40;
      for (let u = -lim; u <= lim; u += 10) for (let v = -lim; v <= lim; v += 10) {
        if (!opt.thumbAim && (u < -30 || v < -30)) continue;
        b.quaternion.copy(base); rot(b, a1, u * DEG); rot(b, a2, v * DEG);
        fr = handFrame(rig, side);
        let pen = 0, tip = 0.05;
        for (const key of ['Thumb1', 'Thumb2', 'Thumb3']) {
          if (!groups[key]) continue;
          relPoints(groups[key], fr.pos, fr.qi, pts);
          for (const p of pts) { p.applyQuaternion(best.q).add(best.w); const d = signedDist(B, p); if (d < -0.001) pen += -d; if (key === 'Thumb3') tip = Math.min(tip, Math.abs(d)); }
        }
        if (opt.thumbAim && groups.Thumb3) {
          // başparmak ucu istenen noktaya: uç boğum köşelerinin ortalaması
          relPoints(groups.Thumb3, fr.pos, fr.qi, pts);
          const c = new THREE.Vector3();
          for (const p of pts) c.add(p.applyQuaternion(best.q).add(best.w));
          tip = c.divideScalar(pts.length || 1).distanceTo(opt.thumbAim);
        }
        const sc = pen * 20 + tip + (Math.abs(u) + Math.abs(v)) * 0.0001;
        if (!bestT || sc < bestT.sc) bestT = { sc, u, v };
      }
      b.quaternion.copy(base); rot(b, a1, bestT.u * DEG); rot(b, a2, bestT.v * DEG);
      first = 2;
    }
    if (f === 'Thumb' && opt.thumbAim) continue; // hedeflenen başparmak uzatılmış kalır
    for (let i = first; i <= 3; i++) {
      const b = bone(f, i);
      if (!b) continue;
      const base = b.quaternion.clone();
      const chain = [f + i, ...(i < 3 ? [f + (i + 1)] : []), ...(i < 2 ? [f + 3] : [])];
      let ax;
      if (f === 'Thumb') {
        const hq = rig.B(`${side}Hand`).getWorldQuaternion(new THREE.Quaternion());
        ax = H.Fl.clone().applyQuaternion(hq).multiplyScalar(side === 'Right' ? -1 : 1);
      } else ax = rig.palmAxis(side).multiplyScalar(sg);
      // silaha değene kadar bük; başlangıçta bile içerideyse geriye aç (en çok 30°)
      const at = (a) => { b.quaternion.copy(base); if (a) rot(b, ax, a * DEG); else b.updateWorldMatrix(false, true); return touches(chain); };
      let good = 0;
      if (at(0)) { for (let a = -5; a >= -30; a -= 5) { good = a; if (!at(a)) break; } }
      else for (let a = 5; a <= max[i - 1]; a += 4) { if (at(a)) break; good = a; }
      at(good);
    }
  }
  const fingers = [];
  for (const f of FINGERS) for (let i = 1; i <= 3; i++) { const b = bone(f, i); if (b) fingers.push([b, b.quaternion.clone()]); }
  return { wrist: best.w.clone(), q: best.q.clone(), fingers, score: best.s };
}
