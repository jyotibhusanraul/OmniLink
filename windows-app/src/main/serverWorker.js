/**
 * Headless OmniLink Server Worker (runs in its own Node process via ELECTRON_RUN_AS_NODE=1).
 * Isolating HTTP/WebSocket + Win32 SendInput + Gamepad + Discovery + ADB here guarantees
 * that Windows GUI modal loops (right-clicking or dragging the OmniLink PC titlebar,
 * file dialogs, etc.) can NEVER stall mouse/Air Mouse/WebSocket handling.
 */
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec } = require('child_process');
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

const userDataPath = process.env.OMNILINK_USER_DATA || path.join(os.homedir(), 'AppData', 'Roaming', 'omnilink-pc');

let httpServer = null;
let wss = null;
let discovery = null;
let win32Input = null;
let adbManager = null;
let gamepadManager = null;
let fileManager = null;
let appLauncher = null;

const clients = new Map();
const viewerSockets = new Set();
let nextClientId = 1;
let lastCastAspect = { active: false, width: 0, height: 0 };

let pairingPin = '482910';
let pinRequired = true;
let preferredQrIp = null;
let autoClipboardSync = false;
let minimizeToTray = true;
let cachedMonitors = [];
let cachedClipboardText = '';
let streamConfig = {
  monitorIndex: 0,
  fps: 24,
  quality: 0.65,
  maxWidth: 1280,
};

const castSaveDir = path.join(os.homedir(), 'Pictures', 'OmniLink Casts');
fs.mkdirSync(castSaveDir, { recursive: true });

function sendToMain(type, payload) {
  if (typeof process.send === 'function') {
    process.send({ type, payload });
  }
}

function emitLog(level, message) {
  sendToMain('log-entry', { ts: new Date().toLocaleTimeString(), level, message });
}

function getSettingsPath() {
  return path.join(userDataPath, 'omnilink-settings.json');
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
        versionCode: 6,
        versionName: verMatch ? verMatch[1] : '1.2.0',
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      };
    }
  }
  return { available: false, versionCode: 0, versionName: '0.0.0', sizeBytes: 0 };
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
    monitors: cachedMonitors,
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
  const state = await getAppState();
  sendToMain('state-update', state);
}

function getAuthenticatedClients() {
  return [...clients.values()].filter((c) => c.authenticated && c.ws.readyState === 1);
}

function syncCaptureSubscriptions() {
  const anyDesktop = [...clients.values()].some((c) => c.authenticated && c.streamingDesktop);
  const anyAudio = [...clients.values()].some((c) => c.authenticated && c.streamingAudio);
  sendToMain('capture-subscriptions', { anyDesktop, anyAudio, streamConfig });
}

function setupServer() {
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
    emitLog('info', `OmniLink HTTP + WebSocket worker listening on port ${DEFAULT_WS_PORT}`);
  });

  httpServer.on('error', (err) => {
    emitLog('error', `Server error on port ${DEFAULT_WS_PORT}: ${err.message}`);
  });

  wss = new WebSocketServer({ server: httpServer });
  wss.on('error', (err) => {
    emitLog('error', `WebSocket server error: ${err.message}`);
  });

  wss.on('connection', (ws, req) => {
    const remoteIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const isLocal = remoteIp === '127.0.0.1' || remoteIp === '::1';
    if (isLocal && (req.url || '').includes('role=viewer')) {
      viewerSockets.add(ws);
      ws.on('close', () => viewerSockets.delete(ws));
      ws.on('error', () => viewerSockets.delete(ws));
      return;
    }

    const id = nextClientId++;
    const isUsb = isLocal;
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
          // Zero-copy raw binary relay to local pop-out Cast Window viewers
          for (const vw of viewerSockets) {
            if (vw.readyState === 1 && vw.bufferedAmount < 262144) {
              vw.send(buf, { binary: true });
            }
          }
          const decoded = decodeVideoFrame(buf);
          if (decoded) {
            const wasActive = lastCastAspect.active;
            const prevPortrait = lastCastAspect.width <= lastCastAspect.height;
            const nowPortrait = decoded.width <= decoded.height;
            if (!wasActive || prevPortrait !== nowPortrait || Math.abs(lastCastAspect.width - decoded.width) > 40) {
              lastCastAspect = { active: true, width: decoded.width, height: decoded.height };
              sendToMain('cast-lifecycle', lastCastAspect);
            }
            // Only send preview to mainWindow if no dedicated castWindow viewer is open
            if (viewerSockets.size === 0) {
              sendToMain('phone-cast-frame', {
                clientId: client.id,
                width: decoded.width,
                height: decoded.height,
                rotation: decoded.metaByte,
                bytes: decoded.payload.toString('base64'),
              });
            }
          }
        } else if (tag === FRAME_TAGS.FILE_CHUNK) {
          const decoded = decodeFileChunk(buf);
          if (decoded && fileManager) {
            fileManager.handleChunk(decoded.transferId, decoded.payload);
          }
        } else if (tag === FRAME_TAGS.AUDIO_PCM) {
          for (const vw of viewerSockets) {
            if (vw.readyState === 1 && vw.bufferedAmount < 262144) {
              vw.send(buf, { binary: true });
            }
          }
          if (viewerSockets.size === 0) {
            const decoded = decodeAudioFrame(buf);
            if (decoded) {
              sendToMain('phone-cast-audio', {
                sampleRate: decoded.sampleRate,
                channels: decoded.channels,
                bytes: decoded.payload.toString('base64'),
              });
            }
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
      if (clients.size === 0 && lastCastAspect.active) {
        lastCastAspect = { active: false, width: 0, height: 0 };
        sendToMain('cast-lifecycle', lastCastAspect);
      }
      emitLog('info', `Disconnected: ${client.deviceModel} (${client.transport})`);
      syncCaptureSubscriptions();
      broadcastState();
    });
  });
}

function handleClientJson(client, msg) {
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
    client.ws.send(
      JSON.stringify({
        type: 'auth_result',
        ok: true,
        hostname: os.hostname(),
        monitors: cachedMonitors.map((m) => ({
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
      syncCaptureSubscriptions();
      broadcastState();
      break;

    case 'stream_stop':
      client.streamingDesktop = false;
      syncCaptureSubscriptions();
      broadcastState();
      break;

    case 'pc_audio_start':
      client.streamingAudio = true;
      syncCaptureSubscriptions();
      break;

    case 'pc_audio_stop':
      client.streamingAudio = false;
      syncCaptureSubscriptions();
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
      sendToMain('clipboard-pull-request', { clientId: client.id });
      break;

    case 'select_monitor':
      streamConfig.monitorIndex = Number(msg.monitorIndex || 0);
      syncCaptureSubscriptions();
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
        cachedClipboardText = msg.text;
        sendToMain('clipboard-write', { text: msg.text });
        emitLog('info', 'Clipboard synced from phone');
      }
      break;

    case 'file_start':
      fileManager.startIncoming(msg);
      break;

    case 'file_end':
      fileManager.finishIncoming(Number(msg.transferId));
      break;

    case 'cast_started':
      lastCastAspect = { active: true, width: msg.width || 480, height: msg.height || 840 };
      sendToMain('cast-lifecycle', lastCastAspect);
      break;

    case 'cast_screen_state':
      for (const vw of viewerSockets) {
        if (vw.readyState === 1) {
          vw.send(JSON.stringify({ type: 'cast_screen_state', screenOn: Boolean(msg.screenOn) }));
        }
      }
      break;

    case 'cast_stopped':
      lastCastAspect = { active: false, width: 0, height: 0 };
      sendToMain('cast-lifecycle', lastCastAspect);
      sendToMain('phone-cast-frame', { stopped: true });
      break;

    default:
      break;
  }
}

process.on('message', async (msg) => {
  if (!msg || !msg.type) return;
  const { type, id, payload } = msg;

  const reply = (res, err = null) => {
    if (id !== undefined) {
      sendToMain('rpc-reply', { id, res, error: err ? String(err.message || err) : null });
    }
  };

  try {
    switch (type) {
      case 'monitors-update':
        cachedMonitors = payload || [];
        break;

      case 'captured-screen-frame': {
        const buf = Buffer.from(payload.bytes, 'base64');
        const packet = encodeVideoFrame(
          FRAME_TAGS.PC_SCREEN,
          payload.width,
          payload.height,
          payload.monitorIndex,
          buf
        );
        for (const c of getAuthenticatedClients()) {
          if (c.streamingDesktop && c.ws.bufferedAmount < 1500000) {
            c.ws.send(packet);
          }
        }
        break;
      }

      case 'captured-audio-frame': {
        const buf = Buffer.from(payload.bytes, 'base64');
        const packet = encodeAudioFrame(payload.sampleRate || 44100, payload.channels || 1, buf);
        for (const c of getAuthenticatedClients()) {
          if (c.streamingAudio && c.ws.bufferedAmount < 512000) {
            c.ws.send(packet);
          }
        }
        break;
      }

      case 'clipboard-changed':
        if (autoClipboardSync && payload.text && payload.text !== cachedClipboardText) {
          cachedClipboardText = payload.text;
          for (const c of getAuthenticatedClients()) {
            c.ws.send(JSON.stringify({ type: 'clipboard_sync', text: payload.text }));
          }
        }
        break;

      case 'clipboard-pull-reply': {
        const target = clients.get(payload.clientId);
        if (target && target.ws.readyState === 1) {
          target.ws.send(JSON.stringify({ type: 'clipboard_sync', text: payload.text || '' }));
        }
        break;
      }

      case 'rpc': {
        const { method, args = [] } = payload;
        let out = null;
        switch (method) {
          case 'get-state':
            out = await getAppState();
            break;
          case 'rotate-pin':
            pairingPin = String(Math.floor(100000 + Math.random() * 900000));
            saveSettings();
            broadcastState();
            out = pairingPin;
            break;
          case 'toggle-pin-required':
            pinRequired = Boolean(args[0]);
            saveSettings();
            broadcastState();
            out = pinRequired;
            break;
          case 'refresh-adb':
            out = await adbManager.refresh();
            broadcastState();
            break;
          case 'setup-adb-reverse':
            out = await adbManager.setupReverseAll();
            emitLog('info', `ADB USB tunnel refreshed (${out.devices.length} device(s) detected)`);
            broadcastState();
            break;
          case 'enable-wireless-adb': {
            const wifiClient = getAuthenticatedClients().find((c) => c.ip && c.ip !== '127.0.0.1');
            out = await adbManager.enableWirelessAdb(wifiClient ? wifiClient.ip : null);
            emitLog(out.ok ? 'info' : 'warn', out.message || out.error || 'Wireless ADB updated');
            broadcastState();
            break;
          }
          case 'disconnect-client': {
            const c = clients.get(args[0]);
            if (c) {
              c.ws.close();
              clients.delete(args[0]);
              broadcastState();
            }
            break;
          }
          case 'send-file-path': {
            const target = getAuthenticatedClients()[0];
            if (!target) throw new Error('No phone connected');
            out = await fileManager.sendFileToClient(target.ws, args[0]);
            break;
          }
          case 'set-gamepad-mode':
            gamepadManager.setMode(args[0]);
            broadcastState();
            out = gamepadManager.getStatus();
            break;
          case 'set-gamepad-profile':
            gamepadManager.setProfile(args[0]);
            broadcastState();
            out = gamepadManager.getStatus();
            break;
          case 'update-gamepad-binding':
            gamepadManager.updateProfileBinding(args[0], args[1], args[2]);
            broadcastState();
            out = gamepadManager.getStatus();
            break;
          case 'check-gamepad-env':
            out = await gamepadManager.checkEnvironment();
            broadcastState();
            break;
          case 'install-vgamepad':
            out = await gamepadManager.installVgamepadPackage();
            broadcastState();
            break;
          case 'run-system-action':
            out = win32Input.systemAction(args[0]);
            break;
          case 'adb-phone-action': {
            const p = args[0];
            if (p.kind === 'tap') out = await adbManager.sendTap(p.x, p.y);
            else if (p.kind === 'swipe') out = await adbManager.sendSwipe(p.x1, p.y1, p.x2, p.y2, p.durationMs);
            else if (p.kind === 'keyevent') out = await adbManager.sendKeyEvent(p.keyCode);
            else if (p.kind === 'text') out = await adbManager.sendText(p.text);
            break;
          }
          case 'phone-remote-input': {
            const p = args[0];
            if (adbManager && adbManager.getActiveDevice()) {
              if (p.kind === 'tap') {
                if (p.autoWake) await adbManager.wakeScreen();
                await adbManager.sendTap(p.x || 0, p.y || 0, p.nx, p.ny, p.castW || 0, p.castH || 0);
              } else if (p.kind === 'swipe') {
                await adbManager.sendSwipe(p.x1 || 0, p.y1 || 0, p.x2 || 0, p.y2 || 0, p.durationMs || 220, {
                  nx1: p.nx1,
                  ny1: p.ny1,
                  nx2: p.nx2,
                  ny2: p.ny2,
                  castW: p.castW || 0,
                  castH: p.castH || 0,
                });
              } else if (p.kind === 'text' && p.text) await adbManager.sendText(p.text);
              else if (p.kind === 'back') await adbManager.sendKeyEvent(4);
              else if (p.kind === 'home') await adbManager.sendKeyEvent(3);
              else if (p.kind === 'recents') await adbManager.sendKeyEvent(187);
              else if (p.kind === 'wake') await adbManager.wakeScreen();
              else if (p.kind === 'power') await adbManager.sendKeyEvent(26);
              else if (p.kind === 'backspace') await adbManager.sendKeyEvent(67);
              else if (p.kind === 'enter') await adbManager.sendKeyEvent(66);
              else if (p.kind === 'notifications') await adbManager.sendKeyEvent(83);
              else if (p.kind === 'keyevent') await adbManager.sendKeyEvent(p.keyCode);
              else if (p.kind === 'stealth_dim') await adbManager.toggleStealthDim(Boolean(p.dim));
            }
            out = Boolean(adbManager && adbManager.getActiveDevice());
            break;
          }
          case 'pair-wireless-adb':
            out = await adbManager.pairWireless(args[0], args[1]);
            emitLog(out.ok ? 'info' : 'warn', out.message || out.error || 'Wireless ADB pair');
            broadcastState();
            break;
          case 'connect-wireless-adb':
            out = await adbManager.connectWireless(args[0]);
            emitLog(out.ok ? 'info' : 'warn', out.message || out.error || 'Wireless ADB connect');
            broadcastState();
            break;
          case 'set-cast-config':
            for (const c of getAuthenticatedClients()) {
              c.ws.send(JSON.stringify({ type: 'cast_config', ...args[0] }));
            }
            out = true;
            break;
          case 'stop-phone-cast':
            for (const c of getAuthenticatedClients()) {
              c.ws.send(JSON.stringify({ type: 'stop_cast_from_pc' }));
            }
            lastCastAspect = { active: false, width: 0, height: 0 };
            sendToMain('cast-lifecycle', lastCastAspect);
            out = true;
            break;
          case 'set-cast-audio-route': {
            const data = typeof args[0] === 'string' ? { target: args[0] } : (args[0] || {});
            for (const c of getAuthenticatedClients()) {
              c.ws.send(JSON.stringify({ type: 'cast_audio_route', ...data }));
            }
            emitLog('info', `Cast audio route updated: ${JSON.stringify(data)}`);
            out = data;
            break;
          }
          case 'set-phone-sound':
            for (const c of getAuthenticatedClients()) {
              c.ws.send(JSON.stringify({ type: 'phone_sound_control', enabled: Boolean(args[0]), volumePct: args[1] }));
            }
            out = true;
            break;
          case 'set-stream-config':
            streamConfig = { ...streamConfig, ...args[0] };
            syncCaptureSubscriptions();
            broadcastState();
            out = streamConfig;
            break;
          case 'set-clipboard-push':
            cachedClipboardText = args[0];
            for (const c of getAuthenticatedClients()) {
              c.ws.send(JSON.stringify({ type: 'clipboard_sync', text: args[0] }));
            }
            out = true;
            break;
          case 'set-primary-ip':
            preferredQrIp = args[0] || null;
            broadcastState();
            out = preferredQrIp;
            break;
          case 'toggle-auto-clipboard':
            autoClipboardSync = Boolean(args[0]);
            broadcastState();
            out = autoClipboardSync;
            break;
          case 'toggle-minimize-tray':
            minimizeToTray = Boolean(args[0]);
            broadcastState();
            out = minimizeToTray;
            break;
          case 'add-dock-app': {
            const item = appLauncher.addApp(args[0]);
            for (const c of getAuthenticatedClients()) {
              c.ws.send(JSON.stringify({ type: 'app_dock_update', appDock: appLauncher.getApps() }));
            }
            broadcastState();
            out = item;
            break;
          }
          case 'remove-dock-app':
            appLauncher.removeApp(args[0]);
            for (const c of getAuthenticatedClients()) {
              c.ws.send(JSON.stringify({ type: 'app_dock_update', appDock: appLauncher.getApps() }));
            }
            broadcastState();
            out = appLauncher.getApps();
            break;
          case 'toggle-dock-favorite': {
            const apps = appLauncher.toggleFavorite(args[0]);
            for (const c of getAuthenticatedClients()) {
              c.ws.send(JSON.stringify({ type: 'app_dock_update', appDock: apps }));
            }
            broadcastState();
            out = apps;
            break;
          }
          case 'launch-dock-app':
            out = appLauncher.launch(args[0]);
            break;
          case 'push-apk-update': {
            const info = getLatestApkInfo();
            if (!info.available) {
              out = { ok: false, error: 'No APK built yet.' };
              break;
            }
            const list = getAuthenticatedClients();
            for (const c of list) {
              c.ws.send(JSON.stringify({
                type: 'update_available',
                versionCode: info.versionCode,
                versionName: info.versionName,
                sizeBytes: info.sizeBytes,
              }));
            }
            emitLog('info', `Pushed APK update v${info.versionName} notification to ${list.length} device(s)`);
            out = { ok: true, count: list.length, versionName: info.versionName };
            break;
          }
          case 'add-firewall-rule':
            out = await new Promise((resolve) => {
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
            break;
          default:
            throw new Error(`Unknown RPC method: ${method}`);
        }
        reply(out);
        break;
      }

      case 'shutdown':
        if (discovery) discovery.stop();
        if (adbManager) adbManager.stop();
        if (gamepadManager) gamepadManager.destroy();
        if (wss) wss.close();
        if (httpServer) httpServer.close();
        process.exit(0);
        break;

      default:
        break;
    }
  } catch (err) {
    reply(null, err);
  }
});

// Boot worker
loadSettings();
win32Input = new Win32Input();
adbManager = new AdbManager(DEFAULT_WS_PORT, () => broadcastState());
gamepadManager = new GamepadManager(win32Input, userDataPath, () => broadcastState());
appLauncher = new AppLauncher(userDataPath);
fileManager = new FileTransferManager((evt) => {
  sendToMain('transfer-event', evt);
  if (evt.type === 'complete') {
    emitLog('info', `File ${evt.direction === 'receive' ? 'received' : 'sent'}: ${evt.name}`);
  }
});

setupServer();
discovery = new DiscoveryBeacon(DEFAULT_WS_PORT, DEFAULT_DISCOVERY_PORT);
discovery.start();
adbManager.startPolling(3500);
gamepadManager.checkEnvironment();
