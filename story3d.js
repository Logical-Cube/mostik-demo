// 3D story stage for the lesson player (app.js, story step). Same episode file, same place spots, same beat actions
// as the 2D stage, but Bublik and Lina are the rigged Meshy models: they walk, wave, sit, eat and clap with real
// moves, their faces show happy / surprised / thinking, and their mouths follow the recorded voice.
//
// The background stays the painted forest picture. A camera matched to that picture (horizon at 64 % down, found from
// the spot sizes) puts each spot [x %, feet y %, h %] on a ground plane, so the models stand where the 2D cut-outs stood
// and get smaller as they walk back to the bench. Camera pushes still work: the canvas sits inside the zoomed .world.
//
//   const st = await buildStage3D({ ep, place, spot, alive, player, models })
//   st.act3d(action) -> Promise   (pose / enter / move / show / hide / anim / hold)
//   st.talk(id, on)               (speaker's mouth follows the voice; the others look at the speaker)
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { addFace, voiceMeter } from './face3d.js';
import { addBody } from './body3d.js';
import { clapFix, twoBone } from './ik3d.js';
import { storybookLook, smoothSeams, padTextures } from './stage3d.js';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const load = url => new Promise((ok, no) => loader.load(url, ok, undefined, no));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HORIZON = 0.64, FOV = 30;            // horizon height in the picture (fraction from the top), camera field of view

// one character: model + its moves (borrowed moves keep only rotations + the hips' path, as in 3d.html)
async function loadChar(folder, scene) {
  const base = `3d/${folder}/web/`, g = await load(base + 'char.glb'), obj = g.scene;
  scene.add(obj); obj.updateMatrixWorld(true); smoothSeams(obj); padTextures(obj);
  const box = new THREE.Box3().setFromObject(obj), natural = box.max.y - box.min.y;
  const list = await (await fetch(base + 'moves.json')).json(), from = list._from || ''; delete list._from;
  let hipsY = 0, kHips = null; obj.traverse(o => { if (o.isBone && /^hips$/i.test(o.name)) hipsY = o.position.y; });
  const clips = {};
  await Promise.all(Object.entries(list).map(async ([label, f]) => {
    const clip = (await load(base + from + f)).animations[0]; if (!clip) return;
    clips[label] = clip;
  }));
  if (from) for (const label of ['walk', ...Object.keys(clips).filter(l => l !== 'walk')]) {   // hips scale from the walk's first frame
    const clip = clips[label]; if (!clip) continue;
    clip.tracks = clip.tracks.filter(t => t.name.endsWith('.quaternion') || /^hips\.position$/i.test(t.name));
    const hp = clip.tracks.find(t => t.name.endsWith('.position'));
    if (hp && hipsY) { kHips ??= hipsY / hp.values[1]; for (let i = 0; i < hp.values.length; i++) hp.values[i] *= kHips; }
  }
  // face + soft body are analysed at the model's own size and place, before it is moved into the scene
  const name = folder;
  const face = addFace(obj, /^lina/.test(name) ? { mouthDrop: 0.2, findLips: true } : {});
  const body = addBody(obj, { face: face.F, tails: /^lina/.test(name), fringe: /^lina/.test(name), scarf: /^bublik/.test(name) });
  if (face.ok && body.setFace) face.rig = body;
  const B = {}; obj.traverse(o => { if (o.isBone) B[o.name.toLowerCase()] = o; });
  return { obj, natural, clips, face, body, B };
}

// a simple cartoon apple (no file to load)
function makeApple() {
  const g = new THREE.Group();
  const red = new THREE.MeshStandardMaterial({ color: 0xd8262b, roughness: 0.45 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.5, 32, 24), red); body.scale.set(1, 0.92, 1); g.add(body);
  const dimple = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), new THREE.MeshStandardMaterial({ color: 0x8e1a1d, roughness: 0.6 }));
  dimple.position.y = 0.4; dimple.scale.set(1, 0.4, 1); g.add(dimple);
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.3, 8), new THREE.MeshStandardMaterial({ color: 0x5b3a1e, roughness: 0.8 }));
  stem.position.set(0.02, 0.55, 0); stem.rotation.z = -0.2; g.add(stem);
  const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8), new THREE.MeshStandardMaterial({ color: 0x4caf3d, roughness: 0.6 }));
  leaf.scale.set(1.4, 0.25, 0.7); leaf.position.set(0.2, 0.6, 0); leaf.rotation.z = 0.5; g.add(leaf);
  return g;
}

let blobTex = null;
function blob() {
  if (!blobTex) {
    const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
    const gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(40,25,10,.5)'); gr.addColorStop(0.55, 'rgba(40,25,10,.22)'); gr.addColorStop(1, 'rgba(40,25,10,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 128, 128); blobTex = new THREE.CanvasTexture(c); blobTex.colorSpace = THREE.SRGBColorSpace;
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.8), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.renderOrder = -1; return m;
}

export async function buildStage3D({ ep, place, spot, alive, player, models = {} }) {
  const h = (tag, cls, style = {}) => { const e = document.createElement(tag); if (cls) e.className = cls; Object.assign(e.style, style); return e; };
  const world = h('div', 'world'), bg = h('img', 'bg'); bg.src = ep.scene.background; bg.draggable = false; world.append(bg);
  const cv = h('canvas', 'cv3d'); world.append(cv);
  const stage = h('div', 'stage'); stage.append(world);
  const wait = h('div', 'loading3d'); wait.textContent = 'Loading Bublik and Lina…'; stage.append(wait);

  const r = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true });
  r.setPixelRatio(Math.min(devicePixelRatio, 2)); r.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(); const look = storybookLook(r, scene);
  look.key.position.set(-2, 4, 3);     // light from the sunny upper left of the picture
  const cam = new THREE.PerspectiveCamera(FOV, 16 / 9, 0.05, 200);
  cam.position.set(0, 1, 0);
  cam.rotation.x = Math.atan((2 * HORIZON - 1) * Math.tan(THREE.MathUtils.degToRad(FOV / 2)));   // look up a little: horizon below the middle
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();

  // picture point (x %, y %) -> ground point; and how tall (world units) h % of the picture is standing there
  const ray = new THREE.Raycaster(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const ndc = (x, y) => new THREE.Vector2(x / 50 - 1, 1 - y / 50);
  const groundAt = (x, y) => { ray.setFromCamera(ndc(x, Math.max(y, HORIZON * 100 + 2)), cam); return ray.ray.intersectPlane(ground, new THREE.Vector3()); };
  const heightAt = (x, y, hh) => {
    const G = groundAt(x, y), d = G.clone().sub(cam.position).setY(0).normalize();
    ray.setFromCamera(ndc(x, y - hh), cam); const p = ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(d, G), new THREE.Vector3());
    return p ? p.y : 1;
  };

  // --- actors ---------------------------------------------------------------------------------------------
  const actors = {}, chars = [], props = [];
  const folders = { bublik: models.bublik || 'bublik-d', lina: models.lina || 'lina-a' };
  const loaded = {};
  await Promise.all(Object.entries(ep.scene.actors).filter(([, a]) => a.character).map(async ([id, a]) => { loaded[id] = await loadChar(folders[a.character] || a.character, scene); }));
  for (const [id, a] of Object.entries(ep.scene.actors)) {
    const el = h('div', 'hit3d'); el.dataset.id = id; world.append(el);
    const [x, y, hh] = spot({ size: a.size || 1 }, a.at || [a.x, a.y, a.h]);
    const grp = new THREE.Group(); scene.add(grp);
    const A = actors[id] = { id, el, grp, character: a.character, base: a.pose || 'idle', size: a.size || 1, pos: { x, y, h: hh }, held: null, holder: null };
    if (a.character) {
      const C = loaded[id]; Object.assign(A, C);
      grp.add(C.obj);
      A.scale = heightAt(x, y, hh) / C.natural; grp.scale.setScalar(A.scale);
      grp.position.copy(groundAt(x, y));
      A.restYaw = (a.flip ? 1 : -1) * 0.5; A.yaw = A.restYaw; A.wantYaw = A.restYaw; grp.rotation.y = A.yaw;
      A.mixer = new THREE.AnimationMixer(C.obj); A.act = null; A.sitting = false;
      A.clap = clapFix(C.obj); A.offer = 0; A.offerW = 0;
      A.shadow = blob(); A.shadow.scale.setScalar(0.55); grp.add(A.shadow); A.shadow.position.y = 0.003;
      A.hips = C.B.hips; A.lookAt = new THREE.Vector3();
      chars.push(A); play(A, 'idle', { fade: 0 });
    } else {                                   // a prop (the apple)
      A.mesh = makeApple(); grp.add(A.mesh);
      const H = heightAt(x, y, hh); A.worldSize = H; grp.scale.setScalar(H); grp.position.copy(groundAt(x, y)).add(new THREE.Vector3(0, H * 0.5, 0));
      grp.visible = !a.hidden; A.prop = true; props.push(A);
    }
  }
  // tap zones from the place file (the bench is part of the picture)
  for (const [id, z] of Object.entries(ep.scene.zones || {})) {
    const [x, y, w, hh] = z.box, el = h('div', 'zone', { left: x + '%', top: y + '%', width: w + '%', height: hh + '%' });
    el.dataset.id = id; world.append(el); actors[id] = { el, zone: true };
  }
  wait.remove();

  // --- moves ------------------------------------------------------------------------------------------------
  function play(A, label, { once = false, then = null, fade = 0.3, speed = 1 } = {}) {
    const clip = A.clips[label]; if (!clip) return null;
    const n = A.mixer.clipAction(clip);
    n.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat); n.clampWhenFinished = once; n.timeScale = speed;
    if (A.act === n && !once) return n;
    n.reset().fadeIn(fade).play(); if (A.act && A.act !== n) A.act.fadeOut(fade);
    A.act = n; A.then = once ? then : null; A.onceAct = once ? n : null;
    return n;
  }
  for (const A of chars) A.mixer.addEventListener('finished', e => { if (A.onceAct === e.action && A.then) { const t = A.then; A.then = null; t(); } });
  const durOf = (A, label) => (A.clips[label]?.duration || 1) * 1000;

  // pose name (the 2D picture names) -> move + face
  const FACES = { happy: { happy: 1 }, surprised: { surprise: 1 }, thinking: { worry: 0.55 }, 'sit-eat': { happy: 0.6 }, 'sit-clap': { happy: 1 }, wave: { happy: 0.5 } };
  function setPose(A, name) {
    if (!A.character) return;
    A.base = name;
    const f = FACES[name] || {}; A.face.set?.({ happy: f.happy || 0, surprise: f.surprise || 0, worry: f.worry || 0 });
    A.offer = name === 'hold-out' || name === 'point' ? 1 : 0; A.pointing = name === 'point';
    const sitPose = name.startsWith('sit');
    if (sitPose) {
      A.wantYaw = 0;
      const loop = name === 'sit-eat' ? 'sit + drink/eat' : name === 'sit-clap' ? 'sit + clap' : 'sit (idle)';
      if (!A.sitting) { A.sitting = true; play(A, 'sit down', { once: true, then: () => { if (A.base.startsWith('sit')) play(A, loop); } }); }
      else play(A, loop);
      return;
    }
    if (A.sitting) {                           // stand up first
      A.sitting = false;
      play(A, 'stand up', { once: true, then: () => setPose(A, A.base) });
      return;
    }
    if (name === 'happy') { play(A, 'happy jump', { once: true, then: () => { if (A.base === 'happy') play(A, 'idle'); } }); return; }
    play(A, name === 'wave' ? 'wave' : 'idle');
  }

  function hop(A, kind) {
    if (!A.character || A.sitting) {           // sitting: a happy little bounce of the face only
      A.face.set?.({ happy: 1 }); return sleep(700).then(() => { const f = FACES[A.base] || {}; A.face.set?.({ happy: f.happy || 0 }); });
    }
    const label = kind === 'wiggle' ? 'nod / agree' : 'happy jump';
    return new Promise(res => {
      play(A, label, { once: true, fade: 0.2, then: () => { if (A.base === 'happy') play(A, 'idle'); else setPose(A, A.base); res(); } });
      setTimeout(res, Math.min(durOf(A, label), 2500));
    });
  }

  function walkTo(A, a) {
    const [x, y, hh] = spot(A, a.to), ms = a.ms || 1200;
    const from = A.grp.position.clone(), to = groundAt(x, y); A.pos = { x, y, h: hh };
    if (!A.character) { A.grp.position.copy(to); return Promise.resolve(); }
    const dist = from.distanceTo(to), keep = a.face === 'keep';
    if (dist < 1e-4) return Promise.resolve();
    A.wantYaw = Math.atan2(to.x - from.x, to.z - from.z);
    const speedH = dist / A.natural / A.scale / (ms / 1000);          // body heights per second
    if (A.sitting) A.sitting = false;
    const carry = a.walk === 'carry' && A.held; A.offer = carry ? 1 : 0; A.pointing = false;   // carrying: the paw stays out with the prop
    play(A, 'walk', { speed: Math.min(1.8, Math.max(0.6, speedH / 0.9)), fade: 0.2 });
    const t0 = performance.now();
    return new Promise(res => {
      A.walk = { from, to, t0, ms, done: () => {
        A.walk = null; if (!keep) A.wantYaw = A.restYaw;
        setPose(A, a.then || (carry ? 'hold-out' : 'idle')); res();
      } };
    });
  }

  // props held in a paw: placed every frame in front of the hand
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), fwd = new THREE.Vector3();
  const handOf = A => A.B.righthand, palm = (A, out) => {
    const hd = handOf(A); hd.getWorldPosition(out); A.B.rightforearm.getWorldPosition(tmpB);
    const along = out.clone().sub(tmpB).normalize();
    fwd.set(Math.sin(A.grp.rotation.y), 0, Math.cos(A.grp.rotation.y));
    return out.addScaledVector(along, A.natural * A.scale * 0.05).addScaledVector(fwd, A.natural * A.scale * 0.03);
  };
  function hold(P, H, size, ms) {
    const was = P.grp.visible, start = P.grp.position.clone();
    if (P.holder) P.holder.held = null;
    P.holder = H; H.held = P;
    const target = (size || 0.14) * 0.6 * H.natural * H.scale;      // world size of the prop in that paw
    if (!ms || !was) { P.grp.scale.setScalar(target); return Promise.resolve(); }
    const s0 = P.grp.scale.x, t0 = performance.now();
    P.flying = true;
    return new Promise(res => {
      P.fly = t => {      // arc from where it was to the new paw
        const k = Math.min(1, (t - t0) / ms), e = k * k * (3 - 2 * k);
        palm(H, tmpA); P.grp.position.lerpVectors(start, tmpA, e); P.grp.position.y += Math.sin(Math.PI * k) * H.natural * H.scale * 0.25;
        P.grp.scale.setScalar(s0 + (target - s0) * e);
        if (k >= 1) { P.fly = null; P.flying = false; res(); }
      };
    });
  }

  function act3d(a) {
    if (a.hold) return hold(actors[a.hold], actors[a.by], a.size, a.ms);
    const id = a.enter || a.move || a.show || a.hide || a.anim || a.pose, A = actors[id];
    if (!A) return Promise.resolve();
    if (a.pose) { setPose(A, a.to); return Promise.resolve(); }
    if (a.enter || a.move) return walkTo(A, a);
    if (a.show) {
      A.grp.visible = true; const s = A.grp.scale.x, t0 = performance.now();
      return new Promise(res => { A.pop = t => { const k = Math.min(1, (t - t0) / 650), o = k < 0.7 ? k / 0.7 * 1.3 : 1.3 - (k - 0.7) / 0.3 * 0.3; A.popK = o; if (k >= 1) { A.pop = null; A.popK = 1; res(); } }; A.baseS = s; });
    }
    if (a.hide) {
      const t0 = performance.now();
      return new Promise(res => { A.pop = t => { const k = Math.min(1, (t - t0) / 800); A.popK = k < 0.3 ? 1 + k / 0.3 * 0.15 : 1.15 * (1 - (k - 0.3) / 0.7); A.mesh.rotation.z = k * 0.6;
        if (k >= 1) { A.pop = null; A.popK = 1; A.grp.visible = false; A.mesh.rotation.z = 0; if (A.holder) { A.holder.held = null; A.holder = null; } res(); } }; });
    }
    if (a.anim) return hop(A, a.play);
    return Promise.resolve();
  }

  // --- talking: the speaker's mouth follows the recorded voice; the others turn their heads to the speaker -----
  let meter = null; try { meter = window.__mostikMeter ??= voiceMeter(player); addEventListener('pointerdown', () => meter.ac.resume(), { once: true }); meter.ac.resume(); } catch { meter = null; }
  let speaker = null;
  function talk(id, on) {
    const S = actors[id]?.character ? actors[id] : null;
    speaker = on ? S : (speaker === S ? null : speaker);
    for (const A of chars) {
      if (on && S && A !== S) { A.lookTarget = S; A.body.look?.(A.lookAt, true); }
      else { A.lookTarget = null; A.body.look?.(A.lookAt, false); }   // keep a target while the head turns back
    }
  }

  // --- frame loop ---------------------------------------------------------------------------------------------
  const clock = new THREE.Clock(); let raf = 0, flap = 0, lastW = 0, lastH = 0;
  const proj = new THREE.Vector3();
  function placeHit(A) {
    let top, bot, wide;
    if (A.character) {
      const H = A.natural * A.scale * (A.sitting ? 0.75 : 1);
      bot = A.grp.position.clone(); top = bot.clone().add(new THREE.Vector3(0, H, 0)); wide = 0.55;
    } else { const s = A.grp.scale.x * (A.popK ?? 1); bot = A.grp.position.clone().add(new THREE.Vector3(0, -s * 0.5, 0)); top = bot.clone().add(new THREE.Vector3(0, s, 0)); wide = 1; }
    const p0 = proj.copy(bot).project(cam), y0 = (1 - p0.y) * 50, x0 = (p0.x + 1) * 50;
    const p1 = proj.copy(top).project(cam), y1 = (1 - p1.y) * 50;
    let hh = Math.max(0.1, y0 - y1), ww = hh * wide * 9 / 16;
    if (A.prop) { const m = 9; if (hh < m) { const k = m / hh; hh = m; ww *= k; } }     // small props get a bigger tap area
    Object.assign(A.el.style, { left: x0 - ww / 2 + '%', top: (A.prop ? (y0 + y1) / 2 - hh / 2 : y1) + '%', width: ww + '%', height: hh + '%' });
  }
  let errs = 0;
  function frame() {
    if (!alive()) { dispose(); return; }
    raf = requestAnimationFrame(frame);
    try { step(); } catch (e) { if (errs++ < 3) console.error('story3d frame', e); }
  }
  function step() {
    const dt = Math.min(clock.getDelta(), 0.05), now = performance.now();
    const w = cv.clientWidth, hh = cv.clientHeight;     // resize only when the box changes (not every frame: that reallocates the GPU buffer)
    if (w && hh && (w !== lastW || hh !== lastH)) { lastW = w; lastH = hh; r.setSize(w, hh, false); cam.aspect = w / hh; cam.updateProjectionMatrix(); }
    let lvl = meter ? meter.level() : 0;
    if (speaker && (!player || player.paused)) { flap += dt * 9; lvl = 0.35 + 0.35 * Math.sin(flap); }   // no recorded file: flap the mouth
    for (const A of chars) {
      if (A.walk) {
        const k = Math.min(1, (now - A.walk.t0) / A.walk.ms); A.grp.position.lerpVectors(A.walk.from, A.walk.to, k);
        if (k >= 1) { A.walk.done(); }
      }
      let dy = A.wantYaw - A.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); A.yaw += dy * Math.min(1, dt * 7); A.grp.rotation.y = A.yaw;
      A.mixer.update(dt);
      let cw = 0; if (A.act && /clap/.test(A.act.getClip().name) && A.act.isRunning()) cw = A.act.getEffectiveWeight(); A.clap.update(cw);
      // hold-out / point: reach the right paw forward (and out to the side when pointing)
      A.offerW += (A.offer - A.offerW) * Math.min(1, dt * 5);
      if (A.offerW > 0.01) {
        const B = A.B, sh = B.rightarm.getWorldPosition(tmpA), Hh = A.natural * A.scale, yaw = A.grp.rotation.y;
        const f = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)), rt = new THREE.Vector3(-Math.cos(yaw), 0, Math.sin(yaw));
        const tgt = sh.clone().addScaledVector(f, Hh * (A.pointing ? 0.18 : 0.22)).addScaledVector(rt, Hh * (A.pointing ? 0.2 : 0.02)).add(new THREE.Vector3(0, -Hh * (A.pointing ? 0.0 : 0.06), 0));
        twoBone(B.rightarm, B.rightforearm, B.righthand, tgt, A.offerW);
      }
      if (A.lookTarget) A.lookTarget.B.head.getWorldPosition(A.lookAt);
      A.body.update(dt);
      A.face.update(dt, A === speaker ? lvl : 0);
      if (A.hips) { A.hips.getWorldPosition(tmpA); A.grp.worldToLocal(tmpA); A.shadow.position.x = tmpA.x; A.shadow.position.z = tmpA.z; }
    }
    for (const P of props) {
      if (P.fly) P.fly(now);
      else if (P.holder) palm(P.holder, P.grp.position);
      if (P.pop) P.pop(now);
      const s = P.holder || P.flying ? P.grp.scale.x : (P.baseS || P.grp.scale.x); if (P.pop || P.popK) P.mesh.scale.setScalar(P.popK ?? 1);
      P.mesh.rotation.y += dt * 0.6;
    }
    for (const A of Object.values(actors)) if (!A.zone) placeHit(A);
    r.render(scene, cam); 
  }
  function dispose() {
    cancelAnimationFrame(raf);
    for (const A of chars) A.mixer.stopAllAction();
    scene.traverse(o => { o.geometry?.dispose?.(); });
    r.dispose(); r.forceContextLoss?.();
  }
  raf = requestAnimationFrame(frame);

  return { is3d: true, stage, world, actors, cam: { x: 50, y: 50, s: 1 }, onTap: null, act3d, talk, setPose: (A, n) => setPose(A, n), dispose, three: { scene, cam, r, groundAt, heightAt } };
}
