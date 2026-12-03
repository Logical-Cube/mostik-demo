// Small two-bone IK for Meshy arms, used to fix moves made for slimmer bodies (e.g. clapping hands that
// never meet on a round character). Runs after mixer.update(), before body.update().
import * as THREE from 'three';

const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3();
const nb = new THREE.Vector3(), q = new THREE.Quaternion(), pq = new THREE.Quaternion(), wq = new THREE.Quaternion();

// turn `bone` (in world space) so the direction from it to `from` points to `to`
function aim(bone, from, to) {
  bone.getWorldPosition(a);
  const d0 = from.clone().sub(a).normalize(), d1 = to.clone().sub(a).normalize();
  q.setFromUnitVectors(d0, d1); bone.getWorldQuaternion(wq); bone.parent.getWorldQuaternion(pq);
  bone.quaternion.copy(pq.invert().multiply(q.multiply(wq))); bone.updateWorldMatrix(false, true);
}

// move the end of upper -> lower -> end to `target`, keeping the elbow on the side it bends to now
export function twoBone(upper, lower, end, target, w = 1) {
  upper.updateWorldMatrix(true, true);
  upper.getWorldPosition(a); lower.getWorldPosition(b); end.getWorldPosition(c);
  const t = c.clone().lerp(target, w);
  const l1 = a.distanceTo(b), l2 = b.distanceTo(c), d = Math.min(Math.max(a.distanceTo(t), Math.abs(l1 - l2) + 1e-4), l1 + l2 - 1e-4);
  u.subVectors(t, a).normalize();
  v.subVectors(b, a); v.addScaledVector(u, -v.dot(u)); if (v.lengthSq() < 1e-10) v.set(0, -1, 0); v.normalize();
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  nb.copy(a).addScaledVector(u, x).addScaledVector(v, h);
  aim(upper, b.clone(), nb);
  lower.getWorldPosition(b); end.getWorldPosition(c);
  aim(lower, c.clone(), t);
}

// clap fix: keep the move's rhythm but squeeze the hands' distance so the closest moment is a touch
export function clapFix(root, opt = {}) {
  const B = {}; root.traverse(o => { if (o.isBone) B[o.name.toLowerCase()] = o; });
  const L = ['leftarm', 'leftforearm', 'lefthand'].map(k => B[k]), R = ['rightarm', 'rightforearm', 'righthand'].map(k => B[k]);
  if ([...L, ...R].some(x => !x)) return { update() {} };
  const contact = opt.contact ?? 0.085, pl = new THREE.Vector3(), pr = new THREE.Vector3(), m = new THREE.Vector3();
  let dMin = Infinity, dMax = 0;
  return {
    update(w) {                        // w = how much the clap move is playing (0..1)
      if (w < 0.01) { dMin = Infinity; dMax = 0; return; }
      L[2].getWorldPosition(pl); R[2].getWorldPosition(pr);
      const d = pl.distanceTo(pr); dMin = Math.min(dMin, d); dMax = Math.max(dMax, d);
      const span = Math.max(1e-3, dMax - dMin);
      // closest -> contact, widest -> a bit narrower than before, linear in between
      const want = contact + (d - dMin) / span * Math.max(0, dMax * 0.8 - contact);
      if (want >= d) return;
      m.addVectors(pl, pr).multiplyScalar(0.5);
      const dir = pr.clone().sub(pl).normalize();
      twoBone(L[0], L[1], L[2], m.clone().addScaledVector(dir, -want / 2), w);
      twoBone(R[0], R[1], R[2], m.clone().addScaledVector(dir, want / 2), w);
    },
  };
}
