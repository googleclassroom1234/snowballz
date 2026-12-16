// Decodes one kit texture (see envkit.js) off the main thread: fetch the JPEG,
// decode it flipped so v runs up (as three's image textures do), at the size
// asked for, and send its RGBA pixels back.
self.onmessage = async (e) => {
  const { url, px, key, layer } = e.data;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    const bmp = await createImageBitmap(await res.blob(), { imageOrientation: 'flipY', colorSpaceConversion: 'none', premultiplyAlpha: 'none', resizeWidth: px, resizeHeight: px, resizeQuality: 'high' });
    const cv = new OffscreenCanvas(px, px), g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, px, px);
    bmp.close();
    const d = g.getImageData(0, 0, px, px).data;
    self.postMessage({ key, layer, px, buf: d.buffer }, [d.buffer]);
  } catch (err) {
    self.postMessage({ key, layer, error: String(err && err.message || err) });
  }
};
