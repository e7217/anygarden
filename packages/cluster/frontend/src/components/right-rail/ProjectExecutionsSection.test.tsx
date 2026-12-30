// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'
import type { ExecutionDetail, ProjectExecution } from '@/hooks/useProjectExecutions'

const written = 'fix the login bug with <@user:c316d221>'
const shown = 'fix the login bug with @reviewer'
const execution: ProjectExecution = {
  id: 'run', operating_room_id: 'room', source_message_id: null,
  objective: written, display_objective: shown, status: 'running', input_revision: 1, state_revision: 1,
  completion_criteria: [], can_manage: true, created_at: '2026-12-24T00:00:00Z',
}
const detail: ExecutionDetail = {
  execution, tasks: [], results: [],
  input_revisions: [{
    revision: 1, objective: written, display_objective: shown, user_constraints: '',
    completion_criteria: [], input_files: [], created_at: '2026-12-24T00:00:00Z',
  }],
}

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }))
vi.mock('@/hooks/useProjectExecutions', () => ({
  useProjectExecutions: () => ({
    executions: [execution], error: null,
    detail: vi.fn().mockResolvedValue(detail), files: vi.fn().mockResolvedValue([]), mutate: vi.fn(),
  }),
}))

import ProjectExecutionsSection from './ProjectExecutionsSection'

afterEach(cleanup)

describe('project execution objective', () => {
  it('[MSG-12] shows names, and edits the text as it was written', async () => {
    render(<MemoryRouter><ProjectExecutionsSection roomId="room" /></MemoryRouter>)
    const card = screen.getByTestId('project-execution-run')
    expect(card).toHaveTextContent(shown)
    expect(card).not.toHaveTextContent('<@user:')

    fireEvent.click(screen.getByTestId('execution-revise-run'))
    const field = await screen.findByTestId('execution-objective')
    expect(field).toHaveValue(written)
    expect(screen.getByTestId('execution-dialog-run')).toHaveTextContent(`${shown} ·`)
  })
})
