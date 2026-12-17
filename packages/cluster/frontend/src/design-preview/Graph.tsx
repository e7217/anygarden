import { useLayoutEffect, useRef, useState } from 'react'
import { Activity, ArrowUpRight, ChevronRight, GitBranch, Maximize, Minus, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentNodeCard } from '@/components/ui/agent-node-card'
import { Face, links, useScenario, Signal, states } from './sample'

// Fractions of the usable canvas. The edge endpoints follow measured button sizes.
const positions = [
  [0, 0.5],
  [1 / 3, 0.5],
  [1 / 3, 0],
  [1 / 3, 1],
  [2 / 3, 0.25],
  [2 / 3, 0.75],
  [2 / 3, 1.22],
  [1, 0.5],
]

export function Graph({
  selected,
  select,
  openRun,
}: {
  selected: number
  select: (n: number) => void
  openRun: (i: number) => void
}) {
  const { team, runs } = useScenario()
  const board = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState([0, 0, 0, 0])
  const [focus, setFocus] = useState(innerWidth < 768)
  const [zoom, setZoom] = useState(1)
  useLayoutEffect(() => {
    const element = board.current!
    const node = element.querySelector('button')!
    const observer = new ResizeObserver(() =>
      setSize([element.clientWidth, element.clientHeight, node.offsetWidth, node.offsetHeight]),
    )
    observer.observe(element)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const [w, h, n, m] = size
  const points = positions.map(([x, y]) => [x * (w - n), (y * (h - m)) / 1.22])
  useLayoutEffect(() => {
    const viewport = board.current?.closest('.pan')
    if (viewport && w && h) {
      viewport.scrollLeft = points[selected][0] + (n - viewport.clientWidth) / 2 + 32
      viewport.scrollTop = points[selected][1] + (m - viewport.clientHeight) / 2 + 80
    }
  }, [selected, w, h, focus])
  const related = new Set([selected, ...links.filter((pair) => pair.includes(selected)).flat()])
  return (
    <div className="graph-view">
      <div className="canvas">
        <div className="map-switch tool">
          <button aria-pressed={!focus} onClick={() => setFocus(false)}>
            전체 {team.length}
          </button>
          <button aria-pressed={focus} onClick={() => setFocus(true)}>
            <GitBranch size={14} />
            선택 경로
          </button>
        </div>
        {focus && (
          <div className="mobile-path">
            {[
              links.filter(([, to]) => to === selected).map(([from]) => from),
              [selected],
              links.filter(([from]) => from === selected).map(([, to]) => to),
            ].map(
              (ids, level) =>
                ids.length > 0 && (
                  <div key={level}>
                    <small>{['질문을 받음', '선택한 에이전트', '질문할 수 있음'][level]}</small>
                    <div>
                      {ids.map((id) => (
                        <AgentNodeCard
                          key={id}
                          selected={selected === id}
                          label={team[id].name}
                          onClick={() => select(id)}
                          icon={<Face id={id} />}
                          detail={states[team[id].state][1]}
                          indicator={<Signal state={team[id].state} compact />}
                        />
                      ))}
                    </div>
                  </div>
                ),
            )}
          </div>
        )}
        <div className="pan">
          <div className="plot" style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }}>
            <div className="board" ref={board}>
              <svg aria-hidden className="absolute inset-0 size-full overflow-visible">
                {links.map(([a, b]) => {
                  const x = points[a][0] + n,
                    y = points[a][1] + m / 2,
                    x2 = points[b][0],
                    y2 = points[b][1] + m / 2
                  const active = b === 4 || a === 4 || (b === 5 && team[5].state === 'waiting')
                  const highlight = a === selected || b === selected
                  const color = active || highlight ? 'var(--agent-active-link)' : 'var(--agent-link)'
                  return (
                    <g key={b} opacity={focus && !highlight ? 0.16 : 1}>
                      <path
                        d={`M${x},${y} C${(x + x2) / 2},${y} ${(x + x2) / 2},${y2} ${x2},${y2}`}
                        fill="none"
                        stroke={color}
                        strokeWidth={active ? 2 : 1.5}
                        strokeDasharray={active ? '5 4' : undefined}
                      />
                      <path fill={color} d={`M${x2 - 8} ${y2 - 4}l7 4-7 4z`} />
                      <circle cx={x} cy={y} r="3.5" fill={color} />
                    </g>
                  )
                })}
              </svg>
              {team.map((a, id) => (
                <AgentNodeCard
                  key={id}
                  selected={selected === id}
                  label={a.name}
                  onClick={() => select(id)}
                  className="absolute"
                  style={{
                    left: points[id][0],
                    top: points[id][1],
                    opacity: focus && !related.has(id) ? 0.38 : 1,
                  }}
                  detail={states[a.state][1]}
                  icon={<Face id={id} />}
                  indicator={<Signal state={a.state} compact />}
                />
              ))}
            </div>
          </div>
        </div>
        <div className="zoom tool">
          <Button
            variant="ghost"
            size="icon"
            aria-label="축소"
            disabled={zoom <= 1}
            onClick={() => setZoom(zoom - 0.25)}
          >
            <Minus />
          </Button>
          <span>{zoom * 100}%</span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="확대"
            disabled={zoom >= 2}
            onClick={() => setZoom(zoom + 0.25)}
          >
            <Plus />
          </Button>
          <Button variant="ghost" size="icon" aria-label="크기 초기화" onClick={() => setZoom(1)}>
            <Maximize />
          </Button>
        </div>
        <div className="legend">
          <i />
          연결
          <i />
          진행 중인 요청
        </div>
      </div>
      <section className="activity">
        <div className="line">
          <h2>
            <Activity />
            최근 실행
          </h2>
          <a className="quiet" href="#runs">
            전체 기록 <ArrowUpRight size={15} />
          </a>
        </div>
        {runs.slice(0, 3).map(({ id, time, title, state }, i) => (
          <button key={id} className="event" onClick={() => openRun(i)}>
            <time>{time}</time>
            <Face id={id} size={24} />
            <span>{team[id].name}</span>
            <span className="truncate">{title}</span>
            <Signal state={state} />
            <ChevronRight size={14} />
          </button>
        ))}
      </section>
    </div>
  )
}
