// The stored conversations (DRAGON BONE CATACOMBS): the list behind the clock of the chat's header - the newest first, a
// page at a time -, opening one, deleting one or all of them. Everyone has only their own.
import { createSignal } from 'solid-js';
import { apiJson, errorMessage, errorStatus } from '../../app/api';
import { intlFormatter, shortDayText, t, timeText } from '../../app/i18n';
import { closeModal, openModal } from '../../app/modals';
import { attempt, confirmAction, showToast } from '../../app/toast';
import { newestWins, once } from '../../app/util';
import { daysAgo } from '../../lib/aiFiles';
import { conversationDeleted, isOpenConversation, openConversation } from './chat';
import { aiChatToEnd } from './scroll';

export interface Conversation {
  id: string;
  /** Its first question ('': it began with a picture alone). */
  title: string;
  updatedAt: string;
}
interface Page {
  conversations: Conversation[];
  /** There are older ones. */
  more: boolean;
}
export const CONVERSATIONS_DIALOG = 'ai-conversations-modal';

// null: not loaded yet; what was shown stays while the list is loaded again. Kept twice: always current for the actions
// below, and as the signal the list is drawn from
let shown: Page | null = null;
const [page, setPage] = createSignal<Page | null>(null);
const show = (next: Page) => {
  shown = next;
  setPage(next);
};
const [failed, setFailed] = createSignal('');
/** What runs: a conversation being opened (its id), 'more', 'all' (being deleted). */
const [busy, setBusy] = createSignal('');
export { page as conversationPage, failed as conversationsFailed, busy as conversationsBusy };

const load = newestWins();
const fetchPage = (before = '') => apiJson<Page>(`/ai/conversations${before ? `?before=${encodeURIComponent(before)}` : ''}`);

export async function loadConversations() {
  const isNewest = load();
  setFailed('');
  try {
    const first = await fetchPage();
    if (isNewest()) show(first);
  } catch (err) {
    if (isNewest()) setFailed(errorMessage(err) || t('ai_conversations_failed', 'The conversations could not be loaded.'));
  }
}

/** Opens the list. */
export function showConversations() {
  openModal(CONVERSATIONS_DIALOG);
  void loadConversations();
}

// One thing at a time: a second tap while something runs does nothing
const alone = <T>(action: () => Promise<T>) => once('ai-conversations', action);

/** The next page: what the server has before the last one shown. */
export async function loadMoreConversations() {
  const before = shown?.conversations;
  if (!before?.length) return;
  await alone(async () => {
    const isNewest = load();
    setBusy('more');
    await attempt(async () => {
      const next = await fetchPage(before[before.length - 1].updatedAt);
      const known = new Set(before.map(entry => entry.id));
      if (isNewest()) show({ conversations: [...before, ...next.conversations.filter(entry => !known.has(entry.id))], more: next.more });
    }, errorMessage);
    setBusy('');
  });
}

function takeOut(id: string) {
  if (!shown) return;
  show({ ...shown, conversations: shown.conversations.filter(entry => entry.id !== id) });
  // The last one shown, but not the last one there is
  if (!shown.conversations.length && shown.more) void loadConversations();
}

/** Opens a conversation in the chat; the list stays until it is there. */
export async function pickConversation(entry: Conversation) {
  if (isOpenConversation(entry.id)) return closeModal(CONVERSATIONS_DIALOG);
  await alone(async () => {
    setBusy(entry.id);
    try {
      if (await openConversation(entry.id)) {
        closeModal(CONVERSATIONS_DIALOG);
        // The focus goes back to the clock on top of the chat, and the page with it: from there to the end
        requestAnimationFrame(aiChatToEnd);
      }
    } catch (err) {
      showToast(errorMessage(err), 'error');
      // Deleted on another device
      if (errorStatus(err) === 404) takeOut(entry.id);
    }
    setBusy('');
  });
}

export async function deleteConversation(entry: Conversation) {
  if (!confirmAction(t('ai_conversation_delete_confirm', 'Delete “{title}” with its pictures and files?', { title: conversationTitle(entry) }))) return;
  const forget = async () => {
    await apiJson(`/ai/conversations/${encodeURIComponent(entry.id)}`, 'DELETE').catch(err => {
      // Gone already: as it should be
      if (errorStatus(err) !== 404) throw err;
    });
    takeOut(entry.id);
    conversationDeleted(entry.id);
    showToast(t('ai_conversation_deleted', 'Conversation deleted'));
  };
  await alone(() => attempt(forget, errorMessage));
}

export async function deleteAllConversations() {
  if (!confirmAction(t('ai_conversations_delete_all_confirm', 'Delete all your conversations with the AI, with their pictures and files?'))) return;
  const forget = async () => {
    await apiJson('/ai/conversations', 'DELETE');
    show({ conversations: [], more: false });
    conversationDeleted();
    showToast(t('ai_conversations_deleted', 'All conversations deleted'));
  };
  await alone(() => attempt(forget, errorMessage, { setBusy: running => setBusy(running ? 'all' : '') }));
}

/** What a conversation is called in the list. */
export const conversationTitle = (entry: Conversation) => entry.title || t('ai_picture', 'Picture');

/** When it went on last: "Today, 14:05", "Yesterday, 09:12", "3 Nov", "12 Dec 2025". */
export function conversationTime(entry: Conversation): string {
  const then = new Date(entry.updatedAt);
  if (Number.isNaN(then.getTime())) return '';
  const day = daysAgo(then, new Date());
  if (day === 'today') return `${t('home_today', 'Today')}, ${timeText(then)}`;
  if (day === 'yesterday') return `${t('chat_yesterday', 'Yesterday')}, ${timeText(then)}`;
  return day === 'year' ? shortDayText(then) : intlFormatter(Intl.DateTimeFormat, { day: 'numeric', month: 'short', year: 'numeric' }).format(then);
}
