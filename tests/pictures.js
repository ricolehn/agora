// Files for the tests: a real PNG of any size, and the smallest files that are what they say - a JPEG, WebP, GIF or
// HEIC header with the size of the picture, a one-page PDF. The server reads headers only, it never draws a picture.
const zlib = require('zlib');

/** A PNG picture of [width] x [height] pixels in one colour ([rgb]). */
function pngImage(width = 64, height = 64, [r, g, b] = [217, 119, 6]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // 8 bits per channel, RGB
  header[8] = 8;
  header[9] = 2;
  // Each row: the filter type (none), then the pixels
  const line = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => line)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

/** A segment of a JPEG: its [marker], its length, its [data]. */
function segment(marker, data) {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}

/**
 * A JPEG that says it is [width] x [height] pixels, as a phone writes it: a preview picture (with a size of its own)
 * in front of the real one. [bytes]: filled up to that size.
 */
function jpegFile(width = 1200, height = 1600, bytes = 0) {
  const frame = (w, h) => {
    const data = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
    data.writeUInt16BE(h, 1);
    data.writeUInt16BE(w, 3);
    return segment(0xc0, data);
  };
  const preview = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from([0xff, 0xd8]), frame(160, 120), Buffer.from([0xff, 0xd9])]);
  const start = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe1, preview),
    // A table of the picture's coding between the preview and the frame (its marker looks like a frame's)
    segment(0xc4, Buffer.alloc(20)),
    frame(width, height),
    segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0]))
  ]);
  const end = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([start, Buffer.alloc(Math.max(0, bytes - start.length - end.length), 0x55), end]);
}

/** A WebP that says it is [width] x [height] pixels, in one of its three forms ('VP8 ', 'VP8L', 'VP8X'). */
function webpFile(width = 800, height = 600, form = 'VP8X') {
  const data = Buffer.alloc(18);
  if (form === 'VP8X') {
    data.writeUIntLE(width - 1, 4, 3);
    data.writeUIntLE(height - 1, 7, 3);
  } else if (form === 'VP8L') {
    data[0] = 0x2f;
    data.writeUInt32LE(((height - 1) << 14) | (width - 1), 1);
  } else {
    data.set([0, 0, 0, 0x9d, 0x01, 0x2a]);
    data.writeUInt16LE(width, 6);
    data.writeUInt16LE(height, 8);
  }
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  const body = Buffer.concat([Buffer.from('WEBP'), Buffer.from(form), size, data]);
  const total = Buffer.alloc(4);
  total.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from('RIFF'), total, body]);
}

/** A GIF that says it is [width] x [height] pixels. */
function gifFile(width = 320, height = 240) {
  const size = Buffer.alloc(4);
  size.writeUInt16LE(width, 0);
  size.writeUInt16LE(height, 2);
  return Buffer.concat([Buffer.from('GIF89a'), size, Buffer.from([0, 0, 0, 0x3b])]);
}

/** The beginning of an iPhone photo ([brand] 'heic') or another picture of that family. */
const heicFile = (brand = 'heic') => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`), Buffer.alloc(4), Buffer.from('mif1heic'), Buffer.alloc(64)]);

/** A PDF of one page that says [text]; [bytes]: filled up to that size. */
function pdfFile(text = 'Rechnung', bytes = 0) {
  const stream = `BT /F1 24 Tf 40 100 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  if (bytes > body.length + 400) body += `%${'x'.repeat(bytes - body.length - 400)}\n`;
  const table = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

module.exports = { pngImage, jpegFile, webpFile, gifFile, heicFile, pdfFile };
