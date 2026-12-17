const navBtns = document.querySelectorAll('.nav-btn');
const tabPanels = document.querySelectorAll('.tab-panel');

navBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    navBtns.forEach((b) => b.classList.remove('active'));
    tabPanels.forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

let currentState = null;
let castRotation = 0;
let castFramesCount = 0;
let castFps = 0;
let lastCastFrameSize = { width: 0, height: 0 };
let mediaRecorder = null;
let recordedChunks = [];
const transfersMap = new Map();

const castCanvas = document.getElementById('castCanvas');
const castCtx = castCanvas.getContext('2d');
const castPlaceholder = document.getElementById('castPlaceholder');
const castHud = document.getElementById('castHud');

setInterval(() => {
  castFps = castFramesCount;
  castFramesCount = 0;
  if (lastCastFrameSize.width > 0) {
    castHud.textContent = `${lastCastFrameSize.width}×${lastCastFrameSize.height} · ${castFps} FPS`;
  }
}, 1000);

function drawStick(canvasId, x, y) {
  const c = document.getElementById(canvasId);
  if (!c) return;
  const ctx = c.getContext('2d');
  const w = c.width;
  const h = c.height;
  const r = w / 2 - 10;
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(148,163,184,0.3)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(w / 2, 10);
  ctx.lineTo(w / 2, h - 10);
  ctx.moveTo(10, h / 2);
  ctx.lineTo(w - 10, h / 2);
  ctx.stroke();

  const px = w / 2 + x * r;
  const py = h / 2 + y * r;
  ctx.fillStyle = '#38bdf8';
  ctx.beginPath();
  ctx.arc(px, py, 9, 0, Math.PI * 2);
  ctx.fill();
}

function renderState(state) {
  currentState = state;
  document.getElementById('hostNameBadge').textContent = state.hostname;
  document.getElementById('pinValue').textContent = state.pinRequired ? state.pairingPin : 'OPEN';
  document.getElementById('chkPinRequired').checked = state.pinRequired;
  document.getElementById('receiveDirHint').textContent = `Incoming files save to: ${state.receiveDir}`;
  document.getElementById('primaryIpPill').textContent = state.primaryIp
    ? `QR Primary IP: ${state.primaryIp}:${state.wsPort}`
    : 'No active Wi-Fi/LAN IP (Use USB ADB)';
  const apkBtn = document.getElementById('btnPushApkUpdate');
  if (apkBtn && state.latestApk) {
    apkBtn.textContent = state.latestApk.available
      ? `Push APK v${state.latestApk.versionName}`
      : 'No APK Built';
  }

  const fwBadge = document.getElementById('firewallBadge');
  if (state.firewall) {
    fwBadge.textContent = state.firewall.ready ? 'Firewall: Open (TCP+UDP)' : 'Firewall: Allow Port 9876/9877';
    fwBadge.className = `badge ${state.firewall.ready ? 'ok' : 'warn'}`;
  }

  const qrImg = document.getElementById('qrImage');
  if (state.qrDataUrl && qrImg.src !== state.qrDataUrl) {
    qrImg.src = state.qrDataUrl;
  }

  // Connection pill
  const dot = document.getElementById('connectionDot');
  const connText = document.getElementById('connectionText');
  if (state.clients.length > 0) {
    dot.className = 'dot online';
    connText.textContent = `${state.clients.length} Device Connected`;
  } else {
    dot.className = 'dot offline';
    connText.textContent = 'Waiting for Phone...';
  }

  // Network interfaces
  const ifaceList = document.getElementById('interfacesList');
  ifaceList.innerHTML = state.interfaces.length
    ? state.interfaces
        .map(
          (i) => `
      <div class="list-item ${i.virtual ? 'virtual-item' : ''}">
        <div>
          <strong>${i.ip}</strong> <span class="muted">(${i.name})</span>
        </div>
        <div class="ip-actions">
          <span class="badge ${i.ip === state.primaryIp ? 'ok' : i.virtual ? 'warn' : ''}">${
            i.ip === state.primaryIp ? `${i.kind} · Primary` : i.kind
          }</span>
          ${
            !i.virtual && i.ip !== state.primaryIp
              ? `<button class="btn secondary small" onclick="setPrimaryIp('${i.ip}')">Use in QR</button>`
              : ''
          }
        </div>
      </div>`
        )
        .join('')
    : '<div class="empty-state">No external IPv4 interfaces found (USB ADB still works!)</div>';

  // ADB Devices
  const adbInfo = document.getElementById('adbStatusInfo');
  const adbList = document.getElementById('adbDevicesList');
  if (state.adb) {
    adbInfo.textContent = state.adb.adbAvailable
      ? `ADB ready (${state.adb.devices.length} USB device(s))`
      : 'ADB executable not found. Plug in Android with USB Debugging or install Android platform-tools.';
    document.getElementById('castAdbHint').textContent = state.adb.devices.some((d) => d.state === 'device')
      ? 'USB ADB active: Click/tap on cast canvas to control phone!'
      : 'Plug in USB with USB Debugging enabled to click/type on casted phone.';

    adbList.innerHTML = state.adb.devices.length
      ? state.adb.devices
          .map(
            (d) => `
        <div class="list-item">
          <div>
            <strong>${d.model}</strong> <span class="mono">(${d.serial})</span>
          </div>
          <span class="badge ${d.tunneled ? 'ok' : 'warn'}">${
              d.tunneled ? 'USB Tunnel Ready' : d.state
            }</span>
        </div>`
          )
          .join('')
      : '<div class="empty-state">No USB Android device detected.</div>';
  }

  // Connected clients
  const clientsList = document.getElementById('clientsList');
  clientsList.innerHTML = state.clients.length
    ? state.clients
        .map(
          (c) => `
      <div class="list-item">
        <div>
          <strong>${c.deviceModel}</strong> · <span class="badge">${c.transport}</span>
          <span class="badge ok">${c.remoteMode}</span>
        </div>
        <button class="btn danger-outline small" onclick="disconnectClient(${c.id})">Disconnect</button>
      </div>`
        )
        .join('')
    : '<div class="empty-state">No mobile device connected yet.</div>';

  document.getElementById('chkAutoClipboard').checked = Boolean(state.autoClipboardSync);
  document.getElementById('chkMinimizeTray').checked = state.minimizeToTray !== false;

  // App Launcher Dock grid
  const dockGrid = document.getElementById('appDockGrid');
  if (dockGrid && Array.isArray(state.appDock)) {
    dockGrid.innerHTML = state.appDock
      .map(
        (app) => `
      <div class="dock-card">
          <div class="dock-card-left" onclick="launchDockApp('${app.id}')">
          <span style="font-size:20px;">${app.icon || '🚀'}</span>
          <div>
            <div style="font-weight:700;font-size:13px;">${app.name}</div>
            <div class="muted" style="font-size:11px;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${app.command}</div>
          </div>
        </div>
        <div style="display:flex;gap:4px;">
          <button class="btn secondary small" onclick="toggleDockFav('${app.id}')" title="Pin Favorite">${app.favorite ? '★' : '☆'}</button>
          <button class="btn danger-outline small" onclick="removeDockApp('${app.id}')">×</button>
        </div>
      </div>`
      )
      .join('');
  }

  // Monitors dropdown
  const selMon = document.getElementById('selMonitor');
  if (state.monitors && state.monitors.length > 0) {
    selMon.innerHTML = state.monitors
      .map((m) => `<option value="${m.index}">${m.name}</option>`)
      .join('');
    selMon.value = String(state.streamConfig.monitorIndex || 0);
  }
  document.getElementById('selFps').value = String(state.streamConfig.fps);
  document.getElementById('selMaxWidth').value = String(state.streamConfig.maxWidth);
  document.getElementById('selQuality').value = String(state.streamConfig.quality);

  // Gamepad status & bindings
  if (state.gamepad) {
    const gp = state.gamepad;
    document.getElementById('selGamepadMode').value = gp.mode;
    document.getElementById('selGamepadProfile').value = gp.activeProfileId;
    document.getElementById('gpBackendStatus').textContent =
      gp.effectiveBackend === 'ds4'
        ? 'DualShock 4 (PS4)'
        : gp.effectiveBackend === 'vigem'
          ? 'Xbox 360 (ViGEmBus)'
          : 'Keyboard / Mouse';
    document.getElementById('gpDriverStatus').textContent = gp.vigemDriverInstalled
      ? 'Installed'
      : 'Not Installed';
    document.getElementById('gpPkgStatus').textContent = gp.vgamepadInstalled
      ? 'Installed'
      : 'Missing';

    const ls = gp.lastState || { lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, buttons: {} };
    drawStick('canvasStickL', ls.lx || 0, ls.ly || 0);
    drawStick('canvasStickR', ls.rx || 0, ls.ry || 0);
    document.getElementById('valStickL').textContent = `${(ls.lx || 0).toFixed(2)}, ${(ls.ly || 0).toFixed(2)}`;
    document.getElementById('valStickR').textContent = `${(ls.rx || 0).toFixed(2)}, ${(ls.ry || 0).toFixed(2)}`;
    document.getElementById('valLT').textContent = `${Math.round((ls.lt || 0) * 100)}%`;
    document.getElementById('valRT').textContent = `${Math.round((ls.rt || 0) * 100)}%`;
    document.getElementById('barLT').style.width = `${Math.round((ls.lt || 0) * 100)}%`;
    document.getElementById('barRT').style.width = `${Math.round((ls.rt || 0) * 100)}%`;

    const pressed = Object.entries(ls.buttons || {})
      .filter(([, v]) => v)
      .map(([k]) => `<span class="badge ok">${k}</span>`)
      .join('');
    document.getElementById('gpPressedBadges').innerHTML = pressed || '<span class="muted">None</span>';

    // Bindings editor (only rebuild when profile changes or grid empty)
    const grid = document.getElementById('bindingsGrid');
    const activeProfile = gp.profiles[gp.activeProfileId];
    if (activeProfile && grid.dataset.profileId !== gp.activeProfileId) {
      grid.dataset.profileId = gp.activeProfileId;
      grid.innerHTML = Object.entries(activeProfile.bindings)
        .map(
          ([ctrl, key]) => `
        <div class="binding-cell">
          <span>${ctrl}</span>
          <input type="text" value="${key}" data-ctrl="${ctrl}" class="binding-input" />
        </div>`
        )
        .join('');
      grid.querySelectorAll('.binding-input').forEach((inp) => {
        inp.addEventListener('change', () => {
          window.omnilink.updateGamepadBinding(gp.activeProfileId, inp.dataset.ctrl, inp.value);
        });
      });
    }
  }
}

window.disconnectClient = (id) => {
  window.omnilink.disconnectClient(id);
};

window.setPrimaryIp = (ip) => {
  window.omnilink.setPrimaryIp(ip);
};

window.launchDockApp = (id) => {
  window.omnilink.launchDockApp(id);
};

window.removeDockApp = (id) => {
  window.omnilink.removeDockApp(id);
};

window.toggleDockFav = (id) => {
  window.omnilink.toggleDockFavorite(id);
};

// Multi-Device Stereo Audio Router (Supports Default, Bluetooth Speakers, Every Device simultaneously, and VB-Cable)
const audioSinkMap = new Map(); // deviceId -> { ctx, gain, comp, nextTime, enabled, label }
let selectedOutputIds = new Set(['default']);
let availableAudioOutputs = [];
let castMuted = false;

async function populateAudioOutputs() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    availableAudioOutputs = devices.filter((d) => d.kind === 'audiooutput');
    const optionsHtml = availableAudioOutputs
      .map((d) => `<option value="${d.deviceId}">${d.label || 'Audio Output (' + d.deviceId.slice(0, 6) + ')'}</option>`)
      .join('');

    const selSpeaker = document.getElementById('selSpeakerOut');
    const selVmic = document.getElementById('selVirtualMicOut');
    if (selSpeaker) selSpeaker.innerHTML = optionsHtml;
    if (selVmic) {
      selVmic.innerHTML = optionsHtml;
      const cableDev = availableAudioOutputs.find((d) => /cable input|virtual|voicemeeter/i.test(d.label || ''));
      const statusEl = document.getElementById('vbCableStatus');
      if (cableDev) {
        selVmic.value = cableDev.deviceId;
        if (statusEl) statusEl.innerHTML = `<span class="badge ok">Virtual Cable Detected: ${cableDev.label}</span>`;
      } else if (statusEl) {
        statusEl.innerHTML = '<span class="badge warn">No Virtual Audio Cable detected — Speakers/BT output works directly!</span>';
      }
    }

    // Render attached Bluetooth / External / Windows audio devices checklist
    const listEl = document.getElementById('castAudioDevicesList');
    if (listEl) {
      listEl.innerHTML = availableAudioOutputs
        .map((d) => {
          const isChecked = selectedOutputIds.has(d.deviceId);
          const isBt = /bluetooth|bt|buds|airpods|headset|jbl|sony|boat|hands-free|stereo/i.test(d.label || '');
          const isDefault = d.deviceId === 'default' || d.deviceId === 'communications';
          return `
            <label class="list-item" style="padding:7px 10px;cursor:pointer;">
              <span style="display:flex;align-items:center;gap:6px;font-size:12px;">
                <input type="checkbox" class="chk-audio-dev" value="${d.deviceId}" ${isChecked ? 'checked' : ''} />
                <span>${isBt ? '🎧 ' : isDefault ? '💻 ' : '🔊 '}${d.label || 'Output ' + d.deviceId.slice(0, 6)}</span>
              </span>
            </label>`;
        })
        .join('');
      listEl.querySelectorAll('.chk-audio-dev').forEach((chk) => {
        chk.addEventListener('change', () => {
          if (chk.checked) {
            selectedOutputIds.add(chk.value);
            if (chk.value !== 'default' && chk.value !== 'communications') {
              const attachedChk = document.getElementById('chkCastAttachedDevices');
              if (attachedChk) attachedChk.checked = true;
            }
          } else {
            selectedOutputIds.delete(chk.value);
          }
          syncCastAudioState();
        });
      });
    }
  } catch {}
}
populateAudioOutputs();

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

window.omnilink.onPhoneCastAudio((pkt) => {
  if (!pkt || !pkt.bytes) return;
  const sr = pkt.sampleRate || 44100;
  const ch = pkt.channels || 1;
  const u8 = new Uint8Array(pkt.bytes);
  const int16 = new Int16Array(u8.buffer, u8.byteOffset, Math.floor(u8.byteLength / 2));

  let peak = 0;
  for (let i = 0; i < int16.length; i += 8) {
    const v = Math.abs(int16[i]);
    if (v > peak) peak = v;
  }
  const meterBar = document.getElementById('micLevelBar');
  if (meterBar) meterBar.style.width = `${Math.min(100, Math.round((peak / 24000) * 100))}%`;

  const targets = new Set();
  const winDeviceOn = document.getElementById('chkCastWindowsDevice')?.checked !== false;
  const attachedOn = document.getElementById('chkCastAttachedDevices')?.checked === true;
  const speakerEnabled = document.getElementById('chkSpeakerOutput')?.checked !== false && !castMuted;

  if (speakerEnabled) {
    if (document.getElementById('chkAllAudioDevices')?.checked) {
      availableAudioOutputs.forEach((d) => {
        if (!/cable input/i.test(d.label || '')) targets.add(d.deviceId);
      });
    } else {
      if (winDeviceOn) {
        const primarySel = document.getElementById('selSpeakerOut')?.value || 'default';
        targets.add(primarySel);
      }
      if (attachedOn) {
        selectedOutputIds.forEach((id) => {
          if (id !== 'default' && id !== 'communications') targets.add(id);
        });
      }
    }
  }

  const volRatio = Number(document.getElementById('rngSpeakerVol')?.value ?? document.getElementById('rngCastVol')?.value ?? 100) / 100;
  for (const id of targets) {
    schedulePcmOnSink(id, int16, ch, sr, volRatio);
  }

  if (document.getElementById('chkVirtualMicOutput')?.checked) {
    const vmicId = document.getElementById('selVirtualMicOut')?.value;
    if (vmicId) schedulePcmOnSink(vmicId, int16, ch, sr, 1.0);
  }
});

document.getElementById('selSpeakerOut').addEventListener('change', (e) => {
  selectedOutputIds.clear();
  selectedOutputIds.add(e.target.value);
  populateAudioOutputs();
});

document.getElementById('rngSpeakerVol').addEventListener('input', (e) => {
  const pct = Number(e.target.value);
  document.getElementById('lblSpeakerVol').textContent = `${pct}%`;
  document.getElementById('lblCastVol').textContent = `${pct}%`;
  document.getElementById('rngCastVol').value = pct;
});

document.getElementById('rngCastVol').addEventListener('input', (e) => {
  const pct = Number(e.target.value);
  document.getElementById('lblCastVol').textContent = `${pct}%`;
  document.getElementById('rngSpeakerVol').value = pct;
  document.getElementById('lblSpeakerVol').textContent = `${pct}%`;
});

function syncCastAudioState() {
  const phoneOn = document.getElementById('chkCastPhoneSound')?.checked !== false;
  const winOn = document.getElementById('chkCastWindowsDevice')?.checked !== false;
  const attachedOn = document.getElementById('chkCastAttachedDevices')?.checked === true;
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
  const vol = Number(document.getElementById('rngPhoneVol')?.value || 70);
  window.omnilink.setPhoneSound(enabled, enabled ? vol : 0);
  syncCastAudioState();
});

document.getElementById('rngPhoneVol').addEventListener('input', (e) => {
  const pct = Number(e.target.value);
  document.getElementById('lblPhoneVol').textContent = `${pct}%`;
  const chk = document.getElementById('chkCastPhoneSound');
  if (chk && pct === 0) chk.checked = false;
  else if (chk && pct > 0) chk.checked = true;
  window.omnilink.setPhoneSound(pct > 0, pct);
});

document.getElementById('chkCastWindowsDevice').addEventListener('change', syncCastAudioState);
document.getElementById('chkCastAttachedDevices').addEventListener('change', syncCastAudioState);

document.getElementById('btnCastRefreshAudio').addEventListener('click', populateAudioOutputs);
document.getElementById('btnRefreshAudioDevs').addEventListener('click', populateAudioOutputs);
document.getElementById('btnOpenBtSettings').addEventListener('click', () => window.omnilink.openBluetoothSettings());
document.getElementById('btnAudioOpenBt').addEventListener('click', () => window.omnilink.openBluetoothSettings());
document.getElementById('btnGetVbCable').addEventListener('click', () => window.omnilink.openVbCableDownload());

// App Dock UI handlers
document.getElementById('btnBrowseExe').addEventListener('click', async () => {
  const path = await window.omnilink.browseDockExe();
  if (path) {
    document.getElementById('inpAppCmd').value = path;
    if (!document.getElementById('inpAppName').value) {
      const base = path.split('\\').pop().replace(/\.[^.]+$/, '');
      document.getElementById('inpAppName').value = base;
    }
  }
});

document.getElementById('btnAddDockApp').addEventListener('click', async () => {
  const icon = document.getElementById('inpAppIcon').value;
  const name = document.getElementById('inpAppName').value;
  const command = document.getElementById('inpAppCmd').value;
  if (!name || !command) return;
  await window.omnilink.addDockApp({ icon, name, command });
  document.getElementById('inpAppName').value = '';
  document.getElementById('inpAppCmd').value = '';
});

document.getElementById('chkAutoClipboard').addEventListener('change', (e) => {
  window.omnilink.toggleAutoClipboard(e.target.checked);
});

document.getElementById('chkMinimizeTray').addEventListener('change', (e) => {
  window.omnilink.toggleMinimizeTray(e.target.checked);
});

// Phone Cast frame rendering
window.omnilink.onPhoneCastFrame(async (frame) => {
  if (frame.stopped) {
    castPlaceholder.style.display = 'block';
    castHud.textContent = 'Idle · 0 FPS';
    lastCastFrameSize = { width: 0, height: 0 };
    return;
  }

  castPlaceholder.style.display = 'none';
  castFramesCount++;

  const blob = new Blob([frame.bytes], { type: 'image/jpeg' });
  const bmp = await createImageBitmap(blob);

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
  bmp.close();

  lastCastFrameSize = { width: frame.width, height: frame.height };
});

// Interactive Mouse + Wheel + System Keyboard control on Phone Cast stage (Wi-Fi Accessibility + USB ADB)
const castStageEl = document.getElementById('castStage');
let dragStart = null;

castCanvas.addEventListener('mousedown', (e) => {
  castStageEl.focus();
  if (!lastCastFrameSize.width) return;
  const rect = castCanvas.getBoundingClientRect();
  const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  dragStart = {
    nx,
    ny,
    x: nx * lastCastFrameSize.width,
    y: ny * lastCastFrameSize.height,
    ts: Date.now(),
  };
});

castCanvas.addEventListener('mouseup', (e) => {
  if (!dragStart || !lastCastFrameSize.width) return;
  const rect = castCanvas.getBoundingClientRect();
  const nx2 = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const ny2 = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  const x2 = nx2 * lastCastFrameSize.width;
  const y2 = ny2 * lastCastFrameSize.height;
  const dist = Math.hypot(x2 - dragStart.x, y2 - dragStart.y);
  if (dist < 14) {
    window.omnilink.phoneRemoteInput({
      kind: 'tap',
      nx: dragStart.nx,
      ny: dragStart.ny,
      x: dragStart.x,
      y: dragStart.y,
    });
  } else {
    window.omnilink.phoneRemoteInput({
      kind: 'swipe',
      nx1: dragStart.nx,
      ny1: dragStart.ny,
      nx2,
      ny2,
      x1: dragStart.x,
      y1: dragStart.y,
      x2,
      y2,
      durationMs: Math.min(800, Math.max(120, Date.now() - dragStart.ts)),
    });
  }
  dragStart = null;
});

castCanvas.addEventListener('wheel', (e) => {
  if (!lastCastFrameSize.width) return;
  e.preventDefault();
  const dy = e.deltaY > 0 ? -0.18 : 0.18;
  window.omnilink.phoneRemoteInput({
    kind: 'swipe',
    nx1: 0.5,
    ny1: 0.5,
    nx2: 0.5,
    ny2: 0.5 + dy,
    x1: lastCastFrameSize.width * 0.5,
    y1: lastCastFrameSize.height * 0.5,
    x2: lastCastFrameSize.width * 0.5,
    y2: lastCastFrameSize.height * (0.5 + dy),
    durationMs: 180,
  });
}, { passive: false });

castStageEl.addEventListener('keydown', (e) => {
  if (!lastCastFrameSize.width) return;
  if (e.key === 'Backspace') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'backspace' });
  } else if (e.key === 'Enter') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'enter' });
  } else if (e.key === 'Escape') {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'back' });
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    window.omnilink.phoneRemoteInput({ kind: 'text', text: e.key });
  }
});

document.querySelectorAll('[data-phone-nav], [data-adb-key]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.phoneNav) {
      window.omnilink.phoneRemoteInput({ kind: btn.dataset.phoneNav });
    } else {
      window.omnilink.adbPhoneAction({ kind: 'keyevent', keyCode: Number(btn.dataset.adbKey) });
    }
  });
});

document.getElementById('btnAdbType').addEventListener('click', () => {
  const inp = document.getElementById('adbTypeInput');
  if (inp.value) {
    window.omnilink.phoneRemoteInput({ kind: 'text', text: inp.value });
    inp.value = '';
  }
});

// Cast toolbar actions
document.getElementById('btnCastRotate').addEventListener('click', () => {
  castRotation = (castRotation + 90) % 360;
});

document.getElementById('btnCastFullscreen').addEventListener('click', () => {
  const stage = document.getElementById('castStage');
  if (!document.fullscreenElement) stage.requestFullscreen();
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
    btn.textContent = 'Record WebM';
    btn.classList.remove('recording');
    return;
  }
  if (!castCanvas.width) return;
  recordedChunks = [];
  const stream = castCanvas.captureStream(30);
  mediaRecorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
  mediaRecorder.ondataavailable = (e) => {
    if (e.data.size > 0) recordedChunks.push(e.data);
  };
  mediaRecorder.onstop = async () => {
    const blob = new Blob(recordedChunks, { type: 'video/webm' });
    const buf = await blob.arrayBuffer();
    await window.omnilink.saveCastRecording(buf, 'webm');
  };
  mediaRecorder.start();
  btn.textContent = 'Stop Recording';
  btn.classList.add('recording');
});

document.getElementById('btnOpenCastDir').addEventListener('click', () => window.omnilink.openCastDir());
document.getElementById('btnOpenCastWindow').addEventListener('click', () => window.omnilink.openCastWindow());
document.getElementById('btnStopPhoneCast').addEventListener('click', () => window.omnilink.stopPhoneCast());

// Dashboard controls
document.getElementById('btnRotatePin').addEventListener('click', () => window.omnilink.rotatePin());
document.getElementById('chkPinRequired').addEventListener('change', (e) => {
  window.omnilink.togglePinRequired(e.target.checked);
});
document.getElementById('btnSetupAdb').addEventListener('click', () => window.omnilink.setupAdbReverse());
document.getElementById('btnEnableWifiAdb').addEventListener('click', async () => {
  const res = await window.omnilink.enableWirelessAdb();
  if (!res.ok && res.error) alert(res.error);
});
document.getElementById('btnFirewall').addEventListener('click', () => window.omnilink.addFirewallRule());
document.getElementById('btnPushApkUpdate').addEventListener('click', async () => {
  const res = await window.omnilink.pushApkUpdate();
  if (!res.ok && res.error) alert(res.error);
});

// Gamepad controls
document.getElementById('selGamepadMode').addEventListener('change', (e) => {
  window.omnilink.setGamepadMode(e.target.value);
});
document.getElementById('selGamepadProfile').addEventListener('change', (e) => {
  document.getElementById('bindingsGrid').dataset.profileId = '';
  window.omnilink.setGamepadProfile(e.target.value);
});
document.getElementById('btnCheckGamepad').addEventListener('click', () => window.omnilink.checkGamepadEnv());
document.getElementById('btnInstallVgamepad').addEventListener('click', () => window.omnilink.installVgamepad());
document.getElementById('btnDownloadVigem').addEventListener('click', () => window.omnilink.openVigemDownload());

// File Transfer & Clipboard
document.getElementById('btnSendFiles').addEventListener('click', () => window.omnilink.sendFileDialog());
document.getElementById('btnOpenReceiveDir').addEventListener('click', () => window.omnilink.openReceiveDir());
document.getElementById('btnPushClipboard').addEventListener('click', () => {
  window.omnilink.setClipboardText(document.getElementById('clipboardBox').value);
});

const dropZone = document.getElementById('dropZone');
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('dragover');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  for (const file of e.dataTransfer.files) {
    if (file.path) {
      await window.omnilink.sendFilePath(file.path);
    }
  }
});

window.omnilink.onTransferEvent((evt) => {
  transfersMap.set(`${evt.direction || 'recv'}_${evt.transferId}`, evt);
  const list = document.getElementById('transfersList');
  list.innerHTML = [...transfersMap.values()]
    .slice(-8)
    .reverse()
    .map((t) => {
      const pct = t.total > 0 ? Math.min(100, Math.round((t.transferred / t.total) * 100)) : 100;
      const done = t.type === 'complete';
      return `
      <div class="list-item">
        <div>
          <strong>${t.name}</strong> · <span class="muted">${t.direction === 'send' ? 'Sent' : 'Received'}</span>
        </div>
        <span class="badge ${done ? 'ok' : ''}">${done ? 'Done' : pct + '%'}</span>
      </div>`;
    })
    .join('');
});

// Stream Settings
document.getElementById('btnApplyStreamConfig').addEventListener('click', () => {
  window.omnilink.setStreamConfig({
    monitorIndex: Number(document.getElementById('selMonitor').value || 0),
    fps: Number(document.getElementById('selFps').value || 24),
    maxWidth: Number(document.getElementById('selMaxWidth').value || 1280),
    quality: Number(document.getElementById('selQuality').value || 0.65),
  });
});

// Logs
window.omnilink.onLog((entry) => {
  const box = document.getElementById('logBox');
  const div = document.createElement('div');
  div.className = `log-line ${entry.level || 'info'}`;
  div.textContent = `[${entry.ts}] ${entry.message}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
});

window.omnilink.onStateUpdate(renderState);
window.omnilink.getState().then(renderState);
