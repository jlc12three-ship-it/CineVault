const { createHash } = require('node:crypto');
const { open } = require('node:fs/promises');

const SAMPLE_BYTES = 64 * 1024;
const SAMPLE_COUNT = 5;
const fingerprintPattern = /^media-v1:[a-f0-9]{64}$/;

function fingerprintStamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

async function mediaFingerprint(file, original) {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || fingerprintStamp(stat) !== fingerprintStamp(original)) return;
    const hash = createHash('sha256').update(String(stat.size) + '\0');
    if (stat.size <= SAMPLE_COUNT * SAMPLE_BYTES) {
      const buffer = Buffer.allocUnsafe(stat.size);
      if (!await readSample(handle, buffer, 0)) return;
      hash.update(buffer);
    } else {
      const buffer = Buffer.allocUnsafe(SAMPLE_BYTES);
      for (let sample = 0; sample < SAMPLE_COUNT; sample++) {
        const position = Math.floor((stat.size - SAMPLE_BYTES) / (SAMPLE_COUNT - 1) * sample);
        if (!await readSample(handle, buffer, position)) return;
        hash.update(buffer);
      }
    }
    if (fingerprintStamp(await handle.stat()) !== fingerprintStamp(stat)) return;
    return 'media-v1:' + hash.digest('hex');
  } finally {
    await handle.close();
  }
}

async function readSample(file, buffer, position) {
  for (let offset = 0; offset < buffer.length;) {
    const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, position + offset);
    if (!bytesRead) return false;
    offset += bytesRead;
  }
  return true;
}

module.exports = { fingerprintPattern, fingerprintStamp, mediaFingerprint };
