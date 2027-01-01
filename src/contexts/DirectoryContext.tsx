// ============================================
// DirectoryContext - 管理当前工作目录
// ============================================

import { useState, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { getPath, type ApiPath } from '../api'
import { useRouter } from '../hooks/useRouter'
import { handleError, normalizeToForwardSlash, getDirectoryName, isSameDirectory, serverStorage } from '../utils'
import { layoutStore, useLayoutStore } from '../store/layoutStore'
import { serverStore } from '../store/serverStore'
import { multiServerStore, useMultiServerStore } from '../store/multiServerStore'
import { isTauri } from '../utils/tauri'
import { DirectoryContext, type DirectoryContextValue, type SavedDirectory } from './DirectoryContext.shared'

const STORAGE_KEY_SAVED = 'opencode-saved-directories'
const STORAGE_KEY_RECENT = 'opencode-recent-projects'
const STORAGE_KEY_SIDEBAR_PINNED_GLOBAL = 'opencode-sidebar-pinned-global'

// 最近使用记录: { [path]: lastUsedAt }
type RecentProjects = Record<string, number>

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function readSavedDirectories(): SavedDirectory[] {
  const saved = serverStorage.getJSON<unknown>(STORAGE_KEY_SAVED)
  if (!Array.isArray(saved)) return []

  return saved.flatMap(item => {
    if (!isRecord(item) || typeof item.path !== 'string') return []
    const path = item.path
    return [
      {
        path,
        name: typeof item.name === 'string' && item.name.trim() ? item.name : getDirectoryName(path) || path,
        addedAt: typeof item.addedAt === 'number' ? item.addedAt : Date.now(),
      },
    ]
  })
}

function readRecentProjects(): RecentProjects {
  const recent = serverStorage.getJSON<unknown>(STORAGE_KEY_RECENT)
  if (!isRecord(recent)) return {}

  return Object.fromEntries(
    Object.entries(recent).filter((entry): entry is [string, number] => typeof entry[1] === 'number'),
  )
}

/** 带目录的 home URL（#/?dir=...）说明用户是明确冲着某个项目进来的 */
function isProjectHomeUrl(): boolean {
  const hash = window.location.hash
  return !!hash && !hash.startsWith('#/session/') && /[?&]dir=/.test(hash)
}

/**
 * 恢复侧边栏全局锁定（只读）。
 * 项目首页 URL 或没有存储锁时返回 false；会话 URL / 无目录启动沿用上次的锁。
 */
function readStoredSidebarPinnedGlobal(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL) === 'true'
  } catch {
    return false
  }
}

function writeStoredSidebarPinnedGlobal(pinned: boolean): void {
  try {
    if (pinned) localStorage.setItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL, 'true')
    else localStorage.removeItem(STORAGE_KEY_SIDEBAR_PINNED_GLOBAL)
  } catch {
    // localStorage 不可用时只保留内存状态
  }
}

function readSidebarPinnedGlobal(): boolean {
  return readStoredSidebarPinnedGlobal() && !isProjectHomeUrl()
}

export function DirectoryProvider({ children }: { children: ReactNode }) {
  // 从 URL 获取 directory（替代 localStorage）
  const { directory: urlDirectory, setDirectory: setUrlDirectory } = useRouter()

  // 从 layoutStore 获取 sidebarExpanded
  const { sidebarExpanded, sidebarKeepGlobalOnOpen } = useLayoutStore()

  // 侧边栏全局锁定：打开会话时不改动它，直到用户主动点项目/全局
  const [sidebarPinnedGlobal, setSidebarPinnedGlobalState] = useState(readSidebarPinnedGlobal)

  const setSidebarPinnedGlobal = useCallback(
    (pinned: boolean) => {
      if (pinned === sidebarPinnedGlobal) return
      setSidebarPinnedGlobalState(pinned)
      writeStoredSidebarPinnedGlobal(pinned)
    },
    [sidebarPinnedGlobal],
  )

  const sidebarDirectory = sidebarKeepGlobalOnOpen && sidebarPinnedGlobal ? undefined : urlDirectory
  const keepSidebarGlobalOnSessionOpen = sidebarKeepGlobalOnOpen && sidebarDirectory === undefined

  const pinSidebarForSessionOpen = useCallback(() => {
    if (keepSidebarGlobalOnSessionOpen) setSidebarPinnedGlobal(true)
  }, [keepSidebarGlobalOnSessionOpen, setSidebarPinnedGlobal])

  // 初始化只读（StrictMode 下 initializer 会跑两次）。启动后清一次当前不生效的残留锁：
  // 开关关闭，或本次是从项目首页 URL 进来的（readSidebarPinnedGlobal 已判 false）
  const didSyncPinnedGlobalRef = useRef(false)
  useEffect(() => {
    if (didSyncPinnedGlobalRef.current) return
    didSyncPinnedGlobalRef.current = true
    if (!sidebarKeepGlobalOnOpen || !sidebarPinnedGlobal) {
      writeStoredSidebarPinnedGlobal(false)
    }
  }, [sidebarKeepGlobalOnOpen, sidebarPinnedGlobal])

  // 运行中关掉开关：立刻撤销锁定，重新开启时从「跟随当前目录」开始
  useEffect(() => {
    if (!sidebarKeepGlobalOnOpen && sidebarPinnedGlobal) setSidebarPinnedGlobal(false)
  }, [sidebarKeepGlobalOnOpen, sidebarPinnedGlobal, setSidebarPinnedGlobal])

  const [savedDirectories, setSavedDirectories] = useState<SavedDirectory[]>(readSavedDirectories)

  const [recentProjects, setRecentProjects] = useState<RecentProjects>(readRecentProjects)

  const [pathInfo, setPathInfo] = useState<ApiPath | null>(null)

  // 多服务器模式：路径信息跟随焦点服务器（焦点缺省 = 活动服务器）
  const multiServerConfig = useMultiServerStore()
  const pathServerId = multiServerConfig.enabled ? multiServerStore.getFocusedServerId() : undefined

  // 服务器 ID 切换时切换 per-server 目录；local runtime URL 变化时只刷新 path info。
  useEffect(() => {
    return serverStore.onServerChange((_, reason) => {
      if (reason === 'server-switch') {
        setSavedDirectories(readSavedDirectories())
        setRecentProjects(readRecentProjects())
        setUrlDirectory(undefined)
      }
      setPathInfo(null)
      getPath(multiServerStore.isEnabled() ? multiServerStore.getFocusedServerId() : undefined)
        .then(setPathInfo)
        .catch(handleError('get path info', 'api'))
    })
  }, [setUrlDirectory])

  // 加载路径信息（活动/焦点服务器变化时刷新）
  useEffect(() => {
    setPathInfo(null)
    getPath(pathServerId).then(setPathInfo).catch(handleError('get path info', 'api'))
  }, [pathServerId])

  // 保存 savedDirectories 到 per-server storage
  useEffect(() => {
    serverStorage.setJSON(STORAGE_KEY_SAVED, savedDirectories)
  }, [savedDirectories])

  // 保存 recentProjects 到 per-server storage
  useEffect(() => {
    serverStorage.setJSON(STORAGE_KEY_RECENT, recentProjects)
  }, [recentProjects])

  // 设置当前目录（更新 URL + 记录最近使用）；主动切目录会解除侧边栏全局锁定
  const setCurrentDirectory = useCallback(
    (directory: string | undefined) => {
      setSidebarPinnedGlobal(false)
      setUrlDirectory(directory)
      if (directory) {
        setRecentProjects(prev => ({ ...prev, [directory]: Date.now() }))
      }
    },
    [setUrlDirectory, setSidebarPinnedGlobal],
  )

  // 添加目录
  const addDirectory = useCallback(
    (path: string) => {
      let normalized = normalizeToForwardSlash(path)

      // normalizeToForwardSlash 会去掉尾斜杠，导致根路径 "/" → "" 和 "C:/" → "C:"
      // 需要修正：如果原始路径是根路径，恢复正确的值
      const trimmed = path.replace(/\\/g, '/').replace(/\/+$/, '/')
      if (!normalized && (trimmed === '/' || /^[a-zA-Z]:\/$/.test(trimmed))) {
        normalized = trimmed.slice(0, -1) || '/'
      }

      // 验证路径非空（只阻止空字符串和 "."）
      if (!normalized || normalized === '.') return

      // 使用 isSameDirectory 检查是否已存在（处理大小写和斜杠差异）
      if (savedDirectories.some(d => isSameDirectory(d.path, normalized))) {
        setCurrentDirectory(normalized)
        return
      }

      const newDir: SavedDirectory = {
        path: normalized,
        name: getDirectoryName(normalized) || normalized,
        addedAt: Date.now(),
      }

      setSavedDirectories(prev => [...prev, newDir])
      setCurrentDirectory(normalized)
    },
    [savedDirectories, setCurrentDirectory],
  )

  // 移除目录
  const removeDirectory = useCallback(
    (path: string) => {
      const normalized = normalizeToForwardSlash(path)
      setSavedDirectories(prev => prev.filter(d => !isSameDirectory(d.path, normalized)))
      if (isSameDirectory(urlDirectory, normalized)) {
        setCurrentDirectory(undefined)
      }
    },
    [urlDirectory, setCurrentDirectory],
  )

  const reorderDirectories = useCallback((draggedPath: string, targetPath: string) => {
    const normalizedDragged = normalizeToForwardSlash(draggedPath)
    const normalizedTarget = normalizeToForwardSlash(targetPath)

    if (!normalizedDragged || !normalizedTarget || isSameDirectory(normalizedDragged, normalizedTarget)) {
      return
    }

    setSavedDirectories(prev => {
      const next = [...prev]
      const draggedIndex = next.findIndex(directory => isSameDirectory(directory.path, normalizedDragged))
      const targetIndex = next.findIndex(directory => isSameDirectory(directory.path, normalizedTarget))

      if (draggedIndex === -1 || targetIndex === -1 || draggedIndex === targetIndex) {
        return prev
      }

      const [draggedDirectory] = next.splice(draggedIndex, 1)
      next.splice(targetIndex, 0, draggedDirectory)
      return next
    })
  }, [])

  // Tauri: 启动时获取 CLI 传入的目录 + 监听后续 open-directory 事件
  // 用 ref 持有最新的 addDirectory 避免 stale closure
  const addDirectoryRef = useRef(addDirectory)
  addDirectoryRef.current = addDirectory

  useEffect(() => {
    if (!isTauri()) return

    let unlisten: (() => void) | undefined

    // 拉取启动时的 CLI 目录（一次性）
    import('@tauri-apps/api/core').then(({ invoke }) => {
      invoke<string | null>('get_cli_directory')
        .then(dir => {
          if (dir) addDirectoryRef.current(dir)
        })
        .catch(() => {})
    })

    // 监听后续的 open-directory 事件（single-instance / macOS RunEvent::Opened）
    import('@tauri-apps/api/event').then(({ listen }) => {
      listen<string>('open-directory', event => {
        addDirectoryRef.current(event.payload)
      }).then(fn => {
        unlisten = fn
      })
    })

    return () => {
      unlisten?.()
    }
  }, [])

  // 设置侧边栏展开 - 委托给 layoutStore
  const setSidebarExpanded = useCallback((expanded: boolean) => {
    layoutStore.setSidebarExpanded(expanded)
  }, [])

  // 稳定化 Provider value，避免每次渲染创建新对象导致子组件不必要重渲染
  const value = useMemo<DirectoryContextValue>(
    () => ({
      currentDirectory: urlDirectory,
      setCurrentDirectory,
      sidebarDirectory,
      keepSidebarGlobalOnSessionOpen,
      pinSidebarForSessionOpen,
      setSidebarPinnedGlobal,
      savedDirectories,
      addDirectory,
      removeDirectory,
      reorderDirectories,
      pathInfo,
      sidebarExpanded,
      setSidebarExpanded,
      recentProjects,
    }),
    [
      urlDirectory,
      setCurrentDirectory,
      sidebarDirectory,
      keepSidebarGlobalOnSessionOpen,
      pinSidebarForSessionOpen,
      setSidebarPinnedGlobal,
      savedDirectories,
      addDirectory,
      removeDirectory,
      reorderDirectories,
      pathInfo,
      sidebarExpanded,
      setSidebarExpanded,
      recentProjects,
    ],
  )

  return <DirectoryContext.Provider value={value}>{children}</DirectoryContext.Provider>
}
