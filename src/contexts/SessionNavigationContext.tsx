// ============================================
// SessionNavigationContext
// ============================================
//
// 提供统一的 session 导航方法。
// 默认实现走 hash 路由（单 session 模式），
// 各消费者（如分屏 pane）可通过 Provider 覆盖为自己的导航逻辑。
//
// 这样 SubtaskPartView、TaskRenderer 等深层组件不再硬编码
// window.location.hash，而是通过 context 获取导航方法。

import { createContext, useContext } from 'react'
import { navigateByHash } from '../hooks/useRouter'

export interface SessionNavigationContextValue {
  /** 导航到指定 session */
  navigateToSession: (sessionId: string, directory?: string) => void
  /**
   * 打开会话正文中引用的 ses_ 会话：先按当前 pane 的服务器解析并校验，
   * 不存在/归档时不导航（由 ChatPane 提供，FileExplorer 等无会话上下文的
   * 预览不会提供该处理器，因此其中的 Markdown 不会出现可点击引用）。
   */
  openReferencedSession?: (sessionId: string) => void
  /** 当前 pane / 视图正在查看的 session */
  currentSessionId?: string | null
  /** 当前 pane / 视图的有效目录 */
  currentDirectory?: string
}

/** 默认实现：走 hash 路由（history API，不碰 location——iOS standalone 白闪） */
function defaultNavigateToSession(sessionId: string, directory?: string) {
  const hash = directory ? `#/session/${sessionId}?dir=${encodeURIComponent(directory)}` : `#/session/${sessionId}`
  navigateByHash(hash)
}

export const SessionNavigationContext = createContext<SessionNavigationContextValue>({
  navigateToSession: defaultNavigateToSession,
  currentSessionId: null,
  currentDirectory: undefined,
})

export function useSessionNavigation(): SessionNavigationContextValue {
  return useContext(SessionNavigationContext)
}
