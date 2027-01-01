import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ApiSession } from '../../../api'
import type { ActiveSessionEntry } from '../../../store/activeSessionStore'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

import { ActiveSessionItem } from './ActiveSessionItem'

const entry: ActiveSessionEntry = {
  sessionId: 'server-1::child-1',
  status: { type: 'busy' },
  title: 'Child task',
  directory: '/repo',
}

const childSession = {
  id: 'child-1',
  parentID: 'parent-1',
  title: 'Child task',
  location: { directory: '/repo' },
} as unknown as ApiSession

describe('ActiveSessionItem', () => {
  it('stops a running child session in place without selecting it', async () => {
    const onSelect = vi.fn()
    const onStop = vi.fn().mockResolvedValue(undefined)
    render(<ActiveSessionItem entry={entry} resolvedSession={childSession} isSelected={false} onSelect={onSelect} onStop={onStop} />)

    fireEvent.click(screen.getByRole('button', { name: 'activeSession.stopSubagent' }))

    await waitFor(() => expect(onStop).toHaveBeenCalledWith(entry))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('does not offer the stop action for top-level or shell-only entries', () => {
    const onSelect = vi.fn()
    const onStop = vi.fn()
    const rootSession = { ...childSession, parentID: undefined } as unknown as ApiSession

    const { rerender } = render(
      <ActiveSessionItem entry={entry} resolvedSession={rootSession} isSelected={false} onSelect={onSelect} onStop={onStop} />,
    )
    expect(screen.queryByRole('button', { name: 'activeSession.stopSubagent' })).toBeNull()

    rerender(
      <ActiveSessionItem
        entry={{ ...entry, backgroundOnly: true }}
        resolvedSession={childSession}
        isSelected={false}
        onSelect={onSelect}
        onStop={onStop}
      />,
    )
    expect(screen.queryByRole('button', { name: 'activeSession.stopSubagent' })).toBeNull()
  })
})