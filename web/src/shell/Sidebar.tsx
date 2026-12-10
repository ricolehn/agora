// The navigation on desktop: a sidebar on the left with the community's logo and name, the main entries one below the
// other and the own profile at its foot (it opens the profile menu). Up to lg it is a narrow rail of symbols.
import { For, Show } from 'solid-js';
import { appName, logoSrc } from '../app/config';
import { t } from '../app/i18n';
import { NAV_ENTRIES, isActiveNav, type NavEntry } from '../app/nav';
import { switchTab } from '../app/router';
import { currentUser } from '../app/session';
import { profileMenuOpen, toggleProfileMenu } from '../app/shell';
import { fullName } from '../app/util';
import { CountBadge } from '../ui/feedback';
import { Icon } from '../ui/Icon';
import { ProfilePicture, profileRingClass } from './ProfileMenu';

// The rows of the sidebar: full width with the name from lg, a round button of the symbol in the rail
const ROW = 'relative flex w-full items-center gap-3 rounded-full max-lg:mx-auto max-lg:justify-center';

function SidebarEntry(props: { entry: NavEntry }) {
  const active = () => isActiveNav(props.entry);
  return (
    <button
      type="button"
      data-tab={props.entry.tab}
      class={[
        ROW,
        'nav-btn h-11 cursor-pointer border-0 px-3.5 text-95 max-lg:w-11 max-lg:px-0',
        '[transition:background-color_0.2s_ease,color_0.2s_ease,box-shadow_0.2s_ease] focus-visible:shadow-ring focus-visible:outline-none',
        active() ? 'bg-nav-pill font-semibold text-nav-pill-text' : 'bg-transparent font-medium text-[var(--desktop-nav-text)] hover:bg-surface-alt hover:text-text'
      ]}
      aria-label={props.entry.label()}
      title={props.entry.label()}
      aria-current={active() ? 'page' : undefined}
      onClick={() => switchTab(props.entry.tab, 'nav')}
    >
      <Icon name={props.entry.icon} size={20} class="shrink-0" />
      <span class="nav-label truncate max-lg:hidden">{props.entry.label()}</span>
      <CountBadge count={props.entry.badge?.() ?? 0} class="ml-auto max-lg:absolute max-lg:-top-1 max-lg:-right-1" />
    </button>
  );
}

export function Sidebar() {
  let picture!: HTMLSpanElement;
  return (
    <aside
      id="app-sidebar"
      class="fixed inset-y-0 left-0 z-[1000] hidden w-[var(--sidebar-w)] flex-col border-r border-hairline bg-surface px-3 pt-6 pb-4 md:flex"
      aria-label={t('nav_main', 'Main navigation')}
    >
      <div class={[ROW, 'mb-7 px-2 max-lg:px-0']}>
        <img src={logoSrc()} alt={`${appName()} Logo`} class="size-9 shrink-0 object-contain" />
        <span class="truncate bg-gradient-primary bg-clip-text text-145 leading-tight font-extrabold tracking-[-0.022em] [-webkit-text-fill-color:transparent] max-lg:hidden">
          {appName()}
        </span>
      </div>
      <nav id="desktop-nav" class="flex flex-col gap-1">
        <For each={NAV_ENTRIES}>
          {entry => (
            <Show when={entry.visible()}>
              <SidebarEntry entry={entry} />
            </Show>
          )}
        </For>
      </nav>
      {/* The profile: picture and name; while its menu is open the menu takes its place */}
      <button
        type="button"
        class={[
          ROW,
          'profile-btn mt-auto cursor-pointer rounded-[26px] border-0 bg-transparent p-1 text-left hover:bg-surface-alt focus-visible:shadow-ring focus-visible:outline-none aria-expanded:invisible max-lg:w-auto'
        ]}
        aria-label={t('profile_menu', 'Profile menu')}
        aria-expanded={profileMenuOpen() ? 'true' : 'false'}
        aria-haspopup="menu"
        aria-controls="profileDropdown"
        onClick={e => toggleProfileMenu(e, picture)}
      >
        <span ref={picture} class={profileRingClass()}>
          <ProfilePicture />
        </span>
        <span class="min-w-0 flex-1 truncate text-90 font-bold text-text max-lg:hidden">{fullName(currentUser()) || currentUser()?.name || ''}</span>
      </button>
    </aside>
  );
}
