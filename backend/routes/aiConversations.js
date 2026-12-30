// The AI assistant's stored conversations and the files attached to them (DRAGON BONE CATACOMBS): everyone reaches only
// their own. The questions themselves go to POST /api/ai/chat (routes/ai.js).
const express = require('express');
const { context } = require('../context');
const { verifyToken, verifyAiAccess } = require('../auth');
const { aiFileRateLimit, protectedActionRateLimit } = require('../rateLimits');
const { aiFileUpload, receiveFile } = require('../uploads');
const { getAiSettings } = require('../ai');
const conversations = require('../aiConversations');
const { translate, requestLanguage } = require('../i18n');
const { invalid, forbidden } = require('../httpError');
const { route } = require('./http');

const router = express.Router();
const own = [protectedActionRateLimit, verifyToken, verifyAiAccess];

// --- Files --------------------------------------------------------------------------------------------------------------

const aiIsOn = route('The file could not be attached.', async (req, res, next) => {
  if (!(await getAiSettings(context.appConfig)).enabled) throw forbidden('AI support is not enabled');
  next();
});
const receiveAiFile = receiveFile(aiFileUpload, 'file', { tooLarge: 'The file is too large (at most 20 MB).', failed: 'File upload failed', missing: 'No file uploaded.' });

// One picture or PDF for the next question; its id goes with the message
router.post('/api/ai/files', aiFileRateLimit, verifyToken, verifyAiAccess, aiIsOn, receiveAiFile, route('The file could not be attached.', async (req, res) => {
  res.json(conversations.fileView(await conversations.attachFile(context.appConfig, req.user.uid, req.file)));
}));

router.get('/api/ai/files/:id', ...own, route('The file could not be opened.', async (req, res) => {
  const file = await conversations.openFile(context.appConfig, req.user.uid, req.params.id);
  const { name } = conversations.fileView(file);
  res.sendFile(file.file, {
    root: file.folder,
    // A file never changes: the apps keep it (it is only given to whoever attached it, so no proxy may)
    cacheControl: false,
    headers: {
      'Content-Type': file.type,
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; sandbox"
    }
  }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'File not found' });
  });
}));

router.delete('/api/ai/files/:id', ...own, route('The file could not be removed.', async (req, res) => {
  await conversations.detachFile(context.appConfig, req.user.uid, req.params.id);
  res.json({ success: true });
}));

// --- Conversations --------------------------------------------------------------------------------------------------------

const PAGE = 30;
const MAX_PAGE = 100;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** A text that could not be decrypted says so in the language of the request; every other text is the person's own. */
const readable = (req, text) => (text === conversations.UNREADABLE ? translate(requestLanguage(req), text) : text);

// The newest first; the next page: before = the updatedAt of the last one
router.get('/api/ai/conversations', ...own, route('The conversations could not be loaded.', async (req, res) => {
  const before = req.query.before === undefined || req.query.before === '' ? null : String(req.query.before);
  if (before && !MOMENT.test(before)) throw invalid('before must be a moment like 2026-01-31T12:00:00.000Z.');
  const limit = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(req.query.limit, 10) || PAGE));
  const page = await conversations.listConversations(context.appConfig, req.user.uid, { limit, before });
  res.json({ ...page, conversations: page.conversations.map((conversation) => ({ ...conversation, title: readable(req, conversation.title) })) });
}));

router.delete('/api/ai/conversations', ...own, route('The conversations could not be deleted.', async (req, res) => {
  res.json({ success: true, deleted: await conversations.deleteAllConversations(context.appConfig, req.user.uid) });
}));

router.get('/api/ai/conversations/:id', ...own, route('The conversation could not be loaded.', async (req, res) => {
  const conversation = await conversations.readConversation(context.appConfig, req.user.uid, req.params.id);
  res.json({ ...conversation, title: readable(req, conversation.title), messages: conversation.messages.map((message) => ({ ...message, content: readable(req, message.content) })) });
}));

router.delete('/api/ai/conversations/:id', ...own, route('The conversation could not be deleted.', async (req, res) => {
  await conversations.deleteConversation(context.appConfig, req.user.uid, req.params.id);
  res.json({ success: true });
}));

module.exports = router;
