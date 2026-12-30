// The pictures and PDFs of the chat (DRAGON BONE CATACOMBS). A file for the question being written - chosen, pasted or
// dropped onto the chat - goes to the server right away and waits there for its question (never sent, it goes after a
// day); a picture goes out as a JPEG of a sensible size. A file of a message shows from this browser when it was just
// sent, else it is fetched with the session once it comes into sight.
import { createSignal } from 'solid-js';
import { API, api, errorMessage, fetchWithAuth, type ErrorAnswer } from '../../app/api';
import { t, uiLocale } from '../../app/i18n';
import { aiFileLimits } from '../../app/session';
import { showToast } from '../../app/toast';
import { compressImage, convertHeic, toFormData } from '../../app/util';
import { aiFileKind, type AiFileKind, type AiFileLimits } from '../../lib/aiFiles';
import { formatSize } from '../../lib/media';

/** A file of a message, as the server knows it. */
export interface ChatFile {
  id: string;
  name: string;
  type: string;
  size: number;
}
/** A file of the question being written. */
export interface AttachedFile {
  key: number;
  name: string;
  kind: AiFileKind;
  /** Its content as an object URL ('' while the picture is still being prepared). */
  url: string;
  /** null: still on its way to the server. */
  stored: ChatFile | null;
}

export const isPdf = (file: { type: string }) => file.type === 'application/pdf';

// The AI services look at a picture with at most this many pixels on its longer side: a receipt stays readable down to
// its small print, and a photo is sent within seconds
const PICTURE_SIDE = 2576;
const PICTURE_QUALITY = 0.85;

// --- The files of the question being written --------------------------------------------------------------------------

// Kept twice, like the stack of dialogs (app/modals.ts): a plain list, always current, and the signal the page shows
let list: AttachedFile[] = [];
const [attached, setAttached] = createSignal<AttachedFile[]>([]);
export { attached };
const put = (next: AttachedFile[]) => {
  list = next;
  setAttached(next);
};
const change = (key: number, fields: Partial<AttachedFile>) => put(list.map(file => (file.key === key ? { ...file, ...fields } : file)));

let keys = 0;
// The files on their way: taken off, their upload stops
const uploads = new Map<number, AbortController>();

/** A file is still on its way: the question waits for it. */
export const filesOnTheWay = () => attached().some(file => !file.stored);

const kindText = (limits: AiFileLimits) =>
  !limits.pdf
    ? t('ai_files_only_pictures', 'Only pictures can be attached.')
    : !limits.images
      ? t('ai_files_only_pdf', 'Only PDF files can be attached.')
      : t('ai_files_kinds', 'Only pictures and PDF files can be attached.');
const taken = (limits: AiFileLimits, kind: AiFileKind | null) => (kind === 'image' ? limits.images : kind === 'pdf' && limits.pdf);

/** The files of [chosen] that the chat takes (of a clipboard or a drag: none means it is not for the chat). */
export function chatFilesOf(chosen: FileList | null | undefined): File[] {
  const limits = aiFileLimits();
  return limits ? [...(chosen ?? [])].filter(file => taken(limits, aiFileKind(file))) : [];
}

/** Attaches [chosen] to the question being written; says which ones do not go along and why. */
export async function attachFiles(chosen: Iterable<File> | null | undefined) {
  const limits = aiFileLimits();
  const files = [...(chosen ?? [])];
  if (!limits || !files.length) return;
  const fitting = files.filter(file => taken(limits, aiFileKind(file)));
  const room = Math.max(0, limits.perQuestion - list.length);
  if (fitting.length < files.length) showToast(kindText(limits), 'error');
  else if (fitting.length > room) showToast(t('ai_files_too_many', 'At most {n} files per question.', { n: limits.perQuestion }), 'info');
  await Promise.all(fitting.slice(0, room).map(file => attach(file, aiFileKind(file)!, limits)));
}

/** What goes out of a picture: a JPEG, turned the right way, without the place it was taken. */
async function pictureToSend(file: File): Promise<File> {
  try {
    return await compressImage((await convertHeic(file, 0.9)) as File, PICTURE_QUALITY, PICTURE_SIDE);
  } catch (err) {
    console.warn('The picture could not be opened:', err);
    throw new Error(t('ai_picture_unreadable', 'The picture “{name}” cannot be opened.', { name: file.name }));
  }
}

/** Why [file] does not go along ('' when it does): too large by itself, or with the others. */
function sizeProblem(key: number, file: File, kind: AiFileKind, limits: AiFileLimits): string {
  const most = kind === 'pdf' ? limits.pdfBytes : limits.imageBytes;
  if (file.size > most) return t('ai_file_too_large', '“{name}” is too large (at most {size}).', { name: file.name, size: formatSize(most, uiLocale()) });
  const others = list.reduce((sum, other) => sum + (other.key !== key ? (other.stored?.size ?? 0) : 0), 0);
  if (others + file.size <= limits.totalBytes) return '';
  return t('ai_files_too_large', 'The files are too large together (at most {size}).', { size: formatSize(limits.totalBytes, uiLocale()) });
}

async function upload(file: File, signal: AbortSignal): Promise<ChatFile> {
  const res = await fetchWithAuth(`${API}/ai/files`, { method: 'POST', body: toFormData({ file }), signal }).catch(err => {
    throw signal.aborted ? err : new Error(t('error_connection', 'Connection error'));
  });
  const answer = (await res.json().catch(() => ({}))) as ChatFile & ErrorAnswer;
  if (!res.ok) throw new Error(answer.error || t('ai_file_failed', 'The file could not be attached.'));
  return { id: answer.id, name: answer.name, type: answer.type, size: answer.size };
}

async function attach(file: File, kind: AiFileKind, limits: AiFileLimits) {
  const key = ++keys;
  const controller = new AbortController();
  uploads.set(key, controller);
  put([...list, { key, name: file.name, kind, url: '', stored: null }]);
  try {
    const ready = kind === 'pdf' ? file : await pictureToSend(file);
    if (controller.signal.aborted) return;
    const problem = sizeProblem(key, ready, kind, limits);
    if (problem) throw new Error(problem);
    const url = URL.createObjectURL(ready);
    change(key, { url });
    const stored = await upload(ready, controller.signal);
    if (controller.signal.aborted) return;
    urls.set(stored.id, url);
    change(key, { stored });
  } catch (err) {
    // Taken off meanwhile: nothing to say
    if (controller.signal.aborted) return;
    takeOff(key);
    showToast(errorMessage(err), 'error');
  } finally {
    uploads.delete(key);
  }
}

function takeOff(key: number): AttachedFile | undefined {
  const file = list.find(entry => entry.key === key);
  if (!file) return undefined;
  put(list.filter(entry => entry.key !== key));
  // A question that failed still shows it in the chat
  if (file.url && !(file.stored && inChat.has(file.stored.id))) {
    URL.revokeObjectURL(file.url);
    if (file.stored) urls.delete(file.stored.id);
  }
  return file;
}

/** Takes a file off the question again (the server forgets it, too). */
export function removeAttached(key: number) {
  uploads.get(key)?.abort();
  const stored = takeOff(key)?.stored;
  if (stored) void api(`/ai/files/${encodeURIComponent(stored.id)}`, 'DELETE').catch(() => {});
}

/** The question goes out with its files: they are in the chat now, the row above the text field is empty again. */
export function sendAttached(): ChatFile[] {
  const files = list.flatMap(file => (file.stored ? [file.stored] : []));
  for (const file of files) inChat.add(file.id);
  put([]);
  return files;
}

/** The question failed: its files are back above the text field, to be sent again (or taken off). */
export function giveBackFiles(files: ChatFile[]) {
  const back = files.map((stored): AttachedFile => ({ key: ++keys, name: stored.name, kind: isPdf(stored) ? 'pdf' : 'image', url: urls.get(stored.id) ?? '', stored }));
  put([...back, ...list].slice(0, Math.max(aiFileLimits()?.perQuestion ?? 0, back.length)));
}

/** The model turned out not to read a kind of file: the question goes on without those. */
export function dropUnreadable() {
  const limits = aiFileLimits();
  for (const file of list) if (!limits || !taken(limits, file.kind)) removeAttached(file.key);
}

// --- The files of the messages ----------------------------------------------------------------------------------------

// The content of a file as an object URL, by its id: of files just attached, and of those fetched
const urls = new Map<string, string>();
const fetching = new Map<string, Promise<string>>();
// The files a message of the open chat shows
const inChat = new Set<string>();

/** The content of a message's file ('' while this browser does not have it). */
export const chatFileUrl = (file: ChatFile): string => urls.get(file.id) ?? '';

/** Fetches the content of a message's file (once), with the session. */
export function loadChatFile(file: ChatFile): Promise<string> {
  const known = chatFileUrl(file);
  if (known) return Promise.resolve(known);
  let request = fetching.get(file.id);
  if (!request) {
    request = (async () => {
      const res = await api(`/ai/files/${encodeURIComponent(file.id)}`);
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as ErrorAnswer).error || `HTTP ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      urls.set(file.id, url);
      inChat.add(file.id);
      return url;
    })().finally(() => fetching.delete(file.id));
    fetching.set(file.id, request);
  }
  return request;
}

/** The chat is emptied: its files are released, except those that still wait above the text field. */
export function releaseChatFiles() {
  const waiting = new Set(list.map(file => file.stored?.id));
  for (const id of inChat) {
    const url = urls.get(id);
    if (!url || waiting.has(id)) continue;
    URL.revokeObjectURL(url);
    urls.delete(id);
  }
  inChat.clear();
}

/** Opens a message's PDF in a tab of its own - at once, with the tap (later, browsers block it): it fills when the file
 *  is there. */
export async function openChatPdf(file: ChatFile) {
  const tab = window.open(chatFileUrl(file), '_blank');
  if (tab && chatFileUrl(file)) return;
  try {
    const url = await loadChatFile(file);
    if (tab) tab.location.href = url;
    // No tab (an installed app on some phones): the file is saved instead
    else Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
  } catch (err) {
    tab?.close();
    showToast(errorMessage(err) || t('ai_file_gone', 'The file could not be opened.'), 'error');
  }
}
