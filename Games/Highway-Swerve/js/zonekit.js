// Model kits of the open-country zones (js/zones/): assets/env/zones/<id>/kit.glb, built in
// Blender by script for this game (tools/blender/zonekit/). Each root node of the file is one
// piece (rocks, cliffs, logs, fences, signs, sheds...), drawn as one instanced mesh for the
// whole road; a root named <piece>_lod1 is that piece's far level, used past `lod` metres.
//
// Per vertex (from the glTF materials, as buildings.js does): kc the material's colour and role,
// km its roughness and metalness. Roles by the material's name, its first word:
//   rock*  0  photo detail from the zones' texture array (per placement: layer, tile) and a
//             cover on its upward faces (snow, moss, sand or dust, per placement)
//   snow*  2  packed snow       light* / lamp*  3  lit at night       leaf* / foliage*  4  solid leaves
//   water_fall*  5  falling water: its streaks scroll down
//   anything else  1  plain (wood, metal, paint, concrete, bark...), cover applies too
// Bake ambient occlusion and wear into the material colours or vertex colours in Blender: the
// shader multiplies a COLOR_0 vertex colour into kc when the piece has one.
//
// A chunk records its placements in a KitList (buildings.js, 16 floats each): piece id, x, y,
// z, yaw, sx, sy, sz, tint rgb, seed, then extra (layer + 1, cover, tile metres, cover kind).
// Piece ids are given out by name per zone (ZoneKit.id), so chunks can be recorded before the
// kit has arrived.
import * as THREE from 'three';
import { CityKit, KIT_STRIDE } from './buildings.js';

const roleOf = (name) => {
  const w = String(name || '').toLowerCase();
  return w.startsWith('water_fall') ? 5 : w.startsWith('rock') ? 0 : w.startsWith('snow') ? 2 : (w.startsWith('light') || w.startsWith('lamp')) ? 3 : (w.startsWith('leaf') || w.startsWith('foliage')) ? 4 : 1;
};

// Piece names to ids, per zone id (shared by the world's recording and the kit's drawing).
const IDS = {};
export function pieceId(zone, name) {
  const t = IDS[zone] || (IDS[zone] = { names: [], ids: {} });
  let i = t.ids[name];
  if (i === undefined) { i = t.ids[name] = t.names.length; t.names.push(name); }
  return i;
}

export class ZoneKit extends CityKit {
  // lods: { pieceName: metres } for pieces that switch to their far level nearer or further
  // than `lod` (a zone's def.kitLods)
  constructor(scene, material, zone, lod = 140, lods = null) {
    super(scene, material);
    this.zone = zone; this.lod = lod; this.lods = lods || {};
    this.roleMap = new Proxy({}, { get: (t, k) => roleOf(k) });
    this._last = new THREE.Vector3(1e9, 0, 0); this._sig = NaN;
  }

  async load(url) {
    await super.load(url);
    // vertex colours baked in Blender multiply the material colour
    this.far = this.names.map(() => -1);
    this.lod2 = this.names.map((nm) => { const d = this.lods[nm] ?? this.lod; return d * d; });
    for (let i = 0; i < this.names.length; i++) {
      const m = this.meshes[i];
      m.layers.set(0); m.receiveShadow = true; m.castShadow = true;
      const j = this.index[this.names[i] + '_lod1'];
      if (j !== undefined) this.far[i] = j;
    }
    return this;
  }

  _merge(root) {
    const geo = super._merge(root);
    if (!geo) return geo;
    // a baked vertex colour (COLOR_0), if the piece's meshes all carry one, into kc's colour
    const cols = [];
    root.traverse((o) => { if (o.isMesh) cols.push(o.geometry.attributes.color || null); });
    if (cols.length && cols.every(Boolean)) {
      const kc = geo.attributes.kc.array;
      let v = 0;
      root.traverse((o) => {
        if (!o.isMesh) return;
        const g = o.geometry, C = g.attributes.color, groups = g.groups.length ? g.groups.length : 1;
        for (let r = 0; r < groups; r++) for (let i = 0; i < C.count; i++, v++) {
          kc[v * 4] *= C.getX(i); kc[v * 4 + 1] *= C.getY(i); kc[v * 4 + 2] *= C.getZ(i);
        }
      });
    }
    return geo;
  }

  shadows(on) { for (const m of this.meshes) m.castShadow = on; }

  // Fill the instance buffers from the chunks' lists: each placement as its piece, or its far
  // level past `lod` metres from the camera. Re-filled when the lists change or the camera has
  // moved 15 m.
  update(lists, sig, cam, originZ) {
    if (!this.ready) return;
    const moved = cam.distanceToSquared(this._last) > 225;
    if (!moved && sig === this._sig) return;
    this._last.copy(cam); this._sig = sig;
    const T = IDS[this.zone] || { names: [] }, map = this._map || (this._map = []);
    for (let i = map.length; i < T.names.length; i++) { const p = this.index[T.names[i]]; map.push(p === undefined ? -1 : p); }
    const n = this.meshes.length, cnt = this._cnt && this._cnt.length === n ? this._cnt : (this._cnt = new Int32Array(n));
    const L2 = this.lod2, cx = cam.x, cz = cam.z;
    const pick = (f, o) => {
      const p = map[f[o]];
      if (p === undefined || p < 0) return -1;
      const fp = this.far[p];
      if (fp < 0) return p;
      const dx = f[o + 1] - cx, dz = f[o + 3] - cz;
      return dx * dx + dz * dz > L2[p] ? fp : p;
    };
    cnt.fill(0);
    for (const L of lists) for (let i = 0; i < L.n; i++) { const p = pick(L.f, i * KIT_STRIDE); if (p >= 0) cnt[p]++; }
    for (let p = 0; p < n; p++) if (cnt[p] > this.meshes[p].userData.cap) this._attrs(this.meshes[p], Math.ceil(cnt[p] * 1.5));
    cnt.fill(0);
    for (const L of lists) {
      const f = L.f;
      for (let i = 0; i < L.n; i++) {
        const o = i * KIT_STRIDE, p = pick(f, o);
        if (p < 0) continue;
        const mesh = this.meshes[p], k = cnt[p]++;
        const m = mesh.instanceMatrix.array, a = mesh.geometry.attributes.hsk.array, b = mesh.geometry.attributes.hsk2.array;
        const c = Math.cos(f[o + 4]), s = Math.sin(f[o + 4]), q = k * 16;
        m[q] = c * f[o + 5]; m[q + 1] = 0; m[q + 2] = -s * f[o + 5]; m[q + 3] = 0;
        m[q + 4] = 0; m[q + 5] = f[o + 6]; m[q + 6] = 0; m[q + 7] = 0;
        m[q + 8] = s * f[o + 7]; m[q + 9] = 0; m[q + 10] = c * f[o + 7]; m[q + 11] = 0;
        m[q + 12] = f[o + 1]; m[q + 13] = f[o + 2]; m[q + 14] = f[o + 3] - originZ; m[q + 15] = 1;
        a[k * 4] = f[o + 8]; a[k * 4 + 1] = f[o + 9]; a[k * 4 + 2] = f[o + 10]; a[k * 4 + 3] = f[o + 11];
        b[k * 4] = f[o + 12]; b[k * 4 + 1] = f[o + 13]; b[k * 4 + 2] = f[o + 14]; b[k * 4 + 3] = f[o + 15];
      }
    }
    let draws = 0, tris = 0;
    for (let p = 0; p < n; p++) {
      const mesh = this.meshes[p];
      mesh.count = cnt[p]; mesh.visible = cnt[p] > 0;
      mesh.matrix.makeTranslation(0, 0, originZ); mesh.matrixWorldNeedsUpdate = true;
      if (cnt[p] > 0) {
        const g = mesh.geometry.attributes;
        for (const at of [mesh.instanceMatrix, g.hsk, g.hsk2]) { if (at.clearUpdateRanges) at.clearUpdateRanges(); at.needsUpdate = true; }
        draws++; tris += cnt[p] * this.tris[p];
      }
    }
    this.stats = { draws, tris, instances: cnt.reduce((x, y) => x + y, 0) };
  }

  hide() { super.hide(); this._sig = NaN; }
}
