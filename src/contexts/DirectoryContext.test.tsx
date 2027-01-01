import { act, render } from '@testing-library/react'
import { useContext, useEffect, type ContextType } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectoryContext } from './DirectoryContext.shared'
import { DirectoryProvider } from './DirectoryContext'

const { routerState, layoutState } = vi.hoisted(() => ({
  routerState: { directory: undefined as string | undefined },
  layoutState: { sidebarExpanded: true, sidebarKeepGlobalOnOpen: false },
}))

vi.mock('../hooks/useRouter', () => ({
  useRouter: () => ({
    directory: routerState.directory,
    setDirectory: (directory: string | undefined) => {
      routerState.directory = directory
    },
  }),
}))

vi.mock('../api', () => ({
  getPath: () => Promise.resolve({ directory: '/server/home' }),
}))

vi.mock('../store/layoutStore', () => ({
  layoutStore: { setSidebarExpanded: vi.fn() },
  useLayoutStore: () => layoutState,
}))

vi.mock('../store/serverStore', () => ({
  serverStore: {
    onServerChange: () => () => {},
  },
}))

vi.mock('../store/multiServerStore', () => ({
  multiServerStore: {
    isEnabled: () => false,
    getFocusedServerId: () => undefined,
  },
  useMultiServerStore: () => ({ enabled: false }),
}))

vi.mock('../utils', () => ({
  handleError: () => () => {},
  normalizeToForwardSlash: (value?: string) => value?.replace(/\\/g, '/'),
  getDirectoryName: (value: string) => value.split('/').pop() ?? value,
  isSameDirectory: (left?: string, right?: string) => {
    const normalize = (value?: string) => value?.replace(/[\\/]+$/, '')
    return normalize(left) === normalize(right)
  },
  serverStorage: {
    getJSON: () => null,
    setJSON: () => {},
    get: () => null,
    set: () => {},
    remove: () => {},
  },
  uiErrorHandler: () => {},
}))

vi.mock('../utils/tauri', () => ({
  isTauri: () => false,
}))

const STORAGE_KEY_SIDEBAR_PINNED_GLOBAL = 'opencode-sidebar-pinned-global'

let latestContext: ContextType<typeof DirectoryContext> = null

function DirectoryProbe() {
  const context = useContext(DirectoryContext)

  useEffect(() => {
    latestContext = context
  }, [context])

  return null
}

const renderTree = () => (
  <DirectoryProvider>
    <DirectoryProbe />
  </DirectoryProvider>
)

async function renderProvider() {
  let view!: ReturnType<typeof render>
  await act(async () => {
    view = render(renderTree())
    await Promise.resolve()
  })
  return view
}

async function rerenderProvider(view: ReturnType<typeof render>) {
  await act(async () => {
    view.rerender(renderTree())
    await Promise.resolve()
  })
}

describe('DirectoryProvider sidebar scope', () => {
  beforeEach(() => {
    latestContext = null
    routerState.directory = '/workspace/current'
    layoutState.sidebarExpanded = true
    layoutState.sidebarKeepGlobalOnOpen = false
    localStorage.clear()
    window.history.replaceState(null, '', '#/')
  })

  it('跟随当前目录（默认行为不变）', async () => {
    await renderProvider()
    expect(latestContext?.sidebarDirectory).toBe('/workspace/current')
    expect(latestContext?.keepSidebarGlobalOnSessionOpen).toBe(false)
  })

  it('开关开启且锁定全局时，侧边栏保持全局', async () => {
    layoutState.sidebarKeepGlobalOnOpen = true
    await renderProvider()

    await act(async () => {
      latestContext?.setSidebarPinnedGlobal(true)
    })

    expect(latestContext?.sidebarDirectory).toBeUndefined()
    // 工作目录不受影响
    expect(latestContext?.currentDirectory).toBe('/workspace/current')
    expect(latestContext?.keepSidebarGlobalOnSessionOpen).toBe(true)
    expect(localStorage.getItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL)).toBe('true')
  })

  it('主动切换目录会解除全局锁定', async () => {
    layoutState.sidebarKeepGlobalOnOpen = true
    await renderProvider()

    await act(async () => {
      latestContext?.setSidebarPinnedGlobal(true)
    })
    expect(latestContext?.sidebarDirectory).toBeUndefined()

    await act(async () => {
      latestContext?.setCurrentDirectory('/workspace/other')
    })

    expect(latestContext?.sidebarDirectory).toBe('/workspace/other')
    expect(localStorage.getItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL)).toBeNull()
  })

  it('打开会话前按当前范围决定是否锁定，会话目录变化不会带走侧栏', async () => {
    layoutState.sidebarKeepGlobalOnOpen = true
    routerState.directory = undefined
    const view = await renderProvider()
    expect(latestContext?.keepSidebarGlobalOnSessionOpen).toBe(true)

    await act(async () => {
      latestContext?.pinSidebarForSessionOpen()
    })
    expect(localStorage.getItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL)).toBe('true')

    // 会话路由把工作目录切到会话所在项目（等价于 navigateRouteToSession 写入 dir）
    routerState.directory = '/workspace/session-project'
    await rerenderProvider(view)

    expect(latestContext?.currentDirectory).toBe('/workspace/session-project')
    expect(latestContext?.sidebarDirectory).toBeUndefined()
    expect(latestContext?.keepSidebarGlobalOnSessionOpen).toBe(true)
  })

  it('侧栏已在项目范围时打开会话不锁定全局', async () => {
    layoutState.sidebarKeepGlobalOnOpen = true
    await renderProvider()
    expect(latestContext?.keepSidebarGlobalOnSessionOpen).toBe(false)

    await act(async () => {
      latestContext?.pinSidebarForSessionOpen()
    })

    expect(localStorage.getItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL)).toBeNull()
    expect(latestContext?.sidebarDirectory).toBe('/workspace/current')
  })

  it('运行中关闭开关会立即解除全局锁定并清理存储', async () => {
    layoutState.sidebarKeepGlobalOnOpen = true
    const view = await renderProvider()
    await act(async () => {
      latestContext?.setSidebarPinnedGlobal(true)
    })
    expect(latestContext?.sidebarDirectory).toBeUndefined()

    layoutState.sidebarKeepGlobalOnOpen = false
    await rerenderProvider(view)

    expect(latestContext?.sidebarDirectory).toBe('/workspace/current')
    expect(latestContext?.keepSidebarGlobalOnSessionOpen).toBe(false)
    expect(localStorage.getItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL)).toBeNull()
  })

  it('开关关闭时全局锁定不生效，并会清掉残留的锁定', async () => {
    layoutState.sidebarKeepGlobalOnOpen = false
    await renderProvider()

    await act(async () => {
      latestContext?.setSidebarPinnedGlobal(true)
    })

    expect(latestContext?.sidebarDirectory).toBe('/workspace/current')
    expect(localStorage.getItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL)).toBeNull()
  })

  it('带目录的 home URL 启动时不恢复全局锁定', async () => {
    layoutState.sidebarKeepGlobalOnOpen = true
    localStorage.setItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL, 'true')
    window.history.replaceState(null, '', '#/?dir=%2Fworkspace%2Fcurrent')

    await renderProvider()

    expect(latestContext?.sidebarDirectory).toBe('/workspace/current')
    expect(localStorage.getItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL)).toBeNull()
  })

  it('会话 URL 启动时保留全局锁定', async () => {
    layoutState.sidebarKeepGlobalOnOpen = true
    localStorage.setItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL, 'true')
    window.history.replaceState(null, '', '#/session/local%3A%3Ases_a?dir=%2Fworkspace%2Fcurrent')

    await renderProvider()

    expect(latestContext?.sidebarDirectory).toBeUndefined()
    expect(localStorage.getItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL)).toBe('true')
  })
})
