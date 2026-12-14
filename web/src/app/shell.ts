// State of the app's frame that features may touch: the loading screen, the header that slides away while scrolling,
// the scrolling page container, the profile menu, the floating action menu and the sign-in over a visitor's page.
import { createSignal, onFlush } from 'solid-js';
import { activeTab, setRevealHeaderHook } from './router';
import type { TabId } from './tabs';
import { wasSignedIn } from './storage';

// --- Loading screen (covers the app while data loads after signing in) ---
// Signed in before (or a shared event's link): it shows from the start, like the boot screen of index.html, until
// the session is known - no empty page between the two
export const expectsSession = () => wasSignedIn() || /[?&](share|guest)=/.test(window.location.search);
const [loading, setLoading] = createSignal<{ visible: boolean; message: string }>({ visible: expectsSession(), message: '' });
export { loading };
/** Shows the loading screen with [message]. Without one, a screen that already shows keeps its text: the sign-in's
 *  "Loading profile..." (or "Profile not found") stays while the data loads, as before. */
export function showLoading(message?: string) {
  setLoading(prev => ({ visible: true, message: message ?? (prev.visible ? prev.message : '') }));
}
export function setLoadingMessage(message: string) {
  setLoading(prev => ({ ...prev, message }));
}
export function hideLoading() {
  setLoading(prev => ({ ...prev, visible: false }));
}

// --- Header: slides away while scrolling down, comes back on the first scroll up (like the Android app) ---
const [headerHidden, setHeaderHidden] = createSignal(false);
const [headerScrolled, setHeaderScrolled] = createSignal(false);
export { headerHidden, headerScrolled, setHeaderHidden, setHeaderScrolled };
export const revealHeader = () => setHeaderHidden(false);
setRevealHeaderHook(revealHeader);

// --- The scrolling page: set by the shell ---
let container: HTMLElement | null = null;
export function setScrollContainer(el: HTMLElement | null) {
  container = el;
}
export const scrollContainer = () => container;
/** To the top of the page; smooth like every scroll of the page container unless 'instant'. */
export function scrollPageToTop(behavior: ScrollBehavior = 'auto') {
  container?.scrollTo({ top: 0, behavior });
}

// --- Wide windows (the wide: breakpoint of styles/app.css): two panes, a list beside what is chosen in it ---
const twoPaneQuery = window.matchMedia('(min-width: 1100px)');
const [twoPanes, setTwoPanes] = createSignal(twoPaneQuery.matches);
twoPaneQuery.addEventListener('change', e => setTwoPanes(e.matches));
export { twoPanes };

// --- Profile menu: a panel that hangs a little over the profile button (like the Android app) ---
/** Where the menu hangs: from the top right (the header's button) or, opening upwards, from the bottom left (the
 *  sidebar's, at its foot). */
export type ProfileMenuPlace = { top: number; right: number } | { bottom: number; left: number };
const [profileMenuOpen, setProfileMenuOpen] = createSignal(false);
const [profileMenuPosition, setProfileMenuPosition] = createSignal<ProfileMenuPlace>({ top: 12, right: 12 });
export { profileMenuOpen, setProfileMenuOpen, profileMenuPosition };
let profileButton: HTMLElement | null = null;

/**
 * Opens the profile menu over [button]: 4px over the corner of its [picture] - the top right one in the upper half
 * of the window, else the bottom left one -, at least 12px inside the window. byKeyboard: the focus goes to the first
 * entry (the button hides under the menu: the focus would be lost) - once the menu shows (a hidden one takes no focus).
 */
export function openProfileMenu(button: HTMLElement, byKeyboard = false, picture: HTMLElement = button) {
  profileButton = button;
  const box = picture.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  setProfileMenuPosition(
    box.top < clientHeight / 2
      ? { top: Math.max(4, box.top - 4), right: Math.max(12, clientWidth - box.right - 4) }
      : { bottom: Math.max(4, clientHeight - box.bottom - 4), left: Math.max(12, box.left - 4) }
  );
  setProfileMenuOpen(true);
  if (byKeyboard) onFlush(() => document.querySelector<HTMLElement>('#profileDropdown [role="menuitem"]')?.focus());
}
/** A profile button's click: opens or closes the menu (a click without a pointer - detail 0 - came from the keyboard
 *  or a screen reader). */
export function toggleProfileMenu(e: MouseEvent & { currentTarget: HTMLElement }, picture?: HTMLElement) {
  if (profileMenuOpen()) closeProfileMenu();
  else openProfileMenu(e.currentTarget, e.detail === 0, picture);
}
/** Closes the profile menu; returnFocus: the focus goes back to the profile button (Escape), once the menu is hidden. */
export function closeProfileMenu(returnFocus = false) {
  if (!profileMenuOpen()) return;
  setProfileMenuOpen(false);
  if (returnFocus) onFlush(() => profileButton?.focus());
}

// --- Floating action button: its menu (open on the tab it was opened on: another tab closes it) ---
const [fabMenuTab, setFabMenuTab] = createSignal<TabId | null>(null);
export const fabMenuOpen = () => fabMenuTab() === activeTab();
export function setFabMenuOpen(open: boolean) {
  setFabMenuTab(open ? activeTab() : null);
}
export function closeFabMenu() {
  setFabMenuTab(null);
}

// Escape closes the profile menu (focus back on its button) and the action menu; a resize closes the profile menu
// (it was placed for the window it opened in)
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (profileMenuOpen()) closeProfileMenu(true);
  if (fabMenuOpen()) closeFabMenu();
});
window.addEventListener('resize', () => closeProfileMenu());

// --- Sign-in over a visitor's page: members who opened a shared event's link signed out sign in from there ---
const [signInBack, setSignInBack] = createSignal<(() => void) | null>(null);
export { signInBack };
/**
 * Shows "Back to the event" in the sign-in (over the visitor's page: the sign-in comes in front of its dialog);
 * null removes it. Show the sign-in itself with showAuthForm(true) (app/auth.ts).
 */
export function setSignInReturn(back: (() => void) | null) {
  setSignInBack(() => back);
}
