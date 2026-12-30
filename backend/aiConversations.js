// The AI assistant's stored conversations (DRAGON BONE CATACOMBS) and the pictures and PDFs people attach to them. A
// conversation belongs to one person: nobody else opens it or its files, not even the admins. It is kept until they
// delete it or their account goes. What it holds is encrypted in the database (db/stores/ai.js); the files lie in the
// folder ai-files under random names, like the receipts in theirs.
//
// A question and its answer are stored together once the answer is complete: a question the AI could not answer leaves
// nothing behind, and a stored conversation always goes on from an answer.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { aiFilesDir } = require('./context');
const { sanitizeAiText } = require('./ai');
const { AI_FILES, ATTACHED_TYPES, EXTENSIONS, PDF, fileKind, inspectFile, fileProblem, readFileFor, aiFileName } = require('./aiFiles');
const store = require('./db/stores/ai');
const { queueRecordWrite } = require('./db/writeQueue');
const { invalid, notFound, conflict } = require('./httpError');

// What a question takes along of its conversation: as much as the apps sent before conversations were stored
const HISTORY_MESSAGES = 50;
const MESSAGE_CHARS = 12000;
const TITLE_CHARS = 60;
// Attached but never sent: the question may still be written
const UNSENT_MS = 24 * 60 * 60 * 1000;
const SAVE_TRIES = [0, 400, 1500];

const GONE = 'This conversation does not exist any more.';
/** Shown instead of a text that cannot be decrypted (translated by the routes). */
const UNREADABLE = '[Encrypted message - decryption failed]';
const NOT_TAKEN = {
  kind: 'Only pictures (JPG, PNG, WebP) and PDF files can be attached.',
  size: 'The picture is too large (at most 7 MB).',
  sides: 'The picture is too large (at most 8000 pixels per side).'
};
const CANNOT_READ = {
  images: 'The AI model chosen in the settings cannot read pictures.',
  pdf: 'The AI model chosen in the settings cannot read PDF files.'
};

const pathOf = (file) => path.join(aiFilesDir, path.basename(file));

async function removeFromFolder(files) {
  for (const { file } of files) {
    await fs.promises.unlink(pathOf(file)).catch((err) => {
      if (err.code !== 'ENOENT') console.warn(`[AI] Could not delete the file ${file}:`, err.message);
    });
  }
}

// --- Files ----------------------------------------------------------------------------------------------------------

/** Keeps a file [uid] attached ([upload]: { buffer, originalname }) until their question is sent. */
async function attachFile(appConfig, uid, upload) {
  const info = inspectFile(upload.buffer);
  const problem = info ? fileProblem({ ...info, size: upload.buffer.length }, ATTACHED_TYPES) : 'kind';
  if (problem) throw invalid(NOT_TAKEN[problem]);
  const file = `${crypto.randomUUID()}${EXTENSIONS[info.type]}`;
  await fs.promises.writeFile(pathOf(file), upload.buffer);
  try {
    return await store.createFile(appConfig, uid, { name: aiFileName(upload.originalname, info.type), type: info.type, size: upload.buffer.length, file });
  } catch (err) {
    await removeFromFolder([{ file }]);
    throw err;
  }
}

/** The file [id] of [uid] with its path. */
async function openFile(appConfig, uid, id) {
  const [file] = await store.getFiles(appConfig, uid, [id]);
  if (!file) throw notFound('File not found');
  return { ...file, folder: aiFilesDir };
}

/** Takes back a file [uid] attached but did not send. */
async function detachFile(appConfig, uid, id) {
  const file = await openFile(appConfig, uid, id);
  if (file.message) throw conflict('The file was sent already.');
  await store.deleteFile(appConfig, file.id);
  await removeFromFolder([file]);
}

// --- A question -----------------------------------------------------------------------------------------------------

const labelOf = (files, index) => (files.length > 1 ? `Attached file ${index + 1} of ${files.length}: ${files[index].name}` : `Attached: ${files[index].name}`);
const forService = (file, label, data) => ({ label, name: file.name || aiFileName('', file.type), type: file.type, data });

/** The files [ids] of a question, read for a service that has [room] for them - or an error that says what to change. */
async function filesOfQuestion(appConfig, uid, ids, room) {
  if (!ids.length) return [];
  const files = await store.getFiles(appConfig, uid, ids);
  if (files.length < ids.length || files.some((file) => file.message)) throw invalid('An attached file is no longer there. Please attach it again.');
  const read = [];
  for (const [index, file] of files.entries()) {
    if (!room.types.has(file.type)) throw invalid(CANNOT_READ[fileKind(file.type)]);
    const { problem, data, size } = await readFileFor(pathOf(file.file), room.types);
    if (problem) throw invalid('An attached file is no longer there. Please attach it again.');
    if (!room.take({ type: file.type, size })) throw invalid('The attached files are too large together (at most 20 MB).');
    read.push(forService(file, labelOf(files, index), data));
  }
  return read;
}

/**
 * What was said in the conversation [id], as the service gets it: the newest messages, with the newest files among them
 * as far as there is [room] - older ones and those it cannot read are only named.
 */
async function historyOf(appConfig, id, room) {
  const messages = (await store.listMessages(appConfig, id, { last: HISTORY_MESSAGES })).filter((message) => message.text !== null);
  let count = 0;
  let bytes = 0;
  const history = [];
  for (const { role, text, files } of messages.reverse()) {
    const shown = [];
    const named = [];
    for (const [index, file] of files.entries()) {
      const wanted = room.types.has(file.type) && count < AI_FILES.earlier && bytes + file.size <= AI_FILES.earlierBytes;
      const found = wanted ? await readFileFor(pathOf(file.file), room.types) : { problem: 'room' };
      if (found.problem || !room.take(found)) {
        named.push(file.name || '?');
        continue;
      }
      count += 1;
      bytes += found.size;
      shown.push(forService(file, labelOf(files, index), found.data));
    }
    const content = [named.length ? `[Attached earlier, not shown again: ${named.join(', ')}]` : '', text.slice(0, MESSAGE_CHARS)].filter(Boolean).join('\n');
    if (content || shown.length) history.unshift({ role, content, ...(shown.length ? { files: shown } : {}) });
  }
  return history;
}

/**
 * The question of [uid] in [body] ({ conversation: an id or null for a new one, message: { content, files: ids } }), with
 * everything the service gets to read: { conversation, content, files (ids), messages }.
 */
async function questionOf(appConfig, uid, body, room) {
  const message = body.message;
  if (!message || typeof message !== 'object' || Array.isArray(message)) throw invalid('Please write a message or attach a file.');
  const content = sanitizeAiText(message.content).trim();
  const ids = [...new Set(Array.isArray(message.files) ? message.files.map(String) : [])];
  if (!content && !ids.length) throw invalid('Please write a message or attach a file.');
  if (content.length > MESSAGE_CHARS) throw invalid('The message is too long (at most 12,000 characters).');
  if (ids.length > AI_FILES.perQuestion) throw invalid('At most 5 files can be attached to one message.');
  const conversation = body.conversation ? await store.getConversation(appConfig, uid, String(body.conversation)) : null;
  if (body.conversation && !conversation) throw notFound(GONE);
  // The question's own files first: what is left of the room is for the earlier ones
  const files = await filesOfQuestion(appConfig, uid, ids, room);
  const history = conversation ? await historyOf(appConfig, conversation.id, room) : [];
  return { conversation, content, files: ids, messages: [...history, { role: 'user', content, ...(files.length ? { files } : {}) }] };
}

/** What a conversation is called: the first line of its first question, cut at a word - '' when it is only a picture. */
function titleOf(content, files) {
  const line = content.split('\n').map((part) => part.trim()).find(Boolean) || files.find((file) => file.type === PDF)?.name || '';
  const letters = Array.from(line);
  if (letters.length <= TITLE_CHARS) return line;
  // The sign after the last one that fits tells whether a word ends there
  const start = letters.slice(0, TITLE_CHARS).join('');
  const space = start.lastIndexOf(' ');
  return `${(space > TITLE_CHARS / 2 ? start.slice(0, space) : letters.slice(0, TITLE_CHARS - 1).join('')).replace(/[\s,;:.-]+$/, '')}…`;
}

/**
 * Stores [question] (questionOf) of [uid] with its complete [answer]: the conversation it is in now ({ id, title,
 * updatedAt }) - null when it was deleted while the AI was still answering.
 */
async function keepExchange(appConfig, uid, question, answer) {
  const id = question.conversation?.id || null;
  const write = async () => {
    const conversation = id ? await store.getConversation(appConfig, uid, id) : null;
    if (id && !conversation) return null;
    const files = (await store.getFiles(appConfig, uid, question.files)).filter((file) => !file.message);
    return store.addExchange(appConfig, uid, { conversation, title: titleOf(question.content, files), question: question.content, files: files.map((file) => file.id), answer });
  };
  for (const [index, wait] of SAVE_TRIES.entries()) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      // One after the other: two answers for one conversation would count the same places
      return await (id ? queueRecordWrite(`ai:conversation:${id}`, write) : write());
    } catch (err) {
      if (index === SAVE_TRIES.length - 1) throw err;
    }
  }
  return null;
}

// --- The stored conversations -----------------------------------------------------------------------------------------

/** The conversations of [uid], the newest first ({ conversations, more }). */
async function listConversations(appConfig, uid, { limit, before }) {
  const { conversations, more } = await store.listConversations(appConfig, uid, { limit, before });
  return { conversations: conversations.map(({ id, title, updatedAt }) => ({ id, title: title ?? UNREADABLE, updatedAt })), more };
}

/** A file as the apps get it. */
const fileView = ({ id, name, type, size }) => ({ id, name: name || aiFileName('', type), type, size });

/** The conversation [id] of [uid] with everything in it. */
async function readConversation(appConfig, uid, id) {
  const conversation = await store.getConversation(appConfig, uid, id);
  if (!conversation) throw notFound(GONE);
  const messages = await store.listMessages(appConfig, id);
  return {
    ...conversation,
    title: conversation.title ?? UNREADABLE,
    messages: messages.map((message) => ({ id: message.id, role: message.role, content: message.text ?? UNREADABLE, files: message.files.map(fileView), at: message.at }))
  };
}

/** Deletes the conversation [id] of [uid] with its files. */
async function deleteConversation(appConfig, uid, id) {
  if (!(await store.hasConversation(appConfig, uid, id))) throw notFound(GONE);
  const files = await store.listFilesOf(appConfig, id);
  await store.deleteConversation(appConfig, id);
  await removeFromFolder(files);
}

/** Deletes all conversations of [uid]; returns how many there were. */
async function deleteAllConversations(appConfig, uid) {
  const ids = await store.conversationIds(appConfig, uid);
  for (const id of ids) {
    // One that was deleted a moment ago is gone, as it should be
    await deleteConversation(appConfig, uid, id).catch((err) => { if (err.status !== 404) throw err; });
  }
  return ids.length;
}

/** Everything [uid] ever told the assistant: their conversations and every file they attached (their account goes). */
async function forgetPerson(appConfig, uid) {
  const files = await store.listFilesOfPerson(appConfig, uid);
  const count = await deleteAllConversations(appConfig, uid);
  for (const file of files.filter((candidate) => !candidate.message)) await store.deleteFile(appConfig, file.id).catch(() => {});
  await removeFromFolder(files);
  return count;
}

/** Daily: files that were attached but never sent, and files in the folder the database does not know (any more). */
async function purgeAiFiles(appConfig, now = Date.now()) {
  try {
    const unsent = await store.listUnsentFiles(appConfig, new Date(now - UNSENT_MS).toISOString());
    for (const file of unsent) await store.deleteFile(appConfig, file.id);
    await removeFromFolder(unsent);
    const known = await store.storedFileNames(appConfig);
    const unknown = [];
    for (const entry of await fs.promises.readdir(aiFilesDir, { withFileTypes: true })) {
      if (!entry.isFile() || known.has(entry.name)) continue;
      const stat = await fs.promises.stat(pathOf(entry.name)).catch(() => null);
      if (stat && now - stat.mtimeMs > UNSENT_MS) unknown.push({ file: entry.name });
    }
    await removeFromFolder(unknown);
    const count = unsent.length + unknown.length;
    if (count) console.log(`[AI] Deleted ${count} attached file(s) that belong to no message`);
    return count;
  } catch (err) {
    console.error('[AI] Cleaning up the attached files failed:', err.message);
    return 0;
  }
}

module.exports = {
  CANNOT_READ,
  UNREADABLE,
  attachFile,
  openFile,
  detachFile,
  fileView,
  questionOf,
  titleOf,
  keepExchange,
  listConversations,
  readConversation,
  deleteConversation,
  deleteAllConversations,
  forgetPerson,
  purgeAiFiles
};
