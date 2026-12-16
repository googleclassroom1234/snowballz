// Photo-scanned surface textures for the world shaders: 14 CC0 sets in
// assets/env/kit/ (see assets/env/CREDITS.md), each an albedo, a normal map and
// an ORM map (R ambient occlusion, G roughness, B height).
//
// They are packed into six texture arrays, so a material that uses many sets
// still binds only six samplers:
//   uKitC1 / uKitN1 / uKitO1  the 1024 px sets (512 on medium), layers KIT_1K
//   uKitC5 / uKitN5 / uKitO5  the 512 px sets, layers KIT_5
// Until the files are in (and on 'low', or if anything fails) the uniforms hold
// 1x1 placeholders and uKit stays 0, so the shaders run their old procedural path.
//
// Nothing waits for this: the files are fetched and decoded in a worker
// (envkit-worker.js) after the road is built, copied into the arrays here, then
// uploaded one array at a time and switched on together.
import * as THREE from 'three';

export const KIT_1K = ['asphalt_a', 'asphalt_patched', 'concrete_barrier', 'concrete_cast', 'brick_red'];
export const KIT_5 = ['brick_dark', 'stone_ashlar', 'concrete_board', 'metal_corrugated', 'roof_bitumen', 'ground_gravel', 'ground_drygrass', 'ground_dirt', 'container_steel'];
const MAPS = ['c', 'n', 'o'];

function placeholder(srgb) {
  const t = new THREE.DataArrayTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, 1);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

// The uniforms every kit-aware material shares (one object each).
export function kitUniforms() {
  return {
    uKit: { value: 0 },
    uKitC1: { value: placeholder(true) }, uKitN1: { value: placeholder(false) }, uKitO1: { value: placeholder(false) },
    uKitC5: { value: placeholder(true) }, uKitN5: { value: placeholder(false) }, uKitO5: { value: placeholder(false) },
    // the open-country zones' photo sets (js/zones/: ZONE_TEX, assets/env/zones/tex/), 512 px;
    // uKitZ stays 0 until they are in (loadZoneTex)
    uKitZ: { value: 0 },
    uKitCZ: { value: placeholder(true) }, uKitNZ: { value: placeholder(false) }, uKitOZ: { value: placeholder(false) },
  };
}

// The zones' photo sets: names (ZONE_TEX) from base (assets/env/zones/tex/), each
// <name>_{c,n,orm}.jpg, decoded in the same worker and packed into three 512 px arrays.
// Resolves to { CZ, NZ, OZ }. Kept apart from loadKit, so a missing zone file never costs the
// highway its own textures.
export function loadZoneTex(names, base, upload) {
  return new Promise((resolve, reject) => {
    if (!names.length) { reject(new Error('no zone textures')); return; }
    let worker;
    try { worker = new Worker(new URL('./envkit-worker.js' + new URL(import.meta.url).search, import.meta.url)); } catch (e) { reject(e); return; }
    const px = 512, data = {}, jobs = [];
    for (const m of MAPS) {
      const key = m.toUpperCase() + 'Z';
      data[key] = new Uint8Array(px * px * 4 * names.length);
      names.forEach((name, layer) => jobs.push({ url: new URL(`${base}${name}_${m === 'o' ? 'orm' : m}.jpg`, import.meta.url).href, px, key, layer }));
    }
    let left = jobs.length, failed = false;
    const fail = (msg) => { if (failed) return; failed = true; worker.terminate(); reject(new Error(msg)); };
    worker.onmessage = (e) => {
      const r = e.data;
      if (failed) return;
      if (r.error) {
        // one missing or broken file leaves its layer flat (mid grey, a level normal, rough
        // and unoccluded) rather than every zone's photos off; the console names it
        console.warn('zone texture', names[r.layer], r.key, r.error);
        const fill = r.key[0] === 'C' ? [128, 128, 128, 255] : r.key[0] === 'N' ? [128, 128, 255, 255] : [255, 204, 0, 255];
        const a = data[r.key], o = px * px * 4 * r.layer;
        for (let i = 0; i < px * px * 4; i += 4) { a[o + i] = fill[0]; a[o + i + 1] = fill[1]; a[o + i + 2] = fill[2]; a[o + i + 3] = fill[3]; }
      } else data[r.key].set(new Uint8Array(r.buf), r.px * r.px * 4 * r.layer);
      if (--left > 0) return;
      worker.terminate();
      const out = {}, keys = Object.keys(data);
      for (const key of keys) {
        const t = new THREE.DataArrayTexture(data[key], px, px, names.length);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
        t.generateMipmaps = true; t.anisotropy = key[0] === 'C' ? 4 : 2;
        if (key[0] === 'C') t.colorSpace = THREE.SRGBColorSpace;
        t.onUpdate = () => { t.image.data = null; t.onUpdate = null; };
        t.needsUpdate = true;
        out[key] = t;
      }
      let i = 0;
      const next = () => {
        if (i >= keys.length) { resolve(out); return; }
        try { if (upload) upload(out[keys[i]]); } catch (err) { reject(err); return; }
        i++; setTimeout(next, 60);
      };
      next();
    };
    worker.onerror = (e) => fail(e.message || 'zone texture worker failed');
    for (const j of jobs) worker.postMessage(j);
  });
}

// Fetch, decode and pack the kit. px1: size of the 1024 px sets on this tier (1024 or 512).
// upload(tex): pushes one finished array to the GPU (renderer.initTexture), or null to leave
// the upload to the first frame that draws it. Resolves to { C1, N1, O1, C5, N5, O5 }.
export function loadKit(base, px1, upload) {
  return new Promise((resolve, reject) => {
    let worker;
    // the worker carries this module's ?v= stamp (tools/stamp.mjs), which covers the worker's content too
    try { worker = new Worker(new URL('./envkit-worker.js' + new URL(import.meta.url).search, import.meta.url)); } catch (e) { reject(e); return; }
    const groups = { 1: { names: KIT_1K, px: px1 }, 5: { names: KIT_5, px: 512 } };
    const data = {}, jobs = [];
    for (const g of ['1', '5']) {
      const { names, px } = groups[g];
      for (const m of MAPS) {
        const key = m.toUpperCase() + g;
        data[key] = new Uint8Array(px * px * 4 * names.length);
        names.forEach((name, layer) => jobs.push({ url: new URL(`${base}${name}_${m === 'o' ? 'orm' : m}.jpg`, import.meta.url).href, px, key, layer }));
      }
    }
    let left = jobs.length, failed = false;
    worker.onmessage = (e) => {
      const r = e.data;
      if (failed) return;
      if (r.error) { failed = true; worker.terminate(); reject(new Error(r.error)); return; }
      data[r.key].set(new Uint8Array(r.buf), r.px * r.px * 4 * r.layer);
      if (--left > 0) return;
      worker.terminate();
      const out = {}, keys = Object.keys(data);
      for (const key of keys) {
        const g = key[1], px = groups[g].px, n = groups[g].names.length;
        const t = new THREE.DataArrayTexture(data[key], px, px, n);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
        // anisotropic filtering is most of what these cost on a grazing road: 8 taps on all
        // three maps took 0.3-0.4 ms a frame at 1944x1257 (Apple M5); the albedo keeps 4, the
        // normal and ORM maps (fine relief, which fades with distance anyway) 2
        t.generateMipmaps = true; t.anisotropy = key[0] === 'C' ? 4 : 2;
        if (key[0] === 'C') t.colorSpace = THREE.SRGBColorSpace;
        // once on the GPU the pixels are not needed again: let them go
        t.onUpdate = () => { t.image.data = null; t.onUpdate = null; };
        t.needsUpdate = true;
        out[key] = t;
      }
      // one array per task, so no single frame pays for all six uploads
      let i = 0;
      const next = () => {
        if (i >= keys.length) { resolve(out); return; }
        try { if (upload) upload(out[keys[i]]); } catch (err) { reject(err); return; }
        i++; setTimeout(next, 60);
      };
      next();
    };
    worker.onerror = (e) => { if (!failed) { failed = true; worker.terminate(); reject(new Error(e.message || 'kit worker failed')); } };
    for (const j of jobs) worker.postMessage(j);
  });
}
