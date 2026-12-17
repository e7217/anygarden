// @vitest-environment jsdom
import { AgentApproval } from './agent-approval'
import { AgentTaskRow } from './agent-task-row'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentNodeCard } from './agent-node-card'
import { Input } from './input'
import { Select } from './select'

afterEach(cleanup)

describe('workspace controls', () => {
  it('opts compact filters in without changing ordinary fields or native size', () => {
    render(
      <>
        <Input aria-label="Name" />
        <Select aria-label="Machine" />
        <Input aria-label="Search" density="compact" size={20} />
        <Select aria-label="Filter" density="compact" />
      </>,
    )
    for (const label of ['Name', 'Machine']) {
      expect(screen.getByLabelText(label)).toHaveClass('h-[var(--control-height)]')
    }
    for (const label of ['Search', 'Filter']) {
      const field = screen.getByLabelText(label)
      expect(field).toHaveClass('h-[var(--control-sm-height)]')
      expect(field).not.toHaveAttribute('density')
    }
    expect(screen.getByLabelText('Search')).toHaveAttribute('size', '20')
  })

  it('keeps the full name and status accessible and delegates selection to the parent', () => {
    const onClick = vi.fn()
    const name = '아주 긴 이름을 가진 품질 검증 에이전트'
    const { rerender } = render(
      <AgentNodeCard label={name} detail="응답 중" icon={<span>QA</span>} onClick={onClick} />,
    )
    const card = screen.getByRole('button', { name: name + ' 응답 중', pressed: false })
    expect(card).toHaveAttribute('type', 'button')
    fireEvent.click(card)
    expect(onClick).toHaveBeenCalledOnce()
    rerender(<AgentNodeCard label={name} detail="오프라인" selected disabled onClick={onClick} />)
    expect(screen.getByRole('button', { name: name + ' 오프라인', pressed: true })).toBeDisabled()
    fireEvent.click(card)
    expect(onClick).toHaveBeenCalledOnce()
  })
})

describe('agent activity', () => {
  it('offers navigation only when a detail exists', () => {
    const action = vi.fn()
    const { rerender } = render(<AgentTaskRow label="Review" status="Done" />)
    expect(screen.queryByRole('button')).toBeNull()
    rerender(<AgentTaskRow label="Review" status="Done" onSelect={action} selected />)
    const row = screen.getByRole('button', { name: 'Review Done' })
    expect(row).toHaveAttribute('aria-current', 'true')
    fireEvent.click(row)
    expect(action).toHaveBeenCalledOnce()
  })

  it('keeps decisions controlled and removes expired actions', () => {
    const onDecide = vi.fn()
    const props = { question: 'Share?', impact: 'Everyone can read this file.', status: 'Awaiting approval' }
    const decision = { approve: 'Approve', decline: 'Decline', onDecide }
    const { rerender } = render(<AgentApproval {...props} decision={decision} />)
    fireEvent.click(screen.getByText('Approve'))
    fireEvent.click(screen.getByText('Decline'))
    expect(onDecide.mock.calls).toEqual([[true], [false]])
    expect(screen.getByRole('status')).toHaveTextContent(props.status)
    rerender(<AgentApproval {...props} decision={decision} busy />)
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled()
    rerender(<AgentApproval {...props} status="Expired" error="Request again" />)
    expect(screen.getByRole('alert')).toHaveTextContent('Request again')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
