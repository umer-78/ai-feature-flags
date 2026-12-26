// The hero's scene: a thousand of the rollout's users, each placed by the bucket its id hashes to, so the new
// version spreads outward from the middle and never skips back and forth. A head lifts when that user asks
// something, and flashes red when the new version gets wrong what the old one got right.
export default function crowd(s) {
  const { THREE, live, night, lite, root, tick, label, plain, mesh, tilt, pick, A, B, BAD, GOOD } = s, phone = innerWidth < 760;
  tilt(phone ? 0.95 : 0.8);
  const N = (live.users || []).length;
  if (!N) return;
  const order = live.users.map((b, i) => [b, i]).sort((x, y) => x[0] - y[0]), place = new Array(N), R = 4.3;
  order.forEach(([, i], k) => { const r = R * Math.sqrt((k + 0.6) / N), a = k * 2.399963; place[i] = [Math.cos(a) * r, Math.sin(a) * r, r]; });
  const old = new THREE.Color(night ? '#444a78' : '#7f7cab'), fresh = A.clone(), red = BAD.clone(), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), P = new THREE.Vector3(), c = new THREE.Color();
  const body = plain(new THREE.InstancedMesh(new THREE.CylinderGeometry(0.045, 0.062, 0.22, lite ? 7 : 12), new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.1 }), N));
  const head = plain(new THREE.InstancedMesh(new THREE.SphereGeometry(0.052, lite ? 8 : 14, lite ? 6 : 10), new THREE.MeshBasicMaterial(), N));
  for (const m of [body, head]) { m.frustumCulled = false; root.add(m); }
  body.castShadow = true;
  const room = plain(mesh(new THREE.BoxGeometry(R * 2, 0.5, R * 2), old));      // what the camera should frame
  room.material.visible = false;
  root.add(room);
  const col = Array.from({ length: N }, () => old.clone()), hop = new Float32Array(N), hurt = new Float32Array(N), size = 1.1 + 0.2 * (phone ? 1 : 0);
  pick(body, (h) => live.who?.(h.instanceId));
  const ring = plain(new THREE.Mesh(new THREE.TorusGeometry(1, 0.012, 6, 128), new THREE.MeshBasicMaterial({ color: fresh, transparent: true })));
  ring.rotation.x = Math.PI / 2;
  ring.userData.loose = true;
  root.add(ring);
  const wave = plain(new THREE.Mesh(new THREE.TorusGeometry(1, 0.03, 6, 128), new THREE.MeshBasicMaterial({ color: red, transparent: true, opacity: 0 })));
  wave.rotation.x = Math.PI / 2;
  wave.userData.loose = true;
  root.add(wave);
  const spot = new THREE.Object3D(), edge = new THREE.Object3D();
  root.add(spot, edge);
  edge.position.set(0, 0.35, -R * 0.93);
  const tag = label('', spot, { cls: 'big', dy: -18 });
  label('your users', edge, { cls: 'dim', dy: -14 });
  let shown = 0, was = '', sweep = 9;
  tick.push((t, dt) => {
    const sim = live.sim, pct = sim ? sim.c.percent : 0, state = sim?.c.state || '';
    if (state !== was) { if (state === 'rolled_back') sweep = 0; was = state; }
    shown += (pct - shown) * (1 - Math.exp(-dt * (state === 'rolled_back' ? 7 : 2.6)));
    for (const [i, bad] of live.asks?.splice(0) || []) { hop[i] = 1; if (bad) hurt[i] = 1; }
    const k = 1 - Math.exp(-dt * 9), rim = R * Math.sqrt(Math.max(0.0001, shown / 100));
    sweep += dt;
    for (let i = 0; i < N; i++) {
      hop[i] *= Math.exp(-dt * 5); hurt[i] *= Math.exp(-dt * 1.8);
      const [x, z, r] = place[i], on = r <= rim + 0.02;
      col[i].lerp(on ? fresh : old, k);
      c.copy(col[i]).lerp(red, Math.min(1, hurt[i] * 1.4));
      const y = hop[i] * 0.16 + Math.sin(r * 2.1 - t * 1.5) * 0.02, w = size * (1 + (on ? 0.12 : 0) + hurt[i] * 0.35);
      body.setMatrixAt(i, M.compose(P.set(x, 0.11 * w + y, z), Q, V.setScalar(w)));
      head.setMatrixAt(i, M.compose(P.set(x, 0.285 * w + y, z), Q, V.setScalar(w)));
      body.setColorAt(i, c); head.setColorAt(i, c);
    }
    for (const m of [body, head]) m.instanceMatrix.needsUpdate = m.instanceColor.needsUpdate = true;
    ring.scale.setScalar(rim + 0.06);
    ring.position.y = 0.02;
    ring.material.opacity = state === 'rolled_back' ? 0 : 0.9;
    const u = sweep / 0.9;
    wave.visible = u < 1;
    if (u < 1) { wave.scale.setScalar(R * (1.05 - u)); wave.material.opacity = 1 - u; wave.position.y = 0.2; }
    spot.position.set(0, 0.42, 0);
    tag.text = !sim ? '' : state === 'rolled_back' ? 'rolled back, everyone safe' : state === 'promoted' ? 'new version for everyone' : sim.all ? 'new version for everyone, unguarded' : `new version: ${pct}% of users`;
    tag.on = !!sim;
    tag.cls = `big ${state === 'rolled_back' ? 'bad' : state === 'promoted' ? 'good' : ''}`;
  });
}
