// The AI assistant's chat: the conversation, what the page shows of it, sending with the answer streamed in, a new chat,
// a stored one opened again. The page (AiChatPage.tsx) draws it; each reply draws itself (reply.ts).
//
// DRAGON BONE CATACOMBS: the server stores the conversation - a question goes out alone, with the id of the conversation
// it belongs to and the files attached to it (files.ts). Servers of earlier versions get the whole conversation with
// every question, which then lives in this page alone.
import { createSignal, onFlush } from 'solid-js';
import { API, apiJson, auth, errorMessage, errorStatus, type ErrorAnswer } from '../../app/api';
import { loadAiStatus } from '../../app/data';
import { t, uiLang } from '../../app/i18n';
import { activeTab } from '../../app/router';
import { aiKeepsConversations } from '../../app/session';
import { scrollContainer } from '../../app/shell';
import { showToast } from '../../app/toast';
import { newestWins } from '../../app/util';
import { fitChatInput, onChatInputKey } from '../../ui/chatInput';
import { splitAiThinking } from '../../lib/aiReply';
import type { AiSignState } from './AiSign';
import type { StreamPart } from '../../lib/aiReply';
import { attached, dropUnreadable, filesOnTheWay, giveBackFiles, releaseChatFiles, sendAttached, type ChatFile } from './files';
import { createAiReply, type AiReply } from './reply';
import { aiChatAtEnd, aiChatToEnd, chatElements } from './scroll';

export type ChatEntry =
  | { role: 'user'; text: string; files: ChatFile[]; afterWelcome: boolean }
  | { role: 'assistant'; reply: AiReply; seed: number; afterWelcome: boolean };
type ChatMessage = { role: 'user' | 'assistant'; content: string };
/** A stored conversation with its messages (GET /ai/conversations/:id). */
interface StoredChat {
  id: string;
  messages: Array<ChatMessage & { id: string; files?: ChatFile[] }>;
}

// The questions and the complete answers; a server that stores no conversations gets them with every question
let aiMessages: ChatMessage[] = [];
let aiStreaming = false;
// The running request; a new chat or a vanished connection cancels it
let aiChatAbort: AbortController | null = null;
// Every reply's sign starts at another moment of its motion
let aiReplyCount = 0;

const [entries, setEntries] = createSignal<ChatEntry[]>([]);
// The start page: shown, fading upwards for the first message, gone. Every new chat draws it anew (its entrance plays)
const [welcome, setWelcome] = createSignal<'shown' | 'leaving' | 'gone'>('shown');
let round = 1;
const [chatRound, setChatRound] = createSignal(round);
const [streaming, setStreaming] = createSignal(false);
// The small sign before the chat's title: livelier while a reply comes in
const [headerSign, setHeaderSign] = createSignal<AiSignState>('calm');
export { entries, welcome, chatRound, streaming, headerSign };
// The stored conversation the chat is in (null: a new one - it is stored with its first answer)
let conversationId: string | null = null;
const [conversation, setConversation] = createSignal<string | null>(null);
// The conversation the page's address names is on its way
const [opening, setOpening] = createSignal(false);
export { conversation, opening };
const goOnWith = (id: string | null) => {
  conversationId = id;
  setConversation(id);
};
let welcomeState: 'shown' | 'leaving' | 'gone' = 'shown';
const putWelcome = (next: 'shown' | 'leaving' | 'gone') => {
  welcomeState = next;
  setWelcome(next);
};

// Without a single byte for this long (the server sends a sign of life every 15 s) the connection is gone
const AI_IDLE_TIMEOUT_MS = 75000;

/** The input grows with its text (up to a limit, then it scrolls). */
export const adjustAiInputHeight = (input = chatElements.input) => fitChatInput(input);

// A stored conversation on its way: a new chat, or another one wanted meanwhile, makes it stale
const openingRound = newestWins();

function emptyChat() {
  aiMessages = [];
  aiChatAbort?.abort();
  setHeaderSign('calm');
  aiReplyCount = 0;
  setEntries([]);
  releaseChatFiles();
  openingRound();
  setOpening(false);
}

/** A new chat: a friendly start with three questions the assistant can answer. */
export function clearAiChat() {
  emptyChat();
  goOnWith(null);
  putWelcome('shown');
  setChatRound(++round);
}

/** Opens the stored conversation [id] in place of the chat; false when another one was wanted meanwhile. Throws when it
 *  cannot be loaded: the chat then stays as it is. */
export async function openConversation(id: string): Promise<boolean> {
  const isNewest = openingRound();
  const stored = await apiJson<StoredChat>(`/ai/conversations/${encodeURIComponent(id)}`);
  if (!isNewest()) return false;
  emptyChat();
  goOnWith(stored.id);
  putWelcome('gone');
  let question = '';
  const shown: ChatEntry[] = stored.messages.map(({ role, content, files = [] }) => {
    aiMessages.push({ role, content });
    if (role === 'user') {
      question = questionText(content, files);
      return { role, text: content, files, afterWelcome: false };
    }
    const reply = createAiReply(content);
    reply.allowReport({ answer: content, prompt: question });
    return { role, reply, seed: aiReplyCount++ * 7.3, afterWelcome: false };
  });
  setEntries(shown);
  onFlush(aiChatToEnd);
  return true;
}

/** Whether the chat is in the conversation [id] right now (not reactive: for what acts on it). */
export const isOpenConversation = (id: string) => conversationId === id;

/** The conversation [id] was deleted (without an id: all of them): the chat that shows it starts anew. */
export function conversationDeleted(id?: string) {
  if (conversationId && (id === undefined || id === conversationId)) clearAiChat();
}

// The conversation of the page's address (/ai/<id>: a reload, a bookmark), opened with the chat
let wanted = '';
export function wantConversation(id = '') {
  wanted = id;
}
async function openWanted(id: string) {
  setOpening(true);
  try {
    await openConversation(id);
  } catch (err) {
    clearAiChat();
    showToast(errorMessage(err), 'error');
  }
}

/** Opening the chat: a new one when there is no conversation; a conversation opens at its end. */
export function enterAiChat() {
  if (!aiMessages.length) clearAiChat();
  if (wanted && wanted !== conversationId && aiKeepsConversations()) void openWanted(wanted);
  wanted = '';
  requestAnimationFrame(() => {
    adjustAiInputHeight();
    // A new chat opens on top, its header and greeting in sight (scrolled to its end, the greeting pushed the header
    // under the app's on phones, out of sight on small ones)
    if (aiMessages.length) aiChatToEnd();
    else if (activeTab() === 'ai-chat') scrollContainer()?.scrollTo({ top: 0, behavior: 'instant' });
  });
}

/** A suggestion of the start page: asked as if typed. */
export function askAi(text: string) {
  const input = chatElements.input;
  if (!input || aiStreaming) return;
  input.value = text;
  void sendAiMessage();
}

/** Ctrl/Cmd+Enter sends; plain Enter inserts a new line and grows the field. */
export function onAiInputKey(event: KeyboardEvent) {
  if (onChatInputKey(event, () => void sendAiMessage())) return;
  if (event.key === 'Enter') {
    const input = event.currentTarget as HTMLTextAreaElement;
    setTimeout(() => adjustAiInputHeight(input), 0);
  }
}

/** The start page has faded out (its animation ended, or the time for it is over). */
export function welcomeGone() {
  if (welcomeState === 'leaving') putWelcome('gone');
}

// The start page makes room for the first message: it fades upwards while the message comes in
function dismissWelcome(): boolean {
  if (welcomeState === 'gone') return false;
  // Still on its way out: the next message waits for it too
  if (welcomeState === 'leaving') return true;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    putWelcome('gone');
    return false;
  }
  putWelcome('leaving');
  const leaving = round;
  setTimeout(() => leaving === round && welcomeGone(), 600);
  return true;
}

function appendEntry(entry: { role: 'user'; text: string; files: ChatFile[] } | { role: 'assistant'; reply: AiReply; seed: number }) {
  const afterWelcome = dismissWelcome();
  setEntries(list => [...list, { ...entry, afterWelcome }]);
  // To the end once the new entry is there
  onFlush(aiChatToEnd);
}

// Normalizes text for AI providers: NFC, no control characters or lone surrogates, LF line endings
function sanitizeAiText(input: unknown): string {
  let text = typeof input === 'string' ? input : String(input || '');
  try {
    text = text.normalize('NFC');
  } catch {
    /* keep it as it is */
  }
  text = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '');
  const wellFormed = (text as string & { toWellFormed?: () => string }).toWellFormed;
  text = wellFormed ? wellFormed.call(text) : text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  return text.replace(/\r\n?/g, '\n');
}

function sanitizeAiMessages(rawMessages: ChatMessage[], maxMessages = 50, maxCharPerMsg = 12000): ChatMessage[] {
  return rawMessages
    .filter(msg => msg && (msg.role === 'assistant' || msg.role === 'user'))
    .map(msg => ({ role: msg.role, content: sanitizeAiText(msg.content).trim().slice(0, maxCharPerMsg) }))
    .filter(msg => msg.content)
    .slice(-maxMessages);
}

/** A question as text: what was typed, and the names of its files. */
const questionText = (text: string, files: ChatFile[]) => [text, ...files.map(file => `[${file.name}]`)].filter(Boolean).join('\n');

/** What the server says about storing a question with its answer. */
interface Stored {
  /** The conversation they are in now. */
  conversation?: { id: string };
  /** It could not store them. */
  notSaved?: boolean;
  /** The stream came to its end (without one of the above: nothing was stored - the conversation was deleted meanwhile). */
  complete?: boolean;
}

// Server-sent events: "data: {content | reasoning | lookup | lookupDone | error | conversation | notSaved}" lines,
// terminated by "data: [DONE]"; ": ping" lines only keep the connection alive
async function readReplyStream(res: Response, reply: AiReply, keepAlive: () => void): Promise<Stored> {
  const stored: Stored = {};
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  const handleLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (data === '[DONE]') {
      finished = true;
      return;
    }
    let parsed: StreamPart & Pick<Stored, 'conversation' | 'notSaved'> & { error?: string };
    try {
      parsed = JSON.parse(data) as typeof parsed;
    } catch {
      return;
    }
    if (parsed.error) throw new Error(parsed.error);
    if (parsed.conversation?.id) stored.conversation = parsed.conversation;
    if (parsed.notSaved) stored.notSaved = true;
    const follow = aiChatAtEnd();
    reply.add(parsed);
    if (follow) requestAnimationFrame(aiChatToEnd);
  };
  while (!finished) {
    const chunk = await reader.read();
    if (chunk.done) break;
    keepAlive();
    buffer += decoder.decode(chunk.value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    lines.forEach(handleLine);
  }
  if (!finished) handleLine(buffer + decoder.decode());
  if (finished) reader.cancel().catch(() => {});
  return { ...stored, complete: finished };
}

/** Sends what is typed, with the attached files; the reply appears right away as "Thinking…" and fills in when the words
 *  come. */
export async function sendAiMessage() {
  const input = chatElements.input;
  if (aiStreaming || !input) return;
  const text = sanitizeAiText(input.value).trim();
  if (!text && !attached().length) return;
  if (filesOnTheWay()) {
    showToast(t('ai_file_wait', 'One moment – the file is still on its way.'), 'info');
    return;
  }
  const files = sendAttached();
  const keeps = aiKeepsConversations();
  // Asked while the conversation of the address was still on its way: the question begins a new one
  openingRound();
  setOpening(false);
  input.value = '';
  adjustAiInputHeight(input);
  aiMessages.push({ role: 'user', content: text });
  appendEntry({ role: 'user', text, files });
  aiStreaming = true;
  setStreaming(true);
  setHeaderSign('thinking');

  const reply = createAiReply();
  appendEntry({ role: 'assistant', reply, seed: aiReplyCount++ * 7.3 });
  const controller = new AbortController();
  aiChatAbort = controller;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const keepAlive = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, AI_IDLE_TIMEOUT_MS);
  };
  keepAlive();

  try {
    let token: string;
    try {
      token = await auth.currentUser!.getIdToken();
    } catch {
      throw new Error(t('error_auth_failed_short', 'Authentication failed'));
    }
    const question = keeps
      ? { conversation: conversationId, message: { content: text, files: files.map(file => file.id) } }
      : { messages: sanitizeAiMessages(aiMessages) };
    if (question.messages?.length === 0) throw new Error(t('ai_no_valid_message', 'No valid message to send'));
    const res = await fetch(`${API}/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Language': uiLang(), Authorization: `Bearer ${token}` },
      body: JSON.stringify(question),
      signal: controller.signal
    });
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as ErrorAnswer;
      throw Object.assign(new Error(errData.detail || errData.error || `HTTP ${res.status}`), { status: res.status });
    }
    const stored = await readReplyStream(res, reply, keepAlive);
    reply.finish();
    const clean = sanitizeAiText(splitAiThinking(reply.content).answer).trim();
    // A model that only thought (or the connection ended early) gave no answer: say so instead of an empty row
    if (!clean) throw new Error(reply.reasoning ? t('ai_only_thought', 'The AI thought about it but sent no answer. Please try again.') : t('ai_no_answer', 'No answer came back. Please try again.'));
    // "Report reply" under a finished answer: sends it with the question to the admins (Google Play AI content policy)
    reply.allowReport({ answer: clean, prompt: questionText(text, files) });
    // Still at the end once the report link is there
    onFlush(() => aiChatAtEnd() && aiChatToEnd());
    aiMessages.push({ role: 'assistant', content: clean });
    if (!keeps) return;
    if (stored.conversation) goOnWith(stored.conversation.id);
    else if (stored.notSaved || !stored.complete) showToast(t('ai_not_saved', 'The answer could not be stored.'), 'warning');
    // Deleted while the AI answered: the next question begins a new conversation
    else goOnWith(null);
  } catch (err) {
    reply.stop();
    // A new chat cancelled this reply: nothing to show
    if (controller.signal.aborted && !timedOut) return;
    console.error('AI chat error:', err);
    const reason = timedOut ? t('ai_timeout', 'The AI stopped answering. Please try again.') : errorMessage(err) || t('error_unknown', 'Unknown error');
    reply.fail(t('ai_error', 'Error: {message}', { message: reason }));
    // Drop the failed question so it can be asked again: it is back in the text field, with its files
    if (aiMessages[aiMessages.length - 1]?.role === 'user') aiMessages.pop();
    if (!input.value) {
      input.value = text;
      adjustAiInputHeight(input);
    }
    giveBackFiles(files);
    // The conversation was deleted meanwhile: the question can begin a new one
    if (keeps && errorStatus(err) === 404) goOnWith(null);
    // The model may read no pictures: the chat then no longer offers to attach any, and the question goes on without
    if (files.length) loadAiStatus().then(() => onFlush(dropUnreadable), () => {});
  } finally {
    clearTimeout(idleTimer);
    if (aiChatAbort === controller) {
      aiChatAbort = null;
      aiStreaming = false;
      setStreaming(false);
      setHeaderSign('calm');
    }
  }
}
