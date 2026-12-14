const { app, BrowserWindow, ipcMain, desktopCapturer, screen, clipboard, dialog, shell, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec } = require('child_process');
const http = require('http');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const {
  FRAME_TAGS,
  DEFAULT_WS_PORT,
  DEFAULT_DISCOVERY_PORT,
  encodeVideoFrame,
  decodeVideoFrame,
  decodeFileChunk,
  encodeAudioFrame,
  decodeAudioFrame,
  decodeGamepadFrame,
} = require('../shared/protocol');
const { Win32Input } = require('./win32Input');
const { AdbManager } = require('./adbManager');
const { GamepadManager } = require('./gamepadManager');
const { FileTransferManager } = require('./fileTransfer');
const { AppLauncher } = require('./appLauncher');
const { DiscoveryBeacon, getNetworkInterfacesInfo, getPreferredConnectIps } = require('./discovery');

let mainWindow = null;
let captureWindow = null;
let tray = null;
let isQuitting = false;

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}
let wss = null;
let httpServer = null;
let discovery = null;
let win32Input = null;
let adbManager = null;
let gamepadManager = null;
let fileManager = null;
let appLauncher = null;

const clients = new Map(); // clientId -> { id, ws, name, deviceModel, transport, authenticated, streamingDesktop, remoteMode, ip }
let nextClientId = 1;

let pairingPin = '482910';
let pinRequired = true;

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'omnilink-settings.json');
}

function loadSettings() {
  try {
    const p = getSettingsPath();
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (data.pairingPin) pairingPin = String(data.pairingPin);
      if (typeof data.pinRequired === 'boolean') pinRequired = data.pinRequired;
      return;
    }
  } catch {}
  pairingPin = String(Math.floor(100000 + Math.random() * 900000));
  saveSettings();
}

function saveSettings() {
  try {
    const p = getSettingsPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({ pairingPin, pinRequired }, null, 2));
  } catch {}
}
let streamConfig = {
  monitorIndex: 0,
  fps: 24,
  quality: 0.65,
  maxWidth: 1280,
};
let cachedMonitors = [];
let lastClipboardText = '';
let clipboardTimer = null;
let autoClipboardSync = false;
let minimizeToTray = true;

const castSaveDir = path.join(os.homedir(), 'Pictures', 'OmniLink Casts');
fs.mkdirSync(castSaveDir, { recursive: true });

function emitLog(level, message) {
  const entry = { ts: new Date().toLocaleTimeString(), level, message };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('log-entry', entry);
  }
}

async function refreshMonitors() {
  const displays = screen.getAllDisplays();
  let sources = [];
  try {
    sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
    });
  } catch {
    sources = [];
  }

  cachedMonitors = displays.map((d, idx) => {
    const matched =
      sources.find((s) => s.display_id && String(s.display_id) === String(d.id)) ||
      sources[idx] ||
      sources[0];
    // Convert logical DIP bounds to physical Win32 screen pixels (fixes mixed DPI 125%/100% corner offset!)
    let physBounds = d.bounds;
    try {
      physBounds = screen.dipToScreenRect(null, d.bounds);
    } catch {
      physBounds = {
        x: Math.round(d.bounds.x * (d.scaleFactor || 1)),
        y: Math.round(d.bounds.y * (d.scaleFactor || 1)),
        width: Math.round(d.bounds.width * (d.scaleFactor || 1)),
        height: Math.round(d.bounds.height * (d.scaleFactor || 1)),
      };
    }
    return {
      index: idx,
      id: String(d.id),
      sourceId: matched ? matched.id : `screen:${d.id}:0`,
      name: `Display ${idx + 1} (${physBounds.width}×${physBounds.height})`,
      bounds: physBounds,
      size: { width: physBounds.width, height: physBounds.height },
      scaleFactor: d.scaleFactor,
    };
  });
  return cachedMonitors;
}

let preferredQrIp = null;

function checkFirewallRules() {
  return new Promise((resolve) => {
    exec('netsh advfirewall firewall show rule name="OmniLinkPC"', { windowsHide: true }, (err, stdout) => {
      const hasTcp = !err && /9876/.test(stdout || '');
      exec('netsh advfirewall firewall show rule name="OmniLinkPC-UDP"', { windowsHide: true }, (err2, stdout2) => {
        const hasUdp = !err2 && /9877/.test(stdout2 || '');
        resolve({ tcpAllowed: hasTcp, udpAllowed: hasUdp, ready: hasTcp && hasUdp });
      });
    });
  });
}

async function buildQrDataUrl() {
  let ips = getPreferredConnectIps();
  if (preferredQrIp && ips.includes(preferredQrIp)) {
    ips = [preferredQrIp, ...ips.filter((ip) => ip !== preferredQrIp)];
  }
  const payload = JSON.stringify({
    app: 'OmniLink',
    host: os.hostname(),
    ips,
    port: DEFAULT_WS_PORT,
    pin: pinRequired ? pairingPin : '',
  });
  try {
    return await QRCode.toDataURL(payload, {
      margin: 2,
      width: 240,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    });
  } catch {
    return '';
  }
}

async function getAppState() {
  const monitors = cachedMonitors.length > 0 ? cachedMonitors : await refreshMonitors();
  const qrDataUrl = await buildQrDataUrl();
  const interfaces = getNetworkInterfacesInfo();
  const preferredIps = getPreferredConnectIps();
  const activePrimaryIp = (preferredQrIp && preferredIps.includes(preferredQrIp))
    ? preferredQrIp
    : (preferredIps[0] || '');
  const firewall = await checkFirewallRules();

  return {
    hostname: os.hostname(),
    wsPort: DEFAULT_WS_PORT,
    discoveryPort: DEFAULT_DISCOVERY_PORT,
    pairingPin,
    pinRequired,
    qrDataUrl,
    primaryIp: activePrimaryIp,
    interfaces,
    firewall,
    monitors,
    streamConfig,
    adb: adbManager ? adbManager.getStatus() : null,
    gamepad: gamepadManager ? gamepadManager.getStatus() : null,
    appDock: appLauncher ? appLauncher.getApps() : [],
    latestApk: getLatestApkInfo(),
    autoClipboardSync,
    minimizeToTray,
    receiveDir: fileManager ? fileManager.getReceiveDir() : '',
    castSaveDir,
    clients: [...clients.values()].map((c) => ({
      id: c.id,
      name: c.name,
      deviceModel: c.deviceModel,
      transport: c.transport,
      authenticated: c.authenticated,
      streamingDesktop: c.streamingDesktop,
      remoteMode: c.remoteMode,
      ip: c.ip,
    })),
  };
}

async function broadcastState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const state = await getAppState();
  mainWindow.webContents.send('state-update', state);
}

async function updateDesktopCaptureState() {
  const anyStreaming = [...clients.values()].some((c) => c.authenticated && c.streamingDesktop);
  if (!captureWindow || captureWindow.isDestroyed()) return;

  if (!anyStreaming) {
    captureWindow.webContents.send('capture-stop');
    return;
  }

  const monitors = await refreshMonitors();
  const mon = monitors[streamConfig.monitorIndex] || monitors[0];
  if (!mon) return;

  captureWindow.webContents.send('capture-start', {
    sourceId: mon.sourceId,
    monitorIndex: mon.index,
    fps: streamConfig.fps,
    quality: streamConfig.quality,
    maxWidth: streamConfig.maxWidth,
  });
}

function getAuthenticatedClients() {
  return [...clients.values()].filter((c) => c.authenticated && c.ws.readyState === 1);
}

function getLatestApkInfo() {
  const candidates = [
    path.resolve(__dirname, '../../../android-app/app/build/outputs/apk/release'),
    path.resolve(__dirname, '../../../android-app/app/build/outputs/apk/debug'),
  ];
  for (const dir of candidates) {
    const apkFile = dir.endsWith('release') ? 'app-release.apk' : 'app-debug.apk';
    const apkPath = path.join(dir, apkFile);
    if (fs.existsSync(apkPath)) {
      const stat = fs.statSync(apkPath);
      let versionCode = 1;
      let versionName = '1.0.0';
      const metaPath = path.join(dir, 'output-metadata.json');
      try {
        if (fs.existsSync(metaPath)) {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          const el = meta.elements && meta.elements[0];
          if (el) {
            versionCode = Number(el.versionCode || 1);
            versionName = String(el.versionName || '1.0.0');
          }
        }
      } catch {}
      return {
        available: true,
        filePath: apkPath,
        fileName: apkFile,
        versionCode,
        versionName,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      };
    }
  }

  // Fallback for fresh GitHub clones: serve prebuilt APK from /releases/
  const releasesDir = path.resolve(__dirname, '../../../releases');
  if (fs.existsSync(releasesDir)) {
    const apks = fs.readdirSync(releasesDir).filter((f) => f.toLowerCase().endsWith('.apk')).sort().reverse();
    if (apks.length > 0) {
      const apkPath = path.join(releasesDir, apks[0]);
      const stat = fs.statSync(apkPath);
      const verMatch = apks[0].match(/v(\d+\.\d+\.\d+)/i);
      return {
        available: true,
        filePath: apkPath,
        fileName: apks[0],
        versionCode: 4,
        versionName: verMatch ? verMatch[1] : '1.1.2',
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      };
    }
  }
  return { available: false, versionCode: 0, versionName: '0.0.0', sizeBytes: 0 };
}

function setupWebSocketServer() {
  httpServer = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const info = getLatestApkInfo();

    if (urlPath === '/version.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        available: info.available,
        versionCode: info.versionCode,
        versionName: info.versionName,
        sizeBytes: info.sizeBytes,
        updatedAt: info.updatedAt,
      }));
      return;
    }

    if (urlPath === '/omnilink-latest.apk') {
      if (!info.available) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('APK not built yet.');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="OmniLink-Mobile.apk"',
        'Content-Length': info.sizeBytes,
      });
      fs.createReadStream(info.filePath).pipe(res);
      emitLog('info', `Serving APK update (${info.versionName}) to mobile`);
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><body style="font-family:sans-serif;background:#0b1020;color:#f1f5f9;text-align:center;padding:40px">
      <h2>OmniLink Mobile Updater</h2>
      <p>Latest PC Build: <strong>v${info.versionName}</strong> (${(info.sizeBytes / 1048576).toFixed(2)} MB)</p>
      <a href="/omnilink-latest.apk" style="display:inline-block;padding:14px 26px;background:#0ea5e9;color:#fff;border-radius:12px;text-decoration:none;font-weight:bold;">Download &amp; Update APK</a>
    </body></html>`);
  });

  httpServer.listen(DEFAULT_WS_PORT, '0.0.0.0', () => {
    emitLog('info', `OmniLink HTTP + WebSocket server listening on port ${DEFAULT_WS_PORT}`);
  });

  httpServer.on('error', (err) => {
    emitLog('error', `Server error on port ${DEFAULT_WS_PORT}: ${err.message}`);
  });

  wss = new WebSocketServer({ server: httpServer });

  wss.on('error', (err) => {
    emitLog('error', `WebSocket server error: ${err.message}`);
  });

  wss.on('connection', (ws, req) => {
    const id = nextClientId++;
    const remoteIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const isUsb = remoteIp === '127.0.0.1' || remoteIp === '::1';
    const client = {
      id,
      ws,
      name: 'Android Device',
      deviceModel: 'Mobile',
      transport: isUsb ? 'USB (ADB)' : 'Wi-Fi / LAN',
      authenticated: !pinRequired,
      streamingDesktop: false,
      streamingAudio: false,
      remoteMode: 'dashboard',
      ip: remoteIp,
    };
    clients.set(id, client);
    emitLog('info', `Device connected from ${remoteIp} (${client.transport})`);

    ws.send(
      JSON.stringify({
        type: 'hello',
        hostname: os.hostname(),
        pinRequired,
        authenticated: client.authenticated,
        monitors: cachedMonitors.map((m) => ({
          index: m.index,
          name: m.name,
          width: m.size.width,
          height: m.size.height,
        })),
        gamepad: gamepadManager ? gamepadManager.getStatus() : null,
      })
    );
    broadcastState();

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (!client.authenticated) return;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        const tag = buf[0];
        if (tag === FRAME_TAGS.PHONE_CAST) {
          const decoded = decodeVideoFrame(buf);
          if (decoded && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('phone-cast-frame', {
              clientId: client.id,
              width: decoded.width,
              height: decoded.height,
              rotation: decoded.metaByte,
              bytes: decoded.payload,
            });
          }
        } else if (tag === FRAME_TAGS.FILE_CHUNK) {
          const decoded = decodeFileChunk(buf);
          if (decoded && fileManager) {
            fileManager.handleChunk(decoded.transferId, decoded.payload);
          }
        } else if (tag === FRAME_TAGS.AUDIO_PCM) {
          const decoded = decodeAudioFrame(buf);
          if (decoded && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('phone-cast-audio', {
              sampleRate: decoded.sampleRate,
              channels: decoded.channels,
              bytes: decoded.payload,
            });
          }
        } else if (tag === FRAME_TAGS.GAMEPAD_STATE) {
          const gp = decodeGamepadFrame(buf);
          if (gp && gamepadManager) {
            gamepadManager.handlePacket(gp);
          }
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      handleClientJson(client, msg);
    });

    ws.on('close', () => {
      clients.delete(id);
      if (gamepadManager) gamepadManager.releaseAllInputs();
      if (win32Input) win32Input.releaseAllMouseButtons();
      emitLog('info', `Disconnected: ${client.deviceModel} (${client.transport})`);
      updateDesktopCaptureState();
      broadcastState();
    });
  });
}

async function handleClientJson(client, msg) {
  if (msg.type === 'auth') {
    const ok = !pinRequired || String(msg.pin || '').trim() === pairingPin;
    client.name = msg.deviceName || client.name;
    client.deviceModel = msg.deviceModel || client.deviceModel;
    if (msg.transport) client.transport = msg.transport;

    if (!ok) {
      client.ws.send(JSON.stringify({ type: 'auth_result', ok: false, error: 'Invalid pairing PIN' }));
      emitLog('warn', `Failed PIN attempt from ${client.ip}`);
      return;
    }

    client.authenticated = true;
    const monitors = await refreshMonitors();
    client.ws.send(
      JSON.stringify({
        type: 'auth_result',
        ok: true,
        hostname: os.hostname(),
        monitors: monitors.map((m) => ({
          index: m.index,
          name: m.name,
          width: m.size.width,
          height: m.size.height,
        })),
        appDock: appLauncher ? appLauncher.getApps() : [],
        latestApk: getLatestApkInfo(),
      })
    );
    emitLog('info', `Paired & authenticated: ${client.deviceModel} (${client.transport})`);
    broadcastState();
    return;
  }

  if (!client.authenticated) {
    client.ws.send(JSON.stringify({ type: 'error', error: 'Authentication required' }));
    return;
  }

  switch (msg.type) {
    case 'ping':
      client.ws.send(JSON.stringify({ type: 'pong', ts: msg.ts || Date.now() }));
      break;

    case 'mode_change':
      client.remoteMode = msg.mode || 'dashboard';
      if (client.remoteMode !== 'gamepad' && gamepadManager) {
        gamepadManager.releaseAllInputs();
      }
      broadcastState();
      break;

    case 'stream_start':
      client.streamingDesktop = true;
      if (typeof msg.monitorIndex === 'number') streamConfig.monitorIndex = msg.monitorIndex;
      if (typeof msg.fps === 'number') streamConfig.fps = Math.max(5, Math.min(60, msg.fps));
      if (typeof msg.quality === 'number') streamConfig.quality = Math.max(0.2, Math.min(0.95, msg.quality));
      if (typeof msg.maxWidth === 'number') streamConfig.maxWidth = Math.max(480, Math.min(2560, msg.maxWidth));
      await updateDesktopCaptureState();
      broadcastState();
      break;

    case 'stream_stop':
      client.streamingDesktop = false;
      await updateDesktopCaptureState();
      broadcastState();
      break;

    case 'pc_audio_start':
      client.streamingAudio = true;
      updateAudioCaptureState();
      break;

    case 'pc_audio_stop':
      client.streamingAudio = false;
      updateAudioCaptureState();
      break;

    case 'launch_app':
      if (appLauncher) {
        appLauncher.launch(msg.appId || msg.command);
        emitLog('info', `Launched PC app: ${msg.appId || msg.command}`);
      }
      break;

    case 'add_dock_app':
      if (appLauncher) {
        appLauncher.addApp(msg);
        const updated = appLauncher.getApps();
        for (const c of getAuthenticatedClients()) {
          c.ws.send(JSON.stringify({ type: 'app_dock_update', appDock: updated }));
        }
        broadcastState();
      }
      break;

    case 'remove_dock_app':
      if (appLauncher) {
        const updated = appLauncher.removeApp(msg.appId);
        for (const c of getAuthenticatedClients()) {
          c.ws.send(JSON.stringify({ type: 'app_dock_update', appDock: updated }));
        }
        broadcastState();
      }
      break;

    case 'toggle_dock_favorite':
      if (appLauncher) {
        const updated = appLauncher.toggleFavorite(msg.appId);
        for (const c of getAuthenticatedClients()) {
          c.ws.send(JSON.stringify({ type: 'app_dock_update', appDock: updated }));
        }
        broadcastState();
      }
      break;

    case 'clipboard_pull':
      client.ws.send(JSON.stringify({ type: 'clipboard_sync', text: clipboard.readText() || '' }));
      break;

    case 'select_monitor':
      streamConfig.monitorIndex = Number(msg.monitorIndex || 0);
      await updateDesktopCaptureState();
      broadcastState();
      break;

    case 'mouse_move_rel':
      win32Input.moveRelative(Number(msg.dx || 0), Number(msg.dy || 0));
      break;

    case 'mouse_move_abs': {
      const mon = cachedMonitors[streamConfig.monitorIndex] || cachedMonitors[0];
      win32Input.moveAbsolute(Number(msg.x || 0), Number(msg.y || 0), mon ? mon.bounds : null);
      break;
    }

    case 'mouse_button':
      if (typeof msg.x === 'number' && typeof msg.y === 'number') {
        const mon = cachedMonitors[streamConfig.monitorIndex] || cachedMonitors[0];
        win32Input.moveAbsolute(msg.x, msg.y, mon ? mon.bounds : null);
      }
      win32Input.mouseButton(msg.button || 'left', msg.action || 'click');
      break;

    case 'mouse_scroll':
      win32Input.mouseScroll(Number(msg.dx || 0), Number(msg.dy || 0));
      break;

    case 'key_event':
      win32Input.sendKey(msg.key, msg.action || 'tap');
      break;

    case 'key_combo':
      win32Input.sendKeyCombo(Array.isArray(msg.keys) ? msg.keys : []);
      break;

    case 'text_input':
      win32Input.sendText(msg.text || '');
      break;

    case 'gamepad_state':
      gamepadManager.handlePacket(msg);
      break;

    case 'gamepad_profile':
      gamepadManager.setProfile(msg.profileId);
      broadcastState();
      break;

    case 'gamepad_mode':
      gamepadManager.setMode(msg.mode);
      broadcastState();
      break;

    case 'system_action':
      win32Input.systemAction(msg.action);
      emitLog('info', `System action from phone: ${msg.action}`);
      break;

    case 'set_brightness':
      win32Input.setBrightness(msg.level);
      break;

    case 'clipboard_set':
      if (typeof msg.text === 'string') {
        lastClipboardText = msg.text;
        clipboard.writeText(msg.text);
        emitLog('info', 'Clipboard synced from phone');
      }
      break;

    case 'file_start':
      fileManager.startIncoming(msg);
      break;

    case 'file_end':
      fileManager.finishIncoming(Number(msg.transferId));
      break;

    case 'cast_stopped':
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('phone-cast-frame', { stopped: true });
      }
      break;

    case 'mic_started':
      emitLog('info', 'Phone Mic stream started');
      break;

    case 'mic_stopped':
      emitLog('info', 'Phone Mic stream stopped');
      break;

    default:
      break;
  }
}

function startClipboardWatcher() {
  lastClipboardText = clipboard.readText() || '';
  clipboardTimer = setInterval(() => {
    if (!autoClipboardSync) return;
    const current = clipboard.readText() || '';
    if (current && current !== lastClipboardText) {
      lastClipboardText = current;
      for (const client of getAuthenticatedClients()) {
        client.ws.send(JSON.stringify({ type: 'clipboard_sync', text: current }));
      }
    }
  }, 1200);
}

async function updateAudioCaptureState() {
  const anyAudio = [...clients.values()].some((c) => c.authenticated && c.streamingAudio);
  if (!captureWindow || captureWindow.isDestroyed()) return;
  if (!anyAudio) {
    captureWindow.webContents.send('audio-capture-stop');
    return;
  }
  const monitors = await refreshMonitors();
  const mon = monitors[streamConfig.monitorIndex] || monitors[0];
  if (mon) {
    captureWindow.webContents.send('audio-capture-start', mon.sourceId);
  }
}

function createTray() {
  // 16x16 solid cyan/indigo rounded badge PNG via base64
  const iconBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWUlEQVR42mNgoBAwMjAw/GfAAf5jEwPxYRxM9n8qGmCkmgH/iTUAh8H/Gf4z4DIApwhZAxYDiDWAJgOIMoBoA8g1gGoDqDqAcgOoMoC6A6g2AJOZDAwMABxDE5E4J2sTAAAAAElFTkSuQmCC';
  const icon = nativeImage.createFromDataURL(`data:image/png;base64,${iconBase64}`);
  tray = new Tray(icon);
  tray.setToolTip('OmniLink PC — Running in Background');
  const menu = Menu.buildFromTemplate([
    {
      label: 'Open OmniLink PC',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit OmniLink PC',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createWindows() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: '#0b1020',
    title: 'OmniLink PC — Remote Access, Cast & Controller Hub',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  captureWindow = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
    },
  });
  captureWindow.loadFile(path.join(__dirname, '../capture/capture.html'));

  mainWindow.on('close', (e) => {
    if (!isQuitting && minimizeToTray) {
      e.preventDefault();
      mainWindow.hide();
      emitLog('info', 'Minimized to System Tray (running in background)');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (captureWindow && !captureWindow.isDestroyed()) {
      captureWindow.close();
    }
  });
}

function registerIpc() {
  ipcMain.on('captured-screen-frame', (_, frame) => {
    const buf = Buffer.from(frame.bytes);
    const packet = encodeVideoFrame(
      FRAME_TAGS.PC_SCREEN,
      frame.width,
      frame.height,
      frame.monitorIndex,
      buf
    );
    for (const client of getAuthenticatedClients()) {
      if (client.streamingDesktop && client.ws.bufferedAmount < 1500000) {
        client.ws.send(packet);
      }
    }
  });

  ipcMain.on('captured-audio-frame', (_, audio) => {
    const buf = Buffer.from(audio.bytes);
    const packet = encodeAudioFrame(audio.sampleRate || 44100, audio.channels || 1, buf);
    for (const client of getAuthenticatedClients()) {
      if (client.streamingAudio && client.ws.bufferedAmount < 512000) {
        client.ws.send(packet);
      }
    }
  });

  ipcMain.on('capture-error', (_, errMsg) => {
    emitLog('error', `Screen capture error: ${errMsg}`);
  });

  ipcMain.handle('get-state', () => getAppState());

  ipcMain.handle('rotate-pin', () => {
    pairingPin = String(Math.floor(100000 + Math.random() * 900000));
    saveSettings();
    broadcastState();
    return pairingPin;
  });

  ipcMain.handle('toggle-pin-required', (_, required) => {
    pinRequired = Boolean(required);
    saveSettings();
    broadcastState();
    return pinRequired;
  });

  ipcMain.handle('enable-wireless-adb', async () => {
    const wifiClient = getAuthenticatedClients().find((c) => c.ip && c.ip !== '127.0.0.1');
    const res = await adbManager.enableWirelessAdb(wifiClient ? wifiClient.ip : null);
    emitLog(res.ok ? 'info' : 'warn', res.message || res.error || 'Wireless ADB updated');
    broadcastState();
    return res;
  });

  ipcMain.handle('refresh-adb', async () => {
    const status = await adbManager.refresh();
    broadcastState();
    return status;
  });

  ipcMain.handle('setup-adb-reverse', async () => {
    const status = await adbManager.setupReverseAll();
    emitLog('info', `ADB USB tunnel refreshed (${status.devices.length} device(s) detected)`);
    broadcastState();
    return status;
  });

  ipcMain.handle('disconnect-client', (_, clientId) => {
    const client = clients.get(clientId);
    if (client) {
      client.ws.close();
      clients.delete(clientId);
      broadcastState();
    }
  });

  ipcMain.handle('send-file-dialog', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    const target = getAuthenticatedClients()[0];
    if (!target) throw new Error('No phone connected');
    const results = [];
    for (const fp of res.filePaths) {
      results.push(await fileManager.sendFileToClient(target.ws, fp));
    }
    return results;
  });

  ipcMain.handle('send-file-path', async (_, filePath) => {
    const target = getAuthenticatedClients()[0];
    if (!target) throw new Error('No phone connected');
    return fileManager.sendFileToClient(target.ws, filePath);
  });

  ipcMain.handle('open-receive-dir', () => {
    shell.openPath(fileManager.getReceiveDir());
  });

  ipcMain.handle('open-cast-dir', () => {
    shell.openPath(castSaveDir);
  });

  ipcMain.handle('save-cast-screenshot', async (_, dataUrl) => {
    const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
    const filePath = path.join(castSaveDir, `PhoneCast_${Date.now()}.png`);
    fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
    emitLog('info', `Saved screenshot: ${filePath}`);
    return filePath;
  });

  ipcMain.handle('save-cast-recording', async (_, arrayBuffer, ext = 'webm') => {
    const filePath = path.join(castSaveDir, `PhoneCast_${Date.now()}.${ext}`);
    fs.writeFileSync(filePath, Buffer.from(arrayBuffer));
    emitLog('info', `Saved recording: ${filePath}`);
    return filePath;
  });

  ipcMain.handle('set-gamepad-mode', (_, mode) => {
    gamepadManager.setMode(mode);
    broadcastState();
    return gamepadManager.getStatus();
  });

  ipcMain.handle('set-gamepad-profile', (_, profileId) => {
    gamepadManager.setProfile(profileId);
    broadcastState();
    return gamepadManager.getStatus();
  });

  ipcMain.handle('update-gamepad-binding', (_, profileId, controlKey, mappedKey) => {
    gamepadManager.updateProfileBinding(profileId, controlKey, mappedKey);
    broadcastState();
    return gamepadManager.getStatus();
  });

  ipcMain.handle('check-gamepad-env', async () => {
    const status = await gamepadManager.checkEnvironment();
    broadcastState();
    return status;
  });

  ipcMain.handle('install-vgamepad', async () => {
    const res = await gamepadManager.installVgamepadPackage();
    broadcastState();
    return res;
  });

  ipcMain.handle('open-vigem-download', () => {
    shell.openExternal('https://github.com/nefarius/ViGEmBus/releases/latest');
  });

  ipcMain.handle('open-vbcable-download', () => {
    shell.openExternal('https://vb-audio.com/Cable/');
  });

  ipcMain.handle('run-system-action', (_, action) => {
    return win32Input.systemAction(action);
  });

  ipcMain.handle('adb-phone-action', async (_, payload) => {
    if (!adbManager) return false;
    if (payload.kind === 'tap') return adbManager.sendTap(payload.x, payload.y);
    if (payload.kind === 'swipe') return adbManager.sendSwipe(payload.x1, payload.y1, payload.x2, payload.y2, payload.durationMs);
    if (payload.kind === 'keyevent') return adbManager.sendKeyEvent(payload.keyCode);
    if (payload.kind === 'text') return adbManager.sendText(payload.text);
    return false;
  });

  ipcMain.handle('phone-remote-input', async (_, payload) => {
    const targets = getAuthenticatedClients();
    for (const c of targets) {
      c.ws.send(JSON.stringify({ type: 'phone_input', ...payload }));
    }
    // Also mirror over USB ADB if active and coordinates/keyevent provided
    if (adbManager && adbManager.getActiveDevice()) {
      if (payload.kind === 'tap' && typeof payload.x === 'number') {
        adbManager.sendTap(payload.x, payload.y);
      } else if (payload.kind === 'swipe' && typeof payload.x1 === 'number') {
        adbManager.sendSwipe(payload.x1, payload.y1, payload.x2, payload.y2, payload.durationMs || 220);
      } else if (payload.kind === 'text' && payload.text) {
        adbManager.sendText(payload.text);
      } else if (payload.kind === 'back') {
        adbManager.sendKeyEvent(4);
      } else if (payload.kind === 'home') {
        adbManager.sendKeyEvent(3);
      } else if (payload.kind === 'recents') {
        adbManager.sendKeyEvent(187);
      } else if (payload.kind === 'backspace') {
        adbManager.sendKeyEvent(67);
      } else if (payload.kind === 'enter') {
        adbManager.sendKeyEvent(66);
      }
    }
    return targets.length > 0;
  });

  ipcMain.handle('set-cast-audio-route', (_, payload) => {
    const data = typeof payload === 'string' ? { target: payload } : (payload || {});
    for (const c of getAuthenticatedClients()) {
      c.ws.send(JSON.stringify({ type: 'cast_audio_route', ...data }));
    }
    emitLog('info', `Cast audio route updated: ${JSON.stringify(data)}`);
    return data;
  });

  ipcMain.handle('set-phone-sound', (_, enabled, volumePct) => {
    for (const c of getAuthenticatedClients()) {
      c.ws.send(JSON.stringify({ type: 'phone_sound_control', enabled: Boolean(enabled), volumePct }));
    }
    emitLog('info', `Phone sound ${enabled ? 'ON' : 'OFF'}${typeof volumePct === 'number' ? ` (${volumePct}%)` : ''}`);
    return true;
  });

  ipcMain.handle('open-bluetooth-settings', () => {
    shell.openExternal('ms-settings:bluetooth');
  });

  ipcMain.handle('push-apk-update', () => {
    const info = getLatestApkInfo();
    if (!info.available) return { ok: false, error: 'No APK built yet.' };
    const clientsList = getAuthenticatedClients();
    for (const c of clientsList) {
      c.ws.send(JSON.stringify({
        type: 'update_available',
        versionCode: info.versionCode,
        versionName: info.versionName,
        sizeBytes: info.sizeBytes,
      }));
    }
    emitLog('info', `Pushed APK update v${info.versionName} notification to ${clientsList.length} device(s)`);
    return { ok: true, count: clientsList.length, versionName: info.versionName };
  });

  ipcMain.handle('set-stream-config', async (_, config) => {
    streamConfig = { ...streamConfig, ...config };
    await updateDesktopCaptureState();
    broadcastState();
    return streamConfig;
  });

  ipcMain.handle('set-clipboard-text', (_, text) => {
    lastClipboardText = text;
    clipboard.writeText(text);
    for (const client of getAuthenticatedClients()) {
      client.ws.send(JSON.stringify({ type: 'clipboard_sync', text }));
    }
  });

  ipcMain.handle('toggle-auto-clipboard', (_, enabled) => {
    autoClipboardSync = Boolean(enabled);
    broadcastState();
    return autoClipboardSync;
  });

  ipcMain.handle('toggle-minimize-tray', (_, enabled) => {
    minimizeToTray = Boolean(enabled);
    broadcastState();
    return minimizeToTray;
  });

  ipcMain.handle('add-dock-app', (_, payload) => {
    const item = appLauncher.addApp(payload);
    for (const client of getAuthenticatedClients()) {
      client.ws.send(JSON.stringify({ type: 'app_dock_update', appDock: appLauncher.getApps() }));
    }
    broadcastState();
    return item;
  });

  ipcMain.handle('browse-dock-exe', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Applications & Files', extensions: ['exe', 'lnk', 'bat', 'cmd', '*'] }],
    });
    return res.canceled ? '' : res.filePaths[0] || '';
  });

  ipcMain.handle('remove-dock-app', (_, id) => {
    appLauncher.removeApp(id);
    for (const client of getAuthenticatedClients()) {
      client.ws.send(JSON.stringify({ type: 'app_dock_update', appDock: appLauncher.getApps() }));
    }
    broadcastState();
    return appLauncher.getApps();
  });

  ipcMain.handle('toggle-dock-favorite', (_, id) => {
    const apps = appLauncher.toggleFavorite(id);
    for (const client of getAuthenticatedClients()) {
      client.ws.send(JSON.stringify({ type: 'app_dock_update', appDock: apps }));
    }
    broadcastState();
    return apps;
  });

  ipcMain.handle('launch-dock-app', (_, idOrCommand) => {
    return appLauncher.launch(idOrCommand);
  });

  ipcMain.handle('set-primary-ip', (_, ip) => {
    preferredQrIp = ip || null;
    broadcastState();
    return preferredQrIp;
  });

  ipcMain.handle('add-firewall-rule', () => {
    return new Promise((resolve) => {
      const psScript = [
        `netsh advfirewall firewall delete rule name=OmniLinkPC >$null 2>&1`,
        `netsh advfirewall firewall delete rule name=OmniLinkPC-UDP >$null 2>&1`,
        `netsh advfirewall firewall add rule name=OmniLinkPC dir=in action=allow profile=any protocol=TCP localport=${DEFAULT_WS_PORT}`,
        `netsh advfirewall firewall add rule name=OmniLinkPC-UDP dir=in action=allow profile=any protocol=UDP localport=${DEFAULT_DISCOVERY_PORT}`,
      ].join('; ');
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      const cmd = `powershell -NoProfile -Command "Start-Process powershell -ArgumentList '-NoProfile -EncodedCommand ${encoded}' -Verb RunAs -Wait"`;
      exec(cmd, async (err) => {
        await broadcastState();
        resolve({ ok: !err, error: err ? err.message : null });
      });
    });
  });
}

app.whenReady().then(async () => {
  if (!gotTheLock) return;
  loadSettings();
  win32Input = new Win32Input();
  adbManager = new AdbManager(DEFAULT_WS_PORT, () => broadcastState());
  gamepadManager = new GamepadManager(win32Input, app.getPath('userData'), () => broadcastState());
  appLauncher = new AppLauncher(app.getPath('userData'));
  fileManager = new FileTransferManager((evt) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('transfer-event', evt);
    }
    if (evt.type === 'complete') {
      emitLog('info', `File ${evt.direction === 'receive' ? 'received' : 'sent'}: ${evt.name}`);
    }
  });

  await refreshMonitors();
  createWindows();
  createTray();
  registerIpc();
  setupWebSocketServer();

  discovery = new DiscoveryBeacon(DEFAULT_WS_PORT, DEFAULT_DISCOVERY_PORT);
  discovery.start();
  adbManager.startPolling(3500);
  gamepadManager.checkEnvironment();
  startClipboardWatcher();
});

app.on('window-all-closed', () => {
  if (discovery) discovery.stop();
  if (adbManager) adbManager.stop();
  if (gamepadManager) gamepadManager.destroy();
  if (clipboardTimer) clearInterval(clipboardTimer);
  if (wss) wss.close();
  if (httpServer) httpServer.close();
  app.quit();
});
