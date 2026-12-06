const SAMPLE_MS = 125;
const HOLD_MS = 650;
const RELEASE_MS = 650;
const MAX_SAMPLE_GAP_MS = 525;
const MAX_FRAME_SIDE = 512;

function abortError() {
  return new DOMException('Hand signals were switched off.', 'AbortError');
}

function drawFrame(video, context) {
  const scale = Math.min(1, MAX_FRAME_SIDE / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  const canvas = context.canvas;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.drawImage(video, 0, 0, width, height);
  return canvas;
}

async function workerDetector(signal) {
  const canvas = new OffscreenCanvas(1, 1);
  const context = canvas.getContext('2d', { alpha: false });
  if (!context || !canvas.transferToImageBitmap) throw new Error('Frame transfer is unavailable.');

  const worker = new Worker(new URL('./vision-worker.js', import.meta.url));
  let pending;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    worker.terminate();
    if (pending) pending.reject(abortError());
    pending = null;
    canvas.width = canvas.height = 1;
  }
  signal.addEventListener('abort', close, { once: true });
  worker.onmessage = ({ data }) => {
    const request = pending;
    pending = null;
    if (data.error) request?.reject(new Error(data.error));
    else request?.resolve(data.raised);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    pending?.reject(new Error(event.message || 'The local hand detector could not run.'));
    pending = null;
    close();
  };
  function request(data, transfer = []) {
    if (closed || signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      try {
        worker.postMessage(data, transfer);
      } catch (error) {
        pending = null;
        reject(error);
      }
    });
  }
  try {
    await request({ type: 'load' });
    return {
      async sample(video, timestamp) {
        const frame = drawFrame(video, context).transferToImageBitmap();
        try {
          return await request({ type: 'frame', frame, timestamp }, [frame]);
        } finally {
          frame.close();
        }
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

async function openDetector(signal) {
  if (typeof Worker === 'function' && typeof OffscreenCanvas === 'function') {
    try {
      return await workerDetector(signal);
    } catch (error) {
      if (signal.aborted) throw error;
      // Some browsers expose workers but cannot create a WebGL context there.
    }
  }
  const { loadHandModel, hasRaisedPalm } = await import('./hand-model.js');
  if (signal.aborted) throw abortError();
  const frameCanvas = document.createElement('canvas');
  const context = frameCanvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Camera frames are unavailable in this browser.');
  const graphicsCanvas = document.createElement('canvas');
  let model;
  function close() {
    try {
      model?.close();
    } finally {
      const gl = graphicsCanvas.getContext('webgl2') || graphicsCanvas.getContext('webgl');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      frameCanvas.width = frameCanvas.height = 1;
    }
  }
  try {
    model = await loadHandModel(graphicsCanvas, signal);
    if (signal.aborted) throw abortError();
  } catch (error) {
    close();
    throw error;
  }
  return {
    sample(video, timestamp) {
      return hasRaisedPalm(model, drawFrame(video, context), timestamp);
    },
    close,
  };
}

// The caller owns the video element and its MediaStream. Optionally pass
// { signal } to cancel while the lazy-loaded model is still initializing.
export async function startHandSignals(video, onRaised, onState = () => {}, { signal } = {}) {
  const controller = new AbortController();
  let detector;
  let timer;
  let ended = false;
  let pendingFrame = false;
  let lastMediaTime = -1;
  let lastSampleAt = -Infinity;
  let heldSince = null;
  let releasedSince = null;
  let latched = false;
  let visibilityRevision = 0;
  const videoSource = video?.srcObject;
  const videoTrack = videoSource?.getVideoTracks?.()[0];

  function finish(state, detail) {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    document.removeEventListener('visibilitychange', visibilityChanged);
    window.removeEventListener('pagehide', stop);
    video?.removeEventListener('ended', stop);
    videoTrack?.removeEventListener('ended', stop);
    controller.abort();
    detector?.close();
    onState(state, detail);
  }
  function stop() {
    finish('stopped', 'Hand signals are off.');
  }
  function fail(error) {
    const message = String(error?.message || 'The local hand detector could not run.')
      .split('\n')[0].slice(0, 180);
    finish('error', `Hand signals unavailable. ${message}`);
  }
  function resetHold() {
    heldSince = releasedSince = null;
    lastSampleAt = -Infinity;
  }
  function observe(raised, now) {
    if (now - lastSampleAt > MAX_SAMPLE_GAP_MS) resetHold();
    lastSampleAt = now;
    if (raised) {
      releasedSince = null;
      heldSince ??= now;
      if (!latched && now - heldSince >= HOLD_MS) {
        latched = true;
        onRaised();
      }
    } else {
      heldSince = null;
      releasedSince ??= now;
      if (now - releasedSince >= RELEASE_MS) latched = false;
    }
  }
  function schedule(delay) {
    clearTimeout(timer);
    if (!ended && !document.hidden && !pendingFrame) timer = setTimeout(sample, delay);
  }
  function visibilityChanged() {
    visibilityRevision++;
    resetHold();
    schedule(0);
  }
  async function sample() {
    if (ended || document.hidden || pendingFrame) return;
    if (video.srcObject !== videoSource || videoTrack?.readyState === 'ended') {
      stop();
      return;
    }
    const now = performance.now();
    if (!video.paused && video.readyState >= 2 && video.videoWidth && video.videoHeight
        && video.currentTime !== lastMediaTime) {
      lastMediaTime = video.currentTime;
      const revision = visibilityRevision;
      pendingFrame = true;
      try {
        const raised = await detector.sample(video, now);
        if (!ended && !document.hidden && revision === visibilityRevision) observe(raised, now);
      } catch (error) {
        if (!ended) fail(error);
      } finally {
        pendingFrame = false;
      }
    }
    schedule(Math.max(55, SAMPLE_MS - (performance.now() - now)));
  }

  try {
    if (signal?.aborted) {
      stop();
      throw abortError();
    }
    if (!video || typeof onRaised !== 'function') {
      throw new TypeError('A camera video and a hand signal callback are required.');
    }
    signal?.addEventListener('abort', stop, { once: true });
    window.addEventListener('pagehide', stop, { once: true });
    video.addEventListener('ended', stop, { once: true });
    videoTrack?.addEventListener('ended', stop, { once: true });
    onState('loading', 'Loading the on-device hand model…');
    detector = await openDetector(controller.signal);
    if (ended) {
      detector.close();
      throw abortError();
    }
    document.addEventListener('visibilitychange', visibilityChanged);
    onState('ready', 'Hold an open hand in the upper half of your camera.');
    schedule(0);
    return stop;
  } catch (error) {
    if (!ended) fail(error);
    throw error;
  }
}
