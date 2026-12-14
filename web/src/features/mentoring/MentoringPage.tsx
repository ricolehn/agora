// The mentoring tab: the intro with the mentor application, the sub-tabs (messages, find mentors and, for mentoring
// managers, the applications) and their views. On desktop the messages fill the window like a messenger: the
// conversations and the open chat in one frame as high as the window.
import { Show, createMemo } from 'solid-js';
import { t } from '../../app/i18n';
import { canManageMentoring } from '../../app/session';
import { Button } from '../../ui/Button';
import { PillTabs, type PillOption } from '../../ui/PillTabs';
import { ChatPane } from './ChatPane';
import { MENTOR_PILL, MentorsGrid } from './MentorsGrid';
import { ReviewList } from './ReviewList';
import { ThreadSidebar } from './ThreadList';
import { inChat, myMentorProfile, openMentorApplicationModal, pendingApplications, subTab, switchMentoringSubTab, unreadTotal, type SubTab } from './store';

export function MentoringPage() {
  // "Find mentors" and the applications are drawn once they are first chosen (their data loads then), then kept
  const findVisited = createMemo<boolean>(seen => !!seen || subTab() === 'find');
  const reviewVisited = createMemo<boolean>(seen => !!seen || subTab() === 'review');
  return (
    <div class={['flex w-full min-w-0 flex-col gap-2.5 md:gap-4', { 'md:h-[calc(100dvh-2*var(--desktop-page-top))] md:min-h-[560px]': subTab() === 'chats' }]}>
      {/* Phones: the intro card with the tabs under it. Desktop: one slim row - the title, the tabs, the mentor button */}
      <div class="flex flex-col gap-2.5 md:flex-row md:flex-wrap md:items-center md:gap-x-6 md:gap-y-3">
        <Intro />
        <SubTabs />
      </div>
      <div class={subTab() === 'chats' ? 'block md:flex md:min-h-0 md:flex-1 md:flex-col' : 'hidden'}>
        <ChatsLayout />
      </div>
      <div class={subTab() === 'find' ? 'block' : 'hidden'}>
        <Show when={findVisited()}>
          <MentorsGrid />
        </Show>
      </div>
      <div class={subTab() === 'review' ? 'block' : 'hidden'}>
        <Show when={reviewVisited()}>
          <ReviewList />
        </Show>
      </div>
    </div>
  );
}

function Intro() {
  const action = () => {
    const status = myMentorProfile()?.status;
    if (status === 'approved') return t('mentoring_my_profile_btn', 'My Mentor Profile');
    if (status === 'pending') return t('mentoring_pending_profile_btn', '⏳ Application in Review');
    return t('mentoring_apply_btn', 'Apply as mentor');
  };
  return (
    <div
      class={[
        // Desktop: no card - its title and button join the row of the tabs
        'relative flex flex-wrap items-center gap-x-[18px] gap-y-1.5 rounded-[26px] border border-hairline px-[22px] pt-[22px] pb-5 text-left shadow-card md:contents',
        '[background:radial-gradient(120%_140%_at_100%_0%,rgba(var(--brand-rgb),0.14)_0%,transparent_55%),radial-gradient(90%_120%_at_0%_100%,rgba(20,168,124,0.08)_0%,transparent_60%),var(--surface)]',
        'dark:[background:radial-gradient(120%_140%_at_100%_0%,rgba(var(--brand-rgb),0.08)_0%,transparent_55%),var(--surface)]'
      ]}
    >
      <div class="min-w-0 flex-[1_1_260px] md:flex-[1_1_0]">
        <h2 class="m-0 text-[1.7rem] leading-[1.15] font-[750] tracking-[-0.03em] text-text dark:text-[#e4ded6] md:text-145">
          {t('mentoring_title', 'Mentoring')}
        </h2>
        <p class="m-0 mt-1.5 max-w-[520px] text-95 leading-normal text-text-secondary md:mt-0 md:truncate md:text-82">
          {t('mentoring_subtitle', 'Personal support, open ears & anonymous conversations')}
        </p>
      </div>
      <div class="mt-2 flex flex-[0_0_auto] items-center justify-start md:order-last md:mt-0 md:ml-auto">
        <Button id="mentor-apply-btn" class={`${MENTOR_PILL} max-md:h-[38px] max-md:w-full max-md:max-w-[280px]`} onClick={() => openMentorApplicationModal()}>
          {action()}
        </Button>
      </div>
    </div>
  );
}

// The mentoring's segments (.mentoring-nav-segment): sharing the width; on phones a little tighter, three fit
const TAB_SIZE =
  'flex flex-[1_1_0] min-w-0 items-center justify-center gap-1.5 px-2 py-2 text-90 whitespace-nowrap overflow-hidden text-ellipsis ' +
  'max-md:gap-[5px] max-md:py-[7px] max-mini:px-1 max-mini:text-82';

// One set of tabs for the page's life: texts, counts and the review tab's visibility are getters, so a new count
// changes the badge instead of building new tabs
const SUB_TABS: PillOption<SubTab>[] = [
  {
    value: 'chats',
    id: 'mentoring-tab-chats',
    get label() {
      return t('mentoring_tab_chats', 'Messages');
    },
    get badge() {
      return unreadTotal();
    }
  },
  {
    value: 'find',
    id: 'mentoring-tab-find',
    get label() {
      return t('mentoring_tab_find', 'Find mentors');
    }
  },
  {
    value: 'review',
    id: 'mentoring-tab-review',
    badgeDanger: true,
    get label() {
      return t('mentoring_tab_review', 'Applications');
    },
    get badge() {
      return pendingApplications();
    },
    // Only for mentoring managers
    get hidden() {
      return !canManageMentoring();
    }
  }
];

function SubTabs() {
  return (
    <div class="w-full md:w-[360px]">
      <PillTabs
        value={subTab()}
        onChange={value => switchMentoringSubTab(value)}
        class="w-full max-w-[520px] max-md:max-w-full max-md:min-w-0 max-md:overflow-x-auto"
        tabClass={TAB_SIZE}
        options={SUB_TABS}
      />
    </div>
  );
}

/** The conversations beside the chat in one frame (desktop) or instead of it (phones). */
function ChatsLayout() {
  return (
    <div
      id="mentoring-threads-layout"
      class={[
        'flex min-h-0 flex-col',
        'md:grid md:flex-1 md:grid-cols-[300px_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] md:overflow-hidden md:rounded-[22px] md:border md:border-hairline md:bg-surface md:shadow-card wide:grid-cols-[340px_minmax(0,1fr)]',
        inChat() ? 'max-md:h-[clamp(300px,calc(100dvh_-_var(--mentoring-mobile-chrome)),100dvh)]' : 'max-md:h-auto'
      ]}
    >
      <ThreadSidebar />
      <ChatPane />
    </div>
  );
}
