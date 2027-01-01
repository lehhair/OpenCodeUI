// ============================================
// MentionMenu Component
// 文件/文件夹/Agent 选择菜单
// ============================================

import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useImperativeHandle,
  forwardRef,
  useMemo,
} from 'react'
import { useTranslation } from 'react-i18next'
import { searchFiles, listDirectory, getReferences, getSkills, type ApiAgent, type ReferenceInfo } from '../../api/client'
import type { SkillInfo } from '@opencode/client/promise'
import { fileBaseName } from '../../utils/pathUtils'
import { fileErrorHandler } from '../../utils'
import { scrollItemIntoView } from '../../utils/scrollUtils'
import type { MentionType, MentionItem } from './types'
import { getFileName, toAbsolutePath, normalizePath } from './utils'

// ============================================
// Types
// ============================================

interface MentionMenuProps {
  isOpen: boolean
  query: string // 从 InputBox 传入的搜索词（@ 之后的文本）
  agents: ApiAgent[]
  rootPath?: string
  excludeValues?: Set<string> // 需要排除的项（已选择的）
  onSelect: (item: MentionItem) => void
  onNavigate?: (folderPath: string) => void // 点击文件夹时导航（移动端用）
  onClose: () => void
}

// 暴露给父组件的方法
export interface MentionMenuHandle {
  moveUp: () => void
  moveDown: () => void
  selectCurrent: () => void
  enterFolder: () => void
  goBack: () => void
  getSelectedItem: () => MentionItem | null
  setRestoreFolder: (name: string) => void
}

// ============================================
// MentionMenu Component
// ============================================

export const MentionMenu = forwardRef<MentionMenuHandle, MentionMenuProps>(function MentionMenu(
  { isOpen, query, agents, rootPath = '', excludeValues, onSelect, onNavigate, onClose },
  ref,
) {
  const { t } = useTranslation(['commands', 'common'])
  const [items, setItems] = useState<MentionItem[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [loading, setLoading] = useState(false)

  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const requestIdRef = useRef(0)
  // 记住返回上级时应该定位到哪个文件夹
  const restoreFolderRef = useRef<string | null>(null)
  // v2 引用目录（reference.list，官方 composer/model.ts:147）：打开菜单时拉一次
  const [references, setReferences] = useState<ReferenceInfo[]>([])
  // v2 技能目录（skill.list，官方 composer/model.ts:193-205 同款）：
  // 打开菜单时拉一次，根目录与搜索态都列出，label `@skill.id`
  const [skills, setSkills] = useState<SkillInfo[]>([])
  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    getReferences(rootPath || undefined)
      .then(list => {
        if (!cancelled) setReferences(list)
      })
      .catch(() => {
        // 引用目录是可选增强，失败不影响文件/agent 提及
      })
    getSkills(rootPath || undefined)
      .then(list => {
        if (!cancelled) setSkills(list)
      })
      .catch(() => {
        // 技能目录是可选增强，失败不影响其它提及
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, rootPath])
  const [dynamicMaxHeight, setDynamicMaxHeight] = useState<number | undefined>(undefined)
  const currentPath = useMemo(() => {
    const normalizedQuery = normalizePath(query)
    const lastSlashIndex = normalizedQuery.lastIndexOf('/')
    return lastSlashIndex >= 0 ? normalizedQuery.slice(0, lastSlashIndex) || '.' : '.'
  }, [query])

  // 动态计算菜单最大高度，防止在小屏幕上被 header 遮挡
  useLayoutEffect(() => {
    let frameId: number | null = null
    let resizeRaf = 0
    // 阴影元素缓存：菜单开期内 header/阴影不变，避免每次 resize 都 querySelector。
    // undefined=未查询, null=查询过但未找到, HTMLElement=已找到
    let shadowEl: HTMLElement | null | undefined = undefined

    const calculate = () => {
      const el = menuRef.current
      if (!el) {
        setDynamicMaxHeight(undefined)
        return
      }
      // 菜单的父容器（输入框）的位置
      const parent = el.offsetParent as HTMLElement | null
      if (!parent) {
        setDynamicMaxHeight(undefined)
        return
      }
      if (shadowEl === undefined) {
        shadowEl =
          parent.closest<HTMLElement>('[data-chat-pane-root]')?.querySelector<HTMLElement>('[data-chat-header-shadow]') ?? null
      }
      const parentRect = parent.getBoundingClientRect()
      // 阴影底边 = 菜单顶部不可越过的线（header + 渐变阴影）。
      // 直接测量阴影元素，不硬编码高度，兼容 --app-safe-top 与未来调整。
      const ceiling = shadowEl ? shadowEl.getBoundingClientRect().bottom : 0
      // 可用空间 = 父容器顶部 - 阴影底边 - marginBottom(8px)
      const available = parentRect.top - ceiling - 8
      if (available > 0 && available < 360) {
        setDynamicMaxHeight(available)
      } else {
        setDynamicMaxHeight(undefined)
      }
    }

    // rAF 合并同帧多次 resize（移动端键盘弹出/收起会高频触发）
    const onResize = () => {
      if (resizeRaf) return
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0
        calculate()
      })
    }

    if (isOpen) {
      frameId = requestAnimationFrame(calculate)
    } else {
      frameId = requestAnimationFrame(() => setDynamicMaxHeight(undefined))
    }

    // 监听 resize（键盘弹出/收起时触发）
    window.addEventListener('resize', onResize)
    // 也监听 visualViewport 的变化（移动端键盘弹出更可靠）
    window.visualViewport?.addEventListener('resize', onResize)
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
      if (resizeRaf) cancelAnimationFrame(resizeRaf)
      window.removeEventListener('resize', onResize)
      window.visualViewport?.removeEventListener('resize', onResize)
    }
  }, [isOpen])

  // 滚动选中项到可见区域
  useLayoutEffect(() => {
    if (!listRef.current) return
    const selectedEl = listRef.current.children[selectedIndex] as HTMLElement
    if (selectedEl) {
      scrollItemIntoView(listRef.current, selectedEl)
    }
  }, [selectedIndex])

  // 创建 MentionItem
  const createItem = useCallback(
    (type: MentionType, name: string, path: string, _description?: string): MentionItem => {
      const absolutePath = type !== 'agent' && rootPath ? toAbsolutePath(path, rootPath) : path

      return {
        type,
        value: absolutePath,
        displayName: name,
        relativePath: path,
      }
    },
    [rootPath],
  )

  // 加载目录内容
  const loadDirectory = useCallback(
    (path: string, filter: string = '') => {
      const requestId = ++requestIdRef.current
      setLoading(true)
      // 确保 path 不带尾斜杠
      const cleanPath = path.replace(/\/+$/, '') || '.'

      // 传入 rootPath 作为工作目录
      listDirectory(cleanPath, rootPath)
        .then(nodes => {
          if (requestId !== requestIdRef.current) return

          const folders: MentionItem[] = []
          const files: MentionItem[] = []
          const lowerFilter = filter.toLowerCase()

          nodes.forEach(n => {
            // v2 条目只有 { path, type }：展示名取 basename
            const name = fileBaseName(n.path)
            // 过滤
            if (lowerFilter && !name.toLowerCase().includes(lowerFilter)) {
              return
            }
            const fullPath = cleanPath === '.' ? name : `${cleanPath}/${name}`
            if (n.type === 'directory') {
              folders.push(createItem('folder', name, fullPath))
            } else {
              files.push(createItem('file', name, fullPath))
            }
          })

          // Agent 列表（只在根目录且无过滤时显示，或过滤匹配时显示）
          const agentItems: MentionItem[] =
            path === '.'
              ? (agentsRef.current ?? [])
                  .filter(a => !a.hidden && a.mode === 'subagent')
                  .filter(a => !lowerFilter || a.name.toLowerCase().includes(lowerFilter))
                  .map(a => createItem('agent', a.name, a.name, a.description))
              : []

          // 技能目录（官方 composer/model.ts:193-205 同款：只在根目录显示，
          // label `@skill.id`，排在 agent/reference 之前）
          const skillItems: MentionItem[] =
            path === '.'
              ? skills
                  .filter(s => !lowerFilter || s.id.toLowerCase().includes(lowerFilter) || s.name.toLowerCase().includes(lowerFilter))
                  .map(s => ({
                    type: 'skill' as const,
                    value: s.id,
                    displayName: s.name,
                    relativePath: s.description ?? s.id,
                  }))
              : []

          // 引用目录（只在根目录显示；官方 composer/model.ts:147 同款：
          // label `@name`，选中插入目录附件）
          const referenceItems: MentionItem[] =
            path === '.'
              ? references
                  .filter(r => !r.hidden)
                  .filter(r => !lowerFilter || r.name.toLowerCase().includes(lowerFilter))
                  .map(r => ({
                    type: 'reference' as const,
                    value: r.path,
                    displayName: r.name,
                    relativePath: r.description ?? r.path,
                  }))
              : []

          const allItems = [...skillItems, ...agentItems, ...referenceItems, ...folders, ...files].filter(
            item => !excludeValuesRef.current?.has(item.value),
          )

          setItems(allItems)

          // 如果有记住的文件夹名（从子目录返回时），定位到那个文件夹
          const restoreFolder = restoreFolderRef.current
          if (restoreFolder) {
            const idx = allItems.findIndex(item => item.type === 'folder' && item.displayName === restoreFolder)
            setSelectedIndex(idx >= 0 ? idx : 0)
            restoreFolderRef.current = null
          } else {
            setSelectedIndex(0)
          }
        })
        .catch(err => {
          if (requestId !== requestIdRef.current) return
          fileErrorHandler('list directory', err)
          setItems([])
        })
        .finally(() => {
          if (requestId === requestIdRef.current) {
            setLoading(false)
          }
        })
    },
    [createItem, rootPath, references, skills],
  )

  // 搜索逻辑 - 基于 query prop
  // 依赖里故意排除 agents/excludeValues：流式输出期间这些引用可能变化，
  // 但它们只影响过滤结果（在 setItems 时已处理），不应触发重新搜索和重置 selectedIndex。
  const agentsRef = useRef<ApiAgent[] | null>(null)
  const excludeValuesRef = useRef<Set<string> | undefined>(undefined)
  // 在 commit 后、任何搜索异步回调执行前同步最新引用，避免渲染期改 ref。
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/immutability -- latest-value ref sync; not mutating the prop
    agentsRef.current = agents
    // eslint-disable-next-line react-hooks/immutability -- latest-value ref sync; not mutating the prop
    excludeValuesRef.current = excludeValues
  })

  useEffect(() => {
    if (!isOpen) return

    const frameId = requestAnimationFrame(() => {
      // 反斜杠路径（Windows 直接粘贴/手输 `E:\dir\file`）先规范成 `/` 再解析
      const normalizedQuery = normalizePath(query)
      const lastSlashIndex = normalizedQuery.lastIndexOf('/')

      if (lastSlashIndex >= 0) {
        const dirPath = normalizedQuery.slice(0, lastSlashIndex) || '.'
        const filter = normalizedQuery.slice(lastSlashIndex + 1)
        loadDirectory(dirPath, filter)
        return
      }

      if (normalizedQuery === '') {
        loadDirectory('.', '')
        return
      }

      const requestId = ++requestIdRef.current
      setLoading(true)

      searchFiles(normalizedQuery, { limit: 20, directory: rootPath })
        .then(paths => {
          if (requestId !== requestIdRef.current) return

          const folders: MentionItem[] = []
          const fileItems: MentionItem[] = []

          paths.forEach(path => {
            const normalized = normalizePath(path)
            const name = getFileName(normalized)
            const isDir = !name.includes('.') || path.endsWith('/')

            if (isDir) {
              folders.push(createItem('folder', name, normalized))
            } else {
              fileItems.push(createItem('file', name, normalized))
            }
          })

          const lowerQuery = query.toLowerCase()
          const agentItems = (agentsRef.current ?? [])
            .filter(a => !a.hidden && a.mode === 'subagent')
            .filter(a => a.name.toLowerCase().includes(lowerQuery))
            .map(a => createItem('agent', a.name, a.name, a.description))

          // 搜索态同样带出匹配的技能（官方同款：按 id/name 过滤）
          const skillItems = skills
            .filter(s => s.id.toLowerCase().includes(lowerQuery) || s.name.toLowerCase().includes(lowerQuery))
            .map(s => ({
              type: 'skill' as const,
              value: s.id,
              displayName: s.name,
              relativePath: s.description ?? s.id,
            }))

          // 搜索态同样带出匹配的引用目录
          const referenceItems = references
            .filter(r => !r.hidden)
            .filter(r => r.name.toLowerCase().includes(lowerQuery))
            .map(r => ({
              type: 'reference' as const,
              value: r.path,
              displayName: r.name,
              relativePath: r.description ?? r.path,
            }))

          const allItems = [...skillItems, ...agentItems, ...referenceItems, ...folders, ...fileItems].filter(
            item => !excludeValuesRef.current?.has(item.value),
          )

          setItems(allItems)
          setSelectedIndex(0)
        })
        .catch(err => {
          if (requestId !== requestIdRef.current) return
          fileErrorHandler('file search', err)
          setItems([])
        })
        .finally(() => {
          if (requestId === requestIdRef.current) {
            setLoading(false)
          }
        })
    })

    return () => cancelAnimationFrame(frameId)
  }, [isOpen, query, loadDirectory, createItem, rootPath, references, skills])

  // 暴露方法给父组件
  useImperativeHandle(
    ref,
    () => ({
      moveUp: () => {
        setSelectedIndex(prev => (prev <= 0 ? items.length - 1 : prev - 1))
      },
      moveDown: () => {
        setSelectedIndex(prev => (prev >= items.length - 1 ? 0 : prev + 1))
      },
      selectCurrent: () => {
        const selectedItem = items[selectedIndex]
        if (selectedItem) {
          onSelect(selectedItem)
        }
      },
      enterFolder: () => {
        const selectedItem = items[selectedIndex]
        if (selectedItem?.type === 'folder') {
          // 返回文件夹路径，让父组件更新 query
          onSelect({ ...selectedItem, _enterFolder: true } as MentionItem & { _enterFolder: boolean })
        }
      },
      goBack: () => {
        if (currentPath !== '.' && onNavigate) {
          const parts = normalizePath(currentPath).split('/')
          parts.pop()
          const parent = parts.length === 0 ? '.' : parts.join('/')
          onNavigate(parent === '.' ? '' : `${parent}/`)
        }
      },
      getSelectedItem: () => items[selectedIndex] || null,
      setRestoreFolder: (name: string) => {
        restoreFolderRef.current = name
      },
    }),
    [items, selectedIndex, currentPath, onNavigate, onSelect],
  )

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    if (isOpen) {
      document.addEventListener('pointerdown', handleClickOutside)
      return () => document.removeEventListener('pointerdown', handleClickOutside)
    }
  }, [isOpen, onClose])

  if (!isOpen) return null

  return (
    <div
      ref={menuRef}
      data-dropdown-open
      className="absolute z-50 w-full md:max-w-[360px] flex flex-col glass border border-border-200/60 rounded-xl shadow-lg overflow-hidden"
      style={{
        bottom: '100%',
        left: 0,
        marginBottom: '8px',
        maxHeight: dynamicMaxHeight ? `${dynamicMaxHeight}px` : 'min(320px, calc(100dvh - 10rem))',
      }}
    >
      {/* Items List */}
      <div ref={listRef} className="flex-1 overflow-y-auto custom-scrollbar p-1.5">
        {loading && items.length === 0 && (
          <div className="px-2 py-4 text-center text-[length:var(--fs-base)] text-text-400">{t('common:loading')}</div>
        )}

        {!loading && items.length === 0 && (
          <div className="px-2 py-4 text-center text-[length:var(--fs-base)] text-text-400">
            {query ? t('common:noResults') : t('common:emptyFolder')}
          </div>
        )}

        {/* 返回上级 - 作为列表第一项 */}
        {currentPath !== '.' && (
          <button
            className="w-full px-2.5 py-2 md:py-1.5 flex items-center gap-2 text-left rounded-lg transition-colors text-text-300 hover:bg-bg-100/40 mb-0.5"
            onClick={() => {
              if (onNavigate) {
                const pathParts = normalizePath(currentPath).split('/')
                restoreFolderRef.current = pathParts[pathParts.length - 1] || null
                const parentParts = pathParts.slice(0, -1)
                const parentPath = parentParts.length > 0 ? parentParts.join('/') + '/' : ''
                onNavigate(parentPath)
              }
            }}
            title={t('mention.goBack')}
          >
            <span className="text-[length:var(--fs-base)]">←</span>
            <span className="text-[length:var(--fs-sm)] text-text-400 truncate">{normalizePath(currentPath)}</span>
          </button>
        )}

        {items.map((item, index) => (
          <button
            key={`${item.type}-${item.value}`}
            className={`w-full px-2.5 py-2 md:py-1.5 flex items-center justify-between text-left rounded-lg transition-colors ${
              index === selectedIndex ? 'bg-accent-main-100/10 text-text-100' : 'text-text-200 hover:bg-bg-100/40'
            }`}
            onClick={() => {
              // 文件夹：点击进入目录浏览，而不是选中
              if (item.type === 'folder' && onNavigate) {
                const basePath = (item.relativePath || item.displayName).replace(/\/+$/, '')
                onNavigate(basePath + '/')
              } else {
                onSelect(item)
              }
            }}
            onPointerEnter={() => setSelectedIndex(index)}
          >
            <div className="flex-1 min-w-0">
              <div className="text-[length:var(--fs-base)] truncate">
                <TypeBadge type={item.type} />
                <span className="ml-1.5">{item.displayName}</span>
              </div>
              {item.relativePath && item.type !== 'agent' && (
                <div className="text-[length:var(--fs-sm)] text-text-400 truncate ml-[calc(2ch+0.375rem)]">{item.relativePath}</div>
              )}
            </div>
            {item.type === 'folder' && <span className="text-text-400 text-[length:var(--fs-sm)] ml-2 flex-shrink-0">→</span>}
          </button>
        ))}
      </div>

      {/* Footer Hints - 只在桌面端显示 */}
      <div className="hidden md:flex px-3 py-1.5 text-[length:var(--fs-xs)] text-text-500/70 gap-3">
        <span>{t('common:upDownSelect')}</span>
        <span>{t('common:enterConfirmShort')}</span>
        <span>{t('common:escCancel')}</span>
      </div>
    </div>
  )
})

// ============================================
// TypeBadge - 类型小标签
// ============================================

function TypeBadge({ type }: { type: MentionType }) {
  const { t } = useTranslation(['commands'])
  const colors = {
    agent: 'text-accent-main-100',
    file: 'text-info-100',
    folder: 'text-success-100',
    reference: 'text-warning-100',
    skill: 'text-info-100',
  }

  const labels = {
    agent: t('mention.agent'),
    file: t('mention.file'),
    folder: t('mention.folder'),
    reference: t('mention.reference'),
    skill: t('mention.skill'),
  }

  return <span className={`text-[length:var(--fs-sm)] font-medium ${colors[type]}`}>{labels[type]}:</span>
}
