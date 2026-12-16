// Modelled buildings for the near rows of the city: pieces of a building kit
// (assets/env/citykit.glb, 42 named pieces, CC0, see assets/env/CREDITS.md) laid
// out bay by bay and storey by storey round the same footprint the world's shader
// box has, and drawn as one instanced mesh per piece for the whole road.
//
// Grid: 3 m bays, 3 m storeys over a 4.5 m ground storey. Piece frames: a facade
// piece spans x 0..3 (or 1.5), y 0..H with its wall plane at z = 0 and outward +z;
// corner pieces stand on the building corner (face A along -x, face B along -z);
// top pieces sit on the roof line; roof pieces are centred on their foot.
//
// The world keeps the shader box for every building and only insets it behind a kit
// building's walls (World._kitBuilding), so far away (or before this file is in, or on
// 'low') the box carries the look; World decides which chunks' placements are drawn.
import * as THREE from 'three';
import { modelLoader, plainFloats } from './models.js';

export const KIT_BAY = 3, KIT_ST = 3, KIT_GH = 4.5;
export const KIT_INSET = 0.36;            // the box stands this far behind a kit building's wall planes

// Material roles, by the glTF material name: a code the shader reads per vertex.
//  0 wall (tinted per building) 1 office spandrel 2 shop wall 3 trim 4 frame 5 glass
//  6 interior 7 roof 8 tank 9 awning 10 sign band 11 metal plant
const ROLE = { wall_brick: 0, wall_clad: 0, wall_render: 0, wall_precast: 0, wall_office: 1, wall_shop: 2, trim_stone: 3, trim_concrete: 3,
  frame: 4, glass: 5, interior: 6, roof: 7, accent_tank: 8, accent_awning: 9, accent_sign: 10, metal_plant: 11 };

// Styles, as in the kit's reference layout (scripts/assemble.py). The loggia piece
// (clad_balc) is left out: the shader box would stand in its recess.
export const KIT_STYLES = ['brick', 'office', 'precast', 'clad'];
const STYLES = {
  brick: { bay: ['brick_win'], side: 'brick_win', alt: 'brick_blank', back: 'brick_blank', corner: 'brick_corner', top: 'brick_top', topC: 'brick_top_corner',
    ground: ['shop_front', 'shop_awning', 'shop_door', 'shop_awning'], roof: [['roof_tank', 0.3, 0.55], ['roof_ac', 0.7, 0.3], ['roof_stair', 0.75, 0.75], ['roof_vent', 0.35, 0.2]] },
  office: { bay: ['office_cw_fin'], side: 'office_cw', alt: 'office_cw', back: 'office_cw', corner: 'office_corner', top: 'office_top', topC: 'office_top_corner',
    ground: ['shop_front', 'shop_front', 'shop_door', 'shop_front'], roof: [['roof_stair', 0.25, 0.6], ['roof_ac', 0.55, 0.3], ['roof_ac', 0.7, 0.3], ['roof_ac', 0.55, 0.62], ['roof_antenna', 0.8, 0.75]], rails: true },
  precast: { bay: ['precast_win'], side: 'precast_wide', alt: 'precast_blank', back: 'precast_blank', corner: 'precast_corner', top: 'precast_top', topC: 'precast_top_corner',
    ground: ['shop_front', 'shop_awning', 'shop_front', 'shop_door'], roof: [['roof_stair', 0.7, 0.6], ['roof_ac', 0.3, 0.3], ['roof_vent', 0.45, 0.65], ['roof_tank', 0.2, 0.7]] },
  clad: { bay: ['clad_win'], side: 'clad_win', alt: 'clad_blank', back: 'clad_blank', corner: 'clad_corner', top: 'clad_top', topC: 'clad_top_corner',
    ground: ['shop_awning', 'shop_front', 'shop_door', 'shop_awning'], roof: [['roof_stair', 0.3, 0.6], ['roof_ac', 0.65, 0.3], ['roof_ac', 0.65, 0.6], ['roof_vent', 0.75, 0.8]], rails: true },
};

// A chunk's placements: 16 floats each (piece, x, y, z, yaw, sx, sy, sz, tint rgb, seed,
// u0, v0 (where the piece sits on its face, for the photo textures), style, spare).
export const KIT_STRIDE = 16;
export class KitList {
  constructor() { this.f = null; this.n = 0; }
  reserve(n) {
    const need = (this.n + n) * KIT_STRIDE;
    if (this.f && this.f.length >= need) return;
    const f = new Float32Array(Math.max(need, this.f ? this.f.length * 2 : 2048 * KIT_STRIDE));
    if (this.f) f.set(this.f.subarray(0, this.n * KIT_STRIDE));
    this.f = f;
  }
}

export class CityKit {
  constructor(scene, material) {
    this.scene = scene; this.material = material;
    this.names = []; this.index = {}; this.meshes = []; this.tris = [];
    this.ready = false;
  }

  async load(url) {
    const gltf = await modelLoader().loadAsync(url);
    plainFloats(gltf.scene);
    gltf.scene.updateMatrixWorld(true);
    const roots = gltf.scene.children.slice();
    for (const root of roots) {
      const geo = this._merge(root);
      if (!geo) continue;
      const i = this.names.length;
      this.names.push(root.name); this.index[root.name] = i;
      this.tris.push(geo.index.count / 3);
      const mesh = new THREE.InstancedMesh(geo, this.material, 1);
      mesh.count = 0; mesh.visible = false;
      mesh.frustumCulled = false;                 // spread along the road: culling would rarely help
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = false; mesh.receiveShadow = false;   // the shader box casts the building's shadow
      mesh.layers.set(1);                         // main camera only: the reflection probe sees the box
      this._attrs(mesh, 64);
      this.scene.add(mesh);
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
      for (const gr of groups) { parts.push({ o, g, gr, m: mats[gr.materialIndex || 0] }); }
      nv += g.attributes.position.count * groups.length; ni += groups.reduce((a, gr) => a + gr.count, 0);
    });
    if (!parts.length) return null;
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), uv1 = new Float32Array(nv * 2);
    const kc = new Float32Array(nv * 4), km = new Float32Array(nv * 2), idx = new Uint32Array(ni);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), m4 = new THREE.Matrix4(), n3 = new THREE.Matrix3(), v = new THREE.Vector3();
    let bv = 0, bi = 0;
    for (const { o, g, gr, m } of parts) {
      m4.multiplyMatrices(inv, o.matrixWorld); n3.getNormalMatrix(m4);
      const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, U1 = g.attributes.uv1, I = g.index;
      const RM = this.roleMap || ROLE;
      const role = RM[m.name] !== undefined ? RM[m.name] : RM[m.name.split('_')[0]] !== undefined ? RM[m.name.split('_')[0]] : 3;
      const c = m.color || new THREE.Color(0.5, 0.5, 0.5), rough = m.roughness !== undefined ? m.roughness : 0.8, metal = m.metalness || 0;
      for (let i = 0; i < P.count; i++) {
        v.fromBufferAttribute(P, i).applyMatrix4(m4); pos.set([v.x, v.y, v.z], (bv + i) * 3);
        if (N) { v.fromBufferAttribute(N, i).applyMatrix3(n3).normalize(); nor.set([v.x, v.y, v.z], (bv + i) * 3); }
        if (U) { uv[(bv + i) * 2] = U.getX(i); uv[(bv + i) * 2 + 1] = U.getY(i); }
        if (U1) { uv1[(bv + i) * 2] = U1.getX(i); uv1[(bv + i) * 2 + 1] = U1.getY(i); }
        kc.set([c.r, c.g, c.b, role], (bv + i) * 4); km[(bv + i) * 2] = rough; km[(bv + i) * 2 + 1] = metal;
      }
      for (let k = 0; k < gr.count; k++) idx[bi + k] = bv + (I ? I.getX(gr.start + k) : gr.start + k);
      bv += P.count; bi += gr.count;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, bv * 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor.subarray(0, bv * 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv.subarray(0, bv * 2), 2));
    geo.setAttribute('uv1', new THREE.BufferAttribute(uv1.subarray(0, bv * 2), 2));
    geo.setAttribute('kc', new THREE.BufferAttribute(kc.subarray(0, bv * 4), 4));
    geo.setAttribute('km', new THREE.BufferAttribute(km.subarray(0, bv * 2), 2));
    geo.setIndex(new THREE.BufferAttribute(bv > 65535 ? idx.subarray(0, bi) : Uint16Array.from(idx.subarray(0, bi)), 1));
    return geo;
  }

  // Instance buffers for up to n placements of one piece (matrix, hsk: tint + seed, hsk2: u0, v0, style).
  _attrs(mesh, n) {
    const im = new THREE.InstancedBufferAttribute(new Float32Array(n * 16), 16);
    const k1 = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    const k2 = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    for (const a of [im, k1, k2]) a.setUsage(THREE.DynamicDrawUsage);
    if (mesh.instanceMatrix) mesh.instanceMatrix.onUploadCallback = null;
    mesh.instanceMatrix = im;
    mesh.geometry.setAttribute('hsk', k1); mesh.geometry.setAttribute('hsk2', k2);
    mesh.userData.cap = n;
  }

  // Lay out one building into list. Footprint: nx bays along the front (the road face),
  // nz bays deep, floors storeys counting the ground one. (ox, oz): the front-left corner
  // in the world, th: the angle that turns the kit frame (front along +x, outward +z) into
  // the world, y0: street level. Returns the roof line (above y0).
  building(list, style, nx, nz, floors, ox, y0, oz, th, tint, seed) {
    const S = STYLES[style], si = KIT_STYLES.indexOf(style), I = this.index;
    const c0 = Math.cos(th), s0 = Math.sin(th);
    const ytop = KIT_GH + (floors - 1) * KIT_ST;
    const nPer = (2 * nx + 2 * nz) * (floors + 1) + 4 * (floors + 1) + 16 + 2 * nx;
    list.reserve(nPer);
    const f = list.f;
    const put = (name, fx, fz, fyaw, lx, y, lz, u0) => {
      const p = I[name];
      if (p === undefined) return;
      // R_y(fyaw) (lx, lz), then the face origin, then the building frame
      const cf = Math.cos(fyaw), sf = Math.sin(fyaw);
      const ax = fx + lx * cf + lz * sf, az = fz - lx * sf + lz * cf;
      const o = list.n * KIT_STRIDE;
      f[o] = p; f[o + 1] = ox + ax * c0 + az * s0; f[o + 2] = y0 + y; f[o + 3] = oz - ax * s0 + az * c0; f[o + 4] = th + fyaw;
      f[o + 5] = 1; f[o + 6] = 1; f[o + 7] = 1;
      f[o + 8] = tint[0]; f[o + 9] = tint[1]; f[o + 10] = tint[2]; f[o + 11] = seed;
      f[o + 12] = u0; f[o + 13] = y; f[o + 14] = si; f[o + 15] = 0;
      list.n++;
    };
    const Lx = nx * KIT_BAY, Lz = nz * KIT_BAY, H = Math.PI / 2;
    const faces = [[0, 0, 0, nx, 0], [Lx, 0, H, nz, 1], [Lx, -Lz, 2 * H, nx, 2], [0, -Lz, 3 * H, nz, 1]];
    // the back (away from the road) stays the shader box: it is seldom seen, and dropping
    // it saves about a tenth of the kit's triangles
    for (let fi = 0; fi < 4; fi++) {
      if (fi === 2) continue;
      const [fx, fz, fyaw, n, which] = faces[fi];
      const L = n * KIT_BAY, uf = fi * 40;          // faces apart on the photo texture
      for (let i = 0; i < n; i++) {
        const g = which === 2 ? 'shop_pier_n' : S.ground[(i + fi) % S.ground.length];
        if (g === 'shop_pier_n') { put(g, fx, fz, fyaw, i * KIT_BAY, 0, 0, uf + i * KIT_BAY); put(g, fx, fz, fyaw, i * KIT_BAY + 1.5, 0, 0, uf + i * KIT_BAY + 1.5); }
        else put(g, fx, fz, fyaw, i * KIT_BAY, 0, 0, uf + i * KIT_BAY);
        const p = which === 0 ? S.bay[i % S.bay.length] : which === 1 ? (i % 3 !== 1 ? S.side : S.alt) : S.back;
        for (let k = 0; k < floors - 1; k++) put(p, fx, fz, fyaw, i * KIT_BAY, KIT_GH + k * KIT_ST, 0, uf + i * KIT_BAY);
        put(S.top, fx, fz, fyaw, i * KIT_BAY, ytop, 0, uf + i * KIT_BAY);
      }
      put('shop_corner', fx, fz, fyaw, L, 0, 0, uf + L);
      for (let k = 0; k < floors - 1; k++) put(S.corner, fx, fz, fyaw, L, KIT_GH + k * KIT_ST, 0, uf + L);
      put(S.topC, fx, fz, fyaw, L, ytop, 0, uf + L);
    }
    for (const [name, u, v] of S.roof) put(name, 0, 0, 0, u * Lx, ytop, -v * Lz, 0);
    if (S.rails) for (let i = 0; i < nx - 1; i++) put('roof_rail', 0, 0, 0, 1.5 + i * KIT_BAY, ytop, -1.5, 0);
    return ytop;
  }

  // Fill the instance buffers from the given lists (the chunks in range). Positions are
  // written relative to originZ (the mesh sits there), so float precision holds far down
  // the road. Allocates only when a piece needs more room than it has had so far.
  // (zMin, zMax: only the placements standing between them, for the parked cars)
  fill(lists, originZ, zMin = -Infinity, zMax = Infinity) {
    const n = this.meshes.length, cnt = this._cnt || (this._cnt = new Int32Array(n));
    cnt.fill(0);
    for (const L of lists) for (let i = 0; i < L.n; i++) { const z = L.f[i * KIT_STRIDE + 3]; if (z >= zMin && z <= zMax) cnt[L.f[i * KIT_STRIDE]]++; }
    for (let p = 0; p < n; p++) if (cnt[p] > this.meshes[p].userData.cap) this._attrs(this.meshes[p], Math.ceil(cnt[p] * 1.5));
    cnt.fill(0);
    for (const L of lists) {
      const f = L.f;
      for (let i = 0; i < L.n; i++) {
        if (!(f[i * KIT_STRIDE + 3] >= zMin && f[i * KIT_STRIDE + 3] <= zMax)) continue;
        const o = i * KIT_STRIDE, p = f[o], mesh = this.meshes[p], k = cnt[p]++;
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
        for (const at of [mesh.instanceMatrix, g.hsk, g.hsk2]) { at.clearUpdateRanges ? at.clearUpdateRanges() : null; at.needsUpdate = true; }
        draws++; tris += cnt[p] * this.tris[p];
      }
    }
    this.stats = { draws, tris, instances: cnt.reduce((x, y) => x + y, 0) };
  }

  hide() { for (const m of this.meshes) { m.visible = false; m.count = 0; } }

  dispose() {
    for (const m of this.meshes) { this.scene.remove(m); m.geometry.dispose(); m.dispose(); }
    this.meshes.length = 0; this.ready = false;
  }
}

// Parked cars at street level in the city (world pass 11): the traffic pack's models, simplified
// to about 1.1k triangles each (normals rebuilt here, smooth) (assets/env/parked.glb, built by the world pass 11 tool
// parked-pack.mjs from assets/cars/t_*.glb), one instanced mesh per model for the whole road.
// The same lists and buffers as the building kit: a placement's piece is the model, its tint
// the paint, its seed picks nothing yet. Roles (kc.a): 0 paint 1 glass 2 head lamp 3 tail
// lamp 4 wheel.
export const PARK_MODELS = ['t_sedan', 't_hatch', 't_suv', 't_van', 't_compact', 't_pickup'];
export class ParkedCars extends CityKit {
  constructor(scene, material) {
    super(scene, material);
    this.roleMap = { paint: 0, glass: 1, glass_dark: 1, light_head: 2, light_tail: 3, wheel: 4, light: 2 };
  }
  async load(url) {
    await super.load(url);
    for (const m of this.meshes) m.geometry.computeVertexNormals();
    // each model stands on y = 0, centred on its footprint (as the traffic pack is built)
    this.size = this.meshes.map((m) => { m.geometry.computeBoundingBox(); const b = m.geometry.boundingBox; return [b.max.x - b.min.x, b.max.z - b.min.z, b.min.y]; });
    for (const m of this.meshes) m.receiveShadow = true;
    return this;
  }
}
