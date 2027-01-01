function readErrorNumber(error: unknown, key: string): number | null {
  if (!error || typeof error !== 'object') return null
  const value = (error as Record<string, unknown>)[key]
  return typeof value === 'number' ? value : null
}

function collectErrorText(error: unknown, seen = new Set<unknown>()): string {
  if (error == null || seen.has(error)) return ''
  seen.add(error)

  if (typeof error === 'string') return error
  if (error instanceof Error) {
    const record = error as Error & Record<string, unknown>
    return [
      error.name,
      error.message,
      collectErrorText(record.cause, seen),
      collectErrorText(record.error, seen),
      collectErrorText(record.response, seen),
      collectErrorText(record.data, seen),
      collectErrorText(record.body, seen),
    ].join(' ')
  }
  if (typeof error !== 'object') return String(error)

  const record = error as Record<string, unknown>
  const parts: string[] = []
  for (const key of ['name', 'message', 'code', 'status', 'statusCode', 'error', 'data', 'body']) {
    const value = record[key]
    if (value == null) continue
    if (typeof value === 'object') parts.push(collectErrorText(value, seen))
    else parts.push(String(value))
  }

  try {
    parts.push(JSON.stringify(error))
  } catch {
    // Ignore non-serializable SDK errors.
  }

  return parts.join(' ')
}

/**
 * SDK 的结构化 404 `LocationNotFoundError`（`_tag` / `name` 由声明的错误体带出）。
 *
 * 它表示会话绑定的工作目录缺失，**不是**会话不存在。判定必须先于
 * 「404 / not found」文本匹配，否则会话页会把目录错误当成会话已删除并退回首页。
 * 兼容被 `cause` / `data` / `error` 包裹一层的情况。
 */
function findLocationNotFound(error: unknown, seen = new Set<unknown>()): Record<string, unknown> | undefined {
  if (!error || typeof error !== 'object' || seen.has(error)) return undefined
  seen.add(error)

  const record = error as Record<string, unknown>
  if (record._tag === 'LocationNotFoundError' || record.name === 'LocationNotFoundError') return record

  for (const key of ['cause', 'error', 'data']) {
    const nested = findLocationNotFound(record[key], seen)
    if (nested) return nested
  }
  return undefined
}

export function isLocationNotFoundError(error: unknown): boolean {
  return findLocationNotFound(error) !== undefined
}

/** 缺失的目录（错误体没带路径时返回 undefined，但 isLocationNotFoundError 仍为 true）。 */
export function getLocationNotFoundDirectory(error: unknown): string | undefined {
  const location = findLocationNotFound(error)?.location as { directory?: unknown } | undefined
  return typeof location?.directory === 'string' ? location.directory : undefined
}

export function isSessionNotFoundError(error: unknown): boolean {
  // 目录缺失也是 404，但会话本身还在：交给恢复入口，不能按「会话已不存在」清理。
  if (isLocationNotFoundError(error)) return false

  const tag = error && typeof error === 'object' ? (error as Record<string, unknown>)._tag : undefined
  if (tag === 'SessionNotFoundError') return true

  const status = readErrorNumber(error, 'status') ?? readErrorNumber(error, 'statusCode')
  if (status === 404) return true

  const text = collectErrorText(error).toLowerCase()
  if (!text) return false

  return (
    text.includes('404') ||
    text.includes('not found') ||
    text.includes('not_found') ||
    /session\s+(does\s+not\s+exist|not\s+found|missing)/i.test(text)
  )
}

/**
 * 通用「目标已不存在」判定（404 / not found）。
 * 用于 permission.reply / form.reply：服务端已没有该请求（被其他客户端
 * 处理、会话回退等）时不该重试，官方 data.ts:1741 同款吞掉。
 */
export function isNotFoundError(error: unknown): boolean {
  const status = readErrorNumber(error, 'status') ?? readErrorNumber(error, 'statusCode')
  if (status === 404) return true

  const text = collectErrorText(error).toLowerCase()
  if (!text) return false
  return text.includes('404') || text.includes('not found') || text.includes('not_found')
}
