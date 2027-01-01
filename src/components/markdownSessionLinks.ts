// ============================================
// 会话引用（Markdown → 可点击的会话链接）
//
// 生成出来的 session id 是 `ses_` + 26 位字母数字。必须匹配完整 token，
// 否则流式中的半截 id、标识符后缀或路径都会被误识别成会话链接。
// ============================================

const SESSION_ID_PATTERN = /(?<![A-Za-z0-9_])ses_[A-Za-z0-9]{26}(?![A-Za-z0-9_])/g
const EXACT_SESSION_ID_PATTERN = /^ses_[A-Za-z0-9]{26}$/

export interface SessionReferenceRange {
  id: string
  start: number
  end: number
}

export function findSessionReferences(text: string): SessionReferenceRange[] {
  return Array.from(text.matchAll(SESSION_ID_PATTERN), match => {
    const start = match.index ?? 0
    return { id: match[0], start, end: start + match[0].length }
  })
}

export function isSessionReference(value: string): boolean {
  return EXACT_SESSION_ID_PATTERN.test(value)
}

/**
 * 把已经渲染好的 Markdown DOM 里的完整会话 id 替换成按钮。
 *
 * - 只处理正文和独立的行内代码；代码块、已有链接、按钮内的文本不动。
 * - 没有 Markdown 元素时直接退出：worker 还没解析完成的转义兜底文本里，
 *   围栏代码会以纯文本形态存在，不能把其中的 id 变成按钮。
 */
export function markSessionLinks(root: HTMLElement) {
  if (!root.textContent?.includes('ses_')) return

  if (!root.querySelector('p, li, blockquote, td, th, h1, h2, h3, h4, h5, h6')) return

  root.querySelectorAll('code').forEach(code => {
    if (code.closest('pre, a, button')) return
    const source = code.textContent ?? ''
    if (!isSessionReference(source)) return
    const button = sessionButton(source)
    code.replaceWith(button)
    button.replaceChildren(code)
  })

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (node.parentElement?.closest('a, button, code, pre')) continue
    if (node.data.includes('ses_')) nodes.push(node)
  }

  nodes.forEach(node => {
    const references = findSessionReferences(node.data)
    if (!references.length) return
    const fragment = document.createDocumentFragment()
    let start = 0
    references.forEach(reference => {
      fragment.append(node.data.slice(start, reference.start), sessionButton(reference.id))
      start = reference.end
    })
    fragment.append(node.data.slice(start))
    node.replaceWith(fragment)
  })
}

function sessionButton(id: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'markdown-session-link'
  button.dataset.sessionId = id
  button.title = id
  button.textContent = id
  return button
}
