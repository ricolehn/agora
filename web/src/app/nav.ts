// The main navigation (the sidebar on desktop, the bottom bar on phones): which entries a person sees, their count
// badges, and which one is the current page.
import { createSignal } from 'solid-js';
import { t } from './i18n';
import { activeTab } from './router';
import { canUseMentoring, canViewFinances, currentUser } from './session';
import { HUB_TABS, type TabId } from './tabs';
import type { IconName } from '../ui/icons';

export interface NavEntry {
  tab: TabId;
  icon: IconName;
  /** Label in the sidebar and in the bottom bar. */
  label: () => string;
  bottomLabel: () => string;
  visible: () => boolean;
  /** Count shown on the entry (unread messages). */
  badge?: () => number;
}

// Counts on nav entries, set by the features (mentoring: unread conversations)
const [navBadges, setNavBadges] = createSignal<Partial<Record<TabId, number>>>({});
export { navBadges };
export function setNavBadge(tab: TabId, count: number) {
  setNavBadges(prev => ({ ...prev, [tab]: count }));
}

export const NAV_ENTRIES: NavEntry[] = [
  { tab: 'user-overview', icon: 'home', label: () => t('nav_home', 'Home'), bottomLabel: () => t('nav_start', 'Home'), visible: () => true },
  { tab: 'finances', icon: 'dollar', label: () => t('nav_finances', 'Finances'), bottomLabel: () => t('nav_finances', 'Finances'), visible: () => canViewFinances() },
  { tab: 'user-finances', icon: 'dollar', label: () => t('nav_finances', 'Finances'), bottomLabel: () => t('nav_finances', 'Finances'), visible: () => !canViewFinances() },
  { tab: 'events', icon: 'calendar', label: () => t('nav_events', 'Events'), bottomLabel: () => t('nav_events', 'Events'), visible: () => !!currentUser() },
  {
    tab: 'mentoring', icon: 'users', label: () => t('nav_mentoring', 'Mentoring'), bottomLabel: () => t('nav_mentoring', 'Mentoring'),
    visible: () => canUseMentoring(), badge: () => navBadges().mentoring || 0
  },
  { tab: 'hub', icon: 'grid', label: () => t('nav_hub', 'Extras'), bottomLabel: () => t('nav_hub', 'Extras'), visible: () => true }
];

/** Whether a navigation entry is the current page (the apps inside Extras keep its entry highlighted). */
export const isActiveNav = (entry: NavEntry) => activeTab() === entry.tab || (entry.tab === 'hub' && HUB_TABS.includes(activeTab()));
