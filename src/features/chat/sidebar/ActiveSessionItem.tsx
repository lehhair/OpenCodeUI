import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ActiveSessionEntry } from '../../../store/activeSessionStore'
import type { ApiSession } from '../../../api'
import { startInternalDrag } from '../../../lib/internalDragCore'
import { splitSessionKey } from '../../../utils/sessionKey'
import { StopIcon } from '../../../components/Icons'

interface ActiveSessionItemProps {
  entry: ActiveSessionEntry
  /** 从 sessions 列表或 API 拉取到的完整 session 对象 */
  resolvedSession?: ApiSession
  isSelected: boolean
  onSelect: (session: ApiSession) => void
  /** 运行中的子代理可直接停止，不必先打开会话 */
  onStop?: (entry: ActiveSessionEntry) => Promise<void> | void
}

export function ActiveSessionItem({ entry, resolvedSession, isSelected, onSelect, onStop }: ActiveSessionItemProps) {
  const { t } = useTranslation(['chat', 'common'])
  const isRetry = entry.status.type === 'retry'
  const pending = entry.pendingAction
  // 标题优先从 resolvedSession 取，然后 fallback 到 entry.title（sessionMeta），最后截取 ID
  const displayTitle = resolvedSession?.title || entry.title || entry.sessionId.slice(0, 12) + '...'
  // 目录优先从 resolvedSession 取
  const directory = resolvedSession?.location?.directory || entry.directory
  const canStop =
    !!onStop &&
    !!resolvedSession?.parentID &&
    !entry.backgroundOnly &&
    (entry.status.type === 'busy' || entry.status.type === 'retry')
  const [stopping, setStopping] = useState(false)

  const handleStop = async (event: React.MouseEvent) => {
    event.stopPropagation()
    if (!onStop || stopping) return
    setStopping(true)
    try {
      await onStop(entry)
    } finally {
      setStopping(false)
    }
  }

  // 状态显示：backgroundOnly（仅后台 shell 活跃）> permission > question > retry > working
  const statusConfig = entry.backgroundOnly
    ? { label: t('activeSession.backgroundRunning'), color: 'text-success-100', dotColor: 'bg-success-100', pulse: true }
    : pending?.type === 'permission'
      ? {
          label: t('activeSession.awaitingPermission'),
          color: 'text-warning-100',
          dotColor: 'bg-warning-100',
          pulse: false,
        }
      : pending?.type === 'question'
        ? { label: t('activeSession.awaitingAnswer'), color: 'text-info-100', dotColor: 'bg-info-100', pulse: false }
        : isRetry
          ? { label: t('activeSession.retrying'), color: 'text-warning-100', dotColor: 'bg-warning-100', pulse: false }
          : { label: t('activeSession.working'), color: 'text-success-100', dotColor: 'bg-success-100', pulse: true }

  const handleClick = () => {
    if (resolvedSession) {
      onSelect(resolvedSession)
    }
    // 如果没有 resolvedSession（极端情况：API 拉取失败），不做任何事
    // 用户可以等 session 数据加载完，或从 Recents tab 找到
  }

  // 拖拽到主信息流进行分屏 / 替换会话
  const isDraggable = !!resolvedSession
  const handlePointerDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggable) return
    startInternalDrag(
      e,
      {
        kind: 'session',
        sessionId: splitSessionKey(entry.sessionId).sessionId,
        serverId: splitSessionKey(entry.sessionId).serverId,
        directory,
      },
    )
  }

  return (
    <div
      onPointerDown={handlePointerDragStart}
      onClick={handleClick}
      className={`group relative flex items-start pl-[6px] pr-3 py-2 rounded-lg cursor-default select-none transition-all duration-200 border border-transparent ${
        isSelected ? 'bg-bg-000 shadow-sm ring-1 ring-border-200/50' : 'hover:bg-bg-200/50'
      } ${!resolvedSession ? 'opacity-50 cursor-default' : ''}`}
    >
      {/* Content */}
      <div className="flex-1 min-w-0 pr-1">
        <p
          className={`text-[length:var(--fs-md)] truncate font-medium ${
            isSelected ? 'text-text-100' : 'text-text-200 group-hover:text-text-100'
          }`}
          title={displayTitle}
        >
          {displayTitle}
        </p>
        <div className="mt-1 flex h-4 min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[length:var(--fs-xxs)] text-text-400">
          <span className="relative shrink-0 flex h-3 w-3 items-center justify-center">
            <span className={`absolute h-1.5 w-1.5 rounded-full ${statusConfig.dotColor}`} />
            {statusConfig.pulse && (
              <span className={`absolute h-1.5 w-1.5 rounded-full ${statusConfig.dotColor} animate-ping opacity-50`} />
            )}
          </span>
          <span className="opacity-30 shrink-0">·</span>
          <span className={`shrink-0 whitespace-nowrap ${statusConfig.color}`}>{statusConfig.label}</span>
          {pending?.description && (
            <>
              <span className="opacity-30 shrink-0">·</span>
              <span className="truncate min-w-0 flex-1 opacity-60">{pending.description}</span>
            </>
          )}
          {isRetry && entry.status.type === 'retry' && (
            <>
              <span className="opacity-30 shrink-0">·</span>
              <span className="text-text-400 opacity-60 shrink-0 whitespace-nowrap">
                {t('activeSession.attempt', { count: entry.status.attempt })}
              </span>
            </>
          )}
          {directory && (
            <>
              <span className="opacity-30 shrink-0">·</span>
              <span className="truncate min-w-0 flex-1 opacity-50" title={directory}>
                {directory.replace(/\\/g, '/').split('/').filter(Boolean).pop()}
              </span>
            </>
          )}
        </div>
      </div>
      {canStop && (
        <button
          type="button"
          aria-label={t('activeSession.stopSubagent')}
          title={t('activeSession.stopSubagent')}
          disabled={stopping}
          onPointerDown={e => e.stopPropagation()}
          onClick={handleStop}
          className="shrink-0 self-center p-1 rounded-md text-text-500 hover:text-danger-100 hover:bg-danger-bg transition-all opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(any-pointer:coarse)]:opacity-100 disabled:opacity-40"
        >
          <StopIcon size={10} />
        </button>
      )}
    </div>
  )
}
