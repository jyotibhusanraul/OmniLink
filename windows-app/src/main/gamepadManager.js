const { spawn, exec } = require('child_process');
const path = require('path');
const fs = require('fs');

const DEFAULT_PROFILES = {
  ppsspp: {
    name: 'PSP (PPSSPP Default)',
    description: 'Maps D-Pad, Analog Nub, Triangle/Circle/Cross/Square, L/R, Start/Select to PPSSPP PC keys.',
    rightStickMouseLook: false,
    stickDeadzone: 0.28,
    mouseSensitivity: 16,
    bindings: {
      DPAD_UP: 'UP',
      DPAD_DOWN: 'DOWN',
      DPAD_LEFT: 'LEFT',
      DPAD_RIGHT: 'RIGHT',
      LX_NEG: 'J',
      LX_POS: 'L',
      LY_NEG: 'I',
      LY_POS: 'K',
      CROSS: 'Z',
      CIRCLE: 'X',
      SQUARE: 'A',
      TRIANGLE: 'S',
      A: 'Z',
      B: 'X',
      X: 'A',
      Y: 'S',
      L: 'Q',
      R: 'W',
      LB: 'Q',
      RB: 'W',
      LT: 'Q',
      RT: 'W',
      START: 'ENTER',
      SELECT: 'SPACE',
      BACK: 'SPACE',
      HOME: 'ESC',
      GUIDE: 'ESC',
    },
  },
  wasd_shooter: {
    name: 'PC Gaming (WASD + Mouse Look)',
    description: 'Left stick moves (WASD), Right stick aims mouse, LT/RT aim & shoot.',
    rightStickMouseLook: true,
    stickDeadzone: 0.25,
    mouseSensitivity: 22,
    bindings: {
      LX_NEG: 'A',
      LX_POS: 'D',
      LY_NEG: 'W',
      LY_POS: 'S',
      DPAD_UP: '1',
      DPAD_DOWN: '2',
      DPAD_LEFT: '3',
      DPAD_RIGHT: '4',
      A: 'SPACE',
      CROSS: 'SPACE',
      B: 'C',
      CIRCLE: 'C',
      X: 'R',
      SQUARE: 'R',
      Y: 'E',
      TRIANGLE: 'E',
      LB: 'Q',
      L: 'Q',
      RB: 'SHIFT',
      R: 'SHIFT',
      LT: 'MOUSE_RIGHT',
      RT: 'MOUSE_LEFT',
      L3: 'CTRL',
      R3: 'V',
      START: 'ESC',
      SELECT: 'TAB',
      BACK: 'TAB',
      GUIDE: 'M',
    },
  },
  racing: {
    name: 'Racing / Driving (Gyro + Pedals)',
    description: 'Steer with Left Stick or Gyro Wheel, RT Gas, LT Brake, A Handbrake, B Nitro.',
    rightStickMouseLook: false,
    stickDeadzone: 0.18,
    mouseSensitivity: 14,
    bindings: {
      LX_NEG: 'LEFT',
      LX_POS: 'RIGHT',
      LY_NEG: 'UP',
      LY_POS: 'DOWN',
      RT: 'UP',
      LT: 'DOWN',
      A: 'SPACE',
      CROSS: 'SPACE',
      B: 'SHIFT',
      CIRCLE: 'SHIFT',
      X: 'R',
      SQUARE: 'R',
      Y: 'C',
      TRIANGLE: 'C',
      LB: 'Q',
      RB: 'E',
      START: 'ESC',
      SELECT: 'TAB',
    },
  },
};

class GamepadManager {
  constructor(win32Input, userDataPath, onStatusChange = () => {}) {
    this.win32Input = win32Input;
    this.userDataPath = userDataPath;
    this.onStatusChange = onStatusChange;

    this.mode = 'auto'; // 'auto' | 'vigem' | 'keyboard'
    this.activeProfileId = 'ppsspp';
    this.profiles = this.loadProfiles();

    this.vigemAvailable = false;
    this.vigemDriverInstalled = false;
    this.vgamepadInstalled = false;
    this.vigemWorker = null;
    this.vigemError = null;

    this.pressedKeys = new Set();
    this.pressedMouse = new Set();
    this.lastState = { lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, buttons: {} };
    this.mouseLoop = null;
  }

  loadProfiles() {
    const cloned = JSON.parse(JSON.stringify(DEFAULT_PROFILES));
    try {
      const customPath = path.join(this.userDataPath, 'gamepad-profiles.json');
      if (fs.existsSync(customPath)) {
        const saved = JSON.parse(fs.readFileSync(customPath, 'utf8'));
        return { ...cloned, ...saved };
      }
    } catch {
      // Ignore corrupt profile file
    }
    return cloned;
  }

  saveProfiles() {
    try {
      const customPath = path.join(this.userDataPath, 'gamepad-profiles.json');
      fs.mkdirSync(path.dirname(customPath), { recursive: true });
      fs.writeFileSync(customPath, JSON.stringify(this.profiles, null, 2));
    } catch {
      // Ignore write error
    }
  }

  updateProfileBinding(profileId, controlKey, mappedKey) {
    if (!this.profiles[profileId]) return false;
    this.profiles[profileId].bindings[controlKey] = mappedKey.toUpperCase();
    this.saveProfiles();
    this.onStatusChange(this.getStatus());
    return true;
  }

  setMode(mode) {
    if (!['auto', 'vigem', 'ds4', 'keyboard'].includes(mode)) return;
    this.releaseAllInputs();
    this.mode = mode;
    if (mode !== 'keyboard' && !this.vigemWorker && this.vigemDriverInstalled && this.vgamepadInstalled) {
      this.startVigemWorker();
    }
    this.onStatusChange(this.getStatus());
  }

  setProfile(profileId) {
    if (!this.profiles[profileId]) return false;
    this.releaseAllInputs();
    this.activeProfileId = profileId;
    this.onStatusChange(this.getStatus());
    return true;
  }

  async checkEnvironment() {
    const checkDriver = new Promise((resolve) => {
      exec('sc query ViGEmBus', { windowsHide: true }, (err, stdout) => {
        resolve(!err && /ViGEmBus/i.test(stdout || ''));
      });
    });
    const checkVgamepad = new Promise((resolve) => {
      exec('python -c "import vgamepad; print(1)"', { windowsHide: true }, (err, stdout) => {
        resolve(!err && (stdout || '').includes('1'));
      });
    });

    const [driverOk, vgpOk] = await Promise.all([checkDriver, checkVgamepad]);
    this.vigemDriverInstalled = driverOk;
    this.vgamepadInstalled = vgpOk;

    if (driverOk && vgpOk && !this.vigemWorker) {
      await this.startVigemWorker();
    }
    this.onStatusChange(this.getStatus());
    return this.getStatus();
  }

  startVigemWorker() {
    return new Promise((resolve) => {
      if (this.vigemWorker) {
        resolve(true);
        return;
      }
      const workerPath = path.join(__dirname, 'vigem_worker.py');
      const proc = spawn('python', [workerPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      let settled = false;
      proc.stdout.on('data', (chunk) => {
        const lines = chunk.toString().split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
          try {
            const msg = JSON.parse(line);
            if (msg.status === 'ready') {
              this.vigemAvailable = true;
              this.vigemError = null;
              this.vigemWorker = proc;
              if (!settled) {
                settled = true;
                resolve(true);
              }
              this.onStatusChange(this.getStatus());
            } else if (msg.status === 'error') {
              this.vigemAvailable = false;
              this.vigemError = msg.error;
              if (!settled) {
                settled = true;
                resolve(false);
              }
              this.onStatusChange(this.getStatus());
            }
          } catch {
            // Ignore non-JSON output
          }
        }
      });

      proc.on('exit', () => {
        this.vigemWorker = null;
        this.vigemAvailable = false;
        if (!settled) {
          settled = true;
          resolve(false);
        }
        this.onStatusChange(this.getStatus());
      });
    });
  }

  async installVgamepadPackage() {
    return new Promise((resolve) => {
      exec('python -m pip install vgamepad', { windowsHide: true }, async (err, stdout, stderr) => {
        await this.checkEnvironment();
        resolve({
          ok: !err,
          output: (stdout || stderr || '').trim(),
        });
      });
    });
  }

  shouldUseVigem() {
    if (this.mode === 'keyboard') return false;
    if (this.mode === 'vigem' || this.mode === 'ds4') return this.vigemAvailable;
    return this.vigemAvailable; // 'auto' prefers true Xbox 360 when available, else Keyboard fallback
  }

  handlePacket(pkt) {
    this.lastState = {
      skin: pkt.skin || this.lastState.skin || 'xbox',
      controllerType: this.mode === 'ds4' ? 'ds4' : 'x360',
      lx: Number(pkt.lx || 0),
      ly: Number(pkt.ly || 0),
      rx: Number(pkt.rx || 0),
      ry: Number(pkt.ry || 0),
      lt: Number(pkt.lt || 0),
      rt: Number(pkt.rt || 0),
      buttons: pkt.buttons || {},
    };

    // Auto-select PSP profile if phone switches skin while in keyboard mode
    if (pkt.skin === 'psp' && this.activeProfileId !== 'ppsspp' && !this.shouldUseVigem()) {
      // Keep user's explicit profile if they changed it; only switch from default if needed
    }

    if (this.shouldUseVigem() && this.vigemWorker && this.vigemWorker.stdin.writable) {
      this.vigemWorker.stdin.write(JSON.stringify(this.lastState) + '\n');
      return;
    }

    this.applyKeyboardMapping(this.lastState);
  }

  applyKeyboardMapping(state) {
    const profile = this.profiles[this.activeProfileId] || this.profiles.ppsspp;
    const bindings = profile.bindings || {};
    const dz = profile.stickDeadzone ?? 0.25;

    const desiredKeys = new Set();
    const desiredMouse = new Set();

    const activateTarget = (target) => {
      if (!target) return;
      if (target === 'MOUSE_LEFT') desiredMouse.add('left');
      else if (target === 'MOUSE_RIGHT') desiredMouse.add('right');
      else if (target === 'MOUSE_MIDDLE') desiredMouse.add('middle');
      else desiredKeys.add(target);
    };

    // Discrete buttons & D-pad
    for (const [btnName, isDown] of Object.entries(state.buttons || {})) {
      if (isDown && bindings[btnName]) {
        activateTarget(bindings[btnName]);
      }
    }

    // Triggers as digital thresholds in keyboard mode
    if (state.lt > 0.35 && bindings.LT) activateTarget(bindings.LT);
    if (state.rt > 0.35 && bindings.RT) activateTarget(bindings.RT);

    // Left analog stick -> directional keys
    if (state.lx < -dz && bindings.LX_NEG) activateTarget(bindings.LX_NEG);
    if (state.lx > dz && bindings.LX_POS) activateTarget(bindings.LX_POS);
    if (state.ly < -dz && bindings.LY_NEG) activateTarget(bindings.LY_NEG);
    if (state.ly > dz && bindings.LY_POS) activateTarget(bindings.LY_POS);

    // Right analog stick -> directional keys (unless rightStickMouseLook is enabled)
    if (!profile.rightStickMouseLook) {
      if (state.rx < -dz && bindings.RX_NEG) activateTarget(bindings.RX_NEG);
      if (state.rx > dz && bindings.RX_POS) activateTarget(bindings.RX_POS);
      if (state.ry < -dz && bindings.RY_NEG) activateTarget(bindings.RY_NEG);
      if (state.ry > dz && bindings.RY_POS) activateTarget(bindings.RY_POS);
      this.stopMouseLookLoop();
    } else {
      this.ensureMouseLookLoop();
    }

    // Diff keys
    for (const k of [...this.pressedKeys]) {
      if (!desiredKeys.has(k)) {
        this.win32Input.sendKey(k, 'up');
        this.pressedKeys.delete(k);
      }
    }
    for (const k of desiredKeys) {
      if (!this.pressedKeys.has(k)) {
        this.win32Input.sendKey(k, 'down');
        this.pressedKeys.add(k);
      }
    }

    // Diff mouse buttons
    for (const m of [...this.pressedMouse]) {
      if (!desiredMouse.has(m)) {
        this.win32Input.mouseButton(m, 'up');
        this.pressedMouse.delete(m);
      }
    }
    for (const m of desiredMouse) {
      if (!this.pressedMouse.has(m)) {
        this.win32Input.mouseButton(m, 'down');
        this.pressedMouse.add(m);
      }
    }
  }

  ensureMouseLookLoop() {
    if (this.mouseLoop) return;
    this.mouseLoop = setInterval(() => {
      const profile = this.profiles[this.activeProfileId];
      if (!profile || !profile.rightStickMouseLook || this.shouldUseVigem()) {
        this.stopMouseLookLoop();
        return;
      }
      const dz = 0.12;
      const rx = Math.abs(this.lastState.rx) > dz ? this.lastState.rx : 0;
      const ry = Math.abs(this.lastState.ry) > dz ? this.lastState.ry : 0;
      if (rx !== 0 || ry !== 0) {
        const sens = profile.mouseSensitivity || 20;
        this.win32Input.moveRelative(rx * sens, ry * sens);
      }
    }, 16);
  }

  stopMouseLookLoop() {
    if (this.mouseLoop) {
      clearInterval(this.mouseLoop);
      this.mouseLoop = null;
    }
  }

  releaseAllInputs() {
    this.stopMouseLookLoop();
    for (const k of this.pressedKeys) {
      this.win32Input.sendKey(k, 'up');
    }
    this.pressedKeys.clear();
    for (const m of this.pressedMouse) {
      this.win32Input.mouseButton(m, 'up');
    }
    this.pressedMouse.clear();
    if (this.vigemWorker && this.vigemWorker.stdin.writable) {
      this.vigemWorker.stdin.write(JSON.stringify({ cmd: 'reset' }) + '\n');
    }
  }

  destroy() {
    this.releaseAllInputs();
    if (this.vigemWorker) {
      this.vigemWorker.kill();
      this.vigemWorker = null;
    }
  }

  getStatus() {
    return {
      mode: this.mode,
      effectiveBackend: this.shouldUseVigem() ? (this.mode === 'ds4' ? 'ds4' : 'vigem') : 'keyboard',
      vigemAvailable: this.vigemAvailable,
      vigemDriverInstalled: this.vigemDriverInstalled,
      vgamepadInstalled: this.vgamepadInstalled,
      vigemError: this.vigemError,
      activeProfileId: this.activeProfileId,
      profiles: this.profiles,
      lastState: this.lastState,
    };
  }
}

module.exports = { GamepadManager, DEFAULT_PROFILES };
