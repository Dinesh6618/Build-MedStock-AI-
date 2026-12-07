import { lazy, Suspense, type ComponentType, type ReactElement } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { PageSkeleton } from './components/ui'
import { useAuth } from './context/AuthContext'
import AppLayout from './layouts/AppLayout'
import Login from './pages/Login'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const Hospitals = lazy(() => import('./pages/Hospitals'))
const HospitalDetail = lazy(() => import('./pages/HospitalDetail'))
const Inventory = lazy(() => import('./pages/Inventory'))
const Predictions = lazy(() => import('./pages/Predictions'))
const Expiry = lazy(() => import('./pages/Expiry'))
const Redistribution = lazy(() => import('./pages/Redistribution'))
const Procurement = lazy(() => import('./pages/Procurement'))
const Assistant = lazy(() => import('./pages/Assistant'))
const Transfers = lazy(() => import('./pages/Transfers'))
const TransferDetail = lazy(() => import('./pages/TransferDetail'))
const Notifications = lazy(() => import('./pages/Notifications'))
const Reports = lazy(() => import('./pages/Reports'))
const SettingsPage = lazy(() => import('./pages/Settings'))

function Protected({ children }: { children: ReactElement }) {
  const { user, loading } = useAuth()
  const loc = useLocation()
  if (loading) return <div className="p-10"><PageSkeleton /></div>
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />
  return children
}

export default function App() {
  const { user } = useAuth()
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
      <Route element={<Protected><AppLayout /></Protected>}>
        {[
          ['/', Dashboard], ['/hospitals', Hospitals], ['/hospitals/:id', HospitalDetail], ['/inventory', Inventory], ['/predictions', Predictions],
          ['/expiry', Expiry], ['/redistribution', Redistribution], ['/procurement', Procurement],
          ['/assistant', Assistant], ['/transfers', Transfers], ['/transfers/:id', TransferDetail], ['/notifications', Notifications],
          ['/reports', Reports], ['/settings', SettingsPage],
        ].map(([path, Page]) => {
          const P = Page as ComponentType
          return <Route key={path as string} path={path as string} element={<Suspense fallback={<PageSkeleton />}><P /></Suspense>} />
        })}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
