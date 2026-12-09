import {
  Bell, Building2, CalendarClock, ClipboardList, FileBarChart, LayoutDashboard, Pill, Settings, Shuffle, Sparkles,
  TrendingDown, Truck, type LucideIcon,
} from 'lucide-react'
import type { Role } from '../types'

export interface NavItem { to: string; label: string; title: string; icon: LucideIcon; end?: boolean }

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Overview',
    items: [
      { to: '/', label: 'Dashboard', title: 'Dashboard', icon: LayoutDashboard, end: true },
      { to: '/hospitals', label: 'Hospitals', title: 'Hospitals', icon: Building2 },
      { to: '/inventory', label: 'Medicine Inventory', title: 'Medicine Inventory', icon: Pill },
    ],
  },
  {
    label: 'Supply intelligence',
    items: [
      { to: '/predictions', label: 'Stockout Predictions', title: 'Stockout Predictions', icon: TrendingDown },
      { to: '/expiry', label: 'Expiry Intelligence', title: 'Expiry Intelligence', icon: CalendarClock },
      { to: '/redistribution', label: 'Smart Redistribution', title: 'Smart Redistribution', icon: Shuffle },
      { to: '/procurement', label: 'Procurement', title: 'Procurement Planning', icon: ClipboardList },
      { to: '/assistant', label: 'AI Decision Assistant', title: 'AI Decision Assistant', icon: Sparkles },
    ],
  },
  {
    label: 'Operations',
    items: [
      { to: '/transfers', label: 'Transfer Management', title: 'Transfer Management', icon: Truck },
      { to: '/notifications', label: 'Notifications', title: 'Notifications', icon: Bell },
      { to: '/reports', label: 'Reports', title: 'Reports', icon: FileBarChart },
      { to: '/settings', label: 'Settings', title: 'Settings', icon: Settings },
    ],
  },
]

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items)

/** The Hospital Administrator gets one short list: only the pages needed to monitor stock and approve requests. */
const ADMIN_PAGES = ['/', '/inventory', '/predictions', '/expiry', '/redistribution', '/procurement', '/transfers', '/reports', '/settings']
const ADMIN_NAMES: Record<string, string> = { '/expiry': 'Expiry Alerts' }

/** The Inventory Manager (store keeper) list: day-to-day stock work for one hospital. */
const MANAGER_PAGES = ['/', '/inventory', '/predictions', '/expiry', '/redistribution', '/procurement', '/transfers', '/notifications', '/reports', '/settings']
const MANAGER_NAMES: Record<string, string> = { '/procurement': 'Procurement' }

const pick = (pages: string[], names: Record<string, string>): NavItem[] => pages.map((to) => {
  const item = NAV_ITEMS.find((n) => n.to === to)!
  const name = names[to]
  return name ? { ...item, label: name, title: name } : item
})

export const ADMIN_NAV_ITEMS = pick(ADMIN_PAGES, ADMIN_NAMES)
export const MANAGER_NAV_ITEMS = pick(MANAGER_PAGES, MANAGER_NAMES)

const ROLE_NAV: Partial<Record<Role, NavItem[]>> = { HOSPITAL_ADMIN: ADMIN_NAV_ITEMS, INVENTORY_MANAGER: MANAGER_NAV_ITEMS }

export const navGroupsFor = (role?: Role) => {
  const items = role && ROLE_NAV[role]
  return items ? [{ label: '', items }] : NAV_GROUPS
}
export const navItemsFor = (role?: Role) => (role && ROLE_NAV[role]) || NAV_ITEMS
