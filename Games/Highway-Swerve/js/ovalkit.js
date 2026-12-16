// Photo-scanned surface detail for the oval (oval.js): the few sets of the highway's texture
// kit (assets/env/kit/, CC0, see assets/env/CREDITS.md) that the speedway uses, packed into
// two texture arrays per map, as envkit.js does for the highway:
//   uOkC1 / uOkN1 / uOkO1  the racing surface's asphalt, 1024 px on high, 512 on medium
//   uOkC5 / uOkO5          the rest at 512 px, layers OK_5 (their normal maps are not used:
//                          uOkN5 stays a placeholder)
// (C albedo, sRGB; N normal map, OpenGL convention; O ambient occlusion, roughness, height).
// The files are the highway's own, so a browser that has driven the highway has them cached;
// they are decoded in the highway's worker (envkit-worker.js) and nothing waits for them:
// until they are in (and on 'low', or if anything fails) uOk stays 0 and the oval's shaders
// run their procedural path.
import * as THREE from 'three';

export const OK_5 = ['asphalt_patched', 'ground_dirt', 'ground_drygrass'];
const SETS = { 1: ['asphalt_a'], 5: OK_5 };
const MAPS = { 1: ['c', 'n', 'o'], 5: ['c', 'o'] };

function placeholder(srgb) {
  const t = new THREE.DataArrayTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, 1);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

export function ovalKitUniforms() {
  return {
    uOk: { value: 0 },
    uOkC1: { value: placeholder(true) }, uOkN1: { value: placeholder(false) }, uOkO1: { value: placeholder(false) },
    uOkC5: { value: placeholder(true) }, uOkN5: { value: placeholder(false) }, uOkO5: { value: placeholder(false) },
  };
}

// px1: size of the asphalt (1024 or 512). upload(tex) pushes one finished array to the GPU,
// or is null. Resolves to { C1, N1, O1, C5, O5 }.
export function loadOvalKit(px1, upload) {
  const base = new URL('../assets/env/kit/', import.meta.url).href;
  return new Promise((resolve, reject) => {
    let worker;
    // the worker carries this module's ?v= stamp (tools/stamp.mjs), which covers the worker's content too
    try { worker = new Worker(new URL('./envkit-worker.js' + new URL(import.meta.url).search, import.meta.url)); } catch (e) { reject(e); return; }
    const size = { 1: px1, 5: 512 }, data = {}, jobs = [];
    for (const g of ['1', '5']) for (const m of MAPS[g]) {
      const key = m.toUpperCase() + g, px = size[g];
      data[key] = new Uint8Array(px * px * 4 * SETS[g].length);
      SETS[g].forEach((name, layer) => jobs.push({ url: `${base}${name}_${m === 'o' ? 'orm' : m}.jpg`, px, key, layer }));
    }
    let left = jobs.length, failed = false;
    const fail = (msg) => { if (failed) return; failed = true; worker.terminate(); reject(new Error(msg)); };
    worker.onmessage = (e) => {
      const r = e.data;
      if (failed) return;
      if (r.error) { fail(r.error); return; }
      data[r.key].set(new Uint8Array(r.buf), r.px * r.px * 4 * r.layer);
      if (--left > 0) return;
      worker.terminate();
      const out = {}, keys = Object.keys(data);
      for (const key of keys) {
        const g = key[1], px = size[g];
        const t = new THREE.DataArrayTexture(data[key], px, px, SETS[g].length);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
        t.generateMipmaps = true; t.anisotropy = key[0] === 'C' ? 4 : 2;     // as on the highway (envkit.js)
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
    worker.onerror = (e) => fail(e.message || 'oval kit worker failed');
    for (const j of jobs) worker.postMessage(j);
  });
}
