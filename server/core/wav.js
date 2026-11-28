export function wavDuration(buffer) {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  if (buffer.readUInt32LE(4) + 8 !== buffer.length) return null;
  let format;
  let dataSize;

  for (let offset = 12; offset + 8 <= buffer.length;) {
    const name = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > buffer.length) return null;
    if (name === 'fmt ') {
      if (format || size < 16) return null;
      const kind = buffer.readUInt16LE(start);
      const channels = buffer.readUInt16LE(start + 2);
      const rate = buffer.readUInt32LE(start + 4);
      const byteRate = buffer.readUInt32LE(start + 8);
      const alignment = buffer.readUInt16LE(start + 12);
      const bits = buffer.readUInt16LE(start + 14);
      if (kind !== 1 || ![1, 2].includes(channels) || ![8, 16, 24, 32].includes(bits) || rate < 8000 || rate > 96000) return null;
      if (alignment !== channels * bits / 8 || byteRate !== alignment * rate) return null;
      format = { alignment, byteRate };
    }
    if (name === 'data') {
      if (!format || dataSize !== undefined) return null;
      dataSize = size;
    }
  }

  if (!format || !dataSize || dataSize % format.alignment) return null;
  return dataSize / format.byteRate;
}
