// Pictures and PDFs in the chat (DRAGON BONE CATACOMBS): the ones attached to the question being written, above its
// text, and those of the messages. files.ts keeps, sends and fetches them.
import { For, Show, createSignal, onSettled } from 'solid-js';
import { t, uiLocale } from '../../app/i18n';
import { formatSize } from '../../lib/media';
import { Spinner } from '../../ui/feedback';
import { Icon } from '../../ui/Icon';
import { showReceiptImage } from '../finance/admin/api';
import { attached, chatFileUrl, isPdf, loadChatFile, openChatPdf, removeAttached, type AttachedFile, type ChatFile } from './files';

// Its sign and "PDF" say what it is
const pdfName = (name: string) => name.replace(/(?!^)\.pdf$/i, '');

/** A PDF's sign, in the warm red PDFs have everywhere. */
function PdfSign(props: { class?: string }) {
  return (
    <span class={['inline-flex shrink-0 items-center justify-center rounded-xl bg-[rgba(220,76,62,0.12)] text-[#c8402f] dark:bg-[rgba(240,120,105,0.18)] dark:text-[#f19a8c]', props.class]}>
      <Icon name="fileText" size={18} />
    </span>
  );
}

/** A file above the text: pale, with a ring turning around its ✕, while it is on its way. */
function AttachedTile(props: { file: AttachedFile }) {
  const waiting = () => !props.file.stored;
  const content = () => ['transition-opacity duration-300', { 'opacity-45': waiting() }];
  return (
    <div
      class={[
        'relative flex h-14 animate-[aiChatFadeIn_0.2s_var(--ease)] items-center overflow-hidden rounded-2xl border border-hairline bg-surface-alt',
        props.file.kind === 'pdf' ? 'max-w-[230px] min-w-[140px] pr-9 pl-2' : 'w-14 shrink-0 justify-center'
      ]}
      role="listitem"
      aria-label={props.file.name}
      aria-busy={waiting() ? 'true' : undefined}
    >
      <Show when={props.file.kind === 'pdf'} fallback={<Show when={props.file.url}>{url => <img src={url()} alt="" class={['size-full object-cover', content()]} />}</Show>}>
        <span class={['flex min-w-0 items-center gap-2.5', content()]}>
          <PdfSign class="size-9" />
          <span class="truncate text-80 font-semibold text-text">{pdfName(props.file.name)}</span>
        </span>
      </Show>
      <button
        type="button"
        class="absolute top-[5px] right-[5px] inline-flex size-5 items-center justify-center rounded-full border-0 bg-[rgba(20,16,12,0.62)] p-0 text-white transition-colors duration-150 before:absolute before:-inset-2 before:content-[''] hover:bg-[rgba(20,16,12,0.85)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
        aria-label={t('ai_file_remove', 'Remove {name}', { name: props.file.name })}
        title={t('btn_remove', 'Remove')}
        onClick={() => removeAttached(props.file.key)}
      >
        <Show when={waiting()}>
          <span class="pointer-events-none absolute -inset-[3px] animate-[spin_0.9s_linear_infinite] rounded-full border-2 border-[rgba(var(--brand-rgb),0.22)] border-t-primary" />
        </Show>
        <Icon name="x" size={11} strokeWidth={3} />
      </button>
    </div>
  );
}

/** The files that go along with the question being written: in one row above its text (it scrolls when there are many). */
export function AttachedFiles() {
  return (
    <Show when={attached().length}>
      <div class="mb-1 flex gap-2 overflow-x-auto px-1 pt-1 pb-1 [scrollbar-width:none]" role="list" aria-label={t('ai_files', 'Attached files')}>
        <For each={attached()} keyed={file => file.key}>
          {file => <AttachedTile file={file()} />}
        </For>
      </div>
    </Show>
  );
}

/** A picture of a message: a square of its middle, a tap opens the whole picture. It loads once it comes into sight. */
function MessagePicture(props: { file: ChatFile; large: boolean }) {
  let box!: HTMLButtonElement;
  const [fetched, setFetched] = createSignal('');
  const [failed, setFailed] = createSignal(false);
  const url = () => chatFileUrl(props.file) || fetched();
  const load = () => {
    setFailed(false);
    loadChatFile(props.file).then(
      address => setFetched(address),
      () => setFailed(true)
    );
  };
  onSettled(() => {
    if (chatFileUrl(props.file)) return undefined;
    const observer = new IntersectionObserver(
      seen => {
        if (!seen.some(entry => entry.isIntersecting)) return;
        observer.disconnect();
        load();
      },
      { rootMargin: '400px' }
    );
    observer.observe(box);
    return () => observer.disconnect();
  });
  return (
    <button
      ref={box}
      type="button"
      class={[
        'flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[18px] border border-hairline bg-surface-alt p-0 text-text-secondary transition-transform duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
        props.large ? 'size-[200px]' : 'size-[104px]'
      ]}
      aria-label={props.file.name}
      title={failed() ? t('ai_file_gone', 'The file could not be opened.') : props.file.name}
      onClick={() => (url() ? showReceiptImage(t('ai_picture', 'Picture'), url(), props.file.name) : failed() && load())}
    >
      <Show when={url()} fallback={<Show when={failed()} fallback={<Spinner size={24} stroke={3} class="mb-0 before:hidden after:hidden" />}><Icon name="picture" size={26} strokeWidth={1.6} /></Show>}>
        {address => <img src={address()} alt="" class="size-full object-cover" />}
      </Show>
    </button>
  );
}

function MessagePdf(props: { file: ChatFile }) {
  return (
    <button
      type="button"
      class="flex max-w-full cursor-pointer items-center gap-2.5 rounded-[18px] border border-hairline bg-surface py-2 pr-4 pl-2 text-left text-text shadow-card transition-transform duration-150 hover:bg-surface-alt active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      title={t('media_open', 'Open')}
      onClick={() => void openChatPdf(props.file)}
    >
      <PdfSign class="size-10" />
      <span class="flex min-w-0 flex-col">
        <span class="truncate text-88 font-semibold">{pdfName(props.file.name)}</span>
        <span class="text-75 text-text-secondary">{`PDF · ${formatSize(props.file.size, uiLocale())}`}</span>
      </span>
    </button>
  );
}

/** The files of a question, above its words: the pictures side by side, the PDFs below them. */
export function MessageFiles(props: { files: ChatFile[] }) {
  const pictures = () => props.files.filter(file => !isPdf(file));
  const pdfs = () => props.files.filter(isPdf);
  return (
    <>
      <Show when={pictures().length}>
        <div class="flex flex-wrap justify-end gap-1.5">
          <For each={pictures()}>{file => <MessagePicture file={file} large={pictures().length === 1} />}</For>
        </div>
      </Show>
      <For each={pdfs()}>{file => <MessagePdf file={file} />}</For>
    </>
  );
}
