// ============================================
// 打开会话正文里引用的 ses_ 会话
//
// 官方新 UI 的做法：先在当前 pane 的服务器上 session.get 校验，确认存在且未归档后
// 再导航；失败/归档统一当作"找不到"。不要直接改路由，否则会打开一个空壳页面。
// ============================================

import { getSession } from '../../api/session'
import { prefetchSessionMessages } from '../../api/messagePrefetch'
import { INITIAL_MESSAGE_LIMIT } from '../../constants'
import { sessionRouteDirectory } from '../../utils/sessionDirectory'

export interface OpenReferencedSessionOptions {
  sessionId: string
  serverId: string
  navigate: (sessionId: string, directory?: string) => void
  onNotFound?: (sessionId: string) => void
}

export async function openReferencedSession({
  sessionId,
  serverId,
  navigate,
  onNotFound,
}: OpenReferencedSessionOptions): Promise<boolean> {
  try {
    const session = await getSession(sessionId, undefined, serverId)
    if (typeof session.time?.archived === 'number') {
      onNotFound?.(sessionId)
      return false
    }
    // 与侧栏/命令面板打开会话一致：先发起首屏消息预取，ChatPane 会复用同一个请求。
    prefetchSessionMessages(serverId, session.id, INITIAL_MESSAGE_LIMIT)
    navigate(session.id, sessionRouteDirectory(session))
    return true
  } catch {
    onNotFound?.(sessionId)
    return false
  }
}
