const fs = require('fs');
const path = require('path');
const os = require('os');
const { encodeFileChunk } = require('../shared/protocol');

class FileTransferManager {
  constructor(onEvent = () => {}) {
    this.onEvent = onEvent;
    this.receiveDir = path.join(os.homedir(), 'Documents', 'OmniLink Received');
    fs.mkdirSync(this.receiveDir, { recursive: true });
    this.incoming = new Map(); // transferId -> { stream, name, size, received, filePath }
    this.nextTransferId = 1;
  }

  getReceiveDir() {
    return this.receiveDir;
  }

  setReceiveDir(dir) {
    if (dir && fs.existsSync(dir)) {
      this.receiveDir = dir;
    }
  }

  startIncoming(meta) {
    const safeName = path.basename(meta.name || `file_${Date.now()}`).replace(/[<>:"/\\|?*]/g, '_');
    let targetPath = path.join(this.receiveDir, safeName);
    if (fs.existsSync(targetPath)) {
      const ext = path.extname(safeName);
      const base = path.basename(safeName, ext);
      targetPath = path.join(this.receiveDir, `${base}_${Date.now()}${ext}`);
    }

    const stream = fs.createWriteStream(targetPath);
    const id = Number(meta.transferId);
    this.incoming.set(id, {
      transferId: id,
      name: path.basename(targetPath),
      size: Number(meta.size || 0),
      received: 0,
      filePath: targetPath,
      stream,
    });
    this.onEvent({ type: 'incoming_start', transferId: id, name: path.basename(targetPath), size: Number(meta.size || 0) });
  }

  handleChunk(transferId, chunkBuffer) {
    const entry = this.incoming.get(transferId);
    if (!entry) return;
    entry.stream.write(chunkBuffer);
    entry.received += chunkBuffer.length;
    this.onEvent({
      type: 'progress',
      direction: 'receive',
      transferId,
      name: entry.name,
      transferred: entry.received,
      total: entry.size,
    });
  }

  finishIncoming(transferId) {
    const entry = this.incoming.get(transferId);
    if (!entry) return null;
    entry.stream.end();
    this.incoming.delete(transferId);
    this.onEvent({
      type: 'complete',
      direction: 'receive',
      transferId,
      name: entry.name,
      filePath: entry.filePath,
      size: entry.received,
    });
    return entry.filePath;
  }

  async sendFileToClient(ws, filePath) {
    if (!ws || ws.readyState !== 1) throw new Error('No phone connected');
    const stat = fs.statSync(filePath);
    const transferId = this.nextTransferId++;
    const fileName = path.basename(filePath);

    ws.send(
      JSON.stringify({
        type: 'file_start',
        transferId,
        name: fileName,
        size: stat.size,
      })
    );

    const CHUNK_SIZE = 64 * 1024;
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(CHUNK_SIZE);
    let sent = 0;

    try {
      while (sent < stat.size) {
        const bytesRead = fs.readSync(fd, buf, 0, CHUNK_SIZE, sent);
        if (bytesRead <= 0) break;
        const packet = encodeFileChunk(transferId, buf.subarray(0, bytesRead));
        ws.send(packet);
        sent += bytesRead;

        // Backpressure guard so large files don't saturate memory or block input packets
        while (ws.bufferedAmount > 2 * 1024 * 1024 && ws.readyState === 1) {
          await new Promise((r) => setTimeout(r, 15));
        }

        this.onEvent({
          type: 'progress',
          direction: 'send',
          transferId,
          name: fileName,
          transferred: sent,
          total: stat.size,
        });
      }
    } finally {
      fs.closeSync(fd);
    }

    ws.send(JSON.stringify({ type: 'file_end', transferId }));
    this.onEvent({
      type: 'complete',
      direction: 'send',
      transferId,
      name: fileName,
      filePath,
      size: sent,
    });
    return { transferId, name: fileName, size: sent };
  }
}

module.exports = { FileTransferManager };
