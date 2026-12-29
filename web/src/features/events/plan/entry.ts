// One entry of the plan as one card, as in the Android app: what it is on top (a task with suggested names, or a song
// from the songbook), then rows that show their answer and unfold in place, one at a time: who (people get a request,
// groups are assigned), when (during the event, or a gap in the order of service with its duration), the key (a song
// in the order) and a note. A new entry is saved with "Add", its people asked with it; an existing one asks and
// removes people right away and keeps what is set under "When", "Key" and "Note" until "Save".
import { createMemo, createSignal } from 'solid-js';
import { apiJson, errorMessage } from '../../../app/api';
import { groupList } from '../../../app/groups';
import { t } from '../../../app/i18n';
import { closeModal, openModal } from '../../../app/modals';
import { showToast } from '../../../app/toast';
import {
  PLAN_KEYS, PLAN_KEY_MAX, PLAN_SONG_MINUTES, PLAN_TASK_MINUTES, planClash, planCommit, planDelete, planDuringTask, planEntryItem, planHasAssignee,
  planKnown, planSlot, planWhoName, sameName
} from '../../../lib/plan';
import { songbookReady, songs } from '../../songbook/api';
import { appEvents, loadEventsData, type AppEvent } from '../store';
import { PLAN_ENTRY_MODAL, itemTask, programItemTitle, programItems, roleOf, setProgramItems, type Duty, type ProgramItem } from './program';
import type { Candidate, ProgramAnswer } from '../types';
import type { Group } from '../../../app/types';

/** The rows of the card that unfold. */
export type CardRow = 'who' | 'when' | 'key' | 'note';
/** What the footer asks before it acts: delete the entry, or take someone off it. */
export type PlanConfirm = { kind: 'delete' } | { kind: 'remove'; duty: Duty };
/** A person or group picked in the card: people get a request, groups are assigned straight away. */
export interface PlanPick {
  userId?: string;
  groupId?: string;
  name: string;
}

/** The place at the end of the order (whatever its length). */
const END = Number.MAX_SAFE_INTEGER;

/** How an existing entry opened: "Save" shows once "When", "Key" or "Note" differ from it. */
interface Draft {
  inProgram: boolean;
  position: number;
  minutes: number;
  key: string;
  note: string;
}
interface PlanEntry {
  /** The event as the card was opened with it (the list's fresher copy wins). */
  event: AppEvent;
  editing: boolean;
  /** The item of the order an existing entry is (also the one its task stands for). */
  itemId: string | null;
  initial: Draft;
}

const [entry, setEntry] = createSignal<PlanEntry | null>(null);
// The task of an existing entry (an item without one gets its title as its task when someone is asked for it)
const [role, setRole] = createSignal<string | null>(null);
// What a new entry is: a task with its name, or a song of the songbook (found with its search)
const [kind, setKindValue] = createSignal<'task' | 'song'>('task');
const [name, setName] = createSignal('');
const [songId, setSongId] = createSignal('');
const [songQuery, setSongQuery] = createSignal('');
// When: a new task runs during the event and a song goes to the end of the order, until "When" is set by hand
const [inProgram, setInProgramValue] = createSignal(false);
const [position, setPositionValue] = createSignal(END);
const [minutes, setMinutesValue] = createSignal<number | null>(PLAN_TASK_MINUTES);
const [whenTouched, setWhenTouched] = createSignal(false);
const [songKey, setSongKey] = createSignal('');
// A key typed (not one of the chips): it stays while it is typed, also where it starts like a chip (F on the way to F#)
const [keyText, setKeyText] = createSignal('');
const [note, setNote] = createSignal('');
// The row that is unfolded, the people picked in "Who" and their search, the question in the footer
const [openRow, setOpenRow] = createSignal<CardRow | null>(null);
const [pickQuery, setPickQuery] = createSignal('');
const [askOpen, setAskOpen] = createSignal(false);
const [picks, setPicks] = createSignal<PlanPick[]>([]);
const [confirm, setConfirm] = createSignal<PlanConfirm | null>(null);
const [busy, setBusy] = createSignal(false);
export { entry, role, kind, name, setName, songId, songQuery, setSongQuery, inProgram, songKey, keyText, note, setNote, openRow, pickQuery, setPickQuery };
export { askOpen, picks, confirm, setConfirm, busy };

// --- What the card shows ---
// What closes the card changes the plan before the card is gone: until then it keeps to the plan it was sent from
const [sentFrom, setSentFrom] = createSignal<{ events: AppEvent[]; items: ProgramItem[] } | null>(null);
/** All events: whose tasks the card suggests, and who helps how often. */
export const planEvents = () => sentFrom()?.events ?? appEvents();
export const entryEvent = () => {
  const current = entry();
  return current ? planEvents().find(ev => ev.id === current.event.id) ?? current.event : null;
};
export const entryItems = () => sentFrom()?.items ?? programItems(entryEvent()?.id);
const planRoles = (ev: AppEvent | null) => [...new Set<string>((ev?.duties || []).map((d: Duty) => (d.roleName || '').trim()).filter(Boolean))];
export const entryRoles = createMemo(() => planRoles(entryEvent()));
export const editing = () => !!entry()?.editing;
export const entryItem = () => {
  const id = entry()?.itemId;
  return id ? entryItems().find(item => item.id === id) ?? null : null;
};
export const isSong = () => (editing() ? !!entryItem()?.songId : kind() === 'song');
/** The song a new entry is. */
export const chosenSong = () => (!editing() && kind() === 'song' ? songs().find(song => song.id === songId()) ?? null : null);
/** The entry's name: the existing one's task or title, the chosen song's title ('' until one is chosen) or the name typed. */
export const entryName = () => {
  if (!editing()) return isSong() ? chosenSong()?.title ?? '' : name().trim();
  const item = entryItem();
  return role() ?? (item ? programItemTitle(item) : '');
};
/** What the plan has under the name of a new entry already, and what adding it does there. */
export const known = createMemo(() => planKnown(entryItems(), entryRoles(), programItemTitle, editing() ? '' : entryName()));
export const clash = createMemo(() => planClash(known(), inProgram()));
/** The entry at its place in the order: its own item leaves its place for it. */
export const slot = createMemo(() => {
  const items = entryItems();
  const own = entryItem();
  return planSlot(items, items.map(programItemTitle), own ? items.indexOf(own) : -1, entryEvent()?.startTime, position(), minutes() ?? 0);
});
/** The song's own key, as the songbook has it. */
export const originalKey = () => ((editing() ? songs().find(song => song.id === entryItem()?.songId) : chosenSong())?.key || '');
/** The key the band plays: the one set, else the song's own. */
export const shownKey = () => songKey().trim() || originalKey();
export const showKey = () => isSong() && inProgram() && (editing() || !!chosenSong());
export const showNote = () => inProgram();
/** The row that is unfolded (none of "Key" and "Note" while they are not there). */
export const shownRow = () => {
  const row = openRow();
  return row && (row !== 'key' || showKey()) && (row !== 'note' || showNote()) ? row : null;
};
/** Something under "When", "Key" or "Note" of an existing entry differs from how it opened. */
export const dirty = () => {
  const current = entry();
  if (!current?.editing) return false;
  const start = current.initial;
  if (inProgram() !== start.inProgram) return true;
  const now = slot();
  return inProgram() && (now.place !== start.position || now.minutes !== start.minutes || shownKey() !== (start.key || originalKey()) || note().trim() !== start.note);
};
/** The task the entry's people are on: an existing entry's own, or the task a new name joins. */
const taskName = () => (editing() ? role() : known().task);
export const entryPeople = createMemo((): Duty[] => {
  const task = taskName();
  return task ? (entryEvent()?.duties || []).filter((d: Duty) => sameName(d.roleName, task) && planHasAssignee(d)) : [];
});
/** What the order says under "who" of an existing item that is no task of the roster (only text). */
export const textWho = () => {
  const who = entryItem()?.who?.trim();
  return editing() && !role() && who && !sameName(who, entryName()) ? who : null;
};
/** What deleting the entry does: the footer's question says it, and "Delete" does it. */
const deletion = createMemo(() => planDelete(entryItems(), entryRoles(), programItemTitle, entryItem(), role()));
/** Who stays all the same when the entry goes or becomes a task of its own: "Everyone on it stays for “Joy to the world”." ('' when nobody does) */
export const whoStays = () => {
  const others = entryPeople().length ? deletion().sharing : [];
  if (others.length === 1) return t('plan_delete_stays', 'Everyone on it stays for “{name}”.', { name: programItemTitle(others[0]) });
  return others.length ? t('plan_delete_stays_many', 'Everyone on it stays for {count} other entries.', { count: others.length }) : '';
};
/** The task an item of the order becomes for the whole event. */
export const during = createMemo(() => {
  const item = entryItem();
  return item && planDuringTask(entryItems(), entryRoles(), programItemTitle, item, role());
});
/** The order has the name of an item elsewhere too: it cannot be a task of the event, only its place goes. */
export const elsewhere = () => !!entryItem() && !during();
export const pickedPersons = () => picks().filter(pick => !pick.groupId).length;
export const pickedGroups = () => picks().filter(pick => pick.groupId);

// --- The songs, the people and the usual tasks to choose from (loaded with the first card) ---
const [songsReady, setSongsReady] = createSignal(false);
const [candidates, setCandidates] = createSignal<Candidate[] | null>(null);
const [candidateGroups, setCandidateGroups] = createSignal<Pick<Group, 'id' | 'name'>[]>([]);
const [defaultDuties, setDefaultDuties] = createSignal<string[]>([]);
export { songsReady, candidates, defaultDuties };
/** The groups to assign (the instance's own list until the server names them). */
export const assignableGroups = () => (candidateGroups().length ? candidateGroups() : groupList().map(g => ({ id: g.id || g.name, name: g.name || g.id })));
let candidatesRequest: Promise<void> | null = null;
let settingsLoaded = false;

function loadEventCandidates(): Promise<void> {
  if (candidates()) return Promise.resolve();
  candidatesRequest ??= (async () => {
    try {
      // (Earlier servers answered with the list of people alone)
      const data = await apiJson<Candidate[] | { candidates?: Candidate[]; groups?: Pick<Group, 'id' | 'name'>[] }>('/events/candidates');
      setCandidates(Array.isArray(data) ? data : data.candidates || []);
      setCandidateGroups(Array.isArray(data) ? [] : data.groups || []);
    } catch (err) {
      console.warn('Failed to fetch event candidates:', err);
      setCandidates([]);
    } finally {
      candidatesRequest = null;
    }
  })();
  return candidatesRequest;
}

/** The server's usual tasks (in the instance's language): the first names a new entry suggests. */
function loadDefaultDuties() {
  if (settingsLoaded) return;
  settingsLoaded = true;
  apiJson<{ defaultDuties?: string[] }>('/events/settings').then(
    data => setDefaultDuties(Array.isArray(data?.defaultDuties) ? data.defaultDuties.filter(name => typeof name === 'string') : []),
    () => (settingsLoaded = false)
  );
}

export function openPlanEntry(ev: AppEvent, request: { mode: 'new' } | { mode: 'edit'; itemId?: string; role?: string }) {
  if (!ev?.canEdit) return;
  const items = programItems(ev.id);
  const isEdit = request.mode === 'edit';
  const targetRole = isEdit ? request.role || null : null;
  const item = isEdit ? planEntryItem(items, planRoles(ev), programItemTitle, request.itemId, targetRole) : null;
  const index = item ? items.indexOf(item) : -1;
  // A new task starts with a duration for when it goes into the order; an existing item keeps its own
  const startMinutes = item ? item.minutes ?? null : PLAN_TASK_MINUTES;
  setEntry({
    event: ev, editing: isEdit, itemId: item?.id || null,
    initial: { inProgram: !!item, position: index > -1 ? index : END, minutes: startMinutes ?? 0, key: (item?.songKey || '').trim(), note: (item?.note || '').trim() }
  });
  setRole(targetRole || (item ? itemTask(item, planRoles(ev)) : null));
  setKindValue(item?.songId ? 'song' : 'task');
  setName('');
  setSongId('');
  setSongQuery('');
  setInProgramValue(!!item);
  setPositionValue(index > -1 ? index : END);
  setMinutesValue(startMinutes);
  setWhenTouched(false);
  setSongKey(item?.songKey || '');
  setKeyText(ownKey(item?.songKey || ''));
  setNote(item?.note || '');
  setOpenRow(null);
  setPickQuery('');
  setAskOpen(false);
  setPicks([]);
  setConfirm(null);
  setBusy(false);
  setSentFrom(null);
  void songbookReady().then(() => setSongsReady(true));
  void loadEventCandidates();
  loadDefaultDuties();
  openModal(PLAN_ENTRY_MODAL);
}

// --- What the card's parts change ---
/** A row unfolds (the one open folds), or folds again; picks not yet sent for an existing entry go with it. */
export function toggleRow(row: CardRow) {
  setOpenRow(shownRow() === row ? null : row);
  setAskOpen(false);
  setConfirm(null);
  setPickQuery('');
  if (editing()) setPicks([]);
}

/** Task or song: a new song goes to the end of the order (a task runs during the event) until "When" is set by hand. */
export function setKind(next: 'task' | 'song') {
  if (kind() === next) return;
  setKindValue(next);
  if (whenTouched()) return;
  setInProgramValue(next === 'song');
  setPositionValue(END);
  setMinutesValue(next === 'song' ? PLAN_SONG_MINUTES : PLAN_TASK_MINUTES);
}

export function chooseSong(id: string, key: string) {
  setSongId(id);
  setSongKey(key);
  setKeyText(ownKey(key));
  setSongQuery('');
}
export const clearSong = () => setSongId('');

export function setInProgram(value: boolean) {
  setInProgramValue(value);
  setWhenTouched(true);
}
export function setPosition(value: number) {
  setPositionValue(value);
  setWhenTouched(true);
}
/** Minutes of the entry (null and 0: without a duration, it only sets the order). */
export function setMinutes(value: number | null) {
  setMinutesValue(value && value > 0 ? value : null);
  setWhenTouched(true);
}
/** The key typed in the field ('' for a chip's key). */
const ownKey = (key: string) => (PLAN_KEYS.includes(key.trim()) ? '' : key.trim());
/** A chip's key: the field empties. */
export function pickKey(key: string) {
  setSongKey(key);
  setKeyText('');
}
/** Any other key, typed (blank: the song's own). */
export function typeKey(text: string) {
  const typed = text.slice(0, PLAN_KEY_MAX);
  setKeyText(typed);
  setSongKey(typed.trim());
}

const samePick = (a: PlanPick, b: PlanPick) => (!!a.userId && a.userId === b.userId) || (!!a.groupId && a.groupId === b.groupId);
export function togglePick(pick: PlanPick) {
  setPicks(list => (list.some(p => samePick(p, pick)) ? list.filter(p => !samePick(p, pick)) : [...list, pick]));
}

/** "Ask more" of an existing entry: the search for people opens (nobody picked yet). */
export function openAsk() {
  setAskOpen(true);
  setPicks([]);
  setPickQuery('');
}

// --- Saving, asking, removing and deleting ---
const dutiesPath = (ev: AppEvent) => `/events/${encodeURIComponent(ev.id)}/duties`;

/** What the server did, said in the toast: "2 requests sent · Band assigned". */
function sentTexts(asked: PlanPick[]) {
  const persons = asked.filter(pick => !pick.groupId).length;
  const groups = asked.filter(pick => pick.groupId);
  return [
    persons === 1 ? t('plan_sent_one', 'Request sent') : persons > 1 ? t('plan_sent_many', '{count} requests sent', { count: persons }) : '',
    groups.length === 1
      ? t('plan_group_in', '{name} assigned', { name: groups[0].name })
      : groups.length > 1 ? t('plan_groups_in', '{count} groups assigned', { count: groups.length }) : ''
  ].filter(Boolean);
}

/** Asks everyone picked for the task (people get a request, groups are assigned): open places of it first, then new ones. */
async function askPeople(ev: AppEvent, roleName: string, asked: PlanPick[]) {
  const open = (ev.duties || []).filter((d: Duty) => sameName(d.roleName, roleName) && d.status === 'open');
  for (const pick of asked) {
    const place = open.shift();
    const target = { ...(pick.groupId ? { targetGroupId: pick.groupId } : { targetUserId: pick.userId }), sendEmail: true };
    await apiJson(place ? `/events/duties/${place.id}/assign` : dutiesPath(ev), 'POST', place ? target : { roleName, ...target }, t('duty_assign_error', 'Failed to assign'));
  }
}

/** A task without anyone yet (it stays on the roster as an open place). */
const addEmptyTask = (ev: AppEvent, roleName: string) =>
  apiJson(dutiesPath(ev), 'POST', { roleName }, t('duty_task_add_error', 'Failed to create the task'));

async function saveProgram(ev: AppEvent, items: ProgramItem[]) {
  const data = await apiJson<ProgramAnswer<ProgramItem>>(`/events/${encodeURIComponent(ev.id)}/program`, 'PUT', { items }, t('program_save_failed', 'The order of service could not be saved'));
  setProgramItems(ev.id, data.items || items);
}

/** Runs one change of the card: the card waits meanwhile, an error shows as a toast. One that [closes] the card leaves it as it was sent. */
async function run(work: () => Promise<void>, closes = false) {
  if (busy()) return;
  setBusy(true);
  if (closes) setSentFrom({ events: appEvents(), items: entryItems() });
  try {
    await work();
    if (!closes) setBusy(false);
  } catch (err) {
    setSentFrom(null);
    setBusy(false);
    showToast(errorMessage(err), 'error');
  }
}

/** An existing item without a task yet: its title becomes its task (and the item points to it). */
async function giveTask(ev: AppEvent, item: ProgramItem, items: ProgramItem[], title: string) {
  if (!sameName(item.who, title)) await saveProgram(ev, items.map(i => (i.id === item.id ? { ...i, who: title } : i)));
  setRole(title);
  return title;
}

/** An existing entry asks right away: open places of its task first, then new ones. */
export function askNow() {
  const ev = entryEvent();
  const asked = picks();
  const task = role();
  const item = entryItem();
  const items = entryItems();
  const title = item ? programItemTitle(item).trim() : '';
  if (!ev || !asked.length || !(task || item)) return;
  void run(async () => {
    const roleName = task || (await giveTask(ev, item!, items, title));
    await askPeople(ev, roleName, asked);
    await loadEventsData();
    setPicks([]);
    setPickQuery('');
    setAskOpen(false);
    showToast(sentTexts(asked).join(' · '));
  });
}

/** Adds the new entry: its people are asked, its task and its place in the order are saved. */
export function addEntry() {
  const ev = entryEvent();
  if (!ev) return;
  if (kind() === 'song' && !chosenSong()) return showToast(t('plan_song_missing', 'Please choose a song.'), 'error');
  const entryText = entryName();
  if (!entryText) return showToast(t('plan_name_missing', 'Please enter a name.'), 'error');
  const asked = picks();
  const commit = planCommit({
    items: entryItems(), roles: entryRoles(), title: programItemTitle, item: null, role: null, editing: false, entry: entryText,
    songId: chosenSong()?.id || '', inProgram: inProgram(), position: slot().place, minutes: minutes(), songKey: songKey(), note: note(), asking: asked.length > 0
  });
  const head = clash() === 'joinsTask' && asked.length
    ? t('plan_added_to', 'Added to “{name}”', { name: commit.roleName })
    : inProgram() || known().places.length
      ? t('plan_added_order', '“{name}” is in the order of service', { name: entryText })
      : t('plan_added_during', '“{name}” is under “During the event”', { name: entryText });
  void run(async () => {
    // People are asked through the duty roster (requests, reminders, apps)
    if (asked.length) await askPeople(ev, commit.roleName, asked);
    if (commit.emptyTask) await addEmptyTask(ev, commit.roleName);
    if (commit.program) await saveProgram(ev, commit.program);
    closeModal(PLAN_ENTRY_MODAL, false, true);
    showToast([head, ...sentTexts(asked)].join(' · '));
    await loadEventsData();
  }, true);
}

/** Saves what "When", "Key" and "Note" of an existing entry say. */
export function saveEdit() {
  const ev = entryEvent();
  if (!ev) return;
  const commit = planCommit({
    items: entryItems(), roles: entryRoles(), title: programItemTitle, item: entryItem(), role: role(), editing: true, entry: entryName(),
    songId: '', inProgram: inProgram(), position: slot().place, minutes: minutes(), songKey: songKey(), note: note(), asking: false
  });
  void run(async () => {
    // A task without a moment always stays on the roster (also when it leaves the order)
    if (commit.emptyTask) await addEmptyTask(ev, commit.roleName);
    if (commit.program) await saveProgram(ev, commit.program);
    closeModal(PLAN_ENTRY_MODAL, false, true);
    showToast(t('plan_saved', 'Saved'));
    await loadEventsData();
  }, true);
}

/** Does what the footer asked: deletes the entry (its people stay while another one needs them), or takes one person off it. */
export function confirmed() {
  const action = confirm();
  const ev = entryEvent();
  if (!action || !ev) return;
  if (action.kind === 'delete') {
    const task = role();
    const { sharing, program } = deletion();
    return void run(async () => {
      const leaving = sharing.length ? [] : (ev.duties || []).filter((d: Duty) => roleOf(d) === task);
      await Promise.all(leaving.map((d: Duty) => apiJson(`/events/duties/${d.id}`, 'DELETE')));
      if (program) await saveProgram(ev, program);
      closeModal(PLAN_ENTRY_MODAL, false, true);
      showToast(t('plan_deleted', 'Entry deleted'), 'info');
      await loadEventsData();
    }, true);
  }
  const duty = action.duty;
  void run(async () => {
    await apiJson(`/events/duties/${duty.id}`, 'DELETE', undefined, t('duty_remove_error', 'Failed to remove'));
    // The task stays (empty) when its last person goes
    if ((ev.duties || []).filter((d: Duty) => sameName(d.roleName, duty.roleName)).length === 1) await addEmptyTask(ev, duty.roleName || '');
    await loadEventsData();
    setConfirm(null);
    showToast(t('plan_person_removed', '{name} removed', { name: planWhoName(duty) || t('details_person', 'Person') }));
  });
}
