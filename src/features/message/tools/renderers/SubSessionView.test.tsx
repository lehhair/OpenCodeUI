import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { SessionMessageInfo } from '../../../../types/api/message'

const messages: SessionMessageInfo[] = [
  {
    type: 'user',
    id: 'user-1',
    text: 'please inspect',
    time: { created: 1 },
  },
  {
    type: 'assistant',
    id: 'assistant-1',
    agent: 'build',
    model: { id: 'model', providerID: 'provider' },
    content: [{ type: 'text', text: 'x'.repeat(600) }],
    time: { created: 2, completed: 3 },
    error: { type: 'provider', message: 'boom' },
  },
  {
    type: 'idle',
    id: 'idle-1',
    outcome: 'failed',
    error: { type: 'provider', message: 'boom' },
    time: { created: 4 },
  } as SessionMessageInfo,
  {
    type: 'compaction',
    id: 'compaction-1',
    status: 'completed',
    reason: 'auto',
    summary: 'summary',
    time: { created: 5 },
  },
]

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../../hooks', () => ({
  useDisclosureScrollLock: () => ({ rootRef: () => undefined, headerRef: () => undefined, withScrollLock: (fn: () => void) => fn() }),
  useResponsiveMaxHeight: () => 240,
}))
vi.mock('../../../../store', () => ({
  useSessionState: () => ({ messages, isStreaming: false, loadState: 'loaded' }),
  messageStore: {
    getSessionState: () => ({ messages, isStreaming: false }),
    setLoadState: vi.fn(),
    setMessages: vi.fn(),
  },
  childSessionStore: { subscribe: vi.fn(), getVersion: () => 0, getSessionInfo: vi.fn() },
}))
vi.mock('../../../../api', () => ({ abortSession: vi.fn(), getSessionMessages: vi.fn() }))
vi.mock('../../MessageRenderer', () => ({
  MessageRenderer: ({ message }: { message: SessionMessageInfo }) => {
    const text = message.type === 'assistant' ? message.content.flatMap(part => (part.type === 'text' ? [part.text] : [])).join('') : ''
    return (
      <div
        data-testid="shared-message"
        data-id={message.id}
        data-error={message.type === 'assistant' ? (message.error?.message ?? '') : ''}
        data-text-length={text.length}
      />
    )
  },
}))

import { SubSessionView } from './TaskRenderer'

describe('SubSessionView', () => {
  it('renders child session messages through the shared message renderer without truncation or dropped errors', () => {
    render(<SubSessionView sessionId="child-1" serverId="server-1" isParentRunning={false} />)

    const rendered = screen.getAllByTestId('shared-message')
    expect(rendered.map(node => node.getAttribute('data-id'))).toEqual([
      'user-1',
      'assistant-1',
      'idle-1',
      'compaction-1',
    ])
    const assistant = rendered.find(node => node.getAttribute('data-id') === 'assistant-1')!
    expect(assistant.getAttribute('data-error')).toBe('boom')
    expect(assistant.getAttribute('data-text-length')).toBe('600')
  })
})
