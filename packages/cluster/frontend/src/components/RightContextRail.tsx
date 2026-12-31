import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Plus, SquareCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import GoalDetail from '@/components/right-rail/GoalDetail'
import RailResizeHandle from '@/components/right-rail/RailResizeHandle'
import RoomWorkList from '@/components/right-rail/RoomWorkList'
import RoutineDetail from '@/components/right-rail/RoutineDetail'
import TaskDetail from '@/components/right-rail/TaskDetail'
import WorkPanelHeader from '@/components/right-rail/WorkPanelHeader'
import { workRowKey } from '@/components/right-rail/WorkRow'
import { useModalDrawer } from '@/hooks/useModalDrawer'
import { useRightSidebarLayout } from '@/hooks/useRightSidebarLayout'
import { useRoomTasks } from '@/hooks/useRoomTasks'
import type { RoomWorkValue } from '@/hooks/useRoomWork'
import { useLocale } from '@/i18n/LocaleProvider'
import type { Participant } from '@/lib/participants'
import type { WorkItem } from '@/lib/roomWork'

interface RightContextRailProps {
  roomId: string
  participants: Record<string, Participant>
  work: RoomWorkValue
  /** Overlay flag below 1024px. Desktop uses the layout context instead. */
  open: boolean
  onClose: () => void
}

/**
 * The room's right-hand slot (#302): one list of work, or the detail of one
 * entry in the same place (ROOM-20). Closed until asked for. A thread takes
 * this slot while it is open. Below 640px the list rises from the bottom and
 * a detail covers the screen; up to 1024px both slide over from the right.
 */
export default function RightContextRail({ roomId, participants, work, open, onClose }: RightContextRailProps) {
  const { t } = useLocale()
  const { collapsed, setCollapsed, width } = useRightSidebarLayout()
  const panelRef = useRef<HTMLElement>(null)
  // What is open, deepest last: a run opened from its routine returns there.
  const [trail, setTrail] = useState<WorkItem[]>([])
  const [adding, setAdding] = useState(false)
  const item = trail.at(-1) ?? null

  const goBack = useCallback(() => {
    const last = trail.at(-1)
    setTrail(trail.slice(0, -1))
    if (last) requestAnimationFrame(() => {
      const row = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(`[data-work-row="${CSS.escape(workRowKey(last))}"]`) ?? [])
        .find(element => element.offsetParent !== null)
      row?.focus({ preventScroll: true })
    })
  }, [trail])
  const { desktop, active: drawerActive } = useModalDrawer({ open, onClose: item ? goBack : onClose, panelRef, desktopMinWidth: 1024 })
  const hidden = desktop ? collapsed : !open
  const close = () => {
    setTrail([])
    setAdding(false)
    if (desktop) setCollapsed(true)
    else onClose()
  }

  const { list, tasks, routines, goals } = work
  // The room's list leaves quiet runs out, so a routine loads its own.
  const routineId = trail.find(entry => entry.kind === 'routine')?.id ?? null
  const runs = useRoomTasks(routineId ? roomId : null, { goalId: routineId })
  const taskApi = routineId ? runs : tasks
  const task = item?.kind === 'task' ? taskApi.tasks.find(entry => entry.id === item.id) : undefined
  const routine = item?.kind === 'routine' ? list.routines.find(entry => entry.routine.id === item.id) : undefined
  const campaign = item?.kind === 'goal' ? goals.campaigns.find(entry => entry.id === item.id) : undefined
  const goal = campaign && (list.goals.find(entry => entry.campaign.id === campaign.id) ?? { campaign, tasks: [] })
  const source = item && { task: taskApi, routine: routines, goal: goals }[item.kind]
  const missing = Boolean(item && !task && !routine && !goal)
  // Deleted, here or elsewhere: step back. A list that failed to load or is
  // still loading says nothing about whether the entry exists.
  useEffect(() => {
    if (missing && source && !source.loading && !source.error) goBack()
  }, [missing, source, goBack])

  const showDetail = Boolean(task || routine || goal)
  const openItem = (next: WorkItem) => setTrail(previous => [...previous, next])
  const detailProps = { onBack: goBack, onClose: close }

  return (
    <>
      {open && (
        <button
          type="button"
          aria-label={t('common.close')}
          data-drawer-overlay="room-context-rail"
          tabIndex={-1}
          className="fixed inset-0 z-30 bg-[var(--color-overlay)] backdrop-blur-[1px] lg:hidden"
          onClick={close}
        />
      )}
      <aside
        ref={panelRef}
        id="room-context-rail"
        data-navigation-drawer
        role={drawerActive ? 'dialog' : undefined}
        aria-modal={drawerActive || undefined}
        tabIndex={-1}
        data-testid="right-rail-root"
        aria-hidden={hidden ? true : undefined}
        inert={hidden}
        aria-label={t('chat.tasks')}
        style={{ '--right-rail-w': `${width}px` } as CSSProperties}
        // #760 — desktop width is the user's, shared with ThreadPanel through
        // ``--right-rail-w``. #967 — the rail shrinks (to 280px at most) so the
        // chat column keeps ``--chat-min-w``. Only transform and shadow
        // animate; the width snaps so the chat reflows once.
        className={`
          fixed inset-x-0 bottom-0 z-40 flex min-w-0 flex-col overflow-hidden border-[var(--color-border)] bg-[var(--color-surface)]
          transform transition-[transform,box-shadow] duration-200 ease-out motion-reduce:transition-none data-[resizing]:transition-none
          ${showDetail ? 'h-dvh' : 'max-h-[80dvh] min-h-[40dvh] rounded-t-[var(--radius-lg)] border-t'}
          sm:inset-y-0 sm:left-auto sm:h-full sm:max-h-none sm:w-96 sm:rounded-none sm:border-l sm:border-t-0
          ${open ? 'translate-y-0 shadow-deep sm:translate-x-0' : 'translate-y-full sm:translate-x-full sm:translate-y-0'}
          ${collapsed
            ? 'lg:w-0 lg:translate-x-full lg:border-l-0'
            : 'lg:relative lg:inset-auto lg:z-auto lg:w-[var(--right-rail-w)] lg:min-w-70 lg:translate-x-0 lg:shrink lg:overflow-visible lg:shadow-none'}
        `}
      >
        {!collapsed && <RailResizeHandle panelRef={panelRef} controls="room-context-rail" />}
        {/* The list stays mounted under a detail: a half-written answer and
            the scroll position survive the visit. */}
        <div className={showDetail ? 'hidden' : 'contents'} inert={showDetail}>
          <WorkPanelHeader
            onClose={close}
            actions={
              <Button variant="ghost" size="icon" onClick={() => setAdding(value => !value)} aria-expanded={adding} aria-label={t('tasks.create')} title={t('tasks.create')} data-testid="room-work-add-toggle" className="text-[var(--color-foreground-muted)]"><Plus /></Button>
            }
          >
            <SquareCheck aria-hidden="true" className="size-4 shrink-0 text-[var(--color-foreground-muted)]" />
            {t('chat.tasks')}
            {list.openCount > 0 && <span className="font-normal tabular-nums text-[var(--color-foreground-muted)]">{list.openCount}</span>}
          </WorkPanelHeader>
          <ScrollArea className="min-h-0 min-w-0 flex-1">
            <RoomWorkList roomId={roomId} participants={participants} work={work} adding={adding} onAddingChange={setAdding} onOpen={openItem} onNavigate={onClose} />
          </ScrollArea>
        </div>
        {showDetail && (
          <DetailScroll key={workRowKey(item!)}>
            {task && <TaskDetail task={task} roomId={roomId} participants={participants} api={taskApi} canDelete={!routineId} onNavigate={onClose} {...detailProps} />}
            {routine && <RoutineDetail row={routine} runs={runs} participants={participants} api={routines} onOpen={openItem} {...detailProps} />}
            {goal && <GoalDetail group={goal} participants={participants} api={goals} onOpen={openItem} {...detailProps} />}
          </DetailScroll>
        )}
      </aside>
    </>
  )
}

/** The header is the first child and stays put; the rest scrolls. */
function DetailScroll({ children }: { children: React.ReactNode }) {
  return <div className="min-h-0 min-w-0 flex-1 overflow-y-auto [&>header]:sticky [&>header]:top-0 [&>header]:z-10 [&>header]:bg-[var(--color-surface)]">{children}</div>
}
