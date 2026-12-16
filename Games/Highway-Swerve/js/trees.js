// Trees and shrubs from the tree kit (assets/env/trees/: treekit.glb, kit.json and three
// texture atlases, CC0, made for the game by script; see assets/env/CREDITS.md).
//
// The kit holds 15 plants (three planes, three lindens, three conifers, two poplars, four
// shrubs), each at two levels of detail built from leaf cards (LOD0 about 2k triangles,
// LOD1 about 400), plus one side view of each in an impostor atlas. Per vertex the kit
// carries data, not colour (COLOR_0, read here as the attribute `tk`): R inner darkness,
// G sway (0 at the trunk foot, 1 at the card tips), B leaf (1 card, 0 wood), A phase.
//
// The world records one entry per plant in its chunk (World._treeInst: the plant, where it
// stands, its turn, size and tint, and the street lamps' light on it); this file draws them.
// Each plant and level of detail is one instanced mesh for the whole road, and every far
// plant is one camera-facing card in a single instanced mesh. Which level a plant takes is
// decided here from its distance to the camera, with a margin, and only when the camera has
// moved or turned a little; the shaders then cross-fade neighbouring levels over a band of
// distance (a screen-door dither, the same pixels kept by one level and dropped by the
// other), so nothing pops. Materials are built by the world (its shared lighting code).
import * as THREE from 'three';
import { modelLoader, plainFloats } from './models.js';

// A chunk's plants: 16 floats each (atlas cell, x, y, z, yaw, height across and up in metres
// (the plant's own size, jittered), tint rgb, lamp light xyz (direction times strength) and
// its total strength, a variant number 0..5, spare). The kit picks the plant from the cell
// and the variant, and scales it from its own height, so a chunk can be recorded before the
// kit is in.
export const TREE_STRIDE = 16;
export class TreeList {
  constructor() { this.f = null; this.n = 0; }
  reserve(n) {
    const need = (this.n + n) * TREE_STRIDE;
    if (this.f && this.f.length >= need) return;
    const f = new Float32Array(Math.max(need, this.f ? this.f.length * 2 : 128 * TREE_STRIDE));
    if (this.f) f.set(this.f.subarray(0, this.n * TREE_STRIDE));
    this.f = f;
  }
}

// Level-of-detail distances in metres by tier: [LOD0 tree, LOD0 shrub, LOD1 tree, LOD1 shrub].
// Each switch is a cross-fade over BAND of the distance either side. Shrubs go straight from
// LOD0 to the far card (LOD1 range = LOD0 range): past 30 m a shrub is a few dozen pixels,
// and its four LOD1 meshes were eight more draw calls (main view and shadow) for nothing seen.
export const TREE_LOD = { low: [22, 14, 70, 14], medium: [35, 22, 110, 22], high: [50, 30, 150, 30] };
const BAND = 0.08;
const MARGIN = 3;           // metres a plant is kept in a pool past its band (the camera moves < 2 m between sorts)

export class TreeKit {
  constructor(scene) {
    this.scene = scene;
    this.ready = false;
    this.assets = [];          // { id, cell, kind 0 tree / 1 shrub, height, geo: [lod0, lod1], rect, size }
    this.cells = {};           // game cell -> asset indices
    this.pools = [];           // [asset][lod] InstancedMesh
    this.imp = null;
    this.tex = null;
    // shared by every tree material: the camera the levels are chosen for, and the bands
    this.uniforms = { uCamW: { value: new THREE.Vector3() }, uLodR: { value: new THREE.Vector4(50, 30, 150, 90) }, uLodB: { value: BAND } };
    this._last = new THREE.Vector3(1e9, 0, 0); this._fx = 0; this._fz = 1; this._sig = NaN;
    this.stats = { draws: 0, tris: 0, lod0: 0, lod1: 0, imp: 0 };
  }

  async load(base) {
    const url = (f) => new URL(f, base).href;
    const tl = new THREE.TextureLoader();
    const tex = (f, srgb) => tl.loadAsync(url(f)).then((t) => {
      t.flipY = false;                                  // the glTF convention the kit's UVs use
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.anisotropy = 2;
      return t;
    });
    const [json, gltf, albedo, normal, imp] = await Promise.all([
      fetch(url('kit.json')).then((r) => { if (!r.ok) throw new Error('kit.json ' + r.status); return r.json(); }),
      modelLoader().loadAsync(url('treekit.glb')),
      tex('leaf_albedo.webp', true), tex('leaf_normal.webp', false), tex('impostor.webp', true),
    ]);
    this.tex = { albedo, normal, imp };
    plainFloats(gltf.scene);
    gltf.scene.updateMatrixWorld(true);
    const roots = {};
    gltf.scene.traverse((o) => { if (o.name && /_lod\d$/.test(o.name)) roots[o.name] = o; });   // under one 'treekit' node
    const [AW, AH] = json.impostor_atlas.size;
    for (const id of Object.keys(json.assets)) {
      const a = json.assets[id], geo = [];
      for (let l = 0; l < 2; l++) {
        const g = roots[`${id}_lod${l}`] && this._geometry(roots[`${id}_lod${l}`]);
        if (!g) throw new Error(`tree kit: ${id}_lod${l} missing`);
        geo.push(g);
      }
      // impostor card trimmed to the plant (the cell's card has room to spare above and
      // to the sides), as a rect in the atlas and a size in metres
      const im = a.impostor, [rx, ry, rw, rh] = im.rect_px;
      const hw = Math.min(0.5, (a.extent.half_width * 1.08) / im.card_w);
      const th = Math.min(1, (a.extent.top + 0.4 - im.foot) / im.card_h);
      const i = this.assets.length;
      this.assets.push({
        id, cell: a.game_cell, kind: a.kind === 'shrub' ? 1 : 0, height: a.height, geo,
        tris: geo.map((g) => g.index.count / 3),
        rect: [(rx + (0.5 - hw) * rw) / AW, (ry + rh) / AH, (2 * hw * rw) / AW, -(th * rh) / AH],
        size: [2 * hw * im.card_w, th * im.card_h, im.foot],
      });
      (this.cells[a.game_cell] || (this.cells[a.game_cell] = [])).push(i);
    }
    return this;
  }

  // One root of the kit as a plain geometry: the compressor's child transform baked in,
  // COLOR_0 renamed `tk` (it is data; three would otherwise multiply it in as colour).
  _geometry(root) {
    let mesh = null;
    root.traverse((o) => { if (o.isMesh && !mesh) mesh = o; });
    if (!mesh) return null;
    const m4 = new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(mesh.matrixWorld);
    const g = mesh.geometry.clone();
    g.applyMatrix4(m4);
    const c = g.attributes.color;
    if (c) { g.deleteAttribute('color'); g.setAttribute('tk', c); }
    else { const n = g.attributes.position.count, t = new Float32Array(n * 4).fill(1); g.setAttribute('tk', new THREE.BufferAttribute(t, 4)); }
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'tk'].includes(k)) g.deleteAttribute(k);
    g.computeBoundingSphere();
    return g;
  }

  // mats: { lod: [m0, m1], depth: [d0, d1], imp } (World._treeMaterials).
  build(mats) {
    this.mats = mats;
    for (const a of this.assets) {
      const row = [];
      for (let l = 0; l < 2; l++) {
        const mesh = new THREE.InstancedMesh(a.geo[l], mats.lod[l], 1);
        mesh.customDepthMaterial = mats.depth[l];
        this._prep(mesh, l === 0 ? 24 : 48, false);
        row.push(mesh);
      }
      this.pools.push(row);
    }
    // the far cards: one quad, turned to the camera in the shader
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    g.setAttribute('tk', new THREE.BufferAttribute(new Float32Array([1, 0, 0.5, 0, 1, 0, 0.5, 0, 1, 0, 0.5, 0, 1, 0, 0.5, 0]), 4));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    this.imp = new THREE.InstancedMesh(g, mats.imp, 1);
    this._prep(this.imp, 512, true);
    this.imp.receiveShadow = false;                 // beyond the shadow map's reach
    this.ready = true;
    return this;
  }

  _prep(mesh, n, imp) {
    mesh.count = 0; mesh.visible = false;
    mesh.frustumCulled = false;                     // spread along the road; plants behind are left out below
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.userData.imp = imp;
    this._attrs(mesh, n);
    this.scene.add(mesh);
  }

  // Instance buffers for up to n plants: matrix, tkT (tint, shrub flag), tkL (lamp light),
  // and on the far cards tkR (atlas rect) and tkS (width, height, foot).
  _attrs(mesh, n) {
    const im = new THREE.InstancedBufferAttribute(new Float32Array(n * 16), 16);
    const list = [im, new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4), new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4)];
    if (mesh.userData.imp) list.push(new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4), new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4));
    for (const a of list) a.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceMatrix = im;
    const g = mesh.geometry;
    g.setAttribute('tkT', list[1]); g.setAttribute('tkL', list[2]);
    if (mesh.userData.imp) { g.setAttribute('tkR', list[3]); g.setAttribute('tkS', list[4]); }
    mesh.userData.cap = n;
  }

  setQuality(q, shadows) {
    const r = TREE_LOD[q] || TREE_LOD.high;
    this.uniforms.uLodR.value.set(r[0], r[1], r[2], r[3]);
    this._r = r;
    for (const row of this.pools) for (const m of row) m.castShadow = shadows;
    this._sig = NaN;
  }

  // Sort the plants of the given lists into the pools. cam: the camera's world position,
  // (fx, fz) its forward direction on the ground. Positions are written relative to
  // originZ (where the meshes sit). Re-sorts only when the camera has moved 2 m, turned,
  // or the lists or the origin have changed (sig); the shaders fade by the exact distance.
  update(lists, sig, cam, fx, fz, originZ) {
    if (!this.ready) return;
    this.uniforms.uCamW.value.copy(cam);
    const moved = cam.distanceToSquared(this._last) > 4 || fx * this._fx + fz * this._fz < 0.985;
    if (!moved && sig === this._sig) return;
    this._last.copy(cam); this._fx = fx; this._fz = fz; this._sig = sig;
    const A = this.assets, nA = A.length, r = this._r || TREE_LOD.high;
    const cnt = this._cnt || (this._cnt = new Int32Array(nA * 2 + 1));
    cnt.fill(0);
    const cx = cam.x, cy = cam.y, cz = cam.z;
    // pass 1: which pools each plant goes in (kept in a scratch array), counts
    let total = 0;
    for (const L of lists) total += L.n;
    if (!this._sel || this._sel.length < total) this._sel = new Uint8Array(Math.ceil(total * 1.5) + 64);
    if (!this._asel || this._asel.length < total) this._asel = new Uint8Array(this._sel.length);
    const sel = this._sel, asel = this._asel, C = this.cells;
    let k = 0;
    for (const L of lists) {
      const f = L.f;
      for (let i = 0; i < L.n; i++, k++) {
        const o = i * TREE_STRIDE, list = C[f[o]];
        if (!list) { sel[k] = 0; continue; }
        const a = list[f[o + 14] % list.length], kind = A[a].kind;
        asel[k] = a;
        const dx = f[o + 1] - cx, dy = f[o + 2] - cy, dz = f[o + 3] - cz;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz), ahead = dx * fx + dz * fz;
        const R0 = r[kind], R1 = r[2 + kind];
        let s = 0;
        // plants well behind the camera are left out (30 m: their shadows can still fall into view)
        if (ahead > -30) {
          if (d < R0 * (1 + BAND) + MARGIN) { s |= 1; cnt[a * 2]++; }
          if (R1 > R0 && d > R0 * (1 - BAND) - MARGIN && d < R1 * (1 + BAND) + MARGIN) { s |= 2; cnt[a * 2 + 1]++; }
        }
        if (d > R1 * (1 - BAND) - MARGIN && ahead > -60) { s |= 4; cnt[nA * 2]++; }
        sel[k] = s;
      }
    }
    for (let a = 0; a < nA; a++) for (let l = 0; l < 2; l++) { const m = this.pools[a][l]; if (cnt[a * 2 + l] > m.userData.cap) this._attrs(m, Math.ceil(cnt[a * 2 + l] * 1.5)); }
    if (cnt[nA * 2] > this.imp.userData.cap) this._attrs(this.imp, Math.ceil(cnt[nA * 2] * 1.5));
    // pass 2: write
    cnt.fill(0);
    const IM = this.imp, ia = IM.instanceMatrix.array, it = IM.geometry.attributes.tkT.array, il = IM.geometry.attributes.tkL.array;
    const ir = IM.geometry.attributes.tkR.array, is = IM.geometry.attributes.tkS.array;
    k = 0;
    for (const L of lists) {
      const f = L.f;
      for (let i = 0; i < L.n; i++, k++) {
        const s = sel[k];
        if (!s) continue;
        const o = i * TREE_STRIDE, a = asel[k], x = f[o + 1], y = f[o + 2], z = f[o + 3] - originZ;
        const sx = f[o + 5] / A[a].height, sy = f[o + 6] / A[a].height, kind = A[a].kind;
        if (s & 3) {
          const c = Math.cos(f[o + 4]), sn = Math.sin(f[o + 4]);
          for (let l = 0; l < 2; l++) {
            if (!(s & (1 << l))) continue;
            const m = this.pools[a][l], j = cnt[a * 2 + l]++, q = j * 16, ma = m.instanceMatrix.array;
            ma[q] = c * sx; ma[q + 1] = 0; ma[q + 2] = -sn * sx; ma[q + 3] = 0;
            ma[q + 4] = 0; ma[q + 5] = sy; ma[q + 6] = 0; ma[q + 7] = 0;
            ma[q + 8] = sn * sx; ma[q + 9] = 0; ma[q + 10] = c * sx; ma[q + 11] = 0;
            ma[q + 12] = x; ma[q + 13] = y; ma[q + 14] = z; ma[q + 15] = 1;
            const t = m.geometry.attributes.tkT.array, lp = m.geometry.attributes.tkL.array, j4 = j * 4;
            t[j4] = f[o + 7]; t[j4 + 1] = f[o + 8]; t[j4 + 2] = f[o + 9]; t[j4 + 3] = kind;
            lp[j4] = f[o + 10]; lp[j4 + 1] = f[o + 11]; lp[j4 + 2] = f[o + 12]; lp[j4 + 3] = f[o + 13];
          }
        }
        if (s & 4) {
          const j = cnt[nA * 2]++, q = j * 16, j4 = j * 4, R = A[a].rect, S = A[a].size;
          ia[q] = 1; ia[q + 1] = 0; ia[q + 2] = 0; ia[q + 3] = 0; ia[q + 4] = 0; ia[q + 5] = 1; ia[q + 6] = 0; ia[q + 7] = 0;
          ia[q + 8] = 0; ia[q + 9] = 0; ia[q + 10] = 1; ia[q + 11] = 0; ia[q + 12] = x; ia[q + 13] = y; ia[q + 14] = z; ia[q + 15] = 1;
          it[j4] = f[o + 7]; it[j4 + 1] = f[o + 8]; it[j4 + 2] = f[o + 9]; it[j4 + 3] = kind;
          il[j4] = f[o + 10]; il[j4 + 1] = f[o + 11]; il[j4 + 2] = f[o + 12]; il[j4 + 3] = f[o + 13];
          ir[j4] = R[0]; ir[j4 + 1] = R[1]; ir[j4 + 2] = R[2]; ir[j4 + 3] = R[3];
          is[j4] = S[0] * sx; is[j4 + 1] = S[1] * sy; is[j4 + 2] = S[2] * sy; is[j4 + 3] = 0;
        }
      }
    }
    let draws = 0, tris = 0;
    const st = this.stats;
    st.lod0 = 0; st.lod1 = 0;
    const show = (m, n, triPer) => {
      m.count = n; m.visible = n > 0;
      m.matrix.makeTranslation(0, 0, originZ); m.matrixWorldNeedsUpdate = true;
      if (n > 0) {
        const g = m.geometry.attributes;
        for (const at of [m.instanceMatrix, g.tkT, g.tkL, g.tkR, g.tkS]) {
          if (!at) continue;
          at.clearUpdateRanges(); at.addUpdateRange(0, n * at.itemSize); at.needsUpdate = true;
        }
        draws++; tris += n * triPer;
      }
    };
    for (let a = 0; a < nA; a++) for (let l = 0; l < 2; l++) { const n = cnt[a * 2 + l]; show(this.pools[a][l], n, A[a].tris[l]); if (l) st.lod1 += n; else st.lod0 += n; }
    show(IM, cnt[nA * 2], 2);
    st.imp = cnt[nA * 2]; st.draws = draws; st.tris = tris;
  }

  hide() {
    for (const row of this.pools) for (const m of row) { m.visible = false; m.count = 0; }
    if (this.imp) { this.imp.visible = false; this.imp.count = 0; }
    this._sig = NaN;
  }

  meshes() { const out = []; for (const row of this.pools) out.push(...row); if (this.imp) out.push(this.imp); return out; }

  dispose() {
    for (const m of this.meshes()) { this.scene.remove(m); m.geometry.dispose(); m.dispose(); }
    for (const a of this.assets) for (const g of a.geo) g.dispose();
    if (this.tex) for (const k in this.tex) this.tex[k].dispose();
    this.pools.length = 0; this.imp = null; this.ready = false;
  }
}
