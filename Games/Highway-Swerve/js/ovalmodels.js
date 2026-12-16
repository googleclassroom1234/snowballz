// Modelled paddock and grandstand exteriors for the oval: pieces of the oval kit
// (assets/env/oval/ovalkit.glb, built in Blender by tools/blender/ovalkit/, CC0, see
// assets/env/CREDITS.md), each drawn as one instanced mesh for the whole venue with one
// material (oval.js makes it: the oval's haze, floodlight pools and sky reflections).
//
// The glTF materials say what a face is (their name's prefix, see ok_pieces.py); that
// goes into the vertex data as a role the shader reads: 0 own colour, 1 and 2 times the
// placement's two tints, 3 glass, 4 glass lit at night, 5 and 7 a sign from the oval's
// atlas (the rectangle per placement), 6 a lamp.
//
// OvalWorld lays the venue out (placements); this file draws them. Each frame (cheaply,
// and only uploading when something changed) a placement is drawn near (the full model),
// far (its far level of detail, or nothing for small props past their range) or not at
// all: the stand backs are skipped while the camera is on the track side of them, which
// is every view from a car.
import * as THREE from 'three';
import { modelLoader, plainFloats } from './models.js';

const ROLE = { tint1: 1, tint2: 2, glass: 3, glasslit: 4, sign: 5, lamp: 6, signb: 7 };
// how much of the floodlight pool a surface takes (vColor.a), by kind of piece
const POOL = { stand: 0.15, roof: 0.2 };
// Layers: everything but the roof is drawn by the main camera only (layer 1), so the
// reflection probe skips it (the roof stays in the car's reflections under the main stand).
// The shadow map tests layers against the main camera, so layer 1 still casts shadows,
// except the stand backs: the stand's old back wall still casts the stand's shadow.
const PROBE = /^roof_/, NO_SHADOW = /^gs[bgxest]_/;
// small props: their shadows only on high (shadowProps)
const PROPS = /^(awn_|rv_awn|tent|canopy|car)/;

// A placement: 21 floats (x, y, z, yaw, sx, sy, sz, tint1 rgb, seed, tint2 rgba, sign rect
// u0 v0 u1 v1, cull group or -1, range factor for its near model) and the near and far piece (false: none, always the near one; null: hidden past
// the props' range).
export const OM_STRIDE = 21;
export class ModelList {
  constructor() { this.f = new Float32Array(256 * OM_STRIDE); this.near = []; this.far = []; this.n = 0; this.groups = []; }
  // tint2: [r, g, b] or a sign rect [u0, v0, u1, v1]; rect: the sign's rect (or null)
  add(near, far, x, y, z, yaw, sx, sy, sz, t1, seed, t2, rect, grp = -1, range = 1) {
    if ((this.n + 1) * OM_STRIDE > this.f.length) { const f = new Float32Array(this.f.length * 2); f.set(this.f); this.f = f; }
    const f = this.f, o = this.n * OM_STRIDE;
    f[o] = x; f[o + 1] = y; f[o + 2] = z; f[o + 3] = yaw; f[o + 4] = sx; f[o + 5] = sy; f[o + 6] = sz;
    f[o + 7] = t1 ? t1[0] : 1; f[o + 8] = t1 ? t1[1] : 1; f[o + 9] = t1 ? t1[2] : 1; f[o + 10] = seed;
    f[o + 11] = t2 ? t2[0] : 1; f[o + 12] = t2 ? t2[1] : 1; f[o + 13] = t2 ? t2[2] : 1; f[o + 14] = t2 && t2.length > 3 ? t2[3] : 1;
    const R = rect || [0, 0, 1, 1];
    f[o + 15] = R[0]; f[o + 16] = R[1]; f[o + 17] = R[2]; f[o + 18] = R[3]; f[o + 19] = grp; f[o + 20] = range;
    this.near.push(near); this.far.push(far);
    this.n++;
  }
  // a cull group: drawn only while the camera is on the side of the plane through (x, z)
  // that the horizontal normal (nx, nz) points to
  group(x, z, nx, nz) { this.groups.push(x, z, nx, nz); return this.groups.length / 4 - 1; }
}

export class OvalModels {
  constructor(parent, material) {
    this.parent = parent; this.material = material;
    this.index = {}; this.meshes = []; this.tris = [];
    this.ready = false;
    this.stats = { draws: 0, tris: 0, instances: 0 };
  }

  async load(url) {
    const gltf = await modelLoader().loadAsync(url);
    plainFloats(gltf.scene);
    gltf.scene.updateMatrixWorld(true);
    for (const root of gltf.scene.children.slice()) {
      const geo = this._merge(root);
      if (!geo) continue;
      const i = this.meshes.length;
      this.index[root.name] = i;
      this.tris.push(geo.index.count / 3);
      const mesh = new THREE.InstancedMesh(geo, this.material, 1);
      mesh.count = 0; mesh.visible = false;
      mesh.frustumCulled = false;                 // spread round the venue: culling would rarely help
      mesh.matrixAutoUpdate = false;
      mesh.name = 'ovalkit-' + root.name;
      if (!PROBE.test(root.name)) mesh.layers.set(1);
      mesh.castShadow = !NO_SHADOW.test(root.name); mesh.receiveShadow = true;
      this.meshes.push(mesh);
    }
    this.ready = true;
    return this;
  }

  // Every primitive of one piece in one geometry: the child transforms (the compressor's
  // quantization scale and offset) baked in, the material turned into vertex data.
  _merge(root) {
    const parts = [];
    let nv = 0, ni = 0;
    root.traverse((o) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const g = o.geometry;
      const groups = g.groups.length ? g.groups : [{ start: 0, count: g.index ? g.index.count : g.attributes.position.count, materialIndex: 0 }];
      for (const gr of groups) parts.push({ o, g, gr, m: mats[gr.materialIndex || 0] });
      nv += g.attributes.position.count * groups.length; ni += groups.reduce((a, gr) => a + gr.count, 0);
    });
    if (!parts.length) return null;
    const kind = root.name.startsWith('roof') ? 'roof' : root.name.startsWith('gs') ? 'stand' : 'prop';
    const pool = POOL[kind] !== undefined ? POOL[kind] : 0.35;
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
    const col = new Float32Array(nv * 4), kr = new Float32Array(nv * 3), idx = new Uint32Array(ni);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), m4 = new THREE.Matrix4(), n3 = new THREE.Matrix3(), v = new THREE.Vector3();
    let bv = 0, bi = 0;
    for (const { o, g, gr, m } of parts) {
      m4.multiplyMatrices(inv, o.matrixWorld); n3.getNormalMatrix(m4);
      const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, I = g.index;
      const pre = (m.name || '').split('_')[0], role = ROLE[pre] !== undefined ? ROLE[pre] : 0;
      const c = m.color || new THREE.Color(0.5, 0.5, 0.5), rough = m.roughness !== undefined ? m.roughness : 0.8, metal = m.metalness || 0;
      for (let i = 0; i < P.count; i++) {
        const k = bv + i;
        v.fromBufferAttribute(P, i).applyMatrix4(m4); pos[k * 3] = v.x; pos[k * 3 + 1] = v.y; pos[k * 3 + 2] = v.z;
        if (N) { v.fromBufferAttribute(N, i).applyMatrix3(n3).normalize(); nor[k * 3] = v.x; nor[k * 3 + 1] = v.y; nor[k * 3 + 2] = v.z; }
        if (U) { uv[k * 2] = U.getX(i); uv[k * 2 + 1] = 1 - U.getY(i); }    // glTF stores v flipped
        col[k * 4] = c.r; col[k * 4 + 1] = c.g; col[k * 4 + 2] = c.b; col[k * 4 + 3] = pool;
        kr[k * 3] = role; kr[k * 3 + 1] = rough; kr[k * 3 + 2] = metal;
      }
      for (let k = 0; k < gr.count; k++) idx[bi + k] = bv + (I ? I.getX(gr.start + k) : gr.start + k);
      bv += P.count; bi += gr.count;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, bv * 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor.subarray(0, bv * 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv.subarray(0, bv * 2), 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col.subarray(0, bv * 4), 4));
    geo.setAttribute('kr', new THREE.BufferAttribute(kr.subarray(0, bv * 3), 3));
    geo.setIndex(new THREE.BufferAttribute(bv > 65535 ? idx.subarray(0, bi) : Uint16Array.from(idx.subarray(0, bi)), 1));
    return geo;
  }

  // Take the venue's placements: instance buffers sized for every placement a piece can
  // show (as its near or its far model). Unknown pieces are dropped.
  build(list) {
    this.list = list;
    const n = list.n, I = this.index;
    this._near = new Int16Array(n); this._far = new Int16Array(n);
    const cap = new Int32Array(this.meshes.length);
    for (let i = 0; i < n; i++) {
      const a = I[list.near[i]], b = list.far[i] === null ? -2 : list.far[i] ? I[list.far[i]] : undefined;
      this._near[i] = a === undefined ? -1 : a;
      this._far[i] = b === undefined ? -1 : b;
      if (a !== undefined) cap[a]++;
      if (b !== undefined && b >= 0) cap[b]++;
    }
    for (let p = 0; p < this.meshes.length; p++) {
      const mesh = this.meshes[p], c = Math.max(1, cap[p]);
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(c * 16), 16);
      for (const name of ['aT1', 'aT2', 'aR']) mesh.geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(c * 4), 4));
      for (const a of [mesh.instanceMatrix, mesh.geometry.attributes.aT1, mesh.geometry.attributes.aT2, mesh.geometry.attributes.aR]) a.setUsage(THREE.DynamicDrawUsage);
      this.parent.add(mesh);
    }
    this._state = new Int8Array(n).fill(-9);     // what each placement shows: 0 nothing, 1 near, 2 far
    this._gvis = new Uint8Array(list.groups.length / 4);
    this._dirty = true;
    this._cam = new THREE.Vector3(1e9, 0, 0);
  }

  // cx, cy, cz: the camera. lod: near-model range (m); props: range of the small props
  // that have no far model. Rewrites a piece's instances only when its set changed.
  update(cx, cy, cz, lod, props, force = false) {
    if (!this.list || !this.ready) return;
    if (!force && !this._dirty && Math.abs(cx - this._cam.x) + Math.abs(cy - this._cam.y) + Math.abs(cz - this._cam.z) < 1.0) return;
    this._cam.set(cx, cy, cz);
    const L = this.list, f = L.f, G = L.groups, gv = this._gvis;
    for (let g = 0; g < gv.length; g++) gv[g] = (cx - G[g * 4]) * G[g * 4 + 2] + (cz - G[g * 4 + 1]) * G[g * 4 + 3] > -0.5 ? 1 : 0;
    const st = this._state, lod2 = lod * lod, lod2b = (lod * 1.08) * (lod * 1.08), pr2 = props * props;
    let changed = this._dirty;
    const dirty = this._pdirty || (this._pdirty = new Uint8Array(this.meshes.length));
    dirty.fill(this._dirty ? 1 : 0);
    for (let i = 0; i < L.n; i++) {
      const o = i * OM_STRIDE, grp = f[o + 19];
      let s;
      if (this._near[i] < 0 || (grp >= 0 && !gv[grp])) s = 0;
      else {
        const dx = f[o] - cx, dz = f[o + 2] - cz, d2 = dx * dx + dz * dz, far = this._far[i];
        if (far === -1) s = 1;
        else if (far === -2) s = d2 < pr2 ? 1 : 0;
        else s = d2 < (st[i] === 1 ? lod2b : lod2) * f[o + 20] * f[o + 20] ? 1 : 2;     // a little hysteresis
      }
      if (s !== st[i]) {
        changed = true;
        if (st[i] === 1 || s === 1) dirty[this._near[i]] = 1;
        if ((st[i] === 2 || s === 2) && this._far[i] >= 0) dirty[this._far[i]] = 1;
        st[i] = s;
      }
    }
    this._dirty = false;
    if (!changed) return;
    let draws = 0, tris = 0, inst = 0;
    for (let p = 0; p < this.meshes.length; p++) {
      const mesh = this.meshes[p];
      if (dirty[p]) {
        const m = mesh.instanceMatrix.array, g = mesh.geometry.attributes, a1 = g.aT1.array, a2 = g.aT2.array, ar = g.aR.array;
        let k = 0;
        for (let i = 0; i < L.n; i++) {
          const s = st[i];
          if (!((s === 1 && this._near[i] === p) || (s === 2 && this._far[i] === p))) continue;
          const o = i * OM_STRIDE, c = Math.cos(f[o + 3]), sn = Math.sin(f[o + 3]), q = k * 16, q4 = k * 4;
          m[q] = c * f[o + 4]; m[q + 1] = 0; m[q + 2] = -sn * f[o + 4]; m[q + 3] = 0;
          m[q + 4] = 0; m[q + 5] = f[o + 5]; m[q + 6] = 0; m[q + 7] = 0;
          m[q + 8] = sn * f[o + 6]; m[q + 9] = 0; m[q + 10] = c * f[o + 6]; m[q + 11] = 0;
          m[q + 12] = f[o]; m[q + 13] = f[o + 1]; m[q + 14] = f[o + 2]; m[q + 15] = 1;
          for (let j = 0; j < 4; j++) { a1[q4 + j] = f[o + 7 + j]; a2[q4 + j] = f[o + 11 + j]; ar[q4 + j] = f[o + 15 + j]; }
          k++;
        }
        mesh.count = k;
        mesh.visible = k > 0 && this._shown !== false;
        for (const at of [mesh.instanceMatrix, g.aT1, g.aT2, g.aR]) { if (at.clearUpdateRanges) at.clearUpdateRanges(); at.addUpdateRange ? at.addUpdateRange(0, k * at.itemSize) : null; at.needsUpdate = true; }
      }
      if (mesh.count > 0) { draws++; tris += mesh.count * this.tris[p]; inst += mesh.count; }
    }
    this.stats = { draws, tris, instances: inst };
  }

  shadowProps(on) {
    for (const m of this.meshes) if (PROPS.test(m.name.slice(8))) m.castShadow = on;
  }

  show(on) {
    this._shown = on;
    for (const m of this.meshes) m.visible = on && m.count > 0;
  }

  dispose() {
    for (const m of this.meshes) { if (m.parent) m.parent.remove(m); m.geometry.dispose(); m.dispose(); }
    this.meshes.length = 0; this.ready = false;
  }
}
