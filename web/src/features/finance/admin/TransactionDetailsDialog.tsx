// A booking of the history at a glance (transaction-details-modal): picture, name and amount with the kind and the day,
// the actions as small round buttons, the other facts folded under "Details", the receipts as previews at the foot.
import type { JSX } from '@solidjs/web';
import { Show, createSignal } from 'solid-js';
import { people, users } from '../../../app/data';
import { euro, formatDateFast, longDayText, t } from '../../../app/i18n';
import { closeModal, openModal } from '../../../app/modals';
import { canManageFinances } from '../../../app/session';
import { showToast } from '../../../app/toast';
import { copyText, fullName, parseReceipts } from '../../../app/util';
import { Avatar } from '../../../ui/Avatar';
import { Icon, type IconName } from '../../../ui/Icon';
import { CloseButton, Modal } from '../../../ui/Modal';
import { deleteBooking, openEditPayment } from './EditPaymentDialog';
import { ReceiptStrip, openReceiptFile, useReceiptUrls } from './Receipts';
import { setOpenPersonId, setPeopleSearch, switchFinanceSubpage, transactions, txColor, txSign, type Transaction } from './state';

const DIALOG = 'transaction-details-modal';
const typeName = (type: string) =>
  ({ exp: t('action_expense', 'Expense'), don: t('btn_add_donation', 'Donation'), pay: t('action_payment', 'Payment') })[type];

const TX_ICONS: Record<string, IconName> = { pay: 'person', don: 'heart', exp: 'dollar' };
const TX_TINTS: Record<string, string> = {
  pay: 'bg-[rgba(16,185,129,0.15)] text-success',
  don: 'bg-[rgba(139,92,246,0.15)] text-[#8b5cf6]',
  exp: 'bg-[rgba(239,68,68,0.15)] text-danger'
};

// Expenses only store the issuer's name: the account behind it, for the profile picture
function uidForName(name: unknown): string | null {
  const wanted = String(name || '').trim().toLowerCase();
  if (!wanted) return null;
  const person = people().find(p => p.uid && String(p.name || '').trim().toLowerCase() === wanted);
  if (person) return person.uid!;
  const account = users().find(u => String(fullName(u) || '').trim().toLowerCase() === wanted);
  return account ? account.uid || account.id || null : null;
}
const txAvatarUid = (tx: Transaction) => (tx.type === 'pay' ? tx.personUid : tx.type === 'exp' ? uidForName(tx.who) : null) || null;

/** The round symbol of a booking: the person's picture (initials without one), else the symbol of its kind; size in px. */
export function TransactionIcon(props: { tx: Transaction; size?: number; class?: string }) {
  const kind = () => (TX_ICONS[props.tx.type] ? props.tx.type : 'exp');
  const size = () => props.size ?? 40;
  const box = () => ({ width: `${size()}px`, height: `${size()}px` });
  return (
    <Show
      when={txAvatarUid(props.tx)}
      fallback={
        <div class={['flex shrink-0 items-center justify-center rounded-full', TX_TINTS[kind()], props.class]} style={box()}>
          <Icon name={TX_ICONS[kind()]} size={size() / 2} />
        </div>
      }
    >
      {uid => (
        <div class={['relative shrink-0', props.class]} style={box()}>
          <Avatar uid={uid()} name={props.tx.who} size={size()} />
          {/* Expenses keep a small red badge on the picture, so they stay recognisable at a glance */}
          <Show when={props.tx.type === 'exp'}>
            <span class="absolute -right-[3px] -bottom-[3px] flex size-[45%] items-center justify-center rounded-full border-2 border-surface bg-danger text-white">
              <Icon name="dollar" size={size() / 4} strokeWidth={2.8} />
            </span>
          </Show>
        </div>
      )}
    </Show>
  );
}

const [shown, setShown] = createSignal<Transaction | null>(null);

// The kinds as the history lists them; other parts may name them in full
const KIND_IDS: Record<string, string> = { payment: 'pay', donation: 'don', expense: 'exp' };

/** Opens a booked entry of the history with its details; type: pay | don | exp (or payment | donation | expense). */
export function showTransactionDetails(id: string, kind: string) {
  const type = KIND_IDS[kind] || kind;
  const tx = transactions()?.find(x => String(x.id) === String(id));
  if (!tx || !typeName(type)) return;
  setShown(tx);
  openModal(DIALOG);
}

/** Closes the details, then does [next] with their booking (another dialog, another page). */
function closeThen(next: (tx: Transaction) => void) {
  const tx = shown();
  closeModal(DIALOG);
  if (tx) setTimeout(() => next(tx), 50);
}

/** The member of a payment in the member list, their card open. */
function openMember(tx: Transaction) {
  switchFinanceSubpage('members');
  setPeopleSearch(tx.personName || tx.who || '');
  setOpenPersonId(tx.personId!);
}

/** A small round action with its name below, sharing the row with the others. */
function SmallAction(props: { icon: IconName; label: string; tint: string; onClick: () => void }) {
  return (
    <button
      type="button"
      class="flex min-w-0 flex-1 cursor-pointer flex-col items-center gap-1 rounded-[14px] border-0 bg-transparent py-1 text-72 font-semibold text-text hover:bg-surface-alt focus-visible:shadow-ring focus-visible:outline-none"
      onClick={() => props.onClick()}
    >
      <span class={['flex size-10 items-center justify-center rounded-full border border-current/20 bg-current/10', props.tint]}>
        <Icon name={props.icon} size={19} />
      </span>
      <span class="max-w-full truncate">{props.label}</span>
    </button>
  );
}

/** A fact of the unfolded details, its name small above the value. */
function Fact(props: { label: string; children: JSX.Element }) {
  return (
    <div class="flex flex-col">
      <span class="text-78 text-text-secondary">{props.label}</span>
      <span class="text-90 font-semibold break-words whitespace-pre-wrap text-text">{props.children}</span>
    </div>
  );
}

function TransactionDetails(props: { tx: Transaction }) {
  const tx = () => props.tx;
  // A donation without a name is anonymous
  const name = () => (tx().type === 'don' ? tx().name : tx().who)?.trim() || t('details_anonymous', 'Anonymous');
  const note = () => (tx().description || tx().note || '').trim();
  const date = () => (tx().date ? formatDateFast(tx().date) : '');
  const amount = () => txSign(tx()) + euro(tx().amount);
  const files = () => parseReceipts(tx().receipt);
  const receipts = useReceiptUrls(files);
  const copy = async () => {
    const text = [typeName(tx().type), tx().type === 'don' ? tx().name : tx().who, amount(), date(), note()].filter(Boolean).join(' · ');
    if (await copyText(text)) showToast(t('booking_copied', 'Booking copied'));
  };
  return (
    <div class="flex min-h-0 flex-col gap-4 overflow-y-auto px-4 pt-5 pb-4">
      <div class="relative flex flex-col items-center px-10 text-center">
        <TransactionIcon tx={tx()} size={60} />
        <div id={`${DIALOG}-title`} class="mt-2 line-clamp-2 text-105 font-bold text-text">{name()}</div>
        <div class={['text-[1.9rem] leading-tight font-extrabold tracking-[-0.02em] tabular-nums', txColor(tx())]}>{amount()}</div>
        <div class="text-80 text-text-secondary">
          {[typeName(tx().type), date(), tx().isAuto && t('modal_standing_order', 'Standing Order')].filter(Boolean).join(' · ')}
        </div>
        <CloseButton class="absolute -top-2 right-0" onClick={() => closeModal(DIALOG)} />
      </div>
      <div class="flex">
        <Show when={canManageFinances()}>
          <SmallAction icon="edit" label={t('btn_edit', 'Edit')} tint="text-primary" onClick={() => closeThen(openEditPayment)} />
        </Show>
        <Show when={files().length}>
          <SmallAction
            icon="receipt"
            label={t('details_receipts', 'Receipts')}
            tint="text-warning"
            onClick={() => receipts().urls[0] && openReceiptFile(receipts().urls[0], files()[0])}
          />
        </Show>
        <Show when={tx().type === 'pay' && tx().personId}>
          <SmallAction icon="user" label={t('btn_add_person', 'Member')} tint="text-[#6366f1]" onClick={() => closeThen(openMember)} />
        </Show>
        <SmallAction icon="copy" label={t('copy_btn', 'Copy')} tint="text-text-secondary" onClick={() => void copy()} />
        <Show when={canManageFinances()}>
          <SmallAction icon="trash" label={t('btn_delete', 'Delete')} tint="text-danger" onClick={() => deleteBooking(tx())} />
        </Show>
      </div>
      {/* The other facts, folded; while folded the note peeks out */}
      <details class="group rounded-2xl border border-border-light">
        <summary class="flex cursor-pointer list-none items-center gap-2.5 px-3.5 py-3 select-none [&::-webkit-details-marker]:hidden">
          <span class="text-90 font-bold text-text">{t('modal_details_title', 'Details')}</span>
          <span class="min-w-0 flex-1 truncate text-80 text-text-secondary group-open:invisible">{note()}</span>
          <Icon name="chevronDown" size={16} class="shrink-0 text-text-secondary transition-transform duration-200 group-open:rotate-180" />
        </summary>
        <div class="mx-3.5 flex flex-col gap-2.5 border-t border-border-light pt-2.5 pb-3.5">
          <Fact label={t('modal_date', 'Date')}>{/^\d{4}-\d{2}-\d{2}$/.test(tx().date || '') ? longDayText(tx().date!) : date() || '-'}</Fact>
          <Fact label={{ pay: t('btn_add_person', 'Member'), don: t('details_donor', 'Donor'), exp: t('details_issued_by', 'Issued by') }[tx().type]}>{name()}</Fact>
          <Fact label={t('booking_as', 'Booked as')}>
            {tx().isAuto ? t('modal_standing_order', 'Standing Order') : t('booking_single', 'Single booking')}
          </Fact>
          <Show when={note()}>
            <Fact label={tx().type === 'pay' ? t('modal_note', 'Note') : t('details_description', 'Description')}>{note()}</Fact>
          </Show>
        </div>
      </details>
      <Show when={files().length}>
        <ReceiptStrip files={files()} receipts={receipts()} />
      </Show>
    </div>
  );
}

export function TransactionDetailsDialog() {
  return (
    <Modal id={DIALOG} plain closeOnBackdrop labelledBy={`${DIALOG}-title`}>
      <Show when={shown()}>{tx => <TransactionDetails tx={tx()} />}</Show>
    </Modal>
  );
}
