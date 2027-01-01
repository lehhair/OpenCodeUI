// ============================================
// MultiServerFolderList - 多服务器模式的文件夹分组会话列表
//
// 结构 = 文件夹模式 + 服务器层级：
//   ● 服务器1（状态点 + 服务器名；行结构、拖拽方式、拖拽时自动收起与文件夹行完全一致）
//      FolderRecentList（原封不动的文件夹模式：全局 + 工作区文件夹 → session）
//   ● 服务器2
//      ...
//
// 工作区数据统一复用 per-server storage 的 saved-directories（与单服务器模式
// 完全相同的存储），多服务器只是显示层面的按服务器分组，不做独立存储。
// ============================================

import { memo, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useServerStore } from '../../../hooks/useServerStore'
import { serverStore } from '../../../store/serverStore'
import { multiServerStore } from '../../../store/multiServerStore'
import { healthToConnectionDisplay, type ConnectionDisplayState } from '../../../utils/connectionDisplay'
import { ExpandableSection } from '../../../components/ui'
import { GripVerticalIcon } from '../../../components/Icons'
import { subscribePerServerStorageVersion, getStorageVersion } from '../../../utils/perServerStorage'
import { useDirectory } from '../../../contexts/useDirectory'
import {
  readServerWorkspaces,
  addServerWorkspace,
  reorderServerWorkspaces,
} from '../../../utils/serverWorkspaces'
import { deleteSession, updateSession, type ApiSession } from '../../../api'
import { isSameDirectory } from '../../../utils'
import { clearSessionRuntimeState } from '../../../utils/sessionLifecycle'
import { uiErrorHandler } from '../../../utils'
import { isWslServerId } from '../../wsl/settings-model'
import {
  FolderRecentList,
  createDirectoryProject,
  useReorderableList,
  useCollapseExpandedIdsOnDrag,
  type FolderRecentProject,
} from './FolderRecentList'

interface MultiServerFolderListProps {
  serverIds: string[]
  selectedSessionId: string | null
  /** 侧栏当前显示的范围目录（undefined = 全局）；只影响侧栏高亮与展开，不改变工作目录 */
  sidebarDirectory?: string
  onSelectSession: (session: ApiSession & { serverId?: string }) => void
  /** 点击服务器节点：切焦点服务器并进入该服务器的新建会话页 */
  onNewSession: () => void
  /** 子会话展示（SidePanel 按选中/活跃计算；key 为原始 id，与列表 session.id 一致） */
  expandedChildSessionIds?: Set<string>
  inlineChildSessions?: Map<string, ApiSession[]>
  onSelectChildSession?: (session: ApiSession) => void
  /**
   * 全局范围点会话时是否自动把会话目录加入该服务器的工作区。
   * 侧边栏开启「打开会话时保持全局」时传 false：范围不变，项目列表也不动。
   */
  autoAddSessionDirectory?: boolean
}

function statusDotClass(state: ConnectionDisplayState): string {
  switch (state) {
    case 'connected':
      return 'bg-success-100'
    case 'connecting':
      return 'bg-warning-100'
    case 'error':
      return 'bg-danger-100'
    default:
      return 'bg-text-500/50'
  }
}

const ServerFolderGroup = memo(function ServerFolderGroup({
  serverId,
  selectedSessionId,
  sidebarDirectory,
  onSelectSession,
  onNewSession,
  expandedChildSessionIds,
  inlineChildSessions,
  onSelectChildSession,
  isExpanded,
  onToggleExpanded,
  isDragged,
  registerRef,
  onDragStart,
  onTouchDragStart,
  onTouchMove,
  onTouchEnd,
  autoAddSessionDirectory,
}: {
  serverId: string
  selectedSessionId: string | null
  sidebarDirectory?: string
  onSelectSession: (session: ApiSession & { serverId?: string }) => void
  onNewSession: () => void
  expandedChildSessionIds?: Set<string>
  inlineChildSessions?: Map<string, ApiSession[]>
  onSelectChildSession?: (session: ApiSession) => void
  autoAddSessionDirectory: boolean
  isExpanded: boolean
  onToggleExpanded: () => void
  isDragged: boolean
  registerRef: (el: HTMLDivElement | null) => void
  onDragStart: (e: React.PointerEvent) => void
  onTouchDragStart: (e: React.TouchEvent) => void
  onTouchMove: (e: React.TouchEvent) => void
  onTouchEnd: (e: React.TouchEvent) => void
}) {
  // 与 FolderRecentList / SidePanel 一致的 namespace，保证 t('sidebar.global') 等翻译正确
  const { t } = useTranslation(['chat', 'common'])
  const { getHealth } = useServerStore()
  const server = serverStore.getServer(serverId)
  const health = getHealth(serverId)
  const displayState = healthToConnectionDisplay(health)
  const [expandedProjectIds, setExpandedProjectIds] = useState<string[]>([])

  // 该服务器的工作区 = 该服务器 per-server storage 的 saved-directories（与单服务器模式同一套存储）
  // 版本号在写入时递增 → 触发重渲染并重读数据
  const storageVersion = useSyncExternalStore(
    subscribePerServerStorageVersion,
    getStorageVersion,
    getStorageVersion,
  )
  const workspaces = useMemo(() => {
    void storageVersion
    return readServerWorkspaces(serverId)
  }, [serverId, storageVersion])

  // 展示顺序：global 固定第一，工作区按存储顺序
  const projects = useMemo<FolderRecentProject[]>(() => {
    const globalProject: FolderRecentProject = {
      id: 'global',
      worktree: '',
      name: t('sidebar.global'),
      canReorder: true,
    }
    return [globalProject, ...workspaces.map(dir => ({ ...createDirectoryProject(dir), canReorder: true }))]
  }, [workspaces, t])

  // 仅当当前选中的 session 属于本服务器时才高亮（复合 key 前缀匹配），
  // 避免多个服务器连同一后端时同名 session 串高亮
  const localSelectedSessionId = useMemo(() => {
    const prefix = `${serverId}::`
    return selectedSessionId && selectedSessionId.startsWith(prefix)
      ? selectedSessionId.slice(prefix.length)
      : null
  }, [serverId, selectedSessionId])

  // 与文件夹模式（SidePanel.handleSelectFolderProject）完全一致的点击行为：
  // 侧栏已在某个项目 → 交给 FolderRow 的 toggle 处理，不重复设置目录
  const { currentDirectory: workingDirectory, setCurrentDirectory, setSidebarPinnedGlobal } = useDirectory()
  const handleSelectProject = useCallback(
    (project: FolderRecentProject) => {
      const wasFocusedServer = multiServerStore.getFocusedServerId() === serverId
      // 项目选择器焦点同步到该文件夹所在的服务器
      multiServerStore.setFocusedServerId(serverId)
      if (!project.worktree) {
        // global 文件夹：已在 global 且焦点本就在该服务器 → 跳过（点击=收起）；否则清目录
        if (wasFocusedServer && !sidebarDirectory) return
        setCurrentDirectory(undefined)
        return
      }
      // 仅「同一服务器 + 已在当前目录」才跳过（让 FolderRow 的 toggle 收起生效）。
      // 跨服务器即使路径相同也要切换目录上下文（A/B 同后端时路径相同但服务器不同）
      if (wasFocusedServer && sidebarDirectory && isSameDirectory(sidebarDirectory, project.worktree)) return
      // 全局锁定下点「当前会话所在项目」：未展开时解除锁定（只清 pin，不重写 URL，避免丢掉会话路由）；
      // 已展开时本次点击只是收起文件夹，保持全局
      if (
        wasFocusedServer &&
        !sidebarDirectory &&
        workingDirectory &&
        isSameDirectory(workingDirectory, project.worktree)
      ) {
        // 已展开时这次点击只是收起文件夹，不应顺手把全局范围切走
        if (!expandedProjectIds.includes(project.id)) setSidebarPinnedGlobal(false)
        return
      }
      setCurrentDirectory(project.worktree)
    },
    [serverId, sidebarDirectory, workingDirectory, setCurrentDirectory, setSidebarPinnedGlobal, expandedProjectIds],
  )

  const displayName = server?.name ?? serverId

  return (
    <div
      ref={registerRef}
      onTouchStart={onTouchDragStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      className={`relative transition-all duration-150 group/folder ${
        isDragged
          ? 'z-10 shadow-lg shadow-black/20 ring-1 ring-inset ring-accent-main-100/30 rounded-md bg-bg-100'
          : ''
      }`}
    >
      {/* 服务器节点行 — 与文件夹行结构完全一致（含 drag-handle），图标位换成连接状态点 */}
      <div className="relative flex w-full items-center transition-colors duration-150 select-none rounded-md hover:bg-bg-200/40">
        <button
          type="button"
          onClick={() => {
            // 本身就在这个节点 → 展开/收起；不在这个节点 → 切焦点服务器 + 进入该服务器新建会话页
            const wasFocused = multiServerStore.getFocusedServerId() === serverId
            multiServerStore.setFocusedServerId(serverId)
            if (wasFocused) {
              onToggleExpanded()
            } else {
              onNewSession()
            }
          }}
          className="flex flex-1 min-w-0 items-center gap-2 pl-2 pr-2 py-1.5 text-left cursor-default select-none"
          title={server?.url ?? serverId}
        >
          {/* size-5 图标位 → 连接状态点 */}
          <span className="relative size-5 shrink-0 flex items-center justify-center">
            <span className={`h-2 w-2 rounded-full ${statusDotClass(displayState)}`} />
            {displayState === 'connected' && (
              <span
                className={`absolute h-2 w-2 rounded-full ${statusDotClass(displayState)} animate-ping opacity-50`}
              />
            )}
          </span>
          <span className="min-w-0 flex-1 truncate text-[length:var(--fs-sm)] font-medium text-text-300">
            {displayName}
            {isWslServerId(serverId) && (
              <span
                className="ml-1.5 shrink-0 text-[length:var(--fs-xs)] font-medium text-info-100 bg-info-100/10 px-1.5 py-0.5 rounded"
              >
                {t('wsl.server.label', { ns: 'settings' })}
              </span>
            )}
            {health?.status === 'online' && health.version ? ` · v${health.version}` : ''}
          </span>
        </button>
        {/* 拖拽把手 — 与文件夹行完全一致（服务器拖拽排序） */}
        <span
          data-drag-handle
          onPointerDown={onDragStart}
          className="shrink-0 flex items-center justify-center w-0 group-hover/folder:w-5 overflow-hidden cursor-grab active:cursor-grabbing text-text-500 opacity-0 group-hover/folder:opacity-60 hover:!opacity-100 transition-all duration-150 touch-none"
          title={t('sidebar.dragToReorder', { defaultValue: 'Drag to reorder' })}
        >
          <GripVerticalIcon size={12} />
        </span>
      </div>

      {/* 展开内容：文件夹缩进在服务器节点下（内容自然展开，随外层滚动） */}
      <ExpandableSection show={isExpanded}>
        <div className="pl-3">
          <FolderRecentList
            key={serverId}
            serverId={serverId}
            projects={projects}
              sidebarDirectory={sidebarDirectory}
              selectedSessionId={localSelectedSessionId}
              expandedProjectIds={expandedProjectIds}
              onExpandedProjectIdsChange={setExpandedProjectIds}
              onSelectProject={handleSelectProject}
              onSelectSession={session => {
                // 全局文件夹（无工作区归属）点 session：自动把目录加入该服务器工作区（与文件夹模式一致）；
                // 开了「保持全局」时不加，侧栏项目列表保持不动
                if (autoAddSessionDirectory && session.location?.directory) {
                  addServerWorkspace(serverId, session.location?.directory)
                }
                onSelectSession({ ...session, serverId } as ApiSession & { serverId?: string })
              }}
              onRenameSession={async session => {
                await updateSession(session.id, { title: session.title }, session.location?.directory, serverId)
              }}
              onDeleteSession={async session => {
                try {
                  await deleteSession(session.id, session.location?.directory, serverId)
                  clearSessionRuntimeState(`${serverId}::${session.id}`)
                } catch (e) {
                  uiErrorHandler('delete session', e)
                }
              }}
              onReorderProject={(draggedPath, targetPath) => {
                reorderServerWorkspaces(serverId, draggedPath, targetPath)
              }}
              expandedChildSessionIds={expandedChildSessionIds}
              inlineChildSessions={inlineChildSessions}
              onSelectChildSession={onSelectChildSession}
              pinnedSessions={[]}
            />
        </div>
      </ExpandableSection>
    </div>
  )
})

export function MultiServerFolderList({
  serverIds,
  selectedSessionId,
  sidebarDirectory,
  onSelectSession,
  onNewSession,
  expandedChildSessionIds,
  inlineChildSessions,
  onSelectChildSession,
  autoAddSessionDirectory = true,
}: MultiServerFolderListProps) {
  // 服务器展开状态（父级管理，拖拽时自动收起/恢复 — 与文件夹模式对齐）
  const [expandedServerIds, setExpandedServerIds] = useState<string[]>(() => [...serverIds])
  useEffect(() => {
    // 新加入的服务器默认展开；保留用户已经手动折叠的状态。
    // eslint-disable-next-line react-hooks/set-state-in-effect -- auto-expand newly added server sections
    setExpandedServerIds(prev => {
      const missing = serverIds.filter(id => !prev.includes(id))
      return missing.length > 0 ? [...prev, ...missing] : prev
    })
  }, [serverIds])

  const { handleDragActivated, handleDragFinished } = useCollapseExpandedIdsOnDrag(
    expandedServerIds,
    setExpandedServerIds,
  )

  // 服务器节点列表的拖拽 — 与文件夹模式完全相同的 useReorderableList 实现（拖拽时收起）
  const {
    draggedId,
    displayOrder,
    handlePointerStart,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    registerRef,
  } = useReorderableList({
    ids: serverIds,
    canDrag: () => true,
    onCommit: (draggedId, targetId) => {
      const current = multiServerStore.getSubscribedServerIds()
      const next = [...current]
      const from = next.indexOf(draggedId)
      const to = next.indexOf(targetId)
      if (from !== -1 && to !== -1) {
        next.splice(from, 1)
        next.splice(to, 0, draggedId)
        multiServerStore.setSubscribedServerIds(next)
      }
    },
    onDragActivated: handleDragActivated,
    onDragFinished: handleDragFinished,
  })

  const handleToggleServer = useCallback((serverId: string) => {
    setExpandedServerIds(prev => (prev.includes(serverId) ? prev.filter(id => id !== serverId) : [...prev, serverId]))
  }, [])

  // 稳定回调（ServerFolderGroup 是 memo 组件：内联箭头会让每次父级重渲染都穿透 memo）
  const makeToggleExpanded = useCallback(
    (serverId: string) => () => handleToggleServer(serverId),
    [handleToggleServer],
  )
  const makeRegisterRef = useCallback(
    (serverId: string) => (el: HTMLDivElement | null) => registerRef(serverId, el),
    [registerRef],
  )
  const makeDragStart = useCallback(
    (serverId: string) => (e: React.PointerEvent) => handlePointerStart(serverId, e),
    [handlePointerStart],
  )
  const makeTouchDragStart = useCallback(
    (serverId: string) => (e: React.TouchEvent) => handleTouchStart(serverId, e),
    [handleTouchStart],
  )

  // 焦点服务器 id（快照；ServerFolderGroup 内部已用 memo，这里只需在父级重渲染时更新）
  const focusedServerId = multiServerStore.getFocusedServerId()

  return (
    // 根容器与 FolderRecentList 相同的 px-1.5 内边距，保证服务器行图标与文件夹图标对齐
    <div className="h-full overflow-y-auto custom-scrollbar px-1.5">
      {displayOrder.map(serverId => (
        <ServerFolderGroup
          key={serverId}
          serverId={serverId}
          selectedSessionId={selectedSessionId}
          // 非焦点服务器不传侧栏范围：避免 reconcile effect 强制展开/高亮同路径文件夹，
          // 同时让 memo 对非焦点组保持 sidebarDirectory 恒 undefined（父级重渲染时跳过）
          sidebarDirectory={serverId === focusedServerId ? sidebarDirectory : undefined}
          onSelectSession={onSelectSession}
          onNewSession={onNewSession}
          autoAddSessionDirectory={autoAddSessionDirectory}
          isExpanded={expandedServerIds.includes(serverId)}
          onToggleExpanded={makeToggleExpanded(serverId)}
          isDragged={draggedId === serverId}
          registerRef={makeRegisterRef(serverId)}
          onDragStart={makeDragStart(serverId)}
          onTouchDragStart={makeTouchDragStart(serverId)}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          expandedChildSessionIds={expandedChildSessionIds}
          inlineChildSessions={inlineChildSessions}
          onSelectChildSession={onSelectChildSession}
        />
      ))}
    </div>
  )
}
