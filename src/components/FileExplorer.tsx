// ============================================
// FileExplorer - 文件浏览器组件
// 包含文件树和文件预览两个区域，支持拖拽调整高度
// 性能优化：使用 CSS 变量 + requestAnimationFrame 处理 resize
// ============================================

import { memo, useCallback, useMemo, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useFileExplorer, type FileTreeNode } from '../hooks'
import { useVerticalSplitResize } from '../hooks/useVerticalSplitResize'
import { layoutStore, previewMatchesDirectory, type PreviewActiveEntry, type PreviewFile } from '../store/layoutStore'
import {
  ChevronRightIcon,
  ChevronDownIcon,
  RetryIcon,
  AlertCircleIcon,
  DownloadIcon,
  MaximizeIcon,
  SearchIcon,
  CloseIcon,
  PencilIcon,
  CheckIcon,
} from './Icons'
import { CodePreview } from './CodePreview'
import { setFileEditorDirty } from '../store/unsavedFileStore'
import { EditConfirmDialog } from './EditConfirmDialog'
import { hashBytes } from '../utils/textEncoding'
import { HtmlFilePreviewFrame } from './HtmlFilePreviewFrame'
import { PreviewTabsBar, type PreviewTabsBarItem } from './PreviewTabsBar'
import { MarkdownRenderer } from './MarkdownRenderer'
import { useFullscreenLayer } from '../contexts'
import { getMaterialIconUrl } from '../utils/materialIcons'
import { detectLanguage } from '../utils/languageUtils'
import {
  getPreviewCategory,
  isTextualMedia,
  buildBytesDataUrl,
  buildTextDataUrl,
  formatMimeType,
  type PreviewCategory,
} from '../utils/mimeUtils'
import { getMimeFromPath } from '../features/chat/input/inputUtils'
import { downloadFileContent } from '../utils/downloadUtils'
import { searchFiles } from '../api/file'
import type { FileContent } from '../api/types'
import { startInternalDrag } from '../lib/internalDragCore'
import { toAbsolutePath } from '../features/mention'
import { getDesktopPlatform, isTauri, isTauriMobile } from '../utils/tauri'
import type { TargetLineRange } from './codeMirrorReadonlyExtensions'

function canRevealInSystemExplorer(): boolean {
  return isTauri() && !isTauriMobile()
}

function getRevealInSystemExplorerLabel(t: (key: string) => string): string {
  switch (getDesktopPlatform()) {
    case 'windows':
      return t('fileExplorer.revealInExplorer')
    case 'macos':
      return t('fileExplorer.revealInFinder')
    default:
      return t('fileExplorer.revealInFileManager')
  }
}

async function revealPathInSystemExplorer(absolutePath: string) {
  const { revealItemInDir } = await import('@tauri-apps/plugin-opener')
  await revealItemInDir(absolutePath)
}

// 常量
const MIN_TREE_HEIGHT = 100
const MIN_PREVIEW_HEIGHT = 150

const MARKDOWN_MIME_TYPES = new Set(['text/markdown', 'text/x-markdown', 'text/md', 'application/markdown'])
const HTML_MIME_TYPES = new Set(['text/html', 'application/xhtml+xml'])

function isMarkdownPreview(language: string, mimeType?: string): boolean {
  if (language === 'markdown' || language === 'mdx') return true
  if (!mimeType) return false
  return MARKDOWN_MIME_TYPES.has(mimeType.split(';', 1)[0].toLowerCase())
}

function isHtmlPreview(language: string, mimeType?: string): boolean {
  if (language === 'html') return true
  if (!mimeType) return false
  return HTML_MIME_TYPES.has(mimeType.split(';', 1)[0].toLowerCase())
}

interface FileExplorerProps {
  panelTabId: string
  directory?: string
  /** 数据所属服务器（右侧面板跟随焦点 session 时传入；缺省用活动服务器） */
  serverId?: string
  previewFile: PreviewFile | null
  previewFiles: PreviewFile[]
  /** 最近激活的预览（旧→新），切回工作区时恢复用，不参与 tab 排序 */
  previewActive?: PreviewActiveEntry[]
  position?: 'bottom' | 'right'
  isPanelResizing?: boolean
  sessionId?: string | null
}

export const FileExplorer = memo(function FileExplorer({
  panelTabId,
  directory,
  serverId,
  previewFile,
  previewFiles,
  previewActive,
  position = 'right',
  isPanelResizing = false,
  sessionId,
}: FileExplorerProps) {
  const { t } = useTranslation(['components', 'common'])
  const containerRef = useRef<HTMLDivElement>(null)
  const treeRef = useRef<HTMLDivElement>(null)
  const fileContextMenuRef = useRef<HTMLDivElement>(null)
  const searchRequestIdRef = useRef(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [fileResults, setFileResults] = useState<string[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [fileContextMenu, setFileContextMenu] = useState<{ x: number; y: number; absolutePath: string } | null>(null)
  const canRevealFiles = canRevealInSystemExplorer()
  const revealInSystemExplorerLabel = useMemo(() => getRevealInSystemExplorerLabel(t), [t])
  const [searchError, setSearchError] = useState<string | null>(null)
  const {
    splitHeight: treeHeight,
    isResizing,
    resetSplitHeight,
    handleResizeStart,
    handleTouchResizeStart,
  } = useVerticalSplitResize({
    containerRef,
    primaryRef: treeRef,
    cssVariableName: '--tree-height',
    minPrimaryHeight: MIN_TREE_HEIGHT,
    minSecondaryHeight: MIN_PREVIEW_HEIGHT,
  })

  // 综合 resize 状态 - 外部面板 resize 或内部 resize
  const isAnyResizing = isPanelResizing || isResizing

  const {
    tree,
    isLoading,
    error,
    expandedPaths,
    toggleExpand,
    previewContent,
    previewLoading,
    previewError,
    loadPreview,
    savePreview,
    externalChange,
    clearExternalChange,
    clearPreview,
    effectiveDirectory,
    fileStatus,
    refresh,
  } = useFileExplorer({ directory, autoLoad: true, sessionId: sessionId || undefined, serverId, consumerId: `file-explorer-${panelTabId}` })

  // 预览状态按工作区作用域（官方 session tab 作用域的等价物）：
  // 面板 tab 里的 previewFiles 是全局列表，这里只取属于当前工作区的部分；
  // 切工作区后另一个工作区的预览不再串过来，切回时恢复该工作区最近打开的预览。
  const scopedPreviewFiles = useMemo(
    () => previewFiles.filter(file => previewMatchesDirectory(file, effectiveDirectory)),
    [previewFiles, effectiveDirectory],
  )
  const scopedPreviewFile = useMemo(() => {
    if (previewFile && previewMatchesDirectory(previewFile, effectiveDirectory)) return previewFile
    // 切回工作区：恢复该工作区最近激活的预览。用独立的「最近激活」记录，
    // 而不是列表末尾——tab 顺序必须保持稳定，点标签不能让位置跳
    for (let index = (previewActive?.length ?? 0) - 1; index >= 0; index -= 1) {
      const entry = previewActive![index]
      if (!previewMatchesDirectory(entry, effectiveDirectory)) continue
      const match = scopedPreviewFiles.find(file => file.path === entry.path)
      if (match) return match
    }
    return scopedPreviewFiles[scopedPreviewFiles.length - 1] ?? null
  }, [previewFile, previewActive, scopedPreviewFiles, effectiveDirectory])

  // 当 previewFile 改变时加载预览
  useEffect(() => {
    if (scopedPreviewFile) {
      loadPreview(scopedPreviewFile.path)
    } else {
      clearPreview()
    }
  }, [scopedPreviewFile, loadPreview, clearPreview])

  const handleRefresh = useCallback(async () => {
    await refresh()
    if (scopedPreviewFile) {
      await loadPreview(scopedPreviewFile.path)
    }
  }, [loadPreview, scopedPreviewFile, refresh])

  // 处理文件点击
  const handleFileClick = useCallback(
    (node: FileTreeNode) => {
      if (node.type === 'directory') {
        toggleExpand(node.path)
      } else {
        layoutStore.openFilePreview(
          { path: node.path, name: node.name, directory: effectiveDirectory },
          position,
        )
      }
    },
    [toggleExpand, position, effectiveDirectory],
  )

  const resolveAbsolutePath = useCallback(
    (path: string, absolute?: string) => {
      if (absolute) return absolute
      if (!directory) return null
      return toAbsolutePath(path, directory)
    },
    [directory],
  )

  const handleFileContextMenu = useCallback(
    (event: React.MouseEvent, path: string, absolute?: string) => {
      if (!canRevealFiles) return
      const absolutePath = resolveAbsolutePath(path, absolute)
      if (!absolutePath) return
      event.preventDefault()
      event.stopPropagation()
      setFileContextMenu({ x: event.clientX, y: event.clientY, absolutePath })
    },
    [canRevealFiles, resolveAbsolutePath],
  )

  const handleRevealInSystemExplorer = useCallback(() => {
    if (!fileContextMenu) return
    const absolutePath = fileContextMenu.absolutePath
    setFileContextMenu(null)
    void revealPathInSystemExplorer(absolutePath).catch(() => {})
  }, [fileContextMenu])

  useEffect(() => {
    if (!fileContextMenu) return

    const handleClickOutside = (event: MouseEvent) => {
      if (fileContextMenuRef.current && !fileContextMenuRef.current.contains(event.target as Node)) {
        setFileContextMenu(null)
      }
    }
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFileContextMenu(null)
    }

    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [fileContextMenu])

  // 关闭预览
  const handleClosePreview = useCallback(() => {
    layoutStore.closeAllFilePreviews(panelTabId)
    resetSplitHeight()
  }, [panelTabId, resetSplitHeight])

  // 激活/关闭/重排预览 tab：path 在当前工作区的可见列表里唯一，
  // 从可见列表取回目录身份再交给 store（跨工作区同路径不撞）
  const handleActivatePreview = useCallback(
    (path: string) => {
      const file = scopedPreviewFiles.find(item => item.path === path)
      layoutStore.activateFilePreview(panelTabId, path, file?.directory)
    },
    [panelTabId, scopedPreviewFiles],
  )

  const handleClosePreviewTab = useCallback(
    (path: string) => {
      const file = scopedPreviewFiles.find(item => item.path === path)
      layoutStore.closeFilePreview(panelTabId, path, file?.directory)
    },
    [panelTabId, scopedPreviewFiles],
  )

  const handleReorderPreviewTabs = useCallback(
    (draggedPath: string, targetPath: string) => {
      const directory = scopedPreviewFiles.find(item => item.path === draggedPath)?.directory
      layoutStore.reorderFilePreviews(panelTabId, draggedPath, targetPath, directory)
    },
    [panelTabId, scopedPreviewFiles],
  )

  // 是否显示预览
  const showPreview = Boolean(scopedPreviewFile) || previewLoading || Boolean(previewError)
  const trimmedSearchQuery = searchQuery.trim()
  const isSearching = trimmedSearchQuery.length > 0

  useEffect(() => {
    if (!directory || !trimmedSearchQuery) {
      searchRequestIdRef.current += 1
      return
    }

    const requestId = ++searchRequestIdRef.current
    const timer = window.setTimeout(() => {
      setSearchLoading(true)
      setFileResults([])
      setSearchError(null)

      // v2 的文件检索只有 `file.find`（按路径/名称），没有全文内容检索
      searchFiles(trimmedSearchQuery, { directory, limit: 50, serverId })
        .then(paths => {
          if (requestId !== searchRequestIdRef.current) return
          setFileResults(paths)
        })
        .catch(err => {
          if (requestId !== searchRequestIdRef.current) return
          setFileResults([])
          setSearchError(err instanceof Error ? err.message : t('fileExplorer.textSearchFailed'))
        })
        .finally(() => {
          if (requestId === searchRequestIdRef.current) setSearchLoading(false)
        })
    }, 250)

    return () => {
      window.clearTimeout(timer)
    }
  }, [directory, trimmedSearchQuery, serverId, t])

  const handleFileResultClick = useCallback(
    (path: string) => {
      const name = path.split(/[/\\]/).pop() || path
      layoutStore.openFilePreview({ path, name, directory: effectiveDirectory }, position)
    },
    [position, effectiveDirectory],
  )

  const handleSearchQueryChange = useCallback((value: string) => {
    setSearchQuery(value)
    if (!value.trim()) {
      setFileResults([])
      setSearchLoading(false)
      setSearchError(null)
    }
  }, [])

  // 没有选择目录
  if (!directory) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-text-400 text-[length:var(--fs-base)] gap-2 p-4">
        <img
          src={getMaterialIconUrl('folder', 'directory', false)}
          alt=""
          width={32}
          height={32}
          className="opacity-30"
          onError={e => {
            e.currentTarget.style.visibility = 'hidden'
          }}
        />
        <span className="text-center">{t('fileExplorer.selectProject')}</span>
      </div>
    )
  }

  return (
    <div ref={containerRef} className="flex flex-col h-full">
      {/* File Tree - 使用 CSS 变量控制高度 */}
      <div
        ref={treeRef}
        className="overflow-hidden flex flex-col shrink-0"
        style={
          {
            '--tree-height': treeHeight !== null ? `${treeHeight}px` : '40%',
            height: showPreview ? 'var(--tree-height)' : '100%',
            minHeight: showPreview ? MIN_TREE_HEIGHT : undefined,
          } as React.CSSProperties
        }
      >
        {/* Tree Header */}
        <div className="relative flex h-10 items-center gap-1.5 px-2 shrink-0">
          <span className="inline-flex h-6 items-center text-[length:var(--fs-xs)] font-medium text-text-100 shrink-0">
            {t('fileExplorer.explorer')}
          </span>
          <div className="relative group min-w-0 flex-1">
            <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-400 w-3.5 h-3.5 group-focus-within:text-accent-main-100 transition-colors" />
            <input
              type="text"
              name="file-explorer-text-search"
              value={searchQuery}
              onChange={e => handleSearchQueryChange(e.target.value)}
              placeholder={t('fileExplorer.searchFiles')}
              aria-label={t('fileExplorer.searchFiles')}
              autoComplete="off"
              className="w-full bg-bg-200/40 hover:bg-bg-200/60 focus:bg-bg-000 border border-transparent focus:border-border-200 rounded-lg py-1 pl-[30px] pr-7 text-[length:var(--fs-xs)] text-text-100 placeholder:text-text-400/70 focus-visible:ring-1 focus-visible:ring-border-200 focus-visible:ring-inset transition-all"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => handleSearchQueryChange('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center text-text-400 hover:text-text-100 rounded transition-colors"
                aria-label={t('fileExplorer.clearSearch')}
                title={t('fileExplorer.clearSearch')}
              >
                <CloseIcon size={12} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isLoading}
            aria-label={t('common:refresh')}
            className="inline-flex h-6 w-6 items-center justify-center text-text-400 hover:text-text-100 hover:bg-bg-200/50 rounded-md transition-colors disabled:opacity-50 shrink-0"
            title={t('common:refresh')}
          >
            <RetryIcon size={12} className={isLoading ? 'animate-spin' : ''} />
          </button>
          <div className="pointer-events-none absolute inset-x-3 bottom-0 h-px bg-border-200/30" />
        </div>

        {/* Tree Content */}
        <div className="flex-1 overflow-auto panel-scrollbar-y">
          {isSearching ? (
            <FileSearchResults
              fileResults={fileResults}
              isLoading={searchLoading}
              error={searchError}
              onSelectFile={handleFileResultClick}
              onContextMenuFile={canRevealFiles ? handleFileContextMenu : undefined}
              directory={directory}
            />
          ) : isLoading && tree.length === 0 ? (
            <div className="flex items-center justify-center h-20 text-text-400 text-[length:var(--fs-sm)]">
              {t('common:loading')}
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-20 text-danger-100 text-[length:var(--fs-sm)] gap-1 px-4">
              <AlertCircleIcon size={16} />
              <span className="text-center">{error}</span>
            </div>
          ) : tree.length === 0 ? (
            <div className="flex items-center justify-center h-20 text-text-400 text-[length:var(--fs-sm)]">
              {t('fileExplorer.noFilesFound')}
            </div>
          ) : (
            <div className="py-1">
              {tree.map(node => (
                <FileTreeItem
                  key={node.path}
                  node={node}
                  depth={0}
                  expandedPaths={expandedPaths}
                  fileStatus={fileStatus}
                  onClick={handleFileClick}
                  onContextMenu={canRevealFiles ? handleFileContextMenu : undefined}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {fileContextMenu &&
        createPortal(
          <div
            ref={fileContextMenuRef}
            className="fixed z-[9999] bg-bg-100 border border-border-200 rounded-lg shadow-lg p-1 min-w-[160px]"
            style={{ left: fileContextMenu.x, top: fileContextMenu.y }}
          >
            <button
              type="button"
              onClick={handleRevealInSystemExplorer}
              className="w-full px-2.5 py-1.5 text-left text-[length:var(--fs-sm)] text-text-200 hover:bg-bg-200/60 hover:text-text-100 rounded-md transition-colors"
            >
              {revealInSystemExplorerLabel}
            </button>
          </div>,
          document.body,
        )}

      {/* Resize Handle - 与标签栏同色 */}
      {showPreview && (
        <div
          data-preview-resizer
          className={`
            h-1.5 cursor-row-resize shrink-0 relative
            hover:bg-accent-main-100/50 active:bg-accent-main-100 transition-colors
            ${isResizing ? 'bg-accent-main-100' : 'bg-bg-200/60'}
          `}
          onMouseDown={handleResizeStart}
          onTouchStart={handleTouchResizeStart}
        />
      )}

      {/* Preview Area */}
      {showPreview && (
        <div className="flex-1 flex flex-col min-h-0" style={{ minHeight: MIN_PREVIEW_HEIGHT }}>
          <FilePreview
            previewFiles={scopedPreviewFiles}
            path={scopedPreviewFile?.path ?? null}
            targetLine={scopedPreviewFile?.targetLine}
            targetKey={scopedPreviewFile?.targetKey}
            targetRanges={scopedPreviewFile?.targetRanges}
            content={previewContent}
            onSave={savePreview}
            externalChange={externalChange}
            onClearExternalChange={clearExternalChange}
            onReload={async reloadPath => {
              await loadPreview(reloadPath, true)
            }}
            isLoading={previewLoading}
            error={previewError}
            onClose={handleClosePreview}
            onActivatePreview={handleActivatePreview}
            onClosePreview={handleClosePreviewTab}
            onReorderPreview={handleReorderPreviewTabs}
            isResizing={isAnyResizing}
            directory={directory}
          />
        </div>
      )}
    </div>
  )
})

interface FileSearchResultsProps {
  fileResults: string[]
  isLoading: boolean
  error: string | null
  onSelectFile: (path: string) => void
  onContextMenuFile?: (event: React.MouseEvent, path: string, absolute?: string) => void
  directory?: string
}

/**
 * 搜索结果列表。
 *
 * v1 的结果分「文件名匹配」与「内容匹配」两段，其中内容匹配来自
 * `find.text`。v2 删除了全文检索端点（`find.symbols` / `find.text` 均不存在），
 * 现存入口只有 `file.find`（按路径/名称查找），因此这里只保留文件名匹配一段。
 */
const FileSearchResults = memo(function FileSearchResults({
  fileResults,
  isLoading,
  error,
  onSelectFile,
  onContextMenuFile,
  directory,
}: FileSearchResultsProps) {
  const { t } = useTranslation(['components', 'common'])

  const hasFiles = fileResults.length > 0

  // 拖拽到输入框实现 @mention，与文件树项行为一致
  const handlePointerDragStart = useCallback(
    (e: PointerEvent<HTMLButtonElement>, path: string) => {
      if (!directory) return
      const name = path.split(/[/\\]/).pop() || path
      startInternalDrag(e, {
        kind: 'file-mention',
        file: {
          type: 'file',
          path,
          absolute: toAbsolutePath(path, directory),
          name,
        },
      })
    },
    [directory],
  )

  if (isLoading && !hasFiles) {
    return <div className="flex items-center justify-center h-20 text-text-400 text-[length:var(--fs-sm)]">{t('common:loading')}</div>
  }

  if (error && !hasFiles) {
    return (
      <div className="flex flex-col items-center justify-center h-20 text-danger-100 text-[length:var(--fs-sm)] gap-1 px-4">
        <AlertCircleIcon size={16} />
        <span className="text-center">{error}</span>
      </div>
    )
  }

  if (!hasFiles) {
    return (
      <div className="flex items-center justify-center h-20 text-text-400 text-[length:var(--fs-sm)]">
        {t('fileExplorer.noTextMatches')}
      </div>
    )
  }

  return (
    <div className="py-1">
      <div className="px-2 py-1 text-[length:var(--fs-xxs)] font-medium text-text-500 uppercase tracking-wide">
        {t('fileExplorer.fileMatches')}
      </div>
      {fileResults.map(path => {
        const name = path.split(/[/\\]/).pop() || path
        return (
          <button
            key={`file:${path}`}
            type="button"
            onPointerDown={e => handlePointerDragStart(e, path)}
            onClick={() => onSelectFile(path)}
            onContextMenu={event => onContextMenuFile?.(event, path)}
            title={path}
            className="w-full px-3 py-0.5 text-left hover:bg-bg-200/50 transition-colors"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <img
                src={getMaterialIconUrl(path, 'file', false)}
                alt=""
                width={16}
                height={16}
                draggable={false}
                className="shrink-0"
                loading="lazy"
                decoding="async"
                onError={e => {
                  e.currentTarget.style.visibility = 'hidden'
                }}
              />
              <span className="truncate text-[length:var(--fs-sm)] text-text-200">{name}</span>
              <span className="ml-auto max-w-[50%] truncate pl-2 text-[length:var(--fs-xxs)] text-text-400">{path}</span>
            </div>
          </button>
        )
      })}
    </div>
  )
})

// ============================================
// File Tree Item
// ============================================

interface FileTreeItemProps {
  node: FileTreeNode
  depth: number
  expandedPaths: Set<string>
  fileStatus: Map<string, { status: string }>
  onClick: (node: FileTreeNode) => void
  onContextMenu?: (event: React.MouseEvent, path: string, absolute?: string) => void
}

const FileTreeItem = memo(function FileTreeItem({
  node,
  depth,
  expandedPaths,
  fileStatus,
  onClick,
  onContextMenu,
}: FileTreeItemProps) {
  const isExpanded = expandedPaths.has(node.path)
  const isDirectory = node.type === 'directory'
  // node.path 可能用反斜杠（Windows），statusMap key 统一用正斜杠
  const status = fileStatus.get(node.path) || fileStatus.get(node.path.replace(/\\/g, '/'))

  // 状态颜色
  const statusColor = useMemo(() => {
    if (!status) return null
    switch (status.status) {
      case 'added':
        return 'text-success-100'
      case 'modified':
        return 'text-warning-100'
      case 'deleted':
        return 'text-danger-100'
      default:
        return null
    }
  }, [status])

  // 拖拽到输入框实现 @mention。使用 pointer 拖拽，避免 Tauri 原生文件 drop 接管 HTML5 DnD。
  const handlePointerDragStart = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      const fileData = {
        type: (isDirectory ? 'folder' : 'file') as 'file' | 'folder',
        path: node.path, // 相对路径
        absolute: node.absolute, // 绝对路径
        name: node.name,
      }
      startInternalDrag(e, { kind: 'file-mention', file: fileData })
    },
    [node.path, node.absolute, node.name, isDirectory],
  )

  return (
    <div>
      <button
        type="button"
        onPointerDown={handlePointerDragStart}
        onClick={() => onClick(node)}
        onContextMenu={event => onContextMenu?.(event, node.path, node.absolute)}
        className={`
          w-full flex items-center gap-1 px-2 py-0.5 text-left cursor-default
          select-none hover:bg-bg-200/50 transition-colors text-[length:var(--fs-sm)]
          text-text-300
        `}
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
      >
        {/* Expand/Collapse Icon */}
        {isDirectory ? (
          <span className="w-4 h-4 flex items-center justify-center text-text-400 shrink-0">
            {isExpanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
          </span>
        ) : (
          <span className="w-4 shrink-0" />
        )}

        {/* File/Folder Icon - Material Icon Theme */}
        <img
          src={getMaterialIconUrl(node.path, isDirectory ? 'directory' : 'file', isExpanded)}
          alt=""
          width={16}
          height={16}
          draggable={false}
          className="shrink-0"
          loading="lazy"
          decoding="async"
          onError={e => {
            e.currentTarget.style.visibility = 'hidden'
          }}
        />

        {/* Name */}
        <span className={`truncate flex-1 ${statusColor || ''}`}>{node.name}</span>

        {/* Loading Indicator */}
        {node.isLoading && (
          <span className="w-3 h-3 border border-text-400 border-t-transparent rounded-full animate-spin shrink-0" />
        )}
      </button>

      {/* Children */}
      {isDirectory && isExpanded && node.children && (
        <div>
          {node.children.map(child => (
            <FileTreeItem
              key={child.path}
              node={child}
              depth={depth + 1}
              expandedPaths={expandedPaths}
              fileStatus={fileStatus}
              onClick={onClick}
              onContextMenu={onContextMenu}
            />
          ))}
        </div>
      )}
    </div>
  )
})

// ============================================
// File Preview
// ============================================

interface FilePreviewProps {
  previewFiles: PreviewFile[]
  path: string | null
  targetLine?: number
  targetKey?: string
  targetRanges?: readonly TargetLineRange[]
  content: FileContent | null
  isLoading: boolean
  error: string | null
  onClose: () => void
  onActivatePreview: (path: string) => void
  onClosePreview: (path: string) => void
  onReorderPreview: (draggedPath: string, targetPath: string) => void
  /** 保存（需求三：基线比对 + 保真写回）；未提供则不可编辑保存 */
  onSave?: (path: string, text: string, baselineHash?: string, force?: boolean, unifyEol?: boolean) => Promise<unknown>
  /** 冲突时"重新载入"：绕过缓存从磁盘重读 */
  onReload?: (path: string) => Promise<void> | void
  /** 正在预览的文件被外部改动过（agent / 别的编辑器） */
  externalChange?: { path: string } | null
  onClearExternalChange?: () => void
  isResizing?: boolean
  directory?: string
}

function FilePreview({
  previewFiles,
  path,
  targetLine,
  targetKey,
  targetRanges,
  content,
  isLoading,
  error,
  onClose,
  onActivatePreview,
  onClosePreview,
  onReorderPreview,
  onSave,
  onReload,
  externalChange,
  onClearExternalChange,
  isResizing = false,
  directory,
}: FilePreviewProps) {
  const { t } = useTranslation(['components', 'common'])
  const scrollRef = useRef<HTMLDivElement>(null)

  // ============================================
  // 编辑模式（需求三，交互对齐 PiUI）
  //
  // 显式进入编辑态：铅笔 → ✓ 保存 / ✕ 取消。dirty = 草稿与磁盘内容不同；
  // 保存失败在内容区顶部给横幅，冲突（STALE_REVISION）额外给"重新载入 / 覆盖"。
  // ============================================
  const [isEditing, setIsEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveConflict, setSaveConflict] = useState(false)

  /** 上次保存因混合行尾被拒（显示"按多数行尾统一"兜底按钮） */
  const [mixEolFallback, setMixEolFallback] = useState(false)
  /** 进入编辑时的基线指纹：保存前用它判断磁盘是否被别人改过 */
  const [baselineHash, setBaselineHash] = useState<string | undefined>()

  const originalText = content && !content.isBinary ? content.content : ''

  const beginEditing = useCallback(() => {
    if (!content || content.isBinary) return
    setDraft(content.content)
    setSaveError(null)
    setSaveConflict(false)
    setBaselineHash(content.bytes ? hashBytes(content.bytes) : undefined)
    setIsEditing(true)
  }, [content])

  const cancelEditing = useCallback(() => {
    setIsEditing(false)
    setDraft('')
    setSaveError(null)
    setSaveConflict(false)
  }, [])

  const saveEditing = useCallback(
    async (force = false, unifyEol = false) => {
      if (!path || isSaving || !onSave) return
      setIsSaving(true)
      setSaveError(null)
      try {
        await onSave(path, draft, baselineHash, force, unifyEol)
        setIsEditing(false)
        setSaveConflict(false)
        setMixEolFallback(false)
      } catch (failure) {
        setSaveError(failure instanceof Error ? failure.message : t('fileExplorer.saveFailed'))
        setMixEolFallback(Boolean(failure && typeof failure === 'object' && 'code' in failure && failure.code === 'MIXED_EOL'))
        setSaveConflict(
          Boolean(failure && typeof failure === 'object' && 'code' in failure && failure.code === 'STALE_REVISION'),
        )
      } finally {
        setIsSaving(false)
      }
    },
    [baselineHash, draft, isSaving, onSave, path, t],
  )

  const isDirty = isEditing && draft !== originalText

  /**
   * 二次确认：写盘前、丢改动前都先让人看一眼 diff（防误触）。
   * run 是"确认后才执行"的动作，所以切 tab / 关 tab 也能挂进来。
   */
  const [confirmState, setConfirmState] = useState<{ mode: 'save' | 'discard'; conflict?: boolean; run: () => void } | null>(
    null,
  )
  const requestSave = useCallback(
    (force: boolean) => {
      if (!isDirty && !force) return
      setConfirmState({ mode: 'save', conflict: force || saveConflict, run: () => void saveEditing(force) })
    },
    [isDirty, saveConflict, saveEditing],
  )
  const requestDiscard = useCallback(
    (run: () => void) => {
      if (!isDirty) {
        run()
        return
      }
      setConfirmState({ mode: 'discard', run })
    },
    [isDirty],
  )

  /** 外部改动的一次性轻提示（几秒后自己消失，不打断输入） */
  const [externalNotice, setExternalNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!externalChange || externalChange.path !== path) return
    if (isDirty) {
      // 我在改、磁盘也变了：不覆盖草稿，标成冲突，保存时基线比对会再确认一次
      setSaveConflict(true)
      setSaveError(t('fileExplorer.saveConflict'))
    } else {
      setExternalNotice(t('fileExplorer.externalUpdated'))
    }
    onClearExternalChange?.()
  }, [externalChange, isDirty, onClearExternalChange, path, t])

  useEffect(() => {
    if (!externalNotice) return
    const timer = window.setTimeout(() => setExternalNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [externalNotice])

  // 应用级脏标记（关窗/离开前拦一道）
  useEffect(() => {
    if (!path) return
    // editorId 带目录：不同工作区可能有同名文件，只按相对路径会串号
    const editorId = `${directory ?? ""}::${path}`
    setFileEditorDirty(editorId, isDirty)
    return () => setFileEditorDirty(editorId, false)
  }, [directory, isDirty, path])

  useEffect(() => {
    if (!isDirty) return
    const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [isDirty])

  // Ctrl/Cmd+S 保存（编辑器自身不绑，避免和输入框抢）
  useEffect(() => {
    if (!isEditing) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        requestSave(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isEditing, requestSave])

  // 获取文件名
  const fileName = path?.split(/[/\\]/).pop() || 'Untitled'
  const language = path ? detectLanguage(path) : 'text'

  // 下载当前文件
  const handleDownload = useCallback(() => {
    if (content) {
      downloadFileContent(content, fileName)
    }
  }, [content, fileName])

  const previewTabItems = useMemo<PreviewTabsBarItem[]>(
    () =>
      previewFiles.map(file => ({
        id: file.path,
        title: file.path,
        closeTitle: `${t('common:close')} ${file.name}`,
        iconPath: file.path,
        label: (
          <span className="flex items-center gap-1 whitespace-nowrap text-[length:var(--fs-xs)] font-mono">
            {file.path === path && isDirty && (
              <span className="text-accent-main-100" title={t("fileExplorer.discardUnsaved")} aria-label="dirty">
                ●
              </span>
            )}
            {file.path === path && saveConflict && <span className="text-danger-100" aria-label="conflict">⚠</span>}
            {file.name}
          </span>
        ),
      })),
    [isDirty, path, previewFiles, saveConflict, t],
  )

  // 处理内容类型分发
  const displayContent = useMemo(() => {
    if (!content) return null

    // v2 的 file.read 只返回原始字节：没有 mimeType，也没有 base64 encoding。
    // MIME 由路径推断，二进制与否用解码结果判断。
    const mimeType = getMimeFromPath(content.path)
    const isBinary = content.isBinary
    const category = getPreviewCategory(mimeType)

    if (isHtmlPreview(language, mimeType)) {
      return {
        type: 'html' as const,
        text: content.content,
      }
    }

    if (isMarkdownPreview(language, mimeType)) {
      return {
        type: 'markdown' as const,
        text: content.content,
      }
    }

    // 文本型可渲染媒体（如 SVG）— 同时提供渲染和源码
    if (isTextualMedia(mimeType)) {
      return {
        type: 'textMedia' as const,
        text: content.content,
        dataUrl: buildTextDataUrl(mimeType, content.content),
        category: category!,
        mimeType,
      }
    }

    // 二进制 + 可预览的媒体类型：从原始字节构造 data URL
    if (isBinary && category) {
      return {
        type: 'media' as const,
        category,
        dataUrl: buildBytesDataUrl(mimeType, content.bytes),
        mimeType,
      }
    }

    // 二进制 + 不可预览
    if (isBinary) {
      return {
        type: 'binary' as const,
        mimeType: mimeType || 'application/octet-stream',
      }
    }

    // diff 渲染交给 Changes 面板，Files 预览只显示文件内容
    // if (content.patch && content.patch.hunks.length > 0) {
    //   return {
    //     type: 'diff' as const,
    //     hunks: content.patch.hunks,
    //   }
    // }

    // 显示文件内容
    return {
      type: 'text' as const,
      text: content.content,
    }
  }, [content, language])

  // 全屏内容
  const fullscreenContent = useMemo((): ReactNode => {
    if (!displayContent) return null
    switch (displayContent.type) {
      case 'media':
        return (
          <MediaPreview
            category={displayContent.category}
            dataUrl={displayContent.dataUrl}
            mimeType={displayContent.mimeType}
            fileName={fileName}
          />
        )
      case 'binary':
        return <BinaryPlaceholder mimeType={displayContent.mimeType} fileName={fileName} onDownload={handleDownload} />
      case 'textMedia':
        return (
          <TextMediaPreview
            key={targetKey ?? path ?? fileName}
            dataUrl={displayContent.dataUrl}
            text={displayContent.text}
            language={language || 'xml'}
            fileName={fileName}
            isResizing={false}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        )
      case 'markdown':
        return (
          <MarkdownFilePreview
            key={targetKey ?? path ?? fileName}
            text={displayContent.text}
            isResizing={false}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        )
      case 'html':
        return (
          <HtmlFilePreview
            key={targetKey ?? path ?? fileName}
            text={displayContent.text}
            fileName={fileName}
            filePath={path ?? fileName}
            directory={directory}
            isResizing={false}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        )
      case 'text':
        return (
          <CodePreview
            code={displayContent.text}
            language={language || 'text'}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        )
      default:
        return null
    }
  }, [directory, displayContent, fileName, handleDownload, language, path, targetKey, targetLine, targetRanges])

  const fullscreenHeaderRight = useMemo(
    () =>
      content ? (
        <button
          onClick={handleDownload}
          className="p-1.5 text-text-400 hover:text-text-100 hover:bg-bg-200/60 rounded-lg transition-colors"
          title={`${t('common:save')} ${fileName}`}
        >
          <DownloadIcon size={14} />
        </button>
      ) : null,
    [content, fileName, handleDownload, t],
  )

  const fullscreenLayer = useMemo(
    () =>
      fullscreenContent
        ? {
            id: `file-preview:${path || fileName}`,
            title: fileName,
            headerRight: fullscreenHeaderRight,
            content: fullscreenContent,
            deferContent: displayContent?.type === 'html',
          }
        : null,
    [displayContent?.type, fileName, fullscreenContent, fullscreenHeaderRight, path],
  )
  const { isOpen: isFullscreenOpen, open: openFullscreen } = useFullscreenLayer(fullscreenLayer)

  return (
    <div className="flex flex-col h-full relative">
      <PreviewTabsBar
        items={previewTabItems}
        activeId={path}
        closeAllTitle={t('common:closeAllTabs')}
        onActivate={nextPath => requestDiscard(() => onActivatePreview(nextPath))}
        onClose={closePath => requestDiscard(() => onClosePreview(closePath))}
        onCloseAll={() => requestDiscard(() => onClose())}
        onReorder={onReorderPreview}
        tabWidthClassName="w-auto max-w-none min-w-max"
        rightActions={
          content ? (
            <>
              {!content.isBinary &&
                (isEditing ? (
                  <>
                    <button
                      onClick={() => requestSave(false)}
                      disabled={isSaving}
                      className="p-1 text-text-400 hover:text-text-100 hover:bg-bg-300/50 rounded transition-colors disabled:opacity-50"
                      title={t('common:save')}
                      aria-label={t('common:save')}
                    >
                      <CheckIcon size={12} />
                    </button>
                    <button
                      onClick={() => requestDiscard(cancelEditing)}
                      disabled={isSaving}
                      className="p-1 text-text-400 hover:text-text-100 hover:bg-bg-300/50 rounded transition-colors disabled:opacity-50"
                      title={t('common:cancel')}
                      aria-label={t('common:cancel')}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </>
                ) : (
                  <button
                    onClick={beginEditing}
                    className="p-1 text-text-400 hover:text-text-100 hover:bg-bg-300/50 rounded transition-colors"
                    title={t('common:edit')}
                    aria-label={t('common:edit')}
                  >
                    <PencilIcon size={12} />
                  </button>
                ))}
              <button
                onClick={openFullscreen}
                className="p-1 text-text-400 hover:text-text-100 hover:bg-bg-300/50 rounded transition-colors"
                title={t('contentBlock.fullscreen')}
              >
                <MaximizeIcon size={12} />
              </button>
              <button
                onClick={handleDownload}
                className="p-1 text-text-400 hover:text-text-100 hover:bg-bg-300/50 rounded transition-colors"
                title={`${t('common:save')} ${fileName}`}
              >
                <DownloadIcon size={12} />
              </button>
            </>
          ) : null
        }
      />

      <EditConfirmDialog
        isOpen={confirmState !== null}
        mode={confirmState?.mode ?? 'save'}
        fileName={fileName}
        before={confirmState?.mode === 'discard' ? draft : originalText}
        after={confirmState?.mode === 'discard' ? originalText : draft}
        language={language || 'text'}
        conflict={confirmState?.conflict}
        busy={isSaving}
        onCancel={() => setConfirmState(null)}
        onConfirm={() => {
          const pending = confirmState
          setConfirmState(null)
          pending?.run()
        }}
      />

      {/* Preview Content */}
      <div ref={scrollRef} className="flex-1 overflow-auto panel-scrollbar">
        {externalNotice && (
          <div
            className="px-3 py-1 text-[length:var(--fs-xs)] text-text-400 bg-bg-200/30 border-b border-border-200/40"
            data-testid="preview-external-notice"
          >
            {externalNotice}
          </div>
        )}
        {isLoading ? (
          <div className="flex items-center justify-center h-full text-text-400 text-[length:var(--fs-sm)]">
            {t('common:loading')}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center h-full text-danger-100 text-[length:var(--fs-sm)] gap-1 px-4">
            <AlertCircleIcon size={16} />
            <span className="text-center">{error}</span>
          </div>
        ) : isEditing ? (
          // 编辑态优先于"预览类型"分发：md / html / svg 这类带预览的文件，
          // 进编辑态要直接切到源码编辑（而不是继续渲染预览）
          <div className="h-full min-h-0 flex flex-col">
            {saveError && (
              <div className="px-3 py-2 text-danger-100 text-[length:var(--fs-xs)] flex items-center justify-between gap-3">
                <span>{saveError}</span>
                {mixEolFallback && (
                  <button
                    className="text-accent-main-100 hover:underline shrink-0"
                    onClick={() => void saveEditing(false, true)}
                  >
                    {t('fileExplorer.unifyLineEndings')}
                  </button>
                )}
                {saveConflict && (
                  <span className="flex gap-2 shrink-0">
                    <button
                      className="text-text-200 hover:text-text-100"
                      onClick={() => {
                        setIsEditing(false)
                        setSaveError(null)
                        setSaveConflict(false)
                        if (path) void onReload?.(path)
                      }}
                    >
                      {t('fileExplorer.reload')}
                    </button>
                    <button className="text-danger-100 hover:text-danger-200" onClick={() => requestSave(true)}>
                      {t('fileExplorer.overwrite')}
                    </button>
                  </span>
                )}
              </div>
            )}
            <div className="flex-1 min-h-0">
              <CodePreview
                code={draft}
                language={language || 'text'}
                isResizing={isResizing}
                readOnly={false}
                onChange={setDraft}
              />
            </div>
          </div>
        ) : displayContent?.type === 'media' ? (
          <MediaPreview
            category={displayContent.category}
            dataUrl={displayContent.dataUrl}
            mimeType={displayContent.mimeType}
            fileName={fileName}
          />
        ) : displayContent?.type === 'binary' ? (
          <BinaryPlaceholder mimeType={displayContent.mimeType} fileName={fileName} onDownload={handleDownload} />
        ) : displayContent?.type === 'textMedia' ? (
          <TextMediaPreview
            key={targetKey ?? path ?? fileName}
            dataUrl={displayContent.dataUrl}
            text={displayContent.text}
            language={language || 'xml'}
            fileName={fileName}
            isResizing={isResizing}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        ) : displayContent?.type === 'markdown' ? (
          <MarkdownFilePreview
            key={targetKey ?? path ?? fileName}
            text={displayContent.text}
            isResizing={isResizing}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        ) : displayContent?.type === 'html' ? (
          isFullscreenOpen ? null : (
            <HtmlFilePreview
              key={targetKey ?? path ?? fileName}
              text={displayContent.text}
              fileName={fileName}
              filePath={path ?? fileName}
              directory={directory}
              isResizing={isResizing}
              targetLine={targetLine}
              targetKey={targetKey}
              targetRanges={targetRanges}
            />
          )
        ) : // diff 渲染已移至 Changes 面板
        // ) : displayContent?.type === 'diff' ? (
        //   <DiffPreview hunks={displayContent.hunks} isResizing={isResizing} />
        displayContent?.type === 'text' && !isEditing ? (
          <CodePreview
            code={displayContent.text}
            language={language || 'text'}
            isResizing={isResizing}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        ) : displayContent?.type === 'text' ? null : (
          <div className="flex items-center justify-center h-full text-text-400 text-[length:var(--fs-sm)]">
            {t('common:noContent')}
          </div>
        )}
      </div>
    </div>
  )
}

// ============================================
// Media Preview - 路由到具体渲染器
// ============================================

interface MediaPreviewProps {
  category: PreviewCategory
  dataUrl: string
  mimeType: string
  fileName: string
}

function MediaPreview({ category, dataUrl, mimeType, fileName }: MediaPreviewProps) {
  switch (category) {
    case 'image':
      return <ImagePreview dataUrl={dataUrl} fileName={fileName} />
    case 'audio':
      return (
        <div className="flex flex-col items-center justify-center h-full gap-3 p-4">
          <div className="text-text-400 text-[length:var(--fs-sm)]">{formatMimeType(mimeType)}</div>
          <audio controls src={dataUrl} className="w-full max-w-xs" />
        </div>
      )
    case 'video':
      return (
        <div className="flex items-center justify-center h-full p-4">
          <video controls src={dataUrl} className="max-w-full max-h-full rounded" />
        </div>
      )
    case 'pdf':
      return <iframe src={dataUrl} title={fileName} className="w-full h-full border-0" />
  }
}

// ============================================
// Image Preview - 缩放 + 拖拽平移
// 直接滚轮缩放（以鼠标为锚点），左键拖拽平移
// ============================================

const MIN_ZOOM = 0.05
const MAX_ZOOM = 20
const ZOOM_FACTOR = 1.15 // 每次滚轮的缩放倍率

interface ImagePreviewProps {
  dataUrl: string
  fileName: string
}

function ImagePreview({ dataUrl, fileName }: ImagePreviewProps) {
  const { t } = useTranslation(['components', 'common'])
  const containerRef = useRef<HTMLDivElement>(null)
  const [naturalSize, setNaturalSize] = useState({ w: 0, h: 0 })
  const scaleRef = useRef(1) // 同步访问，避免 stale closure
  const [scale, setScale] = useState(1)
  const [fitScale, setFitScale] = useState(1)
  const [translate, setTranslate] = useState({ x: 0, y: 0 })
  const [initialized, setInitialized] = useState(false)
  const dragRef = useRef({ active: false, startX: 0, startY: 0 })

  // fit-to-container scale
  const computeFitScale = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el || !naturalSize.w || !naturalSize.h) return 1
      const rect = el.getBoundingClientRect()
      return Math.min(rect.width / naturalSize.w, rect.height / naturalSize.h, 1)
    },
    [naturalSize],
  )

  // 图片加载后初始化
  useEffect(() => {
    const container = containerRef.current
    if (!container || !naturalSize.w || !naturalSize.h) return

    const updateFitScale = () => {
      const nextFitScale = computeFitScale(container)
      setFitScale(nextFitScale)

      if (!initialized) {
        scaleRef.current = nextFitScale
        setScale(nextFitScale)
        setTranslate({ x: 0, y: 0 })
        setInitialized(true)
      }
    }

    updateFitScale()

    const resizeObserver = new ResizeObserver(updateFitScale)
    resizeObserver.observe(container)

    return () => {
      resizeObserver.disconnect()
    }
  }, [naturalSize, initialized, computeFitScale])

  // 滚轮缩放 — 以鼠标位置为锚点
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const handler = (e: WheelEvent) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      // 鼠标相对容器中心
      const cx = e.clientX - rect.left - rect.width / 2
      const cy = e.clientY - rect.top - rect.height / 2
      const factor = e.deltaY > 0 ? 1 / ZOOM_FACTOR : ZOOM_FACTOR
      const oldScale = scaleRef.current
      const newScale = Math.min(Math.max(oldScale * factor, MIN_ZOOM), MAX_ZOOM)
      const ratio = newScale / oldScale
      scaleRef.current = newScale
      setScale(newScale)
      setTranslate(t => ({
        x: cx - ratio * (cx - t.x),
        y: cy - ratio * (cy - t.y),
      }))
    }
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [])

  // 拖拽平移
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current.active) return
      const dx = e.clientX - dragRef.current.startX
      const dy = e.clientY - dragRef.current.startY
      dragRef.current.startX = e.clientX
      dragRef.current.startY = e.clientY
      setTranslate(t => ({ x: t.x + dx, y: t.y + dy }))
    }
    const onUp = () => {
      if (dragRef.current.active) {
        dragRef.current.active = false
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  }, [])

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    dragRef.current = { active: true, startX: e.clientX, startY: e.clientY }
    document.body.style.cursor = 'grabbing'
    document.body.style.userSelect = 'none'
  }, [])

  const zoomIn = useCallback(() => {
    const s = Math.min(scaleRef.current * 1.25, MAX_ZOOM)
    scaleRef.current = s
    setScale(s)
  }, [])

  const zoomOut = useCallback(() => {
    const s = Math.max(scaleRef.current / 1.25, MIN_ZOOM)
    scaleRef.current = s
    setScale(s)
  }, [])

  const zoomFit = useCallback(() => {
    scaleRef.current = fitScale
    setScale(fitScale)
    setTranslate({ x: 0, y: 0 })
  }, [fitScale])

  const zoomActual = useCallback(() => {
    scaleRef.current = 1
    setScale(1)
    setTranslate({ x: 0, y: 0 })
  }, [])

  const isFit = Math.abs(scale - fitScale) < 0.001 && translate.x === 0 && translate.y === 0
  const isActual = Math.abs(scale - 1) < 0.001 && translate.x === 0 && translate.y === 0

  return (
    <div className="flex flex-col h-full">
      {/* Zoom toolbar */}
      <div className="shrink-0 flex items-center justify-center gap-1.5 px-2 py-1 border-b border-border-100/30 bg-bg-100/50 text-[length:var(--fs-xxs)]">
        <button
          onClick={zoomOut}
          className="px-1.5 py-0.5 rounded hover:bg-bg-200 text-text-300 hover:text-text-100 transition-colors"
        >
          −
        </button>
        <span className="w-10 text-center text-text-400 tabular-nums">{Math.round(scale * 100)}%</span>
        <button
          onClick={zoomIn}
          className="px-1.5 py-0.5 rounded hover:bg-bg-200 text-text-300 hover:text-text-100 transition-colors"
        >
          +
        </button>
        <span className="w-px h-3 bg-border-200 mx-1" />
        <button
          onClick={zoomFit}
          className={`px-1.5 py-0.5 rounded transition-colors ${isFit ? 'bg-bg-200 text-text-100' : 'text-text-400 hover:bg-bg-200 hover:text-text-100'}`}
        >
          {t('fileExplorer.fit')}
        </button>
        <button
          onClick={zoomActual}
          className={`px-1.5 py-0.5 rounded transition-colors ${isActual ? 'bg-bg-200 text-text-100' : 'text-text-400 hover:bg-bg-200 hover:text-text-100'}`}
        >
          {t('fileExplorer.oneToOne')}
        </button>
      </div>
      {/* Image area */}
      <div
        ref={containerRef}
        className="flex-1 overflow-hidden relative cursor-grab active:cursor-grabbing"
        onMouseDown={handleMouseDown}
      >
        <img
          src={dataUrl}
          alt={fileName}
          draggable={false}
          className="absolute left-1/2 top-1/2 select-none"
          style={{
            transform: `translate(-50%, -50%) translate(${translate.x}px, ${translate.y}px) scale(${scale})`,
            transformOrigin: 'center center',
          }}
          onLoad={e => {
            setNaturalSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
          }}
        />
      </div>
    </div>
  )
}

// ============================================
// Text Media Preview - 文本型可渲染媒体（如 SVG）
// 支持 Preview / Code 两种视图切换
// ============================================

interface TextMediaPreviewProps {
  dataUrl: string
  text: string
  language: string
  fileName: string
  isResizing?: boolean
  targetLine?: number
  targetKey?: string
  targetRanges?: readonly TargetLineRange[]
}

function TextMediaPreview({
  dataUrl,
  text,
  language,
  fileName,
  isResizing = false,
  targetLine,
  targetKey,
  targetRanges,
}: TextMediaPreviewProps) {
  const { t } = useTranslation(['components', 'common'])
  const [mode, setMode] = useState<'preview' | 'code'>(targetLine ? 'code' : 'preview')

  return (
    <div className="flex flex-col h-full">
      {/* Tab bar */}
      <div className="shrink-0 flex items-center gap-0.5 px-2 py-1 border-b border-border-100/30 bg-bg-100/50 text-[length:var(--fs-xxs)]">
        <button
          onClick={() => setMode('preview')}
          className={`px-2 py-0.5 rounded transition-colors ${mode === 'preview' ? 'bg-bg-200 text-text-100' : 'text-text-400 hover:bg-bg-200 hover:text-text-100'}`}
        >
          {t('common:preview')}
        </button>
        <button
          onClick={() => setMode('code')}
          className={`px-2 py-0.5 rounded transition-colors ${mode === 'code' ? 'bg-bg-200 text-text-100' : 'text-text-400 hover:bg-bg-200 hover:text-text-100'}`}
        >
          {t('common:code')}
        </button>
      </div>
      {/* Content */}
      {mode === 'preview' ? (
        <ImagePreview dataUrl={dataUrl} fileName={fileName} />
      ) : (
        <div className="flex-1 min-h-0">
          <CodePreview
            code={text}
            language={language}
            isResizing={isResizing}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        </div>
      )}
    </div>
  )
}

interface HtmlFilePreviewProps {
  text: string
  fileName: string
  filePath: string
  directory?: string
  isResizing?: boolean
  targetLine?: number
  targetKey?: string
  targetRanges?: readonly TargetLineRange[]
}

function HtmlFilePreview({
  text,
  fileName,
  filePath,
  directory,
  isResizing = false,
  targetLine,
  targetKey,
  targetRanges,
}: HtmlFilePreviewProps) {
  const { t } = useTranslation(['components', 'common'])
  const [mode, setMode] = useState<'preview' | 'code'>(targetLine ? 'code' : 'preview')

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-0.5 border-b border-border-100/30 bg-bg-100/50 px-2 py-1 text-[length:var(--fs-xxs)]">
        <button
          type="button"
          onClick={() => setMode('preview')}
          className={`rounded px-2 py-0.5 transition-colors ${mode === 'preview' ? 'bg-bg-200 text-text-100' : 'text-text-400 hover:bg-bg-200 hover:text-text-100'}`}
        >
          {t('common:preview')}
        </button>
        <button
          type="button"
          onClick={() => setMode('code')}
          className={`rounded px-2 py-0.5 transition-colors ${mode === 'code' ? 'bg-bg-200 text-text-100' : 'text-text-400 hover:bg-bg-200 hover:text-text-100'}`}
        >
          {t('common:code')}
        </button>
      </div>
      {mode === 'preview' ? (
        <div className="min-h-0 flex-1">
          <HtmlFilePreviewFrame
            html={text}
            title={fileName}
            filePath={filePath}
            directory={directory}
            isResizing={isResizing}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1">
          <CodePreview
            code={text}
            language="html"
            isResizing={isResizing}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        </div>
      )}
    </div>
  )
}

interface MarkdownFilePreviewProps {
  text: string
  isResizing?: boolean
  targetLine?: number
  targetKey?: string
  targetRanges?: readonly TargetLineRange[]
}

function MarkdownFilePreview({ text, isResizing = false, targetLine, targetKey, targetRanges }: MarkdownFilePreviewProps) {
  const { t } = useTranslation(['components', 'common'])
  const [mode, setMode] = useState<'preview' | 'code'>(targetLine ? 'code' : 'preview')

  return (
    <div className="flex flex-col h-full">
      <div className="shrink-0 flex items-center gap-0.5 px-2 py-1 border-b border-border-100/30 bg-bg-100/50 text-[length:var(--fs-xxs)]">
        <button
          onClick={() => setMode('preview')}
          className={`px-2 py-0.5 rounded transition-colors ${mode === 'preview' ? 'bg-bg-200 text-text-100' : 'text-text-400 hover:bg-bg-200 hover:text-text-100'}`}
        >
          {t('common:preview')}
        </button>
        <button
          onClick={() => setMode('code')}
          className={`px-2 py-0.5 rounded transition-colors ${mode === 'code' ? 'bg-bg-200 text-text-100' : 'text-text-400 hover:bg-bg-200 hover:text-text-100'}`}
        >
          {t('common:code')}
        </button>
      </div>

      {mode === 'preview' ? (
        <div className="flex-1 min-h-0 overflow-auto panel-scrollbar px-5 py-4">
          <MarkdownRenderer content={text} />
        </div>
      ) : (
        <div className="flex-1 min-h-0">
          <CodePreview
            code={text}
            language="markdown"
            isResizing={isResizing}
            targetLine={targetLine}
            targetKey={targetKey}
            targetRanges={targetRanges}
          />
        </div>
      )}
    </div>
  )
}

// ============================================
// Binary Placeholder - 不可预览的二进制文件
// ============================================

interface BinaryPlaceholderProps {
  mimeType: string
  fileName: string
  onDownload?: () => void
}

function BinaryPlaceholder({ mimeType, fileName, onDownload }: BinaryPlaceholderProps) {
  const { t } = useTranslation(['components', 'common'])

  return (
    <div className="flex flex-col items-center justify-center h-full text-text-400 text-[length:var(--fs-sm)] gap-2 p-4">
      <img
        src={getMaterialIconUrl(fileName, 'file')}
        alt=""
        width={32}
        height={32}
        className="opacity-50"
        onError={e => {
          e.currentTarget.style.visibility = 'hidden'
        }}
      />
      <span className="font-medium text-text-300">{fileName}</span>
      <span>{formatMimeType(mimeType)}</span>
      <span className="text-text-500 text-[length:var(--fs-xxs)]">{t('components:fileExplorer.binaryFile')}</span>
      {onDownload && (
        <button
          onClick={onDownload}
          className="mt-2 flex items-center gap-1.5 px-3 py-1.5 bg-bg-200 hover:bg-bg-300 text-text-200 rounded transition-colors text-[length:var(--fs-xs)]"
        >
          <DownloadIcon size={12} />
          {t('common:download')}
        </button>
      )}
    </div>
  )
}

// ============================================
// Diff Preview
// ============================================

interface DiffPreviewProps {
  hunks: Array<{
    oldStart: number
    oldLines: number
    newStart: number
    newLines: number
    lines: string[]
  }>
  isResizing?: boolean
}

// 当前未在 Files 预览中使用，保留供 Changes 面板等复用
export function DiffPreview({ hunks, isResizing = false }: DiffPreviewProps) {
  return (
    <div
      className={`font-mono text-[length:var(--fs-code)] leading-relaxed ${isResizing ? 'whitespace-pre overflow-hidden' : ''}`}
      style={{ contain: 'content' }}
    >
      {hunks.map((hunk, hunkIdx) => (
        <div key={hunkIdx} className="border-b border-border-100/30 last:border-0">
          {/* Hunk Header */}
          <div className="px-3 py-1 bg-bg-200/50 text-text-400 text-[length:var(--fs-xxs)]">
            @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
          </div>
          {/* Lines */}
          <div>
            {hunk.lines.map((line, lineIdx) => {
              const type = line[0]
              let bgClass = ''
              let textClass = 'text-text-300'

              if (type === '+') {
                bgClass = 'bg-success-100/10'
                textClass = 'text-success-100'
              } else if (type === '-') {
                bgClass = 'bg-danger-100/10'
                textClass = 'text-danger-100'
              }

              return (
                <div key={lineIdx} className={`px-3 py-0.5 ${bgClass} ${textClass}`}>
                  <span className="select-none opacity-50 w-4 inline-block">{type || ' '}</span>
                  <span>{line.slice(1)}</span>
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
