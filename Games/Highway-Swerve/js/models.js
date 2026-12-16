// Loading glTF models. The files are stored compressed (quantized vertex data
// packed with meshopt: see tools/models/compress.mjs), which makes them about
// a tenth of the size to download. The loader unpacks them, and plainFloats
// turns the quantized numbers back into ordinary floats, so the rest of the
// game (denting panels, merging traffic into instanced meshes) works on the
// same kind of geometry whether a file was compressed or not.
import * as THREE from 'three';
import { GLTFLoader } from '../lib/GLTFLoader.js';
import { MeshoptDecoder } from '../lib/meshopt_decoder.module.js';

export function modelLoader() {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}

// Every vertex attribute of every mesh under `root` as a plain Float32 array.
export function plainFloats(root) {
  const done = new Set();
  root.traverse((o) => {
    const g = o.geometry;
    if (!g || done.has(g)) return;
    done.add(g);
    for (const name of Object.keys(g.attributes)) {
      const a = g.attributes[name];
      if (!a.isInterleavedBufferAttribute && a.array instanceof Float32Array && !a.normalized) continue;
      const n = a.count, size = a.itemSize, out = new Float32Array(n * size);
      for (let i = 0; i < n; i++) {
        out[i * size] = a.getX(i);
        if (size > 1) out[i * size + 1] = a.getY(i);
        if (size > 2) out[i * size + 2] = a.getZ(i);
        if (size > 3) out[i * size + 3] = a.getW(i);
      }
      g.setAttribute(name, new THREE.BufferAttribute(out, size));
    }
  });
  return root;
}
