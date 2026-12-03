// Soft, alive body for a Meshy character (whose rig has only the main bones):
//  - adds small extra bones for belly, both ears and the scarf tail, and moves nearby skin onto them
//  - those bones lag behind and bounce back (springs), so the belly and ears jiggle and the scarf swings
//  - breathing (belly in/out), and the head can turn toward a point (look at the camera or another character)
// Call addBody(gltf.scene) once after loading, before animations; then body.update(dt) after mixer.update(dt).
import * as THREE from 'three';

const V = () => new THREE.Vector3();

export function addBody(root, opt = {}) {
  let mesh = null; const B = {};
  root.traverse(o => { if (o.isSkinnedMesh && !mesh) mesh = o; if (o.isBone) B[o.name.toLowerCase()] = o; });
  if (!mesh || !B.head || !B.hips) return { update() {}, ok: false };
  root.updateMatrixWorld(true);
  const g = mesh.geometry, n = g.attributes.position.count;
  const P = []; for (let i = 0; i < n; i++) P.push(mesh.getVertexPosition(i, V()).applyMatrix4(mesh.matrixWorld));
  const wp = b => b.getWorldPosition(V());
  const hip = wp(B.hips), head = wp(B.head), sp = wp(B.spine01 || B.spine), neck = wp(B.neck || B.head);
  const H = head.y - hip.y;                                   // a body-size unit
  // colours (to find the scarf): sample the skin texture at each vertex
  const img = mesh.material.map?.image; let col = null;
  if (img) {
    const S = 256, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0, S, S); const px = x.getImageData(0, 0, S, S).data, uv = g.attributes.uv;
    col = i => { const k = (Math.min(S - 1, Math.floor(uv.getY(i) * S)) * S + Math.min(S - 1, Math.floor(uv.getX(i) * S))) * 4; return [px[k], px[k + 1], px[k + 2]]; };
  }
  const blue0 = i => { if (!col) return false; const [r, gg, b] = col(i); return b > 150 && b > r + 50 && gg > r; };
  // scarf = blue skin connected (through blue neighbours) to the blue ring round the neck; stray blue texels
  // elsewhere (the belly button picked up scarf colour) would otherwise swing with the scarf and tear open
  let blue = blue0, nb = null, nearScarf = blue0;
  if (col && g.index) {
    const idx = g.index; nb = Array.from({ length: n }, () => []);
    for (let t = 0; t < idx.count; t += 3) { const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2); nb[a].push(b, c); nb[b].push(a, c); nb[c].push(a, b); }
    // vertices sharing a position (UV seams) are separate in the index: link them too
    const key = p => `${Math.round(p.x * 2e4)},${Math.round(p.y * 2e4)},${Math.round(p.z * 2e4)}`, same = new Map();
    for (let i = 0; i < n; i++) { const k = key(P[i]); if (same.has(k)) { const j = same.get(k); nb[i].push(j); nb[j].push(i); } else same.set(k, i); }
    const isB = new Uint8Array(n); for (let i = 0; i < n; i++) isB[i] = blue0(i) ? 1 : 0;
    const ok = new Uint8Array(n), q = [];
    for (let i = 0; i < n; i++) if (isB[i] && P[i].y > neck.y - H * 0.3 && P[i].y < head.y) { ok[i] = 1; q.push(i); }
    while (q.length) { const i = q.pop(); for (const j of nb[i]) if (isB[j] && !ok[j]) { ok[j] = 1; q.push(j); } }
    let stray = 0; for (let i = 0; i < n; i++) if (isB[i] && !ok[i]) stray++;
    // the scarf plus two rings of neighbours: edge texels there are shaded, not blue, but still scarf
    const near = ok.slice(); for (let r = 0; r < 2; r++) { const cur = near.slice(); for (let i = 0; i < n; i++) if (cur[i]) for (const j of nb[i]) near[j] = 1; }
    nearScarf = i => near[i] === 1;
    blue = i => ok[i] === 1; if (opt.debug) console.log('body3d: stray blue vertices ignored', stray);
  }

  // --- find the regions -------------------------------------------------------------------
  const regions = [];
  // belly: the front of the tummy, between hips and chest
  {
    let c = V(), k = 0; for (let i = 0; i < n; i++) { const p = P[i]; if (p.y > hip.y && p.y < sp.y + H * 0.25 && p.z > sp.z) { const w = p.z - sp.z; c.addScaledVector(p, w); k += w; } }
    c.divideScalar(k || 1);
    regions.push({ name: 'belly', parent: B.spine01 || B.spine || B.hips, anchor: c.clone().setZ(sp.z), radius: H * 0.75,
      weight: (p, i) => nearScarf(i) ? 0 : Math.max(0, 1 - p.distanceTo(c) / (H * 0.75)) ** 1.5 * Math.max(0, Math.min(1, (p.z - sp.z) / (H * 0.25))),
      stiff: 120, damp: 10, gain: 0.7, max: H * 0.035 });
  }
  // pigtails (opt.tails): the hair sticking out furthest sideways between neck and head swings from its tie
  if (opt.tails) for (const side of [-1, 1]) {
    let tip = null; for (let i = 0; i < n; i++) { const p = P[i]; if (p.y > neck.y - H * 0.1 && p.y < head.y + H * 0.4 && p.z < head.z + H * 0.3 && (!tip || (p.x - tip.x) * side > 0)) tip = p; }
    if (!tip || Math.abs(tip.x - head.x) < H * 0.3) continue;
    const tie = tip.clone().lerp(new THREE.Vector3(head.x, tip.y + H * 0.08, head.z), 0.42), dir = tip.clone().sub(tie), len = dir.length(); dir.normalize();
    regions.push({ name: side < 0 ? 'earR' : 'earL', parent: B.head, anchor: tie, radius: len, swing: true, len, dir,
      weight: p => { const d = V().subVectors(p, tie), s = d.dot(dir); if (s < 0) return 0; const off = d.addScaledVector(dir, -s).length();
        return off > len * 0.75 || s > len * 1.4 ? 0 : Math.min(1, s / len) ** 1.3; },
      stiff: 55, damp: 5, gain: 1, max: len * 0.35 });
  }
  // ears: the highest points of the head on each side
  if (!opt.tails) for (const side of [-1, 1]) {
    let top = null; for (let i = 0; i < n; i++) { const p = P[i]; if ((p.x - head.x) * side > H * 0.12 && p.y > head.y && (!top || p.y > top.y)) top = p; }
    if (!top) continue; const r = H * 0.22, base = top.clone().lerp(head, 0.35);
    regions.push({ name: side < 0 ? 'earR' : 'earL', parent: B.head, anchor: base, radius: r,
      weight: p => p.y < top.y - r ? 0 : Math.max(0, 1 - p.distanceTo(top) / r) ** 1.2, stiff: 170, damp: 9, gain: 0.9, max: H * 0.025 });
  }
  // scarf tail: blue skin below the neck ring, hanging in front
  if (col && opt.scarf !== false && opt.scarf !== 0) {   // off for characters without a blue scarf (a blue t-shirt would swing)
    let tail = []; for (let i = 0; i < n; i++) if (blue(i) && P[i].y < neck.y - H * 0.28 && P[i].z > sp.z) tail.push(P[i]);
    // drop stray blue points elsewhere (texture bleed near the feet etc.): keep the ones near the median
    if (tail.length > 20) {
      const med = k => tail.map(p => p[k]).sort((a, b) => a - b)[tail.length >> 1], m = new THREE.Vector3(med('x'), med('y'), med('z'));
      tail = tail.filter(p => p.distanceTo(m) < H * 0.45);
    }
    if (tail.length > 20) {
      let topY = -1e9, botY = 1e9, c = V(); for (const p of tail) { topY = Math.max(topY, p.y); botY = Math.min(botY, p.y); c.add(p); } c.divideScalar(tail.length);
      const anchor = c.clone().setY(topY + H * 0.05), len = Math.max(1e-3, topY - botY);
      regions.push({ name: 'scarf', parent: (B.neck && B.neck.parent?.isBone ? B.neck.parent : null) || B.spine || B.spine01, anchor, radius: len,   // the chest bone the neck hangs from (Meshy's Spine02 is the LOWEST spine bone)
        weight: (p, i) => blue(i) && p.y < topY + H * 0.04 && p.y > botY - H * 0.03 && Math.abs(p.x - c.x) < len * 0.9 && p.z > sp.z ? Math.min(1, Math.max(0, (topY + H * 0.04 - p.y) / len)) ** 1.6 : 0,
        stiff: 40, damp: 4, gain: 0.85, max: len * 0.22, swing: true, len });
    }
  }

  // face: brows and mouth corners get their own bones (posed by expressions, no springs), so his own
  // carved brows and smile move instead of lines being painted next to them
  const F = opt.face;
  if (F && opt.faceBones !== false && opt.faceBones !== 0) {
    const up = new THREE.Vector3(0, 1, 0), ed = F.eyeDist;
    F.brows.forEach((b, k) => {
      const e = F.eyes[k], r = e.r * 1.7, side = k === 0 ? -1 : 1, eyeTop = e.c.y + e.r * 0.95;
      regions.push({ name: side < 0 ? 'browR' : 'browL', parent: B.head, anchor: b.c.clone(), radius: r, pose: true, side, ref: e.r,
        weight: (p, i) => { if (p.z < head.z) return 0; const t = Math.min(1, Math.max(0, (p.y - eyeTop) / (e.r * 0.6)));
          // opt.fringe (hair hanging down to the brows, Lina): stop just above the brow, or lifting the brow drags the
          // fringe away from the rest of the hair and a crack opens in it
          const cap = opt.fringe ? 1 - Math.min(1, Math.max(0, (p.y - b.c.y - e.r * 0.2) / (e.r * 0.35))) : 1;
          return t * t * (3 - 2 * t) * cap * Math.max(0, 1 - p.distanceTo(b.c) / r) ** 0.8 * 1.25; } });
    });
    if (F.mouth) for (const side of [-1, 1]) {
      const c = F.mouth.clone().add(new THREE.Vector3(side * 0.27 * ed, 0.07 * ed, -0.02 * ed)), r = 0.24 * ed;
      regions.push({ name: side < 0 ? 'mouthR' : 'mouthL', parent: B.head, anchor: c, radius: r, pose: true, side, ref: ed,
        weight: p => p.z < F.nose.z - ed * 0.7 ? 0 : Math.max(0, 1 - p.distanceTo(c) / r) ** 1.3 });
    }
  }
  // smooth the scarf weights over the mesh: tail-edge vertices with shaded (not quite blue) texels otherwise
  // stay behind while their neighbours swing, and the scarf tears at the edge
  for (const R of regions) {
    R.wArr = new Float32Array(n); for (let i = 0; i < n; i++) R.wArr[i] = R.weight(P[i], i);
    if (!R.swing || !nb) continue;
    for (let it = 0; it < 4; it++) {
      const nw = R.wArr.slice();
      for (let i = 0; i < n; i++) { if (!nb[i].length) continue; let m = 0; for (const j of nb[i]) m += R.wArr[j]; m /= nb[i].length; if (m > R.wArr[i]) nw[i] = 0.5 * (R.wArr[i] + m); }
      R.wArr = nw;
    }
  }
  // --- add the bones and move skin onto them -------------------------------------------------
  const sk = mesh.skeleton, bones = sk.bones.slice(), inv = sk.boneInverses.map(m => m.clone());
  const si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
  // rigid head: Meshy ties the muzzle/cheeks partly to the neck, so nodding or turning squashes the face.
  // Everything above the neck (not the scarf, not the arms) goes fully to the Head bone, blending in softly.
  if (opt.rigidHead !== false && opt.rigidHead !== 0 && B.neck) {
    const hi = sk.bones.indexOf(B.head), d = head.y - neck.y;
    let hw = 0; for (let i = 0; i < n; i++) if (P[i].y > head.y) hw = Math.max(hw, Math.abs(P[i].x - head.x));
    // start above the scarf ring (skin hidden under the scarf must stay with the neck, or it pokes through)
    let scarfTop = -1e9; for (let i = 0; i < n; i++) if (blue(i) && Math.abs(P[i].x - head.x) < hw && P[i].y < head.y + d) scarfTop = Math.max(scarfTop, P[i].y);
    const y0 = Math.max(neck.y + d * (opt.headBlend0 ?? 0.05), scarfTop + d * 0.05), y1 = y0 + d * (opt.headBlend ?? 0.5);
    // the muzzle can hang down to scarf height: everything round the nose that is in front of the scarf goes with the head too
    let scarfFront = -1e9; for (let i = 0; i < n; i++) if (blue(i) && P[i].y > scarfTop - H * 0.12 && Math.abs(P[i].x - head.x) < hw) scarfFront = Math.max(scarfFront, P[i].z);
    const ed = F ? F.eyeDist : 0;
    const mc = F ? F.nose.clone().add(new THREE.Vector3(0, -0.2 * ed, -0.45 * ed)) : null, mr = ed * 0.75;
    const muzzle = p => {
      if (!mc) return 0; const k = 1 - Math.min(1, Math.max(0, (p.distanceTo(mc) - mr * 0.7) / (mr * 0.3)));
      if (k <= 0) return 0; if (p.y >= scarfTop) return k;
      return k * Math.min(1, Math.max(0, (p.z - (scarfFront - ed * 0.02)) / (ed * 0.08)));     // below the scarf top: only what sticks out in front of it
    };
    for (let i = 0; i < n; i++) {
      const p = P[i]; if (blue(i) || Math.abs(p.x - head.x) > hw * 1.05) continue;
      const t = Math.min(1, Math.max(0, (p.y - y0) / (y1 - y0))), k = Math.max(t * t * (3 - 2 * t), muzzle(p));
      if (k <= 0.001) continue;
      const m = new Map(); [[si.getX(i), sw.getX(i)], [si.getY(i), sw.getY(i)], [si.getZ(i), sw.getZ(i)], [si.getW(i), sw.getW(i)]].forEach(([b, w]) => m.set(b, (m.get(b) || 0) + w * (1 - k)));
      m.set(hi, (m.get(hi) || 0) + k);
      const top = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4); while (top.length < 4) top.push([0, 0]);
      const sum = top.reduce((a, c) => a + c[1], 0) || 1;
      si.setXYZW(i, ...top.map(e => e[0])); sw.setXYZW(i, ...top.map(e => e[1] / sum));
    }
  }
  // clean arms. Meshy lets a wide strip of chest and side follow the arm, so raising it (wave) drags that skin
  // up like a web under the armpit. Arm bones may only move skin that is really part of the arm: within the
  // arm's radius of the bone line ('cut' mode; tears chubby arms fused with the body), or by default: sharpen the
  // blend, so skin that only weakly follows the arm (chest, side) stays with the torso and the web gets short.
  if (opt.cleanArms !== false && opt.cleanArms !== 0) for (const s of ['left', 'right']) {
    const ids = ['shoulder', 'arm', 'forearm', 'hand'].map(k => sk.bones.indexOf(B[s + k])).filter(i => i >= 0);
    if (ids.length < 4 || !B[s + 'hand']) continue;
    const A = wp(B[s + 'arm']), E = wp(B[s + 'forearm']), Hd = wp(B[s + 'hand']), tip = Hd.clone().add(Hd.clone().sub(E).multiplyScalar(0.6));
    const segD = (p, a, b) => { const ab = tmpV.subVectors(b, a), t = Math.max(0, Math.min(1, tmpW.subVectors(p, a).dot(ab) / ab.lengthSq())); return p.distanceTo(tmpW.copy(a).addScaledVector(ab, t)); };
    const tmpV = V(), tmpW = V();
    const axisD = p => Math.min(segD(p, A, E), segD(p, E, Hd), segD(p, Hd, tip));
    const armW = i => { let a = 0; for (let k = 0; k < 4; k++) if (ids.slice(1).includes(si.getComponent(i, k))) a += sw.getComponent(i, k); return a; };
    const ds = []; for (let i = 0; i < n; i++) if (armW(i) > 0.97) ds.push(axisD(P[i])); ds.sort((a, b) => a - b);
    if (ds.length < 50) continue;
    const r = ds[Math.floor(ds.length * 0.85)], spineI = sk.bones.indexOf(B.spine || B.spine01);
    for (let i = 0; i < n; i++) {
      let old = 0; for (let k = 0; k < 4; k++) if (ids.includes(si.getComponent(i, k))) old += sw.getComponent(i, k);
      if (old < 0.01) continue;
      let keep;
      if (opt.cleanArms === 'cut') { const t = Math.min(1, Math.max(0, (axisD(P[i]) - r * 0.95) / (r * 0.4))); keep = 1 - t * t * (3 - 2 * t); }
      else { const t = Math.min(1, Math.max(0, (old - 0.2) / 0.7)); keep = t * t * (3 - 2 * t); }   // sharpen: weak arm weight -> torso, strong stays
      if (keep >= old) continue;
      const m = new Map(); let rec = -1, recW = -1;
      for (let k = 0; k < 4; k++) { const b = si.getComponent(i, k), w = sw.getComponent(i, k); if (ids.includes(b)) m.set(b, (m.get(b) || 0) + w * keep / old); else { m.set(b, (m.get(b) || 0) + w); if (w > recW) { recW = w; rec = b; } } }
      if (rec < 0 || recW <= 0) rec = spineI;
      m.set(rec, (m.get(rec) || 0) + old - keep);
      const top = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4); while (top.length < 4) top.push([0, 0]);
      const sum = top.reduce((a, c) => a + c[1], 0) || 1;
      si.setXYZW(i, ...top.map(e => e[0])); sw.setXYZW(i, ...top.map(e => e[1] / sum));
    }
  }
  const M0 = sk.bones[0].matrixWorld.clone().multiply(sk.boneInverses[0]);
  for (const R of regions) {
    const b = new THREE.Bone(); b.name = 'soft_' + R.name; R.parent.add(b);
    b.position.copy(R.parent.worldToLocal(R.anchor.clone())); b.updateMatrixWorld(true);
    R.bone = b; R.p0 = b.position.clone(); R.idx = bones.length; bones.push(b);
    // at rest every loaded bone gives the same boneWorld * boneInverse (it also undoes mesh compression),
    // so the new bone must give that same matrix: boneInverse = inverse(boneWorld) * M0
    inv.push(b.matrixWorld.clone().invert().multiply(M0));
    R.o = V(); R.v = V(); R.prev = R.anchor.clone(); R.count = 0;
    if (R.pose) { R.up = R.parent.worldToLocal(R.anchor.clone().add(new THREE.Vector3(0, 1, 0))).sub(R.p0);
      R.right = R.parent.worldToLocal(R.anchor.clone().add(new THREE.Vector3(1, 0, 0))).sub(R.p0); }
    for (let i = 0; i < n; i++) {
      const w = Math.min(1, R.wArr[i] * (opt[R.name] ?? 1)); if (w < 0.02) continue;
      const ws = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)], is = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)];
      let lo = 0; for (let k = 1; k < 4; k++) if (ws[k] < ws[lo]) lo = k;   // free the weakest slot
      ws[lo] = 0; const s = ws.reduce((a, c) => a + c, 0) || 1;
      for (let k = 0; k < 4; k++) ws[k] = ws[k] / s * (1 - w);
      ws[lo] = w; is[lo] = R.idx;
      si.setXYZW(i, ...is); sw.setXYZW(i, ...ws); R.count++;
    }
  }
  si.needsUpdate = sw.needsUpdate = true;
  // debug: ?softdebug paints each soft area (belly red, ears green/blue, scarf yellow) by its weight
  if (opt.debug) {
    const tint = { belly: [1, 0, 0], earR: [0, 1, 0], earL: [0, 0.4, 1], scarf: [1, 0.9, 0], browR: [1, 0, 1], browL: [0, 1, 1], mouthR: [1, 0.5, 0], mouthL: [0.5, 0, 1] }, cols = new Float32Array(n * 3).fill(0.35);
    for (const R of regions) for (let i = 0; i < n; i++) { const w = Math.min(1, R.wArr[i]); if (w > 0.02) for (let k = 0; k < 3; k++) cols[i * 3 + k] = cols[i * 3 + k] * (1 - w) + tint[R.name][k] * w; }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3)); mesh.material = new THREE.MeshBasicMaterial({ vertexColors: true });
  }
  mesh.bind(new THREE.Skeleton(bones, inv), mesh.bindMatrix);

  // --- head look --------------------------------------------------------------------------
  const hq = B.head.getWorldQuaternion(new THREE.Quaternion());
  const fwdLocal = new THREE.Vector3(0, 0, 1).applyQuaternion(hq.clone().invert());   // the head's "forward" in its own space
  let lookAt = null, lookW = 0;
  const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), pq = new THREE.Quaternion(), tmp = V(), dir = V(), fwd = V();
  let t = 0;
  return {
    ok: true, regions, expr: { brow: 0, tilt: 0, frown: 0, pucker: 0, smile: 0 },
    setFace(e) { Object.assign(this.expr, e); },
    look(target, on = true) { lookAt = target; this.lookOn = on; },
    // turn one bone (part of the way) so the face points at the target; the head is done last and finishes the turn
    _turn(bone, share) {
      bone.updateWorldMatrix(true, false);
      B.head.getWorldQuaternion(q1); fwd.copy(fwdLocal).applyQuaternion(q1);
      dir.subVectors(lookAt, B.head.getWorldPosition(tmp)).normalize();
      const ang = fwd.angleTo(dir), max = THREE.MathUtils.degToRad(45);
      if (ang > max) dir.copy(fwd).lerp(dir, max / ang).normalize();
      q2.setFromUnitVectors(fwd, dir); q2.slerp(new THREE.Quaternion(), 1 - lookW * 0.9 * share);
      const bq = bone.getWorldQuaternion(new THREE.Quaternion());
      bone.parent.getWorldQuaternion(pq);
      bone.quaternion.copy(pq.invert().multiply(q2.multiply(bq)));
      bone.updateWorldMatrix(false, true);
    },
    lookOn: false,
    update(dt) {
      dt = Math.min(dt, 0.05); t += dt;
      // head turns toward the target (blends in/out), max ~35°
      lookW += ((this.lookOn && lookAt ? 1 : 0) - lookW) * Math.min(1, dt * 4);
      if (lookW > 0.001 && lookAt) {
        for (const [bone, share] of [[B.neck, 0.35], [B.head, 1]]) if (bone) this._turn(bone, share);
      }
      root.updateMatrixWorld(true);
      // springs: each soft bone lags behind its parent and bounces back
      const E = this.expr;
      for (const R of regions) {
        if (R.pose) {     // face bones: brows up/tilted (worried = inner ends up), mouth corners down (frown) or in (pucker)
          R.bone.position.copy(R.p0);
          if (R.name.startsWith('brow')) {
            R.bone.position.addScaledVector(R.up, R.ref * (0.85 * E.brow));
            R.bone.quaternion.setFromAxisAngle(fwdLocal, -R.side * 0.4 * E.tilt);
          } else {
            R.bone.position.addScaledVector(R.up, R.ref * (0.10 * (E.smile || 0) - 0.17 * E.frown - 0.03 * E.pucker)).addScaledVector(R.right, R.side * R.ref * (0.04 * (E.smile || 0) - 0.035 * E.frown - 0.07 * E.pucker));   // smile: corners up + out
          }
          continue;
        }
        const a = R.parent.localToWorld(R.p0.clone());
        const moved = tmp.subVectors(a, R.prev); R.prev.copy(a);
        R.o.addScaledVector(moved, -R.gain);
        R.v.addScaledVector(R.o, -R.stiff * dt); R.v.multiplyScalar(Math.exp(-R.damp * dt));
        R.o.addScaledVector(R.v, dt);
        if (R.o.length() > R.max) R.o.setLength(R.max);
        if (R.swing) {      // pendulum: rotate the tail around where it hangs, by how far its tip lags
          const down = R.dir ? R.dir.clone().multiplyScalar(R.len) : new THREE.Vector3(0, -R.len, 0), tip = down.clone().add(R.o).normalize();
          const qw = new THREE.Quaternion().setFromUnitVectors(down.normalize(), tip);
          R.parent.getWorldQuaternion(pq); const pinv = pq.clone().invert();
          R.bone.quaternion.copy(pinv.multiply(qw).multiply(pq)); R.bone.position.copy(R.p0);
        } else R.bone.position.copy(R.parent.worldToLocal(a.clone().add(R.o)));
        if (R.name === 'belly') R.bone.scale.setScalar(1 + 0.025 * Math.sin(t * 2 * Math.PI / 3.4));   // breathing
      }
    },
  };
}
