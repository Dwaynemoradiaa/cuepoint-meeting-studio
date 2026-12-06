// The pinned MediaPipe runtime uses importScripts to load its WASM bootstrap.
// Keep this worker classic. Its dynamic import loads our shared ES module.
let detector;
let hasRaisedPalm;

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      const handModel = await import('./hand-model.js');
      hasRaisedPalm = handModel.hasRaisedPalm;
      detector = await handModel.loadHandModel(new OffscreenCanvas(1, 1));
      self.postMessage({ ready: true });
    } else if (data.type === 'frame') {
      const raised = hasRaisedPalm(detector, data.frame, data.timestamp);
      self.postMessage({ raised });
    }
  } catch (error) {
    self.postMessage({ error: error?.message || 'The local hand detector failed.' });
  } finally {
    data.frame?.close();
  }
};
