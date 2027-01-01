// ============================================
// SessionMoveDialog — 把会话移动到其他目录 / worktree
//
// 对应官方 session/timeline/session-workspace-menu.tsx：
//   - 目标列表 = 项目根（本地）+ 现有 worktree
//   - 会话运行中禁止移动（blocked while running），由入口是否可点判定
//   - 成功后服务端发 session.moved，各列表据此增删
//
// 入口在 Header 的会话标题菜单里；这里只负责弹窗本体。
// ============================================

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderIcon, GitWorktreeIcon, SpinnerIcon } from '../../components/Icons'
import { Button, Dialog } from '../../components/ui'
import { getCurrentProject, getPath, getProjects, moveSession } from '../../api/client'
import { listWorktreeEntries, createWorktree } from '../../api/worktree'
import { isSameDirectory, normalizeToForwardSlash } from '../../utils'
import { isLocationNotFoundError } from '../../utils/sessionErrors'
import { unwrapErrorMessage } from '../../utils/errorMessage'
import { notificationStore } from '../../store/notificationStore'
import type { ApiProject } from '../../api'

interface SessionMoveDialogProps {
  isOpen: boolean
  onClose: () => void
  /** 会话 id（可为 scoped key） */
  sessionId: string
  /** 会话当前所在目录 */
  directory: string
  /**
   * 会话所属项目。目录已经缺失时 getCurrentProject(缺失目录) 会直接失败，
   * 恢复入口从会话信息拿到 projectID 后传进来，就能列出项目根与已有 worktree。
   */
  projectID?: string
  /** 会话所在服务器；缺省沿用当前活动服务器。 */
  serverId?: string
  /** 允许输入任意目录路径（目录缺失恢复入口使用）。 */
  allowCustomPath?: boolean
  /** 成功移动后的回调（Header 不需要；恢复面板据此刷新会话）。 */
  onMoved?: (destination: string) => void
}

interface MoveTarget {
  directory: string
  label: string
  kind: 'local' | 'worktree'
}

function describeError(error: unknown): string {
  if (error instanceof Error) return unwrapErrorMessage(error.message)
  if (typeof error === 'string') return error
  return ''
}

export function SessionMoveDialog({
  isOpen,
  onClose,
  sessionId,
  directory,
  projectID,
  serverId,
  allowCustomPath = false,
  onMoved,
}: SessionMoveDialogProps) {
  const { t } = useTranslation(['chat', 'common'])
  const [loading, setLoading] = useState(false)
  /** 正在移入的目标目录（行内 spinner，同时禁用其它行） */
  const [movingTo, setMovingTo] = useState<string | null>(null)
  const [targets, setTargets] = useState<MoveTarget[]>([])
  const [resolvedProjectID, setResolvedProjectID] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)
  const [customPath, setCustomPath] = useState('')
  const [validatingPath, setValidatingPath] = useState(false)

  const loadTargets = useCallback(async () => {
    setLoading(true)
    try {
      // projectID 已知时只用 project.list 找到项目实体；不要用缺失目录再走
      // location.get，否则恢复入口拿不到项目根 / worktree 列表。
      let project: ApiProject | undefined
      if (projectID) {
        const projects = await getProjects(undefined, serverId)
        project = projects.find(candidate => candidate.id === projectID)
      } else {
        project = await getCurrentProject(directory || undefined, serverId)
      }
      if (!project) {
        setTargets([])
        setResolvedProjectID(null)
        return
      }
      setResolvedProjectID(project.id)
      const root = normalizeToForwardSlash(project.canonical)
      const current = normalizeToForwardSlash(directory)
      const entries = await listWorktreeEntries(project.id, serverId)
      const list: MoveTarget[] = []
      // 本地（项目根）：当前不在根时才列出（官方同款）
      if (!isSameDirectory(root, current)) {
        list.push({ directory: root, label: t('chat:sessionMove.local'), kind: 'local' })
      }
      for (const entry of entries) {
        const dir = normalizeToForwardSlash(entry.directory)
        if (isSameDirectory(dir, current) || isSameDirectory(dir, root)) continue
        list.push({ directory: dir, label: dir.split('/').filter(Boolean).pop() ?? dir, kind: 'worktree' })
      }
      setTargets(list)
    } catch {
      setTargets([])
      setResolvedProjectID(null)
    } finally {
      setLoading(false)
    }
  }, [directory, projectID, serverId, t])

  // 打开时拉一次目标列表；关闭时清掉残留的在途状态
  useEffect(() => {
    if (!isOpen) {
      setMovingTo(null)
      setCreating(false)
      setNewName('')
      setCustomPath('')
      return
    }
    void loadTargets()
  }, [isOpen, loadTargets])

  const handleMove = async (destination: string): Promise<boolean> => {
    if (movingTo) return false
    setMovingTo(destination)
    try {
      await moveSession(sessionId, destination, serverId)
      onClose()
      onMoved?.(destination)
      // 列表增删由 session.moved 事件驱动（useSessions）
      return true
    } catch (e) {
      notificationStore.showToast('error', t('chat:sessionMove.failed'), describeError(e))
      return false
    } finally {
      setMovingTo(null)
    }
  }

  const handleCreateAndMove = async () => {
    const name = newName.trim()
    if (!name || !resolvedProjectID || creating) return
    setCreating(true)
    try {
      const wt = await createWorktree({ projectID: resolvedProjectID, name }, serverId)
      setNewName('')
      await handleMove(normalizeToForwardSlash(wt.directory))
    } catch (e) {
      notificationStore.showToast('error', t('chat:sessionMove.failed'), describeError(e))
    } finally {
      setCreating(false)
    }
  }

  const handleCustomMove = async () => {
    const typed = customPath.trim()
    if (!typed || movingTo || creating || validatingPath) return
    const destination = normalizeToForwardSlash(typed)
    // 先让服务器解析一次目标目录：不存在的路径会返回 LocationNotFoundError，
    // 避免 session.move 之后才发现目标不可用。
    setValidatingPath(true)
    try {
      await getPath(destination, serverId)
    } catch (e) {
      notificationStore.showToast(
        'error',
        t(isLocationNotFoundError(e) ? 'chat:sessionMove.invalidDirectory' : 'chat:sessionMove.failed'),
        describeError(e),
      )
      return
    } finally {
      setValidatingPath(false)
    }
    if (await handleMove(destination)) setCustomPath('')
  }

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={t('chat:sessionMove.title')} width={480}>
      <div className="flex flex-col gap-4">
        {/* 目标列表：项目根 + 现有 worktree */}
        <div className="flex flex-col gap-1">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-6 text-text-400">
              <SpinnerIcon size={14} className="animate-spin" />
            </div>
          ) : targets.length === 0 ? (
            <div className="py-4 text-center text-[length:var(--fs-base)] text-text-400">
              {t('chat:sessionMove.empty')}
            </div>
          ) : (
            targets.map(target => (
              <button
                key={target.directory}
                type="button"
                disabled={movingTo !== null || creating}
                onClick={() => void handleMove(target.directory)}
                className="group flex w-full items-center gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-bg-100/60 transition-colors disabled:opacity-50"
              >
                {target.kind === 'worktree' ? (
                  <GitWorktreeIcon size={16} className="shrink-0 text-text-400 group-hover:text-text-200" />
                ) : (
                  <FolderIcon size={16} className="shrink-0 text-text-400 group-hover:text-text-200" />
                )}
                <span className="flex-1 min-w-0">
                  <span className="block text-[length:var(--fs-base)] text-text-100 truncate">{target.label}</span>
                  <span className="block text-[length:var(--fs-xs)] text-text-400 truncate" title={target.directory}>
                    {target.directory}
                  </span>
                </span>
                {movingTo === target.directory && <SpinnerIcon size={14} className="shrink-0 animate-spin text-text-400" />}
              </button>
            ))
          )}
        </div>

        {/* 新建 worktree 并移入（官方菜单的 "create" 项） */}
        {resolvedProjectID && (
          <div className="border-t border-border-100/50 pt-4">
            <div className="mb-2 text-[length:var(--fs-sm)] text-text-400">{t('chat:sessionMove.newWorktreeSection')}</div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleCreateAndMove()
                  }
                }}
                placeholder={t('chat:sessionMove.newWorktreePlaceholder')}
                disabled={creating || movingTo !== null}
                className="flex-1 min-w-0 bg-bg-000 border border-border-200 rounded-lg px-3 py-2 text-[length:var(--fs-base)] text-text-100 placeholder:text-text-400/60 focus:outline-none focus:border-accent-main-100/50"
              />
              <Button
                onClick={() => void handleCreateAndMove()}
                disabled={!newName.trim() || creating || movingTo !== null}
                isLoading={creating}
                className="shrink-0"
              >
                {t('chat:sessionMove.newWorktree')}
              </Button>
            </div>
          </div>
        )}

        {/* 任意目录：目录缺失恢复时项目根可能也在同一缺失目录下，仍可直接指定新目录 */}
        {allowCustomPath && (
          <div className="border-t border-border-100/50 pt-4">
            <div className="mb-2 text-[length:var(--fs-sm)] text-text-400">
              {t('chat:sessionMove.customDirectorySection')}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={customPath}
                onChange={e => setCustomPath(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleCustomMove()
                  }
                }}
                placeholder={t('chat:sessionMove.customDirectoryPlaceholder')}
                aria-label={t('chat:sessionMove.customDirectorySection')}
                disabled={creating || movingTo !== null || validatingPath}
                className="flex-1 min-w-0 bg-bg-000 border border-border-200 rounded-lg px-3 py-2 text-[length:var(--fs-base)] text-text-100 placeholder:text-text-400/60 focus:outline-none focus:border-accent-main-100/50"
              />
              <Button
                onClick={() => void handleCustomMove()}
                disabled={!customPath.trim() || creating || movingTo !== null}
                isLoading={validatingPath || movingTo === normalizeToForwardSlash(customPath.trim())}
                className="shrink-0"
              >
                {t('chat:sessionMove.moveHere')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  )
}
