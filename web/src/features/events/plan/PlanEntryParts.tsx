// The parts of the plan entry's card, drawn as in the Android app: what it is (a name with suggestions, a song from the
// songbook, or the title of the entry being edited), a note when the plan has the name already, and the rows that
// unfold in place - Who, When, Key and Note - with their chips, the small order with its gaps and the people to ask.
import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createMemo } from 'solid-js';
import { t } from '../../../app/i18n';
import { isCurrentUser } from '../../../app/session';
import {
  PLAN_DURATIONS, PLAN_KEYS, PLAN_KEY_MAX, PLAN_MINUTES_MAX, PLAN_NAME_MAX, PLAN_NOTE_MAX, planAndList, planCandidateName, planFindPeople,
  planFirstName, planIsGroup, planMatchingSuggestions, planRankPeople, planShortNames, planSuggestions, planUserId, planWhoName, sameName,
  type PlanSlotLine
} from '../../../lib/plan';
import { normalizeSearch } from '../../../lib/songbook';
import { Avatar } from '../../../ui/Avatar';
import { Button } from '../../../ui/Button';
import { SearchInput } from '../../../ui/feedback';
import { Textarea } from '../../../ui/form';
import { Icon, type IconName } from '../../../ui/Icon';
import { PillTabs } from '../../../ui/PillTabs';
import { songs } from '../../songbook/api';
import {
  askNow, askOpen, assignableGroups, busy, candidates, chooseSong, chosenSong, clash, clearSong, defaultDuties, during, editing, elsewhere, entryItems,
  entryName, entryPeople, entryRoles, inProgram, isSong, keyText, known, name, note, openAsk, originalKey, pickKey, pickQuery, pickedGroups,
  pickedPersons, picks, planEvents, setConfirm, setInProgram, setKind, setMinutes, setName, setNote, setPickQuery, setPosition, setSongQuery, showKey,
  showNote, shownKey, shownRow, slot, songQuery, songsReady, textWho, toggleRow, togglePick, typeKey, whoStays, type CardRow, type PlanPick
} from './entry';
import { GroupBadge } from './PlanPeople';
import { programItemTitle, type Duty } from './program';

// The fields a new entry starts in (the cursor goes there when the card opens and when its kind changes)
export let nameField: HTMLInputElement | undefined;
export let songField: HTMLInputElement | undefined;

/** Members shown as chips before a search, and found by one. */
const PEOPLE_SHOWN = 12;
const PEOPLE_FOUND = 40;

/** The small capitalised name of a part (the app's CapsLabel). */
const CAPS = 'text-75 font-bold tracking-[0.067em] text-text-secondary uppercase';
// The colours of the rows' signs: the roster's indigo, the order's sky blue, the brand, the grey of a note
const TINT_DUTY = 'bg-[rgba(99,102,241,0.14)] text-[#6366f1] dark:bg-[rgba(129,140,248,0.14)] dark:text-[#818cf8]';
const TINT_SKY = 'bg-[rgba(2,132,199,0.14)] text-[#0284c7] dark:bg-[rgba(56,189,248,0.14)] dark:text-[#38bdf8]';
const TINT_BRAND = 'bg-primary/14 text-primary';
const TINT_GREY = 'bg-text-secondary/14 text-text-secondary';
const SKY_TEXT = 'text-[#035783] dark:text-[#38bdf8]';
const INDIGO_TEXT = 'text-[#4f46e5] dark:text-[#818cf8]';
/** A round choice: filled in the brand colour once chosen. */
const CHIP = 'inline-flex h-9 min-w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border px-3 text-[13.5px] font-semibold whitespace-nowrap select-none';
const CHIP_ON = 'border-primary bg-nav-pill text-nav-pill-text';
const CHIP_OFF = 'border-border bg-surface text-text hover:border-text-secondary/60';
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

const andList = (names: string[]) => planAndList(names, (rest, last) => t('plan_and_list', '{rest} and {last}', { rest, last }));

/** A sign on a soft square of its colour. */
export function IconTile(props: { icon: IconName; class: string; size?: number }) {
  return (
    <span
      class={['inline-flex shrink-0 items-center justify-center rounded-xl', props.class]}
      style={{ width: `${props.size ?? 36}px`, height: `${props.size ?? 36}px` }}
    >
      <Icon name={props.icon} size={Math.round((props.size ?? 36) * 0.5)} />
    </span>
  );
}

function ChoiceChip(props: { label: string; chosen: boolean; onClick: () => void; 'aria-label'?: string }) {
  return (
    <button
      type="button"
      aria-pressed={props.chosen ? 'true' : 'false'}
      aria-label={props['aria-label']}
      class={[CHIP, FOCUS, props.chosen ? CHIP_ON : CHIP_OFF]}
      onClick={() => props.onClick()}
    >
      {props.label}
    </button>
  );
}

// --- The head: a new entry is a task or a song; an existing one says what it is and can be deleted ---
export function SheetHead() {
  const inOrder = () => inProgram() || elsewhere();
  const songInOrder = () => isSong() && inOrder();
  return (
    <Show
      when={editing()}
      fallback={
        <PillTabs
          class="min-w-0 flex-1"
          aria-label={t('plan_new_entry', 'New entry')}
          value={isSong() ? 'song' : 'task'}
          onChange={setKind}
          options={[
            { value: 'task', label: t('plan_kind_task', 'Task / item'), icon: <Icon name="tool" size={15} />, id: 'plan-kind-task' },
            { value: 'song', label: t('plan_kind_song', 'Song'), icon: <Icon name="music" size={15} />, id: 'plan-kind-song' }
          ]}
        />
      }
    >
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <IconTile icon={songInOrder() ? 'music' : 'tool'} class={songInOrder() ? TINT_BRAND : TINT_DUTY} size={32} />
        <span class="truncate text-[13.5px] font-semibold text-text-secondary">
          {songInOrder()
            ? t('plan_kind_song_item', 'Song in the order of service')
            : inOrder() ? t('plan_kind_item', 'Item in the order of service') : t('plan_kind_during', 'Task during the event')}
        </span>
      </div>
      <button
        type="button"
        id="plan-entry-delete"
        class={['inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-danger hover:bg-danger/10 disabled:opacity-50', FOCUS]}
        aria-label={t('plan_delete_entry', 'Delete entry')}
        title={t('plan_delete_entry', 'Delete entry')}
        disabled={busy()}
        onClick={() => setConfirm({ kind: 'delete' })}
      >
        <Icon name="trash" size={19} />
      </button>
    </Show>
  );
}

// --- What it is ---
export function WhatPart() {
  // A new task starts in its name, a new song in the songbook's search
  createEffect(
    () => (editing() ? null : !isSong() ? 'name' : chosenSong() ? null : 'song'),
    field => {
      if (!field) return;
      const timer = setTimeout(() => (field === 'name' ? nameField : songField)?.focus(), 150);
      return () => clearTimeout(timer);
    }
  );
  return (
    <div class="flex shrink-0 flex-col gap-1.5">
      <Show when={!editing()} fallback={<h2 class="text-[24px] leading-[29px] font-bold tracking-[-0.025em] break-words text-text">{entryName()}</h2>}>
        <Show when={isSong()} fallback={<TaskName />}>
          <Show when={chosenSong()} fallback={<SongSearch />}>
            {song => <SongChosen title={song().title} artist={song().artist || ''} />}
          </Show>
        </Show>
      </Show>
      <Show when={clash() !== 'none'}>
        <p class={['mt-1 flex items-start gap-2 text-[13px] leading-[18px]', INDIGO_TEXT]} id="plan-entry-clash">
          <Icon name="info" size={15} class="mt-0.5 shrink-0" />
          <span>
            {clash() === 'joinsTask'
              ? t('plan_merge_join', '“{name}” already exists – whoever you add here joins it there.', { name: entryName() })
              : clash() === 'taskIntoOrder'
                ? t('plan_merge_into_order', '“{name}” already exists under “During the event” – adding it brings it, with everyone on it, to this place in the order.', { name: entryName() })
                : entryPeople().length
                  ? t('plan_merge_again_all', '“{name}” is already in the order of service – adding it puts it there once more, with everyone on it.', { name: entryName() })
                  : t('plan_merge_again', '“{name}” is already in the order of service – adding it puts it there once more.', { name: entryName() })}
          </span>
        </p>
      </Show>
    </div>
  );
}

/** The big name of a new task, underlined in the brand colour, and the names it suggests. */
function TaskName() {
  const pool = createMemo(() => planSuggestions(defaultDuties(), planEvents(), [...entryRoles(), ...entryItems().map(programItemTitle)]));
  const suggestions = () => planMatchingSuggestions(pool(), name());
  return (
    <>
      <input
        ref={el => (nameField = el)}
        id="plan-entry-name"
        type="text"
        autocomplete="off"
        enterkeyhint="done"
        maxlength={PLAN_NAME_MAX}
        aria-label={t('plan_name', 'Name of the entry')}
        placeholder={t('plan_name_ph', 'What’s on?')}
        class="w-full rounded-none border-0 border-b-2 border-primary bg-transparent px-0 pt-0.5 pb-2 text-[24px] leading-[29px] font-bold tracking-[-0.025em] text-text outline-none placeholder:text-text-secondary/55"
        value={name()}
        onInput={e => setName(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      <Show when={!shownRow() && suggestions().length}>
        <div id="plan-entry-suggestions" class="mt-1.5 flex flex-wrap gap-2">
          <For each={suggestions()}>{suggestion => <ChoiceChip label={suggestion} chosen={suggestion.toLowerCase() === name().trim().toLowerCase()} onClick={() => setName(suggestion)} />}</For>
        </div>
      </Show>
    </>
  );
}

/** The songbook's search for a new song: results with their artist and key, one click picks. */
function SongSearch() {
  const found = createMemo(() => {
    const query = normalizeSearch(songQuery().trim());
    return songs().filter(song => !query || normalizeSearch(`${song.title} ${song.artist || ''}`).includes(query)).slice(0, 30);
  });
  return (
    <>
      <SearchInput ref={el => (songField = el)} id="plan-song-search" class="mb-1" placeholder={t('plan_song_search', 'Search the songbook…')} value={songQuery()} onInput={setSongQuery} />
      <Show when={songsReady()} fallback={<p class="px-0.5 py-1 text-90 text-text-secondary">{t('loading_short', 'Loading...')}</p>}>
        <div id="plan-song-list" class="flex flex-col">
          <For each={found()} fallback={<p class="px-0.5 py-1 text-90 text-text-secondary">{t('plan_song_none', 'No song found')}</p>}>
            {song => (
              <button
                type="button"
                class={['flex w-full cursor-pointer items-center gap-3 rounded-[14px] border-0 bg-transparent px-2 py-1.5 text-left text-text hover:bg-surface-alt', FOCUS]}
                onClick={() => chooseSong(song.id, song.key || '')}
              >
                <span class="inline-flex size-[34px] shrink-0 items-center justify-center rounded-[11px] bg-primary/12 text-primary">
                  <Icon name="music" size={16} />
                </span>
                <span class="flex min-w-0 flex-col">
                  <span class="truncate text-[14.5px] font-semibold">{song.title}</span>
                  <Show when={[song.artist, song.key].filter(Boolean).length}>
                    <span class="truncate text-75 text-text-secondary">{[song.artist, song.key].filter(Boolean).join(' · ')}</span>
                  </Show>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}

/** The picked song in big, where it comes from and a way back to the search. */
function SongChosen(props: { title: string; artist: string }) {
  return (
    <div class="flex items-end gap-2 border-b-2 border-border-light pb-2">
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="text-[24px] leading-[29px] font-bold tracking-[-0.025em] break-words text-text">{props.title}</span>
        <span class="text-[13px] text-text-secondary">
          {props.artist ? t('plan_song_from', '{artist} · from the songbook', { artist: props.artist }) : t('plan_song_from_book', 'From the songbook')}
        </span>
      </div>
      <button type="button" class={['shrink-0 cursor-pointer rounded-[10px] border-0 bg-transparent px-1.5 py-2 text-90 font-bold text-primary hover:bg-primary/8', FOCUS]} onClick={() => clearSong()}>
        {t('plan_song_other', 'Other song')}
      </button>
    </div>
  );
}

// --- The card and its rows ---
export function EntryCard() {
  // A row that unfolds comes into sight in full
  createEffect(
    () => shownRow(),
    row => {
      if (!row) return;
      const timer = setTimeout(() => document.getElementById(`plan-row-${row}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 80);
      return () => clearTimeout(timer);
    }
  );
  return (
    <div id="plan-entry-card" class="mt-1 flex shrink-0 flex-col overflow-hidden rounded-[18px] border border-border-light">
      <WhoRow />
      <WhenRow />
      <Show when={showKey()}>
        <KeyRow />
      </Show>
      <Show when={showNote()}>
        <NoteRow />
      </Show>
    </div>
  );
}

/**
 * One row of the card: its sign, its name in capitals, its answer and a line under it; a click unfolds what is set
 * there, in place (one row at a time).
 */
function CardSection(props: {
  row: CardRow;
  icon: IconName;
  tint: string;
  label: string;
  value: string;
  sub?: string | null;
  first?: boolean;
  muted?: boolean;
  italic?: boolean;
  children: JSX.Element;
}) {
  const open = () => shownRow() === props.row;
  return (
    <section id={`plan-row-${props.row}`} class={[{ 'border-t border-border-light': !props.first }, open() ? 'bg-[#fafaf9] dark:bg-[#1e1d1c]' : 'bg-transparent']}>
      <button
        type="button"
        id={`plan-row-${props.row}-toggle`}
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={`plan-row-${props.row}-body`}
        class="flex w-full cursor-pointer items-center gap-3 border-0 bg-transparent py-3 pr-2.5 pl-3.5 text-left text-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        onClick={() => toggleRow(props.row)}
      >
        <IconTile icon={props.icon} class={props.tint} />
        <span class="flex min-w-0 flex-1 flex-col">
          <span class={CAPS}>{props.label}</span>
          <span class={['line-clamp-2 text-[15px] leading-5 font-semibold tabular-nums', props.muted ? 'text-text-secondary' : 'text-text', { italic: !!props.italic }]}>{props.value}</span>
          <Show when={props.sub}>
            <span class="line-clamp-3 text-[12.5px] leading-[17px] text-text-secondary">{props.sub}</span>
          </Show>
        </span>
        <Icon name="chevronDown" size={20} class={['shrink-0 text-text-secondary transition-transform duration-200', { 'rotate-180': open() }]} />
      </button>
      <Show when={open()}>
        <div
          id={`plan-row-${props.row}-body`}
          role="region"
          aria-labelledby={`plan-row-${props.row}-toggle`}
          class="flex flex-col gap-3 px-3.5 pb-4 transition-[opacity,translate] duration-200 starting:-translate-y-1 starting:opacity-0"
        >
          {props.children}
        </div>
      </Show>
    </section>
  );
}

// --- Who ---
/** "You" for the viewer, else whoever does the duty (the group, or the person asked or doing it). */
function dutyName(duty: Duty, you = true) {
  if (you && !planIsGroup(duty) && isCurrentUser(planUserId(duty))) return t('duty_you', 'You');
  return planWhoName(duty) || t('details_person', 'Person');
}

/** "1 confirmed · 1 requested · 1 declined · Band assigned" */
function peopleSummary(people: Duty[]) {
  const persons = people.filter(d => !planIsGroup(d));
  const groups = people.filter(planIsGroup);
  const count = (status: string) => persons.filter(d => d.status === status).length;
  return [
    count('confirmed') && t('plan_count_confirmed', '{count} confirmed', { count: count('confirmed') }),
    count('requested') && t('plan_count_requested', '{count} requested', { count: count('requested') }),
    count('declined') && t('plan_count_declined', '{count} declined', { count: count('declined') }),
    groups.length === 1
      ? t('plan_group_in', '{name} assigned', { name: planWhoName(groups[0]) })
      : groups.length > 1 && t('plan_groups_in', '{count} groups assigned', { count: groups.length })
  ].filter(Boolean).join(' · ');
}

function WhoRow() {
  const summary = createMemo(() => {
    const people = entryPeople();
    if (!editing() && picks().length) {
      const persons = pickedPersons();
      const groups = pickedGroups();
      const parts = [
        persons === 1 ? t('plan_requests_one', 'one request') : persons > 1 ? t('plan_requests_many', '{count} requests', { count: persons }) : '',
        groups.length === 1 ? t('plan_group_to_assign', '{name} is assigned', { name: groups[0].name }) : groups.length > 1 ? t('plan_groups_to_assign', '{count} groups are assigned', { count: groups.length }) : ''
      ].filter(Boolean);
      return { value: andList(picks().map(p => (p.groupId ? p.name : planFirstName(p.name)))), sub: t('plan_on_add', 'When added: {what}', { what: parts.join(' · ') }), set: true };
    }
    if (editing() && people.length) {
      return { value: andList(people.map(d => (planIsGroup(d) ? dutyName(d) : planFirstName(dutyName(d))))), sub: peopleSummary(people), set: true };
    }
    const text = textWho();
    if (text) return { value: text, sub: t('plan_who_text_sub', 'Text only in the order – no request'), set: true };
    return { value: t('plan_open', 'Still open'), sub: editing() ? t('plan_who_tap', 'Tap to ask someone') : t('plan_open_later', 'You can also do this later'), set: false };
  });
  const showPicker = () => !editing() || askOpen() || (entryPeople().length === 0 && !textWho());
  return (
    <CardSection row="who" icon="users" tint={TINT_DUTY} label={t('plan_who', 'Who')} value={summary().value} sub={summary().sub} muted={!summary().set} first>
      <Show when={editing()}>
        <For each={entryPeople()} keyed={duty => duty.id}>
          {duty => <PersonLine duty={duty()} />}
        </For>
      </Show>
      <Show when={textWho()}>
        {text => (
          <p class="text-[13px] leading-[18px] text-text-secondary">
            {t('plan_who_text', 'The order of service says “{who}” – as text only, without a request. Whoever you ask here gets the request in the app.', { who: text() })}
          </p>
        )}
      </Show>
      <Show
        when={showPicker()}
        fallback={
          <button
            type="button"
            id="plan-ask-more"
            class={['inline-flex min-h-10 w-fit cursor-pointer items-center gap-1.5 rounded-[10px] border-0 bg-transparent px-1 text-90 font-bold text-primary hover:bg-primary/8', FOCUS]}
            onClick={() => openAsk()}
          >
            <Icon name="userPlus" size={18} />
            <span>{entryPeople().length ? t('plan_ask_more', 'Ask more') : t('plan_ask_person', 'Ask a person or group')}</span>
          </button>
        }
      >
        <Picker />
        <Show when={editing() && picks().length}>
          <Button id="plan-ask-now" class="h-[42px] w-full" disabled={busy()} onClick={() => askNow()}>
            {pickedGroups().length === 0
              ? pickedPersons() === 1 ? t('plan_ask_one', 'Ask 1 person') : t('plan_ask_many', 'Ask {count} people', { count: pickedPersons() })
              : pickedPersons() === 0
                ? pickedGroups().length === 1 ? t('plan_assign_group', 'Assign {name}', { name: pickedGroups()[0].name }) : t('plan_assign_groups', 'Assign {count} groups', { count: pickedGroups().length })
                : t('plan_ask_and_assign', 'Ask {persons}, assign {groups}', { persons: pickedPersons(), groups: pickedGroups().length })}
          </Button>
        </Show>
      </Show>
    </CardSection>
  );
}

/** Someone on an existing entry: picture, name, how they answered, and a way to take them off. */
function PersonLine(props: { duty: Duty }) {
  const group = () => planIsGroup(props.duty);
  const declined = () => props.duty.status === 'declined';
  const state = () =>
    group() || !['confirmed', 'requested', 'declined'].includes(props.duty.status || '')
      ? { text: t('plan_state_assigned', 'assigned'), class: INDIGO_TEXT }
      : props.duty.status === 'confirmed'
        ? { text: t('plan_state_confirmed', 'confirmed'), class: 'text-primary' }
        : props.duty.status === 'requested'
          ? { text: t('plan_state_requested', 'requested'), class: 'text-[#d97706] dark:text-warning' }
          : { text: t('plan_state_declined', 'declined'), class: 'text-danger' };
  return (
    <div class="plan-person flex min-w-0 items-center rounded-xl border border-border-light bg-surface py-[3px] pr-[3px] pl-2">
      <Show when={!group()} fallback={<GroupBadge class="size-[26px] dark:bg-[rgba(129,140,248,0.14)] dark:text-[#818cf8]" size={14} />}>
        <Avatar uid={planUserId(props.duty)} name={dutyName(props.duty, false)} size={26} initialsClass="text-62" />
      </Show>
      <span class={['ml-2 min-w-0 truncate text-90 font-semibold', declined() ? 'text-text-secondary line-through' : 'text-text']}>{dutyName(props.duty)}</span>
      <span class={['ml-1.5 shrink-0 text-75 font-bold', state().class]}>{state().text}</span>
      <span class="flex-1" />
      <button
        type="button"
        class={['inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-text-secondary hover:bg-surface-alt hover:text-danger disabled:opacity-50', FOCUS]}
        aria-label={t('plan_remove_label', 'Remove {name}', { name: dutyName(props.duty, false) })}
        title={t('plan_remove_label', 'Remove {name}', { name: dutyName(props.duty, false) })}
        disabled={busy()}
        onClick={() => setConfirm({ kind: 'remove', duty: props.duty })}
      >
        <Icon name="x" size={16} />
      </button>
    </div>
  );
}

/**
 * Who's search over people and groups: members as chips (who helps most often first; more by name), groups below them.
 * Those already on the task are left out.
 */
function Picker() {
  const taken = createMemo(() => new Set(entryPeople().flatMap(d => [d.assignedUser, d.requestedUser, d.assignedGroup]).filter(Boolean) as string[]));
  const ranked = createMemo(() => planRankPeople(candidates() || [], planEvents()));
  const shortNames = createMemo(() => {
    const people = ranked();
    const names = planShortNames(people.map(planCandidateName));
    return new Map(people.map((person, i) => [person.id, names[i]]));
  });
  const found = createMemo(() => planFindPeople(ranked().filter(person => !taken().has(person.id)), pickQuery()));
  const shown = createMemo(() => {
    const limit = pickQuery().trim() ? PEOPLE_FOUND : PEOPLE_SHOWN;
    const first = found().slice(0, limit);
    // The ones picked stay in sight while the search changes
    return [...first, ...found().filter(person => !first.includes(person) && picks().some(pick => pick.userId === person.id))];
  });
  const groups = createMemo(() => {
    const query = normalizeSearch(pickQuery().trim());
    return assignableGroups().filter(group => !taken().has(group.id) && (!query || normalizeSearch(group.name).includes(query)));
  });
  const picked = (pick: PlanPick) => picks().some(p => (pick.userId && p.userId === pick.userId) || (pick.groupId && p.groupId === pick.groupId));
  return (
    <>
      <SearchInput id="plan-who-search" class="mb-0" placeholder={t('plan_search_people', 'Search person or group…')} value={pickQuery()} onInput={setPickQuery} />
      <Show when={candidates()} fallback={<p class="text-90 text-text-secondary">{t('loading_short', 'Loading...')}</p>}>
        <Show when={shown().length}>
          <div class="flex flex-col gap-2">
            <span class={CAPS}>{t('plan_people_caption', 'People · get a request')}</span>
            <div id="plan-who-people" class="flex flex-wrap gap-1.5">
              <For each={shown()}>
                {person => (
                  <PickChip
                    label={shortNames().get(person.id) || planCandidateName(person)}
                    fullName={planCandidateName(person)}
                    uid={person.id}
                    chosen={picked({ userId: person.id, name: '' })}
                    onClick={() => togglePick({ userId: person.id, name: planCandidateName(person) })}
                  />
                )}
              </For>
            </div>
            <Show when={found().length > shown().length}>
              <span class="text-75 text-text-secondary">{t('plan_people_more', '{count} more – search by name', { count: found().length - shown().length })}</span>
            </Show>
          </div>
        </Show>
        <Show when={groups().length}>
          <div class="flex flex-col gap-2">
            <span class={CAPS}>{t('plan_groups_caption', 'Groups · are assigned')}</span>
            <div id="plan-who-groups" class="flex flex-wrap gap-1.5">
              <For each={groups()}>
                {group => (
                  <PickChip label={group.name} group chosen={picked({ groupId: group.id, name: '' })} onClick={() => togglePick({ groupId: group.id, name: group.name })} />
                )}
              </For>
            </div>
          </div>
        </Show>
        <Show when={!shown().length && !groups().length}>
          <p class="text-90 text-text-secondary">{pickQuery().trim() ? t('plan_nobody_found', 'Nobody found') : t('plan_everyone_on', 'Everyone is already on it')}</p>
        </Show>
      </Show>
    </>
  );
}

/** A person or group to pick: its picture (a tick once picked) and its name. */
function PickChip(props: { label: string; chosen: boolean; onClick: () => void; uid?: string; fullName?: string; group?: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={props.chosen ? 'true' : 'false'}
      aria-label={props.fullName || props.label}
      class={['inline-flex h-9 max-w-full cursor-pointer items-center gap-1.5 rounded-full border py-0 pr-3 pl-1 text-[13.5px] font-semibold select-none', FOCUS, props.chosen ? CHIP_ON : CHIP_OFF]}
      onClick={() => props.onClick()}
    >
      <Show
        when={props.chosen}
        fallback={
          <Show when={!props.group} fallback={<GroupBadge class="size-[26px] dark:bg-[rgba(129,140,248,0.14)] dark:text-[#818cf8]" size={14} />}>
            <Avatar uid={props.uid} name={props.fullName || props.label} size={26} initialsClass="text-62" />
          </Show>
        }
      >
        <span class="inline-flex size-[26px] shrink-0 items-center justify-center rounded-full bg-primary text-surface">
          <Icon name="check" size={14} strokeWidth={2.6} />
        </span>
      </Show>
      <span class="truncate">{props.label}</span>
    </button>
  );
}

// --- When ---
function WhenRow() {
  const timed = () => slot().minutes > 0 && slot().start !== null;
  /** The order has the name of a new entry already: without a place of its own it is there. */
  const there = () => known().places.length > 0;
  /** Where that is, unless it is called the same there: the songs of the band's task. */
  const whereItIs = () => {
    const titles = [...new Set(known().places.map(programItemTitle))];
    if (titles.every(title => sameName(title, entryName()))) return null;
    if (titles.length > 2) return t('plan_when_with_many', 'with {count} entries', { count: known().places.length });
    return t('plan_when_with', 'with {names}', { names: andList(titles.map(title => t('plan_quoted', '“{name}”', { name: title }))) });
  };
  const value = () => {
    if (inProgram()) return timed() ? t('plan_when_range', '{start} – {end}', { start: slot().start ?? '', end: slot().end ?? '' }) : t('plan_when_place', 'No. {place} in the order', { place: slot().place + 1 });
    if (elsewhere()) return t('plan_when_elsewhere', 'Only elsewhere in the order');
    return there() ? t('plan_when_as_is', 'As it is in the order') : t('plan_when_whole', 'During the whole event');
  };
  const sub = () =>
    !inProgram()
      ? whoStays() || (there() ? whereItIs() : elsewhere() ? null : t('plan_when_free', 'no set time'))
      : [
          slot().after ? t('plan_when_after', 'after “{name}”', { name: slot().after ?? '' }) : t('plan_when_first', 'at the very start'),
          slot().minutes > 0 ? t('plan_minutes', '{minutes} min', { minutes: slot().minutes }) : t('plan_no_duration', 'no duration')
        ].join(' · ');
  /** What the entry is without a place of its own in the order. */
  const noPlace = () => {
    const name = during() || entryName();
    if (elsewhere()) return t('plan_during_elsewhere', '“{name}” stays elsewhere in the order – only this place goes.', { name });
    if (there()) return t('plan_during_known', 'Whoever you add here helps where it already is in the order of service.');
    if (isSong()) {
      return name
        ? t('plan_during_song', 'Without a place in the order, “{name}” becomes a task for the whole event – without a time or key.', { name })
        : t('plan_during_song_any', 'Without a place in the order, the song becomes a task for the whole event – without a time or key.');
    }
    return sameName(name, entryName())
      ? t('plan_during_text', 'Shows in the duty roster under “During the event” – without a set time.')
      : t('plan_during_own', 'Without a place in the order, “{name}” becomes a task for the whole event – without a set time.', { name });
  };
  const info = () => {
    const s = slot();
    const times = { start: s.start ?? '', end: s.end ?? '', finish: s.finish ?? '' };
    if (s.minutes === 0) return t('plan_order_only', 'Without a duration it only sets the order.');
    if (s.start === null) return t('plan_slot_no_start', 'The event has no start time – the order shows only the sequence and the durations.');
    if (s.last) return t('plan_slot_last', '{start} – {end} · at the very end, ends at {finish}', times);
    if ((s.moves ?? 0) > 0) return t('plan_slot_moves', '{start} – {end} · everything after moves back {minutes} min, ends at {finish}', { ...times, minutes: s.moves ?? 0 });
    if ((s.moves ?? 0) < 0) return t('plan_slot_moves_up', '{start} – {end} · everything after moves up {minutes} min, ends at {finish}', { ...times, minutes: -(s.moves ?? 0) });
    return t('plan_slot_end', '{start} – {end} · ends at {finish}', times);
  };
  return (
    <CardSection row="when" icon="clock" tint={TINT_SKY} label={t('plan_when', 'When')} value={value()} sub={sub()}>
      <PillTabs
        kind="radio"
        id="plan-entry-when"
        // Sized by their text: "During the event" stays on one line on a phone
        tabClass="inline-flex flex-auto items-center justify-center px-3 py-[7px] text-88"
        aria-label={t('plan_when', 'When')}
        value={inProgram() ? 'order' : 'during'}
        onChange={value => setInProgram(value === 'order')}
        options={[
          { value: 'order', label: t('plan_in_program', 'In the order') },
          { value: 'during', label: elsewhere() ? t('plan_no_place', 'Without a place') : there() ? t('plan_as_is', 'As it is') : t('plan_when_event', 'During the event') }
        ]}
      />
      <Show
        when={inProgram()}
        fallback={<p class="px-0.5 text-[13px] leading-[18px] text-text-secondary">{noPlace()}</p>}
      >
        <span class={CAPS}>{t('plan_slot_caption', 'Place · tap a gap')}</span>
        <SlotTimeline />
        <span class={[CAPS, 'mt-1']}>{t('plan_duration', 'Duration')}</span>
        <div id="plan-entry-minutes" class="flex flex-wrap gap-1.5">
          <For each={PLAN_DURATIONS}>
            {m => <ChoiceChip label={m === 0 ? t('plan_duration_none', 'none') : t('plan_minutes', '{minutes} min', { minutes: m })} chosen={slot().minutes === m} onClick={() => setMinutes(m)} />}
          </For>
          <MinutesField />
        </div>
        <p class={['flex items-start gap-2.5 rounded-[14px] bg-[#0284c7]/7 p-3 text-[13px] leading-[18px] dark:bg-[#38bdf8]/7', SKY_TEXT]} id="plan-entry-slot-info">
          <Icon name="clock" size={16} class="mt-px shrink-0 text-[#0284c7] dark:text-[#38bdf8]" />
          <span>{info()}</span>
        </p>
      </Show>
    </CardSection>
  );
}

/** The small order of "When": its items with their times and the gaps between them; the chosen gap shows the entry. */
function SlotTimeline() {
  const time = 'w-[52px] shrink-0 text-[13px] leading-[18px] font-extrabold tabular-nums';
  return (
    <div id="plan-entry-order" class="flex flex-col rounded-[14px] border border-border-light bg-surface py-1.5">
      <For each={slot().lines} keyed={false}>
        {line => (
          <Show when={line().kind === 'item' ? (line() as Extract<PlanSlotLine, { kind: 'item' }>) : null} fallback={<SlotGap line={line() as Extract<PlanSlotLine, { kind: 'gap' }>} />}>
            {item => (
              <div class="flex min-h-7 items-center px-3 py-0.5">
                <span class={[time, item().time ? 'text-[#0284c7] dark:text-[#38bdf8]' : 'text-text-secondary']}>{item().time ?? `${item().place}.`}</span>
                <span class="min-w-0 flex-1 truncate text-90 font-semibold text-text">{item().title}</span>
                <Show when={item().shift !== 0}>
                  <span class={['ml-1.5 shrink-0 rounded-full bg-[#0284c7]/10 px-[7px] py-px text-[11.5px] font-bold dark:bg-[#38bdf8]/10', SKY_TEXT]}>
                    {item().shift > 0 ? t('plan_shift', '+{minutes} min', { minutes: item().shift }) : t('plan_shift_up', '−{minutes} min', { minutes: -item().shift })}
                  </span>
                </Show>
              </div>
            )}
          </Show>
        )}
      </For>
    </div>
  );
}

function SlotGap(props: { line: Extract<PlanSlotLine, { kind: 'gap' }> }) {
  const time = 'w-[52px] shrink-0 text-[13px] leading-[18px] font-extrabold tabular-nums';
  return (
    <Show
      when={props.line.selected}
      fallback={
        <button
          type="button"
          class="group flex h-8 w-full cursor-pointer items-center border-0 bg-transparent px-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
          aria-label={t('plan_slot_here', 'Put it here, {at}', { at: props.line.time ?? `${props.line.index + 1}.` })}
          title={t('plan_slot_here', 'Put it here, {at}', { at: props.line.time ?? `${props.line.index + 1}.` })}
          onClick={() => setPosition(props.line.index)}
        >
          <span class="w-[52px] shrink-0">
            <span class="inline-flex size-5 items-center justify-center rounded-full border-[1.5px] border-border bg-surface text-text-secondary group-hover:border-primary group-hover:bg-primary group-hover:text-surface">
              <Icon name="plus" size={12} strokeWidth={2.6} />
            </span>
          </span>
          <span class="h-0 flex-1 border-t-[1.5px] border-dashed border-border group-hover:border-primary" />
        </button>
      }
    >
      <div id="plan-entry-slot" class="mx-1.5 my-1 flex items-center rounded-xl border-2 border-primary bg-primary/7 px-1.5 py-2">
        <span class={[time, 'text-primary']}>{slot().minutes > 0 && slot().start ? slot().start : `${slot().place + 1}.`}</span>
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="truncate text-90 font-bold text-text">{entryName() || t('plan_new_entry', 'New entry')}</span>
          <span class="text-75 font-semibold text-nav-pill-text">
            {slot().minutes > 0 && slot().start
              ? t('plan_slot_range', '{start} – {end} · {minutes} min', { start: slot().start ?? '', end: slot().end ?? '', minutes: slot().minutes })
              : slot().minutes > 0 ? t('plan_minutes', '{minutes} min', { minutes: slot().minutes }) : t('plan_slot_no_duration', 'No duration – order only')}
          </span>
        </span>
      </div>
    </Show>
  );
}

/** The duration typed in minutes, as a chip among the others. */
function MinutesField() {
  return (
    <label class="inline-flex h-9 shrink-0 items-center rounded-full border border-border bg-surface px-2.5 focus-within:border-primary">
      <input
        type="text"
        inputmode="numeric"
        enterkeyhint="done"
        aria-label={t('plan_duration_field', 'Duration in minutes')}
        class="w-[34px] border-0 bg-transparent p-0 text-right text-[13px] font-bold text-text outline-none"
        value={slot().minutes > 0 ? String(slot().minutes) : ''}
        onInput={e => {
          const digits = e.currentTarget.value.replace(/\D/g, '').slice(0, 3);
          const minutes = digits ? Math.min(PLAN_MINUTES_MAX, parseInt(digits, 10)) : 0;
          setMinutes(minutes > 0 ? minutes : null);
          // What the field shows is what counts (a letter or a 0 is not kept)
          e.currentTarget.value = minutes > 0 ? String(minutes) : '';
        }}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      <span class="ml-1.5 text-[13px] text-text-secondary">{t('plan_minutes_unit', 'min')}</span>
    </label>
  );
}

// --- Key: a song in the order ---
function KeyRow() {
  const sub = () =>
    !originalKey()
      ? t('plan_key_for_band', 'Key for the band')
      : shownKey() === originalKey() ? t('plan_key_original', 'Original key') : t('plan_key_original_is', 'Original: {key}', { key: originalKey() });
  return (
    <CardSection row="key" icon="hash" tint={TINT_BRAND} label={t('plan_key', 'Key')} value={shownKey() || '–'} sub={sub()}>
      <div id="plan-entry-keys" class="flex flex-wrap gap-1.5">
        <For each={PLAN_KEYS}>{key => <ChoiceChip label={key} chosen={shownKey() === key} aria-label={t('plan_key_chip', 'Key {key}', { key })} onClick={() => pickKey(key)} />}</For>
        <label class="inline-flex h-9 shrink-0 items-center rounded-full border border-border bg-surface px-2.5 focus-within:border-primary">
          <input
            type="text"
            autocomplete="off"
            enterkeyhint="done"
            maxlength={PLAN_KEY_MAX}
            aria-label={t('plan_key', 'Key')}
            placeholder={t('plan_key_other', 'Other')}
            class="w-[52px] border-0 bg-transparent p-0 text-right text-[13px] font-bold text-text outline-none placeholder:font-semibold placeholder:text-text-secondary"
            value={keyText()}
            onInput={e => typeKey(e.currentTarget.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        </label>
      </div>
    </CardSection>
  );
}

// --- Note: anything in the order ---
function NoteRow() {
  return (
    <CardSection
      row="note"
      icon="edit"
      tint={TINT_GREY}
      label={t('plan_note', 'Note')}
      value={note().trim() || t('plan_note_none', 'No note')}
      muted={!note().trim()}
      italic={!!note().trim()}
    >
      <Textarea
        id="plan-entry-note"
        rows={3}
        maxlength={PLAN_NOTE_MAX}
        aria-label={t('plan_note', 'Note')}
        placeholder={t('plan_note_ph', 'e.g. microphone 2, hand out song sheets')}
        class="min-h-[84px] w-full"
        value={note()}
        onInput={e => setNote(e.currentTarget.value.slice(0, PLAN_NOTE_MAX))}
      />
      <span class="-mt-1.5 text-right text-75 text-text-secondary tabular-nums">{t('plan_note_count', '{count} / {max}', { count: note().length, max: PLAN_NOTE_MAX })}</span>
    </CardSection>
  );
}
