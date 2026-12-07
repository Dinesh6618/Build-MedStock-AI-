import {
  Bell, Building2, CalendarClock, ClipboardList, FileBarChart, LayoutDashboard, Pill, Settings, Shuffle, Sparkles,
  TrendingDown, Truck, type LucideIcon,
} from 'lucide-react'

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
