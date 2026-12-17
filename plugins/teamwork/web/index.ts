import { type ComponentType, createElement, useEffect, useState } from 'react'
import { z } from 'zod'
import { NativeQuestionSchema } from '../../../internal/types/native-execution.js'
import type { HostSessionView } from '../contracts/index.js'
import { createTeamworkClient, teamworkRequest } from './api.js'
import { TeamworkBoard } from './board/Board.js'
import boardStyles from './board/board.css'
import { type ReadSession, TeamworkDetail } from './detail/Detail.js'
import detailStyles from './detail/detail.css'
import memberStyles from './detail/work-items/work-items.css'
import { subscribeToTeamwork } from './sse.js'

interface TeamworkHost {
  ui: { SessionView: HostSessionView }
  registerPlugin(plugin: {
    id: string
    fleetApp: { id: string; Component: ComponentType<{ instanceId: string }> }
  }): void
}

const host = (window as Window & { tos?: TeamworkHost }).tos
if (!host?.ui.SessionView) throw new Error('Teamwork requires the Host SessionView')
const SessionView = host.ui.SessionView
const client = createTeamworkClient(subscribeToTeamwork)
const sessionSchema = z.object({
  session_id: z.string().min(1),
  run_id: z.string().min(1).nullable(),
  workspace_id: z.string().min(1),
  messages: z.array(
    z.object({
      id: z.string().min(1),
      role: z.enum(['user', 'assistant']),
      content: z.string(),
      created_at: z.iso.datetime({ offset: true }),
    }),
  ),
  question: NativeQuestionSchema.nullable(),
})

const readSession: ReadSession = async (task, session, signal) => {
  const view = await teamworkRequest(
    `/${encodeURIComponent(task)}/sessions/${encodeURIComponent(session)}/view`,
    sessionSchema,
    undefined,
    signal,
  )
  if (view.session_id !== session) throw new Error('Unexpected session')
  return view
}

function taskFromUrl() {
  return new URLSearchParams(location.search).get('tw-task')
}

function TeamworkApp() {
  const [taskId, setTaskId] = useState(taskFromUrl)
  useEffect(() => {
    const restore = () => setTaskId(taskFromUrl())
    addEventListener('popstate', restore)
    return () => removeEventListener('popstate', restore)
  }, [])

  function openTask(id: string | null) {
    const url = new URL(location.href)
    if (id) url.searchParams.set('tw-task', id)
    else url.searchParams.delete('tw-task')
    for (const key of ['tw-tab', 'tw-session', 'tw-run']) url.searchParams.delete(key)
    history.pushState(history.state, '', url)
    setTaskId(id)
  }

  return createElement(
    'div',
    { className: 'tw-app' },
    taskId
      ? createElement(TeamworkDetail, {
          key: taskId,
          taskId,
          client,
          SessionView,
          readSession,
          close: () => openTask(null),
        })
      : createElement(TeamworkBoard, { client, openTask }),
  )
}

if (!document.getElementById('teamwork-plugin-css')) {
  const style = document.createElement('style')
  style.id = 'teamwork-plugin-css'
  style.textContent = [boardStyles, detailStyles, memberStyles].join('\n')
  document.head.appendChild(style)
}
host.registerPlugin({ id: 'teamwork', fleetApp: { id: 'teamwork', Component: TeamworkApp } })
