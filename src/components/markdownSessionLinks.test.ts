import { describe, expect, it } from 'vitest'
import { markSessionLinks } from './markdownSessionLinks'

const first = 'ses_0123456789abcdefghijklmnop'
const second = 'ses_abcdefghijklmnopqrstuvwxyz'

describe('markSessionLinks', () => {
  it('links complete IDs in prose and inline code without touching fenced code or links', () => {
    const root = document.createElement('div')
    root.innerHTML = `<p>Open ${first}, then <code>${second}</code>. See <a href="/docs">${first}</a>.</p><pre><code>${first}</code></pre>`
    markSessionLinks(root)

    const links = root.querySelectorAll<HTMLButtonElement>('button[data-session-id]')
    expect([...links].map(button => button.dataset.sessionId)).toEqual([first, second])
    expect(links[0]?.textContent).toBe(first)
    expect(links[0]?.title).toBe(first)
    expect(links[0]?.getAttribute('type')).toBe('button')
    expect(links[1]?.innerHTML).toBe(`<code>${second}</code>`)
    expect(root.querySelector('pre button')).toBeNull()
    expect(root.querySelector('a button')).toBeNull()
    expect(root.textContent).toBe(`Open ${first}, then ${second}. See ${first}.${first}`)
  })

  it('ignores incomplete IDs, identifier suffixes, code snippets and IDs in URLs', () => {
    const root = document.createElement('div')
    root.innerHTML = `<p>ses_123 and x${first} and ${first}more and <code>${first}extra</code> and <a href="https://example.com/${first}">${first}</a></p>`
    markSessionLinks(root)
    expect(root.querySelector('button')).toBeNull()
  })

  it('does not link an unparsed fenced block while the markdown worker is pending', () => {
    const root = document.createElement('div')
    root.innerHTML = `\`\`\`text<br>${first}<br>\`\`\``
    markSessionLinks(root)
    expect(root.querySelector('button')).toBeNull()
  })

  it('is idempotent when the same DOM is decorated again', () => {
    const root = document.createElement('div')
    root.innerHTML = `<p>${first} and <code>${second}</code></p>`
    markSessionLinks(root)
    const once = root.innerHTML
    markSessionLinks(root)
    expect(root.innerHTML).toBe(once)
    expect(root.querySelectorAll('button[data-session-id]')).toHaveLength(2)
  })
})
