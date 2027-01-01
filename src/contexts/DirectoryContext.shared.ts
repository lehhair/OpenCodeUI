import { createContext } from 'react'
import type { ApiPath } from '../api'

export interface SavedDirectory {
  path: string
  name: string
  addedAt: number
}

export interface DirectoryContextValue {
  currentDirectory: string | undefined
  setCurrentDirectory: (directory: string | undefined) => void
  /**
   * 侧边栏列表使用的范围目录。
   * 与 currentDirectory 不同：打开会话时 currentDirectory 会跟随会话目录，
   * 而这里的全局锁定（见 setSidebarPinnedGlobal）可以让侧边栏继续停留在全局。
   * undefined 表示全局。
   */
  sidebarDirectory: string | undefined
  /** 当前是否处于「打开会话时保持全局」生效状态：开关开启，且侧栏此刻显示全局 */
  keepSidebarGlobalOnSessionOpen: boolean
  /** 打开会话前调用：需要保持全局时锁定侧栏范围，避免会话目录把侧栏带走 */
  pinSidebarForSessionOpen: () => void
  /** 锁定侧边栏为全局（打开会话时保持全局列表）；任何主动切换目录都会解除 */
  setSidebarPinnedGlobal: (pinned: boolean) => void
  savedDirectories: SavedDirectory[]
  addDirectory: (path: string) => void
  removeDirectory: (path: string) => void
  reorderDirectories: (draggedPath: string, targetPath: string) => void
  pathInfo: ApiPath | null
  sidebarExpanded: boolean
  setSidebarExpanded: (expanded: boolean) => void
  recentProjects: Record<string, number>
}

export const DirectoryContext = createContext<DirectoryContextValue | null>(null)
