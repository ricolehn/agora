// The plan entry as one card, as in the Android app: a head that says what the entry is (a new one picks task or song),
// the card with its rows, and a footer whose buttons follow what the card holds ("Add & ask 2", "Save", "Done") or ask
// before something is deleted.
import { Show } from 'solid-js';
import { t } from '../../../app/i18n';
import { closeModal } from '../../../app/modals';
import { planWhoName } from '../../../lib/plan';
import { Button } from '../../../ui/Button';
import { DialogBodyContext } from '../../../ui/context';
import { CloseButton, Modal } from '../../../ui/Modal';
import {
  addEntry, busy, chosenSong, confirm, confirmed, deletion, dirty, editing, entryItem, entryName, entryPeople, isSong, name, pickedGroups, pickedPersons,
  saveEdit, setConfirm, type PlanConfirm
} from './entry';
import { EntryCard, SheetHead, WhatPart } from './PlanEntryParts';
import { PLAN_ENTRY_MODAL, programItemTitle } from './program';

const close = () => closeModal(PLAN_ENTRY_MODAL);

/** The other entries that keep the people of the one to delete. */
const staying = (action: PlanConfirm) => (action.kind === 'delete' && entryPeople().length ? deletion().sharing : []);

/** The question of the footer: "Delete “Coffee” with everyone asked for it?" An entry goes by its name in the plan, someone is taken off its task. */
function question(action: PlanConfirm) {
  if (action.kind === 'remove') {
    return t('plan_remove_confirm', 'Remove {name} from “{entry}”?', { name: planWhoName(action.duty) || t('details_person', 'Person'), entry: entryName() });
  }
  const item = entryItem();
  const name = item ? programItemTitle(item) : entryName();
  return entryPeople().length && !staying(action).length
    ? t('plan_delete_confirm', 'Delete “{name}” with everyone asked for it?', { name })
    : t('plan_delete_confirm_only', 'Delete “{name}”?', { name });
}

/** Who stays all the same: "Everyone on it stays for “Joy to the world”." ('' when nobody does) */
function whoStays(action: PlanConfirm) {
  const others = staying(action);
  if (others.length === 1) return t('plan_delete_stays', 'Everyone on it stays for “{name}”.', { name: programItemTitle(others[0]) });
  return others.length ? t('plan_delete_stays_many', 'Everyone on it stays for {count} other entries.', { count: others.length }) : '';
}

function Footer() {
  // A new entry is ready with its name (or its song); the button says what adding does
  const ready = () => (isSong() ? !!chosenSong() : !!name().trim());
  const addLabel = () => {
    const persons = pickedPersons();
    if (persons > 1) return t('plan_add_ask_many', 'Add & ask {count}', { count: persons });
    if (persons === 1) return t('plan_add_ask_one', 'Add & ask');
    return pickedGroups().length ? t('plan_add_assign', 'Add & assign') : t('plan_add', 'Add');
  };
  return (
    <div id="plan-entry-footer" class="flex shrink-0 flex-col border-t border-[rgba(0,0,0,0.06)] bg-surface-alt px-5 pt-3.5 pb-4 dark:border-white/8">
      <Show
        when={confirm()}
        fallback={
          <div class="flex items-center gap-2.5">
            <Show
              when={!editing()}
              fallback={
                <Show when={dirty()} fallback={<Button class="h-[46px] flex-1" disabled={busy()} onClick={close}>{t('plan_done', 'Done')}</Button>}>
                  <Button variant="secondary" class="h-[46px]" disabled={busy()} onClick={close}>
                    {t('plan_discard', 'Discard')}
                  </Button>
                  <Button class="h-[46px] flex-1" disabled={busy()} onClick={() => saveEdit()}>
                    {t('btn_save', 'Save')}
                  </Button>
                </Show>
              }
            >
              <Button variant="secondary" class="h-[46px]" onClick={close}>
                {t('btn_cancel', 'Cancel')}
              </Button>
              <Button class="h-[46px] flex-1" disabled={!ready() || busy()} onClick={() => addEntry()}>
                {addLabel()}
              </Button>
            </Show>
          </div>
        }
      >
        {action => (
          <>
            <p class="px-0.5 text-[14.5px] leading-5 font-semibold text-text">{question(action())}</p>
            <Show when={whoStays(action())}>{stays => <p class="px-0.5 pt-0.5 text-[13px] leading-[18px] text-text-secondary">{stays()}</p>}</Show>
            <div class="flex items-center gap-2.5 pt-2.5">
              <Button variant="secondary" class="h-[46px]" disabled={busy()} onClick={() => setConfirm(null)}>
                {t('btn_cancel', 'Cancel')}
              </Button>
              <Button variant="danger-solid" class="h-[46px] flex-1" disabled={busy()} onClick={() => confirmed()}>
                {action().kind === 'delete' ? t('btn_delete', 'Delete') : t('btn_remove', 'Remove')}
              </Button>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}

export function PlanEntryDialog() {
  return (
    <Modal id={PLAN_ENTRY_MODAL} plain labelledBy="plan-entry-modal-title" maxWidth="480px" class="max-h-[min(92vh,760px)]">
      <span id="plan-entry-modal-title" class="sr-only">
        {editing() ? entryName() : t('plan_new_entry', 'New entry')}
      </span>
      <div class="flex shrink-0 items-center gap-2 pt-3.5 pr-3 pb-1 pl-5">
        <SheetHead />
        <CloseButton onClick={close} />
      </div>
      <DialogBodyContext value={true}>
        <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-5 pt-2 pb-4">
          <WhatPart />
          <EntryCard />
        </div>
      </DialogBodyContext>
      <Footer />
    </Modal>
  );
}
