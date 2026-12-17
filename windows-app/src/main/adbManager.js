const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { DEFAULT_WS_PORT } = require('../shared/protocol');

function findAdbExecutable() {
  const candidates = [
    process.env.ADB_PATH,
    path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    path.join(process.env.USERPROFILE || '', 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    'C:\\Program Files\\Android\\platform-tools\\adb.exe',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'adb';
}

function execAdb(adbPath, args, timeoutMs = 4500) {
  return new Promise((resolve) => {
    execFile(adbPath, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: (stdout || '').trim(),
        stderr: (stderr || '').trim(),
        error: err ? err.message : null,
      });
    });
  });
}

class AdbManager {
  constructor(port = DEFAULT_WS_PORT, onStatusChange = () => {}) {
    this.port = port;
    this.adbPath = findAdbExecutable();
    this.onStatusChange = onStatusChange;
    this.devices = [];
    this.reversedSerials = new Set();
    this.pollTimer = null;
    this.adbAvailable = false;

    this.shellProc = null;
    this.shellSerial = null;
    this.deviceScreenSize = null; // { width, height } of physical Android touchscreen
    this.lastSavedBrightness = null;
  }

  startPolling(intervalMs = 3500) {
    this.refresh();
    this.pollTimer = setInterval(() => this.refresh(), intervalMs);
  }

  stop() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.closeShell();
  }

  closeShell() {
    if (this.shellProc) {
      try {
        this.shellProc.kill();
      } catch {}
      this.shellProc = null;
      this.shellSerial = null;
    }
  }

  ensureShell(serial) {
    if (this.shellProc && this.shellSerial === serial && !this.shellProc.killed && this.shellProc.stdin.writable) {
      return this.shellProc;
    }
    this.closeShell();
    try {
      const proc = spawn(this.adbPath, ['-s', serial, 'shell'], {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      });
      proc.on('exit', () => {
        if (this.shellProc === proc) {
          this.shellProc = null;
          this.shellSerial = null;
        }
      });
      this.shellProc = proc;
      this.shellSerial = serial;
      return proc;
    } catch {
      return null;
    }
  }

  writeShellCmd(cmd) {
    const dev = this.getActiveDevice();
    if (!dev) return false;
    const proc = this.ensureShell(dev.serial);
    if (!proc || !proc.stdin.writable) return false;
    proc.stdin.write(`${cmd}\n`);
    return true;
  }

  async refreshDeviceScreenSize(serial) {
    const res = await execAdb(this.adbPath, ['-s', serial, 'shell', 'wm', 'size']);
    if (!res.ok) return null;
    const overrideMatch = res.stdout.match(/Override size:\s*(\d+)x(\d+)/i);
    const physMatch = res.stdout.match(/Physical size:\s*(\d+)x(\d+)/i);
    const m = overrideMatch || physMatch;
    if (m) {
      this.deviceScreenSize = { width: Number(m[1]), height: Number(m[2]) };
    }
    return this.deviceScreenSize;
  }

  async refresh() {
    const res = await execAdb(this.adbPath, ['devices', '-l']);
    if (!res.ok) {
      this.adbAvailable = false;
      this.devices = [];
      this.reversedSerials.clear();
      this.closeShell();
      this.onStatusChange(this.getStatus());
      return this.getStatus();
    }

    this.adbAvailable = true;
    const lines = res.stdout.split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean);
    const parsed = [];
    for (const line of lines) {
      const parts = line.split(/\s+/);
      const serial = parts[0];
      const state = parts[1] || 'unknown';
      const modelMatch = line.match(/model:([^\s]+)/);
      parsed.push({
        serial,
        state,
        model: modelMatch ? modelMatch[1].replace(/_/g, ' ') : serial,
        wireless: serial.includes(':'),
        tunneled: this.reversedSerials.has(serial),
      });

      if (state === 'device' && !this.reversedSerials.has(serial)) {
        const rev = await execAdb(this.adbPath, [
          '-s',
          serial,
          'reverse',
          `tcp:${this.port}`,
          `tcp:${this.port}`,
        ]);
        if (rev.ok) {
          this.reversedSerials.add(serial);
          parsed[parsed.length - 1].tunneled = true;
        }
        if (!this.deviceScreenSize || this.shellSerial !== serial) {
          await this.refreshDeviceScreenSize(serial);
        }
      }
    }

    const activeSet = new Set(parsed.filter((d) => d.state === 'device').map((d) => d.serial));
    for (const s of [...this.reversedSerials]) {
      if (!activeSet.has(s)) this.reversedSerials.delete(s);
    }
    if (!this.getActiveDevice()) {
      this.closeShell();
      this.deviceScreenSize = null;
    }

    this.devices = parsed;
    const status = this.getStatus();
    this.onStatusChange(status);
    return status;
  }

  async setupReverseAll() {
    this.reversedSerials.clear();
    return this.refresh();
  }

  async enableWirelessAdb(phoneIp) {
    const dev = this.getActiveDevice();
    if (!dev) {
      return { ok: false, error: 'Plug in USB once with USB Debugging enabled, or use Wireless Debugging Pair.' };
    }
    const tcp = await execAdb(this.adbPath, ['-s', dev.serial, 'tcpip', '5555']);
    if (!tcp.ok) {
      return { ok: false, error: tcp.stderr || tcp.error || 'Failed to switch ADB to TCP/IP 5555' };
    }
    if (phoneIp && phoneIp !== '127.0.0.1') {
      await new Promise((r) => setTimeout(r, 900));
      const conn = await execAdb(this.adbPath, ['connect', `${phoneIp}:5555`]);
      await this.refresh();
      return { ok: conn.ok, message: conn.stdout || conn.stderr };
    }
    return { ok: true, message: 'ADB TCP/IP 5555 enabled' };
  }

  async pairWireless(ipPort, pairingCode) {
    if (!ipPort || !pairingCode) {
      return { ok: false, error: 'Enter IP:Port and 6-digit pairing code from Android Wireless Debugging.' };
    }
    const res = await execAdb(this.adbPath, ['pair', String(ipPort).trim(), String(pairingCode).trim()], 8000);
    return { ok: res.ok && !/failed/i.test(res.stdout + res.stderr), message: res.stdout || res.stderr || res.error };
  }

  async connectWireless(ipPort) {
    if (!ipPort) return { ok: false, error: 'Enter phone IP:Port (e.g. 10.119.64.144:5555).' };
    const target = String(ipPort).includes(':') ? String(ipPort).trim() : `${String(ipPort).trim()}:5555`;
    const res = await execAdb(this.adbPath, ['connect', target], 6000);
    await this.refresh();
    const ok = res.ok && /connected/i.test(res.stdout);
    return { ok, message: res.stdout || res.stderr || res.error };
  }

  getActiveDevice() {
    // Prefer wired USB if present, otherwise wireless ADB
    const ready = this.devices.filter((d) => d.state === 'device');
    return ready.find((d) => !d.wireless) || ready[0] || null;
  }

  mapNormalizedCoords(nx, ny, castWidth, castHeight) {
    // Determine if phone is currently in landscape vs portrait from the cast frame
    const isCastLandscape = castWidth > castHeight;
    let physW = this.deviceScreenSize ? this.deviceScreenSize.width : castWidth;
    let physH = this.deviceScreenSize ? this.deviceScreenSize.height : castHeight;
    const isPhysLandscape = physW > physH;
    if (isCastLandscape !== isPhysLandscape) {
      [physW, physH] = [physH, physW];
    }
    return {
      x: Math.round(Math.max(0, Math.min(1, nx)) * Math.max(1, physW - 1)),
      y: Math.round(Math.max(0, Math.min(1, ny)) * Math.max(1, physH - 1)),
    };
  }

  async sendTap(x, y, nx = null, ny = null, castW = 0, castH = 0) {
    let tx = x;
    let ty = y;
    if (typeof nx === 'number' && typeof ny === 'number' && castW > 0 && castH > 0) {
      const mapped = this.mapNormalizedCoords(nx, ny, castW, castH);
      tx = mapped.x;
      ty = mapped.y;
    }
    return this.writeShellCmd(`input tap ${Math.round(tx)} ${Math.round(ty)}`);
  }

  async sendSwipe(x1, y1, x2, y2, durationMs = 200, norm = null) {
    let sx1 = x1;
    let sy1 = y1;
    let sx2 = x2;
    let sy2 = y2;
    if (norm && norm.castW > 0 && norm.castH > 0) {
      const p1 = this.mapNormalizedCoords(norm.nx1, norm.ny1, norm.castW, norm.castH);
      const p2 = this.mapNormalizedCoords(norm.nx2, norm.ny2, norm.castW, norm.castH);
      sx1 = p1.x;
      sy1 = p1.y;
      sx2 = p2.x;
      sy2 = p2.y;
    }
    return this.writeShellCmd(
      `input swipe ${Math.round(sx1)} ${Math.round(sy1)} ${Math.round(sx2)} ${Math.round(sy2)} ${Math.round(durationMs)}`
    );
  }

  async sendKeyEvent(keyCode) {
    return this.writeShellCmd(`input keyevent ${Number(keyCode)}`);
  }

  async wakeScreen() {
    return this.writeShellCmd('input keyevent 224');
  }

  async toggleStealthDim(dim) {
    const dev = this.getActiveDevice();
    if (!dev) return false;
    if (dim) {
      const cur = await execAdb(this.adbPath, ['-s', dev.serial, 'shell', 'settings', 'get', 'system', 'screen_brightness']);
      if (cur.ok && /^\d+$/.test(cur.stdout)) {
        this.lastSavedBrightness = Number(cur.stdout);
      }
      this.writeShellCmd('settings put system screen_brightness_mode 0');
      return this.writeShellCmd('settings put system screen_brightness 0');
    } else {
      const restore = this.lastSavedBrightness != null ? this.lastSavedBrightness : 120;
      return this.writeShellCmd(`settings put system screen_brightness ${restore}`);
    }
  }

  async sendText(text) {
    if (!text) return false;
    const escaped = text
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/'/g, "\\'")
      .replace(/ /g, '%s')
      .replace(/[&|;()<>`$*?]/g, (m) => `\\${m}`);
    return this.writeShellCmd(`input text "${escaped}"`);
  }

  getStatus() {
    return {
      adbAvailable: this.adbAvailable,
      adbPath: this.adbPath,
      port: this.port,
      devices: this.devices,
      deviceScreenSize: this.deviceScreenSize,
    };
  }
}

module.exports = { AdbManager, findAdbExecutable };
