// What the connections to the AI services share (backend/aiProviders): sending a turn, reading server-sent events, the
// output of one turn, and telling a refused part of a request apart from other errors.

// A request that is too long, a missing key or a rate limit is no refusal of a part of the request
const TOO_LONG = /context[ _-]?length|maximum context|too many tokens|too long|reduce the length|token limit/i;
const NOT_A_REFUSAL = new Set([401, 402, 403, 429]);
// A service without tool calls names them when it refuses the request
const TOOLS_REFUSED = /\btools?\b|tool[ _-]?(choice|call|use|support)|function[ _-]?call|function[ _-]?declaration/i;

/** Can [failed] ({ status, text }) be a refusal of a part of the request at all. */
const mayBeRefusal = (failed) => !NOT_A_REFUSAL.has(failed.status) && !TOO_LONG.test(failed.text || '');

// --- Files (DRAGON BONE CATACOMBS): pictures and PDFs with a question or with the results of a lookup ----------------
// A file: { label, name, type, data (base64) }. The conversation keeps them as they are; every turn gives them the form
// of its service - or only names them, once the service refused that kind ('images' or 'pdf' in what is left out) or
// could not read this one (file.unread, set by the chat).

const { fileKind } = require('../aiFiles');

const KIND_NAMES = { images: 'pictures', pdf: 'PDF files' };

/**
 * The files of one turn for a service that writes a line as [form].text(text) and a file as [form].file(file): of(files)
 * gives each file behind a line that names it (one picture after another is hard to tell apart otherwise),
 * with(files, text) the files of a question and then its words (pictures are read best before what is asked about
 * them; without files the text as it is), and [sent] tells afterwards which kinds went along.
 */
function fileBlocks(leaveOut, form) {
  const sent = { images: false, pdf: false };
  const shown = (file) => !file.unread && !leaveOut.has(fileKind(file.type));
  const block = (file) => {
    sent[fileKind(file.type)] = true;
    return form.file(file);
  };
  const missing = (file) => form.text(`${file.label} (not shown: ${file.unread ? 'the AI service could not read it' : `this AI model does not read ${KIND_NAMES[fileKind(file.type)]}`})`);
  const of = (files) => files.flatMap((file) => (shown(file) ? [form.text(file.label), block(file)] : [missing(file)]));
  return { sent, shown, block, missing, of, with: (files, text) => (files?.length ? [...of(files), ...(text ? [form.text(text)] : [])] : text) };
}

/** A file as the services take it in one text ("data:image/jpeg;base64,..."). */
const dataUrl = (file) => `data:${file.type};base64,${file.data}`;

// What a service says about files: the kind it names, whether its model reads none at all (as opposed to a file it could
// not read, or one that was too large), and the part of the request it points at
const PICTURE_WORDS = /image|picture|vision|multi-?modal|mmproj/i;
const PDF_WORDS = /\bpdf|document|\bfiles?\b/i;
const TEXT_ONLY = /must be a (valid )?string|expected (a )?string/i;
const NOT_READ_AT_ALL = /(does not|doesn't|do not|don't|cannot|can't) (currently )?(support|accept|read|process|handle)|(is|are) not (currently )?(supported|enabled|allowed|available|a multi-?modal)|only supported by|supported values are|unknown variant|no endpoints found|at most 0 |mmproj/i;
const NAMED_PART = /(?:invalid value|unknown variant|content type)\W{1,6}(?:input_)?(image|file|document)/i;
const TOO_LARGE = 413;

/**
 * Which files a refused turn ([failed] with what was [sent]) has to go without: { part: 'images', 'pdf' or 'files' (both:
 * they were too large together), remember } - remember: the model reads no such file at all; otherwise it is about the
 * files that went along. null when the turn was not refused for its files. [lookedUp]: results of lookups went along
 * (a service that wants those as text says nothing about the pictures of a question).
 */
function refusedFiles({ sent, status, text = '' }, { lookedUp = false } = {}) {
  if (!sent.images && !sent.pdf) return null;
  if (status === TOO_LARGE) return { part: 'files', remember: false };
  const named = NAMED_PART.exec(text)?.[1]?.toLowerCase();
  const isPdf = sent.pdf && (named ? named !== 'image' : PDF_WORDS.test(text) && !(sent.images && PICTURE_WORDS.test(text)));
  const isPicture = sent.images && !isPdf && (Boolean(named) || PICTURE_WORDS.test(text));
  const textOnly = TEXT_ONLY.test(text);
  if (!isPdf && !isPicture && !textOnly) return null;
  return { part: isPdf || !sent.images ? 'pdf' : 'images', remember: (textOnly && !lookedUp) || NOT_READ_AT_ALL.test(text) };
}

/**
 * What one turn sends on to the person: thoughts ({ reasoning }), text ({ content }) and errors. The text of a later
 * round starts on a line of its own ([last]: the text sent last, per kind, across the rounds of a question).
 */
function roundOutput(send, last, laterRound) {
  const started = { content: false, reasoning: false };
  const emit = (kind) => (text) => {
    if (typeof text !== 'string' || !text) return;
    if (laterRound && !started[kind] && last[kind] && !last[kind].endsWith('\n')) send({ [kind]: '\n\n' });
    started[kind] = true;
    last[kind] = text;
    send({ [kind]: text });
  };
  return { reasoning: emit('reasoning'), content: emit('content'), error: (message) => send({ error: String(message).slice(0, 300) }) };
}

/**
 * Sends one turn ([body] as JSON to [url] with [headers]): { response } to read the stream from, or { failed } when the
 * service refused it - its status and text, and [sent] (which parts the request had) for the connection's refused().
 */
async function postTurn(url, headers, body, { signal, sent }) {
  const response = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (response.ok) return { response };
  return { failed: { ok: false, status: response.status, text: await response.text().catch(() => ''), sent } };
}

/** Reads the server-sent events of [response] and calls [onEvent](data, eventName) for each of them. */
async function readEvents(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let name = '';
  let data = [];
  const flush = () => {
    if (data.length) onEvent(data.join('\n'), name);
    data = [];
    name = '';
  };
  const handle = (line) => {
    if (line === '') return flush();
    if (line.startsWith(':')) return undefined;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') name = value;
    else if (field === 'data') data.push(value);
    return undefined;
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      lines.forEach(handle);
    }
    buffer += decoder.decode();
    if (buffer) handle(buffer);
    flush();
  } finally {
    reader.releaseLock();
  }
}

/** The conversation of the chat ({ role, content, files }), starting with a question (some services need that). */
const fromFirstQuestion = (messages) => messages.slice(Math.max(0, messages.findIndex((message) => message.role === 'user')));

/** A lookup's result as an object (for services that take results as objects). */
function resultObject(text) {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* plain text */ }
  return { result: text };
}

module.exports = { TOO_LONG, TOOLS_REFUSED, mayBeRefusal, fileBlocks, dataUrl, refusedFiles, roundOutput, postTurn, readEvents, fromFirstQuestion, resultObject };
