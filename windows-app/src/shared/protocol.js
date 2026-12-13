/**
 * Shared OmniLink Wire Protocol
 * Binary frames use a 1-byte frame tag header for zero-copy streaming:
 *   0x01 = PC -> Phone Desktop Video Frame
 *          [tag:1][width:4BE][height:4BE][monitorIdx:1][jpegBytes...]
 *   0x02 = Phone -> PC Cast Video Frame
 *          [tag:1][width:4BE][height:4BE][rotation:1][jpegBytes...]
 *   0x03 = Bidirectional File Transfer Chunk
 *          [tag:1][transferId:4BE][chunkBytes...]
 *   0x04 = Bidirectional Audio PCM Chunk
 *          [tag:1][sampleRate:4BE][channels:2BE][pcmBytes...]
 */

const FRAME_TAGS = {
  PC_SCREEN: 0x01,
  PHONE_CAST: 0x02,
  FILE_CHUNK: 0x03,
  AUDIO_PCM: 0x04,
  GAMEPAD_STATE: 0x05,
};

const GAMEPAD_SKIN_NAMES = ['xbox', 'psp', 'racing'];
const GAMEPAD_BUTTON_BITS = [
  'A',
  'B',
  'X',
  'Y',
  'LB',
  'RB',
  'BACK',
  'START',
  'GUIDE',
  'L3',
  'R3',
  'DPAD_UP',
  'DPAD_DOWN',
  'DPAD_LEFT',
  'DPAD_RIGHT',
];

const DEFAULT_WS_PORT = 9876;
const DEFAULT_DISCOVERY_PORT = 9877;

function encodeVideoFrame(tag, width, height, metaByte, imageBuffer) {
  const header = Buffer.allocUnsafe(10);
  header.writeUInt8(tag, 0);
  header.writeUInt32BE(width >>> 0, 1);
  header.writeUInt32BE(height >>> 0, 5);
  header.writeUInt8(metaByte & 0xff, 9);
  return Buffer.concat([header, imageBuffer]);
}

function decodeVideoFrame(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 10) {
    return null;
  }
  const tag = buffer.readUInt8(0);
  const width = buffer.readUInt32BE(1);
  const height = buffer.readUInt32BE(5);
  const metaByte = buffer.readUInt8(9);
  const payload = buffer.subarray(10);
  return { tag, width, height, metaByte, payload };
}

function encodeFileChunk(transferId, chunkBuffer) {
  const header = Buffer.allocUnsafe(5);
  header.writeUInt8(FRAME_TAGS.FILE_CHUNK, 0);
  header.writeUInt32BE(transferId >>> 0, 1);
  return Buffer.concat([header, chunkBuffer]);
}

function decodeFileChunk(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5) {
    return null;
  }
  const tag = buffer.readUInt8(0);
  if (tag !== FRAME_TAGS.FILE_CHUNK) return null;
  const transferId = buffer.readUInt32BE(1);
  const payload = buffer.subarray(5);
  return { tag, transferId, payload };
}

function encodeAudioFrame(sampleRate, channels, pcmBuffer) {
  const header = Buffer.allocUnsafe(7);
  header.writeUInt8(FRAME_TAGS.AUDIO_PCM, 0);
  header.writeUInt32BE(sampleRate >>> 0, 1);
  header.writeUInt16BE(channels & 0xffff, 5);
  return Buffer.concat([header, pcmBuffer]);
}

function decodeAudioFrame(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 7) return null;
  const tag = buffer.readUInt8(0);
  if (tag !== FRAME_TAGS.AUDIO_PCM) return null;
  const sampleRate = buffer.readUInt32BE(1);
  const channels = buffer.readUInt16BE(5);
  const payload = buffer.subarray(7);
  return { tag, sampleRate, channels, payload };
}

function encodeGamepadFrame(state) {
  const buf = Buffer.allocUnsafe(12);
  buf.writeUInt8(FRAME_TAGS.GAMEPAD_STATE, 0);
  const skinIdx = Math.max(0, GAMEPAD_SKIN_NAMES.indexOf(state.skin || 'xbox'));
  buf.writeUInt8(skinIdx, 1);

  let mask = 0;
  const btns = state.buttons || {};
  const aliases = {
    CROSS: 'A',
    CIRCLE: 'B',
    SQUARE: 'X',
    TRIANGLE: 'Y',
    L: 'LB',
    R: 'RB',
    SELECT: 'BACK',
    HOME: 'GUIDE',
  };
  for (const [k, v] of Object.entries(btns)) {
    if (!v) continue;
    const norm = aliases[k] || k;
    const bit = GAMEPAD_BUTTON_BITS.indexOf(norm);
    if (bit >= 0) mask |= 1 << bit;
  }
  buf.writeUInt32BE(mask >>> 0, 2);
  buf.writeInt8(Math.max(-127, Math.min(127, Math.round((state.lx || 0) * 127))), 6);
  buf.writeInt8(Math.max(-127, Math.min(127, Math.round((state.ly || 0) * 127))), 7);
  buf.writeInt8(Math.max(-127, Math.min(127, Math.round((state.rx || 0) * 127))), 8);
  buf.writeInt8(Math.max(-127, Math.min(127, Math.round((state.ry || 0) * 127))), 9);
  buf.writeUInt8(Math.max(0, Math.min(255, Math.round((state.lt || 0) * 255))), 10);
  buf.writeUInt8(Math.max(0, Math.min(255, Math.round((state.rt || 0) * 255))), 11);
  return buf;
}

function decodeGamepadFrame(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer.readUInt8(0) !== FRAME_TAGS.GAMEPAD_STATE) return null;
  const skinIdx = buffer.readUInt8(1);
  const mask = buffer.readUInt32BE(2);
  const buttons = {};
  for (let bit = 0; bit < GAMEPAD_BUTTON_BITS.length; bit++) {
    buttons[GAMEPAD_BUTTON_BITS[bit]] = Boolean(mask & (1 << bit));
  }
  // Also populate PSP aliases for keyboard profiles like PPSSPP
  buttons.CROSS = buttons.A;
  buttons.CIRCLE = buttons.B;
  buttons.SQUARE = buttons.X;
  buttons.TRIANGLE = buttons.Y;
  buttons.L = buttons.LB;
  buttons.R = buttons.RB;
  buttons.SELECT = buttons.BACK;
  buttons.HOME = buttons.GUIDE;

  return {
    skin: GAMEPAD_SKIN_NAMES[skinIdx] || 'xbox',
    lx: buffer.readInt8(6) / 127,
    ly: buffer.readInt8(7) / 127,
    rx: buffer.readInt8(8) / 127,
    ry: buffer.readInt8(9) / 127,
    lt: buffer.readUInt8(10) / 255,
    rt: buffer.readUInt8(11) / 255,
    buttons,
  };
}

module.exports = {
  FRAME_TAGS,
  DEFAULT_WS_PORT,
  DEFAULT_DISCOVERY_PORT,
  encodeVideoFrame,
  decodeVideoFrame,
  encodeFileChunk,
  decodeFileChunk,
  encodeAudioFrame,
  decodeAudioFrame,
  encodeGamepadFrame,
  decodeGamepadFrame,
};
