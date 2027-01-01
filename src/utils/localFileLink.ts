// ============================================
// 本地文件链接请求（Markdown → App 的文件预览）
//
// MarkdownRenderer 只负责识别本地路径并发出请求；App 负责用自己的
// 当前工作区目录打开内置文件预览。这样 Web/PWA 不再直接丢弃点击，
// 也不需要在渲染器里反向依赖布局 store / 路由。
// ============================================

export const OPEN_LOCAL_FILE_EVENT = 'opencode:open-local-file'

export function requestOpenLocalFile(filePath: string): void {
  if (!filePath || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<string>(OPEN_LOCAL_FILE_EVENT, { detail: filePath }))
}

export function subscribeOpenLocalFile(handler: (filePath: string) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail
    if (typeof detail === 'string' && detail) handler(detail)
  }
  window.addEventListener(OPEN_LOCAL_FILE_EVENT, listener)
  return () => window.removeEventListener(OPEN_LOCAL_FILE_EVENT, listener)
}
