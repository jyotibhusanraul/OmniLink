const { app, BrowserWindow, ipcMain, desktopCapturer, screen, clipboard, dialog, shell, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { fork } = require('child_process');

let mainWindow = null;
let captureWindow = null;
let castWindow = null;
let tray = null;
let isQuitting = false;
let worker = null;
let lastCastWindowOrientation = null;

const pendingRpc = new Map();
let nextRpcId = 1;
let cachedMonitors = [];
let lastClipboardText = '';
let clipboardTimer = null;
let minimizeToTray = true;

const castSaveDir = path.join(os.homedir(), 'Pictures', 'OmniLink Casts');
const receiveDir = path.join(os.homedir(), 'Documents', 'OmniLink Received');
fs.mkdirSync(castSaveDir, { recursive: true });
fs.mkdirSync(receiveDir, { recursive: true });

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

function emitLog(level, message) {
  const entry = { ts: new Date().toLocaleTimeString(), level, message };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('log-entry', entry);
  }
}

function callWorker(method, ...args) {
  return new Promise((resolve, reject) => {
    if (!worker || !worker.connected) {
      reject(new Error('Server worker not ready'));
      return;
    }
    const id = nextRpcId++;
    pendingRpc.set(id, { resolve, reject });
    worker.send({ type: 'rpc', id, payload: { method, args } });
  });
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

  if (worker && worker.connected) {
    worker.send({ type: 'monitors-update', payload: cachedMonitors });
  }
  return cachedMonitors;
}

async function updateCaptureState({ anyDesktop, anyAudio, streamConfig }) {
  if (!captureWindow || captureWindow.isDestroyed()) return;
  const monitors = await refreshMonitors();
  const mon = monitors[streamConfig.monitorIndex] || monitors[0];

  if (!anyDesktop || !mon) {
    captureWindow.webContents.send('capture-stop');
  } else {
    captureWindow.webContents.send('capture-start', {
      sourceId: mon.sourceId,
      monitorIndex: mon.index,
      fps: streamConfig.fps,
      quality: streamConfig.quality,
      maxWidth: streamConfig.maxWidth,
    });
  }

  if (!anyAudio || !mon) {
    captureWindow.webContents.send('audio-capture-stop');
  } else {
    captureWindow.webContents.send('audio-capture-start', mon.sourceId);
  }
}

function startWorker() {
  const workerPath = path.join(__dirname, 'serverWorker.js');
  worker = fork(workerPath, [], {
    execPath: process.execPath,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      OMNILINK_USER_DATA: app.getPath('userData'),
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });

  worker.on('message', (msg) => {
    if (!msg || !msg.type) return;
    const { type, payload } = msg;

    switch (type) {
      case 'rpc-reply': {
        const entry = pendingRpc.get(payload.id);
        if (entry) {
          pendingRpc.delete(payload.id);
          if (payload.error) entry.reject(new Error(payload.error));
          else entry.resolve(payload.res);
        }
        break;
      }

      case 'state-update':
        if (typeof payload?.minimizeToTray === 'boolean') {
          minimizeToTray = payload.minimizeToTray;
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('state-update', payload);
        }
        break;

      case 'log-entry':
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('log-entry', payload);
        }
        break;

      case 'transfer-event':
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('transfer-event', payload);
        }
        break;

      case 'phone-cast-frame':
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('phone-cast-frame', {
            ...payload,
            bytes: payload.bytes ? Buffer.from(payload.bytes, 'base64') : undefined,
          });
        }
        break;

      case 'phone-cast-audio':
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('phone-cast-audio', {
            ...payload,
            bytes: payload.bytes ? Buffer.from(payload.bytes, 'base64') : undefined,
          });
        }
        break;

      case 'capture-subscriptions':
        updateCaptureState(payload);
        break;

      case 'cast-lifecycle':
        handleCastLifecycle(payload);
        break;

      case 'clipboard-write':
        lastClipboardText = payload.text;
        clipboard.writeText(payload.text);
        break;

      case 'clipboard-pull-request':
        if (worker && worker.connected) {
          worker.send({
            type: 'clipboard-pull-reply',
            payload: { clientId: payload.clientId, text: clipboard.readText() || '' },
          });
        }
        break;

      default:
        break;
    }
  });

  worker.on('exit', () => {
    for (const [, entry] of pendingRpc) {
      entry.reject(new Error('Worker exited'));
    }
    pendingRpc.clear();
    if (!isQuitting) {
      emitLog('warn', 'Background server worker restarted');
      setTimeout(() => {
        if (!isQuitting) {
          startWorker();
          refreshMonitors();
        }
      }, 600);
    }
  });

  worker.send({ type: 'monitors-update', payload: cachedMonitors });
}

function startClipboardWatcher() {
  lastClipboardText = clipboard.readText() || '';
  clipboardTimer = setInterval(() => {
    const current = clipboard.readText() || '';
    if (current && current !== lastClipboardText) {
      lastClipboardText = current;
      if (worker && worker.connected) {
        worker.send({ type: 'clipboard-changed', payload: { text: current } });
      }
    }
  }, 1200);
}

function createTray() {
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
        if (worker && worker.connected) worker.send({ type: 'shutdown' });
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
}

function computeCastWindowBounds(phoneW, phoneH) {
  const wa = screen.getPrimaryDisplay().workArea;
  const sidebarW = 285;
  const headerH = 56;
  const isLandscape = phoneW > phoneH;

  let winW;
  let winH;
  if (isLandscape) {
    winW = Math.min(Math.round(wa.width * 0.90), Math.max(960, Math.round(wa.height * 0.72 * (phoneW / Math.max(1, phoneH))) + sidebarW));
    winH = Math.min(Math.round(wa.height * 0.88), Math.round((winW - sidebarW) * (phoneH / Math.max(1, phoneW))) + headerH);
  } else {
    winH = Math.round(wa.height * 0.90);
    const canvasW = Math.round((winH - headerH) * (phoneW / Math.max(1, phoneH)));
    winW = Math.min(Math.round(wa.width * 0.92), Math.max(540, canvasW + sidebarW));
  }

  const x = wa.x + Math.max(0, Math.round((wa.width - winW) / 2));
  const y = wa.y + Math.max(0, Math.round((wa.height - winH) / 2));
  return { x, y, width: winW, height: winH };
}

function handleCastLifecycle(info) {
  if (!info || !info.active) {
    lastCastWindowOrientation = null;
    if (castWindow && !castWindow.isDestroyed()) {
      castWindow.close();
    }
    return;
  }

  const w = info.width || 480;
  const h = info.height || 840;
  const isLandscape = w > h;
  const bounds = computeCastWindowBounds(w, h);

  if (!castWindow || castWindow.isDestroyed()) {
    lastCastWindowOrientation = isLandscape;
    castWindow = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: 520,
      minHeight: 460,
      backgroundColor: '#060913',
      title: 'OmniLink Phone View — Live Control & Cast',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    castWindow.setMenuBarVisibility(false);
    castWindow.loadFile(path.join(__dirname, '../renderer/castWindow.html'));
    castWindow.on('closed', () => {
      castWindow = null;
      lastCastWindowOrientation = null;
    });
  } else if (lastCastWindowOrientation !== isLandscape) {
    lastCastWindowOrientation = isLandscape;
    if (!castWindow.isFullScreen()) {
      castWindow.setBounds(bounds, true);
    }
  }
}

function registerIpc() {
  ipcMain.on('captured-screen-frame', (_, frame) => {
    if (worker && worker.connected) {
      worker.send({
        type: 'captured-screen-frame',
        payload: {
          width: frame.width,
          height: frame.height,
          monitorIndex: frame.monitorIndex,
          bytes: Buffer.from(frame.bytes).toString('base64'),
        },
      });
    }
  });

  ipcMain.on('captured-audio-frame', (_, audio) => {
    if (worker && worker.connected) {
      worker.send({
        type: 'captured-audio-frame',
        payload: {
          sampleRate: audio.sampleRate,
          channels: audio.channels,
          bytes: Buffer.from(audio.bytes).toString('base64'),
        },
      });
    }
  });

  ipcMain.on('capture-error', (_, errMsg) => {
    emitLog('error', `Screen capture error: ${errMsg}`);
  });

  // Forward RPC calls cleanly to headless serverWorker
  const rpcMethods = [
    'get-state',
    'rotate-pin',
    'toggle-pin-required',
    'refresh-adb',
    'setup-adb-reverse',
    'enable-wireless-adb',
    'pair-wireless-adb',
    'connect-wireless-adb',
    'set-cast-config',
    'stop-phone-cast',
    'disconnect-client',
    'send-file-path',
    'set-gamepad-mode',
    'set-gamepad-profile',
    'update-gamepad-binding',
    'check-gamepad-env',
    'install-vgamepad',
    'run-system-action',
    'adb-phone-action',
    'phone-remote-input',
    'set-cast-audio-route',
    'set-phone-sound',
    'set-stream-config',
    'set-primary-ip',
    'add-firewall-rule',
    'toggle-auto-clipboard',
    'toggle-minimize-tray',
    'add-dock-app',
    'remove-dock-app',
    'toggle-dock-favorite',
    'launch-dock-app',
    'push-apk-update',
  ];

  for (const method of rpcMethods) {
    ipcMain.handle(method, (_, ...args) => callWorker(method, ...args));
  }

  ipcMain.handle('set-clipboard-text', (_, text) => {
    lastClipboardText = text;
    clipboard.writeText(text);
    return callWorker('set-clipboard-push', text);
  });

  ipcMain.handle('send-file-dialog', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    const results = [];
    for (const fp of res.filePaths) {
      results.push(await callWorker('send-file-path', fp));
    }
    return results;
  });

  ipcMain.handle('browse-dock-exe', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Applications & Files', extensions: ['exe', 'lnk', 'bat', 'cmd', '*'] }],
    });
    return res.canceled ? '' : res.filePaths[0] || '';
  });

  ipcMain.handle('open-cast-window', () => {
    handleCastLifecycle({ active: true, width: 480, height: 840 });
    return true;
  });

  ipcMain.handle('open-receive-dir', () => shell.openPath(receiveDir));
  ipcMain.handle('open-cast-dir', () => shell.openPath(castSaveDir));
  ipcMain.handle('open-vigem-download', () => shell.openExternal('https://github.com/nefarius/ViGEmBus/releases/latest'));
  ipcMain.handle('open-vbcable-download', () => shell.openExternal('https://vb-audio.com/Cable/'));
  ipcMain.handle('open-bluetooth-settings', () => shell.openExternal('ms-settings:bluetooth'));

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
}

app.whenReady().then(async () => {
  if (!gotTheLock) return;
  await refreshMonitors();
  startWorker();
  createWindows();
  createTray();
  registerIpc();
  startClipboardWatcher();
});

app.on('window-all-closed', () => {
  isQuitting = true;
  if (clipboardTimer) clearInterval(clipboardTimer);
  if (worker && worker.connected) worker.send({ type: 'shutdown' });
  app.quit();
});
