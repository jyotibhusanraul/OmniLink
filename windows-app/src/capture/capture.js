const { ipcRenderer } = require('electron');

let stream = null;
let video = null;
let canvas = null;
let ctx = null;
let timer = null;
let busy = false;

let audioStream = null;
let audioCtx = null;
let audioProcessor = null;

let currentConfig = {
  sourceId: null,
  monitorIndex: 0,
  fps: 24,
  quality: 0.65,
  maxWidth: 1280,
};

async function stopCapture() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (stream) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    stream = null;
  }
  if (video) {
    video.srcObject = null;
    video = null;
  }
  busy = false;
}

async function startCapture(config) {
  const needsRestart = !stream || currentConfig.sourceId !== config.sourceId;
  currentConfig = { ...currentConfig, ...config };

  if (needsRestart) {
    await stopCapture();
    if (!currentConfig.sourceId) return;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: currentConfig.sourceId,
            maxFrameRate: 60,
          },
        },
      });
      video = document.createElement('video');
      video.muted = true;
      video.srcObject = stream;
      await video.play();
    } catch (err) {
      ipcRenderer.send('capture-error', err.message || String(err));
      return;
    }
  }

  if (timer) clearInterval(timer);
  const intervalMs = Math.max(16, Math.round(1000 / Math.max(5, Math.min(60, currentConfig.fps))));
  timer = setInterval(captureTick, intervalMs);
}

async function captureTick() {
  if (busy || !video || video.readyState < 2 || video.videoWidth === 0) return;
  busy = true;
  try {
    const srcW = video.videoWidth;
    const srcH = video.videoHeight;
    const scale = srcW > currentConfig.maxWidth ? currentConfig.maxWidth / srcW : 1;
    const outW = Math.max(2, Math.round(srcW * scale));
    const outH = Math.max(2, Math.round(srcH * scale));

    if (!canvas || canvas.width !== outW || canvas.height !== outH) {
      canvas = new OffscreenCanvas(outW, outH);
      ctx = canvas.getContext('2d', { alpha: false });
    }

    ctx.drawImage(video, 0, 0, outW, outH);
    const blob = await canvas.convertToBlob({
      type: 'image/jpeg',
      quality: Math.max(0.2, Math.min(0.95, currentConfig.quality)),
    });
    const arrBuf = await blob.arrayBuffer();
    ipcRenderer.send('captured-screen-frame', {
      width: outW,
      height: outH,
      monitorIndex: currentConfig.monitorIndex,
      bytes: new Uint8Array(arrBuf),
    });
  } catch {
    // Ignore transient capture error
  } finally {
    busy = false;
  }
}

async function stopAudioCapture() {
  if (audioProcessor) {
    try {
      audioProcessor.disconnect();
    } catch {}
    audioProcessor = null;
  }
  if (audioCtx) {
    try {
      await audioCtx.close();
    } catch {}
    audioCtx = null;
  }
  if (audioStream) {
    for (const track of audioStream.getTracks()) track.stop();
    audioStream = null;
  }
}

async function startAudioCapture(sourceId) {
  await stopAudioCapture();
  try {
    audioStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
        },
      },
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxWidth: 16,
          maxHeight: 16,
          maxFrameRate: 1,
        },
      },
    });
    const audioTrackStream = new MediaStream(audioStream.getAudioTracks());
    if (audioTrackStream.getAudioTracks().length === 0) return;

    audioCtx = new AudioContext({ sampleRate: 44100 });
    const src = audioCtx.createMediaStreamSource(audioTrackStream);
    audioProcessor = audioCtx.createScriptProcessor(2048, 1, 1);
    audioProcessor.onaudioprocess = (e) => {
      const floatSamples = e.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(floatSamples.length);
      for (let i = 0; i < floatSamples.length; i++) {
        const s = Math.max(-1, Math.min(1, floatSamples[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      ipcRenderer.send('captured-audio-frame', {
        sampleRate: audioCtx.sampleRate,
        channels: 1,
        bytes: new Uint8Array(pcm.buffer),
      });
    };
    src.connect(audioProcessor);
    audioProcessor.connect(audioCtx.destination);
  } catch (err) {
    ipcRenderer.send('capture-error', `PC Audio capture error: ${err.message || err}`);
  }
}

ipcRenderer.on('capture-start', (_, config) => startCapture(config));
ipcRenderer.on('capture-stop', () => stopCapture());
ipcRenderer.on('audio-capture-start', (_, sourceId) => startAudioCapture(sourceId));
ipcRenderer.on('audio-capture-stop', () => stopAudioCapture());
