// The AI assistant's conversations in the database (schema/ai.js). Titles, texts and file names go in and come out as
// plain text here; the tables hold them encrypted (sealedText.js), with a key per conversation - per file for its name,
// which it has before it belongs to any conversation. A text that cannot be read any more comes out as null.
const client = require('../client');
const { dataDir } = require('../../context');
const { instanceSecret } = require('../../instanceSecret');
const { deriveKey, seal, unseal } = require('../../sealedText');

const CONVERSATIONS = 'ai_conversations';
const MESSAGES = 'ai_messages';
const FILES = 'ai_files';

const secret = instanceSecret(dataDir, 'ai-secret', 'The stored conversations cannot be opened at the moment.');
const conversationKey = (id) => deriveKey(secret(), id, 'agora-ai-conversation-v1');
const fileKey = (id) => deriveKey(secret(), id, 'agora-ai-file-v1');

const sealed = (text, key) => (text ? seal(text, key) : '');
function opened(stored, key, what) {
  if (!stored) return '';
  try {
    return unseal(stored, key);
  } catch (err) {
    console.warn(`[AI] ${what} cannot be decrypted:`, err.message);
    return null;
  }
}

/** A moment as PocketBase gives it ("2026-01-02 03:04:05.678Z") in the form the apps get everywhere. */
const isoOf = (moment) => String(moment || '').replace(' ', 'T');
const momentOf = (iso) => iso.replace('T', ' ');
const is = (field, value) => client.pbFilterEquals(field, value);

// What a row says without its texts: enough to delete it (that must work even when nothing can be decrypted any more)
const fileRow = (row) => ({ id: row.id, file: row.file, message: row.message || null });

const conversationOf = (row) => ({ id: row.id, title: opened(row.title, conversationKey(row.id), `The title of conversation ${row.id}`), createdAt: isoOf(row.created), updatedAt: isoOf(row.lastMessageAt) });
const fileOf = (row) => ({ ...fileRow(row), name: opened(row.name, fileKey(row.id), `The name of file ${row.id}`), type: row.type, size: row.size });

/** The conversations of [uid], the newest first: at most [limit], older than [before] (a moment); more: there are others. */
async function listConversations(appConfig, uid, { limit, before = null }) {
  const filter = `${is('user', uid)}${before ? ` && lastMessageAt < ${JSON.stringify(momentOf(before))}` : ''}`;
  const rows = await client.listRecordsPage(CONVERSATIONS, filter, appConfig, { sort: '-lastMessageAt,-id', perPage: limit + 1 });
  return { conversations: rows.slice(0, limit).map(conversationOf), more: rows.length > limit };
}

const ownRow = async (appConfig, uid, id) => {
  const row = await client.getRecord(CONVERSATIONS, id, appConfig);
  return row && row.user === uid ? row : null;
};

/** The conversation [id] of [uid]; null when there is none (also for someone else's). */
async function getConversation(appConfig, uid, id) {
  const row = await ownRow(appConfig, uid, id);
  return row ? conversationOf(row) : null;
}

const hasConversation = async (appConfig, uid, id) => Boolean(await ownRow(appConfig, uid, id));

const conversationIds = async (appConfig, uid) => (await client.listAllRecords(CONVERSATIONS, is('user', uid), appConfig, '', { fields: 'id' })).map((row) => row.id);

/** The messages of the conversation [id] in their order, with their files; [last]: only the newest ones. */
async function listMessages(appConfig, id, { last = 0 } = {}) {
  const [rows, fileRows] = await Promise.all([
    last
      ? client.listRecordsPage(MESSAGES, is('conversation', id), appConfig, { sort: '-position', perPage: last, cache: false }).then((newest) => newest.reverse())
      : client.listAllRecords(MESSAGES, is('conversation', id), appConfig, 'position', { cache: false }),
    fileRowsOf(appConfig, id)
  ]);
  const key = conversationKey(id);
  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    text: opened(row.text, key, `Message ${row.id}`),
    at: isoOf(row.created),
    files: fileRows.filter((file) => file.message === row.id).map(fileOf)
  }));
}

const fileRowsOf = (appConfig, id) => client.listAllRecords(FILES, is('message.conversation', id), appConfig, 'position,id');
/** The files sent in the conversation [id], as they lie in the folder. */
const listFilesOf = async (appConfig, id) => (await fileRowsOf(appConfig, id)).map(fileRow);

/**
 * Stores a question of [uid] with its [files] (ids) and the answer, at the end of [conversation] - or as the first ones
 * of a new one ([conversation] null) with [title]. Everything or nothing is stored (one transaction). Returns the
 * conversation. Not two at once for one conversation (aiConversations.js queues them): the places are counted here.
 */
async function addExchange(appConfig, uid, { conversation, title, question, files, answer }) {
  const now = new Date().toISOString();
  const id = conversation?.id || client.newRecordId();
  const key = conversationKey(id);
  const [last] = conversation ? await client.listRecordsPage(MESSAGES, is('conversation', id), appConfig, { sort: '-position', perPage: 1, cache: false }) : [];
  const position = last?.position || 0;
  const questionId = client.newRecordId();
  await client.batchWrite(appConfig, [
    conversation
      ? { method: 'PATCH', collection: CONVERSATIONS, id, body: { lastMessageAt: now } }
      : { method: 'POST', collection: CONVERSATIONS, body: { id, user: uid, title: sealed(title, key), lastMessageAt: now } },
    { method: 'POST', collection: MESSAGES, body: { id: questionId, conversation: id, position: position + 1, role: 'user', text: sealed(question, key) } },
    { method: 'POST', collection: MESSAGES, body: { conversation: id, position: position + 2, role: 'assistant', text: sealed(answer, key) } },
    ...files.map((file, index) => ({ method: 'PATCH', collection: FILES, id: file, body: { message: questionId, position: index + 1 } }))
  ]);
  return { id, title: conversation ? conversation.title : title, updatedAt: now };
}

/** Deletes the conversation [id]; its messages and the entries of their files go with it. */
const deleteConversation = (appConfig, id) => client.deleteRecord(CONVERSATIONS, id, appConfig);

/** Notes a file [uid] attached ({ name, type, size, file: its name in the folder }). */
async function createFile(appConfig, uid, { name, type, size, file }) {
  const id = client.newRecordId();
  return fileOf(await client.createRecord(FILES, { id, user: uid, name: sealed(name, fileKey(id)), type, size, file }, appConfig));
}

/** The files [ids] of [uid], in this order; those that are not there (or someone else's) are missing. */
async function getFiles(appConfig, uid, ids) {
  if (!ids.length) return [];
  const rows = await client.listAllRecords(FILES, `${is('user', uid)} && ${client.pbFilterIn('id', ids)}`, appConfig);
  return ids.map((id) => rows.find((row) => row.id === id)).filter(Boolean).map(fileOf);
}

const deleteFile = (appConfig, id) => client.deleteRecord(FILES, id, appConfig);

/** Every file of [uid], also those that were never sent, as they lie in the folder. */
const listFilesOfPerson = async (appConfig, uid) => (await client.listAllRecords(FILES, is('user', uid), appConfig)).map(fileRow);

/** Files that were attached before [before] (a moment) and never sent, as they lie in the folder. */
const listUnsentFiles = async (appConfig, before) => (await client.listAllRecords(FILES, `message = "" && created < ${JSON.stringify(momentOf(before))}`, appConfig)).map(fileRow);

/** The names of all files the database knows, as they are called in their folder. */
const storedFileNames = async (appConfig) => new Set((await client.listAllRecords(FILES, '', appConfig, '', { fields: 'file', cache: false })).map((row) => row.file));

module.exports = {
  listConversations,
  getConversation,
  hasConversation,
  conversationIds,
  listMessages,
  listFilesOf,
  addExchange,
  deleteConversation,
  createFile,
  getFiles,
  deleteFile,
  listFilesOfPerson,
  listUnsentFiles,
  storedFileNames
};
