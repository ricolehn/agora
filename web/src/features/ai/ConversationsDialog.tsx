// The stored conversations (DRAGON BONE CATACOMBS), behind the clock of the chat's header: each opens in the chat again.
import { For, Show } from 'solid-js';
import { t } from '../../app/i18n';
import { Button } from '../../ui/Button';
import { Spinner } from '../../ui/feedback';
import { Icon } from '../../ui/Icon';
import { Modal } from '../../ui/Modal';
import { conversation } from './chat';
import {
  CONVERSATIONS_DIALOG, conversationPage, conversationTime, conversationTitle, conversationsBusy, conversationsFailed, deleteAllConversations,
  deleteConversation, loadConversations, loadMoreConversations, pickConversation, type Conversation
} from './conversations';

function ConversationRow(props: { entry: Conversation }) {
  const isOpen = () => conversation() === props.entry.id;
  return (
    <div
      class={[
        'group/row flex items-center rounded-[14px] transition-colors duration-150',
        isOpen() ? 'bg-[color-mix(in_srgb,var(--brand)_11%,var(--surface))]' : 'hover:bg-surface-alt'
      ]}
      role="listitem"
    >
      <button
        type="button"
        class="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 rounded-[14px] border-0 bg-transparent py-2.5 pr-1 pl-3 text-left text-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        aria-current={isOpen() ? 'true' : undefined}
        onClick={() => void pickConversation(props.entry)}
      >
        <span class="line-clamp-3 text-92 leading-[1.35] font-[550] [overflow-wrap:anywhere]">{conversationTitle(props.entry)}</span>
        <span class="text-75 text-text-secondary">{conversationTime(props.entry)}</span>
      </button>
      <Show
        when={conversationsBusy() !== props.entry.id}
        fallback={
          <span class="mr-1.5 inline-flex size-9 shrink-0 items-center justify-center">
            <Spinner size={18} stroke={3} class="mb-0 before:hidden after:hidden" />
          </span>
        }
      >
        <button
          type="button"
          class="mr-1.5 inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-text-secondary opacity-70 transition-[color,opacity,background-color] duration-150 hover:bg-[rgba(239,68,68,0.1)] hover:text-danger hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary"
          aria-label={t('ai_conversation_delete', 'Delete “{title}”', { title: conversationTitle(props.entry) })}
          title={t('btn_delete', 'Delete')}
          onClick={() => void deleteConversation(props.entry)}
        >
          <Icon name="trash" size={16} />
        </button>
      </Show>
    </div>
  );
}

const Note = (props: { title: string; text?: string }) => (
  <div class="flex flex-col items-center gap-1 px-4 py-9 text-center">
    <span class="text-95 font-[650] text-text">{props.title}</span>
    <span class="max-w-[300px] text-85 leading-[1.5] text-text-secondary empty:hidden">{props.text}</span>
  </div>
);

export function ConversationsDialog() {
  const entries = () => conversationPage()?.conversations ?? [];
  return (
    <Modal
      id={CONVERSATIONS_DIALOG}
      title={t('ai_conversations', 'Conversations')}
      subtitle={t('ai_conversations_private', 'Only you can see them')}
      icon={<Icon name="clock" size={18} strokeWidth={2.2} />}
      iconClass="bg-[color-mix(in_srgb,#2d6a62_12%,var(--surface))] text-[#2d625b] dark:bg-[color-mix(in_srgb,#2d6a62_30%,var(--surface))] dark:text-[#8fc2b9]"
      maxWidth="460px"
      bodyClass="gap-0.5 px-2 pt-2 pb-2.5"
      footer={
        entries().length ? (
          <button
            type="button"
            class="mr-auto cursor-pointer rounded-full border-0 bg-transparent px-1.5 py-1.5 text-85 font-semibold text-danger disabled:cursor-default disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-primary"
            disabled={conversationsBusy() === 'all'}
            onClick={() => void deleteAllConversations()}
          >
            {t('ai_conversations_delete_all', 'Delete all')}
          </button>
        ) : undefined
      }
    >
      <Show
        when={!conversationsFailed()}
        fallback={
          <>
            <Note title={conversationsFailed()} />
            <Button variant="secondary" size="small" class="mx-auto mb-4" onClick={() => void loadConversations()}>
              {t('btn_retry', 'Try again')}
            </Button>
          </>
        }
      >
        <Show when={conversationPage()} fallback={<Spinner size={34} stroke={3} class="mx-auto my-10 before:hidden after:hidden" />}>
          <Show
            when={entries().length}
            fallback={<Note title={t('ai_conversations_empty', 'No conversations yet')} text={t('ai_conversations_empty_desc', 'What you talk about with the AI is kept here, so you can go on with it later.')} />}
          >
            <div class="flex flex-col gap-0.5" role="list">
              <For each={entries()} keyed={entry => entry.id}>
                {entry => <ConversationRow entry={entry()} />}
              </For>
            </div>
            <Show when={conversationPage()?.more}>
              <Button variant="secondary" size="small" class="mx-auto mt-2 mb-1" busy={conversationsBusy() === 'more'} onClick={() => void loadMoreConversations()}>
                {t('ai_steps_more', 'Show more')}
              </Button>
            </Show>
          </Show>
        </Show>
      </Show>
    </Modal>
  );
}
