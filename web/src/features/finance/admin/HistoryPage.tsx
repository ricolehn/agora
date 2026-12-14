// The finances overview: the open requests, the cash balance, and the history of all bookings (newest first, grouped
// by day, 150 at a time, searchable). A booking opens with its details. Wide windows show the balance and the requests
// in a column beside the history.
import { For, Match, Show, Switch } from 'solid-js';
import { euro, formatDateFast, t } from '../../../app/i18n';
import { Button } from '../../../ui/Button';
import { SearchInput, Skeleton } from '../../../ui/feedback';
import { Icon } from '../../../ui/Icon';
import { RequestsCard } from './RequestsCard';
import { pendingRequests } from './requests';
import { openExportReport } from './report';
import {
  balance, historySearch, historyView, loadMoreHistory, setHistorySearch, transactionTotal, transactions, txColor, txSign,
  type Transaction
} from './state';
import { TransactionIcon, showTransactionDetails } from './TransactionDetailsDialog';
import { onActivateKey } from '../../../ui/keys';

const txDateLabel = (tx: Transaction) => (tx.date ? formatDateFast(tx.date) : t('no_date', 'No date'));

const TRANS_ITEM =
  'relative z-[2] mb-3 flex items-center justify-between rounded-2xl border border-hairline bg-surface p-4 text-95 shadow-card dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04),var(--shadow)]';

function TransactionRow(props: { tx: Transaction }) {
  const open = () => showTransactionDetails(props.tx.id, props.tx.type);
  return (
    <div
      class={[
        TRANS_ITEM,
        'cursor-pointer transition-[transform,opacity,box-shadow,background-color,border-color,color] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]',
        // A quiet lift on devices that hover, an honest press everywhere
        '[@media(hover:hover)]:transition-[transform,box-shadow,border-color,background-color] [@media(hover:hover)]:duration-250 [@media(hover:hover)]:ease-app',
        'hover:-translate-y-px hover:shadow-card-md active:scale-[0.985] active:duration-100',
        // The browser lays out only the rows on screen: back on the tab the kept list (up to 150 rows and more) shows
        // in the first frame after the tap instead of holding it up. Until a row was drawn once its content counts as
        // 40px high (the picture; padding and border come on top: 74px, as a drawn row), so scrolling does not jump
        '[content-visibility:auto] [contain-intrinsic-height:auto_40px]'
      ]}
      role="button"
      tabindex="0"
      onClick={open}
      onKeyDown={e => onActivateKey(e, () => open())}
    >
      <div class="flex min-w-0 flex-1 items-center">
        <TransactionIcon tx={props.tx} class="mr-4" />
        <div class="flex min-w-0 flex-1 flex-col">
          <span class="truncate font-semibold">{props.tx.who}</span>
          <Show when={props.tx.description?.trim() || props.tx.receipt}>
            <div class="mt-1 flex min-w-0 items-center text-80 text-text-secondary">
              <Show when={props.tx.description?.trim()}>
                <span class="min-w-0 truncate">{props.tx.description}</span>
              </Show>
              <Show when={props.tx.receipt}>
                <span class="ml-1.5 inline-flex shrink-0 items-center align-[-2px] text-primary opacity-85" title={t('report_receipt_attached', 'Receipt attached')}>
                  <Icon name="paperclip" size={14} strokeWidth={2.2} />
                </span>
              </Show>
            </div>
          </Show>
        </div>
      </div>
      <div class="ml-3 flex shrink-0 items-center">
        <div class={['text-110 font-bold tracking-[-0.01em]', txColor(props.tx)]}>
          {txSign(props.tx)}
          {euro(props.tx.amount)}
        </div>
      </div>
    </div>
  );
}

function SkeletonRows() {
  return (
    <For each={Array.from({ length: 15 })}>
      {() => (
        <div class={[TRANS_ITEM, 'pointer-events-none']}>
          <div class="flex flex-1 items-center">
            <Skeleton class="mr-4 size-10 shrink-0 rounded-full" />
            <div class="flex min-w-0 flex-1 flex-col gap-1.5">
              <Skeleton class="h-4 w-[140px]" />
              <Skeleton class="mt-1 h-3 w-[100px]" />
            </div>
          </div>
          <Skeleton class="h-[18px] w-[70px]" />
        </div>
      )}
    </For>
  );
}

function TransactionList() {
  const list = () => transactions() || [];
  return (
    <Switch>
      <Match when={historyView() === 'skeleton'}>
        <SkeletonRows />
      </Match>
      <Match when={historyView() === 'error'}>
        <div class="px-5 py-[30px] text-center text-danger">{t('error_loading_transactions', 'Error loading transactions.')}</div>
      </Match>
      <Match when={!list().length}>
        <div class="px-5 py-[30px] text-center text-text-secondary">{t('no_transactions', 'No transactions found.')}</div>
      </Match>
      <Match when={list().length}>
        {/* By kind and id: a live update loads the list anew (fresh objects for the same bookings), which rebuilt every
            row and took the keyboard focus away (the previous app left the history alone on live updates) */}
        <For each={list()} keyed={tx => `${tx.type}:${tx.id}`}>
          {(tx, i) => (
            <>
              <Show when={i() === 0 || txDateLabel(list()[i() - 1]) !== txDateLabel(tx())}>
                <div class={['mb-2 ml-2.5 text-90 font-bold tracking-[0.5px] text-text-secondary uppercase', i() === 0 ? 'mt-0' : 'mt-5']}>
                  {txDateLabel(tx())}
                </div>
              </Show>
              <TransactionRow tx={tx()} />
            </>
          )}
        </For>
        <Show when={list().length < transactionTotal()}>
          <div class="p-5 text-center">
            <div class="mb-3 text-85 text-text-secondary">
              {t('showing_transactions_count', 'Showing {count} of {total} transactions.', { count: list().length, total: transactionTotal() })}
            </div>
            <Button variant="secondary" onClick={loadMoreHistory}>
              {t('load_more_btn', 'Load more...')}
            </Button>
          </div>
        </Show>
      </Match>
    </Switch>
  );
}

/** The cash balance on the lagoon gradient, with two soft circles. */
function BalanceHero() {
  return (
    <div
      class={[
        'relative mb-[25px] cursor-default overflow-hidden rounded-[28px] bg-gradient-primary px-6 py-5 text-center text-white transition-transform duration-200 active:scale-[0.98]',
        'shadow-[0_1px_2px_rgba(48,38,26,0.08),0_12px_28px_-16px_rgba(48,38,26,0.35)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.4),0_14px_30px_-16px_rgba(0,0,0,0.75)]',
        "before:absolute before:-top-[50px] before:-left-[50px] before:size-[150px] before:rounded-full before:bg-white/10 before:content-['']",
        "after:absolute after:-right-5 after:-bottom-5 after:size-[100px] after:rounded-full after:bg-white/15 after:content-['']"
      ]}
    >
      <span class="mb-3 inline-block rounded-[20px] bg-black/15 px-3.5 py-1.5 text-75 font-bold tracking-[0.08em] uppercase backdrop-blur-[6px]">
        {t('total_balance', 'Total Balance')}
      </span>
      <div class="mb-1.5 text-[2.8rem] leading-[1.1] font-extrabold tracking-[-0.03em] text-white tabular-nums">{euro(balance() ?? 0)}</div>
    </div>
  );
}

export function HistoryPage() {
  return (
    <div class="wide:grid wide:grid-cols-[minmax(0,1fr)_340px] wide:items-start wide:gap-x-8">
      {/* Beside the history: the balance on top, the requests under it, in reach while the history scrolls */}
      <div class="flex flex-col wide:sticky wide:top-0 wide:col-start-2 wide:row-start-1 wide:-m-2 wide:max-h-[calc(100dvh-var(--desktop-page-top)-100px)] wide:overflow-y-auto wide:p-2">
        <Show when={pendingRequests().length}>
          <div id="admin-requests-inline" class="mb-5 wide:order-last">
            <RequestsCard context="fin" items={pendingRequests()} total={pendingRequests().length} />
          </div>
        </Show>
        <BalanceHero />
      </div>
      <div class="wide:col-start-1 wide:row-start-1">
        <div class="mb-5 flex items-center justify-between">
          <h2 class="text-120 font-extrabold">{t('nav_history', 'History')}</h2>
          <Button id="btn-open-export-report" variant="secondary" size="small" class="gap-1.5" onClick={() => void openExportReport()}>
            <Icon name="document" size={16} />
            <span>{t('btn_create_report', 'Create Report')}</span>
          </Button>
        </div>
        <SearchInput
          id="history-search"
          class="mb-[15px]"
          value={historySearch()}
          onInput={setHistorySearch}
          placeholder={t('search_placeholder', 'Search...')}
        />
        <div id="history-page-list">
          <TransactionList />
        </div>
      </div>
    </div>
  );
}

