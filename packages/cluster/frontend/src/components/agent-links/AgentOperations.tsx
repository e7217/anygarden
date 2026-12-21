import { useState } from 'react'
import { Activity, ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { useLocale } from '@/i18n/LocaleProvider'
import ActivityPanel from '@/components/agent-settings/ActivityPanel'
import TasksPanel from '@/components/agent-settings/TasksPanel'

type View = 'tasks' | 'activity'

// These records include admin-only actions and lifecycle events. Only mount
// the requested panel while it is open. Keep the selected agent underneath.
export function AgentOperations({ id, name, view }: { id: string; name: string; view: View }) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const tasks = view === 'tasks'
  const Icon = tasks ? ListChecks : Activity
  const label = t(tasks ? 'agentSetup.assigned' : 'agentSetup.events')
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost" data-testid={`agent-open-${view}`} className="h-auto min-h-[var(--control-sm-height)] min-w-0 flex-1 gap-1.5 whitespace-normal px-1">
          <Icon />{label}
        </Button>
      </DialogTrigger>
      <DialogContent className="workspace-ui sm:max-w-2xl" aria-describedby={undefined}>
        <DialogTitle className="pr-10 [overflow-wrap:anywhere]">{name} · {label}</DialogTitle>
        {tasks
          ? <TasksPanel agentId={id} onNavigateAway={() => setOpen(false)} />
          : <ActivityPanel agentId={id} active />}
      </DialogContent>
    </Dialog>
  )
}
