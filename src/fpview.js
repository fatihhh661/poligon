// Birinci şahıs görünümü (yalnızca tüfek): kameraya bağlı kollar + tüfek.
//
// Üçüncü şahıs askerinden tamamen ayrı bir kopya (Rig) kullanır; üçüncü şahıs animasyonu, duruşları ve
// tutuşu etkilenmez. Her karede poz KAMERA uzayında kurulur (sarmalayıcı birim matrisken), sonra sarmalayıcı
// kameraya taşınır. Sarmalayıcı ölçeği iki iş yapar: x/y büyütmesi silaha ayrı bir görüş açısı verir (geniş
// sahne açısında tüfek küçülmesin), derinlik ölçeği görünümü değiştirmeden tüfeği göze yaklaştırır
// (paravanların içine girmesin).
import * as THREE from 'three';
import { Rig } from './soldier.js';
import { solveGrip, penetration } from './grip.js';
// tutuşlar bir kez çözülüp dosyaya yazıldı (açılışta ~4 sn hesap olmasın); dosya boşsa yeniden çözülür
import BAKED from './fpgrips.json';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Q = (x = 0, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
const wpos = (o) => o.getWorldPosition(V());
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const ease = (x) => { const t = clamp01(x); return t * t * (3 - 2 * t); };
/** a..b aralığında 0→1 yumuşak */
const seg = (u, a, b) => ease((u - a) / (b - a));
const DEPTH = 0.6;
const tanHalf = (deg) => Math.tan((deg * Math.PI) / 360);

// silah duruşları (kamera uzayı: +x sağ, +y yukarı, -z ileri). pos: silah grubunun konumu, rot: [pitch, yaw, roll]
export const CFG = {
  hip: { pos: [0.085, -0.135, -0.29], rot: [0.035, 0.075, 0.07] },
  sprint: { pos: [0.05, -0.17, -0.27], rot: [-0.3, 0.75, 0.25] },
  reload: { pos: [-0.005, -0.032, -0.34], rot: [0.36, 0.42, -0.95] },
  low: { pos: [0.11, -0.3, -0.28], rot: [-0.5, 0.25, 0.1] },
  aimDrop: 0.12, // nişanda silah göz hattının altına iner: mercek içi hedef için temiz kalır
  aimBack: 0.17, // nişanda silahın gözden uzaklığına ek (m)
  shoulderR: [0.19, -0.27, 0.08], shoulderL: [-0.13, -0.12, -0.15], shoulderLAim: [-0.06, -0.2, -0.14], // sol: dinlenme yerine göre ek kayma (öne, dışa)
  poleR: [0.28, -0.55, 0.12], poleL: [-0.45, -0.7, 0.05], poleLAim: [-0.45, -0.75, 0.05], poleLReload: [-0.55, -0.5, 0.02],
  fovHip: 64, fovAim: 62,
};
const P3 = (a) => V(a[0], a[1], a[2]);

/** İki kemikli kol + parmaklar için anlık el pozu */
const pose = () => ({ p: V(), q: new THREE.Quaternion(), f: new Map() });
function blendPose(out, a, b, t) {
  out.p.copy(a.p).lerp(b.p, t);
  out.q.copy(a.q).slerp(b.q, t);
  const bones = new Set([...a.f.keys(), ...b.f.keys()]);
  out.f.clear();
  for (const bone of bones) {
    const qa = a.f.get(bone) || b.f.get(bone), qb = b.f.get(bone) || a.f.get(bone);
    out.f.set(bone, qa.clone().slerp(qb, t));
  }
  return out;
}

/** Sönümlü yay (geri tepme, sarsıntı) */
class Spring {
  constructor(freq, damp) { this.x = 0; this.v = 0; this.w = 2 * Math.PI * freq; this.k = this.w ** 2; this.c = 2 * damp * this.w; }
  /** peak: yayın ulaşacağı yaklaşık en büyük sapma (1 = tam darbe) */
  kick(peak) { this.v += peak * this.w * 1.9; }
  step(dt) {
    for (let left = Math.min(dt, 0.1); left > 1e-6; left -= 1 / 240) {
      const h = Math.min(left, 1 / 240);
      this.v += (-this.k * this.x - this.c * this.v) * h;
      this.x += this.v * h;
    }
    if (!Number.isFinite(this.x)) { this.x = 0; this.v = 0; }
    return this.x;
  }
}

export class FPView {
  constructor(scene) {
    this.cfg = CFG;
    this.scene = scene;
    this.holder = new THREE.Group();
    this.holder.name = 'fpGorunum';
    this.holder.matrixAutoUpdate = false;
    this.holder.visible = false;
    scene.add(this.holder);
    const rig = (this.rig = new Rig('tufek'));
    this.ok = !!(rig.root && rig.weapon && rig.hand?.Right && rig.hand?.Left);
    if (!this.ok) return;
    this.holder.add(rig.group);
    this.W = rig.weapon;
    this.armsOnly();
    this.prepareSkeleton();
    this.solveGrips();
    this.handMag = this.W.mag ? this.W.mag.clone() : null;
    if (this.handMag) { this.handMag.matrixAutoUpdate = false; this.handMag.visible = false; this.handMag.castShadow = false; rig.group.add(this.handMag); }
    // yaylar
    this.kz = new Spring(7.5, 0.55); this.kp = new Spring(6.5, 0.5); this.kr = new Spring(8, 0.45); this.ky = new Spring(7, 0.5);
    this.swayY = 0; this.swayX = 0;
    this.jolt = new Spring(9, 0.4);
    this.t = 0; this.bob = 0; this.bobW = 0; this.sprintW = 0; this.lowW = 0;
    this._shots = null; this._last = null;
  }

  /** Kopya askerde yalnız kollar ve eller görünür (gövde, yelek, başlık yok) */
  armsOnly() {
    const rig = this.rig;
    rig.root.traverse((o) => {
      if (!o.isMesh) return;
      const name = o.material?.name || '';
      if (!o.isSkinnedMesh || !/Kitel|Gloves/i.test(name)) { o.visible = false; return; }
      const geo = armGeometry(o, rig, true);
      if (!geo) { o.visible = false; return; }
      o.geometry = geo;
      o.castShadow = false;
      o.receiveShadow = true;
      o.frustumCulled = false;
    });
    this.W.obj.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } });
  }

  /** Omuzları kamera uzayında sabit yerlerine koy ve kolların dinlenme dönüşlerini sakla */
  prepareSkeleton() {
    const rig = this.rig, B = rig.B, root = rig.root;
    rig.group.position.set(0, 0, 0);
    rig.group.rotation.set(0, 0, 0);
    root.position.set(0, 0, 0);
    root.quaternion.identity();
    this.scene.updateMatrixWorld(true);
    // omuz hattı: sol omuz önde (atış duruşu)
    const ra = wpos(B('RightArm')), la = wpos(B('LeftArm'));
    const have = ra.clone().sub(la).normalize();
    const want = V(0.93, 0.02, 0.36).normalize();
    root.quaternion.setFromUnitVectors(have, want);
    root.updateMatrixWorld(true);
    // gövde dik kalsın: omuz ekseni etrafında, boyun yukarıda olacak şekilde döndür
    const mid = wpos(B('RightArm')).add(wpos(B('LeftArm'))).multiplyScalar(0.5);
    const up = wpos(B('Head')).sub(mid);
    up.addScaledVector(want, -up.dot(want)).normalize();
    const wantUp = V(0, 1, 0).addScaledVector(want, -want.y).normalize();
    root.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(up, wantUp));
    root.updateMatrixWorld(true);
    this.rootQ = root.quaternion.clone();
    this.rest = [];
    for (const side of ['Left', 'Right']) {
      B(side + 'Shoulder')?.traverse((o) => { if (o.isBone) this.rest.push([o, o.quaternion.clone(), o.position.clone()]); });
    }
  }

  /** Dinlenme pozuna dön ve omuz eklemlerini kamera uzayındaki yerlerine koy */
  restore(aim = 0) {
    for (const [b, q, p] of this.rest) { b.quaternion.copy(q); b.position.copy(p); }
    const rig = this.rig, root = rig.root, B = rig.B;
    root.position.set(0, 0, 0);
    rig.group.updateWorldMatrix(true, true);
    root.position.add(P3(CFG.shoulderR).sub(wpos(B('RightArm'))));
    rig.group.updateWorldMatrix(true, true);
    // sol omuz biraz daha aşağıda/geride: sol ön kol ekranı kapatmasın
    const arm = B('LeftArm');
    const want = wpos(arm).add(P3(CFG.shoulderL).lerp(P3(CFG.shoulderLAim), aim));
    arm.position.copy(arm.parent.worldToLocal(want));
  }

  placeWeapon(pos, q) {
    const o = this.W.obj;
    o.position.copy(pos);
    o.quaternion.copy(q);
    o.updateMatrix();
  }

  /** Tutuşlar bir kez çözülür (açılışta), şarjör değiştirirken takılma olmasın */
  solveGrips() {
    const rig = this.rig, W = this.W;
    this.holder.matrix.identity();
    this.restore();
    this.placeWeapon(P3(CFG.hip.pos), Q(...CFG.hip.rot));
    this.scene.updateMatrixWorld(true);
    const rInit = () => ({ point: V(0.01, -0.092, 0.093), k: 1, fingers: V(-0.45, -0.45, -0.77), palm: V(-1, 0, 0.1) });
    // serçe parmağının ucu kabzaya giriyordu: uç boğumları daha az bükülür
    const pinky = { Pinky: [85, 75, 25] };
    this.gR = {
      tetik: this.grip('tetik', 'Right', rInit(), { curl: pinky }),
      emniyet: this.grip('emniyet', 'Right', rInit(), { curl: pinky, open: { Index: 0.12 } }),
    };
    // sol el: doğal destek tutuşu — avuç el kundağının altında, parmaklar sağdan sarar, başparmak sol yanda
    // ileri uzanır; dirsek aşağıda. (Eskiden yandan "C" tutuşuydu: ön kol tüfeğin üstünden geçip bilek kırılıyordu.)
    this.gL = this.grip('kundak', 'Left', { point: V(-0.004, -0.008, -0.17), k: 0.6, fingers: V(0.8, 0.15, -0.58), palm: V(0.2, 0.98, 0) },
      { thumbAim: V(-0.033, 0.022, -0.235) });
    this.gMag = this.solveMagGrip();
  }

  /** Dosyadan hazır tutuş; yoksa silah geometrisine karşı çöz (ve dosyaya yazmak için sakla) */
  grip(key, side, init, opt, W = this.W) {
    const rig = this.rig, hit = BAKED[key];
    if (hit) return { wrist: V().fromArray(hit.wrist), q: new THREE.Quaternion().fromArray(hit.q), fingers: hit.fingers.map(([n, q]) => [rig.B(n), new THREE.Quaternion().fromArray(q)]) };
    const g = solveGrip(rig, side, W, init, opt);
    if (g) {
      const r = (a) => a.map((v) => Math.round(v * 1e5) / 1e5);
      (this.solved ||= {})[key] = { wrist: r(g.wrist.toArray()), q: r(g.q.toArray()), fingers: g.fingers.map(([b, q]) => [b.name.replace('mixamorig', ''), r(q.toArray())]) };
    }
    return g;
  }

  /** Şarjörü tutan sol el: yalnız şarjörün geometrisine karşı çözülür; şarjörle birlikte hareket eder */
  solveMagGrip() {
    const W = this.W;
    if (!W.mag) return null;
    const holder = new THREE.Group();
    const m = new THREE.Mesh(W.mag.geometry);
    m.matrixAutoUpdate = false;
    m.matrix.copy(W.magRel);
    holder.add(m);
    holder.updateMatrixWorld(true);
    W.mag.geometry.computeBoundingBox();
    const bb = W.mag.geometry.boundingBox.clone().applyMatrix4(W.magRel);
    const c = bb.getCenter(V());
    // avuç şarjörün tabanında (alttan ve soldan), parmaklar önden sarar: şarjörün gövdesi elin üstünde görünür
    const init = { point: V(c.x - 0.012, bb.min.y - 0.002, c.z - 0.006), k: 0.8, fingers: V(0.45, 0.05, -0.9), palm: V(0.55, 0.83, 0) };
    return this.grip('sarjor', 'Left', init, {}, { obj: holder });
  }

  /** Silah uzayındaki kavrayışı kamera uzayında el pozuna çevir */
  weaponPose(out, g) {
    const o = this.W.obj;
    out.p.copy(g.wrist).applyMatrix4(o.matrix);
    out.q.copy(o.quaternion).multiply(g.q);
    out.f.clear();
    for (const [b, q] of g.fingers) if (b) out.f.set(b, q);
    return out;
  }

  /** Şarjörün verilen konum/dönüşüne göre onu tutan el pozu */
  magPose(out, magM) {
    const g = this.gMag;
    const rel = magM.clone().multiply(this.W.magRel.clone().invert()); // silah uzayı -> kamera uzayı (bu şarjör için)
    const p = V(), q = new THREE.Quaternion(), s = V();
    rel.decompose(p, q, s);
    out.p.copy(g.wrist).applyMatrix4(rel);
    out.q.copy(q).multiply(g.q);
    out.f.clear();
    for (const [b, fq] of g.fingers) if (b) out.f.set(b, fq);
    return out;
  }

  applyHand(side, h, pole) {
    this.rig.placeHand(side, h.p, h.q, pole);
    for (const [b, q] of h.f) b.quaternion.copy(q);
  }

  setVisible(v) {
    if (!this.ok) return;
    this.holder.visible = v;
    if (!v) this._last = null;
  }

  setOptic(v) {
    if (!this.ok) return;
    const W = this.W;
    if (W.scope) W.scope.visible = v;
    if (W.dot) W.dot.visible = v;
  }

  /**
   * @param s { dt, aimT, u (şarjör 0..1, yoksa -1), empty, shots, recoil, boltLocked, speed, sprint, yaw, pitch, crawl, onTrigger }
   */
  update(camera, s) {
    if (!this.ok || !this.holder.visible) return;
    const dt = Math.min(0.05, Math.max(0, s.dt || 0)), rig = this.rig, W = this.W, B = rig.B;
    this.t += dt;
    const u = s.u ?? -1, reloading = u >= 0;
    const aim = clamp01(s.aimT || 0) * (reloading ? 0 : 1);
    // --- geri tepme: yeni atışta yaylara darbe ---
    if (this._shots !== null && s.shots > this._shots) {
      const a = 1 - aim * 0.45;
      this.kz.kick(1.0 * a); this.kp.kick(1.0 * a);
      this.kr.kick((Math.random() - 0.5) * 1.6 * a); this.ky.kick((Math.random() - 0.35) * 1.2 * a);
    }
    this._shots = s.shots;
    // --- bakış ataleti: hızlı dönüşte silah bir an geride kalır ---
    let ty = 0, tx = 0;
    if (this._last && dt > 0) {
      const dy = Math.atan2(Math.sin(s.yaw - this._last.yaw), Math.cos(s.yaw - this._last.yaw));
      const lim = (x) => Math.max(-0.07, Math.min(0.07, x));
      ty = lim((-dy / dt) * 0.02); tx = lim((-(s.pitch - this._last.pitch) / dt) * 0.018);
    }
    this._last = { yaw: s.yaw, pitch: s.pitch };
    const sk = 1 - Math.exp(-dt * 9);
    this.swayY += (ty * (1 - aim * 0.8) - this.swayY) * sk;
    this.swayX += (tx * (1 - aim * 0.8) - this.swayX) * sk;
    const kz = this.kz.step(dt), kp = this.kp.step(dt), kr = this.kr.step(dt), ky = this.ky.step(dt);
    const sy = this.swayY, sx = this.swayX, jo = this.jolt.step(dt);
    // --- yürüme salınımı ---
    const sp = s.speed || 0;
    this.bobW += ((sp > 0.15 ? Math.min(1, sp / 1.5) : 0) - this.bobW) * (1 - Math.exp(-dt * 7));
    this.sprintW += ((s.sprint > 0.5 && !reloading ? 1 : 0) - this.sprintW) * (1 - Math.exp(-dt * 8));
    this.lowW += ((s.crawl > 0.3 ? 1 : 0) - this.lowW) * (1 - Math.exp(-dt * 6));
    this.bob += dt * (sp > 2.6 ? 11 : 5.2 + sp * 1.6) * (sp > 0.15 ? 1 : 0);
    const bw = this.bobW * (1 - aim * 0.85) * (reloading ? 0.4 : 1);
    const bx = Math.sin(this.bob) * 0.0065 * bw, by = -Math.abs(Math.cos(this.bob)) * 0.0085 * bw;
    const breath = Math.sin(this.t * 1.5) * 0.0016 * (1 - aim * 0.7);

    // --- holder birimken (kamera uzayında) poz kur ---
    this.holder.matrix.identity();
    this.restore(ease(aim));

    // silahın konum ve dönüşü
    const pos = P3(CFG.hip.pos), q = Q(...CFG.hip.rot);
    const blend = (P, w) => { if (w > 1e-3) { pos.lerp(P3(P.pos), w); q.slerp(Q(...P.rot), w); } };
    blend(CFG.sprint, this.sprintW * (1 - aim));
    blend(CFG.low, this.lowW);
    let rw = 0;
    if (reloading) rw = seg(u, 0, 0.12) * (1 - seg(u, s.empty ? 0.92 : 0.85, 1));
    blend(CFG.reload, rw);
    if (aim > 1e-3) {
      // nişan: dürbünün göz noktası kamera merkezine, eksen ileri
      const aq = new THREE.Quaternion();
      const eye = W.sightEye || V(0, 0.07, 0.25);
      const ap = eye.clone().multiplyScalar(-1);
      ap.z -= CFG.aimBack;
      ap.y -= CFG.aimDrop;
      pos.lerp(ap, ease(aim)); q.slerp(aq, ease(aim));
    }
    // salınım, nefes, atalet
    pos.x += bx + sy * 0.3;
    pos.y += by + breath + sx * 0.25;
    q.premultiply(Q(sx * 0.9, sy * 1.0, bx * 1.6 + sy * 0.8));
    // geri tepme: dipçik çevresinde namlu kalkar, tüfek omza vurur
    const butt = V(0, 0, W.buttOffset).applyQuaternion(q).add(pos);
    const kick = Q(kp * 0.095, ky * 0.03, kr * 0.065);
    pos.sub(butt).applyQuaternion(kick).add(butt);
    q.premultiply(kick);
    pos.z += kz * 0.045;
    pos.y += kz * 0.006;
    // şarjör takma / sürgü darbesi
    pos.y += jo * 0.05;
    q.premultiply(Q(jo * 0.12, 0, -jo * 0.1));
    this.placeWeapon(pos, q);
    rig.root.position.z += kz * 0.018; // omuz darbeyi emer
    this.scene.updateMatrixWorld(true);
    rig.animBolt(s.recoil || 0, !!s.boltLocked && !(u > 0.92));

    // --- eller ---
    const shR = wpos(B('RightArm')), shL = wpos(B('LeftArm'));
    const poleR = shR.clone().add(P3(CFG.poleR));
    const poleL = shL.clone().add(P3(CFG.poleL).lerp(P3(CFG.poleLAim), ease(aim)).lerp(P3(CFG.poleLReload), rw));
    const right = this.weaponPose(pose(), aim > 0.5 || s.onTrigger ? this.gR.tetik : this.gR.emniyet);
    this.applyHand('Right', right, poleR);
    const left = this.leftHand(u, !!s.empty, shL);
    this.applyHand('Left', left, poleL);
    if (rig.corrOn) rig.corr.apply();

    // tüfekteki ve eldeki şarjör
    if (W.mag) W.mag.visible = !this.magOut;
    if (this.handMag) {
      this.handMag.visible = this.magOut && this.magShow;
      if (this.handMag.visible) { this.handMag.matrix.copy(this.magM); this.handMag.matrixWorldNeedsUpdate = true; }
    }

    // --- kameraya taşı ---
    const vmFov = THREE.MathUtils.lerp(CFG.fovHip, CFG.fovAim, ease(aim));
    const k = tanHalf(camera.fov) / tanHalf(vmFov);
    camera.updateMatrixWorld(true);
    this.holder.matrix.compose(camera.position, camera.quaternion, V(DEPTH * k, DEPTH * k, DEPTH));
    this.holder.matrixWorldNeedsUpdate = true;
    this.holder.updateMatrixWorld(true);
  }

  /** Sol elin pozu; şarjör değiştirirken zaman çizelgesi. Olay anları sesle aynı (0.17, 0.53, 0.83, 0.92). */
  leftHand(u, empty, shL) {
    const W = this.W, grip = this.weaponPose(pose(), this.gL);
    this.magOut = false; this.magShow = true;
    const prev = this._u ?? -1;
    this._u = u;
    if (u < 0 || !W.mag || !this.gMag) return grip;
    const cross = (t) => prev >= 0 && prev < t && u >= t;
    if (cross(0.17)) this.jolt.kick(-0.35);
    if (cross(0.77)) this.jolt.kick(0.55);
    if (cross(0.83)) this.jolt.kick(0.4);
    if (empty && cross(0.92)) this.jolt.kick(-0.7);

    const o = W.obj;
    const seated = o.matrix.clone().multiply(W.magRel);
    const down = V(0, -1, 0).applyQuaternion(o.quaternion), fwd = V(0, 0, -1).applyQuaternion(o.quaternion);
    // şarjör yuvasından d metre çekilmiş hâli
    const slid = (d, f = 0) => new THREE.Matrix4().makeTranslation(down.x * d + fwd.x * f, down.y * d + fwd.y * f, down.z * d + fwd.z * f).multiply(seated);
    // ekran altı (sol alt): şarjörün kesesi
    const free = (p, rx, rz) => {
      const sp = V(), sq = new THREE.Quaternion(), ss = V();
      seated.decompose(sp, sq, ss);
      return new THREE.Matrix4().compose(p, sq.premultiply(Q(rx, 0, rz)), ss);
    };
    const pouch = free(V(-0.19, -0.27, -0.3), -0.35, 0.55);
    const mix = (a, b, t) => {
      const pa = V(), qa = new THREE.Quaternion(), sa = V(), pb = V(), qb = new THREE.Quaternion(), sb = V();
      a.decompose(pa, qa, sa); b.decompose(pb, qb, sb);
      return new THREE.Matrix4().compose(pa.lerp(pb, t), qa.slerp(qb, t), sa.lerp(sb, t));
    };
    const A = pose(), C = pose(), out = pose();

    if (u < 0.13) {
      // el kundaktan şarjöre: tüfeğin altından/solundan dolanarak
      const t = seg(u, 0.02, 0.13);
      blendPose(out, grip, this.magPose(A, seated), t);
      out.p.addScaledVector(down, Math.sin(Math.PI * t) * 0.055).x -= Math.sin(Math.PI * t) * 0.025;
      return out;
    }
    if (u < 0.83) {
      this.magOut = true;
      if (u < 0.17) this.magM = slid(0.008 * seg(u, 0.14, 0.17));                        // mandala bas
      else if (u < 0.25) this.magM = slid(0.008 + 0.115 * seg(u, 0.17, 0.25));           // aşağı çek
      else if (u < 0.37) this.magM = mix(slid(0.123), pouch, seg(u, 0.25, 0.37));        // keseye
      else if (u < 0.43) this.magM = pouch;
      else if (u < 0.68) this.magM = mix(pouch, slid(0.105, 0.012), seg(u, 0.43, 0.68)); // yeni şarjör yuvanın altına
      else if (u < 0.77) this.magM = slid(0.105 * (1 - seg(u, 0.69, 0.77)) + 0.004, 0.012 * (1 - seg(u, 0.68, 0.72))); // hizala, sür
      else this.magM = slid(0.004 + 0.022 * Math.sin(Math.PI * clamp01((u - 0.78) / 0.05)) * (u < 0.805 ? 1 : 0) - 0.004 * seg(u, 0.805, 0.82));
      // boş şarjör: eski şarjör bırakılır, el yenisini almaya iner
      if (empty && u >= 0.3 && u < 0.41) this.magShow = false;
      return this.magPose(out, this.magM);
    }
    // takıldıktan sonra
    this.magPose(A, seated);
    if (empty) {
      // mandal (şarjör yuvasının sol yanında): el yuvanın yanından yukarı kayıp avuç kenarıyla basar
      const bolt = blendPose(C, A, A, 0);
      const side = V(-1, 0, 0).applyQuaternion(o.quaternion);
      bolt.p.addScaledVector(down, -0.05).addScaledVector(side, 0.014).addScaledVector(fwd, 0.012);
      if (u < 0.915) {
        const t = seg(u, 0.83, 0.915);
        blendPose(out, A, bolt, t);
        out.p.x -= Math.sin(Math.PI * t) * 0.05;
        return out;
      }
      if (u < 0.935) return bolt;
      const t = seg(u, 0.935, 1);
      blendPose(out, bolt, grip, t);
      out.p.x -= Math.sin(Math.PI * t) * 0.035;
      return out;
    }
    const t = seg(u, 0.84, 0.99);
    blendPose(out, A, grip, t);
    out.p.addScaledVector(down, Math.sin(Math.PI * t) * 0.05).x -= Math.sin(Math.PI * t) * 0.03;
    return out;
  }

  /** Geliştirici tanılaması: ellerin tüfeğe girme ölçümü (silah uzayında) */
  diag() {
    const r = this.rig, g = (s) => { const d = penetration(r, s, this.W); return { icerde: d.icerde, enDerin_mm: d.enDerin_mm, degen: d.degenBolum + "/" + d.bolumSayisi, per: d.per }; };
    return { sag: g('Right'), sol: g('Left') };
  }

  /** Nişan görüntüsünün atışta sekmesi (ekran yüksekliğine oran) */
  lensKick() {
    return { y: -(this.kp?.x || 0) * 0.016 - (this.kz?.x || 0) * 0.006, x: (this.ky?.x || 0) * 0.006, s: 1 + Math.max(0, this.kz?.x || 0) * 0.025 };
  }

  /** Namlu ucu, kovan ağzı (dünya) — efektler ekranda görünen tüfekten çıksın */
  muzzle() {
    return this.W.obj.localToWorld(this.W.muzzle.clone());
  }

  ejectInfo() {
    const W = this.W, m = W.obj.matrixWorld;
    return { p: W.obj.localToWorld((W.eject || V(0.02, 0.02, 0)).clone()), r: V(1, 0, 0).transformDirection(m), f: V(0, 0, -1).transformDirection(m) };
  }

  dispose() {
    this.scene.remove(this.holder);
  }
}

// ------------------------------------------------------------------ kol geometrisi
/** Skinned mesh'in yalnız kol (arm=true) ya da kol dışı (arm=false) üçgenleri. Köşe verisi paylaşılır. */
export function armGeometry(mesh, rig, arm) {
  const key = arm ? 'fpKol' : 'fpGovde';
  const src = mesh.userData.fpSource || mesh.geometry;
  if (src.userData[key] !== undefined) return src.userData[key];
  const si = src.attributes.skinIndex, sw = src.attributes.skinWeight, idx = src.index;
  if (!si || !idx) return (src.userData[key] = null);
  const roots = [rig.B('LeftArm'), rig.B('RightArm')];
  const isArm = mesh.skeleton.bones.map((b) => { for (let p = b; p; p = p.parent) if (roots.includes(p)) return true; return false; });
  const n = src.attributes.position.count;
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) if (isArm[si.getComponent(i, k)]) w[i] += sw.getComponent(i, k);
  const out = [];
  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
    const inArm = (w[a] + w[b] + w[c]) / 3 > 0.5;
    if (inArm === arm) out.push(a, b, c);
  }
  if (!out.length) return (src.userData[key] = null);
  const g = new THREE.BufferGeometry();
  for (const name in src.attributes) g.setAttribute(name, src.attributes[name]);
  g.morphAttributes = src.morphAttributes;
  g.setIndex(out);
  g.boundingSphere = new THREE.Sphere(V(), 1e3);
  g.userData.fpParca = true;
  return (src.userData[key] = g);
}

const SHADOW_ONLY = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });

/**
 * Üçüncü şahıs askeri 1. şahısta: kolları ve tüfeği kameraya çizilmez (yerine FPView görünür); gölgeleri
 * yerde kalır. Kapatınca asker eski hâline döner.
 */
export function hideBodyArms(rig, on) {
  if (!rig?.root) return;
  if (!rig._fpShadow) {
    rig._fpShadow = [];
    const list = [];
    rig.root.traverse((o) => { if (o.isSkinnedMesh && /Kitel|Gloves/i.test(o.material?.name || '')) list.push(o); });
    for (const o of list) {
      const body = armGeometry(o, rig, false), arms = armGeometry(o, rig, true);
      if (!arms) continue;
      const s = new THREE.SkinnedMesh(arms, SHADOW_ONLY);
      s.bind(o.skeleton, o.bindMatrix);
      s.position.copy(o.position); s.quaternion.copy(o.quaternion); s.scale.copy(o.scale);
      s.castShadow = true; s.receiveShadow = false; s.frustumCulled = false; s.visible = false;
      s.userData.noAO = true;
      o.parent.add(s);
      rig._fpShadow.push({ mesh: o, full: o.geometry, body, shadow: s });
    }
  }
  for (const e of rig._fpShadow) {
    e.mesh.userData.fpSource = e.full;
    if (e.body) e.mesh.geometry = on ? e.body : e.full;
    else e.mesh.visible = !on;
    e.shadow.visible = on;
  }
  const W = rig.weapon;
  const parts = [W?.obj, rig.handMag].filter(Boolean);
  for (const p of parts) p.traverse((o) => {
    if (!o.isMesh) return;
    if (on) { if (!o.userData.fpMat) { o.userData.fpMat = o.material; o.userData.fpNoAO = o.userData.noAO; } o.material = SHADOW_ONLY; o.userData.noAO = true; }
    else if (o.userData.fpMat) { o.material = o.userData.fpMat; o.userData.noAO = o.userData.fpNoAO; delete o.userData.fpMat; }
  });
}
