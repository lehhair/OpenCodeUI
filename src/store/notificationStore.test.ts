import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notificationStore } from './notificationStore'

describe('notificationStore.showToast', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    notificationStore.dismissAllToasts()
    notificationStore.setToastEnabled(true)
  })

  afterEach(() => {
    notificationStore.dismissAllToasts()
    vi.useRealTimers()
  })

  it('shows a transient toast without touching notification history or push listeners', () => {
    const listener = vi.fn()
    const off = notificationStore.onPush(listener)
    const historyBefore = notificationStore.getSnapshot().notifications.length

    notificationStore.showToast('error', 'Session not found', 'ses_0123456789abcdefghijklmnop')

    const { toasts, notifications } = notificationStore.getSnapshot()
    expect(toasts).toHaveLength(1)
    expect(toasts[0]?.notification).toMatchObject({
      type: 'error',
      title: 'Session not found',
      body: 'ses_0123456789abcdefghijklmnop',
      sessionId: '',
    })
    expect(notifications).toHaveLength(historyBefore)
    expect(listener).not.toHaveBeenCalled()

    vi.advanceTimersByTime(8000)
    vi.advanceTimersByTime(200)
    expect(notificationStore.getSnapshot().toasts).toHaveLength(0)
    off()
  })

  it('respects the toast switch', () => {
    notificationStore.setToastEnabled(false)
    notificationStore.showToast('error', 'Session not found')

    expect(notificationStore.getSnapshot().toasts).toHaveLength(0)
  })
})
