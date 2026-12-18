import { useCallback, useEffect } from 'react'

// The settings dialog and its originating view own separate request lifecycles.
// Notify other mounted stores only after a successful write, even if the
// dialog closed while saving. Each store reads with its own current access.
type Refresh = () => Promise<void>
const subscribers = {
  agents: new Set<Refresh>(),
  links: new Set<Refresh>(),
}

export function usePeerRefresh(resource: keyof typeof subscribers, refresh: Refresh) {
  const peers = subscribers[resource]
  useEffect(() => {
    peers.add(refresh)
    return () => { peers.delete(refresh) }
  }, [peers, refresh])
  return useCallback(() => {
    for (const other of peers) {
      if (other !== refresh) void other().catch(() => {})
    }
  }, [peers, refresh])
}
