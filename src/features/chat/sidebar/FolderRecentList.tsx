// 文件夹列表与拖拽/折叠 hooks 是同源复合原语，刻意 co-locate；
// 完整拆分会把简单 import 变成多文件协调，收益低于同步成本。
/* eslint-disable react-refresh/only-export-components */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import type { ApiSession } from '../../../api'
import {
  FolderIcon,
  FolderOpenIcon,
  GlobeIcon,
  GripVerticalIcon,
  PinIcon,
  SpinnerIcon,
  ChevronDownIcon,
} from '../../../components/Icons'
import { ExpandableSection } from '../../../components/ui'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { useDelayedRender, useSessions } from '../../../hooks'
import { useInputCapabilities } from '../../../hooks/useInputCapabilities'
import { useInView } from '../../../hooks/useInView'
import { getDirectoryName, isSameDirectory } from '../../../utils'
import { useLayoutStore } from '../../../store'
import { useBusySessions } from '../../../store/activeSessionStore'
import { splitSessionKey } from '../../../utils/sessionKey'
import { useNotifications } from '../../../store/notificationStore'
import { pinnedSessionsStore, type PinnedSessionEntry } from '../../../store/pinnedSessionsStore'
import { SessionListItem } from '../../sessions'
import { getSelectionRoundClass } from '../../sessions/selectionRound'
import { SessionChildrenSlot } from './SessionChildrenSlot'
import { SessionShellsSlot } from './SessionShellsSlot'

const DIRECTORY_PAGE_SIZE = 5

export interface FolderRecentProject {
  id: string
  name: string
  worktree: string
  canReorder?: boolean
}

interface FolderRecentListProps {
  projects: FolderRecentProject[]
  /** 数据服务器（多服务器模式；缺省用活动服务器） */
  serverId?: string
  /** 嵌套模式（多服务器服务器节点下）：外层负责滚动，本组件不设滚动容器/内边距 */
  embedded?: boolean
  /** 侧栏当前显示的范围目录（undefined = 全局）；只影响侧栏高亮与展开，不改变工作目录 */
  sidebarDirectory?: string
  selectedSessionId: string | null
  expandedProjectIds: string[]
  onExpandedProjectIdsChange: React.Dispatch<React.SetStateAction<string[]>>
  onSelectProject: (project: FolderRecentProject) => void
  onSelectSession: (session: ApiSession) => void
  onRenameSession: (session: ApiSession, newTitle: string) => Promise<void>
  onDeleteSession: (session: ApiSession) => Promise<void>
  onReorderProject: (draggedPath: string, targetPath: string) => void
  expandedChildSessionIds?: Set<string>
  inlineChildSessions?: Map<string, ApiSession[]>
  onSelectChildSession?: (session: ApiSession) => void
  pinnedSessions?: ApiSession[]
  unavailablePinnedEntries?: PinnedSessionEntry[]
  // ---- 编辑模式 ----
  isEditMode?: boolean
  selectedSessionIds?: Set<string>
  selectedProjectIds?: Set<string>
  onToggleSessionSelection?: (sessionId: string, options?: { shiftKey?: boolean }) => void
  onToggleProjectSelection?: (projectId: string, options?: { shiftKey?: boolean }) => void
}

interface PendingDeleteSession {
  session: ApiSession
  removeLocal: () => void
}

interface FolderStatus {
  dot: string
  label: string
  pulse: boolean
  count?: number
}

function matchesAnyDirectory(directory: string | undefined, candidates: string[]) {
  if (!directory) return false
  return candidates.some(candidate => isSameDirectory(candidate, directory))
}

function buildFolderStatus(
  directories: string[],
  busySessions: ReturnType<typeof useBusySessions>,
  notifications: ReturnType<typeof useNotifications>,
  t: ReturnType<typeof useTranslation>['t'],
): FolderStatus | null {
  const dirSessions = busySessions.filter(entry => matchesAnyDirectory(entry.directory, directories))

  if (dirSessions.length > 0) {
    let hasPermission = false
    let hasQuestion = false
    let hasRetry = false

    for (const session of dirSessions) {
      if (session.pendingAction?.type === 'permission') hasPermission = true
      else if (session.pendingAction?.type === 'question') hasQuestion = true
      else if (session.status.type === 'retry') hasRetry = true
    }

    const count = dirSessions.length
    if (hasPermission) {
      return {
        dot: 'bg-warning-100',
        label: t('chat:activeSession.awaitingPermission'),
        pulse: false,
        count,
      }
    }
    if (hasQuestion) {
      return {
        dot: 'bg-info-100',
        label: t('chat:activeSession.awaitingAnswer'),
        pulse: false,
        count,
      }
    }
    if (hasRetry) {
      return {
        dot: 'bg-warning-100',
        label: t('chat:activeSession.retrying'),
        pulse: false,
        count,
      }
    }

    return {
      dot: 'bg-success-100',
      label: t('chat:activeSession.working'),
      pulse: true,
      count,
    }
  }

  const hasUnreadCompleted = notifications.some(
    notification =>
      notification.type === 'completed' &&
      !notification.read &&
      matchesAnyDirectory(notification.directory, directories),
  )

  if (hasUnreadCompleted) {
    return {
      dot: 'bg-accent-main-100',
      label: t('chat:notification.completed'),
      pulse: false,
    }
  }

  return null
}

function getInitialExpandedProjectIds(projects: FolderRecentProject[], sidebarDirectory?: string): string[] {
  if (projects.length === 0) return []

  const currentProject = sidebarDirectory
    ? projects.find(project => isSameDirectory(project.worktree, sidebarDirectory))
    : projects.find(project => project.id === 'global')

  return [currentProject?.id || projects[0].id]
}

function areProjectIdListsEqual(left: string[], right: string[]) {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function getCurrentProjectId(projects: FolderRecentProject[], sidebarDirectory?: string) {
  if (!sidebarDirectory) {
    const globalProject = projects.find(project => project.id === 'global')
    return globalProject?.id
  }
  return projects.find(project => isSameDirectory(project.worktree, sidebarDirectory))?.id
}

function reconcileExpandedProjectIds(prev: string[], projects: FolderRecentProject[], sidebarDirectory?: string) {
  const next = prev.filter(id => projects.some(project => project.id === id))
  const fallback = next.length > 0 ? next : getInitialExpandedProjectIds(projects, sidebarDirectory)
  return areProjectIdListsEqual(fallback, prev) ? prev : fallback
}

function expandProjectId(prev: string[], projectId?: string) {
  if (!projectId || prev.includes(projectId)) return prev
  return [projectId, ...prev]
}

function toggleProjectId(prev: string[], projectId: string) {
  return prev.includes(projectId) ? prev.filter(id => id !== projectId) : [...prev, projectId]
}

export function createDirectoryProject(directory: string) {
  return {
    id: directory,
    worktree: directory,
    name: getDirectoryName(directory) || directory,
  } satisfies FolderRecentProject
}

export function useCollapseExpandedIdsOnDrag(
  expandedIds: string[],
  setExpandedIds: React.Dispatch<React.SetStateAction<string[]>>,
) {
  const savedExpandedRef = useRef<string[] | null>(null)

  const handleDragActivated = useCallback(() => {
    savedExpandedRef.current = expandedIds
    setExpandedIds([])
  }, [expandedIds, setExpandedIds])

  const handleDragFinished = useCallback(() => {
    if (!savedExpandedRef.current) return
    setExpandedIds(savedExpandedRef.current)
    savedExpandedRef.current = null
  }, [setExpandedIds])

  return { handleDragActivated, handleDragFinished }
}

interface ReorderState {
  draggedId: string
  currentOrder: string[]
}

interface UseReorderableListOptions {
  ids: string[]
  canDrag: (id: string) => boolean
  onCommit: (draggedId: string, targetId: string) => void
  onDragActivated?: () => void
  onDragFinished?: () => void
}

export function useReorderableList({ ids, canDrag, onCommit, onDragActivated, onDragFinished }: UseReorderableListOptions) {
  const refs = useRef<Map<string, HTMLDivElement>>(new Map())
  const registerRef = useCallback((id: string, element: HTMLDivElement | null) => {
    if (element) refs.current.set(id, element)
    else refs.current.delete(id)
  }, [])
  const [dragState, setDragState] = useState<ReorderState | null>(null)
  const dragStartY = useRef(0)
  const dragActive = useRef(false)
  const latestOrderRef = useRef<string[]>([])
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const touchMovedRef = useRef(false)
  const touchStartYRef = useRef(0)
  const touchDragIdRef = useRef<string | null>(null)

  const displayOrder = dragState?.currentOrder ?? ids
  const draggedId = dragState?.draggedId ?? null

  const calcNewOrder = useCallback((dragId: string, pointerY: number, baseOrder: string[]) => {
    const items: { id: string; centerY: number }[] = []

    for (const id of baseOrder) {
      if (id === dragId) continue
      const element = refs.current.get(id)
      if (!element) continue
      const rect = element.getBoundingClientRect()
      items.push({ id, centerY: rect.top + rect.height / 2 })
    }

    let insertIndex = items.length
    for (let i = 0; i < items.length; i++) {
      if (pointerY < items[i].centerY) {
        insertIndex = i
        break
      }
    }

    const withoutDragged = items.map(item => item.id)
    withoutDragged.splice(insertIndex, 0, dragId)
    return withoutDragged
  }, [])

  const finishDrag = useCallback(
    (draggedId: string, originalOrder: string[]) => {
      const finalOrder = latestOrderRef.current
      const originalIdx = originalOrder.indexOf(draggedId)
      const newIdx = finalOrder.indexOf(draggedId)

      if (originalIdx !== -1 && newIdx !== -1 && originalIdx !== newIdx) {
        const targetId = originalOrder[newIdx]
        if (targetId) onCommit(draggedId, targetId)
      }

      setDragState(null)
      dragActive.current = false
      latestOrderRef.current = []
      onDragFinished?.()
    },
    [onCommit, onDragFinished],
  )

  const handlePointerStart = useCallback(
    (id: string, event: React.PointerEvent) => {
      if (!canDrag(id)) return

      event.preventDefault()
      event.stopPropagation()
      dragStartY.current = event.clientY
      dragActive.current = false

      const currentOrder = [...ids]

      const onMove = (moveEvent: PointerEvent) => {
        const dy = Math.abs(moveEvent.clientY - dragStartY.current)

        if (!dragActive.current) {
          if (dy < 4) return
          dragActive.current = true
          onDragActivated?.()
          document.body.style.cursor = 'grabbing'
          document.body.style.userSelect = 'none'
          setDragState({ draggedId: id, currentOrder })
        }

        const newOrder = calcNewOrder(id, moveEvent.clientY, currentOrder)
        latestOrderRef.current = newOrder
        setDragState(prev => (prev ? { ...prev, currentOrder: newOrder } : null))
      }

      const onUp = () => {
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
        document.removeEventListener('pointercancel', onUp)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''

        if (dragActive.current) finishDrag(id, currentOrder)

        dragActive.current = false
      }

      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
      document.addEventListener('pointercancel', onUp)
    },
    [calcNewOrder, canDrag, finishDrag, ids, onDragActivated],
  )

  const handleTouchStart = useCallback(
    (id: string, event: React.TouchEvent) => {
      if (!canDrag(id)) return

      touchMovedRef.current = false
      touchStartYRef.current = event.touches[0].clientY
      touchDragIdRef.current = null

      longPressTimer.current = setTimeout(() => {
        if (!touchMovedRef.current) {
          touchDragIdRef.current = id
          dragActive.current = true
          onDragActivated?.()
          const currentOrder = [...ids]
          latestOrderRef.current = currentOrder
          setDragState({ draggedId: id, currentOrder })
        }
      }, 400)
    },
    [canDrag, ids, onDragActivated],
  )

  const handleTouchMove = useCallback(
    (event: React.TouchEvent) => {
      const dy = Math.abs(event.touches[0].clientY - touchStartYRef.current)
      if (dy > 8) touchMovedRef.current = true

      if (longPressTimer.current && touchMovedRef.current && !touchDragIdRef.current) {
        clearTimeout(longPressTimer.current)
        longPressTimer.current = null
      }

      if (!touchDragIdRef.current) return

      event.stopPropagation()
      const touchY = event.touches[0].clientY
      const currentOrder = [...ids]
      const newOrder = calcNewOrder(touchDragIdRef.current, touchY, currentOrder)
      latestOrderRef.current = newOrder
      setDragState(prev => (prev ? { ...prev, currentOrder: newOrder } : null))
    },
    [calcNewOrder, ids],
  )

  const handleTouchEnd = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }

    const dragId = touchDragIdRef.current
    if (dragId) {
      finishDrag(dragId, [...ids])
    }

    touchDragIdRef.current = null
  }, [finishDrag, ids])

  useEffect(() => {
    return () => {
      if (longPressTimer.current) clearTimeout(longPressTimer.current)
    }
  }, [])

  return {
    draggedId,
    isDragging: !!dragState,
    displayOrder,
    handlePointerStart,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    registerRef,
  }
}

export function FolderRecentList({
  projects,
  serverId,
  embedded = false,
  sidebarDirectory,
  selectedSessionId,
  expandedProjectIds,
  onExpandedProjectIdsChange,
  onSelectProject,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onReorderProject,
  expandedChildSessionIds,
  inlineChildSessions,
  onSelectChildSession,
  pinnedSessions = [],
  unavailablePinnedEntries = [],
  isEditMode = false,
  selectedSessionIds,
  selectedProjectIds,
  onToggleSessionSelection,
  onToggleProjectSelection,
}: FolderRecentListProps) {
  const { t } = useTranslation(['chat', 'common'])
  const { preferTouchUi } = useInputCapabilities()
  const { sidebarFolderRecentsShowDiff } = useLayoutStore()
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteSession | null>(null)
  const allBusySessions = useBusySessions()
  const allNotifications = useNotifications()
  const projectById = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects])
  const { handleDragActivated, handleDragFinished } = useCollapseExpandedIdsOnDrag(
    expandedProjectIds,
    onExpandedProjectIdsChange,
  )

  // 当 projects 列表变化时，过滤掉已不存在的展开项 + 确保当前目录对应的 project 展开
  useEffect(() => {
    onExpandedProjectIdsChange(prev => {
      const reconciled = reconcileExpandedProjectIds(prev, projects, sidebarDirectory)
      return expandProjectId(reconciled, getCurrentProjectId(projects, sidebarDirectory))
    })
  }, [projects, sidebarDirectory, onExpandedProjectIdsChange])

  const handleToggleProject = useCallback(
    (projectId: string) => onExpandedProjectIdsChange(prev => toggleProjectId(prev, projectId)),
    [onExpandedProjectIdsChange],
  )

  const {
    draggedId,
    isDragging,
    displayOrder,
    handlePointerStart,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    registerRef,
  } = useReorderableList({
    ids: projects.map(project => project.id),
    canDrag: id => !!projectById.get(id)?.canReorder && !isEditMode,
    onCommit: (draggedId, targetId) => {
      const draggedProject = projectById.get(draggedId)
      const targetProject = projectById.get(targetId)
      if (!draggedProject?.canReorder || !targetProject?.canReorder) return
      onReorderProject(draggedProject.id, targetProject.id)
    },
    onDragActivated: handleDragActivated,
    onDragFinished: handleDragFinished,
  })

  const handleSelectDirectory = useCallback(
    (directory: string) => {
      onSelectProject(createDirectoryProject(directory))
    },
    [onSelectProject],
  )

  const folderStatusByProjectId = useMemo(() => {
    const map = new Map<string, FolderStatus>()

    for (const project of projects) {
      const isProjectExpanded = !isDragging && expandedProjectIds.includes(project.id)
      if (isProjectExpanded) continue

      const status = buildFolderStatus([project.worktree], allBusySessions, allNotifications, t)
      if (status) map.set(project.id, status)
    }

    return map
  }, [projects, expandedProjectIds, isDragging, allBusySessions, allNotifications, t])

  return (
    <>
      <div
        className={`custom-scrollbar select-none ${embedded ? '' : 'h-full overflow-y-auto px-1.5 py-1'}`}
      >
        {projects.length === 0 && pinnedSessions.length === 0 && unavailablePinnedEntries.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center text-text-400 opacity-70">
            <p className="text-[length:var(--fs-sm)] font-medium text-text-300">{t('sidebar.noProjectFoldersYet')}</p>
            <p className="mt-1 text-[length:var(--fs-xs)] text-text-400/70">{t('sidebar.addProjectDesc')}</p>
          </div>
        ) : (
          <div onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd}>
            {(pinnedSessions.length > 0 || unavailablePinnedEntries.length > 0) && (
              <PinnedFolderSection
                sessions={pinnedSessions}
                unavailableEntries={unavailablePinnedEntries}
                selectedSessionId={selectedSessionId}
                preferTouchUi={preferTouchUi}
                showSessionDiffStats={sidebarFolderRecentsShowDiff}
                onSelectSession={onSelectSession}
                onRenameSession={onRenameSession}
                onRequestDeleteSession={setPendingDelete}
                expandedChildSessionIds={expandedChildSessionIds}
                inlineChildSessions={inlineChildSessions}
                onSelectChildSession={onSelectChildSession}
                isEditMode={isEditMode}
                selectedSessionIds={selectedSessionIds}
                onToggleSessionSelection={onToggleSessionSelection}
              />
            )}
            {displayOrder.map((projectId, index) => {
              const project = projectById.get(projectId)
              if (!project) return null
              const isExpanded = !isDragging && expandedProjectIds.includes(project.id)
              const isProjectChecked = selectedProjectIds?.has(project.id) ?? false
              const prevId = index > 0 ? displayOrder[index - 1] : null
              const nextId = index < displayOrder.length - 1 ? displayOrder[index + 1] : null
              const nextProjectChecked = !!nextId && (selectedProjectIds?.has(nextId) ?? false)
              // 折叠时：和相邻文件夹拼接；展开时：和首条 session 的拼接在 section 内部处理
              const prevExpanded =
                !!prevId && !isDragging && expandedProjectIds.includes(prevId)
              const projectCheckedPrev =
                isEditMode &&
                isProjectChecked &&
                !!prevId &&
                !prevExpanded &&
                (selectedProjectIds?.has(prevId) ?? false)
              const projectCheckedNext =
                isEditMode &&
                isProjectChecked &&
                !!nextId &&
                !isExpanded &&
                nextProjectChecked
              return (
                <FolderRecentSection
                  key={project.id}
                  project={project}
                  serverId={serverId}
                  isExpanded={isExpanded}
                  folderStatus={folderStatusByProjectId.get(project.id) ?? null}
                  preferTouchUi={preferTouchUi}
                  showSessionDiffStats={sidebarFolderRecentsShowDiff}
                  selectedSessionId={selectedSessionId}
                  onSelectProject={() => handleSelectDirectory(project.worktree)}
                  onToggle={() => handleToggleProject(project.id)}
                  onSelectSession={onSelectSession}
                  onRenameSession={onRenameSession}
                  onRequestDeleteSession={setPendingDelete}
                  expandedChildSessionIds={expandedChildSessionIds}
                  inlineChildSessions={inlineChildSessions}
                  onSelectChildSession={onSelectChildSession}
                  // 拖拽
                  canDrag={!!project.canReorder && !isEditMode}
                  isDragged={draggedId === project.id}
                  onDragStart={e => handlePointerStart(project.id, e)}
                  onTouchDragStart={e => handleTouchStart(project.id, e)}
                  registerRef={el => registerRef(project.id, el)}
                  // 编辑模式
                  isEditMode={isEditMode}
                  isProjectChecked={isProjectChecked}
                  projectCheckedPrev={projectCheckedPrev}
                  projectCheckedNext={projectCheckedNext}
                  nextProjectChecked={isEditMode && nextProjectChecked}
                  onToggleProjectCheck={
                    onToggleProjectSelection ? options => onToggleProjectSelection(project.id, options) : undefined
                  }
                  selectedSessionIds={selectedSessionIds}
                  onToggleSessionSelection={onToggleSessionSelection}
                />
              )
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={!!pendingDelete}
        onClose={() => setPendingDelete(null)}
        onConfirm={async () => {
          if (pendingDelete) {
            await onDeleteSession(pendingDelete.session)
            pendingDelete.removeLocal()
          }
          setPendingDelete(null)
        }}
        title={t('sidebar.deleteChat')}
        description={t('sidebar.deleteChatConfirm')}
        confirmText={t('common:delete')}
        variant="danger"
      />
    </>
  )
}

// ============================================
// Folder Section
// ============================================

interface PinnedFolderSectionProps {
  sessions: ApiSession[]
  unavailableEntries: PinnedSessionEntry[]
  selectedSessionId: string | null
  preferTouchUi: boolean
  showSessionDiffStats: boolean
  onSelectSession: (session: ApiSession) => void
  onRenameSession: (session: ApiSession, newTitle: string) => Promise<void>
  onRequestDeleteSession: (pending: PendingDeleteSession) => void
  expandedChildSessionIds?: Set<string>
  inlineChildSessions?: Map<string, ApiSession[]>
  onSelectChildSession?: (session: ApiSession) => void
  isEditMode?: boolean
  selectedSessionIds?: Set<string>
  onToggleSessionSelection?: (sessionId: string, options?: { shiftKey?: boolean }) => void
}

function PinnedFolderSection({
  sessions,
  unavailableEntries,
  selectedSessionId,
  preferTouchUi,
  showSessionDiffStats,
  onSelectSession,
  onRenameSession,
  onRequestDeleteSession,
  expandedChildSessionIds,
  inlineChildSessions,
  onSelectChildSession,
  isEditMode,
  selectedSessionIds,
  onToggleSessionSelection,
}: PinnedFolderSectionProps) {
  const { t } = useTranslation(['commands', 'chat'])
  const [isExpanded, setIsExpanded] = useState(true)

  return (
    <div className="relative transition-all duration-150 group/folder">
      <div className="relative flex w-full items-center rounded-md hover:bg-bg-200/40 transition-colors duration-150 select-none">
        <button
          onClick={() => setIsExpanded(value => !value)}
          className="flex flex-1 min-w-0 items-center gap-2 pl-2 pr-2 py-1.5 text-left cursor-default select-none"
          title={t('sessions.pinned')}
        >
          <span className="size-5 shrink-0 flex items-center justify-center">
            <PinIcon size={15} className="text-accent-main-100" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[length:var(--fs-sm)] font-medium text-text-300">
            {t('sessions.pinned')}
          </span>
        </button>
      </div>

      <ExpandableSection show={isExpanded}>
        <div onTouchStart={e => e.stopPropagation()}>
          {sessions.map((session, index) => {
            const isChecked = selectedSessionIds?.has(session.id) ?? false
            const prevChecked =
              isEditMode && index > 0 && (selectedSessionIds?.has(sessions[index - 1].id) ?? false)
            const nextChecked =
              isEditMode &&
              index < sessions.length - 1 &&
              (selectedSessionIds?.has(sessions[index + 1].id) ?? false)
            return (
            <div key={session.id}>
              <SessionListItem
                session={session}
                isSelected={!!selectedSessionId && session.id === splitSessionKey(selectedSessionId).sessionId}
                onSelect={() => onSelectSession(session)}
                onRename={newTitle => onRenameSession(session, newTitle)}
                onDelete={() => onRequestDeleteSession({ session, removeLocal: () => {} })}
                preferTouchUi={preferTouchUi}
                density="minimal"
                showStats={showSessionDiffStats}
                showDirectory={false}
                isEditMode={isEditMode}
                isChecked={isChecked}
                checkedPrev={prevChecked}
                checkedNext={nextChecked}
                onToggleCheck={
                  onToggleSessionSelection ? options => onToggleSessionSelection(session.id, options) : undefined
                }
              />
              {onSelectChildSession &&
                (expandedChildSessionIds?.has(session.id) || inlineChildSessions?.has(session.id)) && (
                  <SessionChildrenSlot
                    parentSession={session}
                    selectedSessionId={selectedSessionId}
                    fetchAll={expandedChildSessionIds?.has(session.id)}
                    children={inlineChildSessions?.get(session.id)}
                    onSelect={onSelectChildSession}
                    isEditMode={isEditMode}
                    selectedSessionIds={selectedSessionIds}
                    onToggleSessionSelection={onToggleSessionSelection}
                  />
                )}
              <SessionShellsSlot parentSession={session} />
            </div>
            )
          })}
          {unavailableEntries.map(entry => (
            <UnavailablePinnedSessionItem key={entry.sessionId} entry={entry} preferTouchUi={preferTouchUi} />
          ))}
        </div>
      </ExpandableSection>
    </div>
  )
}

function UnavailablePinnedSessionItem({
  entry,
  preferTouchUi = false,
}: {
  entry: PinnedSessionEntry
  preferTouchUi?: boolean
}) {
  const { t } = useTranslation(['commands'])
  const title = entry.title || entry.sessionId.slice(0, 12) + '...'

  // 触屏没有 hover：和普通会话行一样长按显示取消置顶按钮（issue #177）
  const [showActions, setShowActions] = useState(false)
  const itemRef = useRef<HTMLDivElement>(null)
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const touchMoved = useRef(false)

  const handleTouchStart = () => {
    if (!preferTouchUi) return
    touchMoved.current = false
    longPressTimer.current = setTimeout(() => {
      if (!touchMoved.current) setShowActions(true)
    }, 500)
  }
  const handleTouchMove = () => {
    if (!preferTouchUi) return
    touchMoved.current = true
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
  }
  const handleTouchEnd = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
  }

  useEffect(() => {
    if (!showActions) return
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (itemRef.current && !itemRef.current.contains(e.target as Node)) {
        setShowActions(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('touchstart', handleClickOutside)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('touchstart', handleClickOutside)
    }
  }, [showActions])

  useEffect(() => {
    return () => {
      if (longPressTimer.current) clearTimeout(longPressTimer.current)
    }
  }, [])

  const actionsVisible = preferTouchUi && showActions

  // 对齐 minimal SessionListItem：单行布局，只把文字改灰
  return (
    <div
      ref={itemRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onClick={() => {
        if (showActions) setShowActions(false)
      }}
      className="group relative flex items-center gap-2 px-2 py-1.5 select-none text-text-500"
    >
      <span className="relative shrink-0 flex items-center justify-center size-5" />
      <div
        className={`flex min-w-0 flex-1 items-center gap-1.5 pr-0 ${
          preferTouchUi ? (actionsVisible ? 'pr-8' : '') : 'group-hover:pr-8 transition-[padding] duration-200'
        }`}
      >
        <span className="min-w-0 flex-1 truncate text-[length:var(--fs-sm)] text-text-500" title={title}>
          {title}
        </span>
        <span
          className={`shrink-0 text-[length:var(--fs-xxs)] text-text-500 ${
            preferTouchUi ? (actionsVisible ? 'hidden' : '') : 'group-hover:hidden'
          }`}
        >
          {t('sessions.unavailable')}
        </span>
      </div>
      <button
        type="button"
        onClick={() => pinnedSessionsStore.unpin(entry.sessionId)}
        className={`absolute right-2 z-10 p-1 rounded text-accent-main-100 hover:text-accent-main-200 transition-opacity ${
          preferTouchUi ? (actionsVisible ? 'opacity-100' : 'hidden') : 'opacity-0 group-hover:opacity-100'
        }`}
        title={t('sessions.unpin')}
        aria-label={t('sessions.unpin')}
      >
        <PinIcon className="w-3 h-3" />
      </button>
    </div>
  )
}

interface FolderRecentSectionProps {
  project: FolderRecentProject
  /** 数据服务器（多服务器模式；缺省用活动服务器） */
  serverId?: string
  isExpanded: boolean
  folderStatus: FolderStatus | null
  preferTouchUi: boolean
  showSessionDiffStats: boolean
  selectedSessionId: string | null
  onSelectProject: () => void
  onToggle: () => void
  onSelectSession: (session: ApiSession) => void
  onRenameSession: (session: ApiSession, newTitle: string) => Promise<void>
  onRequestDeleteSession: (pending: PendingDeleteSession) => void
  expandedChildSessionIds?: Set<string>
  inlineChildSessions?: Map<string, ApiSession[]>
  onSelectChildSession?: (session: ApiSession) => void
  // 拖拽
  canDrag: boolean
  isDragged: boolean
  onDragStart: (e: React.PointerEvent) => void
  onTouchDragStart: (e: React.TouchEvent) => void
  registerRef: (el: HTMLDivElement | null) => void
  // ---- 编辑模式 ----
  isEditMode?: boolean
  isProjectChecked?: boolean
  /** 上一项也选中时，去掉上圆角 */
  projectCheckedPrev?: boolean
  /** 下一项也选中时，去掉下圆角（折叠时连下一个文件夹） */
  projectCheckedNext?: boolean
  /** 下一个文件夹已选中：展开时最后一条 session 可与其拼接 */
  nextProjectChecked?: boolean
  onToggleProjectCheck?: (options?: { shiftKey?: boolean }) => void
  selectedSessionIds?: Set<string>
  onToggleSessionSelection?: (sessionId: string, options?: { shiftKey?: boolean }) => void
}

function FolderRecentSection({
  project,
  serverId,
  isExpanded,
  folderStatus,
  preferTouchUi,
  showSessionDiffStats,
  selectedSessionId,
  onSelectProject,
  onToggle,
  onSelectSession,
  onRenameSession,
  onRequestDeleteSession,
  expandedChildSessionIds,
  inlineChildSessions,
  onSelectChildSession,
  canDrag,
  isDragged,
  onDragStart,
  onTouchDragStart,
  registerRef,
  isEditMode = false,
  isProjectChecked = false,
  projectCheckedPrev = false,
  projectCheckedNext = false,
  nextProjectChecked = false,
  onToggleProjectCheck,
  selectedSessionIds,
  onToggleSessionSelection,
}: FolderRecentSectionProps) {
  const { t } = useTranslation(['chat', 'common'])
  const { ref: inViewRef, inView } = useInView({ rootMargin: '200px 0px', triggerOnce: true })
  const [hasActivated, setHasActivated] = useState(false)
  const shouldRenderBody = useDelayedRender(isExpanded)
  const folderFallbackName = getDirectoryName(project.worktree) || project.worktree

  useEffect(() => {
    if (isExpanded && inView) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 延迟加载闸门，只从 false→true
      setHasActivated(true)
    }
  }, [isExpanded, inView])

  const {
    sessions,
    isLoading,
    isLoadingMore,
    hasMore,
    error,
    loadMore,
    refresh,
    patchLocalSession,
    removeLocalSession,
  } = useSessions({
    directory: project.worktree,
    pageSize: DIRECTORY_PAGE_SIZE,
    enabled: hasActivated,
    serverId,
  })
  const pinnedEntries = useSyncExternalStore(
    pinnedSessionsStore.subscribe,
    pinnedSessionsStore.getSnapshot,
    pinnedSessionsStore.getSnapshot,
  )
  const visibleSessions = useMemo(() => {
    const pinnedSet = new Set(pinnedEntries.map(entry => entry.sessionId))
    return sessions.filter(session => !pinnedSet.has(session.id))
  }, [pinnedEntries, sessions])

  const handleRename = useCallback(
    async (sessionId: string, newTitle: string) => {
      const session = sessions.find(item => item.id === sessionId)
      if (!session) return
      await onRenameSession(session, newTitle)
      patchLocalSession(sessionId, { title: newTitle })
    },
    [sessions, onRenameSession, patchLocalSession],
  )

  const handleDelete = useCallback(
    (sessionId: string) => {
      const session = sessions.find(item => item.id === sessionId)
      if (!session) return
      onRequestDeleteSession({
        session,
        removeLocal: () => removeLocalSession(sessionId),
      })
    },
    [sessions, onRequestDeleteSession, removeLocalSession],
  )

  const projectName = project.name || folderFallbackName
  const FolderDisplayIcon = project.id === 'global' ? GlobeIcon : isExpanded ? FolderOpenIcon : FolderIcon

  // 展开时：文件夹与首条 session 可拼成连续选中块
  const firstVisibleSessionChecked =
    isEditMode && isExpanded && visibleSessions.length > 0 && (selectedSessionIds?.has(visibleSessions[0].id) ?? false)
  const folderCheckedNext = projectCheckedNext || firstVisibleSessionChecked

  return (
    <div ref={inViewRef}>
      <div
        ref={registerRef}
        onTouchStart={canDrag ? onTouchDragStart : undefined}
        className={`relative transition-all duration-150 group/folder ${
          isDragged
            ? 'z-10 shadow-lg shadow-black/20 ring-1 ring-inset ring-accent-main-100/30 rounded-md bg-bg-100'
            : ''
        }`}
      >
        {/* 文件夹行 — 选中用圆角底，连续选中拼成一条 */}
        <div
          className={`relative flex w-full items-center transition-colors duration-150 select-none ${getSelectionRoundClass(
            isEditMode && isProjectChecked,
            projectCheckedPrev,
            folderCheckedNext,
            'md',
          )} ${
            isEditMode && isProjectChecked
              ? 'bg-bg-200/80'
              : 'hover:bg-bg-200/40'
          }`}
          {...(isEditMode
            ? {
                'data-selection-kind': 'project' as const,
                'data-selection-id': project.id,
                'aria-selected': isProjectChecked,
              }
            : {})}
        >
          <button
            type="button"
            onMouseDown={e => {
              if (!isEditMode) return
              e.preventDefault()
              window.getSelection()?.removeAllRanges()
            }}
            onClick={e => {
              if (isEditMode) {
                // 管理模式：点文件夹 = 选中；Shift 点可范围选
                onToggleProjectCheck?.({ shiftKey: e.shiftKey })
                return
              }
              onSelectProject()
              onToggle()
            }}
            className="flex flex-1 min-w-0 items-center gap-2 pl-2 pr-2 py-1.5 text-left cursor-default select-none"
            title={project.worktree}
          >
            <span className="size-5 shrink-0 flex items-center justify-center">
              <FolderDisplayIcon size={15} className="text-text-400" />
            </span>
            <span
              className={`min-w-0 flex-1 truncate text-[length:var(--fs-sm)] font-medium ${
                isEditMode && isProjectChecked ? 'text-text-100' : 'text-text-300'
              }`}
            >
              {projectName}
            </span>
            {folderStatus && (
              <span
                className="relative shrink-0 flex items-center justify-center w-3 h-3"
                title={folderStatus.count ? `${folderStatus.label} (${folderStatus.count})` : folderStatus.label}
              >
                <span className={`absolute w-1.5 h-1.5 rounded-full ${folderStatus.dot}`} />
                {folderStatus.pulse && (
                  <span className={`absolute w-1.5 h-1.5 rounded-full ${folderStatus.dot} animate-ping opacity-50`} />
                )}
              </span>
            )}
          </button>
          {/* 管理模式下保留展开/收起，否则选不了内部会话 */}
          {isEditMode && (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation()
                onToggle()
              }}
              className="shrink-0 flex items-center justify-center w-6 h-6 mr-1 rounded-md text-text-500 hover:text-text-200 hover:bg-bg-300/50 transition-colors"
              title={isExpanded ? t('common:collapse', { defaultValue: 'Collapse' }) : t('common:expand', { defaultValue: 'Expand' })}
              aria-expanded={isExpanded}
            >
              <ChevronDownIcon
                size={12}
                className={`transition-transform duration-150 ${isExpanded ? '' : '-rotate-90'}`}
              />
            </button>
          )}
          {/* 拖拽把手 — 默认 w-0 隐藏，hover 时 w-5 展开挤压圆点 */}
          {canDrag && (
            <span
              data-drag-handle
              onPointerDown={onDragStart}
              className="shrink-0 flex items-center justify-center w-0 group-hover/folder:w-5 overflow-hidden cursor-grab active:cursor-grabbing text-text-500 opacity-0 group-hover/folder:opacity-60 hover:!opacity-100 transition-all duration-150 touch-none"
              title={t('sidebar.dragToReorder', { defaultValue: 'Drag to reorder' })}
            >
              <GripVerticalIcon size={12} />
            </span>
          )}
        </div>

        {/* Session 列表 */}
        <ExpandableSection show={isExpanded}>
          {shouldRenderBody && (
            <div onTouchStart={e => e.stopPropagation()}>
              {!hasActivated || isLoading ? (
                // 与 minimal SessionListItem 对齐：状态点占位 + spinner 落在标题文字区
                <div className="flex items-center gap-2 px-2 py-1.5" aria-busy="true">
                  <span className="size-5 shrink-0" aria-hidden="true" />
                  <SpinnerIcon size={12} className="animate-spin text-text-400" />
                </div>
              ) : visibleSessions.length === 0 ? (
                error ? (
                  <button
                    type="button"
                    onClick={() => void refresh()}
                    className="px-2 py-1 text-[length:var(--fs-xs)] text-danger-100 hover:text-danger-200 text-left"
                  >
                    {t('sidebar.loadFailed')}
                  </button>
                ) : (
                  <div className="px-2 py-1 text-[length:var(--fs-xs)] text-text-400/50">
                    {t('sidebar.noChatsInFolder')}
                  </div>
                )
              ) : (
                <>
                  {visibleSessions.map((session, index) => {
                    const isChecked = selectedSessionIds?.has(session.id) ?? false
                    // 上：前一条 session，或（首条时）父文件夹已选中
                    const prevChecked =
                      isEditMode &&
                      (index > 0
                        ? (selectedSessionIds?.has(visibleSessions[index - 1].id) ?? false)
                        : isProjectChecked)
                    // 下：下一条 session，或（末条时）下一个文件夹已选中
                    const nextChecked =
                      isEditMode &&
                      (index < visibleSessions.length - 1
                        ? (selectedSessionIds?.has(visibleSessions[index + 1].id) ?? false)
                        : nextProjectChecked)
                    return (
                    <div key={session.id}>
                      <SessionListItem
                        session={session}
                        activeSessionKey={serverId ? `${serverId}::${session.id}` : undefined}
                        isSelected={!!selectedSessionId && session.id === splitSessionKey(selectedSessionId).sessionId}
                        onSelect={() => onSelectSession(session)}
                        onRename={newTitle => handleRename(session.id, newTitle)}
                        onDelete={() => handleDelete(session.id)}
                        preferTouchUi={preferTouchUi}
                        density="minimal"
                        showStats={showSessionDiffStats}
                        showDirectory={false}
                        isEditMode={isEditMode}
                        isChecked={isChecked}
                        checkedPrev={prevChecked}
                        checkedNext={nextChecked}
                        onToggleCheck={
                          onToggleSessionSelection
                            ? options => onToggleSessionSelection(session.id, options)
                            : undefined
                        }
                      />
                      {onSelectChildSession &&
                        (expandedChildSessionIds?.has(session.id) || inlineChildSessions?.has(session.id)) && (
                          <SessionChildrenSlot
                            parentSession={session}
                            serverId={serverId}
                            selectedSessionId={selectedSessionId}
                            fetchAll={expandedChildSessionIds?.has(session.id)}
                            children={inlineChildSessions?.get(session.id)}
                            onSelect={onSelectChildSession}
                            isEditMode={isEditMode}
                            selectedSessionIds={selectedSessionIds}
                            onToggleSessionSelection={onToggleSessionSelection}
                          />
                        )}
                      <SessionShellsSlot parentSession={session} serverId={serverId} />
                    </div>
                    )
                  })}

                  {/* 刷新失败：有旧数据也必须露出失败态（可点重试），并让位给重试入口而不是「显示更多」 */}
                  {error ? (
                    <button
                      type="button"
                      onClick={() => void refresh()}
                      className="px-2 py-1 text-[length:var(--fs-xs)] text-danger-100 hover:text-danger-200 text-left"
                    >
                      {t('sidebar.loadFailed')}
                    </button>
                  ) : (
                    hasMore && (
                      <button
                        onClick={() => void loadMore()}
                        disabled={isLoadingMore}
                        aria-busy={isLoadingMore}
                        aria-label={isLoadingMore ? t('common:loadingMore') : t('sidebar.showMoreChats')}
                        className="group w-full rounded-md px-2 py-1.5 text-[length:var(--fs-xs)] text-text-400/85 transition-colors hover:text-text-200 disabled:cursor-default disabled:opacity-70"
                      >
                        <span className="flex items-center justify-center">
                          <span className="relative inline-flex shrink-0 items-center gap-1.5 font-medium">
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-full top-1/2 mr-2 h-px w-6 -translate-y-1/2 bg-text-600/35 transition-colors group-hover:bg-text-500/55"
                            />
                            <span>{t('sidebar.showMoreChats')}</span>
                            {isLoadingMore ? (
                              <SpinnerIcon size={12} className="animate-spin text-text-400" />
                            ) : (
                              <ChevronDownIcon
                                size={12}
                                className="text-text-400/90 transition-colors group-hover:text-text-200"
                              />
                            )}
                          </span>
                        </span>
                      </button>
                    )
                  )}
                </>
              )}
            </div>
          )}
        </ExpandableSection>
      </div>
    </div>
  )
}
