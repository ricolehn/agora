// The header on phones: the community's logo and name and the profile button. It sticks to the top of the page on
// frosted glass and slides away while scrolling down. On desktop the sidebar takes its place.
import { appName, logoSrc } from '../app/config';
import { t } from '../app/i18n';
import { headerHidden, headerScrolled, profileMenuOpen, toggleProfileMenu } from '../app/shell';
import { ProfilePicture, profileRingClass } from './ProfileMenu';

export function Header() {
  return (
    <header
      class={[
        'header sticky top-0 z-[900] -mx-5 flex items-center justify-between px-5 pt-[max(14px,env(safe-area-inset-top,14px))] pb-4 will-change-transform md:hidden',
        '[transition:translate_0.28s_cubic-bezier(0.2,0.8,0.2,1),box-shadow_0.2s_ease]',
        // The glass sits on its own layer: a backdrop filter on the header itself would stop the profile button's ring
        // and anything else inside from blurring the page below
        "before:pointer-events-none before:absolute before:inset-0 before:z-[-1] before:bg-[var(--frost-bg)] before:[backdrop-filter:var(--frost)] before:content-['']",
        {
          'header-hidden -translate-y-[110%]': headerHidden(),
          'header-scrolled shadow-[0_8px_18px_-12px_rgba(28,25,23,0.3)] dark:shadow-[0_8px_18px_-10px_rgba(0,0,0,0.7)]': headerScrolled()
        }
      ]}
    >
      <div class="flex h-[38px] min-w-0 items-center gap-3">
        <img src={logoSrc()} alt={`${appName()} Logo`} class="h-[38px] w-[38px] shrink-0 object-contain" />
        <h1 class="m-0 truncate bg-gradient-primary bg-clip-text text-[1.85rem] leading-[38px] font-extrabold tracking-[-0.022em] [-webkit-text-fill-color:transparent]">
          {appName()}
        </h1>
      </div>
      <button
        type="button"
        class={[
          profileRingClass(),
          'profile-btn cursor-pointer border-0 active:scale-95 aria-expanded:invisible',
          '[transition:scale_0.3s_ease,opacity_0.3s_ease,box-shadow_0.3s_ease,background-color_0.3s_ease,border-color_0.3s_ease,color_0.3s_ease]'
        ]}
        aria-label={t('profile_menu', 'Profile menu')}
        aria-expanded={profileMenuOpen() ? 'true' : 'false'}
        aria-haspopup="menu"
        aria-controls="profileDropdown"
        onClick={e => toggleProfileMenu(e)}
      >
        <ProfilePicture />
      </button>
    </header>
  );
}
