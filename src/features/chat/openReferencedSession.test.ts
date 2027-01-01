import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getSessionMock } = vi.hoisted(() => ({ getSessionMock: vi.fn() }))
const { prefetchMock } = vi.hoisted(() => ({ prefetchMock: vi.fn() }))

vi.mock('../../api/session', () => ({ getSession: getSessionMock }))
vi.mock('../../api/messagePrefetch', () => ({ prefetchSessionMessages: prefetchMock }))

import { openReferencedSession } from './openReferencedSession'
import { INITIAL_MESSAGE_LIMIT } from '../../constants'

const SESSION = 'ses_0123456789abcdefghijklmnop'

describe('openReferencedSession', () => {
  beforeEach(() => {
    getSessionMock.mockReset()
    prefetchMock.mockReset()
  })

  it('resolves on the pane server and navigates with the session directory', async () => {
    getSessionMock.mockResolvedValue({
      id: SESSION,
      time: { created: 1, updated: 2 },
      location: { directory: '/workspace/demo' },
    })
    const navigate = vi.fn()
    const onNotFound = vi.fn()

    await expect(
      openReferencedSession({ sessionId: SESSION, serverId: 'remote', navigate, onNotFound }),
    ).resolves.toBe(true)

    expect(getSessionMock).toHaveBeenCalledWith(SESSION, undefined, 'remote')
    expect(prefetchMock).toHaveBeenCalledWith('remote', SESSION, INITIAL_MESSAGE_LIMIT)
    expect(navigate).toHaveBeenCalledWith(SESSION, '/workspace/demo')
    expect(onNotFound).not.toHaveBeenCalled()
  })

  it('treats an archived session as not found', async () => {
    getSessionMock.mockResolvedValue({
      id: SESSION,
      time: { created: 1, updated: 2, archived: 3 },
      location: { directory: '/workspace/demo' },
    })
    const navigate = vi.fn()
    const onNotFound = vi.fn()

    await expect(
      openReferencedSession({ sessionId: SESSION, serverId: 'local', navigate, onNotFound }),
    ).resolves.toBe(false)

    expect(navigate).not.toHaveBeenCalled()
    expect(prefetchMock).not.toHaveBeenCalled()
    expect(onNotFound).toHaveBeenCalledWith(SESSION)
  })

  it('does not navigate when the session cannot be resolved', async () => {
    getSessionMock.mockRejectedValue(new Error('session not found'))
    const navigate = vi.fn()
    const onNotFound = vi.fn()

    await expect(
      openReferencedSession({ sessionId: SESSION, serverId: 'local', navigate, onNotFound }),
    ).resolves.toBe(false)

    expect(navigate).not.toHaveBeenCalled()
    expect(prefetchMock).not.toHaveBeenCalled()
    expect(onNotFound).toHaveBeenCalledWith(SESSION)
  })
})
