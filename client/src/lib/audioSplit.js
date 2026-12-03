// A long recording goes up and is transcribed in pieces (a request of its own for each), so an hour
// doesn't have to fit in one. Only formats that can be cut without decoding are split here: mp3
// (cut at any byte, the decoder finds the next frame) and plain PCM wav (each piece gets its own
// header). Anything else (m4a, webm, ogg) stays one file.
export const PIECE_BYTES = 8 * 1024 * 1024;
export const MAX_SINGLE = 24 * 1024 * 1024; // what the transcription service takes in one file

const isMp3 = (f) => /mpeg|mp3/i.test(f.type) || /\.mp3$/i.test(f.name);
const isWav = (f) => /wav/i.test(f.type) || /\.wav$/i.test(f.name);

async function splitWav(file) {
  const head = new DataView(await file.slice(0, 4096).arrayBuffer());
  const tag = (o) => String.fromCharCode(head.getUint8(o), head.getUint8(o + 1), head.getUint8(o + 2), head.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let fmt = null;
  let dataStart = 0;
  for (let o = 12; o + 8 <= head.byteLength; ) {
    const size = head.getUint32(o + 4, true);
    if (tag(o) === 'fmt ') fmt = { format: head.getUint16(o + 8, true), channels: head.getUint16(o + 10, true), rate: head.getUint32(o + 12, true), bits: head.getUint16(o + 22, true), raw: o + 8 };
    if (tag(o) === 'data') {
      dataStart = o + 8;
      break;
    }
    o += 8 + size + (size % 2);
  }
  if (!fmt || fmt.format !== 1 || !dataStart) return null; // PCM only
  const frame = fmt.channels * (fmt.bits / 8);
  const per = Math.floor(PIECE_BYTES / frame) * frame;
  const pieces = [];
  for (let off = dataStart; off < file.size; off += per) {
    const body = file.slice(off, Math.min(off + per, file.size));
    const h = new DataView(new ArrayBuffer(44));
    const w = (o, s) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); h.setUint32(4, 36 + body.size, true); w(8, 'WAVE'); w(12, 'fmt ');
    h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, fmt.channels, true);
    h.setUint32(24, fmt.rate, true); h.setUint32(28, fmt.rate * frame, true); h.setUint16(32, frame, true); h.setUint16(34, fmt.bits, true);
    w(36, 'data'); h.setUint32(40, body.size, true);
    pieces.push(new Blob([h, body], { type: 'audio/wav' }));
  }
  return pieces;
}

// The pieces of the file, in order ([file] when it isn't split).
export async function splitAudioFile(file) {
  if (file.size <= PIECE_BYTES * 1.5) return [file];
  if (isMp3(file)) {
    const out = [];
    for (let off = 0; off < file.size; off += PIECE_BYTES) out.push(file.slice(off, off + PIECE_BYTES, 'audio/mpeg'));
    return out;
  }
  if (isWav(file)) return (await splitWav(file).catch(() => null)) || [file];
  return [file];
}
