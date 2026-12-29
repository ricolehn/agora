// The entry card of an event's plan apart from its drawing (pure functions, tested in tests/frontend.test.js): the small
// order of "When" with its gaps and times, the names and people the card offers, and what saving an entry does to the
// duty roster and the order of service. The Android app's card works the same way (PlanEntryLogic.kt there).
import { normalizeSearch } from './songbook.ts';

/** An item of the order of service (backend/program.js): a title or a song (in a key of its own), who, how long. */
export interface PlanItem {
    id: string;
    title?: string;
    who?: string;
    songId?: string;
    songKey?: string;
    minutes?: number | null;
    note?: string;
}

/** A duty of the roster, as far as the card reads it. */
export interface PlanDuty {
    roleName?: string;
    status?: string;
    assignedUser?: string;
    assignedUserName?: string;
    requestedUser?: string;
    requestedUserName?: string;
    assignedGroup?: string;
    assignedGroupName?: string;
}

/** A member the card can ask (the event's candidates). */
export interface PlanCandidate {
    id: string;
    name: string;
    email?: string;
}

/** Durations offered as chips in "When" (0: without a duration); any other is typed. */
export const PLAN_DURATIONS = [0, 5, 10, 15, 20, 30, 45];
/** Keys offered as chips for a song, as the songbook writes them; any other is typed. */
export const PLAN_KEYS = ['C', 'D', 'E', 'F', 'G', 'A', 'H', 'B'];
export const PLAN_NAME_MAX = 80;
export const PLAN_NOTE_MAX = 300;
export const PLAN_MINUTES_MAX = 600;
/** A typed key is at most "F#m": the server keeps no longer one (cleanKey in backend/songbook.js). */
export const PLAN_KEY_MAX = 3;
/** A new task starts with this duration once it goes into the order, a song with PLAN_SONG_MINUTES. */
export const PLAN_TASK_MINUTES = 10;
export const PLAN_SONG_MINUTES = 5;

export const sameName = (a: unknown, b: unknown) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/** A clock time [minutes] later (round the clock): addMinutes('23:50', 20) is '00:10'. */
export function addMinutes(hhmm: string, minutes: number) {
    const [h, m] = hhmm.split(':').map(Number);
    const total = (((h * 60 + m + minutes) % 1440) + 1440) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Whether the event has a start time the order counts from (15:00). */
export const planHasStart = (start: string | undefined) => /^\d{1,2}:\d{2}$/.test(start || '');

/** The roster task an item stands for: the one named under "who", else the one with the item's title. */
export function planItemTask<T extends PlanItem>(item: T, roles: string[], title: (item: T) => string): string | null {
    return roles.find(role => sameName(role, item.who)) || roles.find(role => sameName(role, title(item))) || null;
}

/** One line of the small order in "When": a gap the entry can go into, or an item that is there. */
export type PlanSlotLine =
    /** The gap before the item at [index] (or after the last); [time] its clock time (null without a start time). */
    | { kind: 'gap'; index: number; selected: boolean; time: string | null }
    /** An item once the entry is in: its start [time] (null without a duration or a start time: then its [place] in
     *  the order is shown) and the minutes it [shift]s by against the plan as it is (below 0: earlier). */
    | { kind: 'item'; title: string; time: string | null; place: number; shift: number };

/**
 * Where an entry sits in the order: its [place] among the others (0: at the start), its time span ([start] null
 * without a start time of the event), the end of the whole order with it ([finish]), the item before it ([after], null:
 * at the start), the minutes every timed item after it [moves] by (null when they move differently or there is none)
 * and the [lines] of the small order with its gaps.
 */
export interface PlanSlot {
    place: number;
    minutes: number;
    start: string | null;
    end: string | null;
    finish: string | null;
    after: string | null;
    last: boolean;
    moves: number | null;
    lines: PlanSlotLine[];
}

/** The running sums of the minutes: [0, a, a + b, …]. */
function runningMinutes(items: PlanItem[]) {
    const sums = [0];
    items.forEach((item, i) => sums.push(sums[i] + (Number(item.minutes) || 0)));
    return sums;
}

/**
 * The entry at [position] among the other items of the order with [minutes]: when it starts and ends, and how the
 * others move against now. [items] is the order as it is ([titles] their titles) and [own] the index of the entry's
 * own item in it (-1 for a new entry, which has no place yet): it leaves its place and goes to [position].
 */
export function planSlot(items: PlanItem[], titles: string[], own: number, eventStart: string | undefined, position: number, minutes: number): PlanSlot {
    const now = runningMinutes(items);
    const others = items.map((_, i) => i).filter(i => i !== own);
    const place = Math.min(Math.max(0, position), others.length);
    const length = Math.max(0, minutes);
    const timed = planHasStart(eventStart);
    const offsets = runningMinutes(others.map(i => items[i]));
    const at = (offset: number) => (timed ? addMinutes(eventStart!, offset) : null);
    const hasTime = (i: number) => timed && (Number(items[others[i]].minutes) || 0) > 0;
    const startOf = (i: number) => offsets[i] + (i >= place ? length : 0);
    const shifts = others.map((index, i) => (hasTime(i) ? startOf(i) - now[index] : 0));
    const lines: PlanSlotLine[] = [];
    for (let i = 0; i <= others.length; i++) {
        lines.push({ kind: 'gap', index: i, selected: i === place, time: at(offsets[i]) });
        if (i < others.length) {
            lines.push({ kind: 'item', title: titles[others[i]] ?? '', time: hasTime(i) ? at(startOf(i)) : null, place: i + 1 + (i >= place ? 1 : 0), shift: shifts[i] });
        }
    }
    const moving = [...new Set(others.map((_, i) => i).filter(i => i >= place && hasTime(i)).map(i => shifts[i]))];
    return {
        place,
        minutes: length,
        start: at(offsets[place]),
        end: at(offsets[place] + length),
        finish: at(offsets[others.length] + length),
        after: place > 0 ? (titles[others[place - 1]] ?? null) : null,
        last: place === others.length,
        moves: moving.length === 1 ? moving[0] : null,
        lines
    };
}

/**
 * Names to offer while a new entry is named: the server's usual tasks first, then the tasks used most across all
 * events; none that this plan already has ([taken]), each once.
 */
export function planSuggestions(defaults: string[], events: Array<{ duties?: PlanDuty[] }>, taken: string[], limit = 6): string[] {
    const counts = new Map<string, number>();
    const spelling = new Map<string, string>();
    for (const event of events) {
        const names = new Map<string, string>();
        for (const duty of event.duties || []) {
            const name = String(duty.roleName || '').trim();
            if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
        }
        for (const [key, name] of names) {
            counts.set(key, (counts.get(key) || 0) + 1);
            if (!spelling.has(key)) spelling.set(key, name);
        }
    }
    // The most used first (a stable sort: the same count keeps the order they were met in)
    const frequent = [...counts].sort((a, b) => b[1] - a[1]).map(([key]) => spelling.get(key) || key);
    const used = new Set(taken.map(name => String(name || '').trim().toLowerCase()));
    const seen = new Set<string>();
    const result: string[] = [];
    for (const name of [...defaults.map(d => String(d || '').trim()), ...frequent]) {
        const key = name.toLowerCase();
        if (!name || used.has(key) || seen.has(key)) continue;
        seen.add(key);
        result.push(name);
        if (result.length === limit) break;
    }
    return result;
}

/** The suggestions for what was typed: all of them while nothing (or exactly one of them) is typed, else those containing it. */
export function planMatchingSuggestions(pool: string[], typed: string): string[] {
    const text = typed.trim();
    if (!text || pool.some(name => sameName(name, text))) return pool;
    const query = normalizeSearch(text);
    return pool.filter(name => normalizeSearch(name).includes(query));
}

export const planCandidateName = (candidate: PlanCandidate) => candidate.name || candidate.email || '';

/** Members for the chips: who helps most often (across all events) first, then by name. */
export function planRankPeople<T extends PlanCandidate>(candidates: T[], events: Array<{ duties?: PlanDuty[] }>): T[] {
    const counts = new Map<string, number>();
    for (const event of events) {
        for (const duty of event.duties || []) {
            for (const id of new Set([duty.assignedUser, duty.requestedUser].filter(Boolean) as string[])) counts.set(id, (counts.get(id) || 0) + 1);
        }
    }
    const byName = (a: T, b: T) => planCandidateName(a).localeCompare(planCandidateName(b), undefined, { sensitivity: 'base' });
    return [...candidates].sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0) || byName(a, b));
}

/** Members whose name or e-mail contains [query] (all of them for an empty query). */
export function planFindPeople<T extends PlanCandidate>(people: T[], query: string): T[] {
    const text = normalizeSearch(query.trim());
    return text ? people.filter(p => normalizeSearch(p.name).includes(text) || normalizeSearch(p.email || '').includes(text)) : people;
}

const askedFor = (duty: PlanDuty) => duty.status === 'requested' || duty.status === 'declined';
/** Someone stands for the duty: a member asked or doing it, or a group. */
export const planHasAssignee = (duty: PlanDuty) => !!(duty.assignedUser || duty.requestedUser || duty.assignedGroup || duty.assignedGroupName);
/** A group is assigned to the duty. */
export const planIsGroup = (duty: PlanDuty) => duty.status === 'assigned' && !!(duty.assignedGroupName || duty.assignedGroup);
/** The member a duty is about: the one asked (also once they said no), else the one doing it. */
export const planUserId = (duty: PlanDuty) => (askedFor(duty) ? duty.requestedUser : duty.assignedUser) || '';
/** Who does a duty: the group, or the person asked or doing it ('' when the server sent no name). */
export function planWhoName(duty: PlanDuty) {
    if (planIsGroup(duty)) return duty.assignedGroupName || duty.assignedGroup || '';
    return (askedFor(duty) ? duty.requestedUserName : duty.assignedUserName) || '';
}

export const planFirstName = (name: string) => name.trim().split(/\s+/)[0] || '';

/** Short names for chips: the first name, the whole name where another one starts the same. */
export function planShortNames(names: string[]): string[] {
    const firsts = names.map(planFirstName);
    return names.map((name, i) => (firsts.filter(first => first.toLowerCase() === firsts[i].toLowerCase()).length > 1 ? name.trim() : firsts[i]));
}

/** "Jonas, Mia and Band": [pair] joins the comma list of all but the last with the last. */
export function planAndList(names: string[], pair: (rest: string, last: string) => string): string {
    if (names.length < 2) return names[0] ?? '';
    return pair(names.slice(0, -1).join(', '), names[names.length - 1]);
}

/** The items of the order that show the people of the task [name], also as long as nobody is on it. */
const planPlaces = <T extends PlanItem>(items: T[], roles: string[], title: (item: T) => string, name: string) =>
    items.filter(item => sameName(planItemTask(item, [...roles, name], title), name));

/**
 * What the plan already has under the name of a new entry: the [task] whoever is picked joins (null: none so far) and the
 * [places] of the order where its people are. A song or an item is known by its title too, and stands for the task it is on.
 */
export interface PlanKnown<T extends PlanItem> {
    task: string | null;
    places: T[];
}

export function planKnown<T extends PlanItem>(items: T[], roles: string[], title: (item: T) => string, entry: string): PlanKnown<T> {
    if (!entry.trim()) return { task: null, places: [] };
    const task =
        roles.find(role => sameName(role, entry)) ??
        items.filter(item => sameName(title(item), entry)).map(item => planItemTask(item, roles, title)).find(role => role !== null) ??
        null;
    return { task, places: planPlaces(items, roles, title, task ?? entry) };
}

/**
 * How a new entry meets what the plan already has under its name (the card says what adding it does). Nothing in the
 * order moves for it:
 * - joinsTask: whoever is picked joins what has the name, wherever it is
 * - taskIntoOrder: a task during the event has the name and the entry goes into the order: the task moves there
 * - onceMore: the order has the name and the entry goes there too: it comes in once more, for the same people
 */
export type PlanClash = 'none' | 'joinsTask' | 'taskIntoOrder' | 'onceMore';

export function planClash(known: PlanKnown<PlanItem>, inProgram: boolean): PlanClash {
    if (known.places.length) return inProgram ? 'onceMore' : 'joinsTask';
    if (known.task !== null) return inProgram ? 'taskIntoOrder' : 'joinsTask';
    return 'none';
}

/**
 * The item of the order an existing entry is: the one that was clicked ([itemId]) and never another one of its task. A task
 * during the event ([role]) has one only once the plan shows its people there, not where an item just has the same name.
 */
export function planEntryItem<T extends PlanItem>(items: T[], roles: string[], title: (item: T) => string, itemId: string | undefined, role: string | null): T | null {
    if (itemId) return items.find(item => item.id === itemId) || null;
    return (role && items.find(item => planItemTask(item, roles, title) === role)) || null;
}

/**
 * The task an [item] of the order becomes for the whole event: the one it is on ([role]) with everyone on it, or one by its
 * title while other items are on that, where everyone stays. null: the order has that name elsewhere too, only the item goes.
 */
export function planDuringTask<T extends PlanItem>(items: T[], roles: string[], title: (item: T) => string, item: T, role: string | null): string | null {
    const others = items.filter(i => i.id !== item.id);
    return [role ?? '', title(item)].find(name => name.trim() && !planPlaces(others, roles, title, name).length) ?? null;
}

/**
 * What saving an entry does: the task ([roleName]) the people are asked for, whether an empty task has to be added (a
 * task without people and without a place in the order would vanish otherwise) and the order of service afterwards
 * ([program], null: unchanged).
 */
export interface PlanCommit {
    roleName: string;
    hasTask: boolean;
    emptyTask: boolean;
    program: PlanItem[] | null;
}

/** An entry as it is saved: [item] and [role] of an existing one ([editing]), what the card shows for it. */
export interface PlanCommitInput<T extends PlanItem> {
    items: T[];
    roles: string[];
    title: (item: T) => string;
    item: T | null;
    role: string | null;
    editing: boolean;
    /** The entry's name (a new song's title). */
    entry: string;
    /** The song a new entry is ('' for a task). */
    songId: string;
    inProgram: boolean;
    position: number;
    minutes: number | null;
    songKey: string;
    note: string;
    /** People or groups are asked with it. */
    asking: boolean;
}

// Two orders are the same when every item says the same (the server leaves out what is empty)
const itemFacts = (item: PlanItem) => [item.id, item.title || '', item.who || '', item.songId || '', item.songKey || '', item.minutes ?? null, item.note || ''];
const sameItems = (a: PlanItem[], b: PlanItem[]) => JSON.stringify(a.map(itemFacts)) === JSON.stringify(b.map(itemFacts));

/**
 * Saving a new entry or an existing one. The item of an existing entry is updated and moved to [position], or leaves the
 * order and becomes a task of the event (see planDuringTask). A new entry only ever adds: an item of its own at
 * [position], or people to the task it names (see planKnown).
 */
export function planCommit<T extends PlanItem>(input: PlanCommitInput<T>): PlanCommit {
    const { items, roles, item } = input;
    const known = input.editing ? null : planKnown(items, roles, input.title, input.entry);
    const during = item && !input.inProgram ? planDuringTask(items, roles, input.title, item, input.role) : null;
    const roleName = during || input.role || known?.task || roles.find(role => sameName(role, input.entry)) || input.entry;
    const hasTask = roles.some(role => sameName(role, roleName));
    // An item whose "who" is plain text keeps it: an empty task under its title would take the text's place in its row
    const textWho = !!item && !input.role && !!item.who?.trim();
    const open = known ? !input.inProgram && !known.places.length : input.inProgram ? !textWho : during !== null;
    const emptyTask = open && !input.asking && !hasTask;
    const next: PlanItem[] = item ? items.filter(i => i.id !== item.id) : [...items];
    if (input.inProgram) {
        const duration = input.minutes === null ? null : Math.min(Math.max(0, input.minutes), PLAN_MINUTES_MAX);
        const note = input.note.trim().slice(0, PLAN_NOTE_MAX);
        const songKey = input.songId || item?.songId ? input.songKey.trim() : '';
        const placed: PlanItem = item
            ? { ...item, minutes: duration, note, songKey }
            : {
                  id: '',
                  title: input.songId ? '' : input.entry,
                  who: input.asking || hasTask || input.editing ? roleName : '',
                  songId: input.songId,
                  minutes: duration,
                  note,
                  songKey
              };
        next.splice(Math.min(Math.max(0, input.position), next.length), 0, placed);
    }
    return { roleName, hasTask, emptyTask, program: sameItems(next, items) ? null : next };
}

/**
 * What deleting an entry does: its own item leaves the order, no other one ([program] afterwards, null: unchanged). Its task
 * goes with everyone who is on it, unless other items of the order are on the same task ([sharing]): then they all stay.
 */
export interface PlanDeletion<T extends PlanItem> {
    sharing: T[];
    program: T[] | null;
}

export function planDelete<T extends PlanItem>(items: T[], roles: string[], title: (item: T) => string, item: T | null, role: string | null): PlanDeletion<T> {
    const rest = items.filter(i => i.id !== item?.id);
    return {
        sharing: role ? rest.filter(i => planItemTask(i, roles, title) === role) : [],
        program: rest.length === items.length ? null : rest
    };
}
