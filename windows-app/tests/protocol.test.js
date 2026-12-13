const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  FRAME_TAGS,
  encodeVideoFrame,
  decodeVideoFrame,
  encodeFileChunk,
  decodeFileChunk,
  encodeAudioFrame,
  decodeAudioFrame,
  encodeGamepadFrame,
  decodeGamepadFrame,
} = require('../src/shared/protocol');
const { INPUT_SIZE, resolveVk } = require('../src/main/win32Input');
const { GamepadManager } = require('../src/main/gamepadManager');
const { FileTransferManager } = require('../src/main/fileTransfer');
const { DiscoveryBeacon } = require('../src/main/discovery');
const { findAdbExecutable } = require('../src/main/adbManager');
const { AppLauncher } = require('../src/main/appLauncher');

// 1. Video frame roundtrip (PC Screen + Phone Cast)
const sampleJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const encodedPc = encodeVideoFrame(FRAME_TAGS.PC_SCREEN, 1280, 720, 1, sampleJpeg);
const decodedPc = decodeVideoFrame(encodedPc);
assert.strictEqual(decodedPc.tag, FRAME_TAGS.PC_SCREEN);
assert.strictEqual(decodedPc.width, 1280);
assert.strictEqual(decodedPc.height, 720);
assert.strictEqual(decodedPc.metaByte, 1);
assert.deepStrictEqual(decodedPc.payload, sampleJpeg);

const encodedCast = encodeVideoFrame(FRAME_TAGS.PHONE_CAST, 720, 1280, 0, sampleJpeg);
const decodedCast = decodeVideoFrame(encodedCast);
assert.strictEqual(decodedCast.tag, FRAME_TAGS.PHONE_CAST);
assert.strictEqual(decodedCast.width, 720);
assert.strictEqual(decodedCast.height, 1280);

// 2. File chunk roundtrip
const chunkData = Buffer.from('Hello OmniLink File Transfer!');
const encodedChunk = encodeFileChunk(42, chunkData);
const decodedChunk = decodeFileChunk(encodedChunk);
assert.strictEqual(decodedChunk.transferId, 42);
assert.deepStrictEqual(decodedChunk.payload, chunkData);

// 2b. Audio PCM frame roundtrip
const samplePcm = Buffer.from([1, 2, 3, 4, 5, 6]);
const encodedAudio = encodeAudioFrame(44100, 1, samplePcm);
const decodedAudio = decodeAudioFrame(encodedAudio);
assert.strictEqual(decodedAudio.tag, FRAME_TAGS.AUDIO_PCM);
assert.strictEqual(decodedAudio.sampleRate, 44100);
assert.strictEqual(decodedAudio.channels, 1);
assert.deepStrictEqual(decodedAudio.payload, samplePcm);

// 2c. AppLauncher add/remove persistence
const appTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omnilink-apps-'));
const launcher = new AppLauncher(appTmp);
assert.ok(launcher.getApps().length >= 10, 'Default app dock should be populated');
const added = launcher.addApp({ name: 'TestApp', icon: '⚡', command: 'notepad.exe' });
assert.ok(added && launcher.getApps().some((a) => a.id === added.id));
launcher.removeApp(added.id);
assert.ok(!launcher.getApps().some((a) => a.id === added.id));
fs.rmSync(appTmp, { recursive: true, force: true });

// 2d. Binary 12-byte Gamepad frame roundtrip
const gpBin = encodeGamepadFrame({
  skin: 'psp',
  lx: -0.75,
  ly: 0.5,
  rx: 0.25,
  ry: -1,
  lt: 0.5,
  rt: 1.0,
  buttons: { CROSS: true, L: true, DPAD_UP: true, START: true },
});
assert.strictEqual(gpBin.length, 12);
const gpDecoded = decodeGamepadFrame(gpBin);
assert.strictEqual(gpDecoded.skin, 'psp');
assert.strictEqual(gpDecoded.buttons.CROSS, true);
assert.strictEqual(gpDecoded.buttons.L, true);
assert.strictEqual(gpDecoded.buttons.DPAD_UP, true);
assert.strictEqual(gpDecoded.buttons.START, true);
assert.ok(Math.abs(gpDecoded.lx - (-0.75)) < 0.02);

// 3. Win32 x64 INPUT struct size & VK codes
assert.strictEqual(INPUT_SIZE, 40, 'Win32 x64 INPUT struct must be 40 bytes');
assert.strictEqual(resolveVk('CTRL'), 0x11);
assert.strictEqual(resolveVk('F12'), 0x7b);
assert.strictEqual(resolveVk('A'), 65);
assert.strictEqual(resolveVk('VOLUME_UP'), 0xaf);

// 4. GamepadManager keyboard mapping state diffing (mock win32Input)
const keyEvents = [];
const mouseEvents = [];
const mockInput = {
  sendKey: (k, act) => keyEvents.push([k, act]),
  mouseButton: (b, act) => mouseEvents.push([b, act]),
  moveRelative: () => {},
};
const tmpUserDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnilink-test-'));
const gp = new GamepadManager(mockInput, tmpUserDir);
gp.setMode('keyboard');
gp.setProfile('ppsspp');
gp.handlePacket({
  skin: 'psp',
  lx: -0.9,
  ly: 0,
  rx: 0,
  ry: 0,
  lt: 0,
  rt: 0,
  buttons: { CROSS: true, L: true },
});
assert.ok(keyEvents.some(([k, a]) => k === 'Z' && a === 'down'), 'CROSS should map to Z down in PPSSPP');
assert.ok(keyEvents.some(([k, a]) => k === 'Q' && a === 'down'), 'L should map to Q down in PPSSPP');
assert.ok(keyEvents.some(([k, a]) => k === 'J' && a === 'down'), 'Left stick -X should map to J down in PPSSPP');
gp.releaseAllInputs();
assert.ok(keyEvents.some(([k, a]) => k === 'Z' && a === 'up'), 'releaseAllInputs should release Z');
gp.destroy();

// 5. FileTransferManager incoming file write
const ft = new FileTransferManager();
ft.setReceiveDir(tmpUserDir);
ft.startIncoming({ transferId: 99, name: 'hello.txt', size: 11 });
ft.handleChunk(99, Buffer.from('Hello '));
ft.handleChunk(99, Buffer.from('World'));
const savedPath = ft.finishIncoming(99);
// Wait briefly for WriteStream flush
setTimeout(() => {
  assert.strictEqual(fs.readFileSync(savedPath, 'utf8'), 'Hello World');
  fs.rmSync(tmpUserDir, { recursive: true, force: true });

  // 6. Discovery payload & ADB executable check
  const beacon = new DiscoveryBeacon();
  const payload = JSON.parse(beacon.buildPayload().toString());
  assert.strictEqual(payload.service, 'OmniLinkPC');
  assert.strictEqual(payload.wsPort, 9876);
  assert.ok(findAdbExecutable(), 'ADB path resolver returned empty');

  console.log('All OmniLink PC protocol, gamepad, file transfer, discovery & Win32 tests passed!');
}, 100);
