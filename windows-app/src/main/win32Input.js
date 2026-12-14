const koffi = require('koffi');
const { exec } = require('child_process');

// Load Win32 DLLs
const user32 = koffi.load('user32.dll');

// Win32 Constants
const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;

const MOUSEEVENTF_MOVE = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_HWHEEL = 0x1000;
const MOUSEEVENTF_VIRTUALDESK = 0x4000;
const MOUSEEVENTF_ABSOLUTE = 0x8000;

const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;

const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;

// Struct layouts verified for Windows x64 (sizeof(INPUT) == 40 bytes)
const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
  dx: 'int32',
  dy: 'int32',
  mouseData: 'uint32',
  dwFlags: 'uint32',
  time: 'uint32',
  dwExtraInfo: 'uintptr',
});

const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
  wVk: 'uint16',
  wScan: 'uint16',
  dwFlags: 'uint32',
  time: 'uint32',
  dwExtraInfo: 'uintptr',
});

const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', {
  uMsg: 'uint32',
  wParamL: 'uint16',
  wParamH: 'uint16',
});

const INPUT_UNION = koffi.union('INPUT_UNION', {
  mi: MOUSEINPUT,
  ki: KEYBDINPUT,
  hi: HARDWAREINPUT,
});

const INPUT = koffi.struct('INPUT', {
  type: 'uint32',
  u: INPUT_UNION,
});

const SendInput = user32.func('uint32 __stdcall SendInput(uint32 cInputs, INPUT *pInputs, int32 cbSize)');
const GetSystemMetrics = user32.func('int32 __stdcall GetSystemMetrics(int32 nIndex)');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int32 X, int32 Y)');
const LockWorkStation = user32.func('bool __stdcall LockWorkStation()');

const INPUT_SIZE = koffi.sizeof(INPUT);

// Virtual-Key map covering full PC keyboard + media + navigation
const VK_MAP = {
  BACKSPACE: 0x08,
  TAB: 0x09,
  ENTER: 0x0d,
  RETURN: 0x0d,
  SHIFT: 0x10,
  LSHIFT: 0xa0,
  RSHIFT: 0xa1,
  CTRL: 0x11,
  CONTROL: 0x11,
  LCTRL: 0xa2,
  RCTRL: 0xa3,
  ALT: 0x12,
  MENU: 0x12,
  LALT: 0xa4,
  RALT: 0xa5,
  PAUSE: 0x13,
  CAPSLOCK: 0x14,
  ESC: 0x1b,
  ESCAPE: 0x1b,
  SPACE: 0x20,
  PGUP: 0x21,
  PAGEUP: 0x21,
  PGDN: 0x22,
  PAGEDOWN: 0x22,
  END: 0x23,
  HOME: 0x24,
  LEFT: 0x25,
  UP: 0x26,
  RIGHT: 0x27,
  DOWN: 0x28,
  PRINTSCREEN: 0x2c,
  PRTSC: 0x2c,
  INSERT: 0x2d,
  INS: 0x2d,
  DELETE: 0x2e,
  DEL: 0x2e,
  WIN: 0x5b,
  LWIN: 0x5b,
  RWIN: 0x5c,
  APPS: 0x5d,
  SLEEP: 0x5f,
  NUMPAD0: 0x60,
  NUMPAD1: 0x61,
  NUMPAD2: 0x62,
  NUMPAD3: 0x63,
  NUMPAD4: 0x64,
  NUMPAD5: 0x65,
  NUMPAD6: 0x66,
  NUMPAD7: 0x67,
  NUMPAD8: 0x68,
  NUMPAD9: 0x69,
  MULTIPLY: 0x6a,
  ADD: 0x6b,
  SUBTRACT: 0x6d,
  DECIMAL: 0x6e,
  DIVIDE: 0x6f,
  F1: 0x70,
  F2: 0x71,
  F3: 0x72,
  F4: 0x73,
  F5: 0x74,
  F6: 0x75,
  F7: 0x76,
  F8: 0x77,
  F9: 0x78,
  F10: 0x79,
  F11: 0x7a,
  F12: 0x7b,
  NUMLOCK: 0x90,
  SCROLLLOCK: 0x91,
  SEMICOLON: 0xba,
  EQUAL: 0xbb,
  COMMA: 0xbc,
  MINUS: 0xbd,
  PERIOD: 0xbe,
  SLASH: 0xbf,
  BACKQUOTE: 0xc0,
  TILDE: 0xc0,
  LBRACKET: 0xdb,
  BACKSLASH: 0xdc,
  RBRACKET: 0xdd,
  QUOTE: 0xde,
  // Media & Browser keys
  VOLUME_MUTE: 0xad,
  VOLUME_DOWN: 0xae,
  VOLUME_UP: 0xaf,
  MEDIA_NEXT: 0xb0,
  MEDIA_PREV: 0xb1,
  MEDIA_STOP: 0xb2,
  MEDIA_PLAY_PAUSE: 0xb3,
  BROWSER_BACK: 0xa6,
  BROWSER_FORWARD: 0xa7,
  BROWSER_REFRESH: 0xa8,
};

// Populate A-Z and 0-9
for (let c = 65; c <= 90; c++) {
  VK_MAP[String.fromCharCode(c)] = c;
}
for (let n = 0; n <= 9; n++) {
  VK_MAP[String(n)] = 0x30 + n;
}

const EXTENDED_VKS = new Set([
  0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
  0x2c, 0x2d, 0x2e, 0x5b, 0x5c, 0x5d, 0xa3, 0xa5,
  0x6f, 0xad, 0xae, 0xaf, 0xb0, 0xb1, 0xb2, 0xb3,
]);

function makeMouseInput(dx, dy, mouseData, dwFlags) {
  return {
    type: INPUT_MOUSE,
    u: {
      mi: {
        dx: Math.round(dx),
        dy: Math.round(dy),
        mouseData: mouseData >>> 0,
        dwFlags: dwFlags >>> 0,
        time: 0,
        dwExtraInfo: 0,
      },
    },
  };
}

function makeKeyInput(wVk, wScan, dwFlags) {
  return {
    type: INPUT_KEYBOARD,
    u: {
      ki: {
        wVk: wVk & 0xffff,
        wScan: wScan & 0xffff,
        dwFlags: dwFlags >>> 0,
        time: 0,
        dwExtraInfo: 0,
      },
    },
  };
}

function dispatchInputs(inputs) {
  if (!inputs || inputs.length === 0) return 0;
  return SendInput(inputs.length, inputs, INPUT_SIZE);
}

function resolveVk(key) {
  if (typeof key === 'number') return key;
  if (!key) return 0;
  const upper = String(key).trim().toUpperCase();
  if (VK_MAP[upper] !== undefined) return VK_MAP[upper];
  // Single printable symbol fallback
  const charMap = {
    ';': 0xba, '=': 0xbb, ',': 0xbc, '-': 0xbd, '.': 0xbe,
    '/': 0xbf, '`': 0xc0, '[': 0xdb, '\\': 0xdc, ']': 0xdd, "'": 0xde,
  };
  return charMap[key] || 0;
}

class Win32Input {
  constructor() {
    this.remainderX = 0;
    this.remainderY = 0;
  }

  getInputStructSize() {
    return INPUT_SIZE;
  }

  moveRelative(dx, dy) {
    // Accumulate fractional sub-pixel motion for silky smooth trackpad / air-mouse movement
    this.remainderX += dx;
    this.remainderY += dy;
    const ix = Math.trunc(this.remainderX);
    const iy = Math.trunc(this.remainderY);
    this.remainderX -= ix;
    this.remainderY -= iy;
    if (ix === 0 && iy === 0) return;
    dispatchInputs([makeMouseInput(ix, iy, 0, MOUSEEVENTF_MOVE)]);
  }

  moveAbsolute(normX, normY, monitorBounds) {
    const cx = Math.max(0, Math.min(1, Number(normX) || 0));
    const cy = Math.max(0, Math.min(1, Number(normY) || 0));

    if (monitorBounds) {
      const targetX = Math.round(monitorBounds.x + cx * Math.max(1, monitorBounds.width - 1));
      const targetY = Math.round(monitorBounds.y + cy * Math.max(1, monitorBounds.height - 1));
      SetCursorPos(targetX, targetY);
      return;
    }

    const vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
    const vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    const vw = GetSystemMetrics(SM_CXVIRTUALSCREEN) || 1920;
    const vh = GetSystemMetrics(SM_CYVIRTUALSCREEN) || 1080;
    const targetX = Math.round(vx + cx * Math.max(1, vw - 1));
    const targetY = Math.round(vy + cy * Math.max(1, vh - 1));
    SetCursorPos(targetX, targetY);
  }

  mouseButton(button = 'left', action = 'click') {
    const map = {
      left: { down: MOUSEEVENTF_LEFTDOWN, up: MOUSEEVENTF_LEFTUP },
      right: { down: MOUSEEVENTF_RIGHTDOWN, up: MOUSEEVENTF_RIGHTUP },
      middle: { down: MOUSEEVENTF_MIDDLEDOWN, up: MOUSEEVENTF_MIDDLEUP },
    };
    const flags = map[button] || map.left;
    if (action === 'down') {
      dispatchInputs([makeMouseInput(0, 0, 0, flags.down)]);
    } else if (action === 'up') {
      dispatchInputs([makeMouseInput(0, 0, 0, flags.up)]);
    } else if (action === 'double') {
      dispatchInputs([
        makeMouseInput(0, 0, 0, flags.down),
        makeMouseInput(0, 0, 0, flags.up),
        makeMouseInput(0, 0, 0, flags.down),
        makeMouseInput(0, 0, 0, flags.up),
      ]);
    } else {
      dispatchInputs([
        makeMouseInput(0, 0, 0, flags.down),
        makeMouseInput(0, 0, 0, flags.up),
      ]);
    }
  }

  releaseAllMouseButtons() {
    dispatchInputs([
      makeMouseInput(0, 0, 0, MOUSEEVENTF_LEFTUP),
      makeMouseInput(0, 0, 0, MOUSEEVENTF_RIGHTUP),
      makeMouseInput(0, 0, 0, MOUSEEVENTF_MIDDLEUP),
    ]);
  }

  mouseScroll(deltaX = 0, deltaY = 0) {
    const inputs = [];
    if (deltaY !== 0) {
      inputs.push(makeMouseInput(0, 0, Math.round(deltaY * 120), MOUSEEVENTF_WHEEL));
    }
    if (deltaX !== 0) {
      inputs.push(makeMouseInput(0, 0, Math.round(deltaX * 120), MOUSEEVENTF_HWHEEL));
    }
    dispatchInputs(inputs);
  }

  sendKey(key, action = 'tap') {
    const vk = resolveVk(key);
    if (!vk) return false;
    const ext = EXTENDED_VKS.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0;

    if (action === 'down') {
      dispatchInputs([makeKeyInput(vk, 0, ext)]);
    } else if (action === 'up') {
      dispatchInputs([makeKeyInput(vk, 0, ext | KEYEVENTF_KEYUP)]);
    } else {
      dispatchInputs([
        makeKeyInput(vk, 0, ext),
        makeKeyInput(vk, 0, ext | KEYEVENTF_KEYUP),
      ]);
    }
    return true;
  }

  sendKeyCombo(keys = []) {
    const vks = keys.map(resolveVk).filter(Boolean);
    if (vks.length === 0) return false;
    const inputs = [];
    for (const vk of vks) {
      const ext = EXTENDED_VKS.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
      inputs.push(makeKeyInput(vk, 0, ext));
    }
    for (let i = vks.length - 1; i >= 0; i--) {
      const vk = vks[i];
      const ext = EXTENDED_VKS.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
      inputs.push(makeKeyInput(vk, 0, ext | KEYEVENTF_KEYUP));
    }
    dispatchInputs(inputs);
    return true;
  }

  sendText(text) {
    if (!text) return;
    const inputs = [];
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 10) {
        // Newline -> Enter
        inputs.push(makeKeyInput(0x0d, 0, 0));
        inputs.push(makeKeyInput(0x0d, 0, KEYEVENTF_KEYUP));
      } else if (code === 13) {
        continue;
      } else {
        inputs.push(makeKeyInput(0, code, KEYEVENTF_UNICODE));
        inputs.push(makeKeyInput(0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
      }
    }
    // Send in chunks of 64 events to stay well within SendInput limits
    for (let i = 0; i < inputs.length; i += 64) {
      dispatchInputs(inputs.slice(i, i + 64));
    }
  }

  systemAction(action) {
    switch (action) {
      case 'lock':
        LockWorkStation();
        return true;
      case 'volume_up':
        return this.sendKey('VOLUME_UP', 'tap');
      case 'volume_down':
        return this.sendKey('VOLUME_DOWN', 'tap');
      case 'volume_mute':
        return this.sendKey('VOLUME_MUTE', 'tap');
      case 'media_play_pause':
        return this.sendKey('MEDIA_PLAY_PAUSE', 'tap');
      case 'media_next':
        return this.sendKey('MEDIA_NEXT', 'tap');
      case 'media_prev':
        return this.sendKey('MEDIA_PREV', 'tap');
      case 'task_manager':
        return this.sendKeyCombo(['CTRL', 'SHIFT', 'ESC']);
      case 'show_desktop':
        return this.sendKeyCombo(['WIN', 'D']);
      case 'alt_tab':
        return this.sendKeyCombo(['ALT', 'TAB']);
      case 'close_window':
        return this.sendKeyCombo(['ALT', 'F4']);
      case 'screenshot':
        return this.sendKeyCombo(['WIN', 'SHIFT', 'S']);
      case 'sleep':
        exec('rundll32.exe powrprof.dll,SetSuspendState 0,1,0');
        return true;
      case 'shutdown':
        exec('shutdown /s /t 5');
        return true;
      case 'restart':
        exec('shutdown /r /t 5');
        return true;
      case 'abort_shutdown':
        exec('shutdown /a');
        return true;
      default:
        return false;
    }
  }

  setBrightness(level) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(level) || 50)));
    exec(
      `powershell -NoProfile -Command "(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods).WmiSetBrightness(1, ${clamped})"`,
      () => {}
    );
  }
}

module.exports = {
  Win32Input,
  VK_MAP,
  resolveVk,
  INPUT_SIZE,
};
