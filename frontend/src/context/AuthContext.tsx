import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, tokenStore } from '../services/api'
import type { Role, User } from '../types'

interface AuthValue {
  user: User | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  logout: () => void
  isSuper: boolean
  isAdmin: boolean              // hospital administrator or super admin
  /** one hospital's administrator: gets the simplified administrator interface */
  isHospitalAdmin: boolean
  /** one hospital's store keeper: gets the inventory manager interface */
  isManager: boolean
  /** may write inventory for this hospital */
  canEditHospital: (hospitalId: number) => boolean
  /** may approve transfers / purchase orders for this hospital */
  canApprove: (hospitalId: number) => boolean
  hasRole: (...roles: Role[]) => boolean
}

const Ctx = createContext<AuthValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(!!tokenStore.get())

  useEffect(() => {
    if (!tokenStore.get()) return
    api.me().then(setUser).catch(() => tokenStore.clear()).finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    const onUnauthorized = () => setUser(null)
    window.addEventListener('medstock:unauthorized', onUnauthorized)
    return () => window.removeEventListener('medstock:unauthorized', onUnauthorized)
  }, [])

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login(email, password)
    tokenStore.set(res.access_token)
    setUser(res.user)
  }, [])

  const logout = useCallback(() => {
    tokenStore.clear()
    setUser(null)
  }, [])

  const value = useMemo<AuthValue>(() => ({
    user, loading, login, logout,
    isSuper: user?.role === 'SUPER_ADMIN',
    isAdmin: user?.role === 'SUPER_ADMIN' || user?.role === 'HOSPITAL_ADMIN',
    isHospitalAdmin: user?.role === 'HOSPITAL_ADMIN',
    isManager: user?.role === 'INVENTORY_MANAGER',
    canEditHospital: (id) => !!user && (user.role === 'SUPER_ADMIN' || user.hospital_id === id),
    canApprove: (id) => !!user && (user.role === 'SUPER_ADMIN' || (user.role === 'HOSPITAL_ADMIN' && user.hospital_id === id)),
    hasRole: (...roles) => !!user && roles.includes(user.role),
  }), [user, loading, login, logout])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useAuth(): AuthValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAuth must be used inside AuthProvider')
  return v
}
