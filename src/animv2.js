// Yeni nesil karakter animasyon çekirdeği (v2).
//
// Eski sistem (soldier.js, "v1") dört döngü klibini esnetip üstüne çok sayıda prosedürel katman
// ekliyordu; omurga kemikleri bir karede 8 ayrı sistem tarafından değiştiriliyor, gerçek hareket
// kaydı bu katmanların altında kayboluyordu. v2'de ana hareketi tamamen gerçek kayıtlar üretir:
//
//  - 8 yönlü harmanlama alanı (ileri, çaprazlar, yanlar, geri) × tempo (yürüyüş, koşu) ve ayrı
//    çömelik yürüyüş seti. Komşu iki yön ve iki tempo ağırlıklandırılır.
//  - Adım fazı senkronu: bütün hareket klipleri ortak normalize fazla oynatılır, her klibin sol ayak
//    basış anı (ph0) hizalanır; yön/tempo değişince bacaklar birbirine karışıp "çırpınmaz".
//  - Oynatma hızı gerçek hızdan: çevrim frekansı = hız / (harmanlanmış adım boyu). Ayak, kayıttaki
//    yere basma süresi boyunca yerde kalır; kaymayı gizlemek için IK esnetmesi gerekmez.
//  - Yerinde dönüş: gövde dönerken kayıtlı 90° dönüş adımları (kök dönüşü çıkarılmış) dönüş hızıyla
//    oynatılır.
//  - Durumlar arası geçiş: hedef ağırlıklar zamanla yumuşatılır ve toplam ağırlık 1'e normalize edilir
//    (iskelet hiçbir karede bağlama pozuna kaçmaz).
//
// Prosedürel katmanlar yalnızca oyunun gerektirdiği bilgiyi ekler (nişan eğimi, gövde burulması, köşe
// açma, geri tepme, tüfeği tutan eller) ve soldier.js'de kalır.
import * as THREE from 'three';

/** Mixamo yön anahtarları ve açıları (+ sol). Oyunun locoAng değeri de +90 = sol. */
export const DIRS = [['f', 0], ['fl', 45], ['l', 90], ['bl', 135], ['b', 180], ['br', -135], ['r', -90], ['fr', -45]];
const DIR_AT = ['f', 'fl', 'l', 'bl', 'b', 'br', 'r', 'fr']; // 0,45,...,315 sırasıyla

const smooth01 = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const wrapPi = (x) => Math.atan2(Math.sin(x), Math.cos(x));

/** Geliştirici seçimi: localStorage 'pp.animSys' = 'v1' eski sisteme döner (arayüz yok). */
export function animSystemWanted() {
  try { return localStorage.getItem('pp.animSys') === 'v1' ? 'v1' : 'v2'; } catch (e) { return 'v2'; }
}

export class LocomotionV2 {
  constructor(rig) {
    this.rig = rig;
    const A_ = rig.actions;
    this.ok = !!(A_.walk_f && A_.run_f && A_.cwalk_f && A_.Idle);
    if (!this.ok) return;
    this.meta = {};
    for (const [n, a] of Object.entries(A_)) {
      const c = a.getClip(), u = c.userData || {};
      this.meta[n] = { dur: c.duration, ph0: u.ph0 || 0, stride: u.stride || 0, speed: u.speed || 0 };
    }
    this.calibrateStrides();
    this.w = {};
    for (const n in A_) this.w[n] = n === 'Idle' ? 1 : 0;
    this.phase = 0;
    this.idleT = Math.random() * this.meta.Idle.dur;
    this.turnPh = 0;
    this.turnW = 0;
    this.aimW = 0;
    this.crouchW = 0;
    this.prevYaw = null;
    this.yawRate = 0;
    this.dbg = {};
  }

  /** Hedef ağırlıkları üret, yumuşat, normalize et ve klip zamanlarını ayarla. */
  update(dt) {
    const r = this.rig, s = r.state, A_ = r.actions, M = this.meta;
    const crouch = s.stance === 'diz';
    const legs = s.stance === 'ayakta' || crouch;
    const sp = legs ? s.locoSpeed || 0 : 0;
    const k = (rate) => (dt > 0 ? 1 - Math.exp(-dt * rate) : 1);
    // nişan ve çömelme ağırlıkları zamanla
    this.aimW += ((s.aim ? 1 : 0) - this.aimW) * k(8);
    this.crouchW += ((crouch ? 1 : 0) - this.crouchW) * k(7);
    // gövde dönüş hızı (yerinde dönüş için); grup yönü play.js'den gelir
    const gy = r.group.rotation.y;
    if (this.prevYaw != null && dt > 0) this.yawRate += (wrapPi(gy - this.prevYaw) / dt - this.yawRate) * k(14);
    this.prevYaw = gy;

    // 1) hareket ağırlığı (bekleme ↔ hareket)
    const mv = smooth01(sp / 0.45);
    // 2) yön harmanlaması: komşu iki yön
    let a = ((s.locoAng || 0) % 360 + 360) % 360;
    const i0 = Math.floor(a / 45) % 8, i1 = (i0 + 1) % 8, t = (a - i0 * 45) / 45;
    const dirW = { [DIR_AT[i0]]: 1 - t };
    dirW[DIR_AT[i1]] = (dirW[DIR_AT[i1]] || 0) + t;
    // 3) tempo: yürüyüş ↔ koşu (Mixamo yürüyüş 1,85, koşu 4,64 m/sn). Depar kayıtları 7 m/sn olduğu için
    //    oyunun 4,2 m/sn deparında ağır çekim görünür; koşu kaydı bu hıza uyar.
    //    Ara tempo (jog_, ör. ActorCore tüfek omuzda taktik ilerleme) bulunan yönlerde üç kademe:
    //    yürüyüş ≤1,9 → ara tempo 3,0'da tepe → koşu ≥4,2. Ara tempo kaydı olmayan yönler eski iki kademede.
    const gRun = crouch ? 0 : smooth01((sp - 1.9) / (4.2 - 1.9));
    const gJog = crouch ? 0 : sp <= 3.0 ? smooth01((sp - 1.9) / (3.0 - 1.9)) : 1 - smooth01((sp - 3.0) / (4.2 - 3.0));
    const gRun3 = crouch ? 0 : smooth01((sp - 3.0) / (4.2 - 3.0));
    const sets = crouch ? [['cwalk_', 1]] : [['walk_', 1 - gRun], ['run_', gRun]];
    // harmanlanmış adım boyu → çevrim frekansı (ayak kaymasın)
    let stride = 0, sw = 0;
    const tgt = {};
    for (const [pre, gw0] of sets) for (const [d, dw] of Object.entries(dirW)) {
      let gw = gw0;
      if (!crouch && A_['jog_' + d]) {
        gw = pre === 'walk_' ? 1 - gRun3 - gJog : gRun3;
        const wj = pre === 'walk_' ? gJog * dw : 0; // ara tempo bir kez eklenir
        if (wj > 0) { const nj = 'jog_' + d; stride += wj * M[nj].stride * (M[nj].k || 1); sw += wj; tgt[nj] = (tgt[nj] || 0) + wj * mv; }
        gw = Math.max(0, gw);
      }
      const n = pre + d, w = gw * dw;
      if (!A_[n] || w <= 0) continue;
      // adım uzatma (k): yavaş kayıtlar oyun hızında koşuşturmasın, adım uzar (ayak IK ile, soldier.js)
      stride += w * (crouch ? M[n].stride : M[n].strideW || M[n].stride * (M[n].k || 1)); sw += w;
      tgt[n] = (tgt[n] || 0) + w * mv;
    }
    stride = sw > 0 ? stride / sw : 1.8;
    const cyc = sp / Math.max(0.3, stride); // çevrim/sn (bir çevrim = iki adım)
    // durma anında çok yavaşlayan adımları önlemek için alt sınır (yalnızca harekette)
    const cycEff = mv > 0.01 ? Math.max(cyc, 0.35 * mv) : 0;
    this.phase = (this.phase + cycEff * dt) % 1;

    // 4) bekleme ve yerinde dönüş
    const still = 1 - mv;
    const turning = legs ? smooth01((Math.abs(this.yawRate) - 0.5) / 1.2) * still : 0;
    this.turnW += (turning - this.turnW) * k(10);
    const idleBase = crouch ? (this.aimW > 0.5 ? 'cidle_aim' : 'cidle') : this.aimW > 0.5 ? 'idle_aim' : 'Idle';
    const idleAlt = crouch ? (this.aimW > 0.5 ? 'cidle' : 'cidle_aim') : this.aimW > 0.5 ? 'Idle' : 'idle_aim';
    const aimBlend = Math.abs(this.aimW - 0.5) * 2; // 0 ortada, 1 uçlarda
    const idleW = still * (1 - this.turnW);
    if (A_[idleBase]) tgt[idleBase] = (tgt[idleBase] || 0) + idleW * (0.5 + 0.5 * aimBlend);
    if (A_[idleAlt]) tgt[idleAlt] = (tgt[idleAlt] || 0) + idleW * (0.5 - 0.5 * aimBlend);
    // uzun süre kıpırdamadan ve nişan almadan ayakta beklerken rahat devriye duruşuna geçiş (varsa)
    this.stillT = still > 0.98 && !crouch && this.aimW < 0.1 && this.turnW < 0.05 ? (this.stillT || 0) + dt : 0;
    if (A_.idle_relax && tgt.Idle) {
      this.relaxW = (this.relaxW || 0) + ((this.stillT > 6 ? 1 : 0) - (this.relaxW || 0)) * k(this.stillT > 6 ? 0.8 : 6);
      tgt.idle_relax = tgt.Idle * this.relaxW;
      tgt.Idle *= 1 - this.relaxW;
    }
    if (this.turnW > 1e-3) {
      const tn = (crouch ? 'cturn_' : 'turn_') + (this.yawRate > 0 ? 'l' : 'r');
      if (A_[tn]) {
        tgt[tn] = (tgt[tn] || 0) + still * this.turnW;
        // 90° dönüş = bir klip; faz gövdenin gerçek dönüşüyle ilerler (ayaklar kayıttaki gibi basar)
        this.turnPh = (this.turnPh + (Math.abs(this.yawRate) * dt) / (Math.PI / 2)) % 1;
      }
    }

    // 5) yumuşatma + normalize (geçiş süresi ~0,2 sn; durum değişiminde poz sıçramaz)
    let sum = 0;
    for (const n in A_) {
      const want = tgt[n] || 0;
      this.w[n] += (want - this.w[n]) * k(want > this.w[n] ? 9 : 7);
      if (this.w[n] < 1e-4) this.w[n] = 0;
      sum += this.w[n];
    }
    if (sum < 1e-4) { this.w.Idle = 1; sum = 1; }
    this.idleT += dt;
    for (const [n, act] of Object.entries(A_)) {
      const w = this.w[n] / sum;
      act.setEffectiveWeight(w);
      if (w <= 0) continue;
      const m = M[n];
      if (n.startsWith('turn_') || n.startsWith('cturn_')) act.time = this.turnPh * m.dur;
      else if (m.speed > 0.05) act.time = ((this.phase + m.ph0) % 1) * m.dur;
      else act.time = this.idleT % m.dur;
    }
    r.mixer.update(0);
    this.dbg = { hiz: +sp.toFixed(2), yon: Math.round(s.locoAng || 0), faz: +this.phase.toFixed(2), cevrim: +cycEff.toFixed(2), donus: +this.turnW.toFixed(2), nisan: +this.aimW.toFixed(2) };
  }

  /**
   * Adım boyu kalibrasyonu (ayak kaymasını önler). Kayıtlardaki adım boyu kaynak oyuncunun ölçüsünde ve
   * kök ilerlemesinden hesaplanır; askere aktarılınca bacak boyu ve diz/kalça açıları farklı olduğundan
   * basan ayağın kalçaya göre geri süpürme hızı kaynaktakiyle aynı değildir (ölçüm: yürüyüşte basan ayak
   * 0,35 m/sn öne kayıyordu). Burada her hareket klibi askerin kendi iskeletinde örneklenir, yere basan
   * ayağın ilerleme yönündeki ortalama geri hızı ölçülür ve adım boyu = bu hız × klip süresi olarak alınır.
   * Böylece oynatma hızı = oyun hızı / adım boyu olduğunda basan ayak yerde sabit kalır.
   */
  calibrateStrides() {
    const r = this.rig, A_ = r.actions, root = r.root, g = r.group;
    const LF = r.B('LeftFoot'), RF = r.B('RightFoot');
    if (!LF || !RF) return;
    const saved = {};
    for (const [n, a] of Object.entries(A_)) saved[n] = { w: a.getEffectiveWeight(), t: a.time };
    const prevPos = root.position.clone(), prevRot = root.rotation.clone();
    const F0 = new THREE.Vector3(0, 0, -1); // askerin baktığı yön (yerel)
    const gInv = new THREE.Matrix4();
    const V = () => new THREE.Vector3();
    this.calib = {};
    for (const [n, m] of Object.entries(this.meta)) {
      if (!(m.speed > 0.05) || n.startsWith('turn_') || n.startsWith('cturn_')) continue;
      const angD0 = A_[n].getClip().userData?.ang || 0;
      const ang = (angD0 * Math.PI) / 180;
      // klibin ilerleme yönü (askerin yerel uzayında; ileri -Z, +90 = sol)
      const dir = new THREE.Vector3(-Math.sin(ang), 0, -Math.cos(ang));
      for (const [k, a] of Object.entries(A_)) a.setEffectiveWeight(k === n ? 1 : 0);
      const S = 48, pts = [], jts = [];
      let hy = 0, cy = 0, ny = 0;
      for (let i = 0; i <= S; i++) {
        A_[n].time = (i / S) * m.dur;
        r.mixer.update(0);
        root.position.set(0, 0, 0); root.rotation.set(0, 0, 0);
        g.updateMatrixWorld(true);
        gInv.copy(g.matrixWorld).invert();
        pts.push([V().setFromMatrixPosition(LF.matrixWorld).applyMatrix4(gInv), V().setFromMatrixPosition(RF.matrixWorld).applyMatrix4(gInv)]);
        jts.push([V().setFromMatrixPosition(r.B('LeftUpLeg').matrixWorld).applyMatrix4(gInv), V().setFromMatrixPosition(r.B('RightUpLeg').matrixWorld).applyMatrix4(gInv), V().setFromMatrixPosition(r.B('Hips').matrixWorld).applyMatrix4(gInv)]);
        // kalça (uyluk hattı) ve göğüs (omuz hattı) yönü: ilerleme yönüne göre açı, + = sola
        const P = (b) => V().setFromMatrixPosition(r.B(b).matrixWorld).applyMatrix4(gInv);
        const fwdOf = (a, b) => { const l = P(b).sub(P(a)); l.y = 0; return new THREE.Vector3(0, 1, 0).cross(l).normalize(); };
        // açı askerin BAKTIĞI yöne (ileri, -Z) göre: ilerleme yönüne göre ölçülünce geri/yana kliplerde
        // gövde hareket yönüne çevriliyor, geri yürürken yüz arkaya dönüyordu
        const ang = (v) => Math.atan2(F0.clone().cross(v).y, F0.dot(v));
        hy += ang(fwdOf('LeftUpLeg', 'RightUpLeg')); cy += ang(fwdOf('LeftArm', 'RightArm')); ny++;
      }
      let sum = 0, cnt = 0;
      for (const side of [0, 1]) {
        const mn = Math.min(...pts.map((p) => p[side].y));
        for (let i = 1; i <= S; i++) {
          const a = pts[i - 1][side], b = pts[i][side];
          if (a.y > mn + 0.017 || b.y > mn + 0.017) continue; // yalnızca tam basış (topuk/parmak yuvarlanması hariç)
          // basan ayak geriye (ilerlemenin tersine) gider; hız kalçaya göre, klip süresi ölçeğinde
          sum += -b.clone().sub(a).dot(dir) / (m.dur / S); cnt++;
        }
      }
      const vFoot = cnt >= 4 ? sum / cnt : 0;
      if (vFoot > 0.2 && vFoot < 3 * m.speed + 2) {
        this.calib[n] = { kaynakAdim: +m.stride.toFixed(3), askerAdim: +(vFoot * m.dur).toFixed(3) };
        m.stride = vFoot * m.dur;
      }
      // yön düzeltme verisi (soldier.js lowerBodyWarp): kaydın kalça/göğüs yan duruşu
      m.hipYaw = ny ? hy / ny : 0; m.chestYaw = ny ? cy / ny : 0;
      // geri yönlü kliplerde oyun içi gövde/bacak düzeltmesi yok (göğüs içe aktarmada karelenir); bacak IK'sı
      // geri adımlarda salınımı bozuyordu
      // yan yürüyüşte de (|açı| 60–120°): kayıtta gövde 50° yan duruşta; kalça öne çevrilince yana adımlar
      // kalçaya göre çaprazlanıyor, bacaklar iç içe geçiyordu (sola yürüyüş). Göğüs içe aktarmada düz kalır.
      if (Math.abs(angD0) > 120) { m.hipYaw = 0; m.chestYaw = 0; }
      // yanda yalnızca kalça ve bacaklar kayıttaki gibi; göğsün kalan dönüklüğü omurgada düzeltilir (bacak IK yok)
      else if (Math.abs(angD0) >= 60) m.hipYaw = 0;
      // adım uzatma: oyunun yürüyüş hızında (1,5 m/sn) doğal tempo ~1 çevrim/sn (saniyede ~2 adım).
      // Adımı 1,45 m'den kısa yürüyüş kayıtları (ActorCore temkinli yürüyüş 1,08 m) en çok %30 uzatılır (daha fazlasında bacak uçta yetişemiyor, ayak kayıyordu).
      m.k = n.startsWith('walk_') || n === 'Walk' ? Math.min(1.3, Math.max(1, 1.45 / m.stride)) : 1;
      if (this.calib[n]) Object.assign(this.calib[n], { kalcaYon: +((m.hipYaw * 180) / Math.PI).toFixed(1), gogusYon: +((m.chestYaw * 180) / Math.PI).toFixed(1), adimUzatma: +m.k.toFixed(2) });
    }
    // Uzatılmış adımın gerçek boyu: oyundaki düzeltme fonksiyonunun (rig.lowerBodyWarp) kendisi çalıştırılarak
    // ölçülür. Tahmini "adım × k" ve elle kurulan model, IK'nın ayak yüksekliğini değiştirmesi yüzünden
    // basış aralığını kaçırıyor, ayak ~0,15 m/sn kayıyordu.
    const st0 = { stance: r.state.stance, ang: r.state.locoAng, w: this.w };
    r.state.stance = 'ayakta';
    const sample = (n, m, warp) => {
      const pts = [], S = 60;
      for (let i = 0; i <= S; i++) {
        A_[n].time = (i / S) * m.dur;
        r.mixer.update(0);
        root.position.set(0, 0, 0); root.rotation.set(0, 0, 0);
        g.updateMatrixWorld(true);
        if (warp) { r._warpCache = null; r.lowerBodyWarp(this.warpParams()); g.updateMatrixWorld(true); } // v2 henüz rig'e bağlı değil
        gInv.copy(g.matrixWorld).invert();
        pts.push([V().setFromMatrixPosition(LF.matrixWorld).applyMatrix4(gInv), V().setFromMatrixPosition(RF.matrixWorld).applyMatrix4(gInv), V().setFromMatrixPosition(r.B('Hips').matrixWorld).applyMatrix4(gInv)]);
      }
      return pts;
    };
    for (const [n, m] of Object.entries(this.meta)) {
      if (!this.calib[n] || !r.lowerBodyWarp || !(m.k > 1.001 || Math.abs(m.hipYaw || 0) > 0.02)) continue;
      const angD = A_[n].getClip().userData?.ang || 0, ang = (angD * Math.PI) / 180;
      const dir = new THREE.Vector3(-Math.sin(ang), 0, -Math.cos(ang));
      r.state.locoAng = angD;
      this.w = {}; for (const k in A_) this.w[k] = k === n ? 1 : 0;
      for (const [k, a] of Object.entries(A_)) a.setEffectiveWeight(k === n ? 1 : 0);
      m.wsL = 1; m.wsR = 1;
      // 1) Bacak çaprazlanması: düzeltme sonrası ayaklar birbirinin içinden geçiyorsa (sağ ayak solun
      //    soluna geçiyor) bu klipte gövde düzeltmesi kapatılır. Sola yan yürüyüşte bacaklar iç içe giriyordu.
      const raw = sample(n, m, false), wp = sample(n, m, true);
      const gap = (P) => Math.min(...P.map((q) => q[1].x - q[0].x));
      const g0 = gap(raw), g1 = gap(wp);
      this.calib[n].ayakAraligiMin = { ham: +g0.toFixed(3), duzeltilmis: +g1.toFixed(3) };
      if (g1 < 0.02 && g1 < g0 - 0.03) {
        m.hipYaw = 0; m.chestYaw = 0; this.calib[n].duzeltmeKapali = 'bacaklar çaprazlanıyordu';
        if (!(m.k > 1.001)) continue;
      }
      // 2) Ayak genişliği (yalnızca ileri yönlü klipler): her ayağın kalça merkezine yanal uzaklığı ayrı
      //    ölçülür ve ~8,5 cm'ye çekilir. İleri yürüyüşte ayaklar arası en dar mesafe 30 cm ölçülmüştü
      //    (geniş, sağ ayak dışarıdan basıyor).
      if (Math.abs(angD) <= 45 && (n.startsWith('walk_') || n === 'Walk')) { // koşuya dokunulmaz
        const P = this.calib[n].duzeltmeKapali ? raw : wp;
        const offL = P.reduce((s, q) => s + q[0].x, 0) / P.length, offR = P.reduce((s, q) => s + q[1].x, 0) / P.length; // gövde eksenine (x=0) göre
        const HW = 0.085;
        m.wsL = Math.abs(offL) > HW ? Math.max(0.45, HW / Math.abs(offL)) : 1;
        m.wsR = Math.abs(offR) > HW ? Math.max(0.45, HW / Math.abs(offR)) : 1;
        Object.assign(this.calib[n], { ayakYanUzaklik: { sol: +offL.toFixed(3), sag: +offR.toFixed(3) }, genislikOlcek: { sol: +m.wsL.toFixed(2), sag: +m.wsR.toFixed(2) } });
      }
      // 3) Uzatılmış adımın gerçek boyu: oyundaki düzeltme fonksiyonunun kendisiyle ölçülür (tahmini
      //    "adım × k" IK'nın ayak yüksekliği değişimi yüzünden basış aralığını kaçırıyor, ayak kayıyordu).
      if (m.k > 1.001) {
        const P = sample(n, m, true), S = P.length - 1;
        let s2 = 0, c2 = 0;
        for (const side of [0, 1]) {
          const mn = Math.min(...P.map((q) => q[side].y));
          for (let i = 1; i <= S; i++) {
            if (P[i - 1][side].y > mn + 0.017 || P[i][side].y > mn + 0.017) continue;
            s2 += -P[i][side].clone().sub(P[i - 1][side]).dot(dir) / (m.dur / S); c2++;
          }
        }
        if (c2 >= 4) { m.strideW = (s2 / c2) * m.dur; this.calib[n].uzatilmisAdim = +m.strideW.toFixed(3); }
      }
    }
    r.state.stance = st0.stance; r.state.locoAng = st0.ang; this.w = st0.w;
    for (const [k, a] of Object.entries(A_)) { a.setEffectiveWeight(saved[k].w); a.time = saved[k].t; }
    root.position.copy(prevPos); root.rotation.copy(prevRot);
    r.mixer.update(0);
  }

  /**
   * Ayakta hareket için harmanlanmış yön düzeltme verisi: kalça ve göğüs açısı (ilerleme yönüne göre)
   * ve adım uzatma katsayısı, oynayan kliplerin ağırlıklarıyla. Çömelikte ve beklemede uygulanmaz.
   */
  warpParams() {
    const r = this.rig, s = r.state;
    if (s.stance !== 'ayakta') return null;
    let sum = 0, mw = 0, hy = 0, cy = 0, k = 0, wl = 0, wr = 0;
    for (const n in this.w) sum += this.w[n];
    if (sum <= 0) return null;
    for (const [n, w0] of Object.entries(this.w)) {
      const m = this.meta[n], w = w0 / sum;
      if (!(w > 0) || !(m.speed > 0.05) || n.startsWith('cwalk_') || n.startsWith('turn_') || n.startsWith('cturn_')) continue;
      mw += w; hy += w * (m.hipYaw || 0); cy += w * (m.chestYaw || 0); k += w * (m.k || 1); wl += w * (m.wsL || 1); wr += w * (m.wsR || 1);
    }
    if (mw < 0.01) return null;
    const ang = (((s.locoAng || 0) % 360) * Math.PI) / 180;
    // güvenlik: gövde hiçbir koşulda 45°'den fazla döndürülmez
    const lim = Math.PI / 4, cl = (x) => Math.max(-lim, Math.min(lim, x));
    const fade = (x) => 1 + (x / mw - 1) * mw;
    return { mw, hip: cl(hy), chest: cl(cy), k: fade(k), wsL: fade(wl), wsR: fade(wr), ang };
  }

  /** En ağır 6 klip (teşhis için) */
  top() {
    return Object.entries(this.w).filter(([, w]) => w > 0.01).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n, w]) => `${n}:${w.toFixed(2)}`);
  }
}

/**
 * Character Creator (Reallusion) yardımcı kemik sürücüsü.
 * Model ağırlıkları ana kemiklerin yanında burulma (UpperarmTwist, ForearmTwist, ThighTwist, CalfTwist,
 * NeckTwist) ve hacim koruma (ElbowShare, KneeShare, ToeBaseShare) kemiklerine dağıtılmış. Bu kemikler
 * Character Creator/Unreal'da kısıtlarla sürülür; bizde hiç sürülmüyordu: bileğin burulması bilekte
 * toplanıyor (büzülme), üst kol burulması omuzda kesiliyor, diz ve dirsek bükülünce hacim çöküyordu.
 * Her karede animasyondan sonra:
 *  - üst kol / uyluk: kendi burulmasının bir kısmı omuz/kalça tarafında geri alınır
 *  - ön kol / baldır: el / ayak burulmasının bir kısmı ön kolun / baldırın boyunca dağıtılır
 *  - dirsek / diz / ayak parmağı hacim kemikleri: eklem bükülmesinin yarısında durur
 */
export class CorrectiveBones {
  constructor(B) {
    this.B = B;
    this.items = [];
    const bind = (b) => b.quaternion.clone();
    const axisTo = (b, c) => c.position.clone().normalize(); // kemiğin yerel uzayında çocuğa yön
    const cc = (name) => B(name); // CC_Base_* adları kemik haritasında aynen durur
    for (const S of ['L', 'R']) {
      const side = S === 'L' ? 'Left' : 'Right';
      const arm = B(side + 'Arm'), fore = B(side + 'ForeArm'), hand = B(side + 'Hand'), mid = B(side + 'HandMiddle1');
      const up = B(side + 'UpLeg'), leg = B(side + 'Leg'), foot = B(side + 'Foot'), toe = B(side + 'ToeBase');
      const u1 = cc(`CC_Base_${S}_UpperarmTwist01`), u2 = cc(`CC_Base_${S}_UpperarmTwist02`);
      const f1 = cc(`CC_Base_${S}_ForearmTwist01`), f2 = cc(`CC_Base_${S}_ForearmTwist02`);
      const t1 = cc(`CC_Base_${S}_ThighTwist01`), t2 = cc(`CC_Base_${S}_ThighTwist02`);
      const c1 = cc(`CC_Base_${S}_CalfTwist01`), c2 = cc(`CC_Base_${S}_CalfTwist02`);
      const eS = cc(`CC_Base_${S}_ElbowShareBone`), kS = cc(`CC_Base_${S}_KneeShareBone`), tS = cc(`CC_Base_${S}_ToeBaseShareBone`);
      // kendi burulmasını omuz tarafında geri alan zincir: toplam -0,5 (kök) ve -0,2 (orta)
      if (arm && fore && u1 && u2) this.items.push({ type: 'selfTwist', src: arm, axis: axisTo(arm, fore), srcBind: bind(arm), b1: u1, b1Bind: bind(u1), b2: u2, b2Bind: bind(u2), b12: bind(u1).multiply(bind(u2)), k1: -0.5, k2: 0.3 });
      if (up && leg && t1 && t2) this.items.push({ type: 'selfTwist', src: up, axis: axisTo(up, leg), srcBind: bind(up), b1: t1, b1Bind: bind(t1), b2: t2, b2Bind: bind(t2), b12: bind(t1).multiply(bind(t2)), k1: -0.45, k2: 0.25 });
      // uç burulmasını boyunca dağıtan zincir: kök %25, orta %60
      if (fore && hand && mid && f1 && f2) this.items.push({ type: 'childTwist', src: hand, axis: axisTo(hand, mid), srcBind: bind(hand), parentAxis: axisTo(fore, hand), b1: f1, b1Bind: bind(f1), b2: f2, b2Bind: bind(f2), b12: bind(f1).multiply(bind(f2)), k1: 0.25, k2: 0.35 });
      if (leg && foot && toe && c1 && c2) this.items.push({ type: 'childTwist', src: foot, axis: axisTo(foot, toe), srcBind: bind(foot), parentAxis: axisTo(leg, foot), b1: c1, b1Bind: bind(c1), b2: c2, b2Bind: bind(c2), b12: bind(c1).multiply(bind(c2)), k1: 0.15, k2: 0.2 });
      // hacim kemikleri: eklem bükülmesinin yarısı
      if (fore && eS) this.items.push({ type: 'share', src: fore, srcBind: bind(fore), b: eS, bBind: bind(eS), k: 0.5 });
      if (leg && kS) this.items.push({ type: 'share', src: leg, srcBind: bind(leg), b: kS, bBind: bind(kS), k: 0.5 });
      if (toe && tS) this.items.push({ type: 'shareSibling', src: toe, srcBind: bind(toe), b: tS, bBind: bind(tS), k: 0.5 });
    }
    const neck = B('Neck'), head = B('Head'), n2 = cc('CC_Base_NeckTwist02');
    if (neck && head && n2) this.items.push({ type: 'childTwist1', src: head, axis: V3(0, 1, 0), srcBind: bind(head), b1: n2, b1Bind: bind(n2), k1: 0.5 });
    this.count = this.items.length;
    this._q = new THREE.Quaternion(); this._q2 = new THREE.Quaternion(); this._v = new THREE.Vector3();
  }

  /** q'nun ax (birim) ekseni etrafındaki burulma açısı (işaretli, radyan) */
  static twistAngle(q, ax) {
    const d = q.x * ax.x + q.y * ax.y + q.z * ax.z;
    return wrapPi(2 * Math.atan2(d, q.w));
  }

  apply() {
    const q = this._q, inv = this._q2;
    const rel = (b, bindQ) => inv.copy(bindQ).invert().multiply(b.quaternion); // bağlama pozuna göre fark
    const rotIn = (bBind, axisParent, ang) => {
      // ebeveyn uzayındaki ekseni kemiğin bağlama uzayına çevirip o eksen etrafında döndür
      const ax = this._v.copy(axisParent).applyQuaternion(q.copy(bBind).invert()).normalize();
      return new THREE.Quaternion().setFromAxisAngle(ax, ang);
    };
    for (const it of this.items) {
      if (it.type === 'selfTwist') {
        const th = CorrectiveBones.twistAngle(rel(it.src, it.srcBind), it.axis);
        it.b1.quaternion.copy(it.b1Bind).multiply(rotIn(it.b1Bind, it.axis, it.k1 * th));
        it.b2.quaternion.copy(it.b2Bind).multiply(rotIn(it.b12, it.axis, it.k2 * th)); // eksen ebeveyn zinciri üzerinden
      } else if (it.type === 'childTwist') {
        const th = CorrectiveBones.twistAngle(rel(it.src, it.srcBind), it.axis);
        it.b1.quaternion.copy(it.b1Bind).multiply(rotIn(it.b1Bind, it.parentAxis, it.k1 * th));
        it.b2.quaternion.copy(it.b2Bind).multiply(rotIn(it.b12, it.parentAxis, it.k2 * th));
      } else if (it.type === 'childTwist1') {
        const th = CorrectiveBones.twistAngle(rel(it.src, it.srcBind), it.axis);
        it.b1.quaternion.copy(it.b1Bind).multiply(rotIn(it.b1Bind, it.axis, it.k1 * th));
      } else if (it.type === 'share') {
        // hacim kemiği eklem kemiğinin çocuğu: bükülmenin yarısını geri al → eklem açısının ortasında durur
        const r = rel(it.src, it.srcBind).clone();
        const half = new THREE.Quaternion().slerp(r.invert(), it.k);
        it.b.quaternion.copy(half).multiply(it.bBind);
      } else if (it.type === 'shareSibling') {
        // kardeş kemik (ayak parmağı): parmak tabanının dönüşünün yarısı kadar döner
        const d = q.copy(it.src.quaternion).multiply(inv.copy(it.srcBind).invert());
        const half = new THREE.Quaternion().slerp(d, it.k);
        it.b.quaternion.copy(half).multiply(it.bBind);
      }
    }
  }
}

function V3(x, y, z) { return new THREE.Vector3(x, y, z); }
