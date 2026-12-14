// The message field of a chat (a mentoring conversation, the AI chat): one line that grows with its text, then
// scrolls. With a mouse and a keyboard Enter sends and Shift+Enter makes a new line, as in every desktop messenger;
// touch keyboards keep Enter for the new line. Ctrl+Enter (⌘+Enter) sends everywhere. How the field looks is each
// chat's own.
import { t } from '../app/i18n';

/** The field's height for its text: one line (24px) up to 110px. */
export function fitChatInput(input: HTMLTextAreaElement | undefined) {
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = `${Math.max(24, Math.min(input.scrollHeight, 110))}px`;
}

/** A mouse and no touch screen: Enter sends. */
const enterSends = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;

/** From the field's onKeyDown: runs [send] for the keys that send (not while a word is still being composed); true
 *  when it did. */
export function onChatInputKey(e: KeyboardEvent, send: () => unknown): boolean {
  if (e.key !== 'Enter' || e.isComposing) return false;
  if (!(e.ctrlKey || e.metaKey || (enterSends() && !e.shiftKey))) return false;
  e.preventDefault();
  send();
  return true;
}

/** The field's tooltip: how to send. */
export const chatInputHint = () =>
  enterSends() ? t('chat_enter_hint_desktop', 'Enter to send, Shift+Enter for a new line') : t('chat_enter_hint', 'Enter for new line, Ctrl+Enter to send');
