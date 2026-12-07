import { createContext, useContext, useEffect } from 'react'

/** Lets a detail page (e.g. a hospital or transfer) name the last breadcrumb / page title in the top bar. */
export const CrumbContext = createContext<(label: string | null) => void>(() => {})

export function useCrumb(label: string | null | undefined) {
  const set = useContext(CrumbContext)
  useEffect(() => {
    set(label ?? null)
    return () => set(null)
  }, [label, set])
}
