import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react'

// Keep one launcher in the tab order. Only its host changes at the md
// breakpoint. The conversation stays mounted outside the route tree.
const Dock = createContext<HTMLDivElement | null>(null)
const RegisterDock = createContext<((element: HTMLDivElement | null) => void) | null>(null)

export function LauncherDockProvider({ children }: { children: ReactNode }) {
  const [dock, setDock] = useState<HTMLDivElement | null>(null)
  return (
    <RegisterDock.Provider value={setDock}>
      <Dock.Provider value={dock}>{children}</Dock.Provider>
    </RegisterDock.Provider>
  )
}

const mobileQuery = '(width < 48rem)'

function subscribe(listener: () => void) {
  if (!window.matchMedia) return () => {}
  const media = window.matchMedia(mobileQuery)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

export function HeaderLauncherDock({ always = false }: { always?: boolean }) {
  const register = useContext(RegisterDock)
  const mobile = useSyncExternalStore(subscribe, () => window.matchMedia?.(mobileQuery).matches ?? false, () => false)
  return always || mobile ? <div ref={register} className="launcher-dock ml-auto shrink-0 empty:hidden" /> : null
}

export function useLauncherDock() {
  return useContext(Dock)
}
