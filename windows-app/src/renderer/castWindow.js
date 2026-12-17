const castCanvas = document.getElementById('castCanvas');
const castCtx = castCanvas.getContext('2d', { alpha: false });
const castStage = document.getElementById('castStage');
const castHud = document.getElementById('castHud');
const castStatusDot = document.getElementById('castStatusDot');
const castWaitingOverlay = document.getElementById('castWaitingOverlay');
const castLockedBanner = document.getElementById('castLockedBanner');
const adbStatusPill = document.getElementById('adbStatusPill');
const adbActionMsg = document.getElementById('adbActionMsg');

let castRotation = 0;
let lastCastFrameSize = { width: 0, height: 0 };
let castFramesCount = 0;
let phoneScreenOn = true;
let stealthDimOn = false;
let castMuted = false;

let mediaRecorder = null;
let recordedChunks = [];

// Ultra-low-latency frame pipeline (drop stale queued frames, decode latest only)
let pendingFrame = null;
let isDecodingFrame = false;

// Audio sinks
const audioSinkMap = new Map();
let availableAudioOutputs = [];
const selectedOutputIds = new Set(['default']);

// Viewer WebSocket (direct localhost binary stream, zero IPC overhead)
let viewerWs = null;
let reconnectTimer = null;

function updateHudText() {
  const resText = lastCastFrameSize.width
    ? `${lastCastFrameSize.width}×${lastCastFrameSize.height}`
    : 'Waiting';
  const lockSuffix = phoneScreenOn ? '' : ' · Display OFF';
  castHud.textContent = `${resText} · ${castFramesCount} FPS${lockSuffix}`;
}

setInterval(() => {
  updateHudText();
  castFramesCount = 0;
}, 1000);

function updateScreenStateUi(isOn) {
  phoneScreenOn = isOn !== false;
  castLockedBanner.classList.toggle('visible', !phoneScreenOn);
  castStatusDot.classList.toggle('locked', !phoneScreenOn);
  if (lastCastFrameSize.width) {
    castStatusDot.classList.remove('waiting');
  }
}

async function processPendingFrames() {
  if (isDecodingFrame) return;
  isDecodingFrame = true;
  try {
    while (pendingFrame) {
      const frame = pendingFrame;
      pendingFrame = null;

      let bmp = null;
      try {
        const blob = new Blob([frame.bytes], { type: 'image/jpeg' });
        bmp = await createImageBitmap(blob);

        const rotated = castRotation % 180 !== 0;
        const targetW = rotated ? bmp.height : bmp.width;
        const targetH = rotated ? bmp.width : bmp.height;

        if (castCanvas.width !== targetW || castCanvas.height !== targetH) {
          castCanvas.width = targetW;
          castCanvas.height = targetH;
        }

        castCtx.save();
        castCtx.translate(targetW / 2, targetH / 2);
        castCtx.rotate((castRotation * Math.PI) / 180);
        castCtx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
        castCtx.restore();

        lastCastFrameSize = { width: frame.width || bmp.width, height: frame.height || bmp.height };
        castWaitingOverlay.style.display = 'none';
        castStatusDot.classList.remove('waiting');
        castFramesCount++;
      } catch {
        // Ignore malformed partial frame
      } finally {
        if (bmp) bmp.close();
      }
    }
  } finally {
    isDecodingFrame = false;
  }
}

function getOrCreateSink(deviceId, sampleRate, volRatio) {
  let sink = audioSinkMap.get(deviceId);
  if (!sink || sink.ctx.sampleRate !== sampleRate) {
    if (sink) sink.ctx.close().catch(() => {});
    const ctx = new AudioContext({ sampleRate });
    const comp = ctx.createDynamicsCompressor();
    const gain = ctx.createGain();
    comp.connect(gain);
    gain.connect(ctx.destination);
    if (deviceId && deviceId !== 'default' && typeof ctx.setSinkId === 'function') {
      ctx.setSinkId(deviceId).catch(() => {});
    }
    sink = { ctx, comp, gain, nextTime: ctx.currentTime };
    audioSinkMap.set(deviceId, sink);
  }
  sink.gain.gain.value = volRatio;
  return sink;
}

function schedulePcmOnSink(deviceId, int16, ch, sr, volRatio) {
  const sink = getOrCreateSink(deviceId, sr, volRatio);
  if (sink.ctx.state === 'suspended') sink.ctx.resume();
  const frameCount = Math.floor(int16.length / ch);
  if (frameCount <= 0) return;

  const audioBuf = sink.ctx.createBuffer(2, frameCount, sr);
  const left = audioBuf.getChannelData(0);
  const right = audioBuf.getChannelData(1);
  for (let i = 0; i < frameCount; i++) {
    const sL = int16[i * ch] / 32768.0;
    const sR = ch >= 2 ? int16[i * ch + 1] / 32768.0 : sL;
    left[i] = sL;
    right[i] = sR;
  }

  const src = sink.ctx.createBufferSource();
  src.buffer = audioBuf;
  src.connect(sink.comp);

  const now = sink.ctx.currentTime;
  if (sink.nextTime < now || sink.nextTime > now + 0.25) {
    sink.nextTime = now + 0.025;
  }
  src.start(sink.nextTime);
  sink.nextTime += audioBuf.duration;
}

function handleAudioPacket(sampleRate, channels, pcmBytes) {
  const winDeviceOn = document.getElementById('chkCastWindowsDevice').checked;
  const attachedOn = document.getElementById('chkCastAttachedDevices').checked;
  if (castMuted || (!winDeviceOn && !attachedOn)) return;

  const int16 = new Int16Array(pcmBytes.buffer, pcmBytes.byteOffset, Math.floor(pcmBytes.byteLength / 2));
  const targets = new Set();
  if (winDeviceOn) {
    targets.add(document.getElementById('selSpeakerOut').value || 'default');
  }
  if (attachedOn) {
    selectedOutputIds.forEach((id) => {
      if (id !== 'default' && id !== 'communications') targets.add(id);
    });
  }

  const volRatio = Number(document.getElementById('rngCastVol').value || 100) / 100;
  for (const id of targets) {
    schedulePcmOnSink(id, int16, channels, sampleRate, volRatio);
  }
}

function connectViewerSocket() {
  if (viewerWs && (viewerWs.readyState === WebSocket.OPEN || viewerWs.readyState === WebSocket.CONNECTING)) {
    return;
  }
  try {
    viewerWs = new WebSocket('ws://127.0.0.1:9876/?role=viewer');
    viewerWs.binaryType = 'arraybuffer';

    viewerWs.onopen = () => {
      castHud.textContent = 'Connected · Waiting for frames';
    };

    viewerWs.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'cast_screen_state') {
            updateScreenStateUi(msg.screenOn);
          }
        } catch {}
        return;
      }

      const buf = ev.data;
      if (!buf || buf.byteLength < 2) return;
      const view = new DataView(buf);
      const tag = view.getUint8(0);

      if (tag === 0x02 && buf.byteLength > 10) {
        const width = view.getUint32(1, false);
        const height = view.getUint32(5, false);
        const bytes = new Uint8Array(buf, 10);
        pendingFrame = { width, height, bytes };
        processPendingFrames();
      } else if (tag === 0x04 && buf.byteLength > 7) {
        const sampleRate = view.getUint32(1, false);
        const channels = view.getUint16(5, false);
        const pcmBytes = new Uint8Array(buf, 7);
        handleAudioPacket(sampleRate, channels, pcmBytes);
      }
    };

    viewerWs.onclose = () => {
      viewerWs = null;
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectViewerSocket();
        }, 700);
      }
    };

    viewerWs.onerror = () => {
      try { viewerWs.close(); } catch {}
    };
  } catch {
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectViewerSocket();
    }, 900);
  }
}

// Coordinate transform accounting for canvas rotation
function mapVisualToRaw(vx, vy) {
  const rot = ((castRotation % 360) + 360) % 360;
  if (rot === 90) return { nx: vy, ny: 1 - vx };
  if (rot === 180) return { nx: 1 - vx, ny: 1 - vy };
  if (rot === 270) return { nx: 1 - vy, ny: vx };
  return { nx: vx, ny: vy };
}

function getNormalizedPoint(e) {
  const rect = castCanvas.getBoundingClientRect();
  const vx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
  const vy = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
  return mapVisualToRaw(vx, vy);
}

// Interactive Mouse + Wheel + System Keyboard on Phone Cast canvas
let dragStart = null;

castCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

castCanvas.addEventListener('mousedown', (e) => {
  castStage.focus();
  if (e.button === 2) {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'back' });
    return;
  }
  if (e.button === 1) {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'home' });
    return;
  }
  if (e.button !== 0 || !lastCastFrameSize.width) return;

  const pt = getNormalizedPoint(e);
  dragStart = {
    nx: pt.nx,
    ny: pt.ny,
    clientX: e.clientX,
    clientY: e.clientY,
    ts: Date.now(),
  };
});

window.addEventListener('mouseup', (e) => {
  if (!dragStart || e.button !== 0 || !lastCastFrameSize.width) {
    dragStart = null;
    return;
  }
  const pt2 = getNormalizedPoint(e);
  const distPx = Math.hypot(e.clientX - dragStart.clientX, e.clientY - dragStart.clientY);
  const castW = lastCastFrameSize.width;
  const castH = lastCastFrameSize.height;

  if (distPx < 8) {
    window.omnilink.phoneRemoteInput({
      kind: 'tap',
      nx: dragStart.nx,
      ny: dragStart.ny,
      castW,
      castH,
      autoWake: !phoneScreenOn,
    });
  } else {
    window.omnilink.phoneRemoteInput({
      kind: 'swipe',
      nx1: dragStart.nx,
      ny1: dragStart.ny,
      nx2: pt2.nx,
      ny2: pt2.ny,
      castW,
      castH,
      durationMs: Math.min(850, Math.max(110, Date.now() - dragStart.ts)),
    });
  }
  dragStart = null;
});

castCanvas.addEventListener('wheel', (e) => {
  if (!lastCastFrameSize.width) return;
  e.preventDefault();
  const dy = e.deltaY > 0 ? -0.22 : 0.22;
  const p1 = mapVisualToRaw(0.5, 0.5);
  const p2 = mapVisualToRaw(0.5, 0.5 + dy);
  window.omnilink.phoneRemoteInput({
    kind: 'swipe',
    nx1: p1.nx,
    ny1: p1.ny,
    nx2: p2.nx,
    ny2: p2.ny,
    castW: lastCastFrameSize.width,
    castH: lastCastFrameSize.height,
    durationMs: 160,
  });
}, { passive: false });

castStage.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
  if (e.key === 'Backspace') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'backspace' });
  } else if (e.key === 'Enter') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'enter' });
  } else if (e.key === 'Escape') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'back' });
  } else if (e.key === 'Tab') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'keyevent', keyCode: 61 });
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'keyevent', keyCode: 19 });
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'keyevent', keyCode: 20 });
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'keyevent', keyCode: 21 });
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'keyevent', keyCode: 22 });
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'text', text: e.key });
  }
});

// Header Actions
document.getElementById('selCastPreset').addEventListener('change', async (e) => {
  const [maxDim, fps, quality] = e.target.value.split(':').map(Number);
  await window.omnilink.setCastConfig({ fps, quality, maxDim });
});

document.getElementById('btnCastRotate').addEventListener('click', () => {
  castRotation = (castRotation + 90) % 360;
});

document.getElementById('btnCastFullscreen').addEventListener('click', () => {
  if (!document.fullscreenElement) castStage.requestFullscreen();
  else document.exitFullscreen();
});

document.getElementById('btnCastScreenshot').addEventListener('click', async () => {
  if (!castCanvas.width) return;
  const dataUrl = castCanvas.toDataURL('image/png');
  await window.omnilink.saveCastScreenshot(dataUrl);
});

document.getElementById('btnCastRecord').addEventListener('click', async () => {
  const btn = document.getElementById('btnCastRecord');
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    btn.textContent = 'Record';
    btn.classList.remove('recording');
    return;
  }
  if (!castCanvas.width) return;
  recordedChunks = [];
  const stream = castCanvas.captureStream(30);
  mediaRecorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
  mediaRecorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) recordedChunks.push(ev.data);
  };
  mediaRecorder.onstop = async () => {
    const blob = new Blob(recordedChunks, { type: 'video/webm' });
    const buf = await blob.arrayBuffer();
    await window.omnilink.saveCastRecording(buf, 'webm');
  };
  mediaRecorder.start();
  btn.textContent = 'Stop Rec';
  btn.classList.add('recording');
});

document.getElementById('btnTogglePanel').addEventListener('click', () => {
  document.getElementById('castBody').classList.toggle('panel-hidden');
});

document.getElementById('btnStopCast').addEventListener('click', async () => {
  await window.omnilink.stopPhoneCast();
});

// Remote Nav, Power, Stealth Dim & Text
document.querySelectorAll('[data-phone-nav]').forEach((btn) => {
  btn.addEventListener('click', () => {
    window.omnilink.phoneRemoteInput({ kind: btn.dataset.phoneNav });
  });
});

async function wakePhoneNow() {
  await window.omnilink.phoneRemoteInput({ kind: 'wake' });
}

document.getElementById('btnWakePhone').addEventListener('click', wakePhoneNow);
document.getElementById('btnBannerWake').addEventListener('click', wakePhoneNow);

document.getElementById('btnPowerPhone').addEventListener('click', () => {
  window.omnilink.phoneRemoteInput({ kind: 'power' });
});

document.getElementById('btnStealthDim').addEventListener('click', async (e) => {
  stealthDimOn = !stealthDimOn;
  const res = await window.omnilink.phoneRemoteInput({ kind: 'stealth_dim', dim: stealthDimOn });
  if (res && !res.ok) {
    stealthDimOn = !stealthDimOn;
    adbActionMsg.textContent = 'Connect ADB first to dim phone screen.';
  } else {
    e.target.textContent = `Stealth Dim: ${stealthDimOn ? 'ON' : 'OFF'}`;
    e.target.classList.toggle('active', stealthDimOn);
  }
});

document.getElementById('btnOpenCastDir').addEventListener('click', () => {
  window.omnilink.openCastDir();
});

document.getElementById('btnAdbType').addEventListener('click', () => {
  const inp = document.getElementById('adbTypeInput');
  if (inp.value) {
    window.omnilink.phoneRemoteInput({ kind: 'text', text: inp.value });
    inp.value = '';
  }
});

document.getElementById('adbTypeInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    document.getElementById('btnAdbType').click();
  }
});

// ADB Setup & Android 11+ Wireless Pairing
document.getElementById('btnSetupAdb').addEventListener('click', async () => {
  const res = await window.omnilink.setupAdbReverse();
  adbActionMsg.textContent = res?.ok ? 'USB ADB reverse tunnel active.' : (res?.error || 'USB ADB failed.');
});

document.getElementById('btnEnableWifiAdb').addEventListener('click', async () => {
  const res = await window.omnilink.enableWirelessAdb();
  adbActionMsg.textContent = res?.ok
    ? `Wireless ADB active on ${res.ip || 'phone'}:5555`
    : (res?.error || 'Plug USB once to enable Wireless ADB.');
});

document.getElementById('btnPairAdb').addEventListener('click', async () => {
  const ipPort = document.getElementById('inpPairAddr').value.trim();
  const code = document.getElementById('inpPairCode').value.trim();
  if (!ipPort || !code) {
    adbActionMsg.textContent = 'Enter Pair IP:Port and 6-digit code from Wireless Debugging.';
    return;
  }
  const res = await window.omnilink.pairWirelessAdb(ipPort, code);
  adbActionMsg.textContent = res?.ok ? 'Paired! Now enter Connect IP:Port and click Connect.' : (res?.error || 'Pairing failed.');
});

document.getElementById('btnConnectAdb').addEventListener('click', async () => {
  const ipPort = document.getElementById('inpConnectAddr').value.trim();
  if (!ipPort) {
    adbActionMsg.textContent = 'Enter Connect IP:Port from Wireless Debugging.';
    return;
  }
  const res = await window.omnilink.connectWirelessAdb(ipPort);
  adbActionMsg.textContent = res?.ok ? `Connected to ${ipPort}` : (res?.error || 'Connect failed.');
});

// Audio Output Routing
async function populateAudioOutputs() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    availableAudioOutputs = devices.filter((d) => d.kind === 'audiooutput');
    const selSpeaker = document.getElementById('selSpeakerOut');
    const prevSel = selSpeaker.value || 'default';
    selSpeaker.innerHTML = '';

    const listEl = document.getElementById('castAudioDeviceList');
    listEl.innerHTML = '';

    availableAudioOutputs.forEach((dev) => {
      const label = dev.label || `Audio Device (${dev.deviceId.slice(0, 6)})`;
      const opt = document.createElement('option');
      opt.value = dev.deviceId;
      opt.textContent = label;
      selSpeaker.appendChild(opt);

      if (dev.deviceId !== 'default' && dev.deviceId !== 'communications') {
        const row = document.createElement('label');
        row.className = 'chk-left';
        const isChecked = selectedOutputIds.has(dev.deviceId);
        row.innerHTML = `<input type="checkbox" data-sink-id="${dev.deviceId}" ${isChecked ? 'checked' : ''} /> <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${label}</span>`;
        row.querySelector('input').addEventListener('change', (ev) => {
          if (ev.target.checked) selectedOutputIds.add(dev.deviceId);
          else selectedOutputIds.delete(dev.deviceId);
          syncCastAudioState();
        });
        listEl.appendChild(row);
      }
    });

    if ([...selSpeaker.options].some((o) => o.value === prevSel)) {
      selSpeaker.value = prevSel;
    }
  } catch {}
}

function syncCastAudioState() {
  const phoneOn = document.getElementById('chkCastPhoneSound').checked;
  const winOn = document.getElementById('chkCastWindowsDevice').checked;
  const attachedOn = document.getElementById('chkCastAttachedDevices').checked;
  const pcOrAttached = (winOn || attachedOn) && !castMuted;
  const target = pcOrAttached && phoneOn ? 'both' : pcOrAttached ? 'pc' : 'phone';
  window.omnilink.setCastAudioRoute({ target, phoneSound: phoneOn });
}

document.getElementById('btnCastMute').addEventListener('click', (e) => {
  castMuted = !castMuted;
  e.target.textContent = castMuted ? 'PC Sound: MUTED' : 'PC Sound: ON';
  syncCastAudioState();
});

document.getElementById('chkCastPhoneSound').addEventListener('change', (e) => {
  const enabled = e.target.checked;
  const vol = Number(document.getElementById('rngPhoneVol').value || 70);
  window.omnilink.setPhoneSound(enabled, enabled ? vol : 0);
  syncCastAudioState();
});

document.getElementById('rngPhoneVol').addEventListener('input', (e) => {
  const pct = Number(e.target.value);
  document.getElementById('lblPhoneVol').textContent = `${pct}%`;
  const chk = document.getElementById('chkCastPhoneSound');
  chk.checked = pct > 0;
  window.omnilink.setPhoneSound(pct > 0, pct);
  syncCastAudioState();
});

document.getElementById('rngCastVol').addEventListener('input', (e) => {
  document.getElementById('lblCastVol').textContent = `${e.target.value}%`;
});

document.getElementById('selSpeakerOut').addEventListener('change', () => {
  syncCastAudioState();
});
document.getElementById('chkCastWindowsDevice').addEventListener('change', syncCastAudioState);
document.getElementById('chkCastAttachedDevices').addEventListener('change', syncCastAudioState);
document.getElementById('btnCastRefreshAudio').addEventListener('click', populateAudioOutputs);
document.getElementById('btnOpenBtSettings').addEventListener('click', () => window.omnilink.openBluetoothSettings());

function applyState(state) {
  if (!state) return;
  const adb = state.adb || {};
  const devices = adb.devices || [];
  if (devices.length > 0) {
    adbStatusPill.textContent = `ADB Ready (${devices.length})`;
    adbStatusPill.className = 'pill ok';
  } else {
    adbStatusPill.textContent = adb.wirelessEndpoint ? 'ADB Reconnecting' : 'ADB Not Connected';
    adbStatusPill.className = 'pill warn';
  }

  if (typeof state.phoneScreenOn === 'boolean') {
    updateScreenStateUi(state.phoneScreenOn);
  }

  if (typeof state.phoneSoundEnabled === 'boolean') {
    document.getElementById('chkCastPhoneSound').checked = state.phoneSoundEnabled;
  }
  if (typeof state.phoneSoundVolume === 'number') {
    document.getElementById('rngPhoneVol').value = state.phoneSoundVolume;
    document.getElementById('lblPhoneVol').textContent = `${state.phoneSoundVolume}%`;
  }
}

window.omnilink.onStateUpdate(applyState);

(async () => {
  await populateAudioOutputs();
  const state = await window.omnilink.getState();
  applyState(state);
  connectViewerSocket();
  castStage.focus();
})();
