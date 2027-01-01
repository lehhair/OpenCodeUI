import { describe, expect, it, vi } from 'vitest'
import { OPEN_LOCAL_FILE_EVENT, requestOpenLocalFile, subscribeOpenLocalFile } from './localFileLink'

describe('localFileLink', () => {
  it('delivers the requested path to subscribers until they unsubscribe', () => {
    const handler = vi.fn()
    const unsubscribe = subscribeOpenLocalFile(handler)

    requestOpenLocalFile('C:/repo/src/app.ts')
    expect(handler).toHaveBeenCalledWith('C:/repo/src/app.ts')

    unsubscribe()
    requestOpenLocalFile('C:/repo/src/other.ts')
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('ignores empty and non-string requests', () => {
    const handler = vi.fn()
    const unsubscribe = subscribeOpenLocalFile(handler)

    requestOpenLocalFile('')
    window.dispatchEvent(new CustomEvent(OPEN_LOCAL_FILE_EVENT, { detail: 42 }))
    expect(handler).not.toHaveBeenCalled()

    unsubscribe()
  })
})
