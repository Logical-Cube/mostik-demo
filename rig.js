// Mostik bendy puppet rig. Data: assets/rig/<char>.json (built by tools/build_rig.py).
// Each part is a soft mesh drawn with WebGL: legs bend at the knee, arms at the elbow, the body squashes,
// stretches and leans, the head and the coat hem lag behind (springs). Same canvas as the still poses,
// so the player can cross-fade between rig and pose with no jump.
// An actor A needs: A.rig (from buildRig), A.walking (bool), A.held (truthy while carrying a prop),
// optional A.speedH = walking speed in actor heights per second (sets the step rate so feet don't slide).
// animRig() is called every frame; it returns true when the rig is visible (so the caller can re-place props).
const ANKLE = 0.8, D = Math.PI / 180, PX = 0.4, PY = 0.15;   // canvas padding around the pose box (limbs may reach out)
export const MOTION = { cycle: 0.62, stride: 20, waddle: 2, lift: 0.6, carry: 40, knee: 38, elbow: 22, heel: 8, toe: 20, eat: [80, 122], clap: [40, 80, 5, 60], squash: 0.025, lean: 3, hem: 0.5, jiggle: 1, bend: 0.5, head: 1, armSwing: 0.75, farCarry: [0.12, 0.4] };

export function buildRig(R, flip) {
  const el = document.createElement('div');
  el.className = 'rig'; el.style.opacity = 0;
  const cv = document.createElement('canvas');
  cv.style.cssText = `position:absolute;left:${-PX * 100}%;top:${-PY * 100}%;width:${(1 + 2 * PX) * 100}%;height:${(1 + 2 * PY) * 100}%;pointer-events:none`;
  el.append(cv);
  const g = { R, el, cv, layers: {}, on: false, flip, phase: 0, wk: 0, carry: 0, last: null, pose: {}, xf: {}, gl: null,
    sp: { hy: 0, hv: 0, jy: 0, jv: 0, tr: 0, tv: 0 } };
  for (const L of R.layers) {
    const ly = { L, cur: L.src };
    ly.el = { get src() { return ly.cur; }, set src(v) { ly.cur = v; } };   // head swap: same API as the old <img>
    g.layers[L.id] = ly;
  }
  g.ready = setup(g).catch(e => console.warn('rig', e));
  return g;
}

// ---------- loading: textures, part shapes (bbox, foot, hand tip), meshes ----------
const loadImg = src => new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = src; });
async function setup(g) {
  const R = g.R, ar = R.aspect, srcs = new Set();
  for (const L of R.layers) { srcs.add(L.src); Object.values(L.swap || {}).forEach(s => srcs.add(s)); }
  const imgs = {}; await Promise.all([...srcs].map(async s => { imgs[s] = await loadImg(s); }));
  const opt = { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: !!window.RIG_DEBUG };   // RIG_DEBUG: canvases can be read back
  const gl = g.cv.getContext('webgl2', opt) || g.cv.getContext('webgl', opt);
  if (!gl) throw new Error('no WebGL');
  g.gl = gl; g.gl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
  const vs = `attribute vec2 p; attribute vec2 t; attribute float al; varying vec2 v; varying float va; uniform vec2 pad;
    void main(){ v=t; va=al; vec2 q=(p+pad)/(1.0+2.0*pad); gl_Position=vec4(q.x*2.0-1.0, 1.0-q.y*2.0, 0.0, 1.0); }`;
  const fs = `precision mediump float; varying vec2 v; varying float va; uniform sampler2D s; void main(){ gl_FragColor=texture2D(s,v)*va; }`;
  const sh = (type, src) => { const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); return o; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr);
  gl.useProgram(pr); g.loc = { p: gl.getAttribLocation(pr, 'p'), t: gl.getAttribLocation(pr, 't'), a: gl.getAttribLocation(pr, 'al') };
  gl.uniform2f(gl.getUniformLocation(pr, 'pad'), PX, PY);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  g.tex = {};
  for (const [s, im] of Object.entries(imgs)) {
    const tx = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tx);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (g.gl2) { gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); }
    else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    g.tex[s] = tx;
  }
  for (const ly of Object.values(g.layers)) {
    const L = ly.L, sh = shape([L.src, ...Object.values(L.swap || {})].map(s => imgs[s]), L.pivot, ar);
    Object.assign(ly, sh);
    if (L.id.startsWith('leg')) ly.bone = bone(L.pivot, sh.foot, ar, R.motion?.kneeAt ?? 0.5);
    if (L.id.startsWith('arm')) ly.bone = bone(L.pivot, sh.tip, ar);
    ly.mesh = mesh(sh.box, ar, L.id === 'body' ? 44 : 34);
    if (ly.bone) {   // position along the limb (0 = joint, 1 = tip) per vertex
      const r = ly.mesh.rest, B = ly.bone; ly.sv = new Float32Array(r.length / 2);
      for (let i = 0; i < r.length; i += 2) ly.sv[i / 2] = (((r[i] - L.pivot[0]) * ar) * B.dir[0] + (r[i + 1] - L.pivot[1]) * B.dir[1]) / B.len;
    }
    ly.buf = gl.createBuffer(); ly.ibuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ly.ibuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ly.mesh.idx, gl.STATIC_DRAW);
  }
  g.ok = true;
}
function shape(ims, piv, ar) {   // bbox (union of swaps), lowest point (foot), farthest point from the pivot (hand tip)
  const W = 220, H = Math.round(W / ar), c = document.createElement('canvas'); c.width = W; c.height = H;
  const x2 = c.getContext('2d', { willReadFrequently: true });
  let x0 = W, y0 = H, x1 = 0, y1 = 0, tip = null, best = -1, foot = null;
  ims.forEach((im, n) => {
    x2.clearRect(0, 0, W, H); x2.drawImage(im, 0, 0, W, H);
    const a = x2.getImageData(0, 0, W, H).data;
    let low = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (a[(y * W + x) * 4 + 3] > 60) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); low = Math.max(low, y);
      if (n === 0) { const d = Math.hypot((x / W - piv[0]) * ar, y / H - piv[1]); if (d > best) { best = d; tip = [x / W, y / H]; } }
    }
    if (n === 0) {   // foot = middle of the bottom few rows
      let sx = 0, k = 0;
      for (let y = Math.max(0, low - 6); y <= low; y++) for (let x = 0; x < W; x++) if (a[(y * W + x) * 4 + 3] > 60) { sx += x; k++; }
      foot = [sx / Math.max(1, k) / W, low / H];
    }
  });
  const m = 3;   // margin in sample pixels
  return { box: [Math.max(0, (x0 - m) / W), Math.max(0, (y0 - m) / H), Math.min(1, (x1 + m + 1) / W), Math.min(1, (y1 + m + 1) / H)], tip, foot };
}
function bone(piv, end, ar, kf = 0.5) {   // middle joint at kf of the way; axis in real proportions
  const dx = (end[0] - piv[0]) * ar, dy = end[1] - piv[1], len = Math.hypot(dx, dy) || 1e-3;
  const at = f => [piv[0] + (end[0] - piv[0]) * f, piv[1] + (end[1] - piv[1]) * f];
  return { len, dir: [dx / len, dy / len], mid: at(kf), ank: at(ANKLE), kf };
}
function mesh([x0, y0, x1, y1], ar, per) {   // grid over the part's box, ~per cells per actor height
  const nx = Math.max(3, Math.round((x1 - x0) * ar * per)), ny = Math.max(3, Math.round((y1 - y0) * per));
  const rest = new Float32Array((nx + 1) * (ny + 1) * 2), idx = new Uint16Array(nx * ny * 6);
  let i = 0, j = 0;
  for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) { rest[i++] = x0 + (x1 - x0) * x / nx; rest[i++] = y0 + (y1 - y0) * y / ny; }
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const a = y * (nx + 1) + x, b = a + 1, c = a + nx + 1, d = c + 1;
    idx.set([a, b, c, b, d, c], j); j += 6;
  }
  return { rest, idx, out: new Float32Array(rest.length / 2 * 5) };   // out = interleaved pos, uv, alpha
}

// ---------- deformers (all in 0..1 canvas units; rotations done in real proportions) ----------
function rot(x, y, cx, cy, a, ar) {
  const c = Math.cos(a * D), s = Math.sin(a * D), dx = (x - cx) * ar, dy = y - cy;
  return [cx + (dx * c - dy * s) / ar, cy + dx * s + dy * c];
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function limb(ly, a1, a2, ar, a3 = 0) {   // turns at the pivot, the middle joint (knee/elbow) and the ankle; soft blends
  const [px, py] = ly.L.pivot, B = ly.bone, [mx, my] = B.mid, [nx, ny] = B.ank;
  return (x, y) => {
    const s = (((x - px) * ar) * B.dir[0] + (y - py) * B.dir[1]) / B.len;
    const w = smooth(B.kf - 0.14, B.kf + 0.14, s);
    const q1 = rot(x, y, px, py, a1, ar);
    if (w <= 0) return q1;
    let r = rot(x, y, mx, my, a2, ar), q2 = rot(r[0], r[1], px, py, a1, ar);
    let X = q1[0] + (q2[0] - q1[0]) * w, Y = q1[1] + (q2[1] - q1[1]) * w;
    const w3 = a3 ? smooth(ANKLE - 0.07, ANKLE + 0.05, s) : 0;
    if (w3 > 0) {
      r = rot(x, y, nx, ny, a3, ar); r = rot(r[0], r[1], mx, my, a2, ar); const q3 = rot(r[0], r[1], px, py, a1, ar);
      X += (q3[0] - X) * w3; Y += (q3[1] - Y) * w3;
    }
    return [X, Y];
  };
}
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const bump = (p, c, w) => Math.exp(-(wrap(p - c) ** 2) / w);

// ---------- animation ----------
function spring(sp, k, v, target, dt, stiff, damp) {   // damped spring, returns nothing (updates sp[k])
  if (!dt) return;
  const n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
  for (let i = 0; i < n; i++) { sp[v] += (stiff * (target - sp[k]) - damp * sp[v]) * h; sp[k] += sp[v] * h; }
}
export function rigHand(A) {   // carried-prop point after the near arm's current bend (canvas 0..1)
  const g = A.rig, f = g.xf.arm_near;
  return f ? f(g.R.hand[0], g.R.hand[1]) : g.R.hand;
}
export function animRig(A, t) {
  const g = A.rig; if (!g.on || !g.ok) return false;   // not visible, or textures still loading
  const dt = g.last == null ? 0 : Math.min(0.05, t - g.last); g.last = t;
  const R = g.R, ar = R.aspect, m = { ...MOTION, ...R.motion };
  const bz = m.bend;                                                     // one knob for all the rubbery parts (0 = stiff, 1 = full)
  for (const key of ['knee', 'elbow', 'heel', 'toe', 'squash', 'lean', 'hem', 'jiggle']) m[key] *= bz;
  g.wk += ((A.walking ? 1 : 0) - g.wk) * Math.min(1, dt * 7);          // ease into / out of walking
  g.carry += ((A.held ? 1 : 0) - g.carry) * Math.min(1, dt * 6);
  // steps match the ground speed (no sliding feet): one cycle = 2 steps = 4 * legLen * sin(stride) actor heights
  const cycle = A.speedH > 0 ? Math.min(1.0, Math.max(0.42, 4 * R.legLen * Math.sin(m.stride * D) / A.speedH)) : m.cycle;
  if (A.walking || g.wk > 0.02) g.phase += dt * 2 * Math.PI / cycle;
  // sitting: g.sitT (0/1) is set by the player; g.sit moves there in ~0.65 s; se = eased, sb = bump mid-way
  const st = { thigh: 85, knee: -85, foot: 0, back: 1, lean: 14, tilt: 0, arm: 0, elbow: 0, farArm: 0, farElbow: 0, fold: 0.7, time: 0.65, ...(m.sit || {}) };
  const sitWant = A.walking ? 0 : (g.sitT || 0);
  g.sit = (g.sit ?? sitWant) + Math.sign(sitWant - (g.sit ?? sitWant)) * Math.min(Math.abs(sitWant - (g.sit ?? sitWant)), dt / st.time);
  const se = g.sit * g.sit * (3 - 2 * g.sit), sb = Math.sin(Math.PI * g.sit);
  g.front = smooth(0.5, 0.75, g.sit);                                    // legs drawn over the lap once mostly seated
  const hipY = g.layers.leg_near?.L.pivot[1] ?? 0.8;
  // gestures (g.act = 'eat' | 'clap'): eat lifts the paw (and the held prop) to the mouth, clap pats both hands
  g.eatW = (g.eatW || 0) + ((g.act === 'eat' ? 1 : 0) - (g.eatW || 0)) * Math.min(1, dt * 6);
  g.clapW = (g.clapW || 0) + ((g.act === 'clap' ? 1 : 0) - (g.clapW || 0)) * Math.min(1, dt * 6);
  const ew = g.eatW, cw = g.clapW, gest = Math.max(ew, cw), pat = 0.5 + 0.5 * Math.sin(t * 15), chew = Math.sin(t * 9);
  const k = g.wk, ph = g.phase, cr = g.carry, sp = g.sp;
  // legs: thigh swings; the knee folds while the leg swings forward (lifts the foot), stays almost straight on the ground
  const legs = {};
  for (const [id, off] of [['leg_near', 0], ['leg_far', Math.PI]]) {
    const p = ph + off, th = m.stride * k * Math.sin(p), sw = Math.max(0, Math.cos(p));
    const knee = -k * (m.knee * Math.pow(sw, 1.6) + 4 * Math.max(0, -Math.cos(p)) * Math.max(0, Math.sin(p)));
    const a = th + 0.25 * -knee * sw;
    // foot angle to the ground (+ = toes up): heel strike just before contact, flat while standing, toe-off at the back
    const F = k * (m.heel * bump(p, 1.35, 0.25) - m.toe * bump(p, 4.75, 0.35));
    const flat = 1 - 0.55 * Math.pow(sw, 2);                            // swinging foot only half follows the ground
    const as = a + se * st.thigh, bs = knee + se * st.knee;
    legs[id] = { a: as, b: bs, c: (F + se * st.foot - (as + bs)) * flat, lift: k * m.lift * sw };
  }
  const thN = m.stride * k * Math.sin(ph);
  const drop = R.legLen * (1 - Math.cos(thN * D)) * 100;                // stance leg straight: hips drop when legs are apart
  const up = -k * 0.7 * (1 + Math.cos(2 * ph)) / 2;                    // highest when the legs pass
  const br = (1 - k) * Math.sin(t * 2.2);                               // breathing (-1..1)
  // seated hips: lower and move back by the folded legs' geometry, so the feet stay on the ground
  const LN = g.layers.leg_near?.bone?.len || R.legLen, ta = se * st.thigh * D, tb = (st.thigh + st.knee) * se * D;
  const KF = g.layers.leg_near?.bone?.kf ?? 0.5, L1 = LN * KF, L2 = LN - L1;
  const sitY = (LN - L1 * Math.cos(ta) - L2 * Math.cos(tb)) * 100;              // % of canvas height
  const sitX = st.back * (L1 * Math.sin(ta) + L2 * Math.sin(tb)) / ar;           // canvas width units, + = back
  const bodyY = drop + up + sitY;
  spring(sp, 'hy', 'hv', bodyY, dt, 260, 16);                           // head rides behind the body bob
  spring(sp, 'jy', 'jv', bodyY, dt, 420, 11);                           // belly jiggle
  spring(sp, 'tr', 'tv', k, dt, 60, 7);                                 // coat trails behind when starting / stopping
  const jel = (bodyY - sp.jy) * 0.012 * m.jiggle;
  const q = k * m.squash * Math.cos(2 * ph) + 0.006 * br - jel - 0.02 * se;         // + = stretch (legs passing), - = squash (contact)
  const sy = 1 + q, sx = 1 - q * 0.8;
  const lean = (m.lean * k + 0.4 * bz * k * Math.sin(2 * ph - 0.8) + st.lean * sb + st.tilt * se) * D;   // + lean forward to sit / stand     // forward lean, rocks a little each step
  const hemX = m.hem * (0.012 * k * Math.sin(2 * ph - 1.4) + 0.03 * (k - sp.tr));
  const body = g.layers.body, [bx, by] = body.L.pivot, bb = body.box, hem0 = bb[1] + (bb[3] - bb[1]) * 0.62;
  const B = (x, y) => {
    const yf = y > hipY ? hipY + (y - hipY) * (1 - st.fold * se) : y;   // seated: coat / bottom folds up onto the lap
    let X = bx + (x - bx) * sx + sitX, Y = by + (yf - by) * sy;
    X -= Math.tan(lean) * (by - Y) / ar;                               // shear = bend forward from the feet up
    if (y > hem0) { const w = (y - hem0) / (bb[3] - hem0); X += hemX * w * w / ar; }
    return [X, Y + (bodyY + 0.35 * br) / 100];
  };
  const ride = (ly, f, extraY = 0) => {   // parts attached to the body follow its squash / lean at their pivot
    const [px, py] = ly.L.pivot, [qx, qy] = B(px, py), dx = qx - px, dy = qy - py + extraY / 100;
    return (x, y) => { const r = f(x, y); return [r[0] + dx, r[1] + dy]; };
  };
  // arms: swing against the legs; elbows trail and fold; carrying lifts the forearm
  const armSwing = m.armSwing * thN * (1 - cr), sway = (1 - k) * 1.5 * Math.sin(t * 1.1);
  const lagSwing = m.armSwing * m.stride * k * Math.sin(ph - 0.9) * (1 - cr);
  // head: stays almost locked to the body (a slow small idle tilt, a hint of nod while walking, no rubbery lag)
  const tilt = m.head * ((1 - k) * 0.7 * Math.sin(t * 0.7 + 1) - k * 0.5 * Math.sin(ph) + lean / D * 0.15);
  const P = g.pose = {
    leg_far: legs.leg_far, leg_near: legs.leg_near,
    arm_near: { a: -armSwing + sway + m.carry * cr * 0.55 * (1 - ew) + se * st.arm * (1 - gest) + ew * m.eat[0] + cw * m.clap[0], b: k * (m.elbow * 0.4 + 0.5 * Math.max(0, -lagSwing)) + (1 - k) * 1.5 * Math.sin(t * 1.1 + 0.6) + m.carry * cr * 0.9 * (1 - ew) + se * st.elbow * (1 - gest) + ew * (m.eat[1] + 6 * chew) + cw * (m.clap[1] + 25 * pat) },
    arm_far: { a: armSwing - sway + m.carry * cr * m.farCarry[0] + se * st.farArm * (1 - gest) + ew * 8 + cw * m.clap[2], b: k * (m.elbow * 0.4 + 0.5 * Math.max(0, lagSwing)) + m.carry * cr * m.farCarry[1] + se * st.farElbow * (1 - gest) + ew * 15 + cw * (m.clap[3] + 25 * pat) },
    head: { a: tilt - 3 * ew * m.head + 0.4 * cw * Math.sin(t * 15) * m.head },
  };
  const xf = g.xf = {};
  for (const id of ['leg_far', 'leg_near']) {
    const ly = g.layers[id]; if (!ly?.bone) continue;
    const f = limb(ly, P[id].a, P[id].b, ar, P[id].c), dy = (drop + sitY - P[id].lift) / 100;
    xf[id] = (x, y) => { const r = f(x, y); return [r[0] + sitX, r[1] + dy]; };
  }
  for (const id of ['arm_far', 'arm_near']) { const ly = g.layers[id]; if (ly?.bone) xf[id] = ride(ly, limb(ly, P[id].a, P[id].b, ar)); }
  const hd = g.layers.head;
  xf.head = ride(hd, (x, y) => rot(x, y, hd.L.pivot[0], hd.L.pivot[1], P.head.a, ar), (sp.hy - bodyY) * 0.15 * bz * m.head + 0.25 * br);
  xf.body = B;
  draw(g);
  g.el.style.transform = `${g.flip ? 'scaleX(-1) ' : ''}rotate(${(m.waddle * k * Math.sin(ph)).toFixed(2)}deg)`;
  return true;
}
function draw(g) {
  const gl = g.gl; if (!g.ok) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.round(g.cv.clientWidth * dpr), h = Math.round(g.cv.clientHeight * dpr);
  if (!w || !h) return;
  if (g.cv.width !== w || g.cv.height !== h) { g.cv.width = w; g.cv.height = h; }
  gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  const front = g.front || 0, legsFront = () => {   // seated: thighs come over the lap, fading in from the hip
    if (front < 0.01) return;
    for (const id of ['leg_far', 'leg_near']) { const ly = g.layers[id]; if (ly?.sv) layer(g, ly, i => front * smooth(0.12, 0.3, ly.sv[i])); }
  };
  let done = false;
  for (const L of g.R.layers) {
    if (L.id === 'arm_near' && !done) { legsFront(); done = true; }
    layer(g, g.layers[L.id]);
  }
  if (!done) legsFront();
}
function layer(g, ly, alpha) {
  const gl = g.gl, f = g.xf[ly.L.id], M = ly.mesh; if (!f || (g.only && !g.only.has(ly.L.id))) return;
  const r = M.rest, o = M.out;
  for (let i = 0, j = 0, n = 0; i < r.length; i += 2, j += 5, n++) {
    const p = f(r[i], r[i + 1]); o[j] = p[0]; o[j + 1] = p[1]; o[j + 2] = r[i]; o[j + 3] = r[i + 1]; o[j + 4] = alpha ? alpha(n) : 1;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, ly.buf); gl.bufferData(gl.ARRAY_BUFFER, o, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(g.loc.p); gl.vertexAttribPointer(g.loc.p, 2, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(g.loc.t); gl.vertexAttribPointer(g.loc.t, 2, gl.FLOAT, false, 20, 8);
  gl.enableVertexAttribArray(g.loc.a); gl.vertexAttribPointer(g.loc.a, 1, gl.FLOAT, false, 20, 16);
  gl.bindTexture(gl.TEXTURE_2D, g.tex[ly.cur] || g.tex[ly.L.src]);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ly.ibuf);
  gl.drawElements(gl.TRIANGLES, M.idx.length, gl.UNSIGNED_SHORT, 0);
}
