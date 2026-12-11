import clsx from 'clsx'
import { Bell, ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight, LogOut, Menu, Settings, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { GlobalSearch } from '../components/GlobalSearch'
import { CrumbContext } from '../context/CrumbContext'
import { useAuth } from '../context/AuthContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import { ROLE_LABEL } from '../utils/format'
import { NAV_ITEMS, navGroupsFor, navItemsFor } from './nav'

export function Brand({ inverse = false, compact = false }: { inverse?: boolean; compact?: boolean }) {
  return (
    <Link to="/" className="flex items-center gap-2.5" aria-label="MedStock AI home">
      {/* On dark backgrounds the logo sits on a white tile so its deep-blue parts stay visible. */}
      <span className={clsx('flex h-8 shrink-0 items-center justify-center rounded-md', inverse && 'bg-white px-1')}>
        <img src="/logo-mark.png" alt="" width={192} height={119} className={clsx('w-auto', inverse ? 'h-6' : 'h-7')} />
      </span>
      {!compact && <span className={clsx('text-[15px] font-semibold tracking-tight', inverse ? 'text-white' : 'text-navy-900')}>MedStock <span className={inverse ? 'text-[#2dd4bf]' : 'text-[#0d9488]'}>AI</span></span>}
    </Link>
  )
}

const initials = (name?: string) => (name ?? '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

export default function AppLayout() {
  const { user, logout } = useAuth()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('medstock.sidebar') === 'collapsed')
  const [menuOpen, setMenuOpen] = useState(false)
  const [crumb, setCrumbState] = useState<string | null>(null)
  const loc = useLocation()
  const nav = useNavigate()
  const menuRef = useRef<HTMLDivElement>(null)
  const unread = useQuery(() => api.unreadCount(), [loc.pathname])
  const status = useQuery(() => api.systemStatus(), [])
  const setCrumb = useCallback((l: string | null) => setCrumbState(l), [])
  const dark = user?.role === 'HOSPITAL_ADMIN' || user?.role === 'INVENTORY_MANAGER'

  // Role-specific colours are CSS variables keyed on this attribute, so dialogs pick them up too.
  useEffect(() => {
    if (!user) return
    document.documentElement.dataset.role = user.role
    return () => { delete document.documentElement.dataset.role }
  }, [user])

  useEffect(() => { setMobileOpen(false); setMenuOpen(false) }, [loc.pathname])
  useEffect(() => { localStorage.setItem('medstock.sidebar', collapsed ? 'collapsed' : 'open') }, [collapsed])
  useEffect(() => {
    const t = setInterval(unread.reload, 60000)
    window.addEventListener('medstock:notifications-changed', unread.reload)
    return () => { clearInterval(t); window.removeEventListener('medstock:notifications-changed', unread.reload) }
  }, [unread.reload])
  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false) }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [menuOpen])

  const count = unread.data?.unread ?? 0
  const base = '/' + (loc.pathname.split('/')[1] ?? '')
  // Pages outside the role's menu (notifications, a hospital opened from a transfer) still need their own title.
  const section = useMemo(() => navItemsFor(user?.role).find((n) => n.to === base) ?? NAV_ITEMS.find((n) => n.to === base) ?? NAV_ITEMS[0], [base, user?.role])
  const isDetail = loc.pathname.split('/').filter(Boolean).length > 1
  const pageTitle = isDetail ? (crumb ?? 'Details') : section.title

  const doLogout = () => { logout(); nav('/login') }

  const sidebar = (mini: boolean) => (
    <div className={clsx('flex h-full flex-col', dark ? 'bg-navy-900' : 'border-r border-line bg-white')}>
      <div className={clsx('flex h-14 shrink-0 items-center border-b', dark ? 'border-white/10' : 'border-line', mini ? 'justify-center px-2' : 'justify-between px-4')}>
        <Brand compact={mini} inverse={dark} />
        {!mini && <button className={clsx('rounded-md p-1 text-slate-400 lg:hidden', dark ? 'hover:bg-white/10' : 'hover:bg-slate-100')} onClick={() => setMobileOpen(false)} aria-label="Close menu"><X className="h-5 w-5" /></button>}
      </div>
      <nav className="scroll-thin flex-1 overflow-y-auto px-2.5 py-3" aria-label="Main">
        {navGroupsFor(user?.role).map((g, gi) => (
          <div key={g.label} className={clsx(gi > 0 && 'mt-4')}>
            {mini ? (gi > 0 && <div className="mx-2 mb-2 border-t border-line" />) : g.label && <p className="mb-1 px-2.5 text-[11px] font-medium text-muted">{g.label}</p>}
            <ul className="space-y-0.5">
              {g.items.map(({ to, label, icon: Icon, end }) => (
                <li key={to}>
                  <NavLink to={to} end={end} title={mini ? label : undefined} aria-label={label}
                    className={({ isActive }) => clsx('relative flex h-9 items-center gap-2.5 rounded-md text-[13.5px] font-medium transition-colors',
                      mini ? 'justify-center px-0' : 'px-2.5',
                      dark
                        ? (isActive ? 'bg-white/15 text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white')
                        : (isActive ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-surface hover:text-ink'))}>
                    {({ isActive }) => (
                      <>
                        <Icon className={clsx('h-[18px] w-[18px] shrink-0', dark ? (isActive ? 'text-white' : 'text-slate-400') : (isActive ? 'text-brand-600' : 'text-slate-400'))} />
                        {!mini && <span className="flex-1 truncate">{label}</span>}
                        {to === '/notifications' && count > 0 && (mini
                          ? <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-crit-500" />
                          : <span className="rounded bg-crit-50 px-1.5 text-[11px] font-semibold text-crit-700 tabular-nums">{count > 99 ? '99+' : count}</span>)}
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className={clsx('hidden shrink-0 border-t p-2.5 lg:block', dark ? 'border-white/10' : 'border-line')}>
        <button onClick={() => setCollapsed(!collapsed)} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className={clsx('flex h-9 w-full items-center gap-2.5 rounded-md text-[13px]', dark ? 'text-slate-300 hover:bg-white/10 hover:text-white' : 'text-slate-500 hover:bg-surface hover:text-ink', mini ? 'justify-center' : 'px-2.5')}>
          {mini ? <ChevronsRight className="h-[18px] w-[18px]" /> : <><ChevronsLeft className="h-[18px] w-[18px]" /> Collapse sidebar</>}
        </button>
      </div>
    </div>
  )

  return (
    <CrumbContext.Provider value={setCrumb}>
      <div className="min-h-screen">
        <aside className={clsx('fixed inset-y-0 left-0 z-30 hidden transition-[width] duration-200 lg:block', collapsed ? 'w-16' : 'w-60')}>{sidebar(collapsed)}</aside>
        {mobileOpen && (
          <div className="fixed inset-0 z-40 lg:hidden">
            <div className="absolute inset-0 bg-navy-950/40" onClick={() => setMobileOpen(false)} />
            <div className="relative h-full w-64 max-w-[85vw] shadow-pop">{sidebar(false)}</div>
          </div>
        )}

        <div className={clsx('flex min-h-screen flex-col transition-[padding] duration-200', collapsed ? 'lg:pl-16' : 'lg:pl-60')}>
          <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-white px-4 sm:px-6">
            <button className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu className="h-5 w-5" /></button>

            <div className="min-w-0 flex-1">
              <nav aria-label="Breadcrumb" className="hidden items-center gap-1 text-xs text-muted sm:flex">
                <Link to="/" className="hover:text-ink">MedStock AI</Link>
                {base !== '/' && (
                  <>
                    <ChevronRight className="h-3 w-3" />
                    {isDetail ? <Link to={section.to} className="hover:text-ink">{section.title}</Link> : <span>{section.title}</span>}
                  </>
                )}
                {isDetail && <><ChevronRight className="h-3 w-3" /><span className="truncate text-ink">{pageTitle}</span></>}
              </nav>
              <h1 className="truncate text-[15px] font-semibold leading-tight text-ink">{pageTitle}</h1>
            </div>

            <GlobalSearch className="hidden w-64 md:block lg:w-80" />

            <Link to="/notifications" className="relative rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-ink" title="Notifications" aria-label={`Notifications${count ? `, ${count} unread` : ''}`}>
              <Bell className="h-5 w-5" />
              {count > 0 && <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-crit-500 px-1 text-[10px] font-semibold text-white tabular-nums">{count > 99 ? '99+' : count}</span>}
            </Link>

            <div className="relative" ref={menuRef}>
              <button onClick={() => setMenuOpen(!menuOpen)} aria-haspopup="menu" aria-expanded={menuOpen}
                className="flex items-center gap-2.5 rounded-md py-1 pl-1 pr-2 hover:bg-slate-100">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-navy-900 text-xs font-semibold text-white">{initials(user?.full_name)}</span>
                <span className="hidden min-w-0 text-left leading-tight lg:block">
                  <span className="block max-w-[160px] truncate text-[13px] font-medium text-ink">{user?.full_name}</span>
                  <span className="block max-w-[160px] truncate text-xs text-muted">{user?.hospital_name ?? 'All hospitals'}</span>
                </span>
                <ChevronDown className="hidden h-4 w-4 text-slate-400 lg:block" />
              </button>
              {menuOpen && (
                <div role="menu" className="absolute right-0 top-full z-50 mt-1 w-64 rounded-md border border-line bg-white py-1 shadow-pop">
                  <div className="border-b border-line px-3 py-2.5">
                    <p className="truncate text-sm font-medium text-ink">{user?.full_name}</p>
                    <p className="truncate text-xs text-muted">{user?.email}</p>
                    <p className="mt-1.5 text-xs text-slate-600">{user ? ROLE_LABEL[user.role] : ''}</p>
                    <p className="text-xs text-slate-600">{user?.hospital_name ?? 'All hospitals (network view)'}</p>
                  </div>
                  <Link role="menuitem" to="/settings" className="flex items-center gap-2 px-3 py-2 text-sm text-ink hover:bg-surface"><Settings className="h-4 w-4 text-slate-400" /> Settings</Link>
                  <button role="menuitem" onClick={doLogout} className="flex w-full items-center gap-2 px-3 py-2 text-sm text-ink hover:bg-surface"><LogOut className="h-4 w-4 text-slate-400" /> Sign out</button>
                </div>
              )}
            </div>
          </header>

          <div className="flex items-center justify-center gap-2 border-b border-warn-500/25 bg-warn-50 px-4 py-1.5 text-center text-xs text-warn-700">
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
            <span><strong className="font-semibold">Demo environment.</strong> All hospitals, stock and consumption data are simulated. Forecasts are decision support only and are not clinically validated.</span>
          </div>
          {status.data && status.data.stale_days > 1 && (
            <div className="border-b border-line bg-white px-6 py-2 text-xs text-slate-600">
              Consumption data was last recorded {status.data.stale_days} day(s) ago ({status.data.data_through}); forecasts are anchored to that date.
              {user?.role === 'SUPER_ADMIN' && <> Regenerate fresh simulated data in <Link to="/settings" className="font-medium text-brand-700 underline">Settings</Link>.</>}
            </div>
          )}

          <main className="flex-1 px-4 py-5 sm:px-6">
            <div className="mx-auto max-w-[1440px] rise" key={loc.pathname}><Outlet /></div>
          </main>
          <footer className="px-6 py-4 text-center text-xs text-muted">MedStock AI - simulated demonstration data. Every transfer and purchase needs human approval.</footer>
        </div>

        {/* Faint DADA logo and mascot watermarks on every signed-in page. Cards are opaque, so they are drawn over
            them at low strength; they never block clicks, sit under menus and dialogs, and are left out of printouts. */}
        <img src="/dada.png" alt="" aria-hidden width={640} height={440}
          className={clsx('pointer-events-none fixed left-1/2 top-1/2 z-[5] w-[70vw] max-w-[520px] -translate-x-1/2 -translate-y-1/2 select-none opacity-[0.26] print:hidden',
            collapsed ? 'lg:left-[calc(50%+2rem)]' : 'lg:left-[calc(50%+7.5rem)]')} />
        <img src="/mascot.webp" alt="" aria-hidden width={608} height={1489}
          className="pointer-events-none fixed bottom-0 right-3 z-[5] h-[45vh] w-auto select-none opacity-[0.12] sm:h-[78vh] print:hidden" />
      </div>
    </CrumbContext.Provider>
  )
}
