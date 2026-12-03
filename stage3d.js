// Storybook look for 3D characters: soft room light, warm key light, cool rim light, gentle tone mapping,
// and a cheap soft blob shadow under each character (fine on phones, no shadow maps).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export function storybookLook(renderer, scene) {
  renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1.0;
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.6;
  scene.add(new THREE.HemisphereLight(0xfff4e6, 0x6b5a48, 0.7));
  const key = new THREE.DirectionalLight(0xffe7c7, 1.7); key.position.set(-1.5, 3, 2.5); scene.add(key);
  const rim = new THREE.DirectionalLight(0xcfe3ff, 1.4); rim.position.set(1.5, 2, -2.5); scene.add(rim);
  return { key, rim };
}

// Meshy splits the mesh along texture seams; each side got its own normal, so a grazing light drew thin bright lines
// along the seams. (Not the cause of the lines in Lina's hair after all: see padTextures.) Give every copy of a point the same smooth normal (bind pose; cheap, once at load).
export function smoothSeams(root) {
  root.traverse(o => {
    if (!o.isMesh || !o.geometry.index) return;
    const g = o.geometry, P = g.attributes.position, N = g.attributes.normal, idx = g.index; if (!N) return;
    const key = i => `${Math.round(P.getX(i) * 1e4)},${Math.round(P.getY(i) * 1e4)},${Math.round(P.getZ(i) * 1e4)}`;
    const ks = new Array(P.count), acc = new Map();
    for (let i = 0; i < P.count; i++) { const k = ks[i] = key(i); if (!acc.has(k)) acc.set(k, [0, 0, 0]); }
    for (let t = 0; t < idx.count; t += 3) {
      const i0 = idx.getX(t), i1 = idx.getX(t + 1), i2 = idx.getX(t + 2);
      const ax = P.getX(i1) - P.getX(i0), ay = P.getY(i1) - P.getY(i0), az = P.getZ(i1) - P.getZ(i0);
      const bx = P.getX(i2) - P.getX(i0), by = P.getY(i2) - P.getY(i0), bz = P.getZ(i2) - P.getZ(i0);
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;   // area-weighted
      for (const i of [i0, i1, i2]) { const s = acc.get(ks[i]); s[0] += nx; s[1] += ny; s[2] += nz; }
    }
    for (let i = 0; i < P.count; i++) { const s = acc.get(ks[i]), l = Math.hypot(s[0], s[1], s[2]) || 1; N.setXYZ(i, s[0] / l, s[1] / l, s[2] / l); }
    N.needsUpdate = true;
  });
}

// Meshy textures have light gaps between the UV islands. The smaller mipmap copies mix those gaps into the island
// edges, which drew thin light lines along the hair seams when the character is not close up. Fill every texel no
// triangle uses with the colour of the nearest used texel (multi-source BFS), once at load.
export function padTextures(root) {
  const uses = new Map();                       // texture -> meshes using it
  root.traverse(o => { if (!o.isMesh || !o.geometry.attributes.uv) return;
    for (const m of [].concat(o.material)) if (m?.map?.image?.width > 8) { if (!uses.has(m.map)) uses.set(m.map, []); uses.get(m.map).push(o); } });
  for (const [tex, meshes] of uses) {
    const img = tex.image, W = img.width, H = img.height;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const x = cv.getContext('2d', { willReadFrequently: true });
    // mask: rasterise every UV triangle (slightly fattened by the stroke so edge texels count as used)
    x.fillStyle = x.strokeStyle = '#fff'; x.lineWidth = 1.5; x.lineJoin = 'round';
    const fy = tex.flipY ? (v => (1 - v) * H) : (v => v * H);
    for (const o of meshes) { const uv = o.geometry.attributes.uv, idx = o.geometry.index, n = idx ? idx.count : uv.count;
      x.beginPath();
      for (let t = 0; t < n; t += 3) for (let k = 0; k < 3; k++) { const i = idx ? idx.getX(t + k) : t + k, px = uv.getX(i) * W, py = fy(uv.getY(i));
        k ? x.lineTo(px, py) : x.moveTo(px, py); if (k === 2) x.closePath(); }
      x.fill(); x.stroke(); }
    const mask = x.getImageData(0, 0, W, H).data;
    x.clearRect(0, 0, W, H); x.drawImage(img, 0, 0); const id = x.getImageData(0, 0, W, H), d = id.data;
    const src = new Int32Array(W * H).fill(-1), q = new Int32Array(W * H); let qh = 0, qt = 0;
    for (let p = 0; p < W * H; p++) if (mask[p * 4] > 127) { src[p] = p; q[qt++] = p; }
    if (!qt) continue;
    while (qh < qt) { const p = q[qh++], px = p % W;
      for (const nb of [px > 0 ? p - 1 : -1, px < W - 1 ? p + 1 : -1, p - W, p + W]) if (nb >= 0 && nb < W * H && src[nb] < 0) { src[nb] = src[p]; q[qt++] = nb; } }
    for (let p = 0; p < W * H; p++) if (src[p] !== p) { const s = src[p] * 4, t = p * 4; d[t] = d[s]; d[t + 1] = d[s + 1]; d[t + 2] = d[s + 2]; d[t + 3] = d[s + 3]; }
    x.putImageData(id, 0, 0);
    // The islands are packed so tightly (hair next to skin and coat) that even with the gaps filled, the smaller
    // mipmap copies still mix those colours into the hair: thin orange/yellow squiggles once she is a bit away from
    // the camera (seen in the lesson; unlit + mipmaps showed them, unlit without mipmaps did not). So no mipmaps for
    // character textures: plain linear filtering. Characters are never tiny on screen, and faces look sharper this way.
    tex.image = cv; tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
  }
}

let blobTex = null;
export function blobShadow(obj, size) {
  if (!blobTex) {
    const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
    const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(40,25,10,.55)'); g.addColorStop(0.5, 'rgba(40,25,10,.28)'); g.addColorStop(1, 'rgba(40,25,10,0)');
    x.fillStyle = g; x.fillRect(0, 0, 128, 128); blobTex = new THREE.CanvasTexture(c); blobTex.colorSpace = THREE.SRGBColorSpace;
  }
  const box = new THREE.Box3().setFromObject(obj), w = size ?? Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * 1.1;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 0.8), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = box.min.y + 0.002; m.renderOrder = -1;
  let hips = null; obj.traverse(o => { if (o.isBone && /^hips$/i.test(o.name)) hips = o; });
  const p = new THREE.Vector3(), base = hips ? hips.getWorldPosition(new THREE.Vector3()).y - box.min.y : 1;
  m.update = () => {             // follow the hips; shrink and fade a little when he jumps
    if (!hips) return; hips.getWorldPosition(p); m.position.x = p.x; m.position.z = p.z;
    const up = Math.max(0, p.y - box.min.y - base) / base, k = 1 / (1 + up * 2.5);
    m.scale.setScalar(k); m.material.opacity = k;
  };
  return m;
}
