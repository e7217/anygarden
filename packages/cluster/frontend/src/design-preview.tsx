import BrandMark from "@/components/BrandMark"
// Standalone Vite entry. Hash navigation, local fixtures, no API or user preferences.
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  Boxes,
  ChevronRight,
  Clock3,
  Hash,
  Inbox,
  Menu,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  Users,
  Workflow,
} from 'lucide-react'
import { Button } from './components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from './components/ui/dialog'
import { FeedbackProvider } from './components/feedback/FeedbackProvider'
import { registerMessages } from './i18n/messages'
import { ko } from './i18n/locales/ko'
import { Specimens } from './design-preview/Specimens'
import { Chat } from './design-preview/Chat'
import { Detail, Directory, initialDraft, RunDetail, Settings } from './design-preview/Directory'
import { Graph } from './design-preview/Graph'
import { DecisionContext, type Decision, Face, team, runs } from './design-preview/sample'
import './index.css'
import './design-preview/preview.css'

// The product components use the browser locale when mounted without an app provider.
// This isolated Korean fixture must not read or change the stored product locale.
registerMessages('ko', ko)
registerMessages('en', ko)
const tabs = [
  ['graph', '관계도', Workflow],
  ['members', '멤버', Users],
  ['runs', '실행 기록', Clock3],
] as const
function route() {
  return location.hash.slice(1) || 'graph'
}
function Preview() {
  const [screen, show] = useState(route)
  const [dark, theme] = useState(false)
  const [slim, collapse] = useState(false)
  const [drawer, open] = useState(false)
  const [id, pick] = useState(1)
  const [run, track] = useState(1)
  const [detail, reveal] = useState(innerWidth >= 1100 && !location.hash.includes('settings'))
  const [settingsPage, setSettingsPage] = useState(0)
  const [origin, remember] = useState('members')
  const [members, filterMembers] = useState({ q: '', state: '' })
  const [history, filterRuns] = useState({ q: '', state: '' })
  const [drafts, save] = useState(() => team.map((_, i) => initialDraft(i)))
  const [decision, decide] = useState<Decision>('pending')
  const review = { decision, decide }
  const chat = screen === 'chat' || screen.startsWith('chat-')
  const chatting = team[Number(screen.split('-')[1])] ? Number(screen.split('-')[1]) : 1
  const settings = screen === 'settings'
  const graph = screen === 'graph'
  const records = screen === 'runs'
  useEffect(() => {
    function navigate() {
      show(route())
      open(false)
      document.documentElement.lang = 'ko'
      if (innerWidth < 1100 && route() !== 'runs') reveal(false)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  if (screen === 'components') return <Specimens dark={dark} theme={theme} />
  function select(i: number) {
    pick(i)
    reveal(true)
  }
  function openRun(i: number) {
    track(i)
    if (!records) filterRuns({ q: '', state: '' })
    reveal(true)
    location.hash = 'runs'
  }
  const toggle = (
    <Button variant="ghost" size="icon" aria-label="다크 모드" aria-pressed={dark} onClick={() => theme(!dark)}>
      {dark ? <Sun /> : <Moon />}
    </Button>
  )
  const navigation = (
    <div
      className="navigation workspace-ui"
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a')) open(false)
      }}
    >
      <div className="line branding">
        <a href="#graph">
          <BrandMark />
          Anygarden
        </a>
        <Button
          className="hidden md:flex"
          size="icon"
          variant="ghost"
          onClick={() => collapse(true)}
          aria-label="탐색 접기"
        >
          <PanelLeftClose />
        </Button>
      </div>
      <nav aria-label="워크스페이스">
        <a href="#graph" aria-current={!chat || undefined}>
          <Network />
          에이전트
        </a>
        <span>
          <Inbox />
          인박스
        </span>
        <h3>프로젝트</h3>
        <details open>
          <summary>
            <ChevronRight />
            <i />
            제품팀
          </summary>
          <span>
            <Hash />
            제품 개발
          </span>
        </details>
        <div className="project">
          <i />
          콘텐츠팀
        </div>
        <h3>에이전트 대화</h3>
        {[1, 4, 5, 7].map((i) => (
          <a key={i} href={i === 1 ? '#chat' : '#chat-' + i} aria-current={(chatting === i && chat) || undefined}>
            <Face id={i} size={24} />
            {team[i].name}
          </a>
        ))}
      </nav>
      <div className="bottom">
        <a href="#components">
          <Boxes />
          UI 구성 요소
        </a>
        <div className="line">
          <span className="inline">
            <span className="face person">김</span>
            <span>
              김지원<small>관리자 · 시안</small>
            </span>
          </span>
          {toggle}
        </div>
      </div>
    </div>
  )
  const menu = (
    <>
      <Dialog open={drawer} onOpenChange={open}>
        <DialogTrigger asChild>
          <Button size="icon" variant="ghost" className="md:hidden" aria-label="탐색 열기">
            <Menu />
          </Button>
        </DialogTrigger>
        <DialogContent aria-describedby={undefined} className="max-w-xs p-0">
          <DialogTitle className="sr-only">메뉴</DialogTitle>
          {navigation}
        </DialogContent>
      </Dialog>
      {slim && (
        <Button
          size="icon"
          variant="ghost"
          className="hidden md:flex"
          aria-label="탐색 펼치기"
          onClick={() => collapse(false)}
        >
          <PanelLeftOpen />
        </Button>
      )}
    </>
  )
  const panel = records ? (
    <RunDetail index={run} close={() => reveal(false)} {...review} />
  ) : (
    <Detail
      selected={id}
      select={select}
      close={() => reveal(false)}
      openRun={openRun}
      chat={() => (location.hash = id === 1 ? 'chat' : 'chat-' + id)}
      settings={page => {
        setSettingsPage(page)
        remember(screen)
        location.hash = 'settings'
      }}
    />
  )
  return (
    <DecisionContext.Provider value={decision}>
      <div className={chat ? 'prototype' : 'prototype workspace-ui'}>
        {!slim && <aside className="sidebar">{navigation}</aside>}
        <main>
          {chat ? (
            <Chat key={chatting} id={chatting} menu={menu} {...review} />
          ) : (
            <>
              <header className="top">
                {menu}
                {settings ? (
                  <>
                    <a href={'#' + origin}>
                      <ArrowLeft />
                      {origin === 'graph' ? '관계도' : '멤버'}
                    </a>
                    <span className="divider" />
                    <Face id={id} size={26} />
                    <strong>{team[id].name}</strong>
                    <ChevronRight />
                    설정
                  </>
                ) : (
                  <>
                    <h1>에이전트</h1>
                    <nav aria-label="에이전트 보기">
                      {tabs.map(([key, title, Icon]) => (
                        <a
                          key={key}
                          href={'#' + key}
                          aria-current={key === screen ? 'page' : undefined}
                          onClick={() =>
                            reveal(
                              innerWidth >= 1100 && !members.q && !history.q && !members.state && !history.state,
                            )
                          }
                        >
                          <Icon />
                          {title}
                        </a>
                      ))}
                    </nav>
                    <span className="ml-auto hidden md:block">
                      <small>{records ? '오늘 · ' + runs.length + '건' : '멤버 ' + team.length + '명'}</small>
                    </span>
                  </>
                )}
              </header>
              {settings ? (
                <Settings
                  initialPage={settingsPage}
                  key={id}
                  id={id}
                  draft={drafts[id]}
                  save={(next) => save(drafts.map((d, i) => (i === id ? next : d)))}
                />
              ) : (
                <div className="body-split">
                  {graph ? (
                    <Graph selected={id} select={select} openRun={openRun} />
                  ) : (
                    <Directory
                      history={records}
                      filter={records ? history : members}
                      update={(f) => {
                        ;(records ? filterRuns : filterMembers)(f)
                        reveal(false)
                      }}
                      selected={detail ? (records ? run : id) : -1}
                      select={records ? openRun : select}
                    />
                  )}
                  {detail && panel}
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </DecisionContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(
  <FeedbackProvider>
    <Preview />
  </FeedbackProvider>,
)
