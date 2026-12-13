const { execFile } = require('child_process');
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
  return 'adb'; // Fallback to PATH
}

function execAdb(adbPath, args, timeoutMs = 4000) {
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
  }

  async refresh() {
    const res = await execAdb(this.adbPath, ['devices', '-l']);
    if (!res.ok) {
      this.adbAvailable = false;
      this.devices = [];
      this.reversedSerials.clear();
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
        tunneled: this.reversedSerials.has(serial),
      });

      // Automatically set up adb reverse for newly authorized USB devices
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
      }
    }

    // Prune disconnected serials
    const activeSet = new Set(parsed.filter((d) => d.state === 'device').map((d) => d.serial));
    for (const s of [...this.reversedSerials]) {
      if (!activeSet.has(s)) this.reversedSerials.delete(s);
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
      return { ok: false, error: 'Plug in USB with USB Debugging once to enable Wireless ADB.' };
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

  getActiveDevice() {
    return this.devices.find((d) => d.state === 'device') || null;
  }

  async sendTap(x, y) {
    const dev = this.getActiveDevice();
    if (!dev) return false;
    const res = await execAdb(this.adbPath, [
      '-s',
      dev.serial,
      'shell',
      'input',
      'tap',
      String(Math.round(x)),
      String(Math.round(y)),
    ]);
    return res.ok;
  }

  async sendSwipe(x1, y1, x2, y2, durationMs = 200) {
    const dev = this.getActiveDevice();
    if (!dev) return false;
    const res = await execAdb(this.adbPath, [
      '-s',
      dev.serial,
      'shell',
      'input',
      'swipe',
      String(Math.round(x1)),
      String(Math.round(y1)),
      String(Math.round(x2)),
      String(Math.round(y2)),
      String(Math.round(durationMs)),
    ]);
    return res.ok;
  }

  async sendKeyEvent(keyCode) {
    const dev = this.getActiveDevice();
    if (!dev) return false;
    const res = await execAdb(this.adbPath, [
      '-s',
      dev.serial,
      'shell',
      'input',
      'keyevent',
      String(keyCode),
    ]);
    return res.ok;
  }

  async sendText(text) {
    const dev = this.getActiveDevice();
    if (!dev || !text) return false;
    // Escape shell special characters and spaces as %s for `adb shell input text`
    const escaped = text
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/'/g, "\\'")
      .replace(/ /g, '%s')
      .replace(/[&|;()<>]/g, (m) => `\\${m}`);
    const res = await execAdb(this.adbPath, ['-s', dev.serial, 'shell', 'input', 'text', escaped]);
    return res.ok;
  }

  getStatus() {
    return {
      adbAvailable: this.adbAvailable,
      adbPath: this.adbPath,
      port: this.port,
      devices: this.devices,
    };
  }
}

module.exports = { AdbManager, findAdbExecutable };
