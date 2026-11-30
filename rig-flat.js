// OLD stiff cut-out rig (kept for compare.html). The live player uses rig.js (bendy mesh rig).
// An actor A needs: A.rig (from buildRig), A.walking (bool), A.held (truthy while carrying a prop),
// optional A.speedH = walking speed in actor heights per second (sets the step rate so feet don't slide).
// animRig() is called every frame; it returns true when the rig is visible (so the caller can re-place props).
// Layers share the pose canvas; each turns around its pivot. One rAF loop drives walk, carry, breathing and head tilt.
export function buildRig(R, flip) {
  const el = document.createElement('div'), layers = {};
  el.className = 'rig'; el.style.opacity = 0;
  for (const L of R.layers) {
    const im = new Image(); im.src = L.src; im.alt = ''; im.draggable = false;
    im.style.transformOrigin = `${L.pivot[0] * 100}% ${L.pivot[1] * 100}%`;
    layers[L.id] = { el: im, L }; el.append(im);
    Object.values(L.swap || {}).forEach(s => { new Image().src = s; });
  }
  return { R, el, layers, on: false, flip, phase: 0, wk: 0, carry: 0, mouth: false, blink: false, last: null, pose: {} };
}
export function rigHand(A) {   // carried-prop point after the near arm's current rotation (canvas 0..1)
  const g = A.rig, L = g.layers.arm_near.L, p = g.pose.arm_near || { a: 0, y: 0 };
  const [cx, cy] = L.pivot, [hx, hy] = g.R.hand, r = p.a * Math.PI / 180, ar = g.R.aspect;
  const dx = (hx - cx) * ar, dy = hy - cy;               // rotate in real proportions, not in 0..1 units
  return [cx + (dx * Math.cos(r) - dy * Math.sin(r)) / ar, cy + dx * Math.sin(r) + dy * Math.cos(r) + p.y / 100];
}
export function animRig(A, t) {
  const g = A.rig; if (!g.on) return false;
  const dt = g.last == null ? 0 : Math.min(0.05, t - g.last); g.last = t;
  const m = { cycle: 0.62, stride: 20, waddle: 2, lift: 2, carry: 40, ...g.R.motion };
  g.wk += ((A.walking ? 1 : 0) - g.wk) * Math.min(1, dt * 7);          // ease into / out of walking
  g.carry += ((A.held ? 1 : 0) - g.carry) * Math.min(1, dt * 6);
  // steps match the ground speed (no sliding feet): one cycle = 2 steps = 4 * legLen * sin(stride) actor heights
  const cycle = A.speedH > 0 ? Math.min(1.0, Math.max(0.42, 4 * g.R.legLen * Math.sin(m.stride * Math.PI / 180) / A.speedH)) : m.cycle;
  if (A.walking || g.wk > 0.02) g.phase += dt * 2 * Math.PI / cycle;
  const k = g.wk, ph = g.phase, D = Math.PI / 180;
  const th = m.stride * k * Math.sin(ph);                                // leg swing (deg); + = forward
  const drop = g.R.legLen * (1 - Math.cos(th * D)) * 100;               // keep both feet on the ground
  const up = -k * 0.7 * (1 + Math.cos(2 * ph)) / 2;                    // highest when the legs pass
  const br = (1 - k) * 0.35 * Math.sin(t * 2.2);                        // breathing
  const sway = (1 - k) * 1.5 * Math.sin(t * 1.1);
  const tilt = (1 - k) * 1.6 * Math.sin(t * 0.7 + 1) - k * 2 * Math.sin(ph);
  const armSwing = 0.9 * th * (1 - g.carry), carryA = m.carry * g.carry;
  const P = g.pose = {
    leg_near: { a: th, y: drop - k * m.lift * Math.max(0, Math.cos(ph)) },
    leg_far: { a: -th, y: drop - k * m.lift * Math.max(0, -Math.cos(ph)) },
    body: { a: 0, y: drop + up + br },
    head: { a: tilt, y: drop + up + br * 1.4 },
    arm_near: { a: -armSwing + sway + carryA, y: drop + up + br },
    arm_far: { a: armSwing - sway + carryA * 0.35, y: drop + up + br },
  };
  for (const [id, p] of Object.entries(P)) if (g.layers[id]) g.layers[id].el.style.transform = `translateY(${p.y.toFixed(3)}%) rotate(${p.a.toFixed(2)}deg)`;
  g.el.style.transform = `${g.flip ? 'scaleX(-1) ' : ''}rotate(${(m.waddle * k * Math.sin(ph)).toFixed(2)}deg)`;
  return true;
}
