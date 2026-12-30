const express = require('express');
const { can } = require('../permissions');
const { context } = require('../context');
const { verifyToken, verifyAdmin, verifyAiAccess, resolveRequestUser } = require('../auth');
const { aiChatRateLimit } = require('../rateLimits');
const { broadcastDataUpdate } = require('../liveUpdates');
const { translate, requestLanguage } = require('../i18n');

const {
  AI_EFFORT_LEVELS,
  AI_PROVIDERS,
  aiEffortOf,
  aiProviderIdOf,
  aiAddressOf,
  aiProviderOf,
  aiRefusedParts,
  rememberAiUnsupported,
  getAiSettings,
  setAiSettings,
  buildDatabaseSnapshot,
  buildSystemPrompt,
  sanitizeAiMessages
} = require('../ai');
const { aiToolDefinitions, runAiTool, describeLookup, foundIn, AI_TOOL_NAMES } = require('../aiTools');
const { adapterFor, roundOutput } = require('../aiProviders');
const { AI_FILES, ATTACHED_TYPES, fileKind, roomForFiles } = require('../aiFiles');
const conversations = require('../aiConversations');
const { invalid, forbidden } = require('../httpError');
const { route } = require('./http');

// While a model thinks, nothing may flow for minutes: a comment line every 15 s keeps proxies and the browser
// from closing the connection. A reply never takes longer than 10 minutes.
const AI_HEARTBEAT_MS = 15000;
const AI_MAX_MS = 10 * 60 * 1000;
// A lookup needs room for its result: with less left of the question's total, the model answers with what it has
const MIN_LOOKUP_CHARS = 600;
const NO_MORE_LOOKUPS = JSON.stringify({ error: 'No more lookups for this question: answer with what you have, and say what is missing.' });
// What the person reads when the service refused the files of their question
const FILES_REFUSED = {
  images: 'The AI service could not read the picture. Please try another one.',
  pdf: 'The AI service could not read the PDF file. Please try another one.',
  files: 'The attached files are too large for the AI service.'
};

const router = express.Router();

const isEffort = (value) => typeof value === 'string' && Object.hasOwn(AI_EFFORT_LEVELS, value);
const isProvider = (value) => typeof value === 'string' && Object.hasOwn(AI_PROVIDERS, value);

/** The AI settings as the settings page shows them (the key only as '***'). */
const aiConfigView = (aiSettings) => ({
  enabled: aiSettings.enabled,
  provider: aiProviderIdOf(aiSettings),
  baseUrl: aiSettings.baseUrl || '',
  apiKey: '***',
  model: aiSettings.model || '',
  effort: aiEffortOf(aiSettings)
});

router.get('/api/admin/ai-config', verifyToken, verifyAdmin, route('Failed to get AI config', async (req, res) => {
  res.json(aiConfigView(await getAiSettings(context.appConfig)));
}));

/** What the service of [aiSettings] reads: its picture and document types, without a kind it refused before. */
function readableTypes(aiSettings) {
  const refused = aiRefusedParts(aiSettings);
  return new Set([...adapterFor(aiProviderIdOf(aiSettings)).fileTypes].filter((type) => !refused.includes(fileKind(type))));
}

// Whether there is an assistant, and what its chat can do: conversations are stored, and which files a question may
// hold. Servers of earlier versions say only enabled - the apps then show the chat they had
router.get('/api/admin/ai-status', verifyToken, verifyAiAccess, async (req, res) => {
  try {
    const aiSettings = await getAiSettings(context.appConfig);
    const kinds = new Set([...readableTypes(aiSettings)].filter((type) => ATTACHED_TYPES.has(type)).map(fileKind));
    const { perQuestion, imageBytes, pdfBytes, requestBytes } = AI_FILES;
    res.json({
      enabled: !!aiSettings.enabled,
      conversations: true,
      files: { images: kinds.has('images'), pdf: kinds.has('pdf'), perQuestion, imageBytes, pdfBytes, totalBytes: requestBytes }
    });
  } catch (err) {
    res.json({ enabled: false });
  }
});

router.put('/api/admin/ai-config', verifyToken, verifyAdmin, route('Failed to save AI config', async (req, res) => {
  const body = req.body || {};
  if (body.provider !== undefined && body.provider !== null && !isProvider(body.provider)) {
    return res.status(400).json({ error: 'The provider must be anthropic, gemini, openai or custom.' });
  }
  // The stored key only goes to the address it was entered for: a new address (or service) needs the key again
  const current = await getAiSettings(context.appConfig);
  const newBaseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : current.baseUrl;
  const next = { ...current, baseUrl: newBaseUrl, ...(isProvider(body.provider) ? { provider: body.provider } : {}) };
  const keepsKey = typeof body.apiKey !== 'string' || body.apiKey === '***';
  if (current.apiKey && keepsKey && aiAddressOf(next) !== aiAddressOf(current)) {
    return res.status(400).json({ error: 'Please enter the API key again for a new API address.' });
  }
  if (newBaseUrl && !/^https?:\/\//i.test(newBaseUrl)) {
    return res.status(400).json({ error: 'The API address must start with http:// or https://.' });
  }
  if (body.effort !== undefined && body.effort !== null && !isEffort(body.effort)) {
    return res.status(400).json({ error: 'The effort level must be low, medium, high, xhigh or max.' });
  }
  const saved = await setAiSettings(context.appConfig, body);
  broadcastDataUpdate();
  // What was stored: the settings page checks the service against it (a server of an earlier version - the previous
  // backend runs while the database upgrade could not finish - answers without it and stores no service)
  res.json({ success: true, ...aiConfigView(saved) });
}));

// --- One question: the service answers, or first asks for lookups ----------------------------------------------------

/** The message of a service's error answer, as the chat shows it. */
function errorDetail(status, text) {
  let detail = text;
  try {
    const parsed = JSON.parse(text);
    if (parsed.error?.message) detail = parsed.error.message;
  } catch {}
  return String(detail || `AI provider returned ${status}`).slice(0, 300);
}

// A <think> block some models write into their answer: thoughts, not part of what is stored
const THOUGHTS = /<(think|thought)>[\s\S]*?(<\/\1>|$)/gi;

/**
 * Answers one question ([question]: who asks, the service and its connection, the conversation, the lookups offered,
 * the limits of the effort level and the room for files). The service answers, or asks for lookups first: they run
 * (permissions checked again for each), their results go back, and it answers or asks again - until the answer is
 * complete or the lookups of the effort level are used up. Without lookups offered this is a single request.
 * Returns the text of the answer - null when there is none: what went wrong was sent.
 */
async function answerQuestion(question) {
  const { send, limits, adapter, room } = question;
  let tools = question.tools;
  let level = question.level;
  const leaveOut = new Set(question.leaveOut);
  const startWith = (lookupsOffered) => adapter.start({ system: question.systemPrompt(lookupsOffered), messages: question.messages });
  let state = startWith(tools.length > 0);
  let lookupsLeft = limits.lookups;
  let charsLeft = limits.total;
  const lookups = [];
  const last = { content: '', reasoning: '' };
  // The files that go along: those of the question itself, and in the order they came those of earlier questions and of
  // each round of lookups. taken: the kinds the service has read in this question already
  const ownFiles = question.messages[question.messages.length - 1].files || [];
  const otherFiles = [question.messages.slice(0, -1).flatMap((message) => message.files || [])];
  const taken = new Set();

  const remember = async (part) => {
    console.warn(`[AI] ${question.connection.provider.id} (${question.connection.provider.model}) does not take "${part}": questions go without it until the AI settings are saved again.`);
    await rememberAiUnsupported(context.appConfig, question.connection.provider.key, part).catch((err) => console.error('[AI] could not remember the provider\'s limits:', err.message));
  };

  /**
   * The service refused files ([change].part: 'images', 'pdf', or 'files' when they were too large together). A model
   * that reads none of that kind gets none any more; otherwise those that came last are left out (of a lookup, then of
   * earlier questions). Returns what to tell the person when it is about the files of their question - without them
   * there is no answer - or null when the turn can go again.
   */
  const goWithoutFiles = async (change) => {
    const { part } = change;
    const concerned = (file) => !file.unread && (part === 'files' || fileKind(file.type) === part);
    if (change.remember && !taken.has(part)) {
      leaveOut.add(part);
      for (const type of [...room.types]) if (fileKind(type) === part) room.types.delete(type);
      await remember(part);
      return ownFiles.some(concerned) ? conversations.CANNOT_READ[part] : null;
    }
    while (otherFiles.length) {
      const group = otherFiles.pop().filter(concerned);
      for (const file of group) file.unread = true;
      if (group.length) return null;
    }
    return FILES_REFUSED[part];
  };

  /**
   * One turn of [current]. A part the service refused is left out (and remembered where the connection says so),
   * or a lower effort level tried, and the turn goes again.
   */
  const turnOf = async (current, { offerTools, toolChoice, laterRound }) => {
    let conversation = current;
    for (let attempt = 0; ; attempt += 1) {
      const request = { tools: offerTools ? tools : [], toolChoice, level, leaveOut };
      const out = roundOutput(send, last, laterRound);
      const turn = await adapter.turn(conversation, request, { ...question.connection, signal: question.signal, out, toolNames: AI_TOOL_NAMES });
      if (turn.ok) for (const file of [...ownFiles, ...otherFiles.flat()]) if (!file.unread) taken.add(fileKind(file.type));
      if (turn.ok || attempt >= 6) return { turn, conversation };
      if (turn.again) continue;
      if (turn.status !== 200) console.error('AI provider error:', turn.status, turn.text);
      const change = adapter.refused(turn, request, { lookedUp: lookups.length > 0 });
      if (!change) return { turn, conversation };
      if (Object.hasOwn(FILES_REFUSED, change.part)) {
        const message = await goWithoutFiles(change);
        if (message) return { turn: { ...turn, message }, conversation };
        continue;
      }
      if (change.level) level = change.level;
      if (change.part) {
        leaveOut.add(change.part);
        if (change.part === 'tools') {
          // The model can no longer look anything up: the prompt says nothing about it either
          tools = [];
          if (conversation === state) conversation = state = startWith(false);
        }
        if (change.remember) await remember(change.part);
      }
    }
  };

  /**
   * The last request when the model would not stop looking up, or the service refused what goes with the lookups:
   * the results go in as text (with the files they opened), no tools are offered. The answer's text - null when the
   * service answered with an error (it was sent on).
   */
  const answerWithResults = async () => {
    const results = lookups.map((lookup) => `${lookup.name} ${lookup.arguments || '{}'}: ${lookup.result}`).join('\n');
    const note = `\n\nLookups already made for this question, with their results:\n${results}\n\nAnswer now with these results; no further lookups are possible.`;
    const messages = question.messages.map((message) => ({ ...message }));
    const files = lookups.flatMap((lookup) => lookup.files);
    let asked = messages[messages.length - 1];
    if (asked?.role === 'user') asked.content += note;
    else messages.push((asked = { role: 'user', content: note.trim() }));
    if (files.length) asked.files = [...(asked.files || []), ...files];
    const { turn } = await turnOf(adapter.start({ system: question.systemPrompt(true), messages }), { offerTools: false, toolChoice: 'auto', laterRound: true });
    if (turn.ok) return turn.text;
    send({ error: turn.message || errorDetail(turn.status, turn.text) });
    return null;
  };

  const answer = async () => {
    for (let round = 0; ; round += 1) {
      const exhausted = lookupsLeft <= 0 || charsLeft < MIN_LOOKUP_CHARS;
      // Lookups used up: the tools stay in the request (the conversation holds their calls), but may not be called
      const { turn } = await turnOf(state, { offerTools: true, toolChoice: exhausted ? 'none' : 'auto', laterRound: round > 0 });
      if (!turn.ok) {
        // After lookups a service may refuse what goes with them (tool_choice "none", the results as tool messages):
        // once more with the results as text and without tools
        if (lookups.length && turn.status !== 200) return answerWithResults();
        send({ error: turn.message || errorDetail(turn.status, turn.text) });
        return null;
      }
      if (!turn.calls.length || !tools.length) return turn.text;
      // The model asks again although nothing is left (some services ignore tool_choice): unless it already
      // answered, one last request with the results as text and without tools
      if (exhausted) return turn.text.trim() ? turn.text : answerWithResults();
      const results = [];
      for (const call of turn.calls) {
        let found = { text: NO_MORE_LOOKUPS, files: [] };
        if (lookupsLeft > 0 && charsLeft >= MIN_LOOKUP_CHARS) {
          lookupsLeft -= 1;
          // The chat shows the lookup while it runs (in the model's own words, when it gave some) and then what it found
          const id = limits.lookups - lookupsLeft;
          send({ lookup: { id, ...describeLookup(call.name, call.arguments) } });
          // The permissions are checked again for every lookup: they can change while a question runs
          const user = await question.freshUser();
          found = user
            ? await runAiTool(call.name, call.arguments, { user, limits: { rows: limits.rows, chars: Math.min(limits.chars, charsLeft), files: room } })
            : { text: JSON.stringify({ error: 'The asking person may no longer use the assistant: answer without lookups.' }), files: [] };
          charsLeft -= found.text.length;
          send({ lookupDone: { id, ...(user ? foundIn(found.text) : { error: 'forbidden' }) } });
        }
        lookups.push({ name: call.name, arguments: call.arguments, result: found.text, files: found.files });
        results.push({ call, result: found.text, files: found.files });
      }
      adapter.addLookups(state, turn, results);
      otherFiles.push(results.flatMap((result) => result.files));
      if (question.signal.aborted) throw new Error('The question was cancelled.');
    }
  };
  const text = await answer();
  return text === null ? null : text.replace(THOUGHTS, '').trim();
}

/**
 * The question of [req] with all the service gets to read ({ messages, ... }): a message of a stored conversation (keep:
 * it is stored with its answer), or the whole conversation as apps from before conversations were stored send it.
 */
async function askedBy(req, room) {
  if (req.body?.message !== undefined) return { ...await conversations.questionOf(context.appConfig, req.user.uid, req.body, room), keep: true };
  const rawMessages = req.body?.messages;
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) throw invalid('messages array is required');
  const messages = sanitizeAiMessages(rawMessages, 50, 12000);
  if (messages.length === 0) throw invalid('No valid non-empty messages found in payload');
  return { messages, keep: false };
}

/** Stores the question with its answer and tells the app which conversation they are in - or that this did not work. */
async function keepAnswer(uid, asked, answer, send) {
  try {
    const conversation = await conversations.keepExchange(context.appConfig, uid, asked, answer);
    if (conversation) send({ conversation });
  } catch (err) {
    console.error('[AI] The conversation could not be stored:', err);
    send({ notSaved: true });
  }
}

router.post('/api/ai/chat', aiChatRateLimit, verifyToken, verifyAiAccess, route('AI chat request failed', async (req, res) => {
  const aiSettings = await getAiSettings(context.appConfig);
  if (!aiSettings.enabled) throw forbidden('AI support is not enabled');

  // The service (Anthropic, Google, OpenAI or an OpenAI-compatible one) and what it refused before
  const provider = aiProviderOf(aiSettings);
  const apiKey = aiSettings.apiKey || '';
  const leaveOut = aiRefusedParts(aiSettings);
  // The effort level decides whether the model may look up the full history, how much, and how deeply it thinks
  const level = aiEffortOf(aiSettings);
  const limits = AI_EFFORT_LEVELS[level];
  const room = roomForFiles(readableTypes(aiSettings), limits.files);
  const asked = await askedBy(req, room);

  const canViewFinances = can(req.user, 'view_finances');
  const dbSnapshot = await buildDatabaseSnapshot(context.appConfig, { canViewFinances, user: req.user });
  const tools = limits.lookups > 0 && !leaveOut.includes('tools') ? aiToolDefinitions(req.user, { files: room.types.size > 0 }) : [];
  const files = asked.messages.some((message) => message.files);
  const receipts = tools.some((tool) => tool.function.name === 'receipts');

  // From here on everything goes out as server-sent events, errors too ("data: {error}"), so the connection
  // is open (and kept alive) while the provider is still thinking about its first word
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const lang = requestLanguage(req);
  const send = (event) => {
    if (res.writableEnded) return;
    // The server's own errors in the language of the request, like those of its other answers (i18n.js)
    const shown = typeof event?.error === 'string' ? { ...event, error: translate(lang, event.error) } : event;
    res.write(`data: ${typeof shown === 'string' ? shown : JSON.stringify(shown)}\n\n`);
  };
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, AI_HEARTBEAT_MS);
  const upstream = new AbortController();
  const deadline = setTimeout(() => upstream.abort(), AI_MAX_MS);
  // The person left (new chat, other page, app closed): stop asking the provider
  res.on('close', () => upstream.abort());

  try {
    const answer = await answerQuestion({
      send,
      signal: upstream.signal,
      adapter: adapterFor(provider.id),
      connection: { provider, apiKey },
      messages: asked.messages,
      limits,
      level,
      tools,
      room,
      leaveOut,
      systemPrompt: (lookups) => buildSystemPrompt(context.appConfig.appName, dbSnapshot, { canViewFinances, lookups, files, receipts: lookups && receipts }),
      // The asking person as they are now (null: they may no longer use the assistant)
      freshUser: async () => {
        try {
          const user = await resolveRequestUser(req.authToken);
          return can(user, 'access_ai') ? user : null;
        } catch {
          return null;
        }
      }
    });
    if (answer !== null) {
      if (answer && asked.keep) await keepAnswer(req.user.uid, asked, answer, send);
      send('[DONE]');
    }
  } catch (err) {
    if (!res.writableEnded && !res.destroyed) {
      console.error('AI chat stream error:', err);
      send({ error: upstream.signal.aborted ? 'The AI took too long to answer.' : 'AI chat request failed' });
    }
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    res.end();
  }
}));

module.exports = router;
