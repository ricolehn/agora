// The registration card of the event page: places taken (and the minimum), how the registration ended once the event
// is over, and the participants (removable by those who may edit the event; guests without an account are marked).
// Signing up and off happens in the bar at the page's foot (SignUpBar) as long as one can.
import type { JSX } from '@solidjs/web';
import { For, Show, createDeferred } from 'solid-js';
import { apiJson } from '../../app/api';
import { t } from '../../app/i18n';
import { confirmAction } from '../../app/toast';
import { Avatar } from '../../ui/Avatar';
import { Button } from '../../ui/Button';
import { ProgressBar } from '../../ui/feedback';
import { Icon, type IconName } from '../../ui/Icon';
import { formatEventDateSpanCompact, eventTimeRange } from './format';
import { eventAction, isEventPast, toggleEventRegistration, type AppEvent } from './store';
import type { Attendee, AttendeeList, EventFacts } from './types';

/** "1 of 2 places taken · 1 free · 3 more needed (min. 4)" (members and guests count alike). */
export function capacityText(ev: EventFacts) {
  const max = ev.maxParticipants || 0;
  const count = ev.registeredCount || 0;
  const min = ev.minParticipants || 0;
  const free = Math.max(0, max - count);
  return [
    max > 0 ? t('events_capacity_taken', '{count} of {max} places taken', { count, max }) : t('events_registered_count', '{count} registered', { count }),
    max > 0 ? (free > 0 ? t('events_capacity_free', '{count} free', { count: free }) : t('events_capacity_full', 'fully booked')) : '',
    min > 0
      ? count >= min
        ? t('events_capacity_min_reached', 'minimum of {count} reached', { count: min })
        : t('events_capacity_min_missing', '{missing} more needed (min. {count})', { missing: min - count, count: min })
      : ''
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The bar of places taken (only with a maximum). */
export function CapacityBar(props: { event: EventFacts; class?: string }) {
  const max = () => props.event.maxParticipants || 0;
  const count = () => props.event.registeredCount || 0;
  const full = () => max() > 0 && count() >= max();
  return (
    <Show when={max() > 0}>
      <ProgressBar
        class={['border border-border-light', props.class ?? 'mt-3']}
        fill={full() ? 'bg-[linear-gradient(90deg,#f59e0b_0%,#ef4444_100%)]' : undefined}
        percent={(count() / max()) * 100}
      />
    </Show>
  );
}

const BANNER: Record<'registered' | 'waitlist' | 'past', { box: string; icon: string }> = {
  registered: { box: 'border-[rgba(16,185,129,0.3)] bg-[rgba(16,185,129,0.08)]', icon: 'bg-[#10b981]' },
  waitlist: { box: 'border-[rgba(245,158,11,0.3)] bg-[rgba(245,158,11,0.08)]', icon: 'bg-[#f59e0b]' },
  past: { box: 'border-border-light bg-surface-alt', icon: 'bg-[#a8a29e]' }
};

/** A status band of the registration card: my place, the waiting list, or why it is closed. */
export function RegBanner(props: { kind: keyof typeof BANNER; icon: IconName; title: JSX.Element; sub?: JSX.Element; action?: JSX.Element }) {
  return (
    <div class={['flex items-center gap-3 rounded-[14px] border px-3 py-2.5', BANNER[props.kind].box]}>
      <span class={['flex size-[30px] shrink-0 items-center justify-center rounded-full text-white', BANNER[props.kind].icon]}>
        <Icon name={props.icon} size={16} strokeWidth={2.5} />
      </span>
      <div class="flex min-w-0 flex-1 flex-col text-80 text-text-secondary">
        <strong class="text-92 font-bold text-text">{props.title}</strong>
        <Show when={props.sub}>
          <span>{props.sub}</span>
        </Show>
      </div>
      {props.action}
    </div>
  );
}

/** "Unregister" / "Leave" at the end of a status band. */
export function RegBannerAction(props: { onClick: () => void; children: JSX.Element }) {
  return (
    <button
      type="button"
      class="cursor-pointer rounded-full border-0 bg-transparent px-1.5 py-2 text-85 font-bold text-text-secondary hover:bg-[rgba(239,68,68,0.08)] hover:text-danger"
      onClick={() => props.onClick()}
    >
      {props.children}
    </button>
  );
}

// --- Participants ---
type Attendees = Pick<AttendeeList, 'eventId' | 'registered' | 'waitlist'>;

async function removeEventAttendee(eventId: string, userId: string) {
  if (!confirmAction(t('events_attendee_remove_confirm', 'Do you really want to remove this participant from the list?'))) return;
  await eventAction(`/events/${eventId}/attendees/${userId}`, 'DELETE', undefined, {
    success: t('events_attendee_removed', 'Participant removed'),
    successType: 'info',
    error: t('events_attendee_remove_error', 'Failed to remove the participant'),
    useServerError: false
  });
}

const ageText = (age: number | undefined) => (age !== undefined && Number.isFinite(age) ? ` · ${t('events_attendee_age', 'Age {age}', { age })}` : '');

function AttendeeRow(props: { event: AppEvent; attendee: Attendee; waiting: boolean }) {
  const att = () => props.attendee;
  return (
    <div class="flex items-center gap-2.5 px-0.5 py-1.5">
      <Avatar
        uid={att().guest ? null : att().userId}
        name={att().name}
        size={32}
        initialsClass="text-72"
        class={props.waiting ? 'bg-[rgba(245,158,11,0.15)] bg-none' : undefined}
      />
      <Show
        when={att().guest}
        fallback={<span class="min-w-0 flex-1 truncate text-90 font-semibold text-text">{att().name}</span>}
      >
        {/* Guests signed up without an account (shared link): marked; the e-mail address and age only reach editors */}
        <span class="flex min-w-0 flex-1 flex-col gap-px">
          <span class="truncate text-90 font-semibold text-text">
            {att().name}{' '}
            <span class="ml-1 inline-block rounded-full bg-[color-mix(in_srgb,var(--primary)_12%,transparent)] px-[7px] py-px align-[1px] text-66 font-extrabold uppercase tracking-[0.04em] text-primary-dark dark:text-primary">
              {t('events_attendee_guest', 'Guest')}
            </span>
          </span>
          <Show when={att().email}>
            <span class="truncate text-75 font-medium text-text-secondary">
              <a href={`mailto:${att().email}`} class="text-inherit underline">{att().email}</a>
              {ageText(att().age)}
            </span>
          </Show>
        </span>
      </Show>
      <Show when={props.event.canEdit}>
        <button
          type="button"
          class="inline-flex size-7 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-text-secondary hover:bg-[rgba(239,68,68,0.1)] hover:text-danger"
          title={props.waiting ? t('events_attendee_remove_waitlist', 'Remove from waiting list') : t('events_attendee_remove', 'Remove participant')}
          aria-label={t('btn_remove', 'Remove')}
          onClick={() => void removeEventAttendee(props.event.id, att().userId)}
        >
          <Icon name="x" size={13} strokeWidth={2.5} />
        </button>
      </Show>
    </div>
  );
}

function AttendeesList(props: { event: AppEvent; attendees: Attendees | null }) {
  const list = () => (props.attendees?.eventId === props.event.id ? props.attendees : null);
  const registered = () => list()?.registered || [];
  const waitlist = () => list()?.waitlist || [];
  const stack = () => registered().slice(0, 5);
  return (
    <details class="group/att mt-3 border-t border-border-light">
      <summary class="flex cursor-pointer list-none select-none items-center gap-2.5 pb-0.5 pt-3 [&::-webkit-details-marker]:hidden">
        <Show when={stack().length}>
          <div class="flex items-center pl-1.5">
            <For each={stack()} keyed={att => att.userId}>
              {att => <Avatar uid={att().guest ? null : att().userId} name={att().name} size={28} initialsClass="text-66" class="-ml-1.5 border-2 border-surface" />}
            </For>
            <Show when={registered().length > stack().length}>
              <span class="-ml-1.5 inline-flex h-7 min-w-7 items-center justify-center rounded-full border-2 border-surface bg-surface-alt px-1.5 text-70 font-extrabold text-text-secondary">
                +{registered().length - stack().length}
              </span>
            </Show>
          </div>
        </Show>
        <span class="inline-flex min-w-0 flex-1 items-center gap-2 text-90 font-bold text-text">
          <span>{list() && !registered().length ? t('events_attendees_none', 'Nobody registered yet') : t('events_attendees', 'Participants')}</span>
          <Show when={registered().length}>
            <span class="inline-flex h-5 min-w-[22px] items-center justify-center rounded-full border border-border-light bg-surface-alt px-[7px] text-72 font-extrabold text-text-secondary">
              {registered().length}
            </span>
          </Show>
        </span>
        <span class="inline-flex text-text-secondary transition-transform duration-200 ease-[ease] group-open/att:rotate-180">
          <Icon name="chevronDown" size={14} strokeWidth={2.5} />
        </span>
      </summary>
      <div class="flex flex-col pt-2">
        <Show
          when={registered().length || waitlist().length}
          fallback={<div class="px-0.5 py-2 text-85 text-text-secondary">{t('events_attendees_empty', 'As soon as someone registers, they will appear here.')}</div>}
        >
          <For each={registered()} keyed={att => att.userId}>
            {att => <AttendeeRow event={props.event} attendee={att()} waiting={false} />}
          </For>
          <Show when={waitlist().length}>
            <div class="mx-0.5 mb-0.5 mt-2.5 text-72 font-extrabold uppercase tracking-[0.6px] text-[#d97706]">
              {t('home_waitlist', 'Waiting list')} · {waitlist().length}
            </div>
            <For each={waitlist()} keyed={att => att.userId}>
              {att => <AttendeeRow event={props.event} attendee={att()} waiting />}
            </For>
          </Show>
        </Show>
      </div>
    </details>
  );
}

/** Once the event is over (no sign-up bar any more): how the registration ended. */
function RegistrationEnded(props: { event: AppEvent }) {
  const was = () => props.event.myRegistration?.status === 'registered';
  return (
    <div class="mt-3.5">
      <RegBanner
        kind="past"
        icon={was() ? 'check' : 'clock'}
        title={was() ? t('events_reg_was_registered', 'You were registered') : t('events_reg_closed', 'Registration has closed')}
        sub={t('events_reg_event_over', 'The event is over.')}
      />
    </div>
  );
}

/** The bar at the foot of the event page while one can still sign up: my state or the places left, the one thing to do. */
export function SignUpBar(props: { event: AppEvent }) {
  const ev = () => props.event;
  const status = () => ev().myRegistration?.status;
  const signedUp = () => status() === 'registered' || status() === 'waitlist';
  const max = () => ev().maxParticipants || 0;
  const count = () => ev().registeredCount || 0;
  const state = () =>
    status() === 'registered'
      ? { text: t('events_signed_up', "You're in"), color: 'text-success' }
      : status() === 'waitlist'
        ? { text: t('home_waitlist', 'Waiting list'), color: 'text-warning' }
        : ev().isFull
          ? { text: t('events_status_full', 'Fully booked'), color: 'text-danger' }
          : max()
            ? { text: t('events_places_left', 'Places left: {count}', { count: Math.max(0, max() - count()) }), color: 'text-text' }
            : { text: t('events_registered_count', '{count} registered', { count: count() }), color: 'text-text' };
  const action = () =>
    status() === 'registered'
      ? t('events_reg_unregister', 'Unregister')
      : status() === 'waitlist'
        ? t('events_reg_leave', 'Leave')
        : ev().isFull
          ? t('home_waitlist', 'Waiting list')
          : t('events_reg_register', 'Register');
  return (
    <div class="flex shrink-0 items-center gap-3 border-t border-hairline bg-[var(--frost-surface)] px-5 pt-3 pb-[calc(12px+env(safe-area-inset-bottom,0px))] [backdrop-filter:var(--frost)]">
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <strong class={['flex items-center gap-1 text-95 font-bold', state().color]}>
          <Show when={status() === 'registered'}>
            <Icon name="check" size={16} strokeWidth={2.5} class="shrink-0" />
          </Show>
          <span class="truncate">{state().text}</span>
        </strong>
        {/* How full it is while one can still sign up; once in, when it is */}
        <Show
          when={max() && !signedUp()}
          fallback={
            <span class="truncate text-80 text-text-secondary">
              {[formatEventDateSpanCompact(ev().date, ev().endDate), eventTimeRange(ev())].filter(Boolean).join(' · ')}
            </span>
          }
        >
          <CapacityBar event={ev()} class="w-[150px] max-w-full" />
        </Show>
      </div>
      <Button
        variant={signedUp() || ev().isFull ? 'secondary' : 'primary'}
        class="gap-2"
        onClick={() => void toggleEventRegistration(ev().id, status() || 'none')}
      >
        <Show when={!signedUp()}>
          <Icon name={ev().isFull ? 'clock' : 'check'} size={15} strokeWidth={2.5} />
        </Show>
        <span>{action()}</span>
      </Button>
    </div>
  );
}

/** The card head: symbol, "Registration", the places (also the guests' page uses it). */
export function RegistrationHead(props: { event: EventFacts }) {
  return (
    <>
      <div class="flex min-w-0 items-center gap-3">
        <div class="flex size-[38px] shrink-0 items-center justify-center rounded-xl bg-brand/14 text-primary">
          <Icon name="users" size={18} />
        </div>
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-100 font-extrabold text-text">{t('events_registration', 'Registration')}</span>
          <span class="text-82 text-text-secondary">{capacityText(props.event)}</span>
        </div>
      </div>
      <CapacityBar event={props.event} />
    </>
  );
}

export function RegistrationCard(props: { event: AppEvent }) {
  // The participants of the event, asked again with every state of it (a registration, a live update): an older
  // answer never replaces a newer one, and nothing waits for them (none until the first answer; a failed load keeps
  // the last ones)
  const attendees = createDeferred<Attendees | null>(
    async previous => {
      const eventId = props.event.id;
      try {
        const data = await apiJson<Partial<AttendeeList>>(`/events/${eventId}/attendees`);
        return { eventId, registered: data.registered || [], waitlist: data.waitlist || [] };
      } catch (err) {
        console.warn('Failed to load event attendees:', err);
        return previous ?? null;
      }
    },
    { loadingValue: null }
  );
  return (
    <div class="rounded-[20px] border border-border-light bg-surface px-4 py-3.5 shadow-card">
      <RegistrationHead event={props.event} />
      <Show when={isEventPast(props.event)}>
        <RegistrationEnded event={props.event} />
      </Show>
      <AttendeesList event={props.event} attendees={attendees()} />
    </div>
  );
}
