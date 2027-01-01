// ============================================
// LocationMissingPanel — 会话目录缺失时的输入区替代面板
//
// 官方 app 的 location-missing 同款思路：只有服务器明确返回
// LocationNotFoundError（会话自己的 Location）才显示，让用户把会话
// 移到项目根 / 现有 worktree / 新 worktree / 任意目录继续工作。
// 面板不丢弃会话历史，移动成功后由 ChatPane 刷新当前会话。
// ============================================

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircleIcon, FolderIcon } from '../../components/Icons'
import { Button } from '../../components/ui'
import { getSession } from '../../api'
import { sessionInfoCache } from '../../store/sessionInfoCache'
import type { Session } from '../../types/api/session'
import { SessionMoveDialog } from './SessionMoveDialog'

interface LocationMissingPanelProps {
  /** 路由里的会话 key（服务器作用域） */
  sessionId: string
  serverId: string
  /** 缺失的目录（LocationNotFoundError.location.directory，可能为空） */
  directory: string
  /** 会话已移动到新目录后回调 */
  onMoved: (destination: string) => void
}

export function LocationMissingPanel({ sessionId, serverId, directory, onMoved }: LocationMissingPanelProps) {
  const { t } = useTranslation(['chat', 'common'])
  const [session, setSession] = useState<Session | null>(
    () => sessionInfoCache.get(serverId, sessionId) ?? null,
  )
  const [dialogOpen, setDialogOpen] = useState(false)

  // projectID 只用于列出项目根 / worktree；即使读取失败，仍可在弹窗里输入任意目录恢复。
  useEffect(() => {
    if (session) return
    let cancelled = false
    getSession(sessionId, undefined, serverId)
      .then(info => {
        if (!cancelled) setSession(info)
      })
      .catch(() => {
        // 保留面板可用：仍可通过手动输入目录移动会话。
      })
    return () => {
      cancelled = true
    }
  }, [session, sessionId, serverId])

  const displayDirectory = directory || session?.location?.directory || ''

  return (
    <div className="w-full pointer-events-auto">
      <div
        className="mx-auto max-w-[min(100%,var(--oc-chat-input-width,48rem))] px-4"
        style={{ paddingBottom: 'max(1rem, var(--safe-area-inset-bottom, 0px))' }}
      >
        <div
          role="alert"
          data-location-missing={sessionId}
          className="rounded-2xl border border-warning-100/30 bg-bg-000/95 p-4 shadow-sm"
        >
          <div className="flex items-start gap-3">
            <AlertCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-warning-100" />
            <div className="min-w-0 flex-1">
              <h2 className="text-[length:var(--fs-base)] font-medium text-text-100">
                {t('chat:sessionLocation.unavailable')}
              </h2>
              <p className="mt-1 text-[length:var(--fs-sm)] text-text-400">
                {t('chat:sessionLocation.description')}
              </p>
              {displayDirectory && (
                <p
                  className="mt-2 flex items-center gap-1.5 rounded-md bg-bg-100 px-2 py-1.5 font-mono text-[length:var(--fs-xs)] text-text-300"
                  title={displayDirectory}
                >
                  <FolderIcon className="h-3.5 w-3.5 shrink-0 text-text-400" />
                  <span className="truncate">{displayDirectory}</span>
                </p>
              )}
              <div className="mt-3">
                <Button size="sm" onClick={() => setDialogOpen(true)}>
                  {t('chat:sessionLocation.chooseDirectory')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <SessionMoveDialog
        isOpen={dialogOpen}
        onClose={() => setDialogOpen(false)}
        sessionId={sessionId}
        serverId={serverId}
        directory={displayDirectory}
        projectID={session?.projectID}
        allowCustomPath
        onMoved={onMoved}
      />
    </div>
  )
}

