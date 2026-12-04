import { Suspense, lazy } from 'react'
import { useLocation } from 'react-router-dom'
import { getAuthToken, isGuestSession } from '@/lib/authStorage'
import { masterChatHiddenPath } from '@/lib/masterChat'

// The widget pulls in the chat renderer; keep it out of the entry chunk and
// never load it on /login or for guests.
const MasterChatWidget = lazy(() => import('./MasterChatWidget'))

export default function MasterChatSlot() {
  const { pathname } = useLocation()
  if (!getAuthToken() || isGuestSession() || masterChatHiddenPath(pathname)) return null
  return (
    <Suspense fallback={null}>
      <MasterChatWidget />
    </Suspense>
  )
}
