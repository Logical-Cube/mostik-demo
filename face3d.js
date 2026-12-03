// A living face for a Meshy character whose face is only painted on.
//   const face = addFace(gltf.scene);          // once, right after loading, before any animation plays
//   face.update(dt, voiceLevel0to1);            // every frame
//   face.set({ happy: 0..1, surprise: 0..1, worry: 0..1, brow: -1..1 });     // expression (eased); face.gaze(worldPoint | null) to look at something
// It finds the painted eyes, brows and nose by sampling the skin texture, then draws its own eyes over the
// painted ones (iris/pupil that look around, highlight, blinking lids, happy squint), eyebrows that move,
// and a cartoon mouth opened by the voice. All are decals parented to the Head bone, so they follow every move.
// Tweaks per character: addFace(scene, { mouthDrop: .46, mouthWidth: .8, eyeScale: 1.2, lid: '#hex' }).
import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';

export function findFace(mesh, head) {
  const img = mesh.material.map.image, S = 512, cv = document.createElement('canvas');
  cv.width = cv.height = S; const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, S, S);
  const px = cx.getImageData(0, 0, S, S).data;
  const g = mesh.geometry, uv = g.attributes.uv, n = g.attributes.position.count, idx = g.index;
  mesh.updateMatrixWorld(true);
  const P = []; for (let i = 0; i < n; i++) P.push(mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld));
  const hp = head.getWorldPosition(new THREE.Vector3());
  const bary = [[1 / 3, 1 / 3], [2 / 3, 1 / 6], [1 / 6, 2 / 3], [1 / 6, 1 / 6], [1, 0], [0, 1], [0, 0]];
  const S2 = []; // samples: {p, nrm, r,g,b}
  const tri = idx ? idx.count / 3 : n / 3, e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (let t = 0; t < tri; t++) {
    const a = idx ? idx.getX(t * 3) : t * 3, b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    if (P[a].y < hp.y - 0.02 && P[b].y < hp.y - 0.02) continue;          // only the head
    if (P[a].z < hp.z && P[b].z < hp.z && P[c].z < hp.z) continue;       // only the front half
    const nrm = e1.subVectors(P[b], P[a]).cross(e2.subVectors(P[c], P[a])).clone().normalize();
    for (const [u, v] of bary) {
      const w = 1 - u - v, p = new THREE.Vector3().addScaledVector(P[a], u).addScaledVector(P[b], v).addScaledVector(P[c], w);
      const tu = uv.getX(a) * u + uv.getX(b) * v + uv.getX(c) * w, tv = uv.getY(a) * u + uv.getY(b) * v + uv.getY(c) * w;
      const x = Math.min(S - 1, Math.max(0, Math.floor(tu * S))), y = Math.min(S - 1, Math.max(0, Math.floor(tv * S))), k = (y * S + x) * 4;
      S2.push({ p, nrm, r: px[k], g: px[k + 1], b: px[k + 2] });
    }
  }
  const lum = s => 0.3 * s.r + 0.59 * s.g + 0.11 * s.b;
  const white = s => s.r > 180 && s.g > 170 && s.b > 160 && Math.max(s.r, s.g, s.b) - Math.min(s.r, s.g, s.b) < 45;
  const dark = s => lum(s) < 50;
  const mean = arr => arr.reduce((m, s) => m.add(s.p), new THREE.Vector3()).divideScalar(arr.length || 1);
  const meanN = arr => arr.reduce((m, s) => m.add(s.nrm), new THREE.Vector3()).normalize();
  // white samples, minus big white patches (a knit hat, a straw brim): eye whites are small clusters
  let W = S2.filter(white);
  {
    let lo = Infinity, hi = -Infinity; for (const p of P) { lo = Math.min(lo, p.y); hi = Math.max(hi, p.y); }
    const ht = hi - lo, cell = ht * 0.012, key = (x, y, z) => `${x},${y},${z}`, grid = new Map();
    for (const s of W) { const k = key(Math.floor(s.p.x / cell), Math.floor(s.p.y / cell), Math.floor(s.p.z / cell)); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(s); }
    const seen = new Set(), keep = [], cls = [];
    for (const k0 of grid.keys()) {
      if (seen.has(k0)) continue; const q = [k0], cl = []; seen.add(k0);
      while (q.length) { const k = q.pop(); cl.push(...grid.get(k)); const [x, y, z] = k.split(',').map(Number);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) { const kk = key(x + dx, y + dy, z + dz); if (grid.has(kk) && !seen.has(kk)) { seen.add(kk); q.push(kk); } } }
      const b = new THREE.Box3(); for (const s of cl) b.expandByPoint(s.p); const sz = b.getSize(new THREE.Vector3());
      if (Math.max(sz.x, sz.y) < ht * 0.1) { keep.push(...cl); cls.push({ cl, c: b.getCenter(new THREE.Vector3()), r: Math.max(sz.x, sz.y) / 2 + cell }); }
    }
    if (keep.length > 4) W = keep;
    // per side, the eye = the white cluster with the most dark (pupil, lash) samples around it, plus clusters right next to it
    if (cls.length > 2) {
      const Dk = S2.filter(dark), pick = [];
      for (const k of cls) { const rr = k.r * 1.8 + cell * 2; let s = 0; for (const d of Dk) if (d.p.distanceTo(k.c) < rr) s++; k.s = s * Math.min(1, k.cl.length / 6); }
      // the two eyes: a mirrored pair (same height and depth, either side of the head's middle)
      const Lc = cls.filter(k => k.c.x < hp.x), Rc = cls.filter(k => k.c.x >= hp.x), tol = ht * 0.03;
      let best = null, bs = 0;
      for (const a of Lc) for (const b of Rc) {
        if (Math.abs(a.c.y - b.c.y) > tol || Math.abs(a.c.z - b.c.z) > tol || Math.abs(a.c.x + b.c.x - 2 * hp.x) > tol * 1.5) continue;
        const s = Math.min(a.s, b.s) + 0.1 * (a.s + b.s); if (s > bs) { bs = s; best = [a, b]; }
      }
      if (best) for (const e of best) for (const k of cls) if (k.c.distanceTo(e.c) < ht * 0.035) pick.push(...k.cl);
      if (pick.length > 4) W = pick;
    }
  }
  const eyes = [W.filter(s => s.p.x < hp.x), W.filter(s => s.p.x >= hp.x)].map(ws => {
    let c = mean(ws), r0 = 0; for (const s of ws) r0 = Math.max(r0, s.p.distanceTo(c));
    const near = S2.filter(s => (white(s) || dark(s)) && s.p.distanceTo(c) < r0 * 1.6);
    const pts = near.length > ws.length ? near : ws; c = mean(pts);
    let r = 0; for (const s of pts) r = Math.max(r, s.p.distanceTo(c));
    return { c, r, nrm: meanN(pts) };
  });
  const eyeDist = eyes[0].c.distanceTo(eyes[1].c), eyeY = (eyes[0].c.y + eyes[1].c.y) / 2;
  // keep eye radius sane (a stray white sample can blow it up)
  for (const e of eyes) e.r = Math.min(e.r, eyeDist * 0.32);
  const midX = (eyes[0].c.x + eyes[1].c.x) / 2;
  const D = S2.filter(s => dark(s) && s.p.y < eyeY - eyeDist * 0.1 && s.p.y > eyeY - eyeDist * 1.8 && eyes.every(e => s.p.distanceTo(e.c) > e.r * 1.6) && Math.abs(s.p.x - midX) < eyeDist * 0.45);
  // the nose = the most forward point of the snout below the eyes (painted noses are often dark brown, not black,
  // and painted mouth lines are darker still, so colour alone picks the wrong spot)
  const snout = S2.filter(s => s.p.y < eyeY - eyeDist * 0.1 && s.p.y > eyeY - eyeDist * 1.8 && Math.abs(s.p.x - midX) < eyeDist * 0.45);
  let tip = null; for (const s of snout) if (!tip || s.p.z > tip.p.z) tip = s;
  const nk = tip ? snout.filter(s => s.p.distanceTo(tip.p) < eyeDist * 0.25 && lum(s) < lum(tip) * 1.3 + 10) : [];
  const nose = nk.length ? mean(nk) : mean(D);
  const noseN = nk.length ? meanN(nk) : new THREE.Vector3(0, 0, 1);

  const lidS = S2.filter(s => !white(s) && !dark(s) && eyes.some(e => { const d = s.p.distanceTo(e.c); return d > e.r * 1.4 && d < e.r * 2.6; }) && s.p.y > eyeY);
  const fur = lidS.reduce((m, s) => [m[0] + s.r, m[1] + s.g, m[2] + s.b], [0, 0, 0]).map(v => v / Math.max(1, lidS.length) / 255);
  // brows: darker-than-fur marks above each eye
  const furL = 255 * (0.3 * fur[0] + 0.59 * fur[1] + 0.11 * fur[2]);
  const brows = eyes.map(e => {
    const bs = S2.filter(s => !white(s) && lum(s) < furL * 0.88 && s.p.y > e.c.y + e.r * 1.15 && s.p.y < e.c.y + e.r * 3.0 && Math.abs(s.p.x - e.c.x) < e.r * 1.6);
    if (bs.length < 3) {        // no painted brow found: put one at the usual place, a darker fur colour
      const c = e.c.clone().addScaledVector(new THREE.Vector3(0, 1, 0), e.r * 1.9).addScaledVector(e.nrm, e.r * 0.15);
      return { c, nrm: e.nrm, w: e.r * 0.8, col: fur.map(v => v * 0.45), guessed: true };
    }
    let c = mean(bs), w = 0; for (const s of bs) w = Math.max(w, Math.abs(s.p.x - c.x));
    const bc = S2.filter(s => s.p.distanceTo(c) < e.r * 0.4 && lum(s) < furL * 0.88);
    const bcol = (bc.length ? bc : bs).reduce((m, s) => [m[0] + s.r, m[1] + s.g, m[2] + s.b], [0, 0, 0]).map(v => v / Math.max(1, (bc.length ? bc : bs).length) / 255);
    return { c, nrm: meanN(bs), w: Math.max(w, e.r * 0.6), col: bcol };
  });
  // muzzle colour (to paint over the painted smile when he frowns or says "o")
  const mz0 = nose.clone().addScaledVector(new THREE.Vector3(0, 1, 0), -eyeDist * 0.46);
  const mzS = S2.filter(s => s.p.distanceTo(mz0) < eyeDist * 0.4 && lum(s) > furL * 1.3);
  const muzzle = mzS.length ? mzS.reduce((m, s) => [m[0] + s.r, m[1] + s.g, m[2] + s.b], [0, 0, 0]).map(v => v / mzS.length / 255) : fur.map(v => Math.min(1, v * 1.8));
  return { eyes, brows, nose, noseN, eyeDist, fur, muzzle, P, found: W.length > 4 && nk.length > 2 };
}

const white1 = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); white1.needsUpdate = true;

function decalMat(color, frag, uniforms, basic = false) {
  const m = new (basic ? THREE.MeshBasicMaterial : THREE.MeshStandardMaterial)({ map: white1, color, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, ...(basic ? {} : { roughness: 0.9 }) });
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, uniforms);
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', Object.entries(uniforms).map(([k, u]) => `uniform ${u.value.isColor ? 'vec3' : 'float'} ${k};`).join('\n') + '\nvoid main() {')
      .replace('#include <map_fragment>', '#include <map_fragment>\n{ vec2 q = vMapUv; ' + frag + ' }');
  };
  m.customProgramCacheKey = () => frag;   // each decal shape needs its own shader program
  return m;
}

export function addFace(root, opt = {}) {
  let mesh = null, head = null;
  root.traverse(o => { if (o.isSkinnedMesh && !mesh) mesh = o; if (o.isBone && /^head$/i.test(o.name)) head = o; });
  if (!mesh || !head) return { update() {}, ok: false };
  root.updateMatrixWorld(true);
  const F = findFace(mesh, head);
  if (!F.found) { console.warn('face3d: eyes/nose not found'); return { update() {}, ok: false, F }; }
  const lidColor = opt.lid ? new THREE.Color(opt.lid) : new THREE.Color().setRGB(...F.fur, THREE.SRGBColorSpace);
  const U = { uClose: { value: 0 }, uOpen: { value: 0 }, uHappy: { value: 0 }, uLookX: { value: 0 }, uLookY: { value: 0 }, uSurp: { value: 0 }, uFur: { value: lidColor } };
  const parts = [];
  // DecalGeometry ignores skinning, so project onto a baked copy of the posed mesh (world space)
  const bg = new THREE.BufferGeometry(); bg.setIndex(mesh.geometry.index);
  bg.setAttribute('position', new THREE.Float32BufferAttribute(F.P.flatMap(v => [v.x, v.y, v.z]), 3)); bg.computeVertexNormals();
  const baked = new THREE.Mesh(bg); baked.updateMatrixWorld(true);
  const project = (pos, nrm, w, h, mat, liftK = 1, straight = false) => {
    const m = new THREE.Matrix4().lookAt(pos.clone().add(nrm), pos, new THREE.Vector3(0, 1, 0));
    const geo = new DecalGeometry(baked, pos, new THREE.Euler().setFromRotationMatrix(m), new THREE.Vector3(w, h, w * 1.2));
    // lift it a hair off the skin (the skinned mesh sits slightly differently from the baked copy).
    // straight: lift along the projection direction, not each vertex normal: in a lip groove the normals point up and
    // down, so lifting along them pulls the two sides apart and skin shows through the gap
    const lift = F.eyeDist * (opt.lift ?? 0.012) * liftK, pa = geo.attributes.position, na = geo.attributes.normal;
    for (let i = 0; i < pa.count; i++) { const dx = straight ? nrm.x : na.getX(i), dy = straight ? nrm.y : na.getY(i), dz = straight ? nrm.z : na.getZ(i);
      pa.setXYZ(i, pa.getX(i) + dx * lift, pa.getY(i) + dy * lift, pa.getZ(i) + dz * lift); }
    const d = new THREE.Mesh(geo, mat); d.renderOrder = 2; root.add(d); head.attach(d); parts.push(d); return d;
  };
  // eyes: drawn over the painted ones. Sclera, iris + pupil (move with the gaze), a fixed highlight, a soft rim,
  // a top lid for blinking and a lower lid that arches up for a happy squint. Colours are linear.
  const es = opt.eyeScale ?? 1.4;
  // lids over his own painted eyes (no drawn eyeballs: those looked like glass discs and never matched his pupils).
  // Same matte fur as the skin; invisible unless blinking or squinting.
  const eyeMat = decalMat(lidColor, `
    vec2 e = (q - 0.5) / vec2(0.40, 0.44);
    float inside = 1.0 - smoothstep(0.72, 1.0, length(e));
    // happy: the lower lid rises as an arch and the top lid comes down to meet it -> closed "^" eyes at 1
    float lowEdge = -1.05 + uHappy * (1.55 - 1.2 * e.x * e.x);
    float edge = min(1.0 - 2.15 * uClose, lowEdge + 2.1 * (1.0 - uHappy) + 0.02);
    float top = smoothstep(edge - 0.05, edge + 0.03, e.y) * step(0.01, max(uClose, uHappy));
    float low = (1.0 - smoothstep(lowEdge - 0.03, lowEdge + 0.05, e.y)) * step(0.01, uHappy);
    float lash = (1.0 - smoothstep(0.0, 0.09, abs(e.y - edge))) * step(0.05, max(uClose, uHappy))
               + (1.0 - smoothstep(0.04, 0.14, abs(e.y - lowEdge))) * smoothstep(0.3, 0.9, uHappy) * (1.0 - smoothstep(0.55, 0.85, abs(e.x)));
    lash = clamp(lash, 0.0, 1.0) * step(0.05, max(uClose, uHappy));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.025, 0.015), lash * 0.85);
    diffuseColor.a *= inside * max(max(top, low), lash);`, U);
  eyeMat.roughness = mesh.material.roughness ?? 0.9; eyeMat.metalness = mesh.material.metalness ?? 0;
  for (const e of F.eyes) project(e.c, e.nrm, e.r * 2 * es / 0.8, e.r * 2 * es / 0.8, eyeMat);
  // brows: hide the painted brow under a fur patch and draw one that can go up (surprised/happy) or down
  const browU = []; 
  if (opt.drawBrows) F.brows.forEach((b, k) => {   // off by default: body3d moves his own brows with bones instead
    if (!b) return;
    const e = F.eyes[k], side = k === 0 ? -1 : 1;    // k = 0 is the character's right brow (screen left)
    const w = Math.max(b.w, e.r * 0.75) * 2.6;
    const at = b.c.clone().addScaledVector(new THREE.Vector3(0, 1, 0), w * 0.08);       // brow line (at q.y .42) lands on the painted brow
    const fillY = 0.42;
    const u = { uBrow: { value: 0 }, uTilt: { value: 0 }, uSide: { value: side }, uFill: { value: b.guessed ? 0 : 1 }, uFillY: { value: fillY },
      uFur: { value: lidColor }, uBrowCol: { value: new THREE.Color().setRGB(...b.col.map(v => v * 0.38), THREE.SRGBColorSpace) } };   // clearly darker than the fur, or a moved brow can't be seen
    browU.push(u);
    const m = decalMat(new THREE.Color(1, 1, 1), `
      vec2 b = (q - vec2(0.5, uFillY + 0.04)) / vec2(0.42, 0.17);
      float fill = (1.0 - smoothstep(0.6, 1.0, length(b))) * uFill * smoothstep(0.03, 0.25, abs(uBrow) + abs(uTilt));   // hide the painted brow only while ours has moved
      float x = (q.x - 0.5) / 0.34;
      // uBrow lifts the whole brow; uTilt lifts the inner end (toward the nose) and drops the outer end: worried
      float yy = q.y - (0.42 + uBrow * 0.30 + 0.07 * (1.0 - x * x) + 0.22 * uTilt * x * uSide);
      float th = 0.06 * (1.0 - 0.45 * x * x);
      float brow = (1.0 - smoothstep(th * 0.6, th, abs(yy))) * (1.0 - smoothstep(0.8, 1.0, abs(x)));
      diffuseColor.rgb = mix(uFur, uBrowCol, brow);
      diffuseColor.a *= max(fill, brow * (uFill > 0.5 ? smoothstep(0.02, 0.15, abs(uBrow) + abs(uTilt)) : 1.0));`, u);
    const bm = project(at, b.nrm, w, w, m); bm.renderOrder = 3; m.roughness = mesh.material.roughness ?? 0.9;
  });
  // mouth: a cartoon open mouth hanging from the painted smile line. Its top edge follows the smile's curve
  // (corners up), the bottom is round; very dark inside, a tongue at the bottom, a soft brown rim.
  // Colours are linear (0.02 ≈ #270b0b on screen). Unlit, so light can't wash the inside out.
  const mw = F.eyeDist * (opt.mouthWidth ?? 0.8);
  // opt.findLips: modelled lips (a crease between them) -> put the mouth in the crease. Rays straight at the face
  // down the middle below the nose give the side profile; the crease = the first dip after the face comes forward again
  let drop = opt.mouthDrop ?? 0.38;
  if (opt.findLips) {
    const rc = new THREE.Raycaster(), prof = [], st = F.eyeDist * 0.01, mx = (F.eyes[0].c.x + F.eyes[1].c.x) / 2;
    for (let k = 0; k < 50; k++) {
      const y = F.nose.y - F.eyeDist * 0.08 - k * st;
      rc.set(new THREE.Vector3(mx, y, F.nose.z + F.eyeDist), new THREE.Vector3(0, 0, -1));
      const h = rc.intersectObject(baked)[0]; prof.push({ d: (F.nose.y - y) / F.eyeDist, z: h ? h.point.z : -Infinity });
    }
    // the lip line = where the profile first steps back steeply (end of the flat upper lip), between 0.12 and 0.34
    let found = null; const drop2 = k => prof[k - 1].z - prof[k + 1].z, ks = [];
    for (let k = 1; k < prof.length - 1; k++) if (prof[k].d >= 0.12 && prof[k].d <= 0.34 && isFinite(prof[k + 1].z) && isFinite(prof[k - 1].z)) ks.push(k);
    const mxd = Math.max(0, ...ks.map(drop2));
    if (mxd > F.eyeDist * 0.012) for (const k of ks) if (drop2(k) >= mxd * 0.6) { found = prof[k].d; break; }
    F.lipsAt = found; F.profile = prof.map(p => +((p.z - F.nose.z) / F.eyeDist).toFixed(3));
    if (found != null) drop = found;
  }
  let mp = F.nose.clone().addScaledVector(new THREE.Vector3(0, 1, 0), -F.eyeDist * drop);
  // project the mouth straight ahead-ish: the nose normal points up/forward, which slid the mouth under the chin in side view
  const mN = F.noseN.clone().lerp(new THREE.Vector3(0, 0, 1), opt.mouthAim ?? 0.6).normalize();
  const ray = new THREE.Raycaster(mp.clone().addScaledVector(mN, F.eyeDist), mN.clone().negate());
  const hit = ray.intersectObject(baked)[0]; if (hit) mp = hit.point;
  F.mouth = mp.clone();   // body3d puts the mouth-corner bones from here
  const mouthMat = decalMat(new THREE.Color(1, 1, 1), `
    float o = clamp(max(uOpen, uSurp * 0.8), 0.0, 1.0);
    float hw = mix(0.33 - 0.07 * o, 0.19, uSurp);       // narrower (rounder) when wide open; a small round "o" when surprised
    float x = (q.x - 0.5) / hw;
    float top = 0.52 + 0.10 * x * x * (1.0 - uSurp) + 0.06 * uSurp * (1.0 - x * x);   // the smile curve, or the top of the "o"
    float depth = (0.04 + 0.30 * o) * sqrt(max(0.0, 1.0 - x * x));
    float d = (top - q.y) / max(depth, 1e-3);           // 0 at the top edge, 1 at the bottom
    float side = 1.0 - smoothstep(0.88, 1.0, abs(x));
    float inside = smoothstep(-0.10, 0.02, d) * (1.0 - smoothstep(0.92, 1.04, d)) * side;
    float rim = max(1.0 - smoothstep(0.0, 0.10, d), smoothstep(0.80, 0.98, d)) ;
    vec2 tq = vec2(x / 0.62, (d - 1.0) / 0.55);
    float tongue = (1.0 - smoothstep(0.85, 1.0, length(tq))) * step(0.25, o);
    vec3 col = mix(vec3(0.018, 0.004, 0.004), vec3(0.55, 0.10, 0.11), tongue);
    col = mix(col, vec3(0.07, 0.025, 0.012), rim * 0.6);
    diffuseColor.rgb = col;
    diffuseColor.a *= inside * smoothstep(0.03, 0.10, o);`, U, true);
  // lit cover over the painted smile while the mouth is a round "o" (surprised)
  const coverMat = decalMat(new THREE.Color(1, 1, 1), `
    float x = (q.x - 0.5) / 0.42;
    vec2 c = vec2(x, (q.y - 0.50) / 0.15);
    float cover = (1.0 - smoothstep(0.75, 1.0, length(c))) * uSurp;
    float fx = (q.x - 0.5) / 0.23;
    float yl = q.y - (0.455 + 0.075 * (1.0 - fx * fx));          // corners down
    float th = 0.022 * (1.0 - 0.4 * fx * fx);
    float frown = (1.0 - smoothstep(th * 0.5, th, abs(yl))) * (1.0 - smoothstep(0.85, 1.0, abs(fx))) * 0.0;
    diffuseColor.rgb = mix(uMuz, vec3(0.05, 0.02, 0.012), frown);
    diffuseColor.a *= max(smoothstep(0.05, 0.4, cover), frown);`,
    Object.assign(U, { uWorry: { value: 0 }, uMuz: { value: new THREE.Color().setRGB(...F.muzzle, THREE.SRGBColorSpace) } }));
  coverMat.roughness = mesh.material.roughness ?? 0.9;
  project(mp, mN, mw, mw, coverMat).renderOrder = 2;
  mouthMat.polygonOffsetFactor = -14; mouthMat.polygonOffsetUnits = -14;   // the lip groove's steep walls poke through
  project(mp, mN, mw, mw, mouthMat, 2, true).renderOrder = 3;   // straight lift: modelled lips (a groove at the line) opened gaps

  let tBlink = 1 + Math.random() * 2, blinkT = -1, open = 0, clock = 0, tSacc = 0.5, talkBrow = 0;
  const want = { happy: 0, brow: 0, surprise: 0, worry: 0 }, cur = { happy: 0, brow: 0, surprise: 0, worry: 0 }, sacc = new THREE.Vector2(), look = new THREE.Vector2();
  let gazeAt = null; const hq = new THREE.Quaternion(), right = new THREE.Vector3(), up = new THREE.Vector3(), dir = new THREE.Vector3(), ec = new THREE.Vector3();
  const eyeMid = F.eyes[0].c.clone().add(F.eyes[1].c).multiplyScalar(0.5); head.updateWorldMatrix(true, false);
  const eyeLocal = head.worldToLocal(eyeMid.clone());
  const restQ = head.getWorldQuaternion(new THREE.Quaternion()).invert();
  const axes = ['x', 'y', 'z'].map(a => new THREE.Vector3(a === 'x' ? 1 : 0, a === 'y' ? 1 : 0, a === 'z' ? 1 : 0).applyQuaternion(restQ));   // world X/Y/Z of the rest pose in head space
  return {
    ok: true, F, parts, U, browU,
    blink() { blinkT = 0; },
    set(o) { Object.assign(want, o); },
    gaze(p) { gazeAt = p; },
    update(dt, level = 0) {
      dt = Math.min(dt, 0.05); clock += dt; tBlink -= dt;
      if (tBlink <= 0 && blinkT < 0) { blinkT = 0; tBlink = 2.2 + Math.random() * 3.5; if (Math.random() < 0.15) tBlink = 0.35; }
      let close = 0;
      if (blinkT >= 0) { blinkT += dt; const d = 0.16; close = blinkT < d ? Math.sin(Math.PI * blinkT / d) : 0; if (blinkT >= d) blinkT = -1; }
      for (const k in want) cur[k] += (want[k] - cur[k]) * Math.min(1, dt * 6);
      U.uClose.value = close;
      U.uSurp.value = cur.surprise; U.uWorry.value = cur.worry;
      U.uHappy.value = cur.happy * (opt.happySquint ?? 0);   // happy = open eyes + a big smile (the closed "^" eyes read as sleepy)
      // mouth follows the voice; brows lift a little on loud syllables
      const target = Math.min(1, Math.max(0, level));
      open += (target - open) * Math.min(1, dt * (target > open ? 30 : 14));
      U.uOpen.value = Math.max(open, cur.happy * 0.38);   // happy: an open smiling mouth
      talkBrow += (target * 0.35 - talkBrow) * Math.min(1, dt * 5);
      if (this.rig) this.rig.setFace({ brow: cur.brow + cur.surprise + cur.worry * 0.3 + talkBrow * 0.8 + cur.happy * 0.1, tilt: cur.worry, frown: cur.worry * (1 - cur.surprise), pucker: cur.surprise, smile: cur.happy * (1 - cur.surprise) });
      for (const u of browU) { u.uBrow.value = Math.max(-1, Math.min(1.3, cur.brow + cur.surprise + cur.worry * 0.85 + talkBrow + cur.happy * 0.25)); u.uTilt.value = cur.worry * 0.7; }   // worried brows sit above the carved brow line so they never cross it
      // gaze: toward a point if given, plus small quick eye darts (saccades) every so often
      tSacc -= dt;
      if (tSacc <= 0) { tSacc = 0.6 + Math.random() * 2.2; if (Math.random() < 0.6) sacc.set((Math.random() - 0.5) * 0.7, (Math.random() - 0.5) * 0.35); else sacc.set(0, 0); }
      let gx = 0, gy = 0;
      if (gazeAt) {
        head.getWorldQuaternion(hq); ec.copy(eyeLocal); head.localToWorld(ec);
        dir.subVectors(gazeAt, ec).normalize();
        right.copy(axes[0]).applyQuaternion(hq); up.copy(axes[1]).applyQuaternion(hq);
        gx = dir.dot(right) * 2.2; gy = dir.dot(up) * 2.2;
      }
      const tx = Math.max(-1, Math.min(1, gx + sacc.x * (gazeAt ? 0.4 : 1))), ty = Math.max(-1, Math.min(1, gy + sacc.y * (gazeAt ? 0.4 : 1)));
      look.x += (tx - look.x) * Math.min(1, dt * 25); look.y += (ty - look.y) * Math.min(1, dt * 25);
      U.uLookX.value = look.x; U.uLookY.value = look.y;   // (unused now that the painted eyes stay; kept for later)
    },
  };
}
// Voice level from an <audio> element (0..1), for face.update(dt, level())
export function voiceMeter(audio) {
  const ac = new (window.AudioContext || window.webkitAudioContext)(), src = ac.createMediaElementSource(audio), an = ac.createAnalyser();
  an.fftSize = 512; src.connect(an); an.connect(ac.destination);
  const buf = new Float32Array(an.fftSize);
  let peak = 0.06;   // auto gain: quiet and loud clips both open the mouth fully on their loudest syllables
  audio.addEventListener('play', () => { peak = 0.06; });
  return { ac, level() {
    an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; const rms = Math.sqrt(s / buf.length);
    peak = Math.max(peak * 0.997, rms);
    return Math.min(1, Math.max(0, (rms - 0.012) / (peak * 0.85)));
  } };
}
