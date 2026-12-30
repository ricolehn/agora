// The files the AI assistant reads (DRAGON BONE CATACOMBS): pictures and PDFs people attach to a question, and the
// receipts of the books it opens (aiTools.js). What a file is comes from its content, never from its name or from what
// an app says about it. The server changes no picture: the apps send every photo as a JPEG of a sensible size, and
// what a service cannot take (an iPhone's HEIC, a picture that is too large) is said instead of sent.
const fs = require('fs');

const MB = 1024 * 1024;

// How much one question may hold. As text (base64) a file is a third larger: a picture stays under the 10 MB Anthropic
// takes per picture, all files of a request together under the 32 MB it takes per request - the narrowest of the services.
const AI_FILES = Object.freeze({
  perQuestion: 5,
  imageBytes: 7 * MB,
  pdfBytes: 20 * MB,
  imageSide: 8000,
  // All files of one request: those of the question, of earlier questions and of the lookups
  requestBytes: 20 * MB,
  requestImages: 20,
  // The files of earlier questions that go along again, the newest ones (a service remembers nothing between two
  // questions) - half of the room at most: the lookups need theirs
  earlier: 10,
  earlierBytes: 10 * MB
});

/** What every service takes, and so what people may attach (the apps turn other pictures into JPEG). */
const ATTACHED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const EXTENSIONS = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/heic': '.heic', 'image/heif': '.heif', 'application/pdf': '.pdf' };
const PDF = 'application/pdf';

/** The kind of a file as the services take or refuse it: 'pdf' or 'images'. */
const fileKind = (type) => (type === PDF ? 'pdf' : 'images');

// --- What a file is ---------------------------------------------------------------------------------------------------

const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
const HEIF_BRANDS = new Set(['mif1', 'msf1', 'heif']);
// Some programs write a few bytes before the header of a PDF
const PDF_HEADER_WITHIN = 1024;

const ascii = (buffer, start, end) => buffer.toString('latin1', start, end);

/** The size of a JPEG: its frame header, behind the previews and tables in front of it. */
function jpegSize(buffer) {
  let at = 2;
  while (at + 9 <= buffer.length) {
    if (buffer[at] !== 0xff) return null;
    const marker = buffer[at + 1];
    if (marker === 0xff) at += 1;
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: buffer.readUInt16BE(at + 7), height: buffer.readUInt16BE(at + 5) };
    // The picture itself (or its end) before any frame
    else if (marker === 0xda || marker === 0xd9) return null;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) at += 2;
    else at += 2 + buffer.readUInt16BE(at + 2);
  }
  return null;
}

function webpSize(buffer) {
  if (buffer.length < 30) return null;
  const form = ascii(buffer, 12, 16);
  if (form === 'VP8X') return { width: buffer.readUIntLE(24, 3) + 1, height: buffer.readUIntLE(27, 3) + 1 };
  if (form === 'VP8L') {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (form === 'VP8 ') return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  return null;
}

/** The kind of a HEIF picture by the brands in its first box (null: another file of that family, a film or AVIF). */
function heifType(buffer) {
  const brand = ascii(buffer, 8, 12);
  if (HEIC_BRANDS.has(brand)) return 'image/heic';
  const others = ascii(buffer, 16, Math.min(buffer.readUInt32BE(0), 256));
  return HEIF_BRANDS.has(brand) && !others.includes('avif') ? 'image/heif' : null;
}

/**
 * What the file [buffer] is: { type, width, height } (without a size: a PDF, and a HEIC, whose header is no simple one) -
 * or null for anything that is no picture or PDF, and for a picture whose header is cut off.
 */
function inspectFile(buffer) {
  const picture = (type, size) => (size && size.width > 0 && size.height > 0 ? { type, ...size } : null);
  const unsized = (type) => (type ? { type, width: null, height: null } : null);
  if (buffer.length < 10) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return picture('image/jpeg', jpegSize(buffer));
  if (buffer.subarray(0, 8).equals(PNG_START)) {
    return picture('image/png', buffer.length >= 24 && ascii(buffer, 12, 16) === 'IHDR' ? { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) } : null);
  }
  if (ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 12) === 'WEBP') return picture('image/webp', webpSize(buffer));
  if (/^GIF8[79]a$/.test(ascii(buffer, 0, 6))) return picture('image/gif', { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) });
  if (buffer.length >= 16 && ascii(buffer, 4, 8) === 'ftyp') return unsized(heifType(buffer));
  return unsized(buffer.subarray(0, PDF_HEADER_WITHIN).includes('%PDF-') ? PDF : null);
}

/**
 * Why a service that takes [types] cannot take a file ({ type, width, height, size in bytes }): 'kind', 'size' (too many
 * bytes) or 'sides' (too many pixels) - or null when it can.
 */
function fileProblem({ type, width, height, size }, types) {
  if (!types.has(type)) return 'kind';
  if (size > (type === PDF ? AI_FILES.pdfBytes : AI_FILES.imageBytes)) return 'size';
  return Math.max(width || 0, height || 0) > AI_FILES.imageSide ? 'sides' : null;
}

/**
 * The file at [path] for a service that takes [types]: { type, size, data (base64) } - or { problem }: 'missing' or one of
 * fileProblem. A file no service could take is not even read.
 */
async function readFileFor(path, types) {
  const stat = await fs.promises.stat(path).catch(() => null);
  if (!stat?.isFile()) return { problem: 'missing' };
  if (stat.size > AI_FILES.pdfBytes) return { problem: 'size' };
  const buffer = await fs.promises.readFile(path);
  const info = inspectFile(buffer);
  const problem = info ? fileProblem({ ...info, size: buffer.length }, types) : 'kind';
  return problem ? { problem, type: info?.type || null } : { type: info.type, size: buffer.length, data: buffer.toString('base64') };
}

/**
 * The room for the files of one question, in all its requests together: [types] are what its service reads, [lookups]
 * how many receipts its lookups may open. take(file) keeps the place of a file ({ type, size }) - false: it does not
 * fit any more. opened: the receipts the lookups have opened (none goes along twice).
 */
function roomForFiles(types, lookups = 0) {
  let bytes = AI_FILES.requestBytes;
  let images = AI_FILES.requestImages;
  return {
    types,
    lookups,
    opened: new Set(),
    take({ type, size }) {
      if (size > bytes || (type !== PDF && images < 1)) return false;
      bytes -= size;
      if (type !== PDF) images -= 1;
      return true;
    }
  };
}

const NAME_LENGTH = 100;

/** The name of an attached file as people and the model read it: one short line, without folders. */
function aiFileName(name, type) {
  const extension = EXTENSIONS[type] || '';
  const last = String(name ?? '').split(/[\\/]/).pop();
  // eslint-disable-next-line no-control-regex
  const clean = last.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').toWellFormed().trim();
  if (!clean || clean.startsWith('.')) return `${type === PDF ? 'document' : 'picture'}${extension}`;
  if (clean.length <= NAME_LENGTH) return clean;
  const ending = /\.[A-Za-z0-9]{1,5}$/.exec(clean)?.[0] || '';
  return `${Array.from(clean).slice(0, NAME_LENGTH - ending.length - 1).join('')}…${ending}`;
}

module.exports = { AI_FILES, ATTACHED_TYPES, EXTENSIONS, PDF, fileKind, inspectFile, fileProblem, readFileFor, roomForFiles, aiFileName };
