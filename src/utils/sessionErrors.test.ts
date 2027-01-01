import { describe, expect, it } from 'vitest'
import {
  getLocationNotFoundDirectory,
  isLocationNotFoundError,
  isNotFoundError,
  isSessionNotFoundError,
} from './sessionErrors'

function declaredError(tag: string, message: string, extra: Record<string, unknown> = {}) {
  const error = Object.assign(new Error(message), { _tag: tag, ...extra })
  error.name = tag
  return error
}

describe('会话 / 目录错误分类', () => {
  it('LocationNotFoundError（404 文本）不算会话不存在', () => {
    const error = declaredError('LocationNotFoundError', 'Location not found', {
      location: { directory: 'E:/missing-folder' },
    })

    expect(isLocationNotFoundError(error)).toBe(true)
    expect(getLocationNotFoundDirectory(error)).toBe('E:/missing-folder')
    expect(isSessionNotFoundError(error)).toBe(false)
    // 通用「目标已不存在」判定仍成立
    expect(isNotFoundError(error)).toBe(true)
  })

  it('声明的 SessionNotFoundError 由 _tag 直接判定，不依赖文本', () => {
    expect(isSessionNotFoundError(declaredError('SessionNotFoundError', 'gone'))).toBe(true)
  })

  it('被 cause 包裹的 LocationNotFoundError 仍能识别', () => {
    const outer = new Error('load failed', {
      cause: { _tag: 'LocationNotFoundError', location: { directory: '/wrapped-missing' } },
    })

    expect(isLocationNotFoundError(outer)).toBe(true)
    expect(getLocationNotFoundDirectory(outer)).toBe('/wrapped-missing')
    expect(isSessionNotFoundError(outer)).toBe(false)
  })

  it('错误体没带 location 时仍能识别目录错误类型', () => {
    const error = declaredError('LocationNotFoundError', 'Location not found')
    expect(isLocationNotFoundError(error)).toBe(true)
    expect(getLocationNotFoundDirectory(error)).toBeUndefined()
  })

  it('普通 404 / not found 仍按会话不存在处理', () => {
    expect(isSessionNotFoundError(Object.assign(new Error('session not found'), { status: 404 }))).toBe(true)
    expect(isSessionNotFoundError(new Error('Session does not exist'))).toBe(true)
    expect(isSessionNotFoundError(new Error('boom'))).toBe(false)
  })
})
